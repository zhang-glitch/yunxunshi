const api = require('../../services/poetry');
const store = require('../../utils/store');
const userdata = require('../../services/userdata');
const sticky = require('../../utils/sticky');
const haptic = require('../../utils/haptic');

/**
 * 诗中地：地点主视图。
 * - 地图用小程序原生 <map>，标记来自后端 /places 的真实 GCJ-02 坐标（地点数据只在数据库，前端无兜底副本）
 * - 搜索地点：本地按名称/城市过滤，命中后地图飞过去并高亮，下方列出该地点诗词（/places/:id/poems）
 * - 点标记：同样高亮 + 出诗词列表
 * - 从详情页带 poemId 进入时，按详情返回的 places 自动聚焦到当前诗的地点
 * - 补充入口不在本页：只走详情页「复制提示词问 AI → 粘贴回填」
 */
Page({
  data: {
    loading: true,
    stuck: false,          // 搜索区已贴顶（fixed）
    barH: 0,               // 搜索区实测高度（px），贴顶后占位块用它补高度
    places: [],            // 后端地点（含 lat/lng/poemCount）
    markers: [],           // 地图标记（高亮态由 selectPlace 按选中项重算）
    searchKey: '',
    inputFocused: false,   // 焦点态用 class 驱动，不依赖 WXSS :focus
    suggestions: [],       // 搜索联想
    selected: null,        // 当前选中的地点
    poemList: [],
    poemTotal: 0,
    listTitle: '全部地点 · 诗词',
    listLoading: false,
    listMode: 'all',       // all=全部关联诗词 / place=某地点诗词
    loadingMore: false,    // 触底加载中
    noMore: false,         // 已加载全部
    page: 1,
    currentTitle: '',
    currentPoemId: null,
    center: { latitude: 35, longitude: 104 },
    scale: 4
  },

  onLoad(options) {
    let title = options.title ? decodeURIComponent(options.title) : '';
    // 详情页直接传 poemId，优先用它；不再依赖历史记录按标题反查（同名诗会串台）
    const poemId = options.poemId ? decodeURIComponent(options.poemId) : '';
    let poem = poemId ? { id: poemId, title } : null;
    if (!poem) {
      // 镜像可能还没就绪：这里只做同步尝试，不 await userdata.ready() 卡住地图首屏
      const history = userdata.getHistory();
      if (title) poem = history.find((p) => (p.poemTitle || p.title) === title) || null;
      if (!poem && history.length) { poem = history[0]; title = poem.poemTitle || poem.title || ''; }
    }
    this.setData({ currentTitle: title, currentPoemId: poem && poem.id != null ? poem.id : null });
    // 分享链路带地点：进入后直接选中该地（见 loadPlaces 末尾）
    this._pendingPlaceId = options.placeId ? decodeURIComponent(options.placeId) : '';
    this._mapCtx = null;
    this._placeTouched = false;
    this.loadPlaces(poem); // 地点主流程只依赖后端 /places，不依赖用户镜像
    // 没带 poemId 且镜像当时为空：等镜像就绪后再按"当前诗"聚焦一次；
    // 用户已经点了地点就别再抢焦点
    if (!poem) {
      userdata.ready().then(() => {
        if (this._placeTouched || this.data.selected) return;
        const history = userdata.getHistory();
        const p = title ? history.find((x) => (x.poemTitle || x.title) === title) : history[0];
        if (!p) return;
        this.setData({ currentTitle: p.poemTitle || p.title || title, currentPoemId: p.id != null ? p.id : null });
        this.loadPlaces(p);
      }).catch(() => {});
    }
  },

  /** 页面就绪后拿地图 context，供 moveToLocation 用 */
  onReady() {
    this._mapCtx = wx.createMapContext('placeMap', this);
    // 吸顶机制见 utils/sticky.js：先量搜索区高度，哨兵滚出顶部后切 fixed（整块纸色 + 淡影）并补等高占位
    sticky.measure(this, '.search-zone');
    this._stickyWatch = sticky.watch(this, { sentinel: '.search-sentinel', bar: '.search-zone' });
  },

  async loadPlaces(poem) {
    // 地点唯一来源：后端 /places（places 表），本地不再保留任何地点副本
    // 加载态走页面内地图蒙层（见 wxml .map-loading），不再用系统黑框遮罩打断古风界面
    let places = [];
    try {
      places = await api.getPlaces();
    } catch (e) {
      console.error('[place] 地点加载失败', e);
    }
    const markers = places.map((p, i) => this._marker(p, i, false));
    this.setData({ places, markers, loading: false });

    // 从详情进入：按 poem_id 查关联地点（含用户补充的地点），用 id 精确匹配标记后聚焦。
    // 不再按标题反查历史、也不按名称模糊匹配，避免同名诗/同名地点串台。
    let focusId = null;
    if (poem && poem.id != null) {
      try {
        const linked = await api.getPlaces(poem.id);
        if (linked.length) {
          // /places 返回裸地点（sourceId），详情 places 用 id，这里统一按 sourceId 精确匹配
          focusId = places.find((p) => linked.some((l) => (l.sourceId || l.id) === (p.sourceId || p.id)));
          if (focusId) this.selectPlace(focusId, true);
        }
      } catch (e) { /* 关联查不到不影响地图浏览 */ }
    }
    // 从分享进来：带 placeId 就直接选中该地，列表随之处在「该地点 · 相关诗词」态
    if (!focusId && this._pendingPlaceId && places.length) {
      const shared = places.find((p) => String(p.sourceId || p.id) === this._pendingPlaceId);
      this._pendingPlaceId = '';
      if (shared) { this.selectPlace(shared, true); return; }
    }
    if (!focusId && places.length) this.loadAllPoems();
  },

  _marker(p, i, selected) {
    return {
      id: i + 1,
      latitude: p.lat,
      longitude: p.lng,
      name: p.name,
      // callout 直接显示地名，点标记触发 tap
      callout: {
        content: p.name,
        color: '#33302a',            // 浓墨
        fontSize: 12,
        bgColor: '#f5efe3',          // 诗笺暖宣纸，不用纯白
        borderColor: '#8a3428',      // 陈年朱砂描边
        borderWidth: 1,
        padding: 6,
        borderRadius: 6,
        display: 'ALWAYS',
        textAlign: 'center'
      },
      iconPath: selected
        ? '/images/marker-focus.png'
        : '/images/marker-pin.png',
      width: selected ? 36 : 28,
      height: selected ? 44 : 34,
      zIndex: selected ? 10 : 1
    };
  },

  /**
   * 统一取诗词列表（全量 / 单地点共用）：后端去重 + 分页，前端再按 id 去重保底。
   * reset=true 重置到第 1 页；否则取下一页追加。_fetching 挡住触底连续触发的并发重复请求。
   */
  async _fetchPoems(reset) {
    if (this._fetching) return;
    if (!reset && this.data.noMore) return;
    this._fetching = true;
    const token = this._fetchToken || 0;
    const page = reset ? 1 : this.data.page + 1;
    if (reset) this.setData({ poemList: [], poemTotal: 0, page: 1, noMore: false, listLoading: true });
    else this.setData({ loadingMore: true });
    try {
      const mode = this.data.listMode;
      const r = mode === 'place' && this.data.selected
        ? await api.getPoemsByPlace(this.data.selected.id, { page, page_size: 20 })
        : await api.getAllPlacePoems({ page, page_size: 20 });
      // 切换地点/模式后旧请求作废，避免"标题是新地点、列表是旧地点"
      if (token !== this._fetchToken) return;
      // 前端去重：一首诗可能关联多个地点，后端已按 poemId 去重，这里再兜一层。
      // 去重表放实例属性，不进 data：每页把它重发给渲染层没有意义
      const seen = reset ? {} : (this._seen || (this._seen = {}));
      const fresh = [];
      (r.list || []).forEach((po) => {
        if (po && po.id && !seen[po.id]) { seen[po.id] = true; fresh.push(po); }
      });
      this._seen = seen;
      const loaded = (reset ? 0 : this.data.poemList.length) + fresh.length;
      const total = Number(r.total) || loaded;
      const patch = { poemTotal: total, page, noMore: loaded >= total, listLoading: false, loadingMore: false };
      if (reset) {
        patch.poemList = fresh;
      } else {
        // 追加只按路径写入新切片，不重发整张列表：整张重发会重排整页，吸顶的搜索栏每次都要重算 sticky 位置而闪一下
        const base = this.data.poemList.length;
        fresh.forEach((po, i) => { patch['poemList[' + (base + i) + ']'] = po; });
      }
      this.setData(patch);
    } catch (e) {
      if (token !== this._fetchToken) return;
      // 失败回退页码：reset 失败则下次重试取第 1 页，追加失败则重取当前页，避免漏数据
      this.setData({
        page: reset ? 0 : this.data.page - 1,
        listLoading: false, loadingMore: false
      });
      wx.showToast({ title: '诗词列表加载失败', icon: 'none' });
    } finally {
      if (token === this._fetchToken) this._fetching = false;
    }
  },

  /** 全量诗词列表：所有地点关联的诗词（后端去重），第 1 页；resetView=true 同时把地图拉回全国全景 */
  loadAllPoems(resetView) {
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false;
    const patch = { listTitle: '全部地点 · 诗词', selected: null, listMode: 'all', noMore: false };
    if (resetView) {
      patch.center = { latitude: 35, longitude: 104 };
      patch.scale = 4;
      patch.searchKey = '';
      patch.markers = this.data.places.map((x, i) => this._marker(x, i, false));
    }
    this.setData(patch);
    this._fetchPoems(true);
  },

  /** 地图右下角「回到全景」：取消选中、拉回全国视角、恢复全部地点诗词 */
  resetMap() {
    if (!this.data.selected) return;
    haptic.light();
    this.loadAllPoems(true);
  },

  /** 下拉刷新：重拉地点表 + 当前列表（选中地点若仍在表里则保持选中，否则退回全部） */
  async onPullDownRefresh() {
    try {
      const places = await api.getPlaces(undefined, true); // 下拉刷新穿透字典缓存
      const prev = this.data.selected;
      const selected = prev ? (places.find((x) => x.id === prev.id) || null) : null;
      const markers = places.map((x, i) => this._marker(x, i, !!selected && x.id === selected.id));
      const patch = { places, markers, selected, loading: false };
      if (prev && !selected) Object.assign(patch, { listMode: 'all', listTitle: '全部地点 · 诗词', center: { latitude: 35, longitude: 104 }, scale: 4, searchKey: '' });
      this.setData(patch);
      this._fetchToken = (this._fetchToken || 0) + 1;
      this._fetching = false;
      await this._fetchPoems(true);
    } catch (e) {
      wx.showToast({ title: '刷新失败', icon: 'none' });
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  /** 选中地点：高亮标记 + 飞过去 + 拉该地点诗词（第 1 页） */
  selectPlace(p, fly) {
    haptic.light();
    this._placeTouched = true; // 用户或分享链路已定位，镜像就绪回调不再抢焦点
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false;
    const markers = this.data.places.map((x, i) => this._marker(x, i, x.id === p.id));
    // 一次 setData 提交所有视图变更，避免多次渲染导致的中间态闪烁
    this.setData(Object.assign({
      selected: p, markers, suggestions: [], searchKey: p.name,
      listTitle: p.name + ' · 相关诗词', listMode: 'place', noMore: false
    }, fly ? { center: { latitude: p.lat, longitude: p.lng }, scale: 10 } : {}));
    this._fetchPoems(true);
    this.scrollToList();
  },

  /** 选中地点后把诗列表头滚到屏幕上部：地图收缩后列表出现在下方，页面不动的话
   *  用户盯着收缩的地图，不知道下面已经有诗了。列表头本来就在视野上半部则不动。
   *  延迟 320ms 等地图收缩过渡走完再量位置，否则按收缩前的高度算会滚过头。 */
  scrollToList() {
    clearTimeout(this._scrollTimer);
    this._scrollTimer = setTimeout(() => {
      const q = wx.createSelectorQuery();
      q.selectViewport().scrollOffset();
      q.select('.list-panel').boundingClientRect();
      q.exec((res) => {
        const vp = res && res[0];
        const rect = res && res[1];
        if (!vp || !rect) return;
        const winH = (wx.getWindowInfo ? wx.getWindowInfo().windowHeight : wx.getSystemInfoSync().windowHeight) || 667;
        if (rect.top < winH * 0.55) return;
        wx.pageScrollTo({ scrollTop: Math.max(0, vp.scrollTop + rect.top - winH * 0.38), duration: 240 });
      });
    }, 320);
  },

  /** 触底加载下一页（全量 / 单地点都支持） */
  onReachBottom() {
    this._fetchPoems(false);
  },

  onMarkerTap(e) {
    const idx = e.detail && e.detail.markerId;
    const p = this.data.places[idx - 1];
    if (p) this.selectPlace(p, true);
  },

  onFocus() {
    // 失焦收起有 150ms 延迟，用户在延迟内重新聚焦要取消收起
    if (this._blurTimer) { clearTimeout(this._blurTimer); this._blurTimer = null; }
    this.setData({ inputFocused: true });
  },
  onBlur() {
    // 点联想项时 blur 先于 tap 触发：立刻清掉列表会让 tap 落空，延迟 150ms 再收
    if (this._blurTimer) clearTimeout(this._blurTimer);
    this._blurTimer = setTimeout(() => {
      this._blurTimer = null;
      this.setData({ inputFocused: false, suggestions: [] });
    }, 150);
  },

  onUnload() {
    if (this._blurTimer) clearTimeout(this._blurTimer);
    if (this._scrollTimer) clearTimeout(this._scrollTimer);
    if (this._stickyWatch) this._stickyWatch.disconnect();
  },

  /** 分享：选中地点时带上 placeId，对方进来直接落在该地点的诗词列表；否则分享全景页 */
  onShareAppMessage() {
    const sel = this.data.selected;
    const placeId = sel ? (sel.sourceId || sel.id) : '';
    return {
      title: sel ? `诗中地 · ${sel.name}：${this.data.poemTotal} 首诗词写过这里` : '云寻诗 · 跟着诗词走一遍名山大川',
      path: placeId ? `/pages/place/place?placeId=${encodeURIComponent(placeId)}` : '/pages/place/place'
    };
  },

  onShareTimeline() {
    const sel = this.data.selected;
    const placeId = sel ? (sel.sourceId || sel.id) : '';
    return {
      title: sel ? `诗中地 · ${sel.name}` : '云寻诗 · 诗中地',
      query: placeId ? `placeId=${encodeURIComponent(placeId)}` : ''
    };
  },

  onSearchInput(e) {
    const q = String(e.detail.value || '').trim();
    // 一次 setData 提交搜索词与联想结果：分两次提交会让每次输入多一轮渲染，
    // 地图上正在高亮的标记跟着抖一下。
    const hits = q ? this.data.places.filter((p) =>
      (p.name || '').indexOf(q) >= 0 || (p.city || '').indexOf(q) >= 0 || (p.desc || '').indexOf(q) >= 0
    ).slice(0, 8) : [];
    this.setData({ searchKey: q, suggestions: hits });
  },

  onSuggestionTap(e) {
    const id = e.currentTarget.dataset.id;
    const p = this.data.places.find((x) => x.id === id);
    if (p) this.selectPlace(p, true);
  },

  onSearchConfirm() {
    const q = this.data.searchKey.trim();
    if (!q) return;
    if (this.data.suggestions.length) {
      this.selectPlace(this.data.suggestions[0], true);
    } else {
      wx.showToast({ title: '未找到该地点', icon: 'none' });
    }
  },

  clearSearch() {
    // 清空搜索词 = 不再锁定某地点，视角也一起拉回全景
    this.loadAllPoems(true);
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (id != null && id !== '') wx.navigateTo({ url: `/pages/detail/detail?id=${id}` });
    else wx.showToast({ title: '暂未收录该诗', icon: 'none' });
  }
});

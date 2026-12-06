const api = require('../../services/poetry');
const fmt = require('../../utils/format');
const store = require('../../utils/store');
const dynastyUtil = require('../../utils/dynasty');
const haptic = require('../../utils/haptic');
const sticky = require('../../utils/sticky');
const app = getApp();

// 接口失败时的本地兜底（只兜朝代与体裁；诗人全部走接口 + 最近用缓存）
const FALLBACK = {
  dynasty: ['唐', '宋', '元', '明', '清'],
  type: ['五言绝句', '七言绝句', '五言律诗', '七言律诗', '词', '元曲']
};

const PAGE_SIZE = 20;
const DYNASTY_YEARS = dynastyUtil.YEARS;

/**
 * 诗册：一根轴 + 一行签。
 * - 朝代 = 时间轴节点（页面脊柱，永远在）
 * - 体裁 = 横向签条，点一下就筛
 * - 诗人 = 右侧「＋诗人」签，点开诗人弹层；选中后变成可摘的「杜甫 ×」
 * 三个条件任意组合；全空 = 朝代总览网格，否则 = 诗列表。没有「模式」概念。
 */
Page({
  data: {
    // 三个筛选条件：'' 表示未选
    dynasty: '',
    type: '',
    author: '',
    // 派生：全空 → 总览；resultParts 给结果头拼「唐 · 七律 · 杜甫」
    overview: true,
    resultParts: [],
    // 字典
    types: [],
    dynastyCards: [],
    dynastyNodes: [],
    loadingDict: false,
    // 诗列表
    list: [],
    loading: false,
    error: '',
    noMore: false,
    page: 1,
    total: 0,
    pageSize: PAGE_SIZE,
    // 诗人弹层（单选，点选即生效）
    sheetOpen: false,
    sheetSel: [],
    authorQuery: '',
    authorFocused: false,
    authorMatches: [],
    authorSearching: false,
    authorSearched: false,
    recentAuthors: [],
    recentListH: 108,
    suggestedAuthors: [],
    suggestPage: 0,
    suggestHasMore: true,
    suggestLoading: false,
    authorDynasty: '',
    authorDynasties: [],
    // 头图已滚出、吸顶区贴在顶部
    stuck: false,   // 吸顶区已贴顶（fixed）
    barH: 0,        // 吸顶区实测高度（px），贴顶后占位块用它补高度
  },

  onLoad(options) {
    // 入口：① 详情页「看诗人的其他诗」带作者名（URL 或 switchTab 前的全局暂存）；
    //      ② 分享卡片带三个条件（?dynasty=唐&type=词&author=苏轼），进来就落签，和分享标题对得上
    const o = options || {};
    const dec = (s) => (s ? decodeURIComponent(s) : '');
    const preset = dec(o.author) || (app.globalData && app.globalData.presetAuthor) || '';
    if (app.globalData) app.globalData.presetAuthor = '';
    this._pending = { author: preset, dynasty: dec(o.dynasty), type: dec(o.type) };
    this.loadDict();
  },

  onReady() {
    // 吸顶机制见 utils/sticky.js：先量吸顶区高度，哨兵滚出顶部后切 fixed（整块纸色 + 淡影）并补等高占位
    sticky.measure(this, '.top-bar');
    this._stickyWatch = sticky.watch(this, { sentinel: '.top-bar-sentinel', bar: '.top-bar' });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
    this.syncTabBar(!!this.data.sheetOpen);
    // switchTab 到已存在的诗册页不触发 onLoad，在这里消费全局暂存
    const preset = app.globalData && app.globalData.presetAuthor;
    if (preset) {
      if (app.globalData) app.globalData.presetAuthor = '';
      this.setFilters({ author: preset });
    }
    // 首页「按诗人找」：直接弹诗人弹层（字典就绪后再弹，保证弹层里的朝代轴有节点）
    if (app.globalData && app.globalData.openAuthorSheet) {
      app.globalData.openAuthorSheet = false;
      this._dictReady.then(() => this.openSheet());
    }
  },

  /** 再点「诗册」tab：摘掉所有签，回到朝代总览，然后回顶部 */
  onTabRetap() {
    if (!this.data.overview) this.clearFilters();
    wx.pageScrollTo({ scrollTop: 0, duration: 200 });
  },

  onHide() {
    this.syncTabBar(false);
    // 联想请求有 300ms 防抖：切后台时清掉，避免用户已经离开还在发请求
    if (this._authorTimer) { clearTimeout(this._authorTimer); this._authorTimer = null; }
  },

  /** 弹层打开时隐藏自定义 tabBar，关闭时恢复（否则 tabBar 覆盖层会压住弹层底部） */
  syncTabBar(hidden) {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ hidden: !!hidden });
    }
  },

  onPullDownRefresh() {
    if (this.data.overview) {
      this.loadDict().then(() => wx.stopPullDownRefresh());
      return;
    }
    this.resetList(() => {
      Promise.resolve(this.load()).then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh());
    });
  },

  onReachBottom() {
    if (this.data.overview) return;
    this.load();
  },

  resetList(cb) {
    // 递增 token 作废旧请求；同时清 loading，否则切换条件时旧请求在途会让新的 load() 早退。
    this._listToken = (this._listToken || 0) + 1;
    this._seen = {};
    this.setData({
      list: [], page: 1, total: 0, noMore: false, error: '', loading: false
    }, cb);
  },

  /**
   * 字典（朝代/体裁）：页面内只拉一次，切条件、翻页都复用同一份。
   */
  dictPromise() {
    if (!this._dictPromise) {
      this._dictPromise = Promise.all([
        api.getDynasties().catch(() => []),
        api.getTypes().catch(() => [])
      ]);
    }
    return this._dictPromise;
  },

  /** 拉字典：朝代卡 + 时间轴节点 + 体裁签条。返回 Promise 供入口逻辑串联 */
  async loadDict() {
    this.setData({ loadingDict: true, error: '' });
    const p = (async () => {
      let dynasties = [];
      let types = [];
      try {
        [dynasties, types] = await this.dictPromise();
      } catch (e) { /* 下方兜底 */ }
      const usable = (dynasties || []).filter((d) => d && d.name && d.name !== '其他');
      const dNames = usable.map((d) => d.name);
      const tNames = (types || []).map((t) => t.name).filter(Boolean);
      if (!dNames.length) dNames.push(...FALLBACK.dynasty);
      if (!tNames.length) tNames.push(...FALLBACK.type);
      // 真实诗词数来自 /dynasties 的 count；无 count 时不显示数字，不编造
      const max = usable.reduce((m, d) => Math.max(m, Number(d.count) || 0), 0);
      this.setData({
        types: tNames,
        dynastyCards: usable.map((d) => ({
          name: d.name,
          years: DYNASTY_YEARS[d.name] || '',
          countText: d.count ? fmt.wan(d.count) + '首' : '',
          ratio: max ? Math.max(6, Math.round((Number(d.count) || 0) / max * 100)) : 0
        })),
        dynastyNodes: dynastyUtil.sortDynasties(usable).map((d) => ({
          name: d.name,
          count: Number(d.count) || 0,
          countText: d.count ? fmt.wan(d.count) + '首' : ''
        })),
        authorDynasties: [{ name: '全部' }].concat(dynastyUtil.sortDynasties(dNames).map((n) => ({ name: n }))),
        loadingDict: false
      });
    })();
    this._dictReady = p.catch(() => this.setData({ loadingDict: false }));
    await this._dictReady;
    // 入口带了条件：字典就绪后直接落签进列表
    const pend = this._pending;
    if (pend && (pend.author || pend.dynasty || pend.type)) {
      this._pending = null;
      this.setFilters(pend);
    }
    return p;
  },

  noop() {},

  /* ============================== 条件 ============================== */

  /**
   * 统一落条件：任何一处改朝代/体裁/诗人都走这里。
   * 全空 → 总览（清列表、作废在途请求）；否则重置分页后取数。
   */
  setFilters(patch) {
    if (this._authorTimer) clearTimeout(this._authorTimer);
    const next = {
      dynasty: patch.dynasty !== undefined ? patch.dynasty : this.data.dynasty,
      type: patch.type !== undefined ? patch.type : this.data.type,
      author: patch.author !== undefined ? patch.author : this.data.author
    };
    const parts = [next.dynasty, next.type, next.author].filter(Boolean);
    this.setData(Object.assign({}, next, { overview: parts.length === 0, resultParts: parts }), () => {
      if (parts.length === 0) {
        this._listToken = (this._listToken || 0) + 1;
        this._seen = {};
        this.setData({ list: [], page: 1, total: 0, noMore: false, error: '', loading: false });
      } else {
        this.resetList(() => {
          this.load();
          this.scrollToResults();
        });
      }
    });
  },

  /** 条件变了，视口要跟上：页面已滚到列表中段时，把列表头滚回吸顶区正下方；
   *  本来就在顶部（列表头还在吸顶区下面没多远）则不动，避免每次点签都抖一下。 */
  scrollToResults() {
    const q = wx.createSelectorQuery();
    q.selectViewport().scrollOffset();
    q.select('.top-bar').boundingClientRect();
    q.select('.list').boundingClientRect();
    q.exec((res) => {
      const vp = res && res[0];
      const bar = res && res[1];
      const list = res && res[2];
      if (!vp || !bar || !list) return;
      // 结果头约 64rpx 高，列表头要露在它下面
      const rpx = ((wx.getWindowInfo ? wx.getWindowInfo().windowWidth : wx.getSystemInfoSync().windowWidth) || 375) / 750;
      const delta = list.top - bar.height - 64 * rpx;
      if (delta >= 0) return;
      wx.pageScrollTo({ scrollTop: Math.max(0, vp.scrollTop + delta), duration: 200 });
    });
  },

  clearFilters() {
    this.setFilters({ dynasty: '', type: '', author: '' });
  },

  /** 点朝代卡：进该朝代诗列表（其它条件保留，但总览态下它们本就为空） */
  pickDynasty(e) {
    const name = e.currentTarget.dataset.name;
    if (!name) return;
    haptic.light();
    this.setFilters({ dynasty: name });
  },

  /** 时间轴节点：点「全部」或再点当前朝代 = 摘掉朝代签；点其它节点 = 换朝代 */
  onTimelinePick(e) {
    const name = e.detail && e.detail.name;
    if (!name) return;
    haptic.light();
    const cur = this.data.dynasty;
    if (name === '全部' || name === cur) this.setFilters({ dynasty: '' });
    else this.setFilters({ dynasty: name });
  },

  /** 体裁签：点「全部」或再点当前体裁 = 摘掉 */
  onTypePick(e) {
    const name = e.currentTarget.dataset.name || '';
    haptic.light();
    this.setFilters({ type: name && name === this.data.type ? '' : name });
  },

  /** 摘掉诗人签（签上的 ×） */
  removeAuthor() {
    this.setFilters({ author: '' });
  },

  /* ============================== 取数 ============================== */

  /**
   * 分页取数：后端 /poems 支持 dynasty/type/author 任意组合（都是单值），page/page_size 分页。
   * 总览态绝不取诗列表；三个条件全空也不取。
   */
  async load(opts) {
    if (this.data.overview) return;
    if (!(opts && opts.force) && (this.data.loading || this.data.noMore)) return;
    const { page, pageSize, dynasty, type, author } = this.data;
    if (!dynasty && !type && !author) return;
    const params = { page, page_size: pageSize };
    if (dynasty) params.dynasty = dynasty;
    if (type) params.type = type;
    if (author) params.author = author;

    const token = this._listToken || 0;
    this.setData({ loading: true, error: '' });
    try {
      const res = await api.getPoemsPage(params);
      if (token !== this._listToken) return; // 条件已切换，丢弃旧响应
      // 去重表只放在实例上，不进 data：每页都把它重发给渲染层没有意义，还会撑大 setData 包
      const seen = this._seen || (this._seen = {});
      const fresh = (res.list || []).filter((p) => {
        if (!p || !p.id || seen[p.id]) return false;
        seen[p.id] = true;
        return true;
      });
      const noMore = (res.list || []).length < pageSize || (res.pages > 0 && page >= res.pages);
      const patch = { page: page + 1, total: res.total || 0, noMore, loading: false };
      if (page === 1) {
        patch.list = fresh;
      } else {
        // 追加只按路径写入新切片（list[20]、list[21]…），不重发整张列表。
        // 整张重发会让渲染层重排整页，吸顶区每次都要重算 sticky 位置，真机上就是「上面闪一下」。
        const base = this.data.list.length;
        fresh.forEach((p, i) => { patch['list[' + (base + i) + ']'] = p; });
      }
      this.setData(patch);
      // 查到 0 条不是异常：不走 error（那会渲染成报错卡 + 重试），由 wxml 的空态接管
    } catch (e) {
      if (token !== this._listToken) return;
      this.setData({ loading: false, error: fmt.friendlyError(e) });
    }
  },

  /* ============================== 诗人弹层 ============================== */

  /**
   * 打开诗人弹层：单选，点选即生效。弹层里的朝代轴默认对齐页面当前朝代，
   * 在「唐」的列表里点「＋诗人」，看到的就该是唐朝诗人。
   */
  openSheet() {
    const sel = this.data.author ? [this.data.author] : [];
    const dynasty = this.data.dynasty || '';
    this._suggestToken = (this._suggestToken || 0) + 1;
    const recentAuthors = this._recentRows(sel, dynasty);
    this.setData({
      sheetOpen: true, sheetSel: sel,
      authorDynasty: dynasty,
      recentAuthors, recentListH: this.data.recentListH,
      authorQuery: '', authorMatches: [], authorSearching: false, authorSearched: false,
      suggestedAuthors: [], suggestPage: 0, suggestHasMore: true, suggestLoading: false
    }, () => this.loadSuggestedAuthors(true));
    this.syncTabBar(true);
  },

  /** 「最近用过」行：跟随弹层朝代轴过滤。
   *  缓存里每位诗人都带 dynasty；旧缓存只存了名字的条目没有朝代，筛了具体朝代时不展示。
   *  同时算出列表高度：每行 108rpx，最多露 3 行（324rpx），其余内部滚动 */
  _recentRows(chosen, dynasty) {
    const rows = store.getRecentAuthors()
      .filter((a) => !dynasty || (typeof a !== 'string' && a.dynasty === dynasty))
      .map((a) => {
        const row = this.authorRow(a, chosen);
        if (!row.meta) row.meta = '最近用过';
        return row;
      });
    this.data.recentListH = Math.max(1, Math.min(3, rows.length)) * 108;
    return rows;
  },

  /** 统一生成诗人行：姓名 + 朝代·篇数 meta + 选中态；tone 给姓氏印章 tile 配色（按首字稳定取模） */
  authorRow(a, chosen) {
    const name = typeof a === 'string' ? a : a.name;
    const o = typeof a === 'string' ? {} : a;
    return {
      name,
      dynasty: o.dynasty || '',
      poemCount: Number(o.poemCount) || 0,
      meta: [o.dynasty, o.poemCount ? o.poemCount + ' 首' : ''].filter(Boolean).join(' · '),
      initial: (name || '').charAt(0),
      tone: ((name || '').charCodeAt(0) || 0) % 4,
      active: (chosen || []).indexOf(name) >= 0
    };
  },

  /** 弹层时间轴：同时筛「最近用过」与「全部诗人」；「全部」= 清空弹层内的筛选（不影响页面条件） */
  pickAuthorDynasty(e) {
    const name = e.detail && e.detail.name;
    if (!name || name === this.data.authorDynasty) return;
    if (this._authorTimer) clearTimeout(this._authorTimer);
    this._authorToken = (this._authorToken || 0) + 1;
    this._suggestToken = (this._suggestToken || 0) + 1;
    const dynasty = name === '全部' ? '' : name;
    const recentAuthors = this._recentRows(this.data.sheetSel || [], dynasty);
    this.setData({
      authorDynasty: dynasty,
      recentAuthors,
      recentListH: this.data.recentListH,
      authorQuery: '', authorMatches: [], authorSearching: false, authorSearched: false,
      suggestLoading: false
    }, () => this.loadSuggestedAuthors(true));
  },

  /** 「全部诗人」列表（接口真实数据，按作品数降序），独立滚动区，触底加载更多 */
  async loadSuggestedAuthors(reset) {
    if (this.data.suggestLoading) return;
    const page = reset ? 1 : this.data.suggestPage + 1;
    if (!reset && !this.data.suggestHasMore) return;
    const token = (this._suggestToken || 0) + 1;
    this._suggestToken = token;
    this.setData({ suggestLoading: true });
    try {
      const list = await api.getAuthors({
        page, page_size: 30, dynasty: this.data.authorDynasty || undefined
      });
      // 关闭弹层/token 失效时必须复位 loading，否则下次打开「全部诗人」永远卡在载入中
      if (token !== this._suggestToken || !this.data.sheetOpen) {
        if (token === this._suggestToken) this.setData({ suggestLoading: false });
        return;
      }
      const recentNames = store.getRecentAuthors().map((a) => a.name);
      const chosen = this.data.sheetSel || [];
      const seen = {};
      (reset ? [] : this.data.suggestedAuthors).forEach((a) => { seen[a.name] = true; });
      const rows = [];
      (list || []).forEach((a) => {
        const name = typeof a === 'string' ? a : a.name;
        if (!name || recentNames.indexOf(name) >= 0 || seen[name]) return;
        seen[name] = true;
        rows.push(this.authorRow(a, chosen));
      });
      // 最近用里旧缓存只存了名字，用真实列表数据补齐朝代/篇数
      const recentRows = (this.data.recentAuthors || []).map((r) => {
        if (r.meta && r.meta !== '最近用过') return r;
        const hit = (list || []).find((a) => (typeof a === 'string' ? a : a.name) === r.name);
        return hit && typeof hit !== 'string' ? this.authorRow(hit, chosen) : r;
      });
      this.setData({
        suggestedAuthors: (reset ? [] : this.data.suggestedAuthors).concat(rows),
        recentAuthors: recentRows,
        suggestPage: page,
        suggestHasMore: (list || []).length >= 30,
        suggestLoading: false
      });
    } catch (e) {
      if (token === this._suggestToken) this.setData({ suggestLoading: false });
    }
  },

  onSuggestReachBottom() {
    if (!this.data.authorQuery) this.loadSuggestedAuthors(false);
  },

  closeSheet() {
    // 弹层直接关掉时 blur 不一定触发，焦点态要显式复位
    this._suggestToken = (this._suggestToken || 0) + 1;
    this.setData({ sheetOpen: false, authorFocused: false, suggestLoading: false });
    this.syncTabBar(false);
  },

  /** 弹层内点诗人：记入最近用、关弹层、落为页面条件 */
  toggleSheetItem(e) {
    const name = e.currentTarget.dataset.name;
    if (!name) return;
    haptic.light();
    store.addRecentAuthor(name, this.findAuthorMeta(name));
    this.closeSheet();
    this.setFilters({ author: name });
  },

  /** 从当前三个诗人列表里找某人的朝代/篇数，供写入最近用时带上 */
  findAuthorMeta(name) {
    const pools = [this.data.authorMatches, this.data.recentAuthors, this.data.suggestedAuthors];
    for (const pool of pools) {
      const hit = (pool || []).find((a) => (typeof a === 'string' ? a : a.name) === name);
      if (hit && typeof hit !== 'string') return hit;
    }
    return {};
  },

  onAuthorFocus() { this.setData({ authorFocused: true }); },
  onAuthorBlur() { this.setData({ authorFocused: false }); },

  /** 诗人名联想：输入即查，后端 /authors?q 做包含匹配 */
  onAuthorQueryInput(e) {
    const q = (e.detail.value || '').trim();
    this.setData({ authorQuery: q, authorMatches: [], authorSearched: false });
    if (this._authorTimer) clearTimeout(this._authorTimer);
    if (!q) {
      this.setData({ authorSearching: false });
      return;
    }
    this.setData({ authorSearching: true });
    this._authorTimer = setTimeout(() => this.searchAuthors(q), 300);
  },

  onAuthorSearchConfirm() {
    if (this._authorTimer) clearTimeout(this._authorTimer);
    const q = (this.data.authorQuery || '').trim();
    if (q) this.searchAuthors(q);
  },

  async searchAuthors(q) {
    if (!q) return;
    const token = (this._authorToken || 0) + 1;
    this._authorToken = token;
    try {
      const list = await api.getAuthors({
        q, page: 1, page_size: 20, dynasty: this.data.authorDynasty || undefined
      });
      if (token !== this._authorToken) return;
      const rows = (list || []).map((a) => this.authorRow(a, this.data.sheetSel)).filter((a) => a.name);
      this.setData({ authorMatches: rows, authorSearching: false, authorSearched: true });
    } catch (e) {
      if (token === this._authorToken) this.setData({ authorMatches: [], authorSearching: false, authorSearched: true });
    }
  },

  clearAuthorQuery() {
    if (this._authorTimer) clearTimeout(this._authorTimer);
    this._authorToken = (this._authorToken || 0) + 1;
    this.setData({ authorQuery: '', authorMatches: [], authorSearching: false, authorSearched: false });
  },

  onUnload() {
    if (this._authorTimer) clearTimeout(this._authorTimer);
    if (this._stickyWatch) this._stickyWatch.disconnect();
    this.syncTabBar(false);
  },

  goDetail(e) {
    wx.navigateTo({ url: `/pages/detail/detail?id=${e.currentTarget.dataset.id}` });
  },

  onShareAppMessage() {
    const parts = this.data.resultParts || [];
    // 分享带上当前三个条件，接收方点开直接落在同一组签上，和标题「唐 · 杜甫的诗」对得上
    const d = this.data;
    const q = [];
    if (d.dynasty) q.push('dynasty=' + encodeURIComponent(d.dynasty));
    if (d.type) q.push('type=' + encodeURIComponent(d.type));
    if (d.author) q.push('author=' + encodeURIComponent(d.author));
    return {
      title: parts.length ? `云寻诗 · ${parts.join(' · ')}的诗` : '云寻诗 · 一根轴翻朝代，一行签读诗',
      path: '/pages/category/category' + (q.length ? '?' + q.join('&') : '')
    };
  },

  onShareTimeline() {
    const parts = this.data.resultParts || [];
    const d = this.data;
    const q = [];
    if (d.dynasty) q.push('dynasty=' + encodeURIComponent(d.dynasty));
    if (d.type) q.push('type=' + encodeURIComponent(d.type));
    if (d.author) q.push('author=' + encodeURIComponent(d.author));
    return {
      title: parts.length ? `云寻诗 · ${parts.join(' · ')}的诗` : '云寻诗 · 一根轴翻朝代',
      query: q.join('&')
    };
  }
});

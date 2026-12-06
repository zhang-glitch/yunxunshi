const api = require('../../services/poetry');
const store = require('../../utils/store');
const sticky = require('../../utils/sticky');
const fmt = require('../../utils/format');
const app = getApp();

const PAGE_SIZE = 20;

// 引句：6 支诗签，3 列 × 2 行、奇偶错落。选句标准——有意象、有留白，不是课本里翻烂的那几句，
// 但仍要是数据库里确实存在的原句，否则点进去搜不到。author 只做落款展示，不参与搜索。
const SUGGESTIONS = [
  { label: '我有一瓢酒', q: '我有一瓢酒', author: '韦应物' },
  { label: '人间四月芳菲尽', q: '人间四月芳菲尽', author: '白居易' },
  { label: '山回路转不见君', q: '山回路转不见君', author: '岑参' },
  { label: '星垂平野阔', q: '星垂平野阔', author: '杜甫' },
  { label: '一蓑烟雨任平生', q: '一蓑烟雨任平生', author: '苏轼' },
  { label: '海上生明月', q: '海上生明月', author: '张九龄' }
];

/** 把一段文字按关键词拆成片段，命中的标 hit，交给 WXML 用朱砂显示。
 *  用 indexOf 而不是正则：关键词里出现 ( 、[ 等字符也不会炸。
 *  目的是让用户一眼看到「为什么搜到这首」——搜李白时作者名要跳出来。 */
/** 搜索历史只展示最近 3 条：历史是快捷入口不是存档，一行放得下就够。
 *  宁可少显示旧记录，也要把高度让给头图的留白——发现态一屏不滚比多两条历史重要。 */
function recentSearches() {
  return store.getSearches().slice(0, 3);
}

function splitHit(text, q) {
  const s = String(text == null ? '' : text);
  if (!q) return [{ id: 0, text: s, hit: false }];
  const needle = String(q).toLowerCase();
  const lower = s.toLowerCase();
  const parts = [];
  let from = 0;
  let i = lower.indexOf(needle, from);
  while (i !== -1) {
    if (i > from) parts.push({ id: parts.length, text: s.slice(from, i), hit: false });
    parts.push({ id: parts.length, text: s.slice(i, i + needle.length), hit: true });
    from = i + needle.length;
    i = lower.indexOf(needle, from);
  }
  if (from < s.length) parts.push({ id: parts.length, text: s.slice(from), hit: false });
  return parts.length ? parts : [{ id: 0, text: s, hit: false }];
}

Page({
  data: {
    keyword: '',
    inputFocused: false,    // 焦点态用 class 驱动，不依赖 WXSS :focus（WebView 支持不稳定）
    inputFocus: false,      // 真正的聚焦开关；只由首页搜索入口打标触发，点底栏进寻句不弹键盘
    field: '',              // '' 全文 / 'author' 只搜诗人
    results: [],
    history: [],
    searched: false,
    loading: false,
    error: '',
    page: 1,
    total: 0,
    noMore: false,
    pageSize: PAGE_SIZE,
    suggestions: SUGGESTIONS,
    stuck: false,         // 搜索框已贴顶（fixed）；只在结果态生效
    barH: 0               // 结果态搜索框实测高度（px），贴顶后占位块用它补高度
  },

  onReady() {
    // 吸顶机制见 utils/sticky.js；寻句页只有结果态吸顶，未搜索时哨兵变化不生效。
    // 发现态与结果态的搜索框高度不同（结果态多了上下 padding），结果态的高度在 runSearch 渲染后再量
    this._stickyWatch = sticky.watch(this, {
      sentinel: '.search-sentinel', bar: '.search-box', enabled: () => this.data.searched
    });
  },

  onUnload() {
    if (this._blurTimer) clearTimeout(this._blurTimer);
    if (this._stickyWatch) this._stickyWatch.disconnect();
  },

  onLoad() {
    this.setData({ history: recentSearches() });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
    // 首页搜索入口：switchTab 到已存在的寻句页不触发 onLoad，所以在这里消费标记。
    // 必须立即清标，否则下次点底栏「寻句」进来会莫名弹键盘。
    if (app.globalData && app.globalData.focusSearchInput) {
      app.globalData.focusSearchInput = false;
      this.setData({ inputFocus: true });
    }
  },

  onFocus() {
    clearTimeout(this._blurTimer);   // 重新聚焦时取消待执行的隐藏
    this.setData({ inputFocused: true });
  },
  onBlur() {
    // 点历史项时 blur 会先于 tap 触发，若立即隐藏面板，tap 目标已卸载会点不中。
    // 延迟一帧隐藏，让 catchtap 先完成跳转。
    clearTimeout(this._blurTimer);
    this._blurTimer = setTimeout(() => this.setData({ inputFocused: false, inputFocus: false }), 150);
  },

  /** 输入框 ×：清空关键词并回发现态。
   *  setData 改 value 不会触发 bindinput，所以不能只清 keyword，必须显式收尾整页状态。 */
  clearKeyword() {
    this._searchToken = (this._searchToken || 0) + 1;
    this.setData({
      keyword: '', field: '',
      searched: false, results: [], error: '', loading: false,
      page: 1, total: 0, noMore: false
    });
  },

  onInput(e) {
    const v = e.detail.value || '';
    this.setData({ keyword: v });
    // 结果态下清空输入框（手动删到空 / 点 ×）都走同一个出口：
    // 否则会出现「框里空着显示 placeholder，下面却挂着上一次结果」的割裂状态。
    // 统一调 clearKeyword 还能顺带作废在途请求，避免旧响应回来污染发现态。
    if (this.data.searched && !v) {
      this.clearKeyword();
      return;
    }
  },

  onSearch() {
    const q = (this.data.keyword || '').trim();
    if (!q) {
      wx.showToast({ title: '请输入关键词', icon: 'none' });
      return;
    }
    this.runSearch(q, '');
  },

  /** 统一入口：收键盘 → 记录历史 → 重置分页 → 拉取 */
  runSearch(q, field) {
    // 点「搜索」按钮不会像 confirm 那样自动收键盘；不主动收会挡住刚出来的结果。
    wx.hideKeyboard();
    store.addSearch(q, field);
    // 递增 token 作废旧关键词的在途请求，避免旧响应覆盖新搜索结果
    this._searchToken = (this._searchToken || 0) + 1;
    this.setData({
      keyword: q,
      field: field || '',
      history: recentSearches(),
      searched: true,
      // loading 由 fetch() 自己置位；这里不能提前设 true，否则 fetch 的防重判断会直接 return
      loading: false,
      error: '',
      results: [],
      page: 1,
      total: 0,
      noMore: false
    }, () => {
      // 结果态搜索框已带吸顶 padding，渲染后量一次高度供贴顶占位用
      sticky.measure(this, '.search-box');
      this.fetch();
    });
  },

  /** 名句 / 意象：全文搜含该词的诗 */
  onSuggestTap(e) {
    const q = e.currentTarget.dataset.q;
    this.runSearch(q, '');
  },

  onHistoryTap(e) {
    const d = e.currentTarget.dataset;
    if (!d.q) return;
    // 记住当时是「按诗人」还是全文搜，回点历史才是同一条搜索
    this.runSearch(d.q, d.field || '');
  },

  /** 清除搜索结果，回到发现页 */
  backToDiscover() {
    this._searchToken = (this._searchToken || 0) + 1;
    this.setData({
      searched: false, keyword: '', field: '',
      results: [], error: '', loading: false, page: 1, total: 0, noMore: false
    });
  },

  /** 搜索失败后重试：不重复写历史，只重拉当前关键词 */
  retrySearch() {
    const q = (this.data.keyword || '').trim();
    if (!q) { this.backToDiscover(); return; }
    this._searchToken = (this._searchToken || 0) + 1;
    this.setData({ results: [], page: 1, total: 0, noMore: false, error: '' }, () => this.fetch());
  },

  /** 触底加载下一页 */
  onReachBottom() {
    if (this.data.searched && !this.data.loading && !this.data.noMore) this.fetch();
  },

  /** 下拉刷新：回到第一页重搜当前关键词 */
  onPullDownRefresh() {
    const q = (this.data.keyword || '').trim();
    if (!q) {
      this.setData({ history: recentSearches() });
      wx.stopPullDownRefresh();
      return;
    }
    this._searchToken = (this._searchToken || 0) + 1;
    this.setData({ results: [], page: 1, total: 0, noMore: false, error: '' }, () => {
      Promise.resolve(this.fetch()).then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh());
    });
  },

  async fetch() {
    const q = (this.data.keyword || '').trim();
    if (!q || this.data.loading || this.data.noMore) return;
    const token = this._searchToken || 0;
    const page = this.data.page;
    this.setData({ loading: true, error: '' });
    try {
      const res = await api.searchPoemsPage(q, {
        page,
        page_size: this.data.pageSize,
        field: this.data.field || undefined
      });
      if (token !== this._searchToken) return; // 关键词已变，丢弃旧响应
      // 后端超时返回的是空列表而不是错误，得靠 timedOut 区分「库里没有」和「搜得慢」。
      // 第一页直接给重试文案；翻页超时则保留已加载的列表，停止继续触底。
      if (res && res.timedOut) {
        if (page === 1) {
          this.setData({ loading: false, results: [], total: 0, noMore: false, error: '搜得慢，再试一次' });
        } else {
          this.setData({ loading: false, noMore: true });
          wx.showToast({ title: '搜得慢，再试一次', icon: 'none' });
        }
        return;
      }
      const existing = {};
      this.data.results.forEach((p) => { existing[p.id] = true; });
      const fresh = (res.list || []).filter((p) => {
        if (!p || !p.id || existing[p.id]) return false;
        existing[p.id] = true;
        return true;
      }).map((p) => Object.assign({}, p, {
        // 命中片段预计算好，WXML 只负责上色，不在渲染层做字符串处理
        titleParts: splitHit(p.title, q),
        authorParts: splitHit(p.author && p.author.name, q),
        contentParts: splitHit(p.content && p.content[0], q)
      }));
      const noMore = (res.list || []).length < this.data.pageSize || (res.pages > 0 && page >= res.pages);
      const patch = { total: res.total || 0, page: page + 1, noMore, loading: false };
      if (page === 1) {
        patch.results = fresh;
      } else {
        // 追加只按路径写入新切片，不重发整张列表：整张重发会重排整页，吸顶的搜索框每次都要重算 sticky 位置而闪一下
        const base = this.data.results.length;
        fresh.forEach((p, i) => { patch['results[' + (base + i) + ']'] = p; });
      }
      this.setData(patch);
    } catch (e) {
      if (token !== this._searchToken) return;
      this.setData({ loading: false, error: fmt.friendlyError(e) });
    }
  },

  clearHistory() {
    store.clearSearches();
    this.setData({ history: [] });
    wx.showToast({ title: '已清空', icon: 'none', duration: 800 });
  },

  /** 空结果出口：换个词（回到发现态，保留键盘入口）/ 按诗人找 / 去飞花令 */
  searchAgain() { this.clearKeyword(); },

  searchByAuthor() {
    const q = (this.data.keyword || '').trim();
    if (!q) { this.clearKeyword(); return; }
    this.runSearch(q, 'author');
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` });
  },

  goFeihualing() {
    wx.navigateTo({ url: '/pages/feihualing/feihualing' });
  },

  goPlace() {
    wx.navigateTo({ url: '/pages/place/place' });
  },

  /** 按朝代翻：切到诗册并摘掉所有签回到朝代总览，不在本页复制一套分类 */
  goCategory() {
    const pages = getCurrentPages();
    const cat = pages.find((p) => (p.route || p.__route__) === 'pages/category/category');
    if (cat && typeof cat.clearFilters === 'function') cat.clearFilters();
    wx.switchTab({ url: '/pages/category/category' });
  },

  /** 再点「寻句」tab：回到顶部 */
  onTabRetap() { wx.pageScrollTo({ scrollTop: 0, duration: 200 }); },

  onShareAppMessage() {
    return { title: '云寻诗 · 搜诗句找全诗', path: '/pages/search/search' };
  }
});

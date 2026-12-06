const userdata = require('../../services/userdata');
const fmt = require('../../utils/format');

/**
 * 我的收藏 / 我的浏览：独立列表页，滚动分页加载（无 50 条上限）。
 * mode=fav 走 /favorites，mode=history 走 /histories；两者列表项形状一致。
 * 这里只分页渲染，不写内存镜像（getHistory()/isFavorite() 的同步依赖保持原样）；
 * 移除/清空仍走 userdata 写接口，成功后同步修正内存镜像。
 */
const PAGE_SIZE = 20;

/** 相对时间：今天/昨天/M月D日（跨年带年份）。时间缺失或无效返回空串，不渲染 */
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
  const md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  return d.getFullYear() === now.getFullYear() ? md : (d.getFullYear() + '年' + md);
}

/** 列表行补 time 字段（仅浏览记录有 viewedAt），供模板渲染相对时间 */
function withTime(rows) {
  return (rows || []).map((r) => Object.assign({}, r, { time: fmtTime(r.viewedAt) }));
}

Page({
  data: {
    mode: 'fav',
    title: '我的收藏',
    list: [],
    page: 1,
    total: 0,
    noMore: false,
    loading: false,
    loadError: '',
    initializing: true, // 首屏等登录镜像期间显示转圈，不闪「还没有收藏/浏览记录」
    pageSize: PAGE_SIZE
  },

  async onLoad(options) {
    // 写入（收藏/浏览）只会递增 globalData.userDataVersion；onShow 据此判断是否真变了，
    // 避免每次切页都发一次第一页请求。同步初始化，保证紧随其后的首次 onShow 不误刷。
    const app = getApp();
    this._userDataVersion = (app && app.globalData && app.globalData.userDataVersion) || 0;
    const mode = (options && options.mode) === 'history' ? 'history' : 'fav';
    const title = mode === 'history' ? '浏览记录' : '我的收藏';
    this.setData({ mode, title });
    wx.setNavigationBarTitle({ title });
    // 等静默登录换稳定 userId，否则分页请求会拿到旧 ID 的空数据
    await userdata.ready().catch(() => {});
    // 首屏优先用内存镜像（app 启动 / 我的页已加载），零请求；镜像没就绪才走分页接口
    const cached = userdata.firstPageFromCache(mode, this.data.pageSize);
    if (cached) {
      this.setData({
        list: withTime(cached.list), total: cached.total, page: 1,
        noMore: cached.page <= cached.pages, loading: false, initializing: false
      });
    } else {
      await this.fetchPage(1, false);
      this.setData({ initializing: false });
    }
  },

  /** 从详情返回时，若收藏/浏览确实变了（版本号递增）才重拉第一页；单纯切页不发请求 */
  onShow() {
    const app = getApp();
    const v = (app && app.globalData && app.globalData.userDataVersion) || 0;
    if (v === this._userDataVersion) return;
    this._userDataVersion = v;
    // 作废旧请求并清 loading：否则在途触底请求会让 fetchPage 首行的 loading 判断吞掉重拉
    this._token = (this._token || 0) + 1;
    this.setData({ list: [], page: 1, noMore: false, loading: false }, () => this.fetchPage(1, false));
  },

  /** 拉一页；append=true 触底追加。实例级 token 丢弃切换模式/下拉时的旧请求 */
  async fetchPage(page, append) {
    if (this.data.loading) return;
    if (!append && page > 1 && this.data.noMore) return;
    const token = (this._token || 0) + 1;
    this._token = token;
    this.setData({ loading: true, loadError: '' });
    try {
      const fetch = this.data.mode === 'history'
        ? userdata.fetchHistoriesPage
        : userdata.fetchFavoritesPage;
      const res = await fetch(page, this.data.pageSize);
      if (token !== this._token) return;
      const rows = withTime((res && res.list) || []);
      const total = Number(res && res.total) || 0;
      const pages = Number(res && res.pages) || 0;
      const list = append ? (this.data.list || []).concat(rows) : rows;
      const noMore = pages > 0 ? page >= pages : (total > 0 ? list.length >= total : true);
      this.setData({ list, total, page, noMore, loading: false });
    } catch (e) {
      if (token !== this._token) return;
      this.setData({ loading: false, loadError: fmt.friendlyError(e) });
    }
  },

  retry() { this.fetchPage(1, false); },

  onReachBottom() {
    if (this.data.noMore || this.data.loading) return;
    this.fetchPage(this.data.page + 1, true);
  },

  onPullDownRefresh() {
    // 作废旧请求并清 loading：否则下拉时上一请求（尤其触底 append）在途，
    // fetchPage 首行的 loading 判断会直接吞掉刷新，旧请求返回后把第 2 页当成第 1 页写入。
    this._token = (this._token || 0) + 1;
    this.setData({ list: [], page: 1, noMore: false, loading: false }, () => {
      Promise.resolve(this.fetchPage(1, false))
        .then(() => wx.stopPullDownRefresh())
        .catch(() => wx.stopPullDownRefresh());
    });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (id != null && id !== '') wx.navigateTo({ url: `/pages/detail/detail?id=${id}` });
    else wx.showToast({ title: '暂未收录该诗', icon: 'none' });
  },

  /** 空态去处：收藏空 → 去寻句搜一首；浏览记录空 → 回首页读今日一诗 */
  goDiscover() {
    wx.switchTab({ url: this.data.mode === 'history' ? '/pages/index/index' : '/pages/search/search' });
  },

  /** 长按一行：弹出「移除」动作菜单。菜单项本身带诗题，就是收藏侧的确认步骤，不再叠一层 modal */
  onRowLongPress(e) {
    const id = e.currentTarget.dataset.id;
    const poem = this.data.list.find((p) => String(p.poemId) === String(id));
    if (!poem) return;
    const isFav = this.data.mode === 'fav';
    wx.showActionSheet({
      itemList: [isFav ? '移除收藏「' + (poem.poemTitle || '这首诗') + '」' : '移除这条记录'],
      itemColor: '#8a3428',
      success: (r) => {
        if (r.tapIndex === 0) this.removeItem({ currentTarget: { dataset: { id } } }, true);
      }
    });
  },

  /** 移除单条：写操作走 userdata（会同步内存镜像），本地列表按 poemId 摘除并回退 total。
      收藏是误删成本高的一侧，长按菜单项带诗题已承担确认；外部若直接调用（skipConfirm=false）仍走 modal。 */
  async removeItem(e, skipConfirm) {
    const id = e.currentTarget.dataset.id;
    if (this.data.mode === 'fav' && !skipConfirm) {
      const poem = this.data.list.find((p) => String(p.poemId) === String(id));
      const confirmed = await new Promise((resolve) => {
        wx.showModal({
          title: '移除收藏',
          content: '确定移除「' + ((poem && poem.poemTitle) || '这首诗') + '」？',
          success: (r) => resolve(!!r.confirm),
          fail: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    try {
      if (this.data.mode === 'history') await userdata.removeHistory(id);
      else {
        const poem = this.data.list.find((p) => String(p.poemId) === String(id));
        if (!poem) return;
        await userdata.toggleFavorite(Object.assign({}, poem, { id: poem.poemId || poem.id }));
      }
      this.setData({
        list: this.data.list.filter((p) => String(p.poemId) !== String(id)),
        total: Math.max(0, this.data.total - 1)
      });
      wx.showToast({ title: '已移除', icon: 'none' });
    } catch (err) {
      wx.showToast({ title: '移除失败：' + fmt.friendlyError(err), icon: 'none' });
    }
  },

  clearHistory() {
    if (this.data.mode !== 'history') return;
    wx.showModal({
      title: '清空浏览记录',
      content: '确定清空吗？收藏不受影响。',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await userdata.clearHistory();
          this.setData({ list: [], total: 0, page: 1, noMore: false });
          wx.showToast({ title: '已清空', icon: 'none' });
        } catch (err) {
          wx.showToast({ title: '清空失败：' + fmt.friendlyError(err), icon: 'none' });
        }
      }
    });
  }
});

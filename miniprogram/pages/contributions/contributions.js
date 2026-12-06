const api = require('../../services/poetry');
const ugc = require('../../services/contribution');
const haptic = require('../../utils/haptic');
const sticky = require('../../utils/sticky');
const store = require('../../utils/store');
const userdata = require('../../services/userdata');
const fmt = require('../../utils/format');

const PAGE_SIZE = 20;
/** 展示用 tab：tags 不单独成 tab，并入创作背景（与详情页一致） */
const TAB_KEYS = ['translation', 'appreciation', 'annotation', 'intro', 'place', 'authorBio'];

function timeText(ts) {
  // 与详情页一致：兼容后端 ISO 字符串与本地数字时间戳
  const t = typeof ts === 'number' ? ts : (ts ? Date.parse(ts) : Date.now());
  if (!isFinite(t)) return '';
  const d = Date.now() - t;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  if (d < 2592000000) return Math.floor(d / 86400000) + ' 天前';
  return new Date(t).toLocaleDateString('zh-CN');
}

function payloadToText(payload, type) {
  if (payload === null || payload === undefined) return '';
  if (type === 'array') return (Array.isArray(payload) ? payload : [payload]).join('\n');
  if (type === 'places') {
    return (Array.isArray(payload) ? payload : []).map((p) => {
      const parts = [p.name];
      if (p.city) parts.push(p.city);
      if (p.desc) parts.push(p.desc);
      return parts.join(' · ');
    }).join('\n');
  }
  return String(payload);
}

/** 三行折叠：判定与截断共用同一个行宽口径（与详情页 cutAtThirdLine 同源），
 *  纯函数不量 DOM——切 tab、分页追加、点赞后重排都不会出现「截断了却没按钮」。
 *  30rpx 正文在约 686rpx 行宽下每行约 22 字；显式换行按原文另起一行。 */
const LINE_CHARS = 22;
/** 第三行末尾给「…展开全文」预留 5 字（与详情页 TAIL_RPX 同一思路），
 *  否则 inline 的朱砂按钮会被挤到第四行，看起来像凭空多出一行。 */
const TAIL_CHARS = 5;
function foldOf(text) {
  const s = String(text || '');
  let line = 1, used = 0, cut = -1, l3 = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\n') {
      line++; used = 0;
      if (line === 3) l3 = i + 1;
      if (line > 3) { cut = i; break; }
      continue;
    }
    used++;
    if (used > LINE_CHARS) {
      line++; used = 1;
      if (line === 3) l3 = i;
      if (line > 3) { cut = i; break; }
    }
  }
  if (cut < 0) return { need: false, short: s };
  // 预留只作用在第三行内；l3 是第三行起点，避免回退把第二行也砍掉
  const end = Math.max(l3, cut - TAIL_CHARS);
  return { need: true, short: s.slice(0, end).replace(/[\s，。、；：,.;:]+$/, '') + '…' };
}

/** 官方字段基准：优先复用详情页算好的（含本地注解库 / 诗人小传兜底），保证三处判定一致 */
function officialOf(poemId, poem) {
  const app = getApp();
  const shared = app && app.globalData && app.globalData.poemOfficial
    ? app.globalData.poemOfficial[String(poemId)] : null;
  if (shared) return shared;
  return poem ? {
    translation: poem.translation || '',
    appreciation: poem.appreciation || '',
    annotation: poem.annotation || [],
    place: poem.places || [],
    authorBio: (poem.authorDetail && poem.authorDetail.bio) || '',
    tags: poem.tags || [],
    intro: poem.intro || ''
  } : {};
}

Page({
  data: {
    poemId: '',
    poemTitle: '',
    active: 'translation',
    tabs: [],
    official: null,
    officialText: '',
    list: [],
    page: 1,
    total: 0,
    noMore: false,
    loading: false,
    pageSize: PAGE_SIZE,
    mineMode: '',
    pageTitle: '',
    stuck: false,       // tab 栏已贴顶（fixed）
    barH: 0,            // tab 栏实测高度（px），贴顶后占位块用它补高度；tab 列表异步渲染，首次贴顶时量
    emptyText: '这一项还没有用户补充',
    emptyHint: '成为第一个补齐的人'
  },

  onLoad(options) {
    const poemId = (options && options.poemId) || '';
    const requested = (options && options.section) || 'translation';
    // tags 并入 intro；非法/被去掉的 section 回退到译文
    const normalized = requested === 'tags' ? 'intro' : requested;
    const mineMode = (options && options.mode) || '';
    const mine = mineMode === 'mine' || mineMode === 'fav' || mineMode === 'liked';
    // 「我的补充 / 收藏的补充 / 我点赞的补充」默认「全部」，再用顶部 tabs 按模块筛选
    const active = mine ? 'all' : (TAB_KEYS.indexOf(normalized) >= 0 ? normalized : 'translation');
    const title = mineMode === 'fav' ? '我收藏的补充'
      : mineMode === 'liked' ? '我点赞的补充' : '我的补充';
    this.setData({
      poemId, active, mineMode: mine ? mineMode : '',
      pageTitle: mine ? title : '',
      tabs: mine ? this.mineTabs() : [],
      emptyText: mineMode === 'fav' ? '还没有收藏的补充'
        : mineMode === 'liked' ? '还没有点赞过补充'
          : (mineMode === 'mine' ? '你还没有提交过补充' : '这一项还没有用户补充'),
      emptyHint: mine ? '切换上方分类，或去诗词详情用 AI 补齐资料' : '成为第一个补齐的人'
    });
    if (mine) wx.setNavigationBarTitle({ title });
    this._reqToken = 0;
    this._loaded = false;
    const app = getApp();
    this._ugcVersion = (app && app.globalData && app.globalData.ugcVersion) || 0;
    this.loadAll();
  },

  onReady() {
    // tab 栏吸顶（机制见 utils/sticky.js）。tabs 在 loadAll 后才渲染，高度不在这里预量，
    // 由 sticky.watch 在首次贴顶时量（tab 栏无透明 padding，晚一两帧看不出）
    this._stickyWatch = sticky.watch(this, { sentinel: '.tabs-sentinel', bar: '.tabs-wrap' });
  },

  onUnload() {
    if (this._stickyWatch) this._stickyWatch.disconnect();
  },

  onShow() {
    // onLoad 之后紧跟一次 onShow：首次跳过。
    // 之后只有 UGC 版本真的变了（提交/点赞/收藏补充）才重拉，
    // 单纯从详情页浏览返回不再重复请求第一页。
    if (!this._loaded) { this._loaded = true; return; }
    const app = getApp();
    const v = (app && app.globalData && app.globalData.ugcVersion) || 0;
    if (v !== this._ugcVersion) {
      this._ugcVersion = v;
      this.loadAll();
    }
  },

  loadAll() {
    return this.data.mineMode ? this.loadMine() : this.loadOverview();
  },

  /** 强制刷新：点赞/收藏取消后调用。绕过 loading 锁，否则在途请求会让刷新被静默吞掉，
   *  已取消的条目仍留在列表里。先递增 token 作废旧请求，再清 loading 重新拉第一页。 */
  forceReload() {
    ++this._reqToken;
    this._tagsTotal = undefined;
    this.setData({ list: [], page: 1, total: 0, noMore: false, loading: false }, () => this.load());
  },

  poemTitleOf(id) {
    const p = userdata.getHistory().find((x) => String(x.poemId || x.id) === String(id));
    return p ? (p.poemTitle || p.title) : '';
  },

  /** 「我的补充」顶部 tabs：全部 + 6 个模块；条数统一看列表区「共 n 条」，tab 不重复显示 */
  mineTabs() {
    const tabs = [{ key: 'all', label: '全部' }];
    TAB_KEYS.forEach((key) => {
      const meta = ugc.SECTIONS.find((s) => s.key === key);
      tabs.push({ key, label: meta ? meta.label : key });
    });
    return tabs;
  },

  async loadOverview() {
    const token = ++this._reqToken;
    // 先渲染后增强：诗题只用于展示，同步镜像没有就走 getPoemById，
    // 与 ugc.overview 一样不必等 userdata.ready()，避免首屏被镜像卡住
    const history = userdata.getHistory();
    let poem = history.find((p) => String(p.poemId || p.id) === String(this.data.poemId));
    if (!poem && this.data.poemId) {
      try { poem = await api.getPoemById(this.data.poemId); } catch (e) {}
    }
    if (token !== this._reqToken) return;
    this._official = officialOf(this.data.poemId, poem);
    this.setData({ poemTitle: poem ? poem.title : '' });

    const ov = await ugc.overview({ poemId: this.data.poemId });
    if (token !== this._reqToken) return;
    const tabs = TAB_KEYS.map((key) => {
      const meta = ugc.SECTIONS.find((s) => s.key === key);
      return { key, label: meta ? meta.label : key };
    });
    this.setData({ tabs });
    return this.resetAndLoad();
  },

  /** 每次切换查询条件都递增 token，旧请求返回后直接丢弃，避免串数据 */
  resetAndLoad() {
    ++this._reqToken;
    this._tagsTotal = undefined; // 换诗/换 tab 后重新统计 tags 总数
    if (!this.data.mineMode) this.updateOfficial();
    // loading 必须复位：否则切 tab 时旧请求还在飞，load() 会被 loading 锁挡住
    this.setData({ list: [], page: 1, total: 0, noMore: false, loading: false });
    return this.load();
  },

  updateOfficial() {
    const meta = ugc.SECTIONS.find((s) => s.key === this.data.active) || ugc.SECTIONS[0];
    const v = this._official ? this._official[meta.key] : null;
    const has = Array.isArray(v) ? v.length > 0 : !!v;
    this.setData({
      official: has ? { label: meta.label } : null,
      officialText: has ? payloadToText(v, meta.type) : ''
    });
  },

  /** 「我的」入口：本人补充/收藏的补充/点赞的补充，滚动分页（append=true 触底追加） */
  async loadMine(append) {
    if (this.data.loading || (append && this.data.noMore)) return;
    const token = ++this._reqToken;
    this.setData({ loading: true });
    try {
      const mode = this.data.mineMode === 'mine' ? 'contrib' : this.data.mineMode;
      const page = append ? this.data.page + 1 : 1;
      const res = await ugc.minePage(mode, page, this.data.pageSize, this.data.active);
      if (token !== this._reqToken) return;
      const rows = (res && res.list) || [];
      const items = rows.map((c) => {
        const meta = ugc.SECTIONS.find((s) => s.key === c.section) || { label: c.section, type: 'string' };
        const text = payloadToText(c.payload, meta.type);
        const f = foldOf(text);
        return Object.assign({}, c, {
          text,
          shortText: f.short,
          needFold: f.need,
          expanded: false,
          sectionLabel: meta.label,
          poemTitle: c.poemTitle || this.poemTitleOf(c.poemId) || '未命名诗词',
          avatarText: (c.authorName || '诗').slice(0, 1),
          timeText: timeText(c.createdAt)
        });
      });
      const total = Number(res && res.total) || 0;
      const pages = Number(res && res.pages) || 0;
      const list = append ? (this.data.list || []).concat(items) : items;
      const noMore = pages > 0 ? page >= pages : (total > 0 ? list.length >= total : true);
      this.setData({ list, total, page, noMore, loading: false });
    } catch (e) {
      if (token !== this._reqToken) return;
      this.setData({ loading: false });
      wx.showToast({ title: fmt.friendlyError(e), icon: 'none' });
    }
  },

  async load() {
    if (this.data.mineMode) return this.loadMine();
    if (this.data.loading || this.data.noMore) return;
    const token = this._reqToken;
    const active = this.data.active;
    const meta = ugc.SECTIONS.find((s) => s.key === active) || ugc.SECTIONS[0];
    const page = this.data.page;
    this.setData({ loading: true });
    try {
      const res = await ugc.list({
        poemId: this.data.poemId,
        section: active,
        page,
        pageSize: this.data.pageSize
      });
      if (token !== this._reqToken) return;
      const decorate = (c, type) => {
        const text = payloadToText(c.payload, type);
        const f = foldOf(text);
        return Object.assign({}, c, {
          text,
          shortText: f.short,
          needFold: f.need,
          expanded: false,
          sectionLabel: ugc.sectionLabel(c.section),
          avatarText: (c.authorName || '诗').slice(0, 1),
          timeText: timeText(c.createdAt)
        });
      };
      let items = (res.list || []).map((c) => decorate(c, meta.type));
      // 创作背景 tab：把并入的 tags 记录拼在第一页头部（tags 极少，单独一次请求）。
      // tags 总数缓存到 _tagsTotal：原来只在第 1 页累加，触底翻到第 2 页时 total 回退成
      // 只有背景条数，出现"共 25 条"却显示 30 条的矛盾。
      let total = res.total || 0;
      if (active === 'intro') {
        if (page === 1 || this._tagsTotal === undefined) {
          try {
            const t = await ugc.list({ poemId: this.data.poemId, section: 'tags', page: 1, pageSize: 20 });
            if (token !== this._reqToken) return;
            if (page === 1) {
              const tags = (t.list || []).map((c) => decorate(c, 'array'));
              items = tags.concat(items);
            }
            this._tagsTotal = t.total || 0;
          } catch (e) { /* tags 拉取失败不影响背景列表 */ }
          if (token !== this._reqToken) return;
        }
        total += this._tagsTotal || 0;
      }
      this.setData({
        list: page === 1 ? items : this.data.list.concat(items),
        total,
        page: page + 1,
        noMore: (res.list || []).length < this.data.pageSize || (res.pages > 0 && page >= res.pages),
        loading: false
      });
    } catch (e) {
      if (token !== this._reqToken) return;
      this.setData({ loading: false });
      wx.showToast({ title: fmt.friendlyError(e), icon: 'none' });
    }
  },

  switchTab(e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.active) return;
    this.setData({ active: key });
    this.resetAndLoad();
  },

  async toggleUgcLike(e) {
    const id = e.currentTarget.dataset.id;
    // 连点锁：同一条的点赞在途时忽略后续点击，避免连发 toggle 把状态翻回去
    const lockKey = 'like:' + id;
    if (!this._toggleBusy) this._toggleBusy = {};
    if (this._toggleBusy[lockKey]) return;
    this._toggleBusy[lockKey] = true;
    try {
      const cur = (this.data.list || []).find((c) => String(c.sourceId) === String(id));
      const r = await ugc.toggleLike(id, !(cur && cur.liked));
      haptic.light();
      // 在「我点赞的补充」里取消点赞，条目要立刻消失（与「我收藏的补充」取消收藏一致）
      if (this.data.mineMode === 'liked' && r && r.liked === false) {
        wx.showToast({ title: '已取消点赞', icon: 'none' });
        this.forceReload();
        return;
      }
      // 点赞会改变排序，回到第一页重新取
      if (this.data.mineMode) this.forceReload();
      else this.resetAndLoad();
    } catch (err) {
      wx.showToast({ title: fmt.friendlyError(err), icon: 'none' });
    } finally {
      this._toggleBusy[lockKey] = false;
    }
  },

  async toggleUgcFav(e) {
    const id = e.currentTarget.dataset.id;
    // 连点锁：同上的收藏版，防止快速双击把状态翻回原值
    const lockKey = 'fav:' + id;
    if (!this._toggleBusy) this._toggleBusy = {};
    if (this._toggleBusy[lockKey]) return;
    this._toggleBusy[lockKey] = true;
    try {
      const cur = (this.data.list || []).find((c) => String(c.sourceId) === String(id));
      const r = await ugc.toggleFav(id, !(cur && cur.faved));
      haptic.light();
      // 在「我收藏的补充」里取消收藏，条目要立刻消失
      if (this.data.mineMode === 'fav' && !r.faved) {
        wx.showToast({ title: '已取消收藏', icon: 'none' });
        this.forceReload();
        return;
      }
      const list = this.data.list.map((c) => c.sourceId === id ? Object.assign({}, c, { faved: r.faved }) : c);
      this.setData({ list });
      wx.showToast({ title: r.faved ? '已收藏' : '已取消收藏', icon: 'none' });
    } catch (err) {
      wx.showToast({ title: fmt.friendlyError(err), icon: 'none' });
    } finally {
      this._toggleBusy[lockKey] = false;
    }
  },

  /** 展开 / 收起某一条长补充：与详情页 toggleFold 同源，短文本（没溢出）点了不响应；
   *  只翻转这一条，不重拉列表、不影响其它条目。点正文或点朱砂按钮都走这里。 */
  toggleUgcExpand(e) {
    const id = e.currentTarget.dataset.id;
    const list = (this.data.list || []).map((c) =>
      (String(c.sourceId) === String(id) && c.needFold)
        ? Object.assign({}, c, { expanded: !c.expanded }) : c);
    this.setData({ list });
  },

  onPullDownRefresh() {
    Promise.resolve(this.loadAll())
      .then(() => wx.stopPullDownRefresh())
      .catch(() => wx.stopPullDownRefresh());
  },

  onReachBottom() {
    if (this.data.mineMode) return this.loadMine(true);
    this.load();
  },

  goPoemDetail(e) {
    const { id, section } = e.currentTarget.dataset;
    if (!id) return;
    // 带上这条补充的 section，让详情页直接激活对应 tab；tags 已并入创作背景 tab
    const tab = section === 'tags' ? 'intro' : (section || '');
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}${tab ? '&section=' + tab : ''}` });
  },

  goContribute() {
    wx.navigateTo({
      url: `/pages/contribute/contribute?poemId=${this.data.poemId}&section=${this.data.active}`
    });
  }
});

const api = require('../../services/poetry');
const notes = require('../../services/annotations');
const context = require('../../services/context');
const store = require('../../utils/store');
const userdata = require('../../services/userdata');
const poemUtil = require('../../utils/poem');
const pinyin = require('../../services/pinyin');
const tts = require('../../services/tts');
const ugc = require('../../services/contribution');
const haptic = require('../../utils/haptic');
const fmt = require('../../utils/format');
const sticky = require('../../utils/sticky');
const app = getApp();

function timeText(ts) {
  // 后端 decorate() 返回的是 ISO 字符串（JSON 序列化 Date），本地适配器返回数字时间戳。
  // 原来直接 Date.now() - ts 遇到字符串得 NaN，所有比较为 false → 永远只显示绝对日期。
  const t = typeof ts === 'number' ? ts : (ts ? Date.parse(ts) : Date.now());
  if (!isFinite(t)) return '';
  const d = Date.now() - t;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  if (d < 2592000000) return Math.floor(d / 86400000) + ' 天前';
  return new Date(t).toLocaleDateString('zh-CN');
}

/** 资料区内部组装顺序（7 个 section 的 block 都要建，tags 用于并入背景 tab） */
const SECTION_ORDER = ['authorBio', 'place', 'translation', 'appreciation', 'annotation', 'tags', 'intro'];
/** 详情页 6 个 tab：tags 不单独成 tab，并入 intro（创作背景） */
const TAB_KEYS = ['translation', 'appreciation', 'annotation', 'intro', 'place', 'authorBio'];
const TAB_LABELS = {
  translation: '译文', appreciation: '赏析', annotation: '注释',
  intro: '创作背景', place: '诗中地', authorBio: '诗人小传'
};
const TAB_PAGE_SIZE = 20; // 诗友补充每页条数（与全站列表分页一致）

/* 是否溢出由渲染后量真实高度决定（见 measureFolds），避免误判。
   截断点由 poemUtil.cutAtThirdLine 按真实行宽计算（与首页诗人小传 / 我的补充列表同源）：
   让省略号紧贴第三行末尾正文，「…展开全文」作为普通文字紧随其后。 */
const cutAtThirdLine = poemUtil.cutAtThirdLine;

function payloadToText(payload, type) {
  if (payload === null || payload === undefined) return '';
  if (type === 'array') return (Array.isArray(payload) ? payload : [payload]).join('\n');
  if (type === 'places') {
    const arr = Array.isArray(payload) ? payload : [payload];
    return arr.map((p) => [p.name, p.city, p.desc].filter(Boolean).join(' · ')).join('\n');
  }
  return String(payload);
}

Page({
  data: {
    id: null,
    tabScrollLeft: 0,   // 资料 tab 栏 scroll-left（px）：选中 tab 滚到正中
    stuck: false,       // tab 栏已贴顶（fixed）
    barH: 0,            // tab 栏实测高度（px），贴顶后占位块用它补高度
    poem: null,
    note: null,
    placeLinked: false,
    isFav: false,
    loading: true,
    error: '',
    showNote: false,
    sceneImage: '',
    authorBrief: null,
    plines: [],
    pinyinOn: false,
    feiChar: '',
    speaking: false,
    ttsSupported: false,
    ugcBlocks: {},
    sections: [],
    // tabs 切换态：WXML 只渲染当前 tab，缓存放 this._tabCache（非响应式）
    tabs: [],
    activeTab: 'translation',
    curBlock: null,
    curList: [],
    curPage: 1,
    curNoMore: false,
    curLoading: false,
    curOfficialTags: [],
    ugcSource: 'local',
    // 卡片折叠：fold=是否展开，foldNeeded=是否溢出（按量到的行宽判定），foldText=第3行截断文本
    fold: { translation: false, appreciation: false, annotation: false, place: false, authorBio: false, tags: false, intro: false },
    foldNeeded: {},
    foldText: {},
    ugcNeed: {},
    ugcFold: {},
    ugcFoldText: {}
  },

  /** 两帧量高：完整高度 vs 截断高度，差值 >2rpx 才认为是真溢出 */
  /** 量行宽 → 按真实行宽判定折叠并生成截断文本（数据驱动，切 tab 不再时开时合）。
   *  旧实现用 full→clamped→done 两帧高度测量，measuring 是全局单值：切 tab、后台补全、
   *  触底加载三处都会调它并互相作废 token，作废时 measuring 停在 clamped 中间态——
   *  正文被截断却没有「展开全文」按钮（按钮旧条件是 measuring === 'done'），
   *  同一 tab 时而是全文、时而截断。现在可见性完全交给 foldNeeded/fold 数据，
   *  宽度量一次后缓存复用，没有易碎的测量状态机。 */
  measureFolds() {
    const token = (this._measureToken || 0) + 1;
    this._measureToken = token;
    // 先用缓存宽度同步判一次：切 tab 时直接带出正确折叠态，不先闪一下全文再截断。
    this.buildFoldText();
    try {
      const query = wx.createSelectorQuery();
      query.selectAll('.fold-body').fields({ dataset: true, size: true }, (res) => {
        if (token !== this._measureToken) return;
        const widths = this._foldWidths || {};
        (res || []).forEach((r) => {
          if (!r || !r.dataset || !r.width) return;
          const key = r.dataset.foldKey ? 'k:' + r.dataset.foldKey
            : (r.dataset.foldId ? 'u:' + r.dataset.foldId : '');
          if (key) widths[key] = r.width;
        });
        this._foldWidths = widths;
        this.buildFoldText();
      });
      query.exec();
    } catch (e) { /* 测量失败：沿用缓存宽度的判定，不阻塞阅读 */ }
  },

  /** 按量到的行宽算第 3 行截断点，生成收起态显示文本（末尾带 …，按钮紧跟其后）。
      中文按字号宽估算，英数按半宽；预留「…展开全文」6 字的宽度，保证它落在第 3 行末尾。 */
  buildFoldText() {
    const winW = wx.getWindowInfo ? wx.getWindowInfo().windowWidth : wx.getSystemInfoSync().windowWidth;
    const px2rpx = 750 / (winW || 375);
    const widths = this._foldWidths || {};
    const d = this.data;
    // 增量保留：只重写量到宽度的 key。没量过的 tab 沿用上次判定，切回来不会闪。
    const foldText = Object.assign({}, d.foldText);
    const ugcFoldText = Object.assign({}, d.ugcFoldText);
    const foldNeeded = Object.assign({}, d.foldNeeded);
    const ugcNeed = Object.assign({}, d.ugcNeed);
    const TAIL_RPX = 6 * 22 + 8; // 「展开全文」4 字 + 省略号占位，留足不换行

    // 返回 null = 该 key 没量到宽度，本轮不判定；否则给出是否溢出 + 截断文本。
    // 判定与截断共用 cutAtThirdLine，两者永不打架（旧实现两处口径不一致）。
    const build = (text, fontRpx, widthPx) => {
      if (!text || !widthPx) return null;
      const cut = cutAtThirdLine(text, fontRpx, widthPx * px2rpx, TAIL_RPX);
      if (cut < 0) return { need: false, text };
      return { need: true, text: text.slice(0, cut).replace(/[\s，。、；：]$/, '') + '…' };
    };

    // 官方文本已在 loadUgc 里统一按展示语言转好（sections[].officialText）
    (d.sections || []).forEach((sec) => {
      const font = (sec.key === 'translation' || sec.key === 'appreciation') ? 28 : 26;
      const r = build(sec.officialText, font, widths['k:' + sec.key]);
      if (!r) return;
      foldNeeded[sec.key] = r.need;
      if (r.need) foldText[sec.key] = r.text; else delete foldText[sec.key];
    });
    // 折叠对象是当前 tab 渲染出来的列表项；截断字号 26rpx 与 .fold-body 一致
    (d.curList || []).forEach((item) => {
      const r = build(item.text, 26, widths['u:' + item.sourceId]);
      if (!r) return;
      ugcNeed[item.sourceId] = r.need;
      if (r.need) ugcFoldText[item.sourceId] = r.text; else delete ugcFoldText[item.sourceId];
    });
    this.setData({ foldNeeded, ugcNeed, foldText, ugcFoldText });
  },

  /** 官方卡片展开 / 收起：只切当前这一张，其它卡片不受影响 */
  toggleFold(e) {
    const d = e.currentTarget.dataset;
    const key = d.key || d.foldKey;
    if (!key || !this.data.foldNeeded[key]) return;
    const next = Object.assign({}, this.data.fold);
    next[key] = !next[key];
    this.setData({ fold: next });
  },

  /** UGC 用户补充展开 / 收起：按来源 id 独立记录 */
  toggleUgcFold(e) {
    const d = e.currentTarget.dataset;
    const id = d.id || d.foldId;
    if (!id || !this.data.ugcNeed[id]) return;
    const next = Object.assign({}, this.data.ugcFold);
    next[id] = !next[id];
    this.setData({ ugcFold: next });
  },

  onShow() {
    // 注音开关全局共享：首页切换后进入详情要同步
    const po = store.getPinyin();
    if (po !== this.data.pinyinOn) {
      const patch = { pinyinOn: po };
      if (po && this.data.poem && this.data.plines && this.data.plines.length) {
        const first = this.data.plines[0] && this.data.plines[0].cells;
        if (first && first.length && !first[0].p) {
          patch.plines = poemUtil.toPlines(this.data.poem.content, this.data.poem.title, pinyin.annotate);
        }
      }
      this.setData(patch);
    }
    // 从贡献页 / 全量列表页返回时刷新点赞与新增内容。
    // 但只有 UGC 版本真的变了才重拉——单纯从别的页面浏览返回不该重复 overview + list。
    if (this.data.poem) {
      const app = getApp();
      const v = (app && app.globalData && app.globalData.ugcVersion) || 0;
      if (this._ugcVersion === undefined || v !== this._ugcVersion) {
        this.loadUgc();
      }
    }
  },

  /** 注音 / 不注音 一键切换 */
  togglePinyin() {
    const on = !this.data.pinyinOn;
    store.setPinyin(on);
    const patch = { pinyinOn: on };
    if (on && this.data.poem && this.data.plines && this.data.plines.length) {
      const first = this.data.plines[0] && this.data.plines[0].cells;
      if (first && first.length && !first[0].p) {
        patch.plines = poemUtil.toPlines(this.data.poem.content, this.data.poem.title, pinyin.annotate);
      }
    }
    this.setData(patch);
    wx.showToast({ title: on ? '已注音' : '已关闭注音', icon: 'none', duration: 800 });
  },

  onLoad(options) {
    const id = options.id;
    if (!id) {
      this.setData({ loading: false, error: '缺少诗词编号' });
      return;
    }
    // 从「我的补充」等列表跳来时带 section，直接激活对应 tab（不传则默认译文）
    // tags 不单独成 tab，并入创作背景；只认白名单，避免外部参数把 activeTab 设成非法值
    const wanted = options.section === 'tags' ? 'intro' : options.section;
    const activeTab = wanted && TAB_KEYS.indexOf(wanted) >= 0 ? wanted : 'translation';
    // id 可能是自建后端的 hex 字符串，也可能是旧 API 的数字；保持原始值，userdata 按字符串比较
    this.setData({ id, activeTab, isFav: false, ttsSupported: tts.isSupported(), pinyinOn: store.getPinyin() });
    // 正文与启动镜像并行：分享链接冷启动进来时，不该让 /bootstrap 挡住诗文主请求。
    // 收藏态仍等镜像就绪（isFavorite 依赖同步内存镜像），不会因此读到旧值。
    this.loadPoem();
    userdata.ready().then(() => {
      this.setData({ isFav: userdata.isFavorite(id) });
    }).catch((e) => {
      wx.showToast({ title: '用户数据加载失败：' + fmt.friendlyError(e), icon: 'none' });
    });
  },

  onUnload() {
    tts.stop();
    if (this._stickyWatch) this._stickyWatch.disconnect();
    if (this._loadObserver) {
      this._loadObserver.disconnect();
      this._loadObserver = null;
    }
  },

  onHide() {
    tts.stop();
  },

  /** 朗读本诗 */
  toggleSpeak() {
    if (!this.data.poem) return;
    if (this.data.speaking) {
      tts.stop();
      this.setData({ speaking: false });
      return;
    }
    if (!this.data.ttsSupported) {
      wx.showToast({
        title: '朗读未启用，需先在后台添加插件',
        icon: 'none',
        duration: 2500
      });
      return;
    }
    const text = tts.poemToSpeechText(this.data.poem);
    const self = this;
    const started = tts.speak(text, {
      onStart: function () { self.setData({ speaking: true }); },
      onStop: function () { self.setData({ speaking: false }); },
      onError: function () {
        self.setData({ speaking: false });
        wx.showToast({ title: '朗读失败，请重试', icon: 'none' });
      }
    });
    if (started) {
      wx.showToast({ title: '正在朗读', icon: 'none', duration: 800 });
    }
  },

  /** 看这位诗人的其他作品 */
  goMoreByAuthor() {
    const p = this.data.poem;
    if (!p) return;
    // category 是 tabBar 页面，navigateTo 无法跳转（点击无反应）；用 switchTab + 全局传参
    const name = p.author && p.author.name;
    if (!name) return;
    app.globalData.presetAuthor = name;
    wx.switchTab({
      url: '/pages/category/category',
      fail: function () {
        wx.showToast({ title: '跳转失败，请重试', icon: 'none' });
      }
    });
  },

  /** 用诗中某个字玩飞花令 */
  goFeihualing() {
    const ch = this.data.feiChar;
    if (!ch) return;
    wx.navigateTo({ url: `/pages/feihualing/feihualing?char=${encodeURIComponent(ch)}` });
  },

  async loadPoem() {
    // 并发 token：连续快速重试会产生两次 getPoemById，旧请求后返回会覆盖新内容。
    // 只有最后一次请求的响应允许写镜像。
    const token = (this._poemToken || 0) + 1;
    this._poemToken = token;
    this.setData({ loading: true, error: '' });
    try {
      const poem = await api.getPoemById(this.data.id);
      if (token !== this._poemToken) return;
      // 注解：优先用后端返回的译文/赏析（数据合并自多个开源源），本地课本注解库兜底
      const localNote = notes.findNote(poem.title) || {};
      const translation = poem.translation || localNote.translation || '';
      const appreciation = poem.appreciation || localNote.appreciation || '';
      const note = {
        translation,
        appreciation,
        keywords: (poem.tags && poem.tags.length) ? poem.tags : (localNote.keywords || [])
      };
      const hasNote = !!(note.translation || note.appreciation);
      const sceneImage = context.getSceneImage(poem.title);
      // 诗人小传：与首页同一套合并规则（context.getAuthorBrief）：后端档案优先、本地名诗人兜底
      const authorBrief = context.getAuthorBrief(poem);
      // 与首页一致：注音关闭时只拆字，55KB 字典不加载、不算 annotate；打开时补算
      const plines = poemUtil.toPlines(poem.content, poem.title,
        this.data.pinyinOn ? pinyin.annotate : pinyin.annotatePlain);
      // 从本诗正文随机取一个字，用于飞花令关联入口（意象字优先，保证搜得到）
      const feiChars = poemUtil.pickFeihuaChars(poem.content, 10);
      const feiChar = poemUtil.pickLingChar(feiChars);
      // 浏览记录直接写后端，不写本地；失败不阻断详情展示。
      // 写入仍等镜像就绪，避免 existed 判定失准导致统计虚增。
      userdata.ready().then(() => userdata.addHistory(poem)).catch((e) => console.warn('[detail] 浏览记录写入失败', e));
      // 换诗后所有卡片恢复收起态
      // 这首诗是否关联了地点（含官方种子 + 用户补充）：决定「地图导览」入口是否出现。
      // 不能只看官方区，否则只有用户补充地点的诗就没有地图入口。
      const placeLinked = Array.isArray(poem.places) && poem.places.length > 0;
      // 导航栏标题改为诗题：从别处返回、多任务切换时都知道在看哪首；长题由系统自动省略
      if (poem.title) wx.setNavigationBarTitle({ title: poem.title });
      const patch = {
        poem, plines, feiChar, note, sceneImage, authorBrief, titleClass: poemUtil.titleClass(poem.title),
        loading: false, showNote: hasNote, placeLinked,
        // 换诗后清空阅读态，所有卡片恢复收起
        fold: { translation: false, appreciation: false, annotation: false, place: false, authorBio: false, tags: false, intro: false },
        foldNeeded: {}, ugcNeed: {}, ugcFold: {}, sections: [],
        tabs: [], curBlock: null, curList: [], curOfficialTags: [], curLoading: false, curNoMore: false
      };
      this.setData(patch, () => {
        this.measureFolds();
        this.loadUgc();
      });
    } catch (e) {
      this.setData({ loading: false, error: fmt.friendlyError(e) });
    }
  },

  /** 组装官方字段（用户补充的对照基准，恒置顶） */
  buildOfficial() {
    const p = this.data.poem || {};
    const note = this.data.note || {};
    const ab = this.data.authorBrief || {};
    // 诗中地唯一来源：后端详情接口返回的 places（来自 places + poem_places 表）
    // 官方区只认种子地点（local-seed）；用户补充的地点归「用户补充」，不冒充官方，
    // 否则同一条地点会在红框官方区和下方用户补充里各显示一遍。
    const allPlaces = (p.places && p.places.length) ? p.places : [];
    const places = allPlaces.filter((x) => !x.source || x.source === 'local-seed');
    return {
      translation: note.translation || '',
      appreciation: note.appreciation || '',
      annotation: p.annotation || [],
      place: places,
      authorBio: ab.bio || '',
      tags: (p.tags && p.tags.length) ? p.tags : (note.keywords || []),
      intro: p.intro || ''
    };
  },

  /** 给列表项补上展示字段（落款印、时间、折叠文本由 measureFolds 后续生成） */
  decorateItems(key, raw) {
    const meta = ugc.SECTIONS.find((s) => s.key === key) || { type: 'string' };
    return (raw || []).map((c) => Object.assign({}, c, {
      text: payloadToText(c.payload, meta.type),
      avatarText: (c.authorName || '诗').slice(0, 1),
      timeText: timeText(c.createdAt),
      // 初始化为空数组：loadTabList 先 setData 列表、后 computeBackgroundTags 补标签，
      // 中间态 WXML 读 tagTexts.length 会得到 undefined；这里预置避免闪现。
      tagTexts: []
    }));
  },

  /** 一次 overview 拿到 7 个 section 的官方值 + 补充总数/top2，再组装 6 个 tab */
  async loadUgc() {
    if (!this.data.poem) return;
    // 并发 token：onShow 等路径可能触发多次 overview，旧响应后返回会用旧的官方内容覆盖新内容，
    // 并清空 _tabCache。只有最新一次请求允许写镜像。
    const token = (this._ugcToken || 0) + 1;
    this._ugcToken = token;
    // 记下本次刷新对应的版本：onShow 之后只有版本变了才再刷
    const app0 = getApp();
    this._ugcVersion = (app0 && app0.globalData && app0.globalData.ugcVersion) || 0;
    const poemId = this.data.poem.id;
    const official = this.buildOfficial();
    // 详情页算出的「官方基准」共享给贡献页 / 全量页，避免三处各自重建导致
    // 同一首诗在详情页显示已有、提示词里却当作缺失（本地注解库兜底内容不一致）
    if (app.globalData) {
      const gd = app.globalData;
      if (!gd.poemOfficial) gd.poemOfficial = {};
      if (!Array.isArray(gd.poemOfficialOrder)) gd.poemOfficialOrder = [];
      // 20 首 LRU：贡献页仍按 poemOfficial[id] 取，这里只用一条顺序数组淘汰最久未用的。
      // 不用 Map：数字型 id 在对象里本身会按数值排序，改 Map 会动到贡献页的取值契约。
      const key = String(this.data.poem.id);
      const order = gd.poemOfficialOrder;
      const at = order.indexOf(key);
      if (at >= 0) order.splice(at, 1);
      gd.poemOfficial[key] = official;
      order.push(key);
      while (order.length > 20) {
        const oldest = order.shift();
        delete gd.poemOfficial[oldest];
      }
    }
    let ov = null;
    try {
      ov = await ugc.overview({ poemId });
    } catch (e) { /* 补充服务不可用：退化为只显示官方内容 */ }
    // token 失效、或期间已换诗：丢弃旧响应
    if (token !== this._ugcToken || !this.data.poem || String(this.data.poem.id) !== String(poemId)) return;
    const ovSections = (ov && ov.sections) || {};
    const blocks = {};
    ugc.SECTIONS.forEach((s) => {
      const b = ovSections[s.key] || { items: [], total: 0 };
      const v = official[s.key];
      const hasOfficial = Array.isArray(v) ? v.length > 0 : !!v;
      const items = this.decorateItems(s.key, b.items);
      blocks[s.key] = {
        key: s.key,
        label: s.label,
        hasOfficial,
        officialText: payloadToText(v, s.type),
        total: b.total || 0,
        items,
        first: items[0] || null
      };
    });
    const tabs = TAB_KEYS.map((k) => ({
      key: k, label: TAB_LABELS[k], total: blocks[k] ? blocks[k].total : 0
    }));
    // 换诗后清掉 tab 缓存与折叠测量，重新从当前 tab 第一页开始
    this._tabCache = {};
    this._foldWidths = {};
    this.setData({ sections: SECTION_ORDER.map((k) => blocks[k]).filter(Boolean), ugcBlocks: blocks, tabs, ugcSource: ugc.getSourceName() }, () => {
      this.setupTabsSticky();
      this.activateTab(this.data.activeTab, true);
    });
  },

  /** tab 栏吸顶（机制见 utils/sticky.js）：tab 渲染后量高度 + 挂哨兵；换诗/重试重进时只重量高度 */
  setupTabsSticky() {
    if (this._stickyWatch) { sticky.measure(this, '.tabs-wrap'); return; }
    sticky.measure(this, '.tabs-wrap');
    this._stickyWatch = sticky.watch(this, { sentinel: '.tabs-sentinel', bar: '.tabs-wrap' });
  },

  /**
   * 后台静默补全第一页：概览只带 top2 且 liked/faved 恒 false，
   * 这里拉 page=1 换上完整列表与真实状态，全程不设 curLoading，用户无感。
   * 拉回来的条数决定能否安全翻页：失败时保留 top2 并标记 _firstPageReady=false。
   */
  async _refreshActiveStates(key) {
    const block = this.data.ugcBlocks[key];
    if (!block || !block.total || !this.data.poem) return;
    const token = (this._listToken || 0) + 1;
    this._listToken = token;
    this._firstPageReady = false;
    try {
      const res = await ugc.list({ poemId: this.data.poem.id, section: key, page: 1, pageSize: TAB_PAGE_SIZE });
      if (token !== this._listToken || key !== this.data.activeTab) return;
      const fresh = this.decorateItems(key, res.list);
      const patch = { curList: fresh, curPage: 1, curNoMore: (res.total || 0) <= fresh.length };
      this.setData(patch, () => this.setupLoadMoreObserver());
      if (this._tabCache && this._tabCache[key]) Object.assign(this._tabCache[key], patch, { firstPageReady: true });
      this._firstPageReady = true;
      if (key === 'intro') this.computeBackgroundTags();
      this.measureFolds();
    } catch (e) { /* 补全失败：保留概览 top2，翻页时由 onReachBottom 兜底重拉第一页 */ }
  },

  /** 切换 tab：优先用缓存，否则重新拉第一页。force=true 时无条件重拉 */
  activateTab(key, force) {
    const block = this.data.ugcBlocks[key];
    if (!block) return;
    // 关键：任何 tab 切换都要递增 token，作废旧 tab 在途的分页请求。
    // 否则从 A tab 触底发起请求后（token=N）切到缓存命中的 B tab（token 不变），
    // A 的旧响应返回时 token 仍相等，会把 A 的下一页数据拼到 B 的列表上并污染缓存。
    this._listToken = (this._listToken || 0) + 1;
    const cached = !force && this._tabCache && this._tabCache[key];
    // 本次切 tab 是否已经发起过静默补全：缓存命中分支和末尾的统一补全不能各发一次
    let didRefresh = false;
    const patch = {
      activeTab: key,
      curBlock: block,
      curOfficialTags: []
    };
    if (cached) {
      Object.assign(patch, cached);
      // 缓存里存的是完整第一页还是概览 top2，决定能否安全翻页
      this._firstPageReady = cached.firstPageReady === true;
      this.setData(patch, () => {
        if (key === 'intro') this.computeBackgroundTags();
        this.measureFolds();
        this.setupLoadMoreObserver();
        this.centerActiveTab();
      });
    } else {
      // overview 已经把每个 section 的补充内容本身带回来了（top2，tags 是全量）。
      // 直接拿它渲染，不必再发一次列表请求、更不必摆转圈——用户要的「用已有结构」就是这个。
      // 只有总数 > 已带回来的条数时，剩下的交给触底加载（loadTabList）。
      const preloaded = (block.items || []).slice();
      const noMore = !block.total || block.total <= preloaded.length;
      Object.assign(patch, { curList: preloaded, curPage: 1, curNoMore: noMore, curLoading: false });
      this.setData(patch, () => {
        if (key === 'intro') this.computeBackgroundTags();
        this.measureFolds();
        this.setupLoadMoreObserver();
        this.centerActiveTab();
      });
      // 缓存当前 tab 的可见列表：切走再切回直接命中，不重复 setData
      this._tabCache[key] = { curList: preloaded, curPage: 1, curNoMore: noMore, curLoading: false, firstPageReady: false };
      this._firstPageReady = false;
    }
    // 概览的 items 缺 liked/faved，后台静默补全第一页（无 loading）；总数 >2 时顺便补全可翻页条数。
    // 缓存里已是完整第一页（_firstPageReady=true）就不再重复发 list 请求——
    // 切 tab 时页面数据没变，与 onShow「只在版本变化才重拉」的口径保持一致。
    if (block.total > 0 && !this._firstPageReady && !didRefresh) {
      didRefresh = true;
      this._refreshActiveStates(key);
    }
  },

  /** 六个资料 tab 横向溢出：把选中的 tab 滚到可视区正中，否则点到最右可见的那个之后，后面的仍然藏着。
   *  在 setData 回调里按真实布局算 scroll-left（在 activateTab 的回调中调用，此时 active 已渲染）。 */
  centerActiveTab() {
    const q = this.createSelectorQuery();
    q.select('.tabs').boundingClientRect();
    q.select('.tabs').scrollOffset();
    q.select('.tabs .tab.active').boundingClientRect();
    q.exec((res) => {
      const sv = res && res[0];
      const so = res && res[1];
      const it = res && res[2];
      if (!sv || !it) return;
      const cur = (so && so.scrollLeft) || 0;
      const left = cur + (it.left - sv.left) - (sv.width - it.width) / 2;
      this.setData({ tabScrollLeft: Math.max(0, Math.round(left)) });
    });
  },

  /** 按 tab 分页拉用户补充列表（append=true 为触底追加） */
  async loadTabList(key, page, append) {
    if (!this.data.poem) return;
    const token = (this._listToken || 0) + 1;
    this._listToken = token;
    this.setData({ curLoading: true });
    try {
      const res = await ugc.list({ poemId: this.data.poem.id, section: key, page, pageSize: TAB_PAGE_SIZE });
      if (token !== this._listToken) return;
      const items = this.decorateItems(key, res.list);
      const list = append ? (this.data.curList || []).concat(items) : items;
      const pages = Number(res && res.pages) || 0;
      const total = Number(res && res.total) || 0;
      const loaded = list.length;
      const noMore = pages > 0 ? page >= pages : (total > 0 ? loaded >= total : true);
      const state = { curPage: page, curNoMore: noMore, curLoading: false };
      // 追加只按路径写入新切片，不重发整张列表：整张重发会重排整页，吸顶的 tab 栏每次都要重算 sticky 位置而闪一下
      if (append) {
        const base = (this.data.curList || []).length;
        items.forEach((it, i) => { state['curList[' + (base + i) + ']'] = it; });
      } else {
        state.curList = items;
      }
      // 缓存仍存完整列表（纯 JS 侧，切 tab 回来直接命中）
      this._tabCache[key] = { curList: list, curPage: page, curNoMore: noMore, curLoading: false, firstPageReady: page === 1 ? true : (this._tabCache[key] && this._tabCache[key].firstPageReady === true) };
      if (page === 1) this._firstPageReady = true;
      this.setData(state, () => {
        this.measureFolds();
        this.setupLoadMoreObserver();
      });
      // 创作背景 tab：标签只在「有背景」时显示，切 tab / 加载完都重算一次
      if (key === 'intro') this.computeBackgroundTags();
    } catch (e) {
      if (token !== this._listToken) return;
      // 失败时若 curNoMore 仍为 false，每次触底都会重试同一页并反复弹 toast。
      // 标记不再自动重试；用户可下拉/切 tab 重新触发。
      this.setData({ curLoading: false, curNoMore: true });
      wx.showToast({ title: fmt.friendlyError(e), icon: 'none' });
    }
  },

  /**
   * 同批提交判定键：后端 submit 用同一个 now + authorId 写入该批所有 section，
   * 所以「同一作者 + 同一 createdAt」就是同一次补充，标签据此归到它自己的背景下面。
   */
  batchKey(it) {
    if (!it || !it.createdAt) return '';
    return String(it.authorId || '') + '|' + String(it.createdAt);
  },

  /**
   * 标签跟随来源：官方背景只显示官方标签；每条用户背景只显示与它同批提交的标签。
   * 配不上任何背景的孤立标签（历史单独补充）不显示，避免标签无处安放或被误挂到官方。
   */
  computeBackgroundTags() {
    const blocks = this.data.ugcBlocks || {};
    const intro = blocks.intro || {};
    const tags = blocks.tags || {};
    const split = (t) => String(t || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 12);

    // 官方标签：仅在官方背景存在时显示
    const officialTags = intro.hasOfficial ? split(tags.officialText) : [];

    // 用户标签按批次归集，每条背景只取自己那批的标签
    const byBatch = {};
    (tags.items || []).forEach((it) => {
      const key = this.batchKey(it);
      if (!key) return;
      if (!byBatch[key]) byBatch[key] = [];
      split(it && it.text).forEach((t) => {
        if (byBatch[key].length < 12) byBatch[key].push(t);
      });
    });
    const list = (this.data.curList || []).map((it) => {
      const key = this.batchKey(it);
      return Object.assign({}, it, { tagTexts: key ? (byBatch[key] || []) : [] });
    });

    this.setData({ curOfficialTags: officialTags, curList: list }, () => {
      // 同步缓存，切回 tab 时不会短暂显示不带标签的旧列表
      if (this._tabCache && this._tabCache.intro) this._tabCache.intro.curList = list;
    });
  },

  switchTab(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeTab) return;
    haptic.light();
    this.activateTab(key, false);
  },

  /** 驱动「加载更多」：观察器命中或页面触底时都走这里 */
  tryLoadMore() {
    if (this.data.curLoading || this.data.curNoMore) return;
    // 概览只带 top2：后台补全第一页若还没成功，直接翻到第 2 页会漏掉第 3~20 条。
    // 此时先补第一页（替换），下一轮再翻页。
    if (!this._firstPageReady) {
      this.loadTabList(this.data.activeTab, 1, false);
      return;
    }
    this.loadTabList(this.data.activeTab, this.data.curPage + 1, true);
  },

  // 页面级触底兜底：低版本基础库无 IntersectionObserver 时仍能翻页
  onReachBottom() {
    this.tryLoadMore();
  },

  /**
   * 把「加载更多」绑到诗友补充列表末尾的哨兵上：列表末尾进入视口（提前 120px）就翻页，
   * 内容就在视线所在处生长，不用让整页滚到底再回找。
   * 哨兵随 wx:if 重建，故每次列表 setData 后都要重绑；切 tab 用闭包 key 丢弃旧回调。
   */
  setupLoadMoreObserver() {
    if (this._loadObserver) {
      this._loadObserver.disconnect();
      this._loadObserver = null;
    }
    if (!this.data.curList.length || this.data.curNoMore || !this.data.curBlock) return;
    const key = this.data.activeTab;
    try {
      const ob = wx.createIntersectionObserver(this, { thresholds: [0] });
      ob.relativeToViewport({ bottom: 120 });
      ob.observe('.ugc-sentinel', (res) => {
        if (key !== this.data.activeTab) return; // 已切 tab：丢弃旧观察器的回调
        if (res.intersectionRatio > 0) this.tryLoadMore();
      });
      this._loadObserver = ob;
    } catch (e) { /* 观察器不可用：保留 onReachBottom 兜底 */ }
  },

  /** 点赞/收藏后：只更新当前 tab 第一页的列表项状态，不整套重拉（保留用户滚动到的 tab） */
  async applyUgcToggle(e, kind) {
    const id = e.currentTarget.dataset.id;
    // 连点锁：同一条补充的同一个动作在途时忽略后续点击。没有这把锁，
    // 快速双击会连发两个 toggle，后端状态来回翻，用户看到的状态与后端对不上。
    const lockKey = kind + ':' + id;
    if (!this._toggleBusy) this._toggleBusy = {};
    if (this._toggleBusy[lockKey]) return;
    this._toggleBusy[lockKey] = true;
    // 在 await 前捕获 tab：请求返回时用户可能已切到别的 tab，
    // 若用返回时的 activeTab 写缓存，会把 A 的列表快照写进 B 的缓存并覆盖 B 视图。
    const key = this.data.activeTab;
    try {
      // 先读当前状态再传目标值：后端 POST 只会加、DELETE 才会取消
      const cur = (this.data.curList || []).find((it) => String(it.sourceId) === String(id));
      const nowOn = kind === 'like' ? !!(cur && cur.liked) : !!(cur && cur.faved);
      const r = kind === 'like' ? await ugc.toggleLike(id, !nowOn) : await ugc.toggleFav(id, !nowOn);
      if (key !== this.data.activeTab) return; // 已切 tab：服务端状态已改，本地不做视觉更新，切回时缓存会重建
      haptic.light();
      wx.showToast({
        title: kind === 'like' ? (r && r.liked ? '已点赞' : '已取消') : (r && r.faved ? '已收藏' : '已取消收藏'),
        icon: 'none', duration: 800
      });
      const updates = (this.data.curList || []).map((it) => {
        if (String(it.sourceId) !== String(id)) return it;
        return kind === 'like'
          ? Object.assign({}, it, { liked: !!(r && r.liked), likeCount: (r && r.likeCount) || 0 })
          : Object.assign({}, it, { faved: !!(r && r.faved) });
      });
      const state = { curList: updates };
      this._tabCache[key] = Object.assign({}, this._tabCache[key], state);
      this.setData(state);
    } catch (err) {
      wx.showToast({ title: fmt.friendlyError(err), icon: 'none' });
    } finally {
      this._toggleBusy[lockKey] = false;
    }
  },

  toggleUgcLike(e) { return this.applyUgcToggle(e, 'like'); },
  toggleUgcFav(e) { return this.applyUgcToggle(e, 'fav'); },

  goContribute(e) {
    const key = e.currentTarget.dataset.key || 'translation';
    wx.navigateTo({ url: `/pages/contribute/contribute?poemId=${this.data.poem.id}&section=${key}` });
  },

  async toggleFav() {
    if (!this.data.poem || this._favBusy) return;
    this._favBusy = true;
    try {
      const added = await userdata.toggleFavorite(this.data.poem);
      this.setData({ isFav: added });
      haptic.light();
      wx.showToast({ title: added ? '已收藏' : '已取消收藏', icon: 'none' });
    } catch (e) {
      wx.showToast({ title: fmt.friendlyError(e), icon: 'none' });
    } finally {
      this._favBusy = false;
    }
  },

  copyPoem() {
    if (!this.data.poem) return;
    const p = this.data.poem;
    const text = `${p.title}\n${p.dynasty.name} · ${p.author.name}\n${p.content.join('\n')}`;
    wx.setClipboardData({ data: text, success: () => wx.showToast({ title: '已复制', icon: 'none', duration: 800 }) });
  },

  goPlace() {
    const p = this.data.poem;
    if (!p) return;
    // 带 poemId，地图页按关联表聚焦到本诗的地点（含用户补充的地点）
    wx.navigateTo({ url: `/pages/place/place?title=${encodeURIComponent(p.title)}&poemId=${encodeURIComponent(p.id)}` });
  },

  onShareAppMessage() {
    const p = this.data.poem;
    return {
      title: p ? `${p.title} · ${p.dynasty.name}${p.author.name}` : '云寻诗',
      path: `/pages/detail/detail?id=${p ? p.id : ''}`
    };
  },

  onShareTimeline() {
    const p = this.data.poem;
    return {
      title: p ? `${p.title} · ${p.dynasty.name}${p.author.name}` : '云寻诗',
      query: p ? `id=${encodeURIComponent(p.id)}` : ''
    };
  }
});

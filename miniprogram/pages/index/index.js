const api = require('../../services/poetry');
const cfg = require('../../services/config');
const store = require('../../utils/store');
const context = require('../../services/context');
const poemUtil = require('../../utils/poem');
const pinyin = require('../../services/pinyin');
const tts = require('../../services/tts');
const fmt = require('../../utils/format');
const userdata = require('../../services/userdata');
const haptic = require('../../utils/haptic');
const app = getApp();

Page({
  data: {
    poem: null,
    stats: null,
    statsText: '',
    statPoems: '',
    statAuthors: '',
    statDynasties: '',
    loading: true,
    error: '',
    dateText: '',
    heroImage: '/images/moon-hero.jpg',
    authorBrief: null,
    authorMeta: '',
    bioFold: false,      // 小传是否展开
    bioNeed: false,      // 小传是否超 3 行（需要折叠）
    bioText: '',         // 收起态显示的截断文本（末尾带 …）
    speaking: false,
    ttsSupported: false,
    offline: false,
    pinyinOn: false,
    isFav: false,
    showGestureHint: false,   // 首次进入露一次「轻扫换一首」
    plines: [],
    dailyFixed: cfg.DAILY_POEM_FIXED,
    swapClass: '',      // 换诗动画：phase-out / phase-in + 方向
    qrModal: false      // 公众号二维码弹层：本次会话首次进入今日页自动弹一次
  },

  onLoad() {
    this.setData({
      ttsSupported: tts.isSupported(),
      pinyinOn: store.getPinyin()
    });
    this.setDateText();
    this._dayKey = store.dayKey();
    // 换诗状态挂在页面实例上，不进 setData：手势期间高频读写不该走渲染层
    this._pool = [];        // 预取好的下一批诗（简体原诗），滑动换字零等待
    this._stack = [];       // 已看过的诗，末项 = 当前；右滑回退用
    this._swapping = false;
    this._swapPromise = null;    // 在途的换诗动画，供下拉刷新等外部调用 await 排队
    this._fetchPromise = null;   // 在途的补货请求，可被滑动 await 复用
    this._swapToken = 0;
    this._touch = null;
    this._swiped = false;
  },

  onShow() {
    this._maybeShowQr();
    // 从别的页面回来时，若上次换诗动画被打断，别让文字停在半透明
    this._swiped = false;
    if (this.data.swapClass) this.setData({ swapClass: '' });
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    // 注音开关是全局的：详情页切换后返回本页要同步
    const po = store.getPinyin();
    if (po !== this.data.pinyinOn) {
      const patch = { pinyinOn: po };
      // 详情页开了注音回来：首页当前诗还是「只拆字」版本，需要补算一次
      if (po && this.data.poem && this.data.plines && this.data.plines.length) {
        const first = this.data.plines[0] && this.data.plines[0].cells;
        if (first && first.length && !first[0].p) {
          patch.plines = poemUtil.toPlines(this.data.poem.content, this.data.poem.title, pinyin.annotate);
        }
      }
      this.setData(patch);
    }
    // 收藏态也是：在详情页取消收藏后回到首页，动作条要跟着变
    const cur = this.data.poem;
    if (cur) {
      const fav = userdata.isFavorite(cur.id);
      if (fav !== this.data.isFav) this.setData({ isFav: fav });
    }

    const today = store.dayKey();
    // 页面实例常驻（tab 页不销毁）时，跨天回来也要自动换成新的一首
    const dayChanged = this._dayKey && this._dayKey !== today;
    this._dayKey = today;

    if (dayChanged) {
      this.setDateText();
      this.loadAll();
      return;
    }
    // 关闭按日固定后：每次进入首页都重新抽一首，配合下拉刷新实现「刷新一次换一次」
    if (!cfg.DAILY_POEM_FIXED) {
      this.loadAll();
      return;
    }
    if (!this.data.poem) { this.loadAll(); return; }
  },

  /**
   * 公众号二维码：本次打开小程序只自动弹一次。
   * 标志放 globalData（内存），切 tab / 下拉刷新 / 切后台再回都保持已弹过，
   * 只有杀掉小程序重启（新会话）才重置。延迟 600ms 是为了让首屏诗句先渲染，
   * 避免一进来就被弹层盖住、关掉后看到的是还在加载的骨架屏。
   */
  _maybeShowQr() {
    if (!app.globalData) app.globalData = {};
    if (app.globalData.qrPromptShown) return;
    app.globalData.qrPromptShown = true;   // 先占位：动画/定时器期间重复 onShow 也不会再弹
    clearTimeout(this._qrTimer);
    this._qrTimer = setTimeout(() => this.setData({ qrModal: true }), 600);
  },

  /** 组件内部已播完退场动画才发 close，这里直接收起 */
  closeQrModal() { this.setData({ qrModal: false }); },

  setDateText() {
    const d = new Date();
    const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    // 日期里不再用「·」隔断：破点在 22rpx 的落款上显得碎，留一个空格呼吸就够了
    this.setData({ dateText: `${d.getMonth() + 1}月${d.getDate()}日 星期${week}` });
  },

  /** 注音 / 不注音 一键切换（写入本地，首页与详情页共用） */
  togglePinyin() {
    const on = !this.data.pinyinOn;
    haptic.light();
    store.setPinyin(on);
    const patch = { pinyinOn: on };
    // 之前关闭注音时 plines 的 p 是空的（为了省字典加载），
    // 用户打开时要补算一次；关闭时不必重算——CSS 只是隐藏，留着不影响什么。
    if (on && this.data.poem && this.data.plines && this.data.plines.length) {
      const first = this.data.plines[0] && this.data.plines[0].cells;
      if (first && first.length && !first[0].p) {
        patch.plines = poemUtil.toPlines(this.data.poem.content, this.data.poem.title, pinyin.annotate);
      }
    }
    this.setData(patch);
    wx.showToast({ title: on ? '已注音' : '已关闭注音', icon: 'none', duration: 800 });
  },

  async loadAll() {
    this.loadPoem();
    this.loadStats();
  },

  /**
   * 今日一诗取诗。
   * DAILY_POEM_FIXED=true：同一天只读当天缓存（跨天才自动换）；
   *                        滑动换诗是用户主动行为，会覆盖当天缓存，之后刷新不回退。
   * force=true：下拉刷新（非按日固定模式）重新抽一首，并重置换诗队列。
   */
  async loadPoem(opts) {
    const force = !!(opts && opts.force === true);
    const today = store.dayKey();
    this._dayKey = today;

    if (cfg.DAILY_POEM_FIXED && !force) {
      const cached = store.getDaily();
      if (cached && cached.day === today && cached.poem && cached.poem.id) {
        if (!this._stack.length) this._stack = [cached.poem];
        this.applyPoem(cached.poem, false);
        // 命中缓存时不额外发请求：手指按下（onPoemTouchStart）才开始备下一首
        return;
      }
    }

    this.setData({ loading: true, error: '' });
    try {
      const currentId = this.data.poem && this.data.poem.id;
      // 一次取 5 首：一首显示，其余进预取池，滑动换诗不再逐次等网络
      // _t 仅用于打散任何中间层对相同 URL 的缓存，后端忽略该参数
      const list = await api.getRandomPoems({ count: 5, pool: 'famous', _t: Date.now() });
      const arr = Array.isArray(list) ? list : [];
      const raw = arr.find((p) => p && p.id && String(p.id) !== String(currentId)) || arr[0];
      if (!raw) throw new Error('未取到诗词');
      this._stack = [raw];
      this._pool = arr.filter((p) => p && p.id && String(p.id) !== String(raw.id)).slice(0, 4);
      if (cfg.DAILY_POEM_FIXED) store.setDaily({ day: today, poem: raw });
      this.applyPoem(raw, true);
    } catch (e) {
      this.setData({ loading: false, error: fmt.friendlyError(e) });
    }
  },

  /** 把一首诗渲染到页面；isNew 表示确实换了新诗（只有此时才写浏览历史） */
  applyPoem(poem, isNew) {
    // 诗人小传：与详情页同一套合并规则（context.getAuthorBrief）——后端 authorDetail 优先、本地名诗人兜底。
    // 原来只查本地 12 位库，首页拿到的大多数诗人都是 null，卡片整个不显示
    const authorBrief = context.getAuthorBrief(poem);
    // 横排注音数据：逐字 {c,p,han}；超长句按标点拆行，避免孤字折行。
    // 注音关闭时只拆字不算拼音（pinyin-data.js 55KB 字典也不加载），
    // 用户打开注音时再补算一次（见 togglePinyin），大部分用户冷启动更轻。
    const plines = poemUtil.toPlines(poem.content, poem.title,
      this.data.pinyinOn ? pinyin.annotate : pinyin.annotatePlain);
    // 今日一诗记为「当前诗」，飞花令页据此从本诗取字（走后端，不写本地）。
    // 冷启动时 getRandomPoems 往往比 userdata.ready() 先返回，此时 favSet 还是空的，
    // 已收藏的诗会显示空心。等镜像就绪再补一次校正，并用 poem.id 防止换诗后旧回调串台。
    userdata.ready().then(() => {
      if (isNew) userdata.addHistory(poem).catch((e) => console.warn('[index] 浏览记录写入失败', e));
      if (!this.data.poem || String(this.data.poem.id) !== String(poem.id)) return;
      const fav = userdata.isFavorite(poem.id);
      if (fav !== this.data.isFav) this.setData({ isFav: fav });
    }).catch((e) => console.warn('[index] 用户数据就绪失败', e));
    this.setData({
      poem, plines, authorBrief, authorMeta: this.buildAuthorMeta(authorBrief), titleClass: poemUtil.titleClass(poem.title),
      isFav: !!poem.id && userdata.isFavorite(poem.id),
      loading: false, error: '',
      offline: isNew ? api.isFallbackMode() : false,
      // 换诗 = 换诗人：折叠态归零，渲染后再量
      bioFold: false, bioNeed: false, bioText: ''
    }, () => this.measureBioFold());
    this._maybeShowGestureHint();
    // 这首诗没带作者档案（按日缓存是旧数据 / 旧后端）：单独补拉一次，拿到后再出卡片
    if (!authorBrief) this.fillAuthorBrief(poem);
  },

  /** 诗人小传三行折叠（与详情页正文同一套）：量卡内正文宽度 → 按行宽算第 3 行截断点。
      收起态显示截断文本 + 紧随其后的「展开全文」，不靠 CSS 省略号（那会把按钮挤到第 4 行或盖住文字）。 */
  measureBioFold() {
    const brief = this.data.authorBrief;
    if (!brief || !brief.bio) return;
    try {
      wx.createSelectorQuery().in(this).select('.author-bio').boundingClientRect((rect) => {
        if (!rect || !rect.width) return;
        const winW = wx.getWindowInfo ? wx.getWindowInfo().windowWidth : wx.getSystemInfoSync().windowWidth;
        const px2rpx = 750 / (winW || 375);
        const FONT = 26;                       // 与 .author-bio 字号一致
        const TAIL = 4 * 26 + 8;               // 「展开全文」4 字 + 省略号占位
        const cut = poemUtil.cutAtThirdLine(brief.bio, FONT, rect.width * px2rpx, TAIL);
        if (cut < 0) { this.setData({ bioNeed: false, bioText: '' }); return; }
        this.setData({
          bioNeed: true,
          bioText: brief.bio.slice(0, cut).replace(/[\s，。、；：]$/, '') + '…'
        });
      }).exec();
    } catch (e) { /* 量不到就不折叠，全文显示 */ }
  },

  toggleBioFold() {
    if (!this.data.bioNeed) return;
    this.setData({ bioFold: !this.data.bioFold });
  },

  /** 诗人卡副标题：「701—762 · 诗仙」，缺哪段就不显示哪段，不出现「 · 诗仙」这种空开头 */
  buildAuthorMeta(brief) {
    if (!brief) return '';
    return [brief.years, brief.title].filter(Boolean).join(' · ');
  },

  /** 补拉诗人档案并回写按日缓存（下次命中缓存不用再拉）；失败静默，已换诗则丢弃 */
  async fillAuthorBrief(poem) {
    const id = poem && poem.author && poem.author.id;
    if (!id) return;
    const detail = await api.getAuthorDetail(id);
    if (!detail || !detail.bio) return;
    if (!this.data.poem || this.data.poem.id !== poem.id) return;
    this.setData({ authorBrief: detail, authorMeta: this.buildAuthorMeta(detail), bioFold: false }, () => this.measureBioFold());
    const cached = cfg.DAILY_POEM_FIXED && store.getDaily();
    if (cached && cached.poem && cached.poem.id === poem.id) {
      store.setDaily({ day: cached.day, poem: Object.assign({}, cached.poem, { authorDetail: detail }) });
    }
  },

  /** 首次进入露一次轻扫提示：只在诗已渲染后出现，3 秒后淡出并记为已看过 */
  _maybeShowGestureHint() {
    if (store.getFlag('gesture_hint') || this.data.showGestureHint) return;
    store.setFlag('gesture_hint');
    this.setData({ showGestureHint: true });
    // 句柄保存在实例上：切后台 / 页面销毁时清掉，避免回来后定时器还在改已离开的页面
    this._hintTimer1 = setTimeout(() => this.setData({ gestureHintHide: true }), 2600);
    this._hintTimer2 = setTimeout(() => this.setData({ showGestureHint: false, gestureHintHide: false }), 3300);
  },

  /** 诗笺动作条「收藏」：与详情页同一套 userdata.toggleFavorite（走后端并同步本地镜像） */
  async toggleFav() {
    const poem = this.data.poem;
    if (!poem || !poem.id || this._favBusy) return;
    this._favBusy = true;
    try {
      const added = await userdata.toggleFavorite(poem);
      this.setData({ isFav: added });
      haptic.light();
      wx.showToast({ title: added ? '已收藏' : '已取消收藏', icon: 'none' });
    } catch (e) {
      wx.showToast({ title: fmt.friendlyError(e), icon: 'none' });
    } finally {
      this._favBusy = false;
    }
  },

  /**
   * 队列见底时后台补货；只补数据不碰界面，所以滑动时没有转圈、也没有空白纸。
   * 返回 Promise 且在途请求可复用：手指按下已发起的请求，滑动时直接 await 同一个，
   * 不会「等了个寂寞」也不会重复发。
   */
  _ensurePool() {
    if (this._pool.length >= 2) return Promise.resolve();
    if (this._fetchPromise) return this._fetchPromise;
    this._fetchPromise = (async () => {
      try {
        const list = await api.getRandomPoems({ count: 5, pool: 'famous', _t: Date.now() });
        const arr = Array.isArray(list) ? list : [];
        const curId = String((this.data.poem && this.data.poem.id) || '');
        const inPool = {};
        this._pool.forEach((p) => { if (p && p.id) inPool[String(p.id)] = 1; });
        arr.forEach((p) => {
          const id = p && p.id ? String(p.id) : '';
          if (!id || id === curId || inPool[id] || this._pool.length >= 5) return;
          inPool[id] = 1;
          this._pool.push(p);
        });
      } catch (e) {
        console.warn('[index] 预取下一首失败', e);
      } finally {
        this._fetchPromise = null;
      }
    })();
    return this._fetchPromise;
  },

  /** 手势起点：记坐标与时间，同时悄悄开始备下一首；不 setData、不拦截页面滚动 */
  onPoemTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    this._touch = { x: t.clientX, y: t.clientY, t: Date.now() };
    this._ensurePool();
  },

  /**
   * 手势终点：四个方向都能换诗（左/上 = 下一首，右/下 = 回上一首）。
   * 左右是主手势；上下只认「短促轻扫」（位移 45~88px 且 < 280ms），
   * 慢滑 / 长滑一律留给页面正常滚动——首页下面还有作者小传和三个入口，
   * 用户在卡片上顺手往下刷页面是高频动作，不能被误判成换诗。
   */
  onPoemTouchEnd(e) {
    const s = this._touch;
    this._touch = null;
    if (!s || this._swapping) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    const dt = Date.now() - s.t;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ax < 30 && ay < 30) return;   // 点按：交给整卡的 tap 进详情
    if (dt > 700) return;             // 慢慢拖不是「扫」
    let dir = '';
    if (ax >= ay) {
      if (ax < 42) return;
      dir = dx < 0 ? 'next' : 'prev';
    } else {
      if (ay > 88 || ay < 45 || dt > 280) return;   // 小幅/慢速纵向一律当页面滚动
      dir = dy < 0 ? 'next' : 'prev';
    }
    // 标记本次是手势：滑动结束后若还残留一次 tap，别把用户送进详情页
    this._swiped = true;
    clearTimeout(this._swipedTimer);
    this._swipedTimer = setTimeout(() => { this._swiped = false; }, 400);
    this.swapPoem(dir);
  },

  /** 取下一首 / 回退上一首；队列里始终有货，绝大多数情况零网络等待。
   *  动画在途时不静默丢弃本次请求：等上一首动画结束再排队执行，调用方也能 await 到换诗完成。 */
  async swapPoem(dir) {
    while (this._swapping && this._swapPromise) await this._swapPromise;
    if (this.data.loading || this.data.error || !this.data.poem) return;
    this._swapping = true;
    const isNew = dir === 'next';
    let raw = null;

    if (isNew) {
      raw = this._pool.shift() || null;
      // 极端情况（冷启动命中缓存且补货失败）：先取再动画，绝不出现空纸
      if (!raw) {
        await this._ensurePool();
        raw = this._pool.shift() || null;
      }
      if (raw) {
        this._stack.push(raw);
        if (this._stack.length > 20) this._stack.shift();
      }
    } else {
      if (this._stack.length < 2) { this._swapping = false; return; }  // 没有上一首，安静忽略
      const dropped = this._stack.pop();
      this._pool.unshift(dropped);       // 放回队头：回退后再往前滑能回到刚才那首
      if (this._pool.length > 5) this._pool.length = 5;
      raw = this._stack[this._stack.length - 1];
    }

    if (!raw) { this._swapping = false; return; }
    this._swapPromise = this._animateSwap(raw, dir, isNew);
    try { await this._swapPromise; } finally { this._swapPromise = null; }
  },

  /**
   * 换字动效：文字层淡出并朝出手方向轻移 170ms → 换数据 → 从反方向淡入 260ms。
   * 纸面、水印、动作条全程不动；动画期间 _swapping 挡住连续手势，
   * token 保证被中断的旧动画不会回头改数据。
   */
  _animateSwap(raw, dir, isNew) {
    const token = ++this._swapToken;
    return new Promise((resolve) => {
      this.setData({ swapClass: 'phase-out dir-' + dir });
      setTimeout(() => {
        if (token !== this._swapToken) { this._swapping = false; resolve(); return; }
        if (this.data.speaking) tts.stop();   // 换了诗就别再念上一首
        const today = store.dayKey();
        if (cfg.DAILY_POEM_FIXED) store.setDaily({ day: today, poem: raw });
        this.applyPoem(raw, isNew);
        this.setData({ speaking: false, swapClass: 'phase-in dir-' + dir });
        setTimeout(() => {
          if (token !== this._swapToken) { resolve(); return; }  // 被 onHide/onUnload 取消
          this.setData({ swapClass: '' });
          this._swapping = false;
          this._ensurePool();   // 悄悄补货，不打断阅读
          resolve();
        }, 260);
      }, 170);
    });
  },

  /** 页面切走时收掉动画：不然 out 阶段的 opacity:0 会一直留着，回来是一张空纸 */
  _cancelSwap() {
    this._swapToken++;
    this._swapping = false;
    this._swiped = false;
    this._touch = null;
    clearTimeout(this._swipedTimer);
    clearTimeout(this._hintTimer1);
    clearTimeout(this._hintTimer2);
    // 提示定时器被清掉后不会再自动收起，离开页面时直接归位
    const patch = {};
    if (this.data.swapClass) patch.swapClass = '';
    if (this.data.showGestureHint) { patch.showGestureHint = false; patch.gestureHintHide = false; }
    if (Object.keys(patch).length) this.setData(patch);
  },

  async loadStats(force) {
    try {
      const stats = await api.getStats(!!force);
      const statPoems = fmt.wan(stats.poems);
      const statAuthors = fmt.wan(stats.authors);
      const statDynasties = String(stats.dynasties || '');
      const statsText = `收录 ${statPoems} 首诗词 · ${statAuthors} 位诗人 · ${statDynasties} 个朝代`;
      // 头图落款沿用最早那版 hstat：数字与量词分开成组，数字大一号、量词小一号
      this.setData({ stats, statsText, statPoems, statAuthors, statDynasties });
    } catch (e) {}
  },

  goDetail() {
    if (this._swiped) {
      this._swiped = false;
      clearTimeout(this._swipedTimer);
      return;
    }
    if (this.data.poem) {
      wx.navigateTo({ url: `/pages/detail/detail?id=${this.data.poem.id}` });
    }
  },

  onUnload() { tts.stop(); clearTimeout(this._qrTimer); this._cancelSwap(); },
  onHide() { tts.stop(); clearTimeout(this._qrTimer); this._cancelSwap(); },

  /** 朗读今日诗（阻止冒泡，不触发进详情） */
  toggleSpeak(e) {
    if (e) e.stopPropagation && e.stopPropagation();
    if (!this.data.poem) return;
    if (this.data.speaking) {
      tts.stop();
      this.setData({ speaking: false });
      return;
    }
    if (!this.data.ttsSupported) {
      wx.showToast({
        title: '当前设备暂不支持朗读',
        icon: 'none',
        duration: 1800
      });
      return;
    }
    const self = this;
    const started = tts.speak(tts.poemToSpeechText(this.data.poem), {
      onStart: function () { self.setData({ speaking: true }); },
      onStop: function () { self.setData({ speaking: false }); },
      onError: function () { self.setData({ speaking: false }); wx.showToast({ title: '朗读失败', icon: 'none' }); }
    });
    if (started) wx.showToast({ title: '正在朗读', icon: 'none', duration: 800 });
  },

  /** 首页搜索入口 → 寻句页：switchTab 不能带参数，用 globalData 打标让目标页自动聚焦输入框 */
  goSearch() {
    if (app.globalData) app.globalData.focusSearchInput = true;
    wx.switchTab({ url: '/pages/search/search' });
  },
  goCategory() { wx.switchTab({ url: '/pages/category/category' }); },
  /** 「按诗人找」：切到诗册页并让它自动弹出诗人弹层（通过 globalData 暂存，诗册 onShow 消费） */
  goPoets() {
    app.globalData.openAuthorSheet = true;
    wx.switchTab({ url: '/pages/category/category' });
  },
  /** 点诗人小传：直达诗册并落诗人签（globalData 暂存，诗册 onShow 消费），看这位诗人的全部作品 */
  goAuthorPoems() {
    const name = this.data.authorBrief && this.data.authorBrief.name;
    if (!name) return;
    app.globalData.presetAuthor = name;
    wx.switchTab({ url: '/pages/category/category' });
  },
  /** 再点「今日」tab：回到顶部 */
  onTabRetap() { wx.pageScrollTo({ scrollTop: 0, duration: 200 }); },
  goFeihualing() { wx.navigateTo({ url: '/pages/feihualing/feihualing' }); },
  goPlace() {
    const p = this.data.poem;
    // 带 poemId，地图页按关联表精确聚焦本诗地点，不再靠标题反查历史
    const url = p
      ? `/pages/place/place?title=${encodeURIComponent(p.title)}&poemId=${encodeURIComponent(p.id)}`
      : '/pages/place/place';
    wx.navigateTo({ url });
  },

  async onPullDownRefresh() {
    // 按日固定模式下下拉只刷新库容数字，不换诗：诗是「今天的」，下拉一下字就变会让人以为按错了。
    // 想换诗走轻扫（wxml 上的 touchstart/end），换到的诗会进 _stack、可划回来。
    // 非固定模式是「刷新一次换一次」：必须 await 换诗动画，否则动画在途时
    // swapPoem 的首行守卫会直接 return，箭头收起却没换诗，用户以为下拉没反应。
    this.setDateText();
    await this.loadStats(true);
    if (!cfg.DAILY_POEM_FIXED) await this.swapPoem('next');
    wx.stopPullDownRefresh();
  },

  onShareAppMessage() {
    const p = this.data.poem;
    // 原来固定回首页：分享标题写第 5 首、好友却看到当天的第 1 首，对不上。
    // 直接分享详情页，好友点开看到的就是这一首，少一次跳转。
    return {
      title: p ? `${p.title} · ${p.author.name}｜云寻诗` : '云寻诗 · 寻一句千年意境',
      path: p && p.id ? `/pages/detail/detail?id=${encodeURIComponent(p.id)}` : '/pages/index/index'
    };
  },

  // 朋友圈：今日一诗按日固定，同一天进来看到的就是同一首，不需要带参
  onShareTimeline() {
    const p = this.data.poem;
    return { title: p ? `今日一诗：${p.title}` : '云寻诗 · 寻一句千年意境' };
  }
});

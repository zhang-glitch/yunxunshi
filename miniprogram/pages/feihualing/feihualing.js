const api = require('../../services/poetry');
const store = require('../../utils/store');
const poemUtil = require('../../utils/poem');
const userdata = require('../../services/userdata');
const haptic = require('../../utils/haptic');
const sticky = require('../../utils/sticky');

// 无"当前诗"可关联时的默认字令（仍从常用字里随机，不再写死"春"）
const DEFAULT_CHARS = ['春', '月', '花', '山', '水', '风', '云', '夜', '秋', '江'];

Page({
  data: {
    char: '',
    lastChar: '',       // 当前列表实际对应的令字：输入框清空时列表仍属于它，标题/分享/字牌高亮都以它为准
    chars: [],
    sourceTitle: '',   // 令字来源诗题；为空表示随机起令
    fromPoem: false,   // 是否关联了当前诗
    list: [],
    page: 1,
    pageSize: 20,
    loading: false,
    firstLoading: true, // 首屏全屏 loading。单独一个标记、只在换字时翻转：翻页不再碰页面根节点的 class
                        // 初始即 true：等登录镜像的几百毫秒里先转圈，不闪「没找到，换个字试试」
    total: 0,
    loadError: false,  // 取数失败：与「这个字没诗」区分开，给重试入口
    noMore: false,  // 当前页已达后端 pages，停止触底请求
    scrollLeft: 0,   // 字牌 scroll-left（px），令字变化后把该牌滚到正中
    stuck: false,    // 字牌行已贴在顶部（fixed）
    barH: 0          // 字牌行实测高度（px），贴顶后占位块用它补高度
  },

  onReady() {
    // 吸顶机制见 utils/sticky.js：先量字牌行高度，哨兵滚出顶部后切 fixed 并补等高占位
    sticky.measure(this, '.chars-wrap');
    this._stampObserver = sticky.watch(this, { sentinel: '.chars-sentinel', bar: '.chars-wrap' });
  },

  /** 令字对应的字牌滚到可视区正中；不在候选里（手输的字）就不滚。
   *  不用 scroll-into-view（要求先清空再设值、且节点必须已挂载，真机上时序不稳）：
   *  渲染回调里按真实布局算 scroll-left，确定性的。 */
  _scrollToChar(char, chars) {
    const idx = (chars || []).indexOf(char);
    if (idx < 0) return;
    const q = wx.createSelectorQuery();
    q.select('.chars').boundingClientRect();
    q.select('.chars').scrollOffset();
    q.select('#chip-' + idx).boundingClientRect();
    q.exec((res) => {
      const sv = res && res[0];
      const so = res && res[1];
      const it = res && res[2];
      if (!sv || !it) return;
      const cur = (so && so.scrollLeft) || 0;
      const left = cur + (it.left - sv.left) - (sv.width - it.width) / 2;
      this.setData({ scrollLeft: Math.max(0, Math.round(left)) });
    });
  },

  /** 按"最近浏览的诗 / 默认字表"组装令字与候选字；镜像未就绪时走默认字表 */
  _buildChars(preset) {
    const current = userdata.getHistory()[0];
    let chars = [];
    let sourceTitle = '';
    let fromPoem = false;
    if (current && current.content) {
      chars = poemUtil.pickFeihuaChars(current.content, 10);
      if (chars.length) {
        sourceTitle = current.title || '';
        fromPoem = true;
      }
    }
    if (!chars.length) chars = poemUtil.shuffle(DEFAULT_CHARS).slice(0, 10);
    let char = preset || poemUtil.pickLingChar(chars);
    // 带过来的字若不在候选里，补进候选，保证 chip 能高亮
    if (char && chars.indexOf(char) === -1) chars = [char].concat(chars.slice(0, 9));
    return { char, chars, sourceTitle, fromPoem };
  },

  onLoad(options) {
    // 先渲染后增强：取诗请求不依赖用户镜像，不再 await userdata.ready()，
    // 后端一抖就全屏「找诗中…」的根因就在这里。镜像没就绪时先按默认字表起令。
    const preset = options && options.char ? decodeURIComponent(options.char) : '';
    const init = this._buildChars(preset);
    this._charTouched = false;
    this.setData({ char: init.char, lastChar: init.char, chars: init.chars,
      sourceTitle: init.sourceTitle, fromPoem: init.fromPoem }, () => {
      this.fetch();
      this._scrollToChar(init.char, init.chars);
    });
    // 镜像就绪后再按"当前诗"校正候选字与令字。用户已经换字/手输则一律不覆盖。
    userdata.ready().then(() => {
      if (this._charTouched || preset) return;
      const next = this._buildChars('');
      if (!next.fromPoem || next.chars.join('') === this.data.chars.join('')) return;
      this._fetchToken = (this._fetchToken || 0) + 1;
      this._fetching = false;
      this.setData({ char: next.char, lastChar: next.char, chars: next.chars,
        sourceTitle: next.sourceTitle, fromPoem: true, list: [], page: 1, total: 0, noMore: false }, () => {
        this.fetch();
        this._scrollToChar(next.char, next.chars);
      });
    }).catch(() => { /* 镜像加载失败：保持默认字表的结果 */ });
  },

  /** 另起一令：仍以当前诗为源重新抽一组字，并随机定一个新令字（结果列表随之更换）；随机起令则重新打乱 */
  reshuffle() {
    if (this._inputTimer) clearTimeout(this._inputTimer);
    this._charTouched = true; // 用户主动换令，别让后续镜像就绪回调覆盖
    haptic.light();
    const current = userdata.getHistory()[0];
    let chars = [];
    let sourceTitle = '';
    let fromPoem = false;
    if (current && current.content) {
      chars = poemUtil.pickFeihuaChars(current.content, 10);
      if (chars.length) { sourceTitle = current.title || ''; fromPoem = true; }
    }
    if (!chars.length) chars = poemUtil.shuffle(DEFAULT_CHARS).slice(0, 10);
    const char = poemUtil.pickLingChar(chars);
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false; // 允许新字请求立即发出，不被旧请求的锁吞掉
    this.setData({ char, lastChar: char, chars, sourceTitle, fromPoem, list: [], page: 1, total: 0, noMore: false }, () => {
      this.fetch();
      this._scrollToChar(char, chars);
    });
  },

  pickChar(e) {
    if (this._inputTimer) clearTimeout(this._inputTimer);
    this._charTouched = true;
    haptic.light();
    const char = e.currentTarget.dataset.char;
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false;
    this.setData({ char, lastChar: char, list: [], page: 1, total: 0, noMore: false }, () => this.fetch());
  },

  /** 输入框改字：防抖 500ms 后按新字重新搜；清空不触发搜索，列表继续显示上一个令字（lastChar）的结果 */
  onCharInput(e) {
    const char = (e.detail.value || '').slice(0, 1);
    // input 初始 value 绑定在某些基础库会回调一次 input 事件，同值时不能触发搜索
    if (char === this.data.char) return;
    if (char) this._charTouched = true;
    this.setData({ char });
    if (this._inputTimer) clearTimeout(this._inputTimer);
    if (!char) return;
    this._inputTimer = setTimeout(() => this.searchCustomChar(), 500);
  },

  /** 键盘「完成」：立即按新字搜；空着按完成则把输入框还原成当前令字 */
  onCharConfirm() {
    if (this._inputTimer) clearTimeout(this._inputTimer);
    if (!(this.data.char || '').trim()) { this.setData({ char: this.data.lastChar }); return; }
    this.searchCustomChar();
  },

  /** 自定义令字生效：重置列表与总数后重新取数 */
  searchCustomChar() {
    const char = (this.data.char || '').trim();
    if (!char) return;
    this._charTouched = true;
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false;
    this.setData({ char, lastChar: char, list: [], page: 1, total: 0, noMore: false }, () => this.fetch());
  },

  /**
   * 按令字分页取诗（后端 /poems?char=&page=&page_size=）。
   * 分页天然不重复、有 pages 终点，不需要随机抽样那套 seen 去重与空转判断。
   * 卡片只展示一行：优先展示含令字的那句，避免 content[0] 不含关键字丢掉飞花令重点。
   * 实例级 _fetching 锁挡住 onLoad / onReachBottom / 输入框防抖的重复取数。
   */
  async fetch() {
    // 取 lastChar 而不是 char：输入框清空时 char 为空，但本次请求仍属于上一个令字，
    // 之前用 char 做返回守卫会让在途结果被丢弃、loading 永远不落
    const char = (this.data.lastChar || '').trim();
    if (!char) {
      wx.showToast({ title: '先选一个字', icon: 'none' });
      return;
    }
    if (this._fetching || this.data.noMore) return;
    this._fetching = true;
    // 初次进入（onLoad 路径）没人初始化 _fetchToken：undefined 与 token=0 不等，
    // 会让返回守卫 0 !== undefined 恒真、吞掉首次响应（loading 永远不落、触底也被锁死）。
    if (this._fetchToken === undefined) this._fetchToken = 0;
    const token = this._fetchToken;
    const page = this.data.page;
    const firstLoading = page === 1 && this.data.list.length === 0;
    this.setData({ loading: true, firstLoading, loadError: false });
    try {
      const res = await api.getPoemsPage({
        char, page, page_size: this.data.pageSize
      });
      // 切字后旧请求作废：不能让旧字的结果覆盖新字的列表（原来 _fetching 锁还会
      // 直接吞掉新字请求，导致"标题是新字、内容是旧字"）。
      if (token !== this._fetchToken || char !== (this.data.lastChar || '').trim()) return;
      const rows = (res && res.list) || [];
      const items = rows.map((p) => {
        const lines = p.content || [];
        const hitLine = lines.find((line) => line.indexOf(char) >= 0) || lines[0] || '';
        return Object.assign({}, p, { hitLine });
      });
      const total = Number(res && res.total) || 0;
      this._syncTitle(char);
      const pages = Number(res && res.pages) || 0;
      const loaded = this.data.list.length + items.length;
      // 后端 pages 是天然终点；旧后端没给 pages 时用 total 兜底；空结果直接判定到头
      const noMore = pages > 0 ? page >= pages : (total > 0 ? loaded >= total : true);
      const patch = { total, page: page + 1, noMore, loading: false, firstLoading: false, loadError: false };
      if (page === 1) {
        patch.list = items;
      } else {
        // 追加只按路径写入新切片（list[20]、list[21]…），不重发整张列表：
        // 整张重发会让渲染层重排整页，吸顶的字牌行每次都要重算 sticky 位置，真机上就是「顶部闪一下」
        const base = this.data.list.length;
        items.forEach((p, i) => { patch['list[' + (base + i) + ']'] = p; });
      }
      this.setData(patch);
    } catch (e) {
      if (token !== this._fetchToken) return;
      // 网络/服务故障 ≠ 这个字没有诗：单独记状态，WXML 给重试入口，别让用户反复换字
      this.setData({ loading: false, firstLoading: false, loadError: true });
      wx.showToast({ title: '加载失败', icon: 'none' });
    } finally {
      // 只有当前代次的请求才能清锁：旧请求后返回时新请求可能仍在途，误清会让同字重复触发
      if (token === this._fetchToken) this._fetching = false;
    }
  },

  /** 导航栏标题跟着令字走：「飞花令 · 花」，切字即更新，同一字不重复设置 */
  _syncTitle(char) {
    if (!char || char === this._titleChar) return;
    this._titleChar = char;
    wx.setNavigationBarTitle({ title: '飞花令 · ' + char });
  },

  /** 触底再取 20 首 */
  onReachBottom() {
    this.fetch();
  },

  /** 加载失败后原地重试同一个令字（不清令字、不另起一令） */
  retryFetch() {
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false;
    this.setData({ list: [], page: 1, total: 0, noMore: false, loadError: false }, () => this.fetch());
  },

  /** 下拉刷新：重置后重新取 20 首 */
  onPullDownRefresh() {
    this._fetchToken = (this._fetchToken || 0) + 1;
    this._fetching = false;
    this.setData({ list: [], page: 1, total: 0, noMore: false, loadError: false }, () => {
      Promise.resolve(this.fetch()).then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh());
    });
  },

  onUnload() {
    if (this._inputTimer) clearTimeout(this._inputTimer);
    if (this._stampObserver) this._stampObserver.disconnect();
  },

  goDetail(e) {
    wx.navigateTo({ url: `/pages/detail/detail?id=${e.currentTarget.dataset.id}` });
  },

  onShareAppMessage() {
    const char = this.data.lastChar || this.data.char;
    return { title: `飞花令 · 含「${char}」的诗句`, path: `/pages/feihualing/feihualing?char=${encodeURIComponent(char)}` };
  },

  onShareTimeline() {
    const char = this.data.lastChar || this.data.char;
    return { title: `飞花令 · 含「${char}」的诗句`, query: `char=${encodeURIComponent(char)}` };
  }
});

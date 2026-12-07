const api = require('../../services/poetry');
const ugc = require('../../services/contribution');
const userdata = require('../../services/userdata');
const dynastyUtil = require('../../utils/dynasty');
const fmt = require('../../utils/format');

/** 朝代足迹：数据由后端按收藏/浏览**全量**聚合（GET /users/footprint），前端只负责铺满全部朝代节点
    （后端已把朝代名归一到简体并去掉「朝」后缀）。
    不能拿启动镜像本地算：那里浏览记录只取最近 50 条，更早的会漏算。 */
/**
 * 头像压缩：chooseAvatar 给的是临时原图，直接 base64 入库会让每次启动的 bootstrap
 * 都下发几十 KB（base64 再膨胀 33%）。这里裁成正方形缩到 200×200 以内再编码，
 * 结果约 5~15KB，稳定低于后端 60KB 上限。
 *
 * 2026-12-07 修掉两个导致「头像过大」的参数坑：
 * 1. canvasToTempFilePath 的 quality 范围是 (0,1]，传 80/50 按官方文档会被当作 1.0，
 *    等于完全没压缩；wx.compressImage 的 quality 才是 0~100，两个 API 别混用。
 * 2. destWidth/destHeight 不传时默认 = width × 屏幕像素密度，高分屏 200 会导出 600px，
 *    体积翻 9 倍。这里显式锁死输出像素。
 * 仍超限则逐级降档；canvas 不可用时回退 wx.compressImage，保证头像功能不失效。
 */
const AVATAR_MAX = 60000;
function compressAvatar(src) {
  return new Promise((resolve, reject) => {
    const readFile = (filePath) => {
      wx.getFileSystemManager().readFile({
        filePath, encoding: 'base64',
        success: (r) => (r.data && r.data.length <= AVATAR_MAX ? resolve(r.data) : reject(new Error('头像过大，请换一张图片'))),
        fail: reject,
      });
    };
    // 注意：这里 quality 是 0~100（wx.compressImage），与上面 canvas 的 0~1 不同
    const readOriginal = () => {
      if (!wx.compressImage) return readFile(src);
      wx.compressImage({
        src, quality: 50, compressedWidth: 160, compressedHeight: 160,
        success: (r) => readFile(r.tempFilePath),
        fail: () => readFile(src),
      });
    };
    wx.getImageInfo({
      src,
      success(info) {
        const c = wx.createCanvasContext('avatarCompress');
        if (!c) return readOriginal();
        // 居中裁成正方形，避免把长方头像拉伸变形
        const s = Math.min(info.width, info.height);
        const tries = [
          { side: 200, quality: 0.8 },
          { side: 160, quality: 0.6 },
          { side: 128, quality: 0.4 }
        ];
        const attempt = (i) => {
          if (i >= tries.length) return reject(new Error('头像过大，请换一张图片'));
          const { side, quality } = tries[i];
          c.clearRect(0, 0, 200, 200);
          c.drawImage(src, (info.width - s) / 2, (info.height - s) / 2, s, s, 0, 0, side, side);
          c.draw(false, () => {
            wx.canvasToTempFilePath({
              canvasId: 'avatarCompress',
              x: 0, y: 0, width: side, height: side,
              destWidth: side, destHeight: side,
              fileType: 'jpg', quality,
              success: (r) => {
                wx.getFileSystemManager().readFile({
                  filePath: r.tempFilePath, encoding: 'base64',
                  success: (d) => {
                    if (d.data && d.data.length <= AVATAR_MAX) return resolve(d.data);
                    // 仍超限 → 降档再压；最后一档还超才报错，绝不把超限数据发给后端
                    attempt(i + 1);
                  },
                  fail: readOriginal,
                });
              },
              fail: readOriginal,
            });
          });
        };
        attempt(0);
      },
      fail: readOriginal,
    });
  });
}

function buildFootprint(data) {
  const counts = {};
  ((data && data.items) || []).forEach((it) => {
    counts[it.name] = (counts[it.name] || 0) + (Number(it.count) || 0);
  });
  // 表外名字原样追加在末尾（后端已归一，正常不会出现），保持与后端相同排序规则
  const names = dynastyUtil.ORDER.concat(
    Object.keys(counts).filter((n) => dynastyUtil.ORDER.indexOf(n) < 0).sort()
  );
  let total = 0;
  const nodes = names.map((name) => {
    const c = counts[name] || 0;
    total += c;
    return { name, count: c, countText: c ? String(c) : '' };
  });
  const touched = nodes.filter((n) => n.count > 0).length;
  return {
    // 没有任何朝代有留痕时整卡隐藏：空时间轴占一屏位置，对用户只是噪音
    hasFootprint: touched > 0,
    footprintNodes: nodes,
    footprintSub: touched ? `踏过 ${touched} 朝 · ${total} 首留痕` : ''
  };
}

Page({
  data: {
    favorites: [],
    history: [],
    serviceOk: null,
    ugcSource: 'local',
    ugcNickName: '诗友',
    avatarUrl: '',
    favPoemCount: 0,     // 我收藏的诗词数（后端 total）
    viewCount: 0,        // 浏览过的诗词数（后端 total）
    // 三类补充计数：1 个聚合接口拿全，数字留在本页右侧，点进去才拉分页列表
    myContribCount: 0,
    myFavCount: 0,
    myLikedCount: 0,
    // 朝代足迹时间轴：默认隐藏，有数据才由 buildFootprint 打开
    hasFootprint: false,
    footprintNodes: [],
    footprintSub: '',
    // 署名就地编辑：只读态点名字 → 同一行变输入框并聚焦
    nickEditing: false,
    nickDraft: '',
    nickFocus: false,
    // 公众号二维码弹层：qrLeaving = 正在播退场动画
    qrModal: false,
    qrLeaving: false
  },

  async onLoad() {
    this.setData({ ugcSource: ugc.getSourceName(), ugcNickName: ugc.getNickName() });
    // 两个首屏加载并行：用户资料读内存镜像（app 启动已拉过），UGC 计数走 1 个聚合接口
    this.loadUserData();
    this.loadUgcCounts();
    // health() 无论健康与否都 resolve（内部已降级），必须检查 ok 字段
    api.health().then((h) => this.setData({ serviceOk: !!(h && h.ok) })).catch(() => this.setData({ serviceOk: false }));
  },

  /** 三个补充入口的计数：一次请求拿全，口径与列表页 total 一致 */
  async loadUgcCounts() {
    try {
      // 必须等静默登录换稳定身份后再发，否则用旧随机 ID 会查到空计数。
      // ready() 与 loadUserData 共享同一个 Promise / 内存镜像，不会重复发请求。
      await userdata.ready().catch(() => {});
      const c = await ugc.mineCounts();
      this.setData({
        myContribCount: Number(c && c.contrib) || 0,
        myFavCount: Number(c && c.fav) || 0,
        myLikedCount: Number(c && c.liked) || 0
      });
      // 记下本次计数对应的版本；之后 onShow 只有版本变了才重拉
      const app = getApp();
      this._ugcVersion = (app && app.globalData && app.globalData.ugcVersion) || 0;
    } catch (e) { /* 计数取不到就保留上次数值 */ }
  },

  /** 从后端镜像刷新收藏/浏览；不降级，失败提示一次 */
  async loadUserData() {
    try {
      const data = await userdata.ready();
      const s = userdata.getStats();
      this.setData({
        favorites: userdata.getFavorites(),
        history: userdata.getHistory(),
        favPoemCount: s.favorites,
        viewCount: s.views,
        ugcNickName: (data && data.me && data.me.nickName) || ugc.getNickName(),
        avatarUrl: (data && data.me && data.me.avatarUrl) || ''
      });
      this.loadFootprint();
    } catch (e) {
      this.setData({ favorites: [], history: [], avatarUrl: '' });
      wx.showToast({ title: '用户数据加载失败：' + fmt.friendlyError(e), icon: 'none', duration: 2500 });
    }
  },

  /** 朝代足迹：后端全量聚合结果，按 stats 版本缓存，切 tab 不重复请求 */
  async loadFootprint(force) {
    try {
      const data = await userdata.getFootprint(force);
      this.setData(buildFootprint(data));
    } catch (e) { /* 后端不可用时保留上次数值，不用截断的本地镜像伪造 */ }
  },

  async onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    // 切回本页先从内存同步数字（零请求）。
    // 只有收藏/浏览数量变了才重拉足迹，单纯切 tab 不发请求。
    const s = userdata.getStats();
    this.setData({
      favorites: userdata.getFavorites(),
      history: userdata.getHistory(),
      favPoemCount: s.favorites,
      viewCount: s.views
    });
    const fk = s.favorites + '/' + s.views;
    if (this._footprintKey !== undefined && this._footprintKey !== fk) {
      this.loadFootprint(true);
    } else {
      const cached = userdata.getFootprintCached();
      if (cached) this.setData(buildFootprint(cached));
    }
    this._footprintKey = fk;
    const v = (getApp().globalData && getApp().globalData.ugcVersion) || 0;
    if (this._loaded && this._ugcVersion !== undefined && v !== this._ugcVersion) {
      this.loadUgcCounts();
    }
    this._loaded = true;
  },

  /** 下拉刷新：补充计数、朝代足迹、服务状态各重拉一次；全部收尾后再收起下拉 */
  async onPullDownRefresh() {
    const s = userdata.getStats();
    this.setData({
      favorites: userdata.getFavorites(),
      history: userdata.getHistory(),
      favPoemCount: s.favorites,
      viewCount: s.views
    });
    try {
      await Promise.all([
        this.loadUgcCounts(),
        // refresh() 重建内存镜像：原来下拉只读内存，核心数据永远不刷新
        userdata.refresh().catch((e) => console.warn('[mine] 用户数据刷新失败', e)),
        api.health(true).then((h) => this.setData({ serviceOk: !!(h && h.ok) })).catch(() => this.setData({ serviceOk: false }))
      ]);
      // 足迹必须排在 refresh 之后：按刷新后的 stats 版本聚合，放前面会拿到旧版本
      await this.loadFootprint(true);
      const s2 = userdata.getStats();
      this.setData({
        favorites: userdata.getFavorites(), history: userdata.getHistory(),
        favPoemCount: s2.favorites, viewCount: s2.views
      });
      this._footprintKey = s2.favorites + '/' + s2.views;
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  /** 收藏 / 浏览已拆成独立列表页，滚动分页加载 */
  goFavorites() { wx.navigateTo({ url: '/pages/mylist/mylist?mode=fav' }); },
  goHistory() { wx.navigateTo({ url: '/pages/mylist/mylist?mode=history' }); },

  goFeihualing() {
    wx.navigateTo({ url: '/pages/feihualing/feihualing' });
  },

  goMyContributions() {
    wx.navigateTo({ url: '/pages/contributions/contributions?mode=mine' });
  },

  goMyFavContributions() {
    wx.navigateTo({ url: '/pages/contributions/contributions?mode=fav' });
  },

  goMyLikedContributions() {
    wx.navigateTo({ url: '/pages/contributions/contributions?mode=liked' });
  },

  /**
   * 署名就地编辑：点名字（或「修改」）让这一行直接变成输入框并聚焦。
   * input 仍用 type=nickname——微信键盘上方的「使用微信昵称」一键填入只在
   * type=nickname 的输入框聚焦时出现，这是微信唯一允许拿到微信名的通道。
   */
  editNickName() {
    if (this.data.nickEditing) return;
    this.setData({
      nickEditing: true,
      nickDraft: this.data.ugcNickName || '',
      nickFocus: false
    }, () => {
      // wx:if 新建的 input 与状态同批渲染时直接给 true 可能拿不到焦点，等挂载完再聚焦
      this.setData({ nickFocus: true });
    });
  },

  onNickInput(e) {
    this.setData({ nickDraft: (e && e.detail && e.detail.value) || '' });
  },

  /** 失焦即收尾：点空白处、切 tab 都会触发，避免输入框留在页面上不退出 */
  onNickBlur() {
    if (!this.data.nickEditing || this._nickSaving) return;
    this.saveNickName();
  },

  /** 阻止二维码弹层内的点击冒泡到遮罩，避免点图片/按钮时误关闭 */
  noop() {},

  /** 保存署名：2~12 字的校验与后端一致，否则超长会被静默截断 */
  async saveNickName() {
    if (this._nickSaving) return;
    const name = String(this.data.nickDraft || '').trim();
    const len = Array.from(name).length;
    const exit = () => this.setData({ nickEditing: false, nickFocus: false });
    if (len < 2 || len > 12) {
      exit();
      wx.showToast({ title: '署名需 2~12 个字', icon: 'none' });
      return;
    }
    // 没改动就直接收起，不发请求
    if (name === this.data.ugcNickName) return exit();
    this._nickSaving = true;
    try {
      const me = await userdata.updateMe({ nickName: name });
      const saved = ugc.setNickName((me && me.nickName) || name);
      this.setData({ ugcNickName: saved, nickEditing: false, nickFocus: false });
      wx.showToast({ title: '署名已更新', icon: 'none' });
    } catch (e) {
      // 失败保留编辑态，用户可直接重试；focus 收起避免键盘反复弹
      this.setData({ nickFocus: false });
      wx.showToast({ title: '保存失败：' + fmt.friendlyError(e), icon: 'none', duration: 2500 });
    } finally {
      this._nickSaving = false;
    }
  },

  /**
   * 微信头像授权：open-type="chooseAvatar" 拿到的是临时文件路径，微信不保证长期有效，
   * 所以读成 base64 data URL 直接入库，换手机也能恢复。
   */
  async onChooseAvatar(e) {
    const src = e && e.detail && e.detail.avatarUrl;
    if (!src) return;
    wx.showLoading({ title: '保存中' });
    // showToast 与 showLoading 共用同一个原生浮层：若在 showLoading 期间弹 toast，
    // 紧随其后的 hideLoading() 会把 toast 一起关掉——表现为提示「一闪而过」。
    // 所以先把结果记下来，等 loading 收起后再统一弹提示。
    let ok = false;
    let errorMsg = '';
    try {
      // 头像以 base64 存库并在每次启动的 bootstrap 里下发，原图 50~150KB 再膨胀 33%，
      // 纯属浪费流量。compressAvatar 已裁到 200×200 并修正 quality/destWidth（见函数注释），
      // 结果约 5~15KB，肉眼无差；后端 60KB 上限作为最后一道保险。
      const b64 = await compressAvatar(src);
      const dataUrl = 'data:image/jpeg;base64,' + b64;
      await userdata.updateMe({ avatarUrl: dataUrl });
      this.setData({ avatarUrl: dataUrl });
      ok = true;
    } catch (err) {
      errorMsg = fmt.friendlyError(err);
    } finally {
      wx.hideLoading();
    }
    // hideLoading 之后再弹，避免被误关；失败文案较长，给足阅读时间。
    wx.showToast({
      title: ok ? '头像已更新' : ('设置失败：' + errorMsg),
      icon: 'none',
      duration: 2500,
    });
  },

  /** 公众号二维码弹层：纯本地展示，无任何请求，备案期也能用 */
  showQrModal() { this.setData({ qrModal: true, qrLeaving: false }); },
  /** 先播 160ms 退场动画再卸节点；动画期间重复点按直接忽略 */
  closeQrModal() {
    if (!this.data.qrModal || this.data.qrLeaving) return;
    this.setData({ qrLeaving: true });
    setTimeout(() => this.setData({ qrModal: false, qrLeaving: false }), 160);
  },

  /** 再点「我的」tab：回到顶部 */
  onTabRetap() { wx.pageScrollTo({ scrollTop: 0, duration: 200 }); },

  onShareAppMessage() {
    return { title: '云寻诗 · 我的诗词收藏', path: '/pages/mine/mine' };
  }
});

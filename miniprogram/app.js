App({
  globalData: {},
  onLaunch() {
    // 古诗朗读：iOS 真机上系统静音键会强制静音 InnerAudioContext，
    // 必须在 App 启动全局设置 obeyMuteSwitch=false 才能真正绕过。
    // 只在单个音频实例上设不靠谱（时机敏感、部分基础库无效），这是"模拟器有声、iPhone 没声"的典型原因。
    try {
      if (wx.setInnerAudioOption) {
        wx.setInnerAudioOption({ obeyMuteSwitch: false, speakerOn: true });
      }
    } catch (e) { console.warn('[app] 音频选项设置失败', e); }
    // 用户众包补充：默认走自建后端入库（含诗中地坐标落库），后端不可用时自动退回本地存储
    try {
      const ugc = require('./services/contribution');
      ugc.setAdapter(new ugc.RemoteAdapter(null, { fallbackOnError: true }));
    } catch (e) { /* 适配器初始化失败时保持 LocalAdapter 默认，不影响启动 */ }
    // 用户数据：先静默登录拿稳定身份（未配凭证则沿用本机身份），再迁移本地旧数据、拉取内存镜像
    try {
      const auth = require('./services/auth');
      const userdata = require('./services/userdata');
      auth.login().then(() => userdata.init()).catch((e) => console.warn('[app] 用户数据加载失败', e));
    } catch (e) { console.warn('[app] 用户身份初始化异常', e); }
    // 加载书法字体（草书/行书子集，低版本静默降级）
    require('./services/fonts').loadCalligraphyFonts();
  }
});

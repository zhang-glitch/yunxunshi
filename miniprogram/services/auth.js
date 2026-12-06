/**
 * 静默登录服务 —— 微信 openid → 稳定 userId
 *
 * 为什么需要：旧身份 ugc.getUserId() 是本机随机生成的，换手机就变，
 * 导致「我的补充 / 收藏的补充 / 收藏诗词 / 浏览记录」全部查不回来。
 * 登录后 userId 由服务端按 openid 派生，跟微信号走，换设备自动恢复。
 *
 * 失败策略：wx.login 静默、不弹窗。后端没配 AppSecret / 网络失败时保留旧随机身份，
 * 用户仍能正常使用当前设备上的全部数据——这是身份获取过渡，不是数据降级。
 */
const cfg = require('./config');
const ugc = require('./contribution');
const breaker = require('./breaker');

let loginPromise = null;

function request(method, path, data) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: cfg.selfBase() + path,
      method,
      data: data || {},
      header: { 'content-type': 'application/json' },
      timeout: cfg.TIMEOUT,
      success(res) {
        const body = res && res.data;
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0) resolve(body.data);
        else reject(new Error((body && body.message) || `登录请求失败(${res && res.statusCode})`));
      },
      fail: (e) => reject(e)
    });
  });
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || !wx.login) return reject(new Error('当前环境不支持微信登录'));
    wx.login({ success: (r) => r && r.code ? resolve(r.code) : reject(new Error('未获取到登录 code')), fail: reject });
  });
}

async function doLogin() {
  const cached = ugc.getUser ? ugc.getUser() : null;
  // 老用户：上次已换成 openid 派生的稳定 ID（wxUserId 标记），本次启动无需再问后端。
  // 省掉 /auth/config + wx.login + /auth/login 三次往返（真机约 0.3~0.9s 首屏前的空转）。
  // 例外：加了 token 鉴权后，旧版本缓存的身份没有 token，直接复用会在每个私有接口被 401。
  // 所以必须「有 wxUserId 且手里有 token」才能走快捷路径；否则重新静默登录换一个 token。
  if (cached && cached.userId && cached.wxUserId && cached.token) {
    return { userId: cached.userId, isNew: false, migrated: false, cached: true };
  }
  // 凭证没配就不用浪费一次 wx.login（开发者工具常处于这种状态）。
  // 只读的 /auth/config 参与共享熔断：冷却期直接按「未配置」处理，沿用本机身份，
  // 不阻断登录本身；POST /auth/login 是写操作，永远走原请求不受熔断影响。
  const conf = breaker.isCooling()
    ? { configured: false }
    : await request('GET', '/auth/config')
      .then((r) => { breaker.noteSuccess(); return r; })
      .catch(() => { breaker.noteFailure(); return { configured: false }; });
  if (!conf || !conf.configured) {
    console.info('[auth] 后端未配置微信凭证，沿用本机身份');
    return null;
  }
  const code = await wxLogin();
  // 只有「本机随机身份」才需要迁移。缓存里带 wxUserId 标记说明这个 ID 本来就是 openid 派生的
  // 稳定身份，这次只是缺 token 重新登录（升级路径）。若仍把它当 legacyUserId 传，后端按
  // openid 派生出的新 ID 与它相同，会判定「两个不同身份合并」而返回 400，导致登录失败、
  // 全站私有接口 401。所以这种情况必须传空，明确告诉后端「无需迁移」。
  const cachedForLegacy = ugc.getUser ? ugc.getUser() : null;
  const legacyUserId = (cachedForLegacy && cachedForLegacy.wxUserId) ? '' : ugc.getUserId();
  const data = await request('POST', '/auth/login', { code, legacyUserId });
  if (!data || !data.userId) throw new Error('登录响应缺少 userId');

  // 覆盖本地身份：contribution / userdata 的 uid() 都从 ugc_user 动态读取，改一处即可全链路生效
  const u = ugc.getUser ? ugc.getUser() : null;
  // wxUserId 标记「这是微信派生的稳定身份」，供下次启动直接复用，不再重复登录
  const next = Object.assign({}, u || {}, { userId: data.userId, wxUserId: true });
  if (data.nickName) next.nickName = data.nickName;
  // token 随身份一起落盘；后续所有请求的 Authorization 都从这里读。
  if (data.token) next.token = data.token;
  else delete next.token; // 后端没签（老版本）就清掉，避免拿旧 token 一路 401
  ugc.setUser(next);

  console.info('[auth] 静默登录成功', data.isNew ? '新用户' : '老用户', data.migrated);
  return data;
}

/** App 启动时调用一次；失败内部吞掉并返回 null，不阻塞页面渲染 */
let loginFailed = false;
function login() {
  if (!loginPromise) {
    loginPromise = doLogin().then((r) => {
      loginFailed = !r;
      return r;
    }).catch((e) => {
      console.warn('[auth] 静默登录失败，沿用本机身份：', e && e.message);
      loginFailed = true;
      loginPromise = null; // 失败后清缓存，允许后续 ready() 重试
      return null;
    });
  }
  return loginPromise;
}

/** userdata.load() 等待登录完成再发请求：失败态允许重试，不再永久锁定旧随机 ID */
function ready() {
  if (loginPromise) return loginPromise;
  if (loginFailed) return login(); // 上次失败过 → 再试一次（后端/网络恢复后可自动拿到稳定身份）
  return Promise.resolve(null);
}

function reset() { loginPromise = null; loginFailed = false; }

/**
 * token 被后端判定失效（密钥轮换/过期）时调用：清掉旧 token 和登录缓存，重新静默登录。
 * 多个请求同时 401 时共用同一个 promise，只登一次，避免 wx.login 风暴。
 * 返回新的登录结果；失败返回 null，调用方按普通错误处理即可。
 */
let reloginPromise = null;
function relogin() {
  if (reloginPromise) return reloginPromise;
  const u = ugc.getUser ? ugc.getUser() : null;
  if (u && u.token) {
    const next = Object.assign({}, u);
    delete next.token;
    ugc.setUser(next);
  }
  reset();
  reloginPromise = login().then((r) => { reloginPromise = null; return r; })
    .catch((e) => { reloginPromise = null; return null; });
  return reloginPromise;
}

module.exports = { login, ready, reset, relogin };

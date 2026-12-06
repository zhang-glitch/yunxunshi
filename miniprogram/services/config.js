/**
 * 数据源配置 —— 自建后端优先，第三方 API 作为回退
 *
 * 三个来源的优先级：
 *   1) self     自建 NestJS 后端（数据全、搜索准、译文赏析来自合并数据源）
 *   2) legacy   原第三方 poetry.palemoky.com（第三方挂了就跳过）
 *   3) fallback 本地 25 首兜底（永远有内容）
 *
 * 地址自适配（selfBase）：
 *   - 微信开发者工具 / Node 测试环境 → http://localhost:3000
 *   - 真机预览                       → http://<LAN_IP>:3000（LAN_IP 来自 services/lan-ip.local.js，见该目录 example 模板）
 * 生产环境：把 PROD_BASE 设为已备案的 HTTPS 域名，并把 FORCE_HOST 设为 'prod'。
 * 生产构建自动跳过第三方 legacy 回退，只保留「自建 → 本地兜底」。
 */
const LAN_IP = (require('./lan-ip').LAN_IP) || 'localhost';

// ============================================================
// 生产环境配置（备案通过后，只改这两行）
//   PROD_BASE  填 https://你的已备案域名/api/v1
//   FORCE_HOST 填 'prod'
// 改完在开发者工具「上传」新版本即可，其余代码无需改动。
// ============================================================
const PROD_BASE = '';   // 例：'https://api.xunshi.example.com/api/v1'
const FORCE_HOST = '';  // '' 自动 / 'devtools' / 'device' / 'prod'

/**
 * 生产配置完整性校验：FORCE_HOST=prod 但 PROD_BASE 没填时，
 * 明确报错而不是悄悄退回 localhost（真机上 localhost 指向用户手机，必现 request:fail）。
 */
if (FORCE_HOST === 'prod' && !PROD_BASE) {
  throw new Error('[config] FORCE_HOST=prod 但 PROD_BASE 为空，请先填备案域名');
}

/**
 * 发布前自检：供开发者工具编译期/验收脚本调用，返回未通过项。
 * 解决「忘了改 FORCE_HOST」——那种情况不会抛错，但真机全量走 LAN IP 或第三方兜底。
 * 只在 envVersion=release（正式版）时校验；develop/trial 不影响本地开发。
 */
function preflight() {
  const issues = [];
  let envVersion = 'develop';
  try {
    if (typeof wx !== 'undefined' && wx.getAccountInfoSync) {
      envVersion = (wx.getAccountInfoSync().miniProgram || {}).envVersion || envVersion;
    }
  } catch (e) { /* 非小程序环境跳过 */ }
  if (envVersion === 'release') {
    if (FORCE_HOST !== 'prod') issues.push('FORCE_HOST 未设为 prod，正式版会走开发地址');
    if (!PROD_BASE || !/^https:\/\//.test(PROD_BASE)) issues.push('PROD_BASE 未填已备案 HTTPS 域名');
  }
  return issues;
}

const SELF_BASE = 'http://localhost:3000/api/v1';
const LEGACY_BASE = 'https://poetry.palemoky.com/api';

// 是否优先走自建后端。设为 false 可强制走旧 API（便于 A/B 对比）
const PREFER_SELF = true;

// 单次请求超时（毫秒）：12s 太长，自建挂掉时用户要干等。
// 生产跳过 legacy 后，最坏 8s 就进本地兜底；配合熔断 3 连败后 30s 内直接兜底。
const TIMEOUT = 8000;

// 生产构建：跳过第三方旧 API。第三方多半不在 request 合法域名里，这一跳纯属白等 8 秒。
const SKIP_LEGACY = FORCE_HOST === 'prod';

/**
 * 今日一诗是否按「本地日历日」固定一首。
 *  - true ：同一天始终同一首（跨天自动换）；下拉刷新只刷新统计，不换诗；
 *           诗笺下方提供「另寻一首」，用户主动点才换，且当天内保持不回退。
 *  - false：恢复「刷新一次换一次」——下拉刷新、重新取数都重新随机。
 * 后端 /poems/random 用 rand 阈值均匀采样（旧库无 rand 才回退 $sample），按日固定完全由前端按日缓存实现。
 */
const DAILY_POEM_FIXED = true;

/** 按运行环境返回自建后端地址 */
function selfBase() {
  if (FORCE_HOST === 'prod' && PROD_BASE) return PROD_BASE;
  if (FORCE_HOST === 'devtools') return SELF_BASE;
  if (FORCE_HOST === 'device') return `http://${LAN_IP}:3000/api/v1`;

  let platform = '';
  try {
    if (typeof wx !== 'undefined' && wx.getDeviceInfo) {
      platform = (wx.getDeviceInfo().platform || '').toLowerCase();
    } else if (typeof wx !== 'undefined' && wx.getSystemInfoSync) {
      platform = (wx.getSystemInfoSync().platform || '').toLowerCase(); // 老基础库兜底
    }
  } catch (e) { /* 非小程序环境，按本地处理 */ }

  // devtools：开发者工具内置模拟器，与电脑同源，走 localhost
  // android / ios：真机，需走电脑在局域网的 IP
  const isDevice = platform === 'android' || platform === 'ios';
  const host = isDevice ? LAN_IP : 'localhost';
  return `http://${host}:3000/api/v1`;
}

/**
 * 鉴权请求头：token 存在 ugc_user.token 里（登录成功时写入）。
 * 直接读 storage 而不 require contribution，避免 config → contribution → config 循环依赖。
 * 本地降级身份没有 token 时返回空对象，后端会按本机身份放行，不影响离线可用。
 */
function authHeaders() {
  let token = '';
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      const u = wx.getStorageSync('ugc_user');
      token = (u && u.token) || '';
    }
  } catch (e) { /* 存储不可用：按无 token 处理 */ }
  return token ? { Authorization: 'Bearer ' + token } : {};
}

module.exports = {
  authHeaders,
  SELF_BASE,
  LAN_IP,
  PROD_BASE,
  FORCE_HOST,
  LEGACY_BASE,
  PREFER_SELF,
  SKIP_LEGACY,
  TIMEOUT,
  DAILY_POEM_FIXED,
  selfBase,
  preflight
};

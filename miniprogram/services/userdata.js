/**
 * 用户数据服务层 —— 收藏 / 浏览记录 / 最近用诗人
 *
 * 数据源：自建后端 /api/v1/{users,favorites,histories}
 * 原则：**不降级**。写失败就 reject，绝不退回本地 storage 伪造成功。
 * 本地 storage 只作为「一次性迁移源」：老版本的收藏/浏览在这里，首次启动上传后清除。
 *
 * 内存镜像：维护 favorites / histories 两份数组 + favSet，供同步读取
 * （项目里有 8 处同步 getHistory()[0] / isFavorite() 用法，改成异步会牵连一大片）。
 * App 启动时 migrate+load 填充；写操作成功后同步更新内存。
 */
const cfg = require('./config');
const ugc = require('./contribution');
const auth = require('./auth');
const breaker = require('./breaker');

// —— 内存镜像（进程内，重启后由 load() 从后端重建）——
let favorites = [];
let histories = [];
let favSet = new Set();
// 统计必须用后端 total：histories 内存里只有最近 50 条，不能拿 length 当总数
let stats = { favorites: 0, views: 0 };
let loaded = false;
let offline = false; // 共享熔断冷却时返回空镜像，页面可据此标离线
let loadingPromise = null;
let loadSeq = 0; // load 代次：refresh 时递增，旧响应回来发现代次不符就不写镜像
// 写操作 in-flight 锁：同一 poemId 的收藏/浏览写串行化，避免快速双击时
// 两个请求都读到旧状态（on=true / existed=false）导致镜像重复、统计虚增。
const pendingWrites = new Map();
function withWriteLock(key, fn) {
  const prev = pendingWrites.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  pendingWrites.set(key, next);
  next.catch(() => {}).then(() => {
    if (pendingWrites.get(key) === next) pendingWrites.delete(key);
  });
  return next;
}

function uid() { return ugc.getUserId(); }

/** 统一请求：后端 {code,message,data} 包裹；非 2xx / code!=0 一律 reject，不降级 */
function request(method, path, data, retried) {
  const url = cfg.selfBase() + path;
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method,
      data: data || {},
      header: Object.assign({ 'content-type': 'application/json', 'x-user-id': uid() }, cfg.authHeaders()),
      timeout: cfg.TIMEOUT,
      success(res) {
        const body = res && res.data;
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0) {
          resolve(body.data);
        } else if (res.statusCode === 401 && !retried) {
          // token 失效：重新静默登录换 token 后只重试一次，避免无限循环
          auth.relogin().then(() => request(method, path, data, true)).then(resolve, reject);
        } else {
          reject(new Error((body && body.message) || `请求失败(${res && res.statusCode})`));
        }
      },
      fail(err) { reject(err); }
    });
  });
}

/**
 * 只读请求：与 poetry/auth/contribution 共用共享熔断。
 * 冷却期内直接 reject（不发出 8s 超时的请求），调用方据此走空镜像/离线标记。
 * 写操作仍走 request()，不受熔断影响——不能让正常收藏/提交被误阻断。
 */
function read(method, path, data) {
  if (breaker.isCooling()) {
    const e = new Error('服务冷却中');
    e.offline = true;
    return Promise.reject(e);
  }
  return request(method, path, data).then((res) => {
    breaker.noteSuccess();
    return res;
  }, (e) => {
    breaker.noteFailure();
    throw e;
  });
}

/** 写操作成功后递增全局版本号，列表页 onShow 据此决定是否重拉第一页 */
function bumpUserDataVersion() {
  try {
    const app = typeof getApp === 'function' ? getApp() : null;
    if (app && app.globalData) app.globalData.userDataVersion = (app.globalData.userDataVersion || 0) + 1;
  } catch (e) { /* Node 自测无 App，忽略 */ }
}

function syncFav(list) { favorites = list || []; favSet = new Set(favorites.map((f) => String(f.poemId))); }
function syncHist(list) { histories = list || []; }

/** 把 poem 对象转成后端收藏/浏览的冗余快照字段 */
function snapshot(poem) {
  const p = poem || {};
  return {
    poemId: String(p.id || p.sourceId || ''),
    poemTitle: p.title || '',
    authorName: (p.author && p.author.name) || p.authorName || '',
    dynasty: (p.dynasty && p.dynasty.name) || p.dynasty || ''
  };
}

// ——————————————————————————————————————————————
// 一、启动：迁移旧数据 + 拉取后端镜像
// ——————————————————————————————————————————————

/** 老版本本地数据（若存在）一次性上传；上传成功才清本地 key，失败保留下次重试 */
function migrateLocal() {
  const legacyFav = safeRead('poetry_favorites');
  const legacyHist = safeRead('poetry_history');
  const jobs = [];
  if (Array.isArray(legacyFav) && legacyFav.length) {
    jobs.push(request('POST', '/favorites/batch', { items: legacyFav.map(snapshot) })
      .then(() => wx.removeStorageSync('poetry_favorites'))
      .catch((e) => { console.warn('[userdata] 收藏迁移失败，保留本地待重试', e); throw e; }));
  }
  if (Array.isArray(legacyHist) && legacyHist.length) {
    const items = legacyHist.map((p) => Object.assign(snapshot(p), { viewedAt: p.viewedAt || Date.now() }));
    jobs.push(request('POST', '/histories/batch', { items })
      .then(() => wx.removeStorageSync('poetry_history'))
      .catch((e) => { console.warn('[userdata] 浏览迁移失败，保留本地待重试', e); throw e; }));
  }
  return Promise.all(jobs);
}

function safeRead(key) {
  try { return wx.getStorageSync(key); } catch (e) { return null; }
}

/** 从后端拉取全量收藏 + 最近 50 条浏览，填充内存镜像。幂等，并发只跑一次 */
function load() {
  if (loadingPromise) return loadingPromise;
  const seq = ++loadSeq;
  // 共享熔断冷却期内三条读链都不发请求，直接给空镜像 + 离线标记，
  // 避免 auth.ready + bootstrap + 三个并行回退各等 8s（最坏 24 秒）。
  if (breaker.isCooling()) {
    offline = true;
    syncFav([]);
    syncHist([]);
    stats = { favorites: 0, views: 0 };
    loaded = true;
    loadingPromise = Promise.resolve({ favorites: [], histories: [], stats, me: null, offline: true });
    return loadingPromise;
  }
  offline = false;
  // 必须先等静默登录换稳定 userId，否则会用旧随机 ID 拉到空数据。
  // 三个接口独立 catch：/users/me 失败不应连累收藏/浏览镜像（原 Promise.all 全有全无，
  // 统计接口 5xx 时会让 isFavorite() 全 false、getHistory() 空）。
  // 启动三合一：一次 /bootstrap 拿回 me + favorites + histories。
  // 后端不可用 / 仍是老版本时自动退回三个独立请求，兼容降级不影响功能。
  // 注意路径必须带 users 前缀：后端挂在 @Controller('users') 下，
  // 真实路由是 /api/v1/users/bootstrap；写成 /bootstrap 会 404 并白白降级三次请求。
  loadingPromise = auth.ready().then(() => read('GET', '/users/bootstrap')
    .then((b) => [b && b.favorites, b && b.histories, b && b.me])
    .catch(() => Promise.all([
      read('GET', '/favorites').catch(() => null),
      read('GET', '/histories').catch(() => null),
      read('GET', '/users/me').catch(() => null),
    ]))
  ).then(([fav, hist, me]) => {
    // 代次不符：refresh 后已发起更新的 load，旧响应不得覆盖新镜像
    if (seq !== loadSeq) return { favorites, histories, stats, me, offline };
    // bootstrap 失败后三条并行回退把熔断打冷却：按离线处理，不再让页面等/报错
    if (!fav && !hist && breaker.isCooling()) {
      offline = true;
      syncFav([]);
      syncHist([]);
      stats = { favorites: 0, views: 0 };
      loaded = true;
      return { favorites: [], histories: [], stats, me: null, offline: true };
    }
    if (!fav && !hist) throw new Error('收藏与浏览数据均加载失败');
    if (fav) syncFav(fav.list);
    if (hist) syncHist(hist.list);
    stats = me && me.stats
      ? me.stats
      : { favorites: fav ? fav.list.length : favorites.length, views: hist ? (hist.total || 0) : viewsFallback() };
    loaded = true;
    return { favorites, histories, stats, me, offline: false };
  }).catch((e) => {
    loadingPromise = null; // 失败可重试，不降级
    throw e;
  });
  return loadingPromise;
}
function viewsFallback() { return stats.views || 0; }

/** App 启动：先迁移（失败不阻塞加载），再拉取镜像 */
function init() {
  return migrateLocal()
    .catch(() => {})
    .then(() => load());
}

/** 页面读取前确保镜像已就绪：await ready() 后再调同步 getFavorites/getHistory/isFavorite */
function ready() { return loaded ? Promise.resolve() : load(); }

// ——————————————————————————————————————————————
// 二、同步读取（供页面同步逻辑用，调用前先 await ready()）
// ——————————————————————————————————————————————
function getFavorites() { return favorites.slice(); }
function getHistory() { return histories.slice(); }
function isFavorite(id) { return favSet.has(String(id)); }

// ——————————————————————————————————————————————
// 三、写操作（直接走后端，不写本地；失败 reject 由页面提示）
// ——————————————————————————————————————————————

/** 收藏/取消收藏，返回 true=已收藏 false=已取消 */
function toggleFavorite(poem) {
  const s = snapshot(poem);
  if (!s.poemId) throw new Error('诗词缺少编号，无法收藏');
  // on 必须在锁内、请求前判定：串行化后第二次调用会看到第一次已更新的 favSet
  return withWriteLock('fav:' + s.poemId, async () => {
    const on = !favSet.has(s.poemId);
    if (on) {
      await request('POST', '/favorites', s);
      favorites.unshift(Object.assign({}, s, { favoritedAt: Date.now() }));
      favSet.add(s.poemId);
      stats.favorites += 1;
    } else {
      await request('DELETE', '/favorites?poem_id=' + encodeURIComponent(s.poemId));
      favorites = favorites.filter((f) => String(f.poemId) !== s.poemId);
      favSet.delete(s.poemId);
      stats.favorites = Math.max(0, stats.favorites - 1);
    }
    bumpUserDataVersion();
    return on;
  });
}

/** 记录浏览：按诗去重，后端 upsert 只更新 viewedAt */
function addHistory(poem) {
  const s = Object.assign(snapshot(poem), { viewedAt: Date.now() });
  if (!s.poemId) return Promise.resolve();
  return withWriteLock('hist', async () => {
    const existed = histories.some((h) => String(h.poemId) === s.poemId);
    await request('POST', '/histories', s);
    // 内存镜像：移到队首（同诗去重）；新诗才让统计 +1
    histories = [Object.assign({}, s)].concat(histories.filter((h) => String(h.poemId) !== s.poemId));
    if (!existed) stats.views += 1;
    bumpUserDataVersion();
  });
}

function removeHistory(id) {
  return withWriteLock('hist', async () => {
    const existed = histories.some((h) => String(h.poemId) === String(id));
    await request('DELETE', '/histories?poem_id=' + encodeURIComponent(String(id)));
    histories = histories.filter((h) => String(h.poemId) !== String(id));
    // 只有镜像里确实有这条才递减：镜像只存最近 N 条，对不在镜像里的 id 删除不应影响统计
    if (existed) stats.views = Math.max(0, stats.views - 1);
    bumpUserDataVersion();
  });
}

function clearHistory() {
  // 与 addHistory/removeHistory 共用同一把 hist 锁：清空必须排在所有在途单条写之后，
  // 否则清空完成后旧的 POST 会把记录写回来，用户看到「清空后仍有浏览记录」。
  return withWriteLock('hist', async () => {
    await request('DELETE', '/histories/all');
    histories = [];
    stats.views = 0;
    bumpUserDataVersion();
  });
}

/**
 * 独立列表页分页读取：不碰内存镜像（getHistory()/isFavorite() 的同步依赖保持原样），
 * 只把 {list,total,pages} 交给调用方渲染。后端不传 page 时仍返回旧形状，这里始终显式传分页。
 */
function fetchFavoritesPage(page, pageSize) {
  return request('GET', '/favorites', { page: page || 1, page_size: pageSize || 20 });
}
function fetchHistoriesPage(page, pageSize) {
  return request('GET', '/histories', { page: page || 1, page_size: pageSize || 20 });
}

/**
 * 列表页首屏：直接用内存镜像拼第一页，不再重复发一次分页请求。
 * - favorites 镜像是全量（后端不分页时返回全部），slice 即可；
 * - histories 镜像只有最近 50 条，但首屏 pageSize=20 足够，total 取后端统计。
 * 镜像未就绪时返回 null，调用方回退到分页接口。
 */
function firstPageFromCache(mode, pageSize) {
  if (!loaded) return null;
  const size = Math.max(1, Number(pageSize) || 20);
  const all = mode === 'history' ? histories : favorites;
  const total = mode === 'history' ? stats.views : stats.favorites;
  if (!all || !all.length) return null;
  return {
    list: all.slice(0, size),
    total: total || all.length,
    pages: Math.ceil((total || all.length) / size),
    cached: true
  };
}

/** 更新用户资料（署名 / 头像 data URL / 注音），直接走后端不写本地 */
function updateMe(patch) { return request('PATCH', '/users/me', patch); }

// ——— 朝代足迹：后端按收藏/浏览全量聚合，前端只负责展示 ———
// 不能用启动镜像算——histories 内存里只有最近 50 条，更早的记录会漏算。
// 缓存按 stats 版本失效：切 tab 不重复请求，收藏/浏览有写入才重拉。
let footprintCache = null;
let footprintKey = '';
function footprintVersion() { return stats.favorites + '/' + stats.views; }
function getFootprint(force) {
  const key = footprintVersion();
  if (!force && footprintCache && footprintKey === key) return Promise.resolve(footprintCache);
  return request('GET', '/users/footprint').then((data) => {
    footprintKey = footprintVersion();
    footprintCache = data || { items: [] };
    return footprintCache;
  });
}
function getFootprintCached() { return footprintCache; }

/** 刷新镜像（下拉/回到我的页时调用） */
function refresh() {
  loadSeq++; // 作废在途的旧 load，避免旧响应后到覆盖新镜像
  loadingPromise = null;
  loaded = false;
  footprintCache = null; // 镜像重建后足迹缓存一并作废，避免拿到旧身份的聚合结果
  return load();
}

module.exports = {
  init, load, ready, refresh,
  getFavorites, getHistory, isFavorite,
  toggleFavorite, addHistory, removeHistory, clearHistory, updateMe,
  fetchFavoritesPage, fetchHistoriesPage, firstPageFromCache,
  getFootprint, getFootprintCached,
  request,
  isOffline: () => offline,
  getStats: () => ({ favorites: stats.favorites, views: stats.views })
};

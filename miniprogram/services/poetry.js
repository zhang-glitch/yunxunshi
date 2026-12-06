/**
 * 诗意数据服务层 —— 自建后端优先 + 适配 + 三级降级
 *
 * 数据源优先级：自建 NestJS 后端 → 原第三方 API → 本地兜底数据
 * 对外契约与页面期望保持一致（旧 API 的形状），页面无需感知来源切换：
 *   - 列表/搜索/作者：返回裸数组
 *   - 随机：返回单首诗对象
 *   - 详情：poem.author / poem.dynasty / poem.type 都是 { id, name } 对象
 *
 * 适配原因：自建后端是全新设计（{code,message,data} 包裹、hex sourceId、
 * dynasty/type 为字符串、分页在 data.list），与旧站契约不同，这里统一抹平。
 */
const cfg = require('./config');
const fallback = require('./fallback');
const breaker = require('./breaker');

// 全站只使用简体。后端只存简体一份，前端不做任何字形转换，
// 任何「显示名」都恒等于「原值」。

let fallbackMode = false; // 当前是否处于本地降级模式
let activeSource = 'self'; // 当前实际数据源：self / legacy / fallback
let healthCache = null; // 健康检查结果缓存（60 秒），避免每次进我的页都探测
let statsCache = null;  // 收录统计缓存（10 分钟），数字变化极慢

// 熔断状态已提到 services/breaker.js，与 userdata/auth/contribution 三条读链共享。
// 自建后端连续失败 3 次后 30 秒内不再重试，直接走兜底；30 秒后放行一次探测。
function isCooling() { return breaker.isCooling(); }

// 详情 LRU / 地点字典缓存：都带 TTL，并在写操作递增 globalData 版本号后自动失效。
const DETAIL_TTL = 5 * 60 * 1000;
const PLACES_TTL = 5 * 60 * 1000;
let cacheEpoch = null;

function deepClone(v) {
  if (v == null) return v;
  try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
}
/** 收藏/浏览走 userDataVersion，UGC 补充（含诗中地）走 ugcVersion，两者都纳入缓存代次 */
function currentEpoch() {
  try {
    const app = typeof getApp === 'function' ? getApp() : null;
    const gd = app && app.globalData;
    return ((gd && gd.userDataVersion) || 0) + ':' + ((gd && gd.ugcVersion) || 0);
  } catch (e) { return '0:0'; }
}
function syncCacheEpoch() {
  const ep = currentEpoch();
  if (ep === cacheEpoch) return;
  cacheEpoch = ep;
  if (module.exports.getPoemById._cache) module.exports.getPoemById._cache.clear();
  module.exports.getPlaces._cache = null;
}

/** 当前是否在使用本地兜底数据（页面可据此显示"离线模式"提示） */
function isFallbackMode() { return fallbackMode; }
/** 当前实际数据源，供"我的"页显示服务状态 */
function getSource() { return activeSource; }

/**
 * 自建后端 poem -> 页面期望的旧契约形状
 * 后端：{ sourceId, title, content[], authorName, dynasty(str), type(str),
 *        translation, appreciation, annotation[], tags[], places[] }
 * 页面：{ id, title, content[], author{id,name}, dynasty{id,name}, type{id,name}, ... }
 */
function adaptPoemList(data) {
  const list = (Array.isArray(data) ? data : (data && data.list) || []);
  return list.map((p) => adaptPoem(p)).filter(Boolean);
}

function adaptPoem(p) {
  if (!p) return null;
  const id = p.id || p.sourceId;
  const out = {
    id: id,
    title: p.title || '',
    content: Array.isArray(p.content) ? p.content.slice() : [],
    author: {
      id: p.authorId || (p.author && p.author.id) || '',
      name: p.authorName || (p.author && p.author.name) || ''
    },
    dynasty: {
      id: typeof p.dynasty === 'object' ? (p.dynasty.id || '') : '',
      name: typeof p.dynasty === 'object' ? (p.dynasty.name || '') : (p.dynasty || '')
    },
    type: {
      id: typeof p.type === 'object' ? (p.type.id || '') : '',
      name: typeof p.type === 'object' ? (p.type.name || '') : (p.type || '')
    }
  };
  // 富字段（有值才带，前端按"暂无"降级）
  if (p.translation) out.translation = p.translation;
  if (p.appreciation) out.appreciation = p.appreciation;
  // 创作背景：后端 detail 返回 intro，之前漏透传导致众包提示词永远把它当缺失字段
  if (p.intro) out.intro = p.intro;
  if (Array.isArray(p.annotation) && p.annotation.length) out.annotation = p.annotation.slice();
  if (Array.isArray(p.tags) && p.tags.length) out.tags = p.tags.slice();
  if (Array.isArray(p.places) && p.places.length) {
    out.places = p.places.map((pl) => ({
      id: pl.id, name: pl.name || '', city: pl.city || '', desc: pl.desc || '',
      source: pl.source // 区分官方种子地点与用户补充地点，详情页官方区只认 local-seed
    }));
  }
  // 详情里后端已关联作者档案，透传给页面优先展示
  if (p.author && (p.author.bio || p.author.years)) {
    out.authorDetail = {
      name: p.author.name || '',
      bio: p.author.bio || '',
      years: p.author.years || '',
      title: p.author.title || '',
      style: p.author.style || '',
      birthYear: p.author.birthYear || '',
      deathYear: p.author.deathYear || ''
    };
  }
  return out;
}

/** 作者适配：后端 { sourceId, name, dynasty, bio, ... } -> 页面期望 { id, name, ... } */
function adaptAuthor(a) {
  if (!a) return a;
  return {
    id: a.id || a.sourceId || '',
    name: a.name || '',
    dynasty: a.dynasty || '',
    years: a.years || '',
    title: a.title || '',
    style: a.style || '',
    bio: a.bio || '',
    poemCount: a.poemCount || 0
  };
}

/** 统一的 wx.request Promise 封装；后端统一 { code, message, data } 包裹 */
function httpGet(base, path, params, timeout) {
  const query = Object.keys(params || {})
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');
  const url = `${base}${path}${query ? '?' + query : ''}`;
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: 'GET',
      timeout: timeout || cfg.TIMEOUT,
      // token 只发给自建后端；第三方 legacy 域名不带，避免把凭证泄露给外部服务
      header: Object.assign({ 'content-type': 'application/json' },
        base === cfg.selfBase() ? cfg.authHeaders() : {}),
      success(res) {
        if (res.statusCode === 200 && res.data) {
          // 自建后端有 code 包裹；第三方是 { data } 包裹；两者都兼容
          if (res.data.code !== undefined) {
            if (res.data.code === 0) resolve(res.data.data);
            else reject(new Error(res.data.message || '业务错误'));
          } else if (res.data.data !== undefined) {
            resolve(res.data.data);
          } else {
            reject(new Error('响应格式异常'));
          }
        } else {
          reject(new Error(`请求失败(${res.statusCode})`));
        }
      },
      fail(err) { reject(err); }
    });
  });
}

/**
 * 自建后端请求（已适配成页面契约）
 * 返回 Promise<data>；失败抛错由上层降级
 */
async function selfRequest(path, params, adaptor) {
  const data = await httpGet(cfg.selfBase(), path, params);
  return typeof adaptor === 'function' ? adaptor(data) : data;
}

/** 第三方旧 API 请求（形状已符合页面契约，无需适配） */
function legacyRequest(path, params) {
  return httpGet(cfg.LEGACY_BASE, path, params);
}

/** 用本地兜底数据模拟接口；返回 null 表示该接口无兜底实现 */
function fromFallback(path, params) {
  const P = fallback.POEMS;
  const q = (params && params.q) ? String(params.q).trim() : '';
  let data = null;

  if (path === '/stats') data = fallback.STATS;
  else if (path === '/dynasties') data = fallback.DYNASTIES;
  else if (path === '/types') data = fallback.TYPES;
  else if (path === '/authors') {
    data = fallback.allAuthors();
    // 后端不可用时也要让诗人输入框可用：本地兜底同样按名字过滤
    if (q) data = data.filter(function (a) { return (a.name || '').indexOf(q) >= 0; });
  }
  else if (path === '/search') {
    data = P.filter(function (p) {
      const hay = (p.title + p.content.join('') + (p.author && p.author.name)).replace(/[，。？！、；：\s]/g, '');
      return hay.indexOf(q) >= 0;
    });
  } else if (path === '/poems/random') {
    let pool = P.slice();
    if (params.author) pool = pool.filter(function (p) { return p.author && p.author.name === params.author; });
    if (params.dynasty) pool = pool.filter(function (p) { return p.dynasty && p.dynasty.name === params.dynasty; });
    if (params.char) pool = pool.filter(function (p) { return p.content.join('').indexOf(params.char) >= 0; });
    if (!pool.length) pool = P.slice();
    data = pool[Math.floor(Math.random() * pool.length)];
  } else if (path === '/poems') {
    data = P.slice();
    if (params.author) data = data.filter(function (p) { return p.author && p.author.name === params.author; });
    if (params.dynasty) data = data.filter(function (p) { return p.dynasty && p.dynasty.name === params.dynasty; });
    if (params.type) data = data.filter(function (p) { return p.type && p.type.name === params.type; });
  } else if (/^\/poems\/[^/]+$/.test(path)) {
    const id = decodeURIComponent(path.split('/').pop());
    data = P.find(function (p) { return String(p.id) === id; }) || null;
  }
  return data;
}

/**
 * 降级取数：self -> (legacy, 仅非生产) -> fallback
 * adaptor 只作用于 self 分支（legacy 形状已符合、fallback 已是目标形状）。
 * 生产构建 SKIP_LEGACY=true，第三方不在合法域名里，跳过这一跳省 8 秒。
 * 自建连续失败 3 次进入 30 秒冷却，冷却期内直接走兜底，不再逐个请求白等。
 */
async function request(path, params, adaptor) {
  const p = params || {};
  const cooling = isCooling();

  // 1) 自建后端（冷却期内跳过）
  if (cfg.PREFER_SELF && !cooling) {
    try {
      const data = await selfRequest(path, p, adaptor);
      breaker.noteSuccess();
      fallbackMode = false;
      activeSource = 'self';
      return data;
    } catch (e) {
      breaker.noteFailure();
      // 继续尝试 legacy / fallback
    }
  }

  // 2) 原第三方 API：生产构建直接跳过
  if (!cfg.SKIP_LEGACY && !cooling) {
    try {
      const data = await legacyRequest(path, p);
      fallbackMode = false;
      activeSource = 'legacy';
      return data;
    } catch (e) {
      // 继续尝试本地兜底
    }
  }

  // 3) 本地兜底（兜底数据本身就是简体、且已是页面契约形状）
  const local = fromFallback(path, p);
  if (local !== null) {
    fallbackMode = true;
    activeSource = 'fallback';
    return local;
  }
  throw new Error('所有数据源均不可用');
}

/** 朝代/体裁字典：统一成 { id, name }，后端只存简体 */
function adaptDict(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr.map((d) => {
    if (typeof d === 'string') return { id: d, name: d };
    return Object.assign({}, d, { name: d.name || '' });
  });
}

/** 把任意来源的分页响应统一成 { list,total,page,pageSize,pages } */
function normalizePage(data, params, list) {
  const page = Math.max(1, Number((params && params.page) || 1));
  const pageSize = Math.max(1, Number((params && params.page_size) || (params && params.pageSize) || 20));
  const total = data && data.total !== undefined ? Number(data.total) : list.length;
  const pages = data && data.pages !== undefined ? Number(data.pages) : Math.ceil(total / pageSize);
  // 后端搜索超时会返回空列表 + timedOut:true，不能让页面把它当成「没找到」：
  // 透传这个标志，由页面显示「搜得慢，再试一次」并保留重试入口。
  return { list, total, page, pageSize, pages, timedOut: !!(data && data.timedOut) };
}

module.exports = {
  // 统计：{ poems, authors, dynasties, types }
  // 缓存 10 分钟：收录数变化极慢，首页每次进来都重新拉纯属浪费。force=true（下拉刷新）跳过缓存。
  getStats: (force) => {
    const now = Date.now();
    if (!force && statsCache && now - statsCache.at < 600000) {
      return Promise.resolve(statsCache.value);
    }
    return request('/stats', {}).then((v) => {
      statsCache = { at: Date.now(), value: v };
      return v;
    });
  },

  // 列表：兼容旧调用，返回裸数组
  getPoems: (params) => request('/poems', params, (data) => adaptPoemList(data)),

  // 列表分页：返回 { list,total,page,pageSize,pages }，供滚动加载使用。
  // adaptor 只对 self 分支生效且已产出适配好的 data.list；非 self 分支（legacy/fallback）
  // 返回的是裸数组，需要这里补一次适配。不能对 self 结果二次 adaptPoemList——
  // 那会把已压成 {id,name} 的 author 再处理一遍，丢掉 authorDetail。
  getPoemsPage: async (params) => {
    const p = params || {};
    let adapted = await request('/poems', p, (d) => ({
      ...(d && !Array.isArray(d) ? d : {}),
      list: adaptPoemList(d),
      __adapted: true,
    }));
    let list;
    if (adapted && adapted.__adapted) {
      list = adapted.list;
    } else {
      // legacy / fallback 返回裸数组：本地兜底没有分页，必须在这里切片，
      // 否则离线时第 1 页一次塞入全部 25 首、第 2 页被页面去重后为空。
      const raw = Array.isArray(adapted) ? adapted : [];
      const page = Math.max(1, Number(p.page) || 1);
      const size = Math.max(1, Number(p.page_size || p.pageSize) || 20);
      const sliced = raw.slice((page - 1) * size, page * size);
      list = adaptPoemList(sliced);
      adapted = { list, total: raw.length, pages: Math.ceil(raw.length / size) };
    }
    return normalizePage(adapted, p, list);
  },

  // 详情：单首诗对象，含富字段与作者档案。
  // 20 首 LRU：列表进详情、返回、再进同一首，原来每次都重新请求 + 重新量折叠。
  // 命中缓存零等待；超出容量淘汰最久未用的那首（Map 的插入顺序即 LRU 顺序）。
  getPoemById: async (id) => {
    syncCacheEpoch();
    const key = String(id || '');
    const cache = module.exports.getPoemById._cache;
    if (!key) return null;
    if (cache && cache.has(key)) {
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < DETAIL_TTL) {
        cache.delete(key);
        cache.set(key, hit);   // LRU：命中后挪到队尾
        return deepClone(hit.data);  // 深拷贝：调用方改字段不会污染缓存
      }
      cache.delete(key);  // 过期条目直接淘汰
    }
    const data = await request(`/poems/${encodeURIComponent(key)}`, {}, (d) => adaptPoem(d));
    if (data) {
      const c = module.exports.getPoemById._cache || (module.exports.getPoemById._cache = new Map());
      c.set(key, { at: Date.now(), data: deepClone(data) });
      if (c.size > 20) c.delete(c.keys().next().value);
    }
    return data;
  },

  // 诗中地：全部地点（后端 places 带 GCJ-02 坐标，poemCount 由关联表实时聚合）
  // 请求失败返回空数组；地点只在数据库，前端无本地副本可降级
  // poemId 传入时只取该诗关联的地点（依赖众包新增，不走缓存）；force=true 穿透字典缓存
  getPlaces: async (poemId, force) => {
    syncCacheEpoch();
    const byPoem = poemId != null && poemId !== '';
    // 全量地点是静态字典（places 表），缓存 5 分钟；下拉刷新显式传 force=true 穿透
    if (!byPoem && !force) {
      const cache = module.exports.getPlaces._cache;
      if (cache && Date.now() - cache.t < PLACES_TTL) {
        return deepClone(cache.list);  // 深拷贝：地点对象里的嵌套字段也不能被外部改脏
      }
    }
    try {
      const params = {};
      // 传 poemId 时只取这首诗关联的地点（后端 /places?poem_id= 已支持）
      if (byPoem) params.poem_id = poemId;
      const data = await selfRequest('/places', params);
      // 后端裸地点只有 sourceId，页面统一按 id 使用（搜索 data-id、选点、查诗词都靠它）。
      // 与 adaptPoem 的 id = p.id || p.sourceId 对齐；保留 sourceId 供关联匹配。
      const list = Array.isArray(data) ? data.map((p) => Object.assign({}, p, { id: p.id || p.sourceId })) : [];
      if (!byPoem && list.length) {
        module.exports.getPlaces._cache = { t: Date.now(), list: deepClone(list) };
      }
      return list;
    } catch (e) { return []; }
  },

  // 诗中地：某地点关联的诗词列表 { total, list }
  // 与其它模块统一：list 经 adaptPoem 适配成 { id, content[], author{}, dynasty{}, type{} }，
  // 这样诗中地页能直接复用分类/飞花令那套三行诗词卡片，不必再手搓裸字段列表。
  getPoemsByPlace: async (placeId, params) => {
    const p = params || {};
    const data = await selfRequest(`/places/${encodeURIComponent(placeId)}/poems`, p);
    const result = data || { total: 0, list: [] };
    return Object.assign({}, result, { list: adaptPoemList(result.list) });
  },

  // 诗中地：全部地点关联的诗词（后端去重 + 分页），空输入时默认列表 / 触底加载更多用
  getAllPlacePoems: async (params) => {
    const p = params || {};
    const data = await selfRequest('/places/all/poems', p);
    const result = data || { total: 0, list: [] };
    return Object.assign({}, result, { list: adaptPoemList(result.list) });
  },

  // 随机单条：今日一诗 / 详情跳转等只需要一首的场景
  getRandomPoem: async (params) => {
    const list = await module.exports.getRandomPoems(Object.assign({ count: 1 }, params || {}));
    return list[0] || null;
  },

  // 随机多条：一次请求拿 N 首，替代前端并发 N 次请求
  getRandomPoems: async (params) => {
    const data = await request('/poems/random', params, (d) => adaptPoemList(d));
    // 兜底分支的 /poems/random 返回单首诗对象，统一归一化成数组，保证契约恒定
    return Array.isArray(data) ? data : (data ? [data] : []);
  },

  // 诗人档案（小传/生卒年/称谓）：仅自建后端提供；拿不到返回 null，页面按「暂无」降级
  getAuthorDetail: async (id) => {
    if (!id) return null;
    try {
      return await selfRequest('/authors/' + encodeURIComponent(id), {}, (a) => adaptAuthor(a));
    } catch (e) {
      return null;
    }
  },

  // 随机多条 + 全库命中总数：飞花令专用，一次请求返回 {list,total}
  // 后端 with_total=true 时 {list,total}；降级/旧后端仍可能返回裸数组，这里统一兜住
  getRandomPoemsWithTotal: async (params) => {
    const p = Object.assign({}, params || {}, { with_total: 'true' });
    // adaptor 只对 self 生效。fallback 的 /poems/random 返回单首诗对象（不是数组），
    // 若对它 adaptPoemList 会得到 []；这里按来源分别处理，保证 {list,total} 契约恒定。
    const data = await request('/poems/random', p, (d) => ({
      list: Array.isArray(d) ? adaptPoemList(d) : (d && d.list ? adaptPoemList(d.list) : []),
      total: Number(d && d.total) || 0,
      __adapted: true,
    }));
    if (data && data.__adapted) return { list: data.list, total: data.total };
    // legacy / fallback：单首诗或数组
    const list = Array.isArray(data) ? adaptPoemList(data)
      : (data ? adaptPoemList([data]) : []);
    return { list, total: list.length };
  },

  // 搜索：兼容旧调用，返回裸数组（自建后端无 3 字下限）
  searchPoems: (q, params = {}) => request('/search', { q, ...params }, (data) => adaptPoemList(data)),

  // 搜索分页：返回 { list,total,page,pageSize,pages }
  searchPoemsPage: async (q, params = {}) => {
    const p = { q, ...params };
    // 与 getPoemsPage 同理：self 分支 adaptor 已适配，避免二次 adapt 丢失 authorDetail
    let data = await request('/search', p, (d) => ({
      ...(d && !Array.isArray(d) ? d : {}),
      list: adaptPoemList(d),
      __adapted: true,
    }));
    let list;
    if (data && data.__adapted) {
      list = data.list;
    } else {
      const raw = Array.isArray(data) ? data : [];
      const page = Math.max(1, Number(p.page) || 1);
      const size = Math.max(1, Number(p.page_size || p.pageSize) || 20);
      const sliced = raw.slice((page - 1) * size, page * size);
      list = adaptPoemList(sliced);
      data = { list, total: raw.length, pages: Math.ceil(raw.length / size) };
    }
    return normalizePage(data, p, list);
  },

  getAuthors: (params) => request('/authors', params, (data) => (data && data.list ? data.list : []).map((a) => adaptAuthor(a))),
  getDynasties: () => request('/dynasties', {}, (data) => adaptDict(data)),
  getTypes: () => request('/types', {}, (data) => adaptDict(data)),

  // 健康检查：优先自建后端，失败回退旧 API。
  // 结果缓存 60 秒：我的页每次切回来都要显示服务状态，没必要每次都探测。
  // 只缓存成功与失败两种结果，超时后自动重探，服务恢复后能更新。
  health: (force) => {
    const now = Date.now();
    if (!force && healthCache && now - healthCache.at < 60000) return Promise.resolve(healthCache.value);
    // 冷却期内不再探测：request() 已判定后端不可用，再打一次 self/legacy 只是白等 5 秒。
    // 不写 healthCache，冷却结束后下次进来就能重新探测。
    if (isCooling()) return Promise.resolve({ ok: false, service: 'offline', source: 'none' });
    return new Promise((resolve) => {
      httpGet(cfg.selfBase(), '/health', {}, 5000)
        .then((d) => resolve({ ok: d && d.ok, service: d && d.service, source: 'self' }))
        .catch(() => {
          // 第三方回退也要先判冷却（上面的同步分支已挡住进入冷却后的探测），
          // 且生产构建 SKIP_LEGACY=true：这个域名不在合法域名里，打过去注定白等 5 秒。
          if (cfg.SKIP_LEGACY) { resolve({ ok: false, service: 'offline', source: 'none' }); return; }
          wx.request({
            url: 'https://poetry.palemoky.com/health',
            method: 'GET',
            timeout: 5000,
            success(res) {
              if (res.statusCode === 200 && res.data && res.data.ok) resolve({ ok: true, service: res.data.service, source: 'legacy' });
              else resolve({ ok: false, service: 'offline', source: 'none' });
            },
            fail: () => resolve({ ok: false, service: 'offline', source: 'none' })
          });
        });
    }).then((v) => {
      healthCache = { at: Date.now(), value: v };
      return v;
    });
  },

  isFallbackMode: isFallbackMode,
  getSource: getSource,
  /** 写操作后可显式失效缓存：scope='poem' / 'place' / 不传=全部。
   *  不显式调用也会在 globalData 版本号变化时自动失效（见 syncCacheEpoch）。 */
  invalidate: (scope) => {
    if (!scope || scope === 'poem' || scope === 'all') {
      if (module.exports.getPoemById._cache) module.exports.getPoemById._cache.clear();
    }
    if (!scope || scope === 'place' || scope === 'all') {
      module.exports.getPlaces._cache = null;
    }
  },
  adaptPoem: adaptPoem, // 暴露供测试与页面按需复用
  config: cfg
};

module.exports.API_NOTES = {
  searchMinLength: 1, // 自建后端无下限
  searchPath: '/api/v1/search',
  listPageSize: 20,
  sources: ['self', 'legacy', 'fallback']
};

/** 本地存储：收藏 / 浏览历史 / 注音开关 / 搜索历史 */
const KEYS = {
  FAVORITES: 'poetry_favorites',
  HISTORY: 'poetry_history',
  SEARCH: 'poetry_search_history',
  PINYIN: 'poetry_pinyin',
  DAILY: 'poetry_daily',
  RECENT_AUTHOR: 'poetry_recent_authors',
  FLAGS: 'poetry_flags'
};

const read = (key, fallback) => {
  try {
    const v = wx.getStorageSync(key);
    return v === '' || v === undefined || v === null ? fallback : v;
  } catch (e) {
    return fallback;
  }
};

const write = (key, value) => {
  try {
    wx.setStorageSync(key, value);
    return true;
  } catch (e) {
    // 不再静默吞掉：存储满/异常至少留日志，便于定位偏好丢失问题
    console.warn('[store] 写入失败', key, e && e.message);
    return false;
  }
};

/** 搜索词是否有意义：诗词搜索的历史只该留人能读的词，挡掉测试乱输的垃圾串。
 *  截图里曾出现「春眠不觉晓333333333333333333」这种串——它是乱输进来的，
 *  既不能帮用户找回搜索，还会让整个历史区看起来像没收拾过。
 *  规则保守：只挡明显的垃圾（纯数字/符号、超长、连续重复 5 次以上），不碰单字和正常诗句。 */
function meaningfulQuery(q) {
  if (typeof q !== 'string') return false;
  const s = q.trim();
  if (!s || s.length > 20) return false;
  if (!/[\u4e00-\u9fffA-Za-z]/.test(s)) return false; // 至少含一个中文或字母，纯数字/符号不算
  if (/(.)\1{4,}/.test(s)) return false;              // 连续 5 个相同字符（33333…、aaaaa…）
  return true;
}

module.exports = {
  KEYS,
  getFavorites: () => read(KEYS.FAVORITES, []),
  // id 可能是旧 API 的数字，也可能是自建后端的 hex 字符串；统一按字符串比较以兼容历史收藏
  isFavorite: (id) => read(KEYS.FAVORITES, []).some((p) => String(p.id) === String(id)),
  toggleFavorite(poem) {
    const list = read(KEYS.FAVORITES, []);
    const idx = list.findIndex((p) => String(p.id) === String(poem.id));
    if (idx >= 0) list.splice(idx, 1);
    else list.unshift({ ...poem, favoritedAt: Date.now() });
    write(KEYS.FAVORITES, list);
    return idx < 0;
  },
  addHistory(poem) {
    const list = read(KEYS.HISTORY, []).filter((p) => String(p.id) !== String(poem.id));
    list.unshift({ ...poem, viewedAt: Date.now() });
    write(KEYS.HISTORY, list.slice(0, 50));
  },
  getHistory: () => read(KEYS.HISTORY, []),
  /** 删除单条浏览记录（按字符串 id 比较，兼容数字/hex） */
  removeHistory(id) {
    write(KEYS.HISTORY, read(KEYS.HISTORY, []).filter((p) => String(p.id) !== String(id)));
  },
  clearHistory: () => write(KEYS.HISTORY, []),
  /** 搜索历史：同时记住当时的搜索域，回点历史时不把「按诗人」变成全文搜 */
  addSearch(q, field) {
    if (!meaningfulQuery(q)) return; // 垃圾词不进历史
    const query = q.trim();
    const normalize = (s) => (typeof s === 'string' ? { q: s, field: '' } : s);
    const list = read(KEYS.SEARCH, []).map(normalize).filter((s) => s && s.q !== query);
    list.unshift({ q: query, field: field || '' });
    write(KEYS.SEARCH, list.slice(0, 10).map(normalize));
  },
  getSearches() {
    return read(KEYS.SEARCH, [])
      .map((s) => (typeof s === 'string' ? { q: s, field: '' } : s))
      // 读取时也过滤：旧版本已经存进去的脏词，升级后自动消失，不用用户手动清
      .filter((s) => s && meaningfulQuery(s.q));
  },
  clearSearches: () => write(KEYS.SEARCH, []),
  /** 最近选用的诗人上限：弹层只展示这么多，避免越积越长 */
  RECENT_AUTHOR_LIMIT: 6,
  /**
   * 最近选用的诗人：按使用频率去重前移，最多 6 位。
   * 存 { name, dynasty, poemCount }，让弹层右侧能显示朝代与篇数；
   * 兼容历史只存名字字符串的旧数据（读取时归一化）。
   */
  addRecentAuthor(name, extra) {
    if (!name) return;
    const normalize = (x) => (typeof x === 'string' ? { name: x } : x);
    const list = read(KEYS.RECENT_AUTHOR, [])
      .map(normalize)
      .filter((a) => a && a.name && a.name !== name);
    const e = extra || {};
    list.unshift({
      name,
      dynasty: e.dynasty || '',
      poemCount: Number(e.poemCount) || 0
    });
    write(KEYS.RECENT_AUTHOR, list.slice(0, 6).map(normalize));
  },
  getRecentAuthors() {
    return read(KEYS.RECENT_AUTHOR, [])
      .map((x) => (typeof x === 'string' ? { name: x, dynasty: '', poemCount: 0 } : x))
      .filter((a) => a && a.name)
      .slice(0, 6);
  },
  getPinyin: () => read(KEYS.PINYIN, false) === true,
  setPinyin: (on) => write(KEYS.PINYIN, !!on),

  /** 本地日历日 key（YYYY-MM-DD），按用户手机时区判定「今天」 */
  dayKey(d) {
    const x = d || new Date();
    const p = (n) => (n < 10 ? '0' : '') + n;
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
  },
  /** 今日一诗缓存：{ day, poem } */
  getDaily: () => read(KEYS.DAILY, null),
  setDaily: (v) => write(KEYS.DAILY, v),
  clearDaily: () => { try { wx.removeStorageSync(KEYS.DAILY); } catch (e) {} },

  /** 一次性标记位（如「轻扫提示已看过」）：{ [name]: true } */
  getFlag: (name) => read(KEYS.FLAGS, {})[name] === true,
  setFlag: (name) => {
    const all = read(KEYS.FLAGS, {});
    all[name] = true;
    return write(KEYS.FLAGS, all);
  }
};

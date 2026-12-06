/**
 * 用户众包补齐服务层
 *
 * 三块能力：
 *   1) 提示词 buildPrompt(poem, official)：针对当前诗生成可复制去问 AI 的中文提示词，
 *      严格规定 8 字段 JSON 返回格式
 *   2) 解析 parseAiAnswer(text)：把粘贴回来的 AI 回答，容错提取 JSON 并归一化成可回填字段
 *   3) 存储适配层：LocalAdapter 默认（开发者工具内全链路可跑），RemoteAdapter 预留
 *
 * 设计原则：官方数据只读、恒置顶；UGC 按点赞量排序；详情页每字段只露 2 条。
 */
const cfg = require('./config');
const breaker = require('./breaker');

// ——————————————————————————————————————————————
// 一、字段分区定义
// ——————————————————————————————————————————————
const SECTIONS = [
  {
    key: 'translation', label: '译文', type: 'string', max: 2000, limitText: '1~2000 字',
    placeholder: '把全诗译成通顺现代汉语。\n例：夕阳依傍着西山慢慢沉落，滔滔黄河朝着东海奔流。'
  },
  {
    key: 'appreciation', label: '赏析', type: 'string', max: 2000, limitText: '1~2000 字',
    placeholder: '讲章法、意象、情感、手法，不复述译文。\n例：前两句工整对仗拉开空间，后两句转入登高望远的理趣。'
  },
  {
    key: 'annotation', label: '注释', type: 'array', max: 20, limitText: '1~20 行，每行 ≤200 字',
    placeholder: '每行一项，格式「词：解释」。\n例：\n白日：此处指夕阳\n鹳雀楼：旧址在今山西永济'
  },
  {
    key: 'place', label: '诗中地', type: 'places', max: 10, limitText: '1~10 行，每行「名称 | 城市 | 说明」',
    placeholder: '每行一处，格式「名称 | 城市 | 说明」（城市、说明可留空，坐标由系统补全）。\n例：\n鹳雀楼 | 山西永济 | 登临望远的所在\n黄鹤楼 | 湖北武汉 | 诗人登临的名楼'
  },
  {
    key: 'authorBio', label: '诗人小传', type: 'string', max: 2000, limitText: '1~2000 字',
    placeholder: '写生平、诗风、代表作，用白话。\n例：王之涣，盛唐边塞诗人，善写登临与塞外风光。'
  },
  {
    key: 'tags', label: '意象标签', type: 'array', max: 20, limitText: '1~20 行，每行 ≤200 字',
    // 标签只在「有背景」时展示；单独补充永远不会显示，故 placeholder 明确要求与背景一起填
    placeholder: '意象标签必须与创作背景一起补充，单独标签不会展示。\n每行一个，例：\n登高\n黄河\n望远'
  },
  {
    key: 'intro', label: '创作背景', type: 'string', max: 2000, limitText: '1~2000 字',
    placeholder: '只写这首诗的写作时间、处境、缘起；无可靠记载就留空。\n意象标签请填在下方，与背景一起提交（不能只补标签）。\n例：此诗作于诗人登临鹳雀楼望远之时。'
  }
];
const SECTION_KEYS = SECTIONS.map((s) => s.key);
const FIELD_KEYS = ['schemaVersion'].concat(SECTION_KEYS);

// ——————————————————————————————————————————————
// 二、提示词
// ——————————————————————————————————————————————
const PROMPT_TEMPLATE = `你是「云寻诗」的古诗词内容整理助手。请为下面这首诗补齐结构化学习资料，并严格按指定 JSON 格式输出，供小程序直接解析回填。

【补齐原则（最重要，先读这一段）】
{{missing}}

【诗词】
标题：{{title}}
朝代：{{dynasty}}    作者：{{author}}    体裁：{{type}}
原文：
{{content}}

【官方已收录内容（仅供对照参考；欢迎给出不同译本、补充细节或纠正，但不要照抄，也不要据此改写原诗）】
{{official}}

【字段定义（7 个字段都按此定义生成；没有把握的字段按类型留空）】
- translation  译文：把全诗逐句译成通顺现代汉语，不要逐字直译，不要夹带赏析。150 字以内。
- appreciation 赏析：讲章法、意象、情感、表现手法，不要复述译文。200 字以内。
- annotation   字词注释：难字词、典故、名物，数组，每项形如「词：解释」，最多 8 条。
- place        诗中地：数组，每项含 name（地点或名胜名）、city（今地名）、desc（与诗句的关联说明）。只填诗句中真实出现的地名或可考据的名胜；「池上」「桥边」「江边」「山中」这类泛称不算地名；longitude 与 latitude 一律填 null，严禁编造坐标；没有可考地点就填 []，这是正确答案，不算遗漏。
- authorBio    诗人小传：作者生平、诗风、代表作，用白话，120 字以内；不得编造生卒年，不确定就不写年份。
- tags         意象标签：数组，3~6 个，如「思乡」「明月」「边塞」「登高」。标签必须依附创作背景：只有当 intro 填了可靠内容时才能给 tags；intro 为 null 时 tags 必须填 []，严禁只给标签不给背景。
- intro        创作背景：只写这首诗本身的写作时间、处境、缘起；须有可靠依据才可填写，没有记载就填 null。不要用诗人总体生平、党争、时代背景凑数，不要出现「不详」「待补充」等字样，不要把推测写成史实。

【输出规则（必须严格遵守）】
1. 只输出一个 JSON 对象，不要任何解释、前后缀、总结，也不要 markdown 代码块标记。
2. 字段名固定为：schemaVersion, translation, appreciation, annotation, place, authorBio, tags, intro。
3. 类型：schemaVersion 为数字 1；translation / appreciation / authorBio / intro 为字符串或 null；annotation / tags 为字符串数组；place 为对象数组。
4. 每个字段都要「能补才补」：没有可靠依据或没有新内容就按类型填 null 或空数组。留空是完整、正确的答案，不算没完成；禁止编造，禁止写「不详」「待补充」「略」等占位文字，也不要照抄官方已收录的内容。
5. 不要输出 poemId、title、author、dynasty 等原诗信息，小程序会自己绑定。
6. 输出内容一律使用简体中文（不要输出繁体字）。
7. 意象标签不能脱离创作背景单独提交：intro 为 null 时 tags 必须为 []；只给 tags 会被小程序拒绝。

【输出示例（仅示意格式与留空写法，不要照抄内容；没有可靠依据或没有新内容的字段就按类型留空）】
{"schemaVersion":1,"translation":null,"appreciation":"前两句以工整对仗拉开空间……","annotation":[],"place":[{"name":"鹳雀楼","city":"山西永济","desc":"登临望远的所在","longitude":null,"latitude":null}],"authorBio":null,"tags":[],"intro":null}`;

function sectionLabel(key) {
  const s = SECTIONS.find((x) => x.key === key);
  return s ? s.label : key;
}

/** 把官方已有内容渲染成提示词里的「已收录」段落（只是对照参考，不再限制补充范围） */
function renderOfficial(official) {
  if (!official) return '无（官方尚未收录任何字段）';
  const lines = [];
  SECTION_KEYS.forEach((k) => {
    const v = official[k];
    if (v === undefined || v === null) return;
    if (Array.isArray(v) ? v.length === 0 : String(v).trim() === '') return;
    const text = Array.isArray(v)
      ? (k === 'place' ? v.map((p) => (p && p.name) || '').filter(Boolean).join('、') : v.join('；'))
      : String(v);
    lines.push(`- ${sectionLabel(k)}：${text.slice(0, 120)}`);
  });
  return lines.length ? lines.join('\n') : '无（官方尚未收录任何字段）';
}

function isEmptyValue(v) {
  if (v === undefined || v === null) return true;
  if (Array.isArray(v)) return v.length === 0;
  return String(v).trim() === '';
}

/** 官方尚未收录的字段（保留供统计/展示；提示词不再用它来禁止补充已有字段） */
function missingSections(official) {
  return SECTION_KEYS.filter((k) => isEmptyValue(official && official[k]));
}

/** 提示词里的「补齐原则」：7 个字段全部可补，官方已有的也能给不同版本/补充/纠正。 */
function renderMissing(official) {
  const missing = missingSections(official);
  const have = SECTION_KEYS.filter((k) => !isEmptyValue(official && official[k]));
  const lines = [];
  lines.push('7 个字段均可补充：' + SECTION_KEYS.map(sectionLabel).join('、') + '。官方已收录的字段也可以给出不同译本、补充细节或纠正，不是只能补空缺。');
  if (missing.length) lines.push('官方尚未收录：' + missing.map(sectionLabel).join('、') + '，这些优先补。');
  if (have.length) lines.push('官方已收录：' + have.map(sectionLabel).join('、') + '，这些欢迎补充但不照抄。');
  lines.push('每项「能补才补」：有可靠依据才填，没有就按类型填 null 或空数组；留空是正确答案，不算遗漏。不确定就留空，宁可留空，也不要编造。');
  lines.push('意象标签必须与创作背景一起补充：有背景才给标签，没有背景时标签留空；单独给标签会被拒绝。');
  return lines.join('\n');
}

/**
 * 生成针对当前诗的提示词
 * @param {object} poem  { title, author:{name}, dynasty:{name}, type:{name}, content:[] }
 * @param {object} official 已有的官方字段（可选），仅作对照参考；不再限制补充范围
 */
function buildPrompt(poem, official) {
  const p = poem || {};
  const title = p.title || '（未提供标题）';
  const author = (p.author && p.author.name) || p.authorName || '（未署）';
  const dynasty = (p.dynasty && p.dynasty.name) || p.dynasty || '（未详）';
  const type = (p.type && p.type.name) || p.type || '（未详）';
  const content = Array.isArray(p.content) && p.content.length
    ? p.content.map((l, i) => `${i + 1}. ${l}`).join('\n')
    : '（原文未提供，请仅依据标题与作者谨慎补齐，不确定字段填 null）';

  return PROMPT_TEMPLATE
    .replace('{{title}}', title)
    .replace('{{dynasty}}', dynasty)
    .replace('{{author}}', author)
    .replace('{{type}}', type)
    .replace('{{content}}', content)
    .replace('{{missing}}', renderMissing(official))
    .replace('{{official}}', renderOfficial(official));
}

// ——————————————————————————————————————————————
// 三、粘贴回答解析
// ——————————————————————————————————————————————

/** 提取所有可能的 JSON 片段：代码块优先，其次括号配对扫描，最后整段文本 */
function extractCandidates(text) {
  const out = [];
  const raw = String(text || '');

  // 1) markdown 代码块
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(raw)) !== null) {
    if (m[1] && m[1].trim()) out.push(m[1].trim());
  }

  // 2) 括号配对扫描：找出所有顶层 {...}，忽略字符串内部的括号与转义
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const seg = raw.slice(start, i + 1).trim();
        if (seg && out.indexOf(seg) === -1) out.push(seg);
        start = -1;
      }
    }
  }

  // 3) 整段兜底
  const whole = raw.trim();
  if (whole && out.indexOf(whole) === -1) out.push(whole);
  return out;
}

/** 单片段的多级修复尝试 */
function parseOne(candidate) {
  const attempts = [];
  attempts.push(candidate);

  // 中文引号 / 全角引号 → 标准双引号
  let fixed = candidate
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚]/g, "'");
  attempts.push(fixed);

  // 尾逗号
  attempts.push(fixed.replace(/,\s*([}\]])/g, '$1'));

  // 纯单引号 JSON（无双引号时才尝试，避免破坏内容里的引号）
  if (candidate.indexOf('"') === -1 && candidate.indexOf("'") >= 0) {
    attempts.push(candidate.replace(/'/g, '"').replace(/,\s*([}\]])/g, '$1'));
  }

  for (let i = 0; i < attempts.length; i++) {
    try {
      const v = JSON.parse(attempts[i]);
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        return { value: v, repaired: i > 0 };
      }
    } catch (e) { /* 继续下一个尝试 */ }
  }
  return null;
}

function toStringOrNull(v, max) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || /^(不详|待补充|暂无|略|无|N\/A|null|undefined)$/i.test(t)) return null;
  return t.slice(0, max || 2000);
}

function toStringArray(v, maxItems) {
  if (v === null || v === undefined) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr
    .map((x) => toStringOrNull(x, 200))
    .filter(Boolean)
    .slice(0, maxItems || 20);
}

function toPlaces(v) {
  if (!Array.isArray(v)) return [];
  // AI 生成的经纬度幻觉率高，一律丢弃；坐标只允许后续人工核实后补录
  return v.map((x) => {
    if (!x || typeof x !== 'object') return null;
    const name = toStringOrNull(x.name, 60);
    if (!name) return null;
    return {
      name,
      city: toStringOrNull(x.city, 60) || '',
      desc: toStringOrNull(x.desc, 300) || '',
      longitude: null,
      latitude: null
    };
  }).filter(Boolean).slice(0, 10);
}

/** 白名单 + 类型归一化，产出可回填的 8 字段结构 */
function normalizeSections(obj) {
  const warnings = [];
  const known = Object.keys(obj || {});
  const extra = known.filter((k) => FIELD_KEYS.indexOf(k) === -1);
  if (extra.length) warnings.push('已忽略多余字段：' + extra.slice(0, 5).join('、'));

  const data = {
    schemaVersion: 1,
    translation: toStringOrNull(obj.translation, 2000),
    appreciation: toStringOrNull(obj.appreciation, 2000),
    annotation: toStringArray(obj.annotation, 20),
    place: toPlaces(obj.place),
    authorBio: toStringOrNull(obj.authorBio, 2000),
    tags: toStringArray(obj.tags, 20),
    intro: toStringOrNull(obj.intro, 2000)
  };
  if (obj.schemaVersion && Number(obj.schemaVersion) !== 1) {
    warnings.push('schemaVersion 非 1，已按当前版本解析');
  }
  if (Array.isArray(obj.place) && obj.place.some((p) => p && (p.longitude != null || p.latitude != null))) {
    warnings.push('诗中地坐标已按规则丢弃（不接受 AI 生成的经纬度）');
  }
  return { data, warnings };
}

/**
 * 解析粘贴的 AI 回答
 * @returns {{ok:boolean, data?:object, filled?:string[], warnings?:string[], raw?:string, reason?:string}}
 */
function parseAiAnswer(text) {
  const raw = String(text || '');
  const warnings = [];
  if (!raw.trim()) return { ok: false, reason: '粘贴内容为空', raw };

  const candidates = extractCandidates(raw);
  for (let i = 0; i < candidates.length; i++) {
    const parsed = parseOne(candidates[i]);
    if (!parsed) continue;
    const { data, warnings: normWarns } = normalizeSections(parsed.value);
    // 至少要命中一个已知字段，防止把无关的 JSON 误判成回填结果
    const hit = SECTION_KEYS.some((k) => Object.prototype.hasOwnProperty.call(parsed.value, k));
    if (!hit) { warnings.push('第 ' + (i + 1) + ' 个 JSON 片段不含补齐字段，已跳过'); continue; }
    if (parsed.repaired) warnings.push('已自动修复 AI 输出中的格式问题（引号/尾逗号）');
    const allWarns = warnings.concat(normWarns || []);
    const filled = SECTION_KEYS.filter((k) => {
      const v = data[k];
      return Array.isArray(v) ? v.length > 0 : !!v;
    });
    return { ok: true, data, filled, warnings: allWarns, raw };
  }
  return { ok: false, reason: '未识别到符合格式的 JSON，请检查粘贴内容，或改用手动填写', raw };
}

/**
 * 按入库格式强校验单个 section 的 payload，返回错误文案数组（空数组=合法）。
 * 规则须与后端 contributions.service.ts 的 validateSectionPayload 保持一致：
 *   string  → 1~2000 字文本，拒绝占位词
 *   array   → 1~20 项字符串，每项 1~200 字
 *   places  → 1~10 项对象；name 1~60 字必填，city ≤60，desc ≤300，坐标仅允许 null
 */
function validateSectionPayload(section, payload) {
  const meta = SECTIONS.find((s) => s.key === section);
  const errors = [];
  if (!meta) return ['未知的补充项目：' + String(section || '')];
  const label = meta.label;
  if (payload === null || payload === undefined) return [label + '：内容为空'];
  const isPlaceholder = (t) => /^(不详|待补充|暂无|略|无|N\/A|null|undefined)$/i.test(t);

  if (meta.type === 'string') {
    if (typeof payload !== 'string') return [label + '：必须是文字内容'];
    const t = payload.trim();
    if (!t) return [label + '：内容不能为空'];
    if (t.length > meta.max) errors.push(label + '：最多 ' + meta.max + ' 字（当前 ' + t.length + ' 字）');
    if (isPlaceholder(t)) errors.push(label + '：不能填「' + t + '」这类占位内容');
    return errors;
  }

  if (!Array.isArray(payload)) return [label + '：必须是列表格式'];
  if (!payload.length) return [label + '：至少填写 1 项'];
  if (payload.length > meta.max) errors.push(label + '：最多 ' + meta.max + ' 项（当前 ' + payload.length + ' 项）');

  payload.forEach((item, i) => {
    const at = label + '第 ' + (i + 1) + ' 项';
    if (meta.type === 'array') {
      if (typeof item !== 'string') { errors.push(at + '：必须是文字'); return; }
      const t = item.trim();
      if (!t) errors.push(at + '：不能为空');
      else if (t.length > 200) errors.push(at + '：最多 200 字（当前 ' + t.length + ' 字）');
      else if (isPlaceholder(t)) errors.push(at + '：不能是占位内容');
      return;
    }
    // places
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(at + '：格式不正确'); return; }
    const allowed = ['name', 'city', 'desc', 'longitude', 'latitude'];
    const unknown = Object.keys(item).filter((k) => allowed.indexOf(k) < 0);
    if (unknown.length) errors.push(at + '：含不支持的字段 ' + unknown.slice(0, 4).join('、'));
    if (typeof item.name !== 'string' || !item.name.trim()) errors.push(at + '：缺少地点名称');
    else if (item.name.trim().length > 60) errors.push(at + '：名称最多 60 字');
    [['city', '城市', 60], ['desc', '说明', 300]].forEach(([k, cn, max]) => {
      const v = item[k];
      if (v === undefined || v === null) return;
      if (typeof v !== 'string') errors.push(at + '：' + cn + '必须是文字');
      else if (v.length > max) errors.push(at + '：' + cn + '最多 ' + max + ' 字');
    });
    if (item.longitude !== null && item.longitude !== undefined) {
      errors.push(at + '：坐标必须留空（由系统补全）');
    } else if (item.latitude !== null && item.latitude !== undefined) {
      errors.push(at + '：坐标必须留空（由系统补全）');
    }
  });
  return errors;
}

/** 提交前校验：从解析结果生成可提交的 items；格式非法直接拒绝，不写任何一条 */
function buildItems(data, selected) {
  const keys = (selected && selected.length ? selected : SECTION_KEYS).filter((k) => SECTION_KEYS.indexOf(k) >= 0);
  const invalid = [];
  const items = [];
  keys.forEach((k) => {
    const v = data && data[k];
    const empty = Array.isArray(v) ? v.length === 0 : v === null || v === undefined || v === '';
    if (empty) return;
    const errs = validateSectionPayload(k, v);
    if (errs.length) { invalid.push(errs.join('；')); return; }
    items.push({ section: k, payload: v });
  });
  if (invalid.length) throw new Error(invalid.join('。'));
  // 标签展示依附于背景：只有背景存在时标签才有位置。因此任何路径都不允许单独提交 tags，
  // 否则记录会永久不可见（详情页 computeBackgroundTags 会把它过滤掉）。
  const sections = items.map((it) => it.section);
  if (sections.indexOf('tags') >= 0 && sections.indexOf('intro') < 0) {
    throw new Error('意象标签必须与创作背景一起补充，不能单独提交');
  }
  return items;
}

// ——————————————————————————————————————————————
// 四、存储适配层
// ——————————————————————————————————————————————
const KEYS = {
  CONTRIB: 'ugc_contributions',
  LIKES: 'ugc_liked_ids',
  FAVS: 'ugc_faved_ids',
  USER: 'ugc_user',
  PENDING: 'ugc_pending_sync'   // 降级期本地提交、待联网后补交到后端的队列
};

/** 兼容 Node 自测：没有 wx 时用内存存储 */
const memory = {};
function read(key, fallback) {
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      const v = wx.getStorageSync(key);
      return v === '' || v === undefined || v === null ? fallback : v;
    }
  } catch (e) {}
  return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : fallback;
}
function write(key, value) {
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) { wx.setStorageSync(key, value); return; }
  } catch (e) {
    // 单机版唯一的硬故障：Storage 单 key 1MB 上限。静默吞掉会让用户以为提交成功却丢数据
    throw new Error('本机存储空间不足，请清理后重试');
  }
  memory[key] = value;
}
function uid() {
  const u = read(KEYS.USER, null);
  if (u && u.userId) return u.userId;
  const id = 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  write(KEYS.USER, { userId: id, nickName: '诗友' + Math.random().toString(36).slice(2, 6).toUpperCase() });
  return id;
}
function getNickName() {
  const u = read(KEYS.USER, null);
  return (u && u.nickName) || '诗友';
}
function setNickName(name) {
  const u = read(KEYS.USER, {}) || {};
  u.nickName = String(name || '').trim().slice(0, 12) || '诗友';
  if (!u.userId) u.userId = uid();
  write(KEYS.USER, u);
  return u.nickName;
}
function newId() {
  return 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** UGC 排序：点赞降序，同赞按创建时间升序 */
function sortUgc(list) {
  return (list || []).slice().sort((a, b) => {
    if ((b.likeCount || 0) !== (a.likeCount || 0)) return (b.likeCount || 0) - (a.likeCount || 0);
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

/** 官方内容恒置顶 + UGC 取前 limit 条 */
function mergeForDisplay(official, ugc, limit) {
  const top = sortUgc(ugc).slice(0, limit === undefined ? 2 : limit);
  return { official: official || null, items: top, total: (ugc || []).length };
}

class LocalAdapter {
  name() { return 'local'; }

  _all() { return read(KEYS.CONTRIB, []); }
  _save(list) { write(KEYS.CONTRIB, list); }
  _liked() { return read(KEYS.LIKES, []); }
  _saveLiked(v) { write(KEYS.LIKES, v); }
  _faved() { return read(KEYS.FAVS, []); }
  _saveFaved(v) { write(KEYS.FAVS, v); }

  _decorate(list) {
    const liked = this._liked(), faved = this._faved();
    return list.map((c) => Object.assign({}, c, {
      liked: liked.indexOf(c.sourceId) >= 0,
      faved: faved.indexOf(c.sourceId) >= 0
    }));
  }

  list(opts) {
    const o = opts || {};
    const all = this._all().filter((c) => c.poemId === o.poemId && c.section === o.section && c.status === 'published');
    const sorted = sortUgc(all);
    const page = Math.max(1, o.page || 1);
    const pageSize = Math.max(1, o.pageSize || 20);
    return Promise.resolve({
      list: this._decorate(sorted.slice((page - 1) * pageSize, page * pageSize)),
      total: sorted.length, page, pageSize,
      pages: Math.ceil(sorted.length / pageSize)
    });
  }

  /** 一次返回 7 个 section 的补充总数、top2 —— 官方内容由调用方本地持有，不走适配器 */
  overview(opts) {
    const o = opts || {};
    const all = this._all().filter((c) => c.poemId === o.poemId && c.status === 'published');
    const sections = {};
    SECTION_KEYS.forEach((k) => {
      const ugc = all.filter((c) => c.section === k);
      sections[k] = { items: sortUgc(ugc).slice(0, 2), total: ugc.length };
    });
    return Promise.resolve({ poemId: o.poemId, sections });
  }

  submit(opts) {
    const o = opts || {};
    const items = buildItems(o.data, o.selected);
    if (!items.length) return Promise.reject(new Error('没有可提交的内容'));
    const now = Date.now();
    const userId = uid();
    const authorName = getNickName();
    const list = this._all();
    const created = items.map((it) => {
      const rec = {
        sourceId: newId(),
        poemId: o.poemId,
        poemTitle: o.poemTitle || '',
        section: it.section,
        payload: it.payload,
        authorId: userId,
        authorName,
        likeCount: 0,
        favCount: 0,
        status: 'published',
        source: o.source || 'ai-paste',
        schemaVersion: 1,
        createdAt: now,
        updatedAt: now
      };
      list.push(rec);
      return rec;
    });
    this._save(list);
    return Promise.resolve(created);
  }

  toggleLike(id) {
    const list = this._all();
    const idx = list.findIndex((c) => c.sourceId === id);
    if (idx < 0) return Promise.reject(new Error('记录不存在'));
    const liked = this._liked();
    const pos = liked.indexOf(id);
    let on;
    if (pos >= 0) { liked.splice(pos, 1); on = false; }
    else { liked.push(id); on = true; }
    list[idx].likeCount = Math.max(0, (list[idx].likeCount || 0) + (on ? 1 : -1));
    this._save(list);
    this._saveLiked(liked);
    return Promise.resolve({ liked: on, likeCount: list[idx].likeCount });
  }

  toggleFav(id) {
    const list = this._all();
    const idx = list.findIndex((c) => c.sourceId === id);
    if (idx < 0) return Promise.reject(new Error('记录不存在'));
    const faved = this._faved();
    const pos = faved.indexOf(id);
    let on;
    if (pos >= 0) { faved.splice(pos, 1); on = false; }
    else { faved.push(id); on = true; }
    list[idx].favCount = Math.max(0, (list[idx].favCount || 0) + (on ? 1 : -1));
    this._save(list);
    this._saveFaved(faved);
    return Promise.resolve({ faved: on, favCount: list[idx].favCount });
  }

  _mineRows(type) {
    const all = this._all();
    if (type === 'fav' || type === 'liked') {
      const ids = type === 'fav' ? this._faved() : this._liked();
      return this._decorate(sortUgc(all.filter((c) => ids.indexOf(c.sourceId) >= 0)));
    }
    const userId = uid();
    return this._decorate(sortUgc(all.filter((c) => c.authorId === userId)));
  }
  /** 兼容旧调用：返回数组（入口计数、旧逻辑） */
  mine(type) { return Promise.resolve(this._mineRows(type)); }
  mineCount(type) { return Promise.resolve(this._mineRows(type).length); }
  /** 聚合计数：一次返回三类条数，口径与 minePage 一致 */
  mineCounts() {
    return Promise.resolve({
      contrib: this._mineRows('contrib').length,
      fav: this._mineRows('fav').length,
      liked: this._mineRows('liked').length
    });
  }
  /** 列表页用：返回 {list,total,pages,sections}；section 按模块筛选，intro 含 tags */
  minePage(type, page, pageSize, section) {
    const all = this._mineRows(type);
    const sections = {};
    all.forEach((c) => { sections[c.section] = (sections[c.section] || 0) + 1; });
    if (sections.tags) {
      sections.intro = (sections.intro || 0) + sections.tags;
      delete sections.tags;
    }
    let rows = all;
    if (section && section !== 'all') {
      rows = all.filter((c) => section === 'intro'
        ? (c.section === 'intro' || c.section === 'tags')
        : c.section === section);
    }
    const p = Math.max(1, Number(page) || 1);
    const size = Math.max(1, Number(pageSize) || 20);
    return Promise.resolve({
      list: rows.slice((p - 1) * size, p * size),
      total: rows.length,
      pages: Math.ceil(rows.length / size),
      sections,
    });
  }
}

/**
 * 远程适配器：走自建后端 /api/v1/contributions*，与 LocalAdapter 接口形状一致。
 * 页面代码无需改动，切换 setAdapter 即可。
 * 后端不可用时可用 fallbackOnError 退回本地，保证单机也能用。
 */
function inferBase() {
  try {
    return cfg.selfBase();
  } catch (e) { return 'http://localhost:3000/api/v1'; }
}

/** 统一请求：resolve data，reject Error；Node 自测可注入 requestFn */
function httpRequest(method, path, data, requestFn) {
  const url = this.base + path;
  if (typeof requestFn === 'function') return requestFn({ method, url, data });
  if (typeof wx === 'undefined' || !wx.request) {
    return Promise.reject(new Error('非小程序环境，请注入 requestFn'));
  }
  return new Promise((resolve, reject) => {
    wx.request({
      url, method, data: data || {},
      header: Object.assign({ 'content-type': 'application/json', 'x-user-id': uid() }, cfg.authHeaders()),
      timeout: cfg.TIMEOUT,
      success: (res) => {
        const body = res && res.data;
        if (body && body.code === 0) resolve(body.data);
        else {
          // 区分「后端明确拒绝」和「网络/服务不可用」：400 类校验错误不允许退回本地绕过
          const err = new Error((body && body.message) || '请求失败');
          err.status = res && res.statusCode;
          reject(err);
        }
      },
      fail: () => reject(new Error('网络不可用')),
    });
  });
}

class RemoteAdapter {
  constructor(baseUrl, options) {
    this.base = baseUrl || inferBase();
    this.fallbackOnError = !!(options && options.fallbackOnError);
    this.requestFn = options && options.requestFn;
    this.local = new LocalAdapter();
  }
  name() { return 'remote'; }
  /** 只有 GET 读请求参与共享熔断：冷却期短路（上层自动回退本地），成功清零。
   *  POST/DELETE（提交、点赞、收藏）保持原样，绝不被熔断阻断。 */
  _req(method, path, data, retried) {
    const send = () => {
      if (method !== 'GET') return httpRequest.call(this, method, path, data, this.requestFn);
      if (breaker.isCooling()) return Promise.reject(new Error('服务冷却中'));
      return httpRequest.call(this, method, path, data, this.requestFn)
        .then((r) => { breaker.noteSuccess(); maybeFlushPending(); return r; })  // 远端恢复：补交降级期的本地提交
        .catch((e) => { breaker.noteFailure(); throw e; });
    };
    return send().catch((e) => {
      if (e && e.status === 401 && !retried) {
        // token 失效（密钥轮换/过期）：重新静默登录换 token，只重试一次。
        // 延迟 require 避免 auth → contribution 循环依赖。
        try {
          return require('./auth').relogin().then(() => this._req(method, path, data, true));
        } catch (_) { /* 落回下面的原错误处理 */ }
      }
      throw e;
    });
  }
  _fallback(method, args, err) {
    // 401 是身份被明确拒绝，不是「服务不可用」。退回本地会伪造成功、数据永远同步不上去。
    if (err && err.status === 401) return Promise.reject(err);
    if (!this.fallbackOnError) return Promise.reject(new Error('后端不可用'));
    return this.local[method].apply(this.local, args);
  }

  list(o) {
    return this._req('GET', '/contributions', {
      poem_id: o && o.poemId, section: o && o.section,
      page: o && o.page, page_size: o && o.pageSize,
    }).catch((e) => this._fallback('list', [o], e));
  }

  overview(o) {
    // 只读请求：只需 poem_id，官方内容调用方本地已有；GET 参数极短，不会触发 HTTP 431
    return this._req('GET', '/contributions/overview', {
      poem_id: o && o.poemId,
    }).catch((e) => this._fallback('overview', [o], e));
  }

  submit(o) {
    const items = buildItems(o.data, o.selected);
    if (!items.length) return Promise.reject(new Error('没有可提交的内容'));
    const body = {
      poemId: o.poemId,
      poemTitle: o.poemTitle || '',
      items,
      authorId: uid(),
      authorName: getNickName(),
      source: o.source || 'ai-paste',
    };
    return this._req('POST', '/contributions', body).catch((e) => {
      // 后端已完成格式校验：4xx 是明确拒绝，必须把错误透传给用户，不能退回本地绕过校验
      if (e && e.status >= 400 && e.status < 500) throw e;
      // fallbackOnError=false 时直接抛原始错误：原实现先做本地兜底再抛，
      // 上层拿到的是兜底的泛化错误，真实网络/5xx 信息全丢，排查困难。
      if (!this.fallbackOnError) throw e;
      // 真正的网络/服务故障才退回本地：至少用户自己的补充不丢。
      // 同时入队，联网恢复后由 maybeFlushPending 自动补交，否则远端结果一回来这条就没了。
      return this._fallback('submit', [o]).then((created) => {
        let queued = true;
        try { enqueuePending(o, body, created); } catch (err) { queued = false; console.warn('[contribution] 待同步入队失败', err && err.message); }
        return (created || []).map((c) => Object.assign({}, c, { pendingSync: queued }));
      });
    });
  }

  // 后端 POST 分支写死 on=true，真正的取消走 DELETE。必须按目标状态选方法，
  // 否则用户永远点不掉赞/收藏，且「我点赞的补充」里取消条目永不消失。
  toggleLike(id, on) {
    const path = '/contributions/' + encodeURIComponent(id) + '/like';
    const p = this._req(on === false ? 'DELETE' : 'POST', path, { user_id: uid() });
    return p
      .then((r) => (on === false ? { liked: false, likeCount: (r && r.likeCount) || 0 } : (r || { liked: true })))
      .catch((e) => this._fallback('toggleLike', [id], e));
  }
  toggleFav(id, on) {
    const path = '/contributions/' + encodeURIComponent(id) + '/favorite';
    const p = this._req(on === false ? 'DELETE' : 'POST', path, { user_id: uid() });
    return p
      .then((r) => (on === false ? { faved: false } : (r || { faved: true })))
      .catch((e) => this._fallback('toggleFav', [id], e));
  }
  /** 兼容旧调用：取全量数组的 .list（后端现在统一返回 {list,total,pages}） */
  mine(type) {
    return this._req('GET', '/contributions/mine', { type: type === 'fav' || type === 'liked' ? type : 'contrib' })
      .then((r) => (r && Array.isArray(r.list) ? r.list : (Array.isArray(r) ? r : [])))
      .catch((e) => this._fallback('mine', [type], e));
  }
  /** 只要条数：用 mine 接口第 1 页的 total，避免为"我的"页计数拉全量数组 */
  mineCount(type) {
    return this._req('GET', '/contributions/mine', {
      type: type === 'fav' || type === 'liked' ? type : 'contrib',
      page: 1, page_size: 1,
    }).then((r) => (r && typeof r.total === 'number' ? r.total : 0))
      .catch((e) => this._fallback('mine', [type], e).then((arr) => (Array.isArray(arr) ? arr.length : 0)));
  }
  /** 聚合计数：1 个请求换三个 total，后端不可用时退回本地各算一次 */
  mineCounts() {
    return this._req('GET', '/contributions/counts', {})
      .then((r) => ({
        contrib: Number(r && r.contrib) || 0,
        fav: Number(r && r.fav) || 0,
        liked: Number(r && r.liked) || 0
      }))
      .catch(() => this.local.mineCounts());
  }
  /** 列表页用：分页返回 {list,total,pages,sections}；section 按模块筛选 */
  minePage(type, page, pageSize, section) {
    return this._req('GET', '/contributions/mine', {
      type: type === 'fav' || type === 'liked' ? type : 'contrib',
      page: page || 1,
      page_size: pageSize || 20,
      section: section || 'all',
    }).catch((e) => this._fallback('minePage', [type, page, pageSize, section], e));
  }
}

let adapter = new LocalAdapter();
function getAdapter() { return adapter; }
function setAdapter(a) { adapter = a; }

/**
 * 写操作成功就递增全局 ugcVersion。页面靠版本号判断「数据有没有变」，
 * 而不是每次 onShow 都无脑重发第一页——没变就不刷。
 * 详情页点赞/收藏也会 +1：那确实会改「我点赞的补充」「收藏的补充」计数。
 */
function bumpUgcVersion() {
  try {
    const app = typeof getApp === 'function' ? getApp() : null;
    if (app && app.globalData) app.globalData.ugcVersion = (app.globalData.ugcVersion || 0) + 1;
  } catch (e) { /* Node 自测无 App，忽略 */ }
}
function afterWrite(p) {
  return Promise.resolve(p).then((r) => { bumpUgcVersion(); return r; });
}

// ——————————————————————————————————————————————
// 四.5、降级期待同步队列（联网恢复后补交，避免本地提交被远端结果盖掉）
// ——————————————————————————————————————————————
let flushing = false;

function getPending() {
  const v = read(KEYS.PENDING, []);
  return Array.isArray(v) ? v : [];
}
function savePending(list) { write(KEYS.PENDING, list); }

/** 降级提交入队：记下已经校验过的 items 和本地生成的记录 id */
function enqueuePending(o, body, created) {
  const items = (body && Array.isArray(body.items) && body.items.length)
    ? body.items : buildItems(o && o.data, o && o.selected);
  if (!items.length) return;
  const list = getPending();
  list.push({
    id: newId(),
    at: Date.now(),
    body: {
      poemId: o.poemId,
      poemTitle: o.poemTitle || '',
      items: items,
      authorId: (body && body.authorId) || uid(),
      authorName: (body && body.authorName) || getNickName(),
      source: (body && body.source) || o.source || 'ai-paste'
    },
    localIds: (created || []).map((c) => c && c.sourceId).filter(Boolean)
  });
  // 队列上限：反复离线提交也不能无限占本地存储
  if (list.length > 50) list.splice(0, list.length - 50);
  savePending(list);
}

/** 降级提交返回项带这个标记，页面据此改提示「内容已保留，联网后自动提交」 */
function wasPendingSync(result) {
  return !!(Array.isArray(result) && result.some((c) => c && c.pendingSync));
}

/** 补交成功后删掉本地副本，避免同一条在本地与远端各显示一次 */
function removeLocalRecords(ids) {
  if (!ids || !ids.length) return;
  try {
    const local = new LocalAdapter();
    local._save(local._all().filter((c) => ids.indexOf(c.sourceId) < 0));
    local._saveLiked(local._liked().filter((id) => ids.indexOf(id) < 0));
    local._saveFaved(local._faved().filter((id) => ids.indexOf(id) < 0));
  } catch (e) { console.warn('[contribution] 清理本地副本失败', e && e.message); }
}

/**
 * 联网恢复后自动补交：只在远端 GET 成功后调用。
 * 内存锁防并发；持久化 in-flight 标记（60s 后视为上次进程中断可重试）防重启后重复提交。
 * 4xx 是后端明确拒绝，出队但不清本地副本，用户仍能在本地看到这条内容。
 */
function flushPending() {
  if (flushing) return Promise.resolve(0);
  const a = getAdapter();
  if (!a || typeof a.name !== 'function' || a.name() !== 'remote') return Promise.resolve(0);
  const pending = getPending();
  if (!pending.length) return Promise.resolve(0);
  const now = Date.now();
  const marked = pending.map((p) => (p.syncing && p.syncAt && now - p.syncAt < 60000)
    ? p : Object.assign({}, p, { syncing: true, syncAt: now }));
  savePending(marked);
  const batch = marked.filter((p) => p.syncAt === now);
  if (!batch.length) return Promise.resolve(0);
  flushing = true;
  return (async () => {
    let done = 0;
    for (const p of batch) {
      try {
        // 走原始 POST，不经过 _req 的 GET 熔断逻辑；成功才出队
        await httpRequest.call(a, 'POST', '/contributions', p.body, a.requestFn);
        savePending(getPending().filter((x) => x.id !== p.id));
        removeLocalRecords(p.localIds);
        done++;
      } catch (e) {
        const status = e && e.status;
        const cur = getPending();
        const idx = cur.findIndex((x) => x.id === p.id);
        if (idx < 0) continue;
        if (status >= 400 && status < 500) {
          cur.splice(idx, 1);  // 明确拒绝：留在队列只会每次恢复都重试
        } else {
          cur[idx] = Object.assign({}, cur[idx], { syncing: false, syncAt: 0 });
        }
        savePending(cur);
      }
    }
    return done;
  })().then((n) => {
    flushing = false;
    if (n > 0) bumpUgcVersion();  // 让已打开的详情页/我的页刷新出刚补交的内容
    return n;
  }, (e) => { flushing = false; throw e; });
}

/** 读请求成功即视为联网恢复，触发补交；失败不影响读请求本身 */
function maybeFlushPending() {
  try {
    const p = flushPending();
    if (p && typeof p.catch === 'function') {
      p.catch((e) => console.warn('[contribution] 待同步补交失败', e && e.message));
    }
  } catch (e) { /* 不阻塞读请求 */ }
}

// 便捷代理
const list = (o) => getAdapter().list(o);
const overview = (o) => getAdapter().overview(o);
const submit = (o) => afterWrite(getAdapter().submit(o));
const toggleLike = (id, on) => afterWrite(getAdapter().toggleLike(id, on));
const toggleFav = (id, on) => afterWrite(getAdapter().toggleFav(id, on));
const mine = (t) => getAdapter().mine(t);
const mineCount = (t) => getAdapter().mineCount(t);
const mineCounts = () => getAdapter().mineCounts();
const minePage = (t, page, pageSize, section) => getAdapter().minePage(t, page, pageSize, section);

module.exports = {
  SECTIONS, SECTION_KEYS, FIELD_KEYS, PROMPT_TEMPLATE,
  buildPrompt, renderOfficial, renderMissing, missingSections, sectionLabel,
  parseAiAnswer, extractCandidates, normalizeSections, buildItems, validateSectionPayload,
  sortUgc, mergeForDisplay,
  LocalAdapter, RemoteAdapter, getAdapter, setAdapter,
  list, overview, submit, toggleLike, toggleFav, mine, mineCount, mineCounts, minePage,
  wasPendingSync, flushPending, getPendingCount: () => getPending().length,
  getUserId: uid, getNickName, setNickName,
  // 登录成功后整体覆盖本地身份（userId 换成 openid 派生的稳定 ID）
  getUser: () => read(KEYS.USER, null),
  // 身份 token：随微信登录一起存入 ugc_user，所有请求头统一带它。
  // token 失效（换密钥/过期）时前端会重新静默登录覆盖，本地降级身份没有 token 也不影响使用。
  getToken: () => {
    const u = read(KEYS.USER, null);
    return (u && u.token) || '';
  },
  setToken: (token) => {
    const u = read(KEYS.USER, null) || {};
    u.token = token || '';
    write(KEYS.USER, u);
  },
  setUser: (u) => {
    const old = read(KEYS.USER, null);
    const next = u || {};
    // 静默登录把随机 ID 换成 openid 派生 ID 时，必须同步迁移本地兜底 UGC 的 authorId，
    // 否则 LocalAdapter._mineRows('contrib') 按新 uid 过滤，登录前的本地补充全部不可见。
    if (old && old.userId && next.userId && old.userId !== next.userId) {
      try {
        const list = read(KEYS.CONTRIB, []);
        if (Array.isArray(list) && list.length) {
          let changed = false;
          const migrated = list.map((c) => {
            if (!c) return c;
            let item = c;
            let itemChanged = false;
            if (c.authorId === old.userId) {
              itemChanged = true;
              item = Object.assign({}, item, { authorId: next.userId });
            }
            // 点赞/收藏去重数组里也存了旧 uid，一并迁移，否则换身份后会重复点赞
            ['likedBy', 'favedBy'].forEach((k) => {
              if (Array.isArray(item[k]) && item[k].indexOf(old.userId) >= 0) {
                itemChanged = true;
                item = Object.assign({}, item, {
                  [k]: item[k].map((v) => (v === old.userId ? next.userId : v)),
                });
              }
            });
            if (itemChanged) changed = true;
            return item;
          });
          if (changed) write(KEYS.CONTRIB, migrated);
        }
      } catch (e) {
        console.warn('[contribution] 本地身份迁移失败', e && e.message);
      }
    }
    write(KEYS.USER, next);
  },
  KEYS,
  // 供「我的」页展示当前数据来源
  getSourceName: () => getAdapter().name()
};

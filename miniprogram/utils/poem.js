/**
 * 诗句展示工具
 * 竖排卷轴用：去掉句末标点（逗号/句号/顿号/分号/问号/叹号及全角），
 * 传统竖排诗句不留标点，且 CSS writing-mode: vertical-rl 下标点会掉到字格底部，
 * 影响观感。原文（带标点）在复制/分享时仍用 poem.content，不受影响。
 */
function toVerticalLines(content) {
  if (!Array.isArray(content)) return [];
  return content.map(function (line) {
    return String(line).replace(/[，。、；：？！,.;:?!\s]+$/g, '');
  });
}

/**
 * 有诗意的实字（白名单）—— 令字与候选字只从这里出。
 * 原则：必须是能独立成意象 / 有画面或情感的字，虚字、助词、方位、
 * 否定词、纯功能动词一律排除。否则飞花令挑出「不」「有」「上」「故」
 * 这类字，虽能接上诗，却毫无意味，不可用。
 */
var FEIHUA_IMAGERY = (
  // 天时自然
  '春夏秋冬风云雨雪月日星夜霜露烟霞光影声色香寒暖晴阴晓暮朝夕' +
  // 山川地理
  '山水江河湖海溪泉峰岭岸汀洲波涛浪云天' +
  // 草木花木
  '花柳梅竹松菊兰荷莲桃杏桂枫桑梧草苔枝叶根蕊' +
  // 禽鸟虫兽
  '燕莺雁鸿鸥鹤鹭鹃蝉蝶鸳鸯马牛羊猿鹿' +
  // 人文器物
  '舟船帆楼台亭阁城关桥路径门窗帘灯烛酒杯琴书剑笛箫鼓钟笔墨纸砚' +
  // 情思人事
  '愁恨思归梦魂心情泪别离客乡家人生年时古今音信书篇诗句' +
  // 形容（有画面感的）
  '青白红绿碧翠苍黄紫明暗远近高低长短深浅空静幽孤独清冷新旧老少年少' +
  // 经典令字（数字与常用实字）
  '千万一两三四五六七八九十半'
).split('');

/**
 * 离线兜底诗库（25 首）实测可命中的字。
 * 令字优先取 FEIHUA_IMAGERY ∩ FEIHUA_COMMON，保证"有意义"且离线不白屏。
 */
var FEIHUA_COMMON = '春月花山水风云夜秋江天日人心年时归愁酒雪雨柳舟楼城乡客明青白红远近高低长生行上下中间来去不无有'.split('');

/** 明显无意义的虚字/功能字：即便诗里有、即便能命中，也不进候选 */
var STOP_CHARS = '不无有是之乎者也而以于其我吾尔彼此这那何谁岂莫勿未已曾又再更最皆俱尽各每相自从向往到在把被让使将却但只犹尚还便就即乃则若如似同与及和为所可能会要得着了过的地且亦复欲应当须必定上下中间里内外前后左右头举故'.split('');

function shuffle(arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/**
 * 从一首诗的正文里抽取飞花令候选字（只保留有意义的实字）：
 * 1. 去标点、去重，只留汉字
 * 2. 丢弃虚字/功能字（STOP_CHARS）
 * 3. 只保留白名单 FEIHUA_IMAGERY 里的意象实字
 * 4. 打乱后取前 limit 个 —— 每次进入顺序/组合都不同
 * 若整首诗没有可用实字，返回空数组，由调用方退回"随机起令"。
 */
function pickFeihuaChars(content, limit) {
  limit = limit || 10;
  var text = Array.isArray(content) ? content.join('') : String(content || '');
  var chars = text.match(/[\u4e00-\u9fa5]/g) || [];
  var seen = {}, out = [];
  chars.forEach(function (c) {
    if (seen[c]) return;
    seen[c] = true;
    if (STOP_CHARS.indexOf(c) >= 0) return;
    if (FEIHUA_IMAGERY.indexOf(c) < 0) return;
    out.push(c);
  });
  return shuffle(out).slice(0, limit);
}

/** 从候选字里随机取一个 */
function pickRandomChar(chars) {
  if (!chars || !chars.length) return '';
  return chars[Math.floor(Math.random() * chars.length)];
}

/**
 * 从一组候选字里挑"令字"：
 * 优先取"意象实字 ∩ 离线兜底可命中字"，保证既有意义、离线又不白屏；
 * 交集为空时退到任意意象实字。
 */
function pickLingChar(chars) {
  if (!chars || !chars.length) return '';
  var safe = chars.filter(function (c) {
    return FEIHUA_IMAGERY.indexOf(c) >= 0 && FEIHUA_COMMON.indexOf(c) >= 0;
  });
  if (safe.length) return pickRandomChar(safe);
  return pickRandomChar(chars);
}

/**
 * 横排注音行构建：annotate 逐字注音后，再做两件排版事——
 * 1) 超长句（宋词/长调一行 15+ 字）按标点拆成子行，避免 flex 折行
 *    出现「胜寒」「难全」这类孤字行；拆不动的硬切不超过 16 字。
 * 2) 按整首诗最长行统一标记 tight/dense，渲染时整首诗用同一档字号，避免行间大小不一。
 * 返回 [{cells:[{c,p,han}], dense}]，注音开关只控制 .h-py 显隐，数据两态通用。
 */
var PUNCT_TAIL = /[，。、；：？！,.;:?!]/;

function splitLongLine(line) {
  if (line.length <= 14) return [line];
  var parts = [];
  var cur = '';
  line.split('').forEach(function (ch) {
    cur += ch;
    if (cur.length >= 8 && PUNCT_TAIL.test(ch)) {
      parts.push(cur);
      cur = '';
    }
  });
  if (cur) parts.push(cur);
  var out = [];
  parts.forEach(function (p) {
    if (p.length <= 16) out.push(p);
    else for (var i = 0; i < p.length; i += 14) out.push(p.slice(i, i + 14));
  });
  return out;
}

function toPlines(content, title, annotateFn) {
  var lines = Array.isArray(content) ? content : [String(content || '')];
  // 关键：必须整首诗一次性传给 annotate，才能命中课本精确表。
  // 精确表要求 exact.length === lines.length 且每行字数对齐（pinyin.js:60-61），
  // 之前逐行调用 annotate([text]) 时 lines.length 恒为 1，4 行的诗永远 useExact=false，
  // 多音字（斜/骑/石径等）全部退化成字典读音。
  var annotated = annotateFn(lines, title);
  var out = [];
  lines.forEach(function (line, li) {
    var text = String(line);
    var segs = splitLongLine(text);
    var whole = annotated[li] || [];
    var pos = 0;
    segs.forEach(function (seg) {
      var cells = whole.slice(pos, pos + seg.length);
      out.push({ cells: cells });
      pos += seg.length;
    });
  });
  // 字号必须按「整首诗最长的一行」统一决定，不能逐行判断。
  // 否则同一首诗里 8 字行用 34rpx、12 字行用 27rpx，看起来像排版错乱。
  // 12~13 字只需轻微收紧（tight），≥14 字才用最小档（dense），避免一律缩到 27rpx。
  var max = 0;
  out.forEach(function (line) { if (line.cells.length > max) max = line.cells.length; });
  var dense = max >= 14;
  var tight = !dense && max >= 12;
  out.forEach(function (line) {
    line.dense = dense;
    line.tight = tight;
  });
  return out;
}

/**
 * 标题长度分档：带序的长题（《浣溪沙·玄真子〈渔父词〉极清丽…》）若不降级，
 * 38/42rpx 会占满 3 行、比诗句还抢眼。按字数分档收紧字号与字距，不截断内容。
 */
function titleClass(title) {
  var n = title ? Array.from(title).length : 0;
  if (n > 26) return 'title-long';
  if (n > 14) return 'title-mid';
  return '';
}

/** 估算第 3 行（预留按钮宽度后）的截断字符下标；未溢出返回 -1。
   中文按字号宽、英数按半宽累计；是否溢出与截断点共用这一个口径，判定永不打架。
   详情页正文 / 首页诗人小传 / 我的补充列表三处同源。 */
function cutAtThirdLine(text, charW, boxW, reserveW) {
  var line = 1, used = 0;
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (ch === '\n') {
      line++; used = 0;
      if (line > 3) return i;
      continue;
    }
    var w = /[\x00-\xff]/.test(ch) ? charW * 0.5 : charW;
    var limit = line === 3 ? boxW - reserveW : boxW;
    if (used + w > limit) {
      if (line === 3) return i;
      line++; used = 0;
    }
    used += w;
  }
  return -1;
}

module.exports = {
  toVerticalLines: toVerticalLines,
  toPlines: toPlines,
  titleClass: titleClass,
  cutAtThirdLine: cutAtThirdLine,
  pickFeihuaChars: pickFeihuaChars,
  pickRandomChar: pickRandomChar,
  pickLingChar: pickLingChar,
  shuffle: shuffle,
  FEIHUA_COMMON: FEIHUA_COMMON,
  FEIHUA_IMAGERY: FEIHUA_IMAGERY
};

/**
 * 本地兜底数据 —— 当在线 API 不可达（网络故障 / Cloudflare 拦截 / 弱网）时启用
 * 目的：保证小程序永远有内容可显示，不白屏、不报错Card。
 *
 * 数据来源：
 * - 诗词原文：课本通行版本（公有领域名篇，文本稳定）
 * - 元数据：poetry.palemoky.com 的真实 id / 朝代 / 体裁 / 作者
 * - 地点数据不在此文件：统一从后端 places / poem_places 读取
 *
 * 注意：这是"降级"数据，覆盖高频名篇；在线恢复后自动切回全量数据。
 * 字典（STATS/DYNASTIES/TYPES）必须与后端 /stats /dynasties /types 对齐，
 * 否则弱网降级时用户看到的分类与实际能筛到的对不上。更新时按后端字典接口抄写。
 */
const TANG = { id: 6, name: '唐' };
const SONG = { id: 8, name: '宋' };
const JUEJU5 = { id: 11, name: '五言绝句' };
const JUEJU7 = { id: 12, name: '七言绝句' };
const OTHER = { id: 99, name: '其他' };
// 库中体裁字典是「词」而非「宋词」（第三轮已归一，category.js 也同步过），降级必须一致
const CI = { id: 20, name: '词' };

/** 16 首课本名篇（与 annotations.js 注释库一一对应）+ 补充名篇 */
const POEMS = [
  {
    id: 309946, title: '静夜思',
    content: ['床前明月光，', '疑是地上霜。', '举头望明月，', '低头思故乡。'],
    author: { id: 2045, name: '李白' }, dynasty: TANG, type: JUEJU5
  },
  {
    id: 259604, title: '登鹳雀楼',
    content: ['白日依山尽，', '黄河入海流。', '欲穷千里目，', '更上一层楼。'],
    author: { id: 8897, name: '王之涣' }, dynasty: TANG, type: JUEJU5
  },
  {
    id: 264897, title: '江雪',
    content: ['千山鸟飞绝，', '万径人踪灭。', '孤舟蓑笠翁，', '独钓寒江雪。'],
    author: { id: 1331, name: '柳宗元' }, dynasty: TANG, type: JUEJU5
  },
  {
    id: 310466, title: '望庐山瀑布',
    content: ['日照香炉生紫烟，', '遥看瀑布挂前川。', '飞流直下三千尺，', '疑是银河落九天。'],
    author: { id: 2045, name: '李白' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 310173, title: '赠汪伦',
    content: ['李白乘舟将欲行，', '忽闻岸上踏歌声。', '桃花潭水深千尺，', '不及汪伦送我情。'],
    author: { id: 2045, name: '李白' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 310501, title: '早发白帝城',
    content: ['朝辞白帝彩云间，', '千里江陵一日还。', '两岸猿声啼不住，', '轻舟已过万重山。'],
    author: { id: 2045, name: '李白' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 275794, title: '山行',
    content: ['远上寒山石径斜，', '白云生处有人家。', '停车坐爱枫林晚，', '霜叶红于二月花。'],
    author: { id: 3025, name: '杜牧' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 376836, title: '清明',
    content: ['清明时节雨纷纷，', '路上行人欲断魂。', '借问酒家何处有，', '牧童遥指杏花村。'],
    author: { id: 3025, name: '杜牧' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 310248, title: '黄鹤楼送孟浩然之广陵',
    content: ['故人西辞黄鹤楼，', '烟花三月下扬州。', '孤帆远影碧空尽，', '唯见长江天际流。'],
    author: { id: 2045, name: '李白' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 310480, title: '望天门山',
    content: ['天门中断楚江开，', '碧水东流至此回。', '两岸青山相对出，', '孤帆一片日边来。'],
    author: { id: 2045, name: '李白' }, dynasty: TANG, type: JUEJU7
  },
  {
    id: 193771, title: '饮湖上初晴后雨',
    content: ['水光潋滟晴方好，', '山色空蒙雨亦奇。', '欲把西湖比西子，', '淡妆浓抹总相宜。'],
    author: { id: 1948, name: '苏轼' }, dynasty: SONG, type: JUEJU7
  },
  {
    id: 194584, title: '题西林壁',
    content: ['横看成岭侧成峰，', '远近高低各不同。', '不识庐山真面目，', '只缘身在此山中。'],
    author: { id: 1948, name: '苏轼' }, dynasty: SONG, type: JUEJU7
  },
  {
    title: '春晓',
    content: ['春眠不觉晓，', '处处闻啼鸟。', '夜来风雨声，', '花落知多少。'],
    author: { id: 1645, name: '孟浩然' }, dynasty: TANG, type: JUEJU5
  },
  {
    title: '悯农',
    content: ['锄禾日当午，', '汗滴禾下土。', '谁知盘中餐，', '粒粒皆辛苦。'],
    author: { id: 4810, name: '李绅' }, dynasty: TANG, type: JUEJU5
  },
  {
    title: '咏鹅',
    content: ['鹅，鹅，鹅，', '曲项向天歌。', '白毛浮绿水，', '红掌拨清波。'],
    author: { id: 1372, name: '骆宾王' }, dynasty: TANG, type: OTHER
  },
  {
    title: '九月九日忆山东兄弟',
    content: ['独在异乡为异客，', '每逢佳节倍思亲。', '遥知兄弟登高处，', '遍插茱萸少一人。'],
    author: { id: 1724, name: '王维' }, dynasty: TANG, type: JUEJU7
  },
  {
    title: '相思',
    content: ['红豆生南国，', '春来发几枝。', '愿君多采撷，', '此物最相思。'],
    author: { id: 1724, name: '王维' }, dynasty: TANG, type: JUEJU5
  },
  {
    title: '鹿柴',
    content: ['空山不见人，', '但闻人语响。', '返景入深林，', '复照青苔上。'],
    author: { id: 1724, name: '王维' }, dynasty: TANG, type: JUEJU5
  },
  {
    title: '望洞庭',
    content: ['湖光秋月两相和，', '潭面无风镜未磨。', '遥望洞庭山水翠，', '白银盘里一青螺。'],
    author: { id: 2519, name: '刘禹锡' }, dynasty: TANG, type: JUEJU7
  },
  {
    title: '忆江南',
    content: ['江南好，', '风景旧曾谙。', '日出江花红胜火，', '春来江水绿如蓝。', '能不忆江南？'],
    author: { id: 1882, name: '白居易' }, dynasty: TANG, type: CI
  },
  {
    title: '黄鹤楼',
    content: ['昔人已乘黄鹤去，', '此地空余黄鹤楼。', '黄鹤一去不复返，', '白云千载空悠悠。', '晴川历历汉阳树，', '芳草萋萋鹦鹉洲。', '日暮乡关何处是？', '烟波江上使人愁。'],
    author: { id: 3008, name: '崔颢' }, dynasty: TANG, type: { id: 14, name: '七言律诗' }
  },
  {
    title: '绝句',
    content: ['两个黄鹂鸣翠柳，', '一行白鹭上青天。', '窗含西岭千秋雪，', '门泊东吴万里船。'],
    author: { id: 1946, name: '杜甫' }, dynasty: TANG, type: JUEJU7
  },
  {
    title: '春望',
    content: ['国破山河在，', '城春草木深。', '感时花溅泪，', '恨别鸟惊心。', '烽火连三月，', '家书抵万金。', '白头搔更短，', '浑欲不胜簪。'],
    author: { id: 1946, name: '杜甫' }, dynasty: TANG, type: { id: 13, name: '五言律诗' }
  },
  {
    title: '水调歌头·明月几时有',
    content: ['明月几时有？把酒问青天。', '不知天上宫阙，今夕是何年。', '我欲乘风归去，又恐琼楼玉宇，高处不胜寒。', '起舞弄清影，何似在人间。', '转朱阁，低绮户，照无眠。', '不应有恨，何事长向别时圆？', '人有悲欢离合，月有阴晴圆缺，此事古难全。', '但愿人长久，千里共婵娟。'],
    author: { id: 1948, name: '苏轼' }, dynasty: SONG, type: CI
  },
  {
    title: '天净沙·秋思',
    content: ['枯藤老树昏鸦，', '小桥流水人家，', '古道西风瘦马。', '夕阳西下，', '断肠人在天涯。'],
    author: { id: 3118, name: '马致远' }, dynasty: { id: 9, name: '元' }, type: { id: 30, name: '元曲' }
  }
];

// 兜底 ID：给无真实 id 的名篇分配稳定负数，避免与线上正数 id 冲突
let syntheticId = -1;
POEMS.forEach(function (p) {
  if (!p.id) p.id = syntheticId--;
});

// 与后端 /stats 对齐的展示用统计
const STATS = { poems: 530060, authors: 25442, dynasties: 13, types: 9 };
// 与后端 /dynasties 对齐（13 项，按时间顺序；id 仅作本地标识，筛选用 name）
const DYNASTIES = [
  { id: 1, name: '秦' }, { id: 2, name: '汉' }, { id: 3, name: '三国' },
  { id: 4, name: '晋' }, { id: 5, name: '南北朝' }, { id: 6, name: '隋' },
  { id: 7, name: '唐' }, { id: 8, name: '五代十国' }, { id: 9, name: '宋' },
  { id: 10, name: '金' }, { id: 11, name: '元' }, { id: 12, name: '明' },
  { id: 13, name: '清' }
];
// 与后端 /types 对齐（9 项；「宋词」已归一为「词」，旧字典里的乐府诗/蒙学/诗经等已不存在）
const TYPES = [
  { id: 11, name: '五言绝句' }, { id: 12, name: '七言绝句' },
  { id: 13, name: '五言律诗' }, { id: 14, name: '七言律诗' },
  { id: 15, name: '五言古体' }, { id: 16, name: '七言古体' },
  { id: 20, name: '词' }, { id: 30, name: '元曲' }, { id: 99, name: '其他' }
];

function allAuthors() {
  var map = {};
  POEMS.forEach(function (p) { if (p.author) map[p.author.name] = p.author; });
  return Object.keys(map).map(function (k) { return map[k]; });
}

module.exports = {
  POEMS: POEMS,
  STATS: STATS,
  DYNASTIES: DYNASTIES,
  TYPES: TYPES,
  allAuthors: allAuthors
};

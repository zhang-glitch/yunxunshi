/**
 * 朝代时间轴的公共数据：时间顺序 + 纪年。
 * 诗册页（朝代筛选时间轴）、我的页（朝代足迹）、诗人弹层（按朝代筛诗人）共用。
 * 纪年是通史常识，只做展示；诗词数一律来自接口，不在这里编造。
 */

// 按时间先后排列。金（1115—1234）与南宋并行，线性轴上按惯例放在宋之后。
var ORDER = ['先秦', '秦', '汉', '三国', '晋', '南北朝', '隋', '唐', '五代十国', '宋', '金', '元', '明', '清'];

var YEARS = {
  '先秦': '约前2070 — 前221', '秦': '前221 — 前207', '汉': '前202 — 220',
  '三国': '220 — 280', '晋': '265 — 420', '南北朝': '420 — 589',
  '隋': '581 — 618', '唐': '618 — 907', '五代十国': '907 — 960',
  '宋': '960 — 1279', '金': '1115 — 1234', '元': '1271 — 1368',
  '明': '1368 — 1644', '清': '1636 — 1912'
};

/** 朝代名在时间轴上的序号；不在表里的排最后（保持原相对顺序） */
function orderIndex(name) {
  var i = ORDER.indexOf(name);
  return i < 0 ? ORDER.length : i;
}

/** 把任意顺序的朝代列表按时间排好；compareIdx 在同序时保持原顺序稳定 */
function sortDynasties(list, getName) {
  var nameOf = getName || function (d) { return typeof d === 'string' ? d : d && d.name; };
  return (list || [])
    .map(function (d, i) { return { d: d, i: i, k: orderIndex(nameOf(d)) }; })
    .sort(function (a, b) { return a.k - b.k || a.i - b.i; })
    .map(function (x) { return x.d; });
}

module.exports = { ORDER: ORDER, YEARS: YEARS, sortDynasties: sortDynasties, orderIndex: orderIndex };

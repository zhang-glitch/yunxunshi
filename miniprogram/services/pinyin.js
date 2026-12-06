/**
 * 古诗注音工具 —— 由 scripts/gen_pinyin.py 产出核心数据
 * 三层保障：
 *   1) POEM_PINYIN：25 首课本名篇逐字精确注音（含古音/多音字人工校正）
 *   2) PHRASE_FIX：常见古诗多音词组，线上诗逐句匹配后覆盖
 *   3) 单字字典 DICT：兜底，保证任意诗都有注音，不出现空白
 */
// 字典 55KB：只在真正需要注音时加载。首页默认关闭注音，
// 之前顶层 require 让每个冷启动都多解析 55KB，且换诗时即使注音关着也全量算一遍。
var DICT = null;
function dict() {
  if (!DICT) DICT = require('./pinyin-data.js').DICT;
  return DICT;
}

// 精确表是按「逐句一行」生成的（见 scripts/gen_pinyin.py），而后端 content 常把
// 两句联成一行。用兜底诗库里同一标题的原句作锚，才能把精确注音按汉字顺序对上号。
var EXACT_SOURCE = null;
function exactSource() {
  if (EXACT_SOURCE === null) {
    EXACT_SOURCE = {};
    try {
      require('./fallback').POEMS.forEach(function (p) {
        if (p && p.title && !EXACT_SOURCE[p.title]) EXACT_SOURCE[p.title] = p.content || [];
      });
    } catch (e) { EXACT_SOURCE = {}; }
  }
  return EXACT_SOURCE;
}

/** 只取汉字流：忽略分行与标点差异，用来核对「是不是同一首诗」 */
function hanStream(lines) {
  var out = [];
  (Array.isArray(lines) ? lines : [String(lines || '')]).forEach(function (line) {
    String(line || '').split('').forEach(function (ch) { if (isHan(ch)) out.push(ch); });
  });
  return out;
}

var POEM_PINYIN = {"静夜思":[["chuáng","qián","míng","yuè","guāng",""],["yí","shì","dì","shàng","shuāng",""],["jǔ","tóu","wàng","míng","yuè",""],["dī","tóu","sī","gù","xiāng",""]],"登鹳雀楼":[["bái","rì","yī","shān","jìn",""],["huáng","hé","rù","hǎi","liú",""],["yù","qióng","qiān","lǐ","mù",""],["gèng","shàng","yī","céng","lóu",""]],"江雪":[["qiān","shān","niǎo","fēi","jué",""],["wàn","jìng","rén","zōng","miè",""],["gū","zhōu","suō","lì","wēng",""],["dú","diào","hán","jiāng","xuě",""]],"望庐山瀑布":[["rì","zhào","xiāng","lú","shēng","zǐ","yān",""],["yáo","kàn","pù","bù","guà","qián","chuān",""],["fēi","liú","zhí","xià","sān","qiān","chǐ",""],["yí","shì","yín","hé","luò","jiǔ","tiān",""]],"赠汪伦":[["lǐ","bái","chéng","zhōu","jiāng","yù","xíng",""],["hū","wén","àn","shàng","tà","gē","shēng",""],["táo","huā","tán","shuǐ","shēn","qiān","chǐ",""],["bù","jí","wāng","lún","sòng","wǒ","qíng",""]],"早发白帝城":[["zhāo","cí","bái","dì","cǎi","yún","jiān",""],["qiān","lǐ","jiāng","líng","yī","rì","huán",""],["liǎng","àn","yuán","shēng","tí","bú","zhù",""],["qīng","zhōu","yǐ","guò","wàn","chóng","shān",""]],"山行":[["yuǎn","shàng","hán","shān","shí","jìng","xié",""],["bái","yún","shēng","chù","yǒu","rén","jiā",""],["tíng","chē","zuò","ài","fēng","lín","wǎn",""],["shuāng","yè","hóng","yú","èr","yuè","huā",""]],"清明":[["qīng","míng","shí","jié","yǔ","fēn","fēn",""],["lù","shàng","xíng","rén","yù","duàn","hún",""],["jiè","wèn","jiǔ","jiā","hé","chù","yǒu",""],["mù","tóng","yáo","zhǐ","xìng","huā","cūn",""]],"黄鹤楼送孟浩然之广陵":[["gù","rén","xī","cí","huáng","hè","lóu",""],["yān","huā","sān","yuè","xià","yáng","zhōu",""],["gū","fān","yuǎn","yǐng","bì","kōng","jìn",""],["wéi","jiàn","cháng","jiāng","tiān","jì","liú",""]],"望天门山":[["tiān","mén","zhōng","duàn","chǔ","jiāng","kāi",""],["bì","shuǐ","dōng","liú","zhì","cǐ","huí",""],["liǎng","àn","qīng","shān","xiāng","duì","chū",""],["gū","fān","yī","piàn","rì","biān","lái",""]],"饮湖上初晴后雨":[["shuǐ","guāng","liàn","yàn","qíng","fāng","hǎo",""],["shān","sè","kōng","méng","yǔ","yì","qí",""],["yù","bǎ","xī","hú","bǐ","xī","zǐ",""],["dàn","zhuāng","nóng","mǒ","zǒng","xiāng","yí",""]],"题西林壁":[["héng","kàn","chéng","lǐng","cè","chéng","fēng",""],["yuǎn","jìn","gāo","dī","gè","bù","tóng",""],["bù","shí","lú","shān","zhēn","miàn","mù",""],["zhǐ","yuán","shēn","zài","cǐ","shān","zhōng",""]],"春晓":[["chūn","mián","bù","jué","xiǎo",""],["chù","chù","wén","tí","niǎo",""],["yè","lái","fēng","yǔ","shēng",""],["huā","luò","zhī","duō","shǎo",""]],"悯农":[["chú","hé","rì","dāng","wǔ",""],["hàn","dī","hé","xià","tǔ",""],["shuí","zhī","pán","zhōng","cān",""],["lì","lì","jiē","xīn","kǔ",""]],"咏鹅":[["é","","é","","é",""],["qū","xiàng","xiàng","tiān","gē",""],["bái","máo","fú","lǜ","shuǐ",""],["hóng","zhǎng","bō","qīng","bō",""]],"九月九日忆山东兄弟":[["dú","zài","yì","xiāng","wéi","yì","kè",""],["měi","féng","jiā","jié","bèi","sī","qīn",""],["yáo","zhī","xiōng","dì","dēng","gāo","chù",""],["biàn","chā","zhū","yú","shǎo","yī","rén",""]],"相思":[["hóng","dòu","shēng","nán","guó",""],["chūn","lái","fā","jǐ","zhī",""],["yuàn","jūn","duō","cǎi","xié",""],["cǐ","wù","zuì","xiāng","sī",""]],"鹿柴":[["kōng","shān","bú","jiàn","rén",""],["dàn","wén","rén","yǔ","xiǎng",""],["fǎn","yǐng","rù","shēn","lín",""],["fù","zhào","qīng","tái","shàng",""]],"望洞庭":[["hú","guāng","qiū","yuè","liǎng","xiāng","hé",""],["tán","miàn","wú","fēng","jìng","wèi","mó",""],["yáo","wàng","dòng","tíng","shān","shuǐ","cuì",""],["bái","yín","pán","lǐ","yī","qīng","luó",""]],"忆江南":[["jiāng","nán","hǎo",""],["fēng","jǐng","jiù","céng","ān",""],["rì","chū","jiāng","huā","hóng","shèng","huǒ",""],["chūn","lái","jiāng","shuǐ","lǜ","rú","lán",""],["néng","bù","yì","jiāng","nán",""]],"黄鹤楼":[["xī","rén","yǐ","chéng","huáng","hè","qù",""],["cǐ","dì","kōng","yú","huáng","hè","lóu",""],["huáng","hè","yī","qù","bù","fù","fǎn",""],["bái","yún","qiān","zài","kōng","yōu","yōu",""],["qíng","chuān","lì","lì","hàn","yáng","shù",""],["fāng","cǎo","qī","qī","yīng","wǔ","zhōu",""],["rì","mù","xiāng","guān","hé","chù","shì",""],["yān","bō","jiāng","shàng","shǐ","rén","chóu",""]],"绝句":[["liǎng","gè","huáng","lí","míng","cuì","liǔ",""],["yī","háng","bái","lù","shàng","qīng","tiān",""],["chuāng","hán","xī","lǐng","qiān","qiū","xuě",""],["mén","bó","dōng","wú","wàn","lǐ","chuán",""]],"春望":[["guó","pò","shān","hé","zài",""],["chéng","chūn","cǎo","mù","shēn",""],["gǎn","shí","huā","jiàn","lèi",""],["hèn","bié","niǎo","jīng","xīn",""],["fēng","huǒ","lián","sān","yuè",""],["jiā","shū","dǐ","wàn","jīn",""],["bái","tóu","sāo","gèng","duǎn",""],["hún","yù","bù","shèng","zān",""]],"水调歌头·明月几时有":[["míng","yuè","jǐ","shí","yǒu","","bǎ","jiǔ","wèn","qīng","tiān",""],["bù","zhī","tiān","shàng","gōng","què","","jīn","xī","shì","hé","nián",""],["wǒ","yù","chéng","fēng","guī","qù","","yòu","kǒng","qióng","lóu","yù","yǔ","","gāo","chù","bù","shèng","hán",""],["qǐ","wǔ","nòng","qīng","yǐng","","hé","shì","zài","rén","jiān",""],["zhuǎn","zhū","gé","","dī","qǐ","hù","","zhào","wú","mián",""],["bù","yīng","yǒu","hèn","","hé","shì","cháng","xiàng","bié","shí","yuán",""],["rén","yǒu","bēi","huān","lí","hé","","yuè","yǒu","yīn","qíng","yuán","quē","","cǐ","shì","gǔ","nán","quán",""],["dàn","yuàn","rén","cháng","jiǔ","","qiān","lǐ","gòng","chán","juān",""]],"天净沙·秋思":[["kū","téng","lǎo","shù","hūn","yā",""],["xiǎo","qiáo","liú","shuǐ","rén","jiā",""],["gǔ","dào","xī","fēng","shòu","mǎ",""],["xī","yáng","xī","xià",""],["duàn","cháng","rén","zài","tiān","yá",""]]};

var PHRASE_FIX = {"朝辞":{"朝":"zhāo"},"万重":{"重":"chóng"},"千重":{"重":"chóng"},"一行白鹭":{"行":"háng"},"返景":{"景":"yǐng"},"见牛羊":{"见":"xiàn"},"鬓毛衰":{"衰":"cuī"},"一骑":{"骑":"jì"},"一日还":{"还":"huán"},"碧空尽":{"尽":"jìn"},"唯见长江":{"长":"cháng"},"此地空余":{"空":"kōng"},"门泊东吴":{"泊":"bó"},"异乡为异客":{"为":"wéi"},"比西子":{"子":"zǐ"},"远上寒山":{"上":"shàng"},"低绮户":{"绮":"qǐ"},"长向":{"长":"cháng"},"不胜寒":{"胜":"shèng"},"浑欲不胜簪":{"胜":"shèng"},"旧曾谙":{"曾":"céng"},"两相和":{"和":"hé"},"镜未磨":{"磨":"mó"},"绿如蓝":{"绿":"lǜ"},"红胜火":{"胜":"shèng"},"淡妆浓抹":{"抹":"mǒ"},"总相宜":{"宜":"yí"},"水光潋滟":{"潋":"liàn","滟":"yàn"},"山色空蒙":{"空":"kōng","蒙":"méng"},"白银盘里":{"银":"yín"},"一青螺":{"螺":"luó"},"晴方好":{"好":"hǎo"},"雨亦奇":{"奇":"qí"},"白云生处":{"处":"chù"},"停车坐爱":{"坐":"zuò"},"霜叶红于":{"于":"yú"},"二月花":{"花":"huā"},"遍插茱萸":{"茱":"zhū","萸":"yú"},"遥知兄弟":{"兄":"xiōng"},"登高处":{"处":"chù"},"愿君多采撷":{"撷":"xié"},"此物最相思":{"思":"sī"},"红豆生南国":{"国":"guó"},"春来发几枝":{"几":"jǐ"},"孤舟蓑笠翁":{"蓑":"suō","笠":"lì"},"独钓寒江雪":{"钓":"diào"},"万径人踪灭":{"径":"jìng"},"千山鸟飞绝":{"绝":"jué"},"更上一层楼":{"更":"gèng"},"欲穷千里目":{"穷":"qióng"},"白日依山尽":{"尽":"jìn"},"黄河入海流":{"入":"rù"},"曲项向天歌":{"项":"xiàng"},"白毛浮绿水":{"绿":"lǜ"},"红掌拨清波":{"拨":"bō"},"汗滴禾下土":{"滴":"dī"},"粒粒皆辛苦":{"皆":"jiē"},"谁知盘中餐":{"餐":"cān"},"夜来风雨声":{"声":"shēng"},"花落知多少":{"少":"shǎo"},"处处闻啼鸟":{"处":"chù"},"春眠不觉晓":{"觉":"jué"}};

function isHan(ch) {
  var c = ch.charCodeAt(0);
  return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf);
}

/** 单字拼音（字典查不到返回空串，wxml 里就不渲染拼音，只显示原字） */
function charPinyin(ch) {
  return dict()[ch] || '';
}

/** 一句诗的逐字注音：返回 [{c, p}]，标点 p 为空 */
function lineAnnotate(line, fixed) {
  var chars = String(line || '').split('');
  var res = chars.map(function (ch, i) {
    var py = '';
    if (fixed && i < fixed.length) py = fixed[i];
    else if (isHan(ch)) py = charPinyin(ch);
    return { c: ch, p: py, han: isHan(ch) };
  });
  // 词组校正（仅对未命中精确表的句子生效）
  if (!fixed) {
    Object.keys(PHRASE_FIX).forEach(function (phrase) {
      var from = 0, idx;
      while ((idx = line.indexOf(phrase, from)) >= 0) {
        var fixes = PHRASE_FIX[phrase];
        Object.keys(fixes).forEach(function (ch) {
          var off = phrase.indexOf(ch);
          if (off >= 0 && res[idx + off]) res[idx + off].p = fixes[ch];
        });
        from = idx + 1;
      }
    });
  }
  return res;
}

/**
 * 整首诗注音：content 为诗句数组，title 用于命中课本精确表。
 * 返回二维数组：每行是 [{c,p}]，与 content 一一对应。
 *
 * 精确表是「逐句一行」存的（4 句 = 4 行），后端真实 content 常把两句联成一行
 * （4 句 = 2 行），旧版按行数/每行字数对齐才启用，生产环境因此从未命中。
 * 现在先把精确表按汉字摊平成一条拼音流，再按同样顺序回填到实际 content 的
 * 每个汉字：分行与标点差异都不影响命中；汉字序列不一致（同名异诗）则放弃，
 * 退回词组校正 + 单字字典，避免异文错位。
 */
function annotate(content, title) {
  var lines = Array.isArray(content) ? content : [String(content || '')];
  var exact = title && POEM_PINYIN[title];
  if (exact) {
    var canonical = exactSource()[title];
    if (canonical && canonical.length) {
      var srcHan = hanStream(canonical);
      var inHan = hanStream(lines);
      if (srcHan.length === inHan.length && srcHan.join('') === inHan.join('')) {
        var flat = [];
        canonical.forEach(function (line, i) {
          var pys = exact[i] || [];
          String(line || '').split('').forEach(function (ch, j) {
            if (isHan(ch)) flat.push(pys[j]);
          });
        });
        var state = { pys: flat, i: 0 };
        return lines.map(function (line) {
          return String(line || '').split('').map(function (ch) {
            if (!isHan(ch)) return { c: ch, p: '', han: false };
            var py = state.pys[state.i++];
            return { c: ch, p: py === undefined ? charPinyin(ch) : py, han: true };
          });
        });
      }
    }
  }
  return lines.map(function (line) { return lineAnnotate(line, null); });
}

/** 该诗是否有精确注音（用于 UI 提示） */
function hasExact(title) { return !!(title && POEM_PINYIN[title]); }

/**
 * 只拆字、不注音：注音关闭时走这条，完全不碰 55KB 字典。
 * 返回形状与 annotate 一致（[{c,p:'',han}]），toPlines/WXML 无需分支。
 */
function annotatePlain(content) {
  var lines = Array.isArray(content) ? content : [String(content || '')];
  return lines.map(function (line) {
    return String(line || '').split('').map(function (ch) { return { c: ch, p: '', han: isHan(ch) }; });
  });
}

module.exports = {
  annotate: annotate, annotatePlain: annotatePlain,
  charPinyin: charPinyin, hasExact: hasExact,
  get DICT() { return dict(); }
};

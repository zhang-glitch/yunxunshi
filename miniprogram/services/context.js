/**
 * 诗人小传本地静态数据（后端 authorDetail 优先，本地 12 位名诗人兜底）
 * 匹配规则：按姓名关键词；未收录的诗人不显示背景卡，避免误导。
 * 数据为公共领域常识性整理，人物生卒年以通行说法为准。
 *
 * 诗中地不在这里：地点、坐标与诗词关联统一从后端 /places + poem_places 读取。
 */

const AUTHORS = {
  '李白': {
    name: '李白',
    years: '701—762',
    title: '诗仙',
    bio: '号青莲居士，唐代伟大的浪漫主义诗人。诗风豪放飘逸，想象奇绝，存诗九百余首。',
    style: '豪放飘逸'
  },
  '杜甫': {
    name: '杜甫',
    years: '712—770',
    title: '诗圣',
    bio: '字子美，自号少陵野老，唐代现实主义诗人。诗作沉郁顿挫，被称为“诗史”。',
    style: '沉郁顿挫'
  },
  '白居易': {
    name: '白居易',
    years: '772—846',
    title: '诗魔',
    bio: '字乐天，号香山居士。主张“文章合为时而著，歌诗合为事而作”，语言通俗平易。',
    style: '通俗平易'
  },
  '王维': {
    name: '王维',
    years: '701—761',
    title: '诗佛',
    bio: '字摩诘，唐代山水田园诗人。诗画皆精，苏轼评其“诗中有画，画中有诗”。',
    style: '空灵淡远'
  },
  '孟浩然': {
    name: '孟浩然',
    years: '689—740',
    title: '山水诗人',
    bio: '唐代山水田园派代表诗人，与王维并称“王孟”。一生多隐居，诗风清淡自然。',
    style: '清淡自然'
  },
  '王之涣': {
    name: '王之涣',
    years: '688—742',
    title: '边塞诗人',
    bio: '字季凌，唐代边塞诗人。善写边疆风光，《登鹳雀楼》《凉州词》皆为千古绝唱。',
    style: '雄浑苍凉'
  },
  '柳宗元': {
    name: '柳宗元',
    years: '773—819',
    title: '唐宋八大家',
    bio: '字子厚，唐代文学家、哲学家。贬谪永州期间写下《江雪》等名篇，诗风清冷孤峭。',
    style: '清冷孤峭'
  },
  '杜牧': {
    name: '杜牧',
    years: '803—852',
    title: '小杜',
    bio: '字牧之，晚唐诗人。诗风俊爽清丽，与李商隐并称“小李杜”。',
    style: '俊爽清丽'
  },
  '李绅': {
    name: '李绅',
    years: '772—846',
    title: '新乐府诗人',
    bio: '字公垂，唐代诗人。与白居易、元稹同倡新乐府运动，《悯农》流传极广。',
    style: '质朴深切'
  },
  '骆宾王': {
    name: '骆宾王',
    years: '约619—684',
    title: '初唐四杰',
    bio: '字观光，初唐著名诗人，“初唐四杰”之一。相传《咏鹅》为其七岁所作。',
    style: '清新明快'
  },
  '苏轼': {
    name: '苏轼',
    years: '1037—1101',
    title: '东坡居士',
    bio: '字子瞻，号东坡居士，北宋文坛领袖。诗词文书画皆登峰造极，词开豪放一派。',
    style: '豪迈旷达'
  },
  '李清照': {
    name: '李清照',
    years: '1084—约1155',
    title: '词中之帝',
    bio: '号易安居士，宋代女词人，婉约词派代表。早年生活优裕，南渡后词风转为沉郁。',
    style: '婉约清丽'
  }
};

/** 按诗人姓名匹配小传（支持部分匹配） */
function getAuthor(name) {
  if (!name) return null;
  if (AUTHORS[name]) return AUTHORS[name];
  const hit = Object.keys(AUTHORS).find((key) => name.indexOf(key) >= 0 || key.indexOf(name) >= 0);
  return hit ? AUTHORS[hit] : null;
}

/**
 * 页面用的小传对象：后端 authorDetail（覆盖数千位诗人）优先，本地 12 位名诗人兜底。
 * 两边都有的字段取后端；后端为空的字段保留本地值（如后端没写生卒年时用本地的）。
 * 没有小传正文（bio）时返回 null：首页诗人卡整体隐藏，详情页「诗人小传」按暂无处理。
 * 首页 / 详情页统一走这里，避免两边各取各的、一边有一边没有。
 */
function getAuthorBrief(poem) {
  if (!poem) return null;
  const name = poem.author && poem.author.name;
  const local = getAuthor(name);
  const detail = poem.authorDetail;
  if (!detail) return local && local.bio ? local : null;
  const brief = Object.assign({}, local || {});
  Object.keys(detail).forEach((k) => { if (detail[k]) brief[k] = detail[k]; });
  if (!brief.name) brief.name = name;
  return brief.bio ? brief : null;
}

/** 按诗题匹配意境插画（定稿「绢本夜读」：默认马远（传）对月图，瀑布诗沿用专图）
 *  详情页 scene 固定 750x300，只裁这一条可见窗口，不必带整幅长图。 */
function getSceneImage(title) {
  if (title && title.indexOf('望庐山瀑布') >= 0) return '/images/scene-pubu.jpg';
  return '/images/scene-moon.jpg';
}

module.exports = { getAuthor, getAuthorBrief, getSceneImage, AUTHORS };

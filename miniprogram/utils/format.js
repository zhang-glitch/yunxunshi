/**
 * 数字显示格式化
 * 万位以上用「万」作单位，保留 1 位小数，去掉无意义的 .0
 * 371313 -> 37.1万；13577 -> 1.4万；10000 -> 1万；9999 -> 9999
 */
function wan(n) {
  const num = Number(n);
  if (!isFinite(num)) return String(n == null ? '' : n);
  if (Math.abs(num) < 10000) return String(num);
  const v = (num / 10000).toFixed(1);
  return v.replace(/\.0$/, '') + '万';
}

/**
 * 把技术错误翻译成用户能懂的话。
 * 只处理「网络/服务」类错误，业务错误（如「昵称含不适宜的字词」）原样透传，
 * 否则用户看不到真正原因。调用方负责拼前缀，如 '加载失败：' + friendlyError(e)。
 */
function friendlyError(e) {
  const msg = String((e && e.message) || e || '');
  if (!msg) return '请稍后再试';
  if (/timeout|超时|request:fail/i.test(msg)) return '网络有点慢，请再试一次';
  if (/请求失败\(\s*5\d\d\s*\)|服务器|500|502|503|504/.test(msg)) return '服务开小差了，请稍后再试';
  if (/请求失败\(\s*4\d\d\s*\)/.test(msg)) return '请求没成功，请稍后再试';
  // 业务错误（后端 message、自定义校验）原样显示
  return msg;
}

module.exports = { wan: wan, friendlyError: friendlyError };

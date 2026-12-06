/**
 * 轻震动反馈：收藏 / 点赞等「拇指按下去就该有回执」的动作成功后调用。
 * wx.vibrateShort 在部分安卓机型与低版本基础库上不存在或静默失败，全部 try 住，不影响主流程。
 */
function light() {
  try {
    if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light' });
  } catch (e) { /* 不支持就算了 */ }
}

module.exports = { light };

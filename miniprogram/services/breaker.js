/**
 * 共享熔断器 —— 只统计「读取」请求，写操作不参与
 *
 * 根因：poetry.js 原来自己维护熔断（连续 3 败冷却 30s），但 userdata.js /
 * auth.js / contribution.js 各有一条 8s 超时的独立读链，彼此不知情，
 * 后端挂掉时三条链叠加最坏要等 24 秒。这里把冷却状态提到公共模块，
 * 任一读链触发冷却后，其余读链在冷却期内直接短路。
 *
 * 写操作（登录 POST、收藏/浏览写、UGC 提交/点赞）绝不查 isCooling()，
 * 也不计入失败，避免把正常的登录/提交误判为被熔断。
 */
const FAIL_THRESHOLD = 3;
const COOLDOWN_MS = 30000;

let failStreak = 0;
let cooldownUntil = 0;

/** 是否处于冷却期（读请求调用） */
function isCooling() { return Date.now() < cooldownUntil; }

/** 读请求失败：累计到阈值进入冷却 */
function noteFailure() {
  failStreak += 1;
  if (failStreak >= FAIL_THRESHOLD) cooldownUntil = Date.now() + COOLDOWN_MS;
}

/** 读请求成功：后端已恢复，立即清零并解除冷却 */
function noteSuccess() {
  failStreak = 0;
  cooldownUntil = 0;
}

module.exports = { isCooling, noteFailure, noteSuccess, FAIL_THRESHOLD, COOLDOWN_MS };

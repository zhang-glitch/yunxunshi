/**
 * 真机调试用的局域网 IP —— 请改本地私有文件，不要改这里。
 *
 * 公开代码保留占位值，永久可提交；真实 IP 放在同目录的 lan-ip.local.js
 * （该文件已被 .gitignore 排除，只在这台电脑上存在，不会进 git / 不会被推送）。
 *
 * 用法：
 *   1. 把同目录的 lan-ip.local.example.js 复制为 lan-ip.local.js，改成你的 IP：
 *      module.exports = { LAN_IP: '192.168.x.x' };
 *   2. 手机与电脑连同一 Wi-Fi，在微信开发者工具点「预览」或「真机调试」。
 *   3. 换网络后只改 local 文件里的 IP；运行 backend/scripts/update_lan_ip.js 可自动探测写回。
 *
 * 开发者工具模拟器走 localhost，不读这个文件；线上走 PROD_BASE，也不读它。
 */
let LAN_IP = '192.168.1.100'; // 公开占位值，勿改

try {
  const local = require('./lan-ip.local.js');
  if (local && typeof local.LAN_IP === 'string' && local.LAN_IP.trim()) {
    LAN_IP = local.LAN_IP.trim();
  }
} catch (e) {
  // 本地文件不存在时静默用占位值：别人 clone 后无此文件也能正常编译
}

module.exports = { LAN_IP };

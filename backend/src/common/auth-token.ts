import { createHmac, timingSafeEqual } from 'crypto';

/**
 * 用户身份 token（HMAC-SHA256）
 *
 * 为什么需要：小程序请求头里的 x-user-id 是明文，任何人拿到别人的 userId
 * 就能读写对方的收藏/补充/浏览记录。登录成功后服务端签发 token，后续请求
 * 只信 token 里的 uid，header 里的明文 userId 降级为「无 token 时的本地身份」。
 *
 * 格式：<base64url(payload)>.<base64url(hmac)>
 * payload = { uid, iat, exp }，exp 30 天。
 *
 * 密钥：AUTH_SECRET。未配时每次进程启动随机生成——不会不安全，只是重启后
 * 旧 token 失效、前端自动重新静默登录一次。生产建议固定配置，避免重启抖动。
 */

const TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天

function secret(): string {
  const configured = process.env.AUTH_SECRET || '';
  if (configured) return configured;
  // 惰性生成，进程内稳定；重启换钥匙属于可接受的降级（前端会自动重登）
  if (!(global as any).__xsgAuthSecret) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    (global as any).__xsgAuthSecret = require('crypto').randomBytes(32).toString('hex');
    console.warn('[auth] AUTH_SECRET 未配置，本次启动使用随机密钥；重启后用户需重新静默登录');
  }
  return (global as any).__xsgAuthSecret;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): Buffer {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export function signToken(userId: string): string {
  const now = Date.now();
  const payload = b64url(JSON.stringify({ uid: userId, iat: now, exp: now + TTL_MS }));
  const mac = b64url(createHmac('sha256', secret()).update(payload).digest());
  return `${payload}.${mac}`;
}

/** 验签通过返回 userId；签名不符/过期/格式错返回 null */
export function verifyToken(token: string): string | null {
  try {
    if (!token || typeof token !== 'string') return null;
    const [payload, mac, extra] = token.split('.');
    if (!payload || !mac || extra) return null;

    const expected = createHmac('sha256', secret()).update(payload).digest();
    const actual = unb64url(mac);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

    const body = JSON.parse(unb64url(payload).toString('utf8'));
    if (!body || typeof body.uid !== 'string' || !body.uid) return null;
    if (!body.exp || Date.now() > Number(body.exp)) return null;
    return body.uid;
  } catch {
    return null;
  }
}

/** 从请求头取 token，兼容 Authorization: Bearer 与 x-auth-token */
export function tokenFromHeader(headers: any): string {
  const auth = String((headers && headers.authorization) || '');
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return String((headers && headers['x-auth-token']) || '');
}

export const TOKEN_TTL_MS = TTL_MS;

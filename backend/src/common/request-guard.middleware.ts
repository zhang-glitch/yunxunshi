import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/**
 * 轻量请求防护：限流 + 安全头 + 慢请求日志。
 * 不引第三方包：2 核 2G 服务器要克制依赖与打包体积。
 *
 * 限流：按 IP 每 60 秒 120 次（正常用户翻一页书远用不到；脚本刷接口会被 429）。
 * 安全头：X-Content-Type-Options / X-Frame-Options / Referrer-Policy。
 *   HSTS 不在这里下发——Caddy 以 HTTP 回源，req.secure 恒为 false（死代码）；
 *   HSTS 由 Caddy 在 443 入口统一加。
 * 慢请求：>200ms 打 warn，带路径、耗时、状态码；上线后定位问题全靠它。
 *
 * IP 来源：用 req.ip（main.ts 已设 trust proxy=loopback，从右往左取第一个非可信地址 =
 * Caddy 追加的真实客户端 IP）。绝不取 x-forwarded-for 首段——直连时客户端可任意伪造。
 */

// 身份只随 header 传递的读接口：URL 相同但响应因人而异（A 的收藏/足迹不能给 B）。
// 中间代理按 URL 启发式缓存会串号，必须禁缓存并让缓存键包含 x-user-id。
const PRIVATE_PATHS = ['/users', '/favorites', '/histories', '/contributions/mine'];

/** 合并 Vary，不覆盖已有的 Accept-Encoding（gzip 在响应阶段才写入它） */
function addVary(res: Response, value: string) {
  const values = String(res.getHeader('Vary') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!values.some((v) => v.toLowerCase() === value.toLowerCase())) {
    values.push(value);
    res.setHeader('Vary', values.join(', '));
  }
}

@Injectable()
export class RequestGuardMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');
  private hits = new Map<string, { at: number; count: number }>();

  // 定时清理与请求路径解耦：原来只在 size>5000 时顺带清，且 429 分支提前 return 跳过清理，
  // 活跃 key 永远删不掉 → 配合伪造 IP 可 OOM。现在每 60s 无条件扫描一次，且有硬上限。
  private readonly cleaner = setInterval(() => this.sweep(), 60_000);
  private readonly MAX_KEYS = 5000;

  constructor() {
    this.cleaner.unref?.(); // 不阻止进程退出
  }

  private sweep() {
    const now = Date.now();
    for (const [k, v] of this.hits) if (now - v.at >= 60_000) this.hits.delete(k);
    // 全是不可信的活跃 key 时，按最后访问时间淘汰最早的，守住硬上限
    if (this.hits.size > this.MAX_KEYS) {
      const sorted = [...this.hits.entries()].sort((a, b) => a[1].at - b[1].at);
      for (const [k] of sorted.slice(0, this.hits.size - this.MAX_KEYS)) this.hits.delete(k);
    }
  }

  use(req: Request, res: Response, next: NextFunction) {
    const started = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';

    // 安全头：对小程序无感，但挡住浏览器里被 iframe 嵌套、MIME 嗅探等基础风险
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');

    // 用户态接口：禁中间缓存 + 缓存键带上身份头；与 gzip 的 Vary 合并而非覆盖
    // 注意：中间件挂在根路径（forRoutes('*')）时，Nest 会把 req.path 设为挂载点 "/"，
    // 真实路径只在 req.originalUrl 里。若优先取 req.path，下面所有私有接口都匹配不到，
    // no-store / Vary:x-user-id 会静默失效。必须先 originalUrl，再退回 req.path。
    const rawPath = String(req.originalUrl || req.path || '').split('?')[0];
    const path = rawPath.replace(/^\/api\/v\d+/, '');
    if (PRIVATE_PATHS.some((p) => path === p || path.startsWith(p + '/'))) {
      res.setHeader('Cache-Control', 'no-store');
      addVary(res, 'x-user-id');
    }

    // 限流：固定窗口（1 分钟）。Caddy 已在前面做了 gzip，这里只挡应用层滥用。
    const now = Date.now();
    const rec = this.hits.get(ip);
    if (!rec || now - rec.at >= 60_000) {
      this.hits.set(ip, { at: now, count: 1 });
    } else if (rec.count >= 120) {
      res.status(429).json({ code: 429, message: '请求太频繁，稍后再试' });
      return;
    } else {
      rec.count += 1;
    }

    res.on('finish', () => {
      const ms = Date.now() - started;
      const path = req.originalUrl.split('?')[0];
      if (ms > 200) {
        this.logger.warn(`${req.method} ${path} ${res.statusCode} ${ms}ms ip=${ip}`);
      }
    });
    next();
  }
}

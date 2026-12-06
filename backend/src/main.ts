import { NestFactory } from '@nestjs/core';
import { json, urlencoded } from 'express';
import { gzip } from 'zlib';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';

/**
 * 轻量 gzip：列表/详情响应 20~60KB，压缩后约 1/5，真机弱网下首屏与翻页都更快。
 * 不用 compression 包，用内置 zlib 只处理 JSON 且只压 >1KB 的响应；
 * 已编码响应必须带 Vary，否则中间缓存可能把压缩版发给不支持的客户端。
 */
function gzipMiddleware(req: any, res: any, next: any) {
  if (req.method === 'HEAD') return next(); // HEAD 没有 body，别白白 stringify + gzip
  if (!String(req.headers['accept-encoding'] || '').includes('gzip')) return next();
  const sendJson = res.json.bind(res);
  res.json = (body: any) => {
    let buf: Buffer;
    try {
      buf = Buffer.from(JSON.stringify(body));
    } catch (e) {
      return sendJson(body);
    }
    if (buf.length < 1024) return sendJson(body);
    gzip(buf, (err, out) => {
      if (err) return sendJson(body);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', String(out.length));
      // 合并而非覆盖：用户态接口已在 guard 里写入 Vary: x-user-id，覆盖会重新引入串号风险
      const vary = String(res.getHeader('Vary') || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!vary.some((v) => v.toLowerCase() === 'accept-encoding')) vary.push('Accept-Encoding');
      res.setHeader('Vary', vary.join(', '));
      res.end(out);
    });
    return res;
  };
  next();
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  // 异常统一走 {code,message,data,requestId}；成功响应仍由 ResponseInterceptor 包裹
  app.useGlobalFilters(new AllExceptionsFilter());
  app.use(gzipMiddleware);
  // 全局 body 收紧到 256kb：头像已限 60KB、UGC 单节 ≤2000 字，常规接口远用不到更多。
  // 例外：本地 storage 批量迁移一次可能带数千条，单独放宽到 1mb；按路径选解析器，
  // 不让 batch 的口子被其它接口共用。
  const isBatch = (req: any) => /^\/api\/v\d+\/(favorites|histories)\/batch\/?$/.test(
    String(req.originalUrl || '').split('?')[0],
  );
  const jsonDefault = json({ limit: '256kb' });
  const jsonBatch = json({ limit: '1mb' });
  app.use((req: any, res: any, next: any) => (isBatch(req) ? jsonBatch : jsonDefault)(req, res, next));
  app.use(urlencoded({ extended: true, limit: '256kb' }));
  app.setGlobalPrefix('api/v1');
  // 小程序请求不带 Origin 头，不受 CORS 限制；白名单只影响浏览器直接访问。
  // 关键：白名单为空时【不注册】CORS 中间件——cors 包把 origin:false 当 falsy，实际等于 '*'，
  // 会让任意网站跨域读取/改写用户数据（配合 UGC 列表回传的 authorId 构成越权链）。
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.length) app.enableCors({ origin: allowed });

  // 生产只认 Caddy（同机反代）转发的客户端 IP，忽略客户端可伪造的 XFF 首段。
  // 由此 req.ip 从右往左取第一个非可信地址 = Caddy 追加的真实客户端 IP。
  // Nest 的 INestApplication 没有 set()，需取底层 express 实例。
  const httpAdapter = app.getHttpAdapter();
  if (httpAdapter.getType() === 'express') {
    httpAdapter.getInstance().set('trust proxy', 'loopback');
  }

  const port = Number(process.env.PORT || 3000);
  // 生产绑 127.0.0.1（只让同机 Caddy 可达，绕过 80/443 直接打 3000 的路径被堵死）。
  // 本地开发默认 0.0.0.0，否则真机预览连不上局域网 IP；部署脚本设 BIND_HOST=127.0.0.1。
  const host = process.env.BIND_HOST || '0.0.0.0';
  await app.listen(port, host);
  console.log(`云寻诗 API 已启动: http://${host}:${port}/api/v1`);
}
bootstrap();

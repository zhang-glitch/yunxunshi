# 云寻诗后端

NestJS + MongoDB，统一前缀 `/api/v1`，响应契约 `{code,message,data}`。

## 本地运行

```bash
cp .env.example .env
# 本地开发：BIND_HOST 留空（默认 0.0.0.0，真机预览可用局域网 IP 访问）
# 生产：BIND_HOST=127.0.0.1，由反向代理转发，避免公网直连绕过 HTTPS / 限流
docker compose up -d mongo
npm install
npm run build
npm run start:prod
```

`docker-compose.yml` 只起 MongoDB。搜索已改为 MongoDB 三级策略（作者精确 → 名篇池正文正则 → 全库标题 → 单字索引），**不依赖 Meilisearch**；`.env.example` 里 `MEILI_*` 保持注释即可。

## 数据

仓库**不含任何诗词数据**。`MONGO_URI` 指向一个本地 MongoDB；空库时前端会用内置示例渲染界面。要跑全库，请自备符合 [数据库设计.md](数据库设计.md) 结构的数据并导入，本仓库不提供数据或导入脚本。

运行时写入的集合：users / contributions / favorites / histories。

## 接口

- [接口文档.md](接口文档.md) —— 参数、示例与错误码
- [数据库设计.md](数据库设计.md) —— 集合结构与索引

## 配置要点

| 变量 | 用途 |
|---|---|
| `MONGO_URI` | MongoDB 连接串，库名自取 |
| `PORT` | 服务端口，默认 3000 |
| `BIND_HOST` | 监听地址，生产填 `127.0.0.1` |
| `ALLOWED_ORIGINS` | 浏览器跨域白名单，留空即拒绝跨域；切勿填 `*` |
| `AUTH_SECRET` | token 签名密钥；生产必须固定配置（`openssl rand -hex 32`），绝不入 Git |
| `WX_APPID` / `WX_APPSECRET` | 微信静默登录，可选；不配则沿用本机身份 |
| `TENCENT_MAP_KEY` | 众包地点地理编码，可选；不配则用内置城市中心坐标 |

安全提醒：`AUTH_SECRET`、微信密钥、地图 key 只放 `.env`（已被 Git 忽略），不要写进小程序前端或提交到仓库。

<p align="center">
  <img src="docs/screenshots/01-home.png" alt="云寻诗" width="280">
</p>

<h2 align="center">云寻诗 · 寻一句千年意境</h2>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/NestJS-E0234E?logo=nestjs&logoColor=white" alt="NestJS">
  <img src="https://img.shields.io/badge/MongoDB-47A248?logo=mongodb&logoColor=white" alt="MongoDB">
  <img src="https://img.shields.io/badge/WeChat-MP-07C160?logo=wechat&logoColor=white" alt="WeChat Mini Program">
  <img src="https://img.shields.io/badge/data-not%20included-orange.svg" alt="数据不在仓库内">
</p>

<p align="center">微信小程序原生前端 + NestJS 自建后端。查诗、学诗、以意寻诗，让读者一起补齐全网稀疏的译文与赏析。</p>

<p align="center">
  <img src="docs/screenshots/01-home.png" alt="今日一诗" width="150">
  <img src="docs/screenshots/07-detail.png" alt="诗词详情" width="150">
  <img src="docs/screenshots/02-category.png" alt="诗册" width="150">
  <img src="docs/screenshots/03-search.png" alt="寻句" width="150">
</p>

> 本仓库只公开**代码与界面**。诗词数据**不在仓库内、也不随仓库分发**；无数据时前端仍有内置示例可看界面，接全库需自备数据。

## 它是什么

面向学生与诗词爱好者的**查诗 + 学习 + 众包补齐**工具。一句残诗、一个意象、一个字，都能找回来。数据本身很稀疏（译文覆盖率约 1.5%），所以产品把「你来补齐」做成了核心闭环，而不是藏着一个残缺的详情页。

## 核心功能

- **今日一诗**：名篇池抽取，按本地日历日固定；逐字注音、朗读、复制分享。
- **诗册**：按朝代 / 体裁 / 诗人浏览，组合精筛，诗人弹层支持搜索与多选。
- **寻句**：单字可搜的全文检索，热门诗人与搜索历史。
- **详情**：原文 + 译文 + 赏析 + 注释 + 诗中地 + 诗人小传 + 意象标签 + 创作背景，长文按真实行宽折叠。
- **飞花令**：从当前诗挑有意义的实字起令，按字分页检索全库含字诗词。
- **诗中地**：真实 GCJ-02 坐标地图，搜索联想 → 飞行高亮 → 关联诗词列表。
- **我的**：微信头像署名、收藏、浏览记录、三类补充清单。
- **众包补齐**：复制提示词 → 粘贴 AI 回答 → 容错解析预览 → 强校验提交 → 点赞收藏，官方内容与 UGC 严格分离。
- **工程侧**：后端统一 `{code,message,data}` 契约，前端三级降级（自建后端 → 历史第三方 API → 本地示例兜底）。

完整清单见 [产品功能文档.md](产品功能文档.md)；全部页面截图见 [docs/功能截图.md](docs/功能截图.md)。

## 技术栈

| 端       | 技术                                                                    |
| -------- | ----------------------------------------------------------------------- |
| 小程序   | 原生 WXML / WXSS / JS，自定义 tabBar，base64 子集字体，微信同声传译插件 |
| 后端     | NestJS（TypeScript）+ Mongoose，统一前缀 `/api/v1`                      |
| 存储     | MongoDB；搜索走 MongoDB 三级策略，可选 Meilisearch 已弃用               |
| 数据脚本 | 数据由使用者自备，本仓库不含任何语料文件                                |

## 目录

```
.
├── miniprogram/          小程序前端（页面 / 服务 / 组件 / 资源）
├── backend/              NestJS 后端源码与配置
├── docs/screenshots/     9 张当前界面截图
├── docs/功能截图.md       全部功能页面截图索引
├── 产品功能文档.md        前端产品功能全清单
├── backend/接口文档.md    HTTP 接口参数与示例
├── backend/数据库设计.md  数据结构
├── 致谢.md                素材来源与许可说明
├── project.config.example.json  微信开发者工具项目配置模板
└── LICENSE               MIT（仅覆盖代码与文档）
```

## 本地运行

```bash
# 1. 后端：起 MongoDB，装依赖，编译启动
cd backend
cp .env.example .env          # 本地开发把 BIND_HOST 留空
docker compose up -d mongo
npm install
npm run build
npm run start:prod            # http://localhost:3000/api/v1

# 2. 小程序：先复制项目配置模板，再用微信开发者工具导入项目根目录
cp project.config.example.json project.config.json   # AppID 选「测试号」即可
```

**关于数据**：仓库不含诗词数据。无数据时 API 返回空列表，前端自动用代码内置的少量示例渲染界面，方便看 UI 与交互；若要跑全库，请自行准备符合 [数据库设计.md](backend/数据库设计.md) 结构的数据并导入 MongoDB。本仓库不提供、也不链接任何数据集。

**真机调试**：仅当手机需要访问本机后端时，把 `miniprogram/services/lan-ip.local.example.js` 复制为同目录的 `lan-ip.local.js`，填入电脑的局域网 IP。不配置也能正常编译（模拟器走 localhost，线上走生产域名）。

**本地私有文件**：`project.config.json`（工具会把你的真实 AppID 写回这里）与 `project.private.config.json` 均已 gitignore，不会进仓库；clone 后从 `project.config.example.json` 复制一份即可。`lan-ip.local.js` 同理。

生产域名、部署与鉴权配置见 `backend/README.md`；不要把 AppID、AppSecret、token 签名密钥写进前端或提交到 Git。

## 文档导航

- 想看「产品做了什么」→ [产品功能文档.md](产品功能文档.md)
- 想看「长什么样」→ [docs/功能截图.md](docs/功能截图.md)
- 想接 API → [backend/接口文档.md](backend/接口文档.md) 与 [backend/README.md](backend/README.md)
- 想看数据结构 → [backend/数据库设计.md](backend/数据库设计.md)
- 想看素材来源 → [致谢.md](致谢.md)
- 想看「从注册到上线的完整流程」→ [从0到上线-小程序开发实战参考.md](docs/从0到上线-小程序开发实战参考.md)

## 关于作者

**全栈追逐者・天天折腾 AI 的开发者**

📂 公开分享：普通人 AI 提效、开源项目、避坑实测

🌱 你能收获：各种 Skill / AI 工具 / 效率工作流

🌿 AI 时代，少造轮子，一起实打实提效！

<p align="center">
  <img src="docs/wechat-official-account.jpg" alt="公众号二维码：全栈追逐者-AI" width="240">
</p>

<p align="center">微信扫一扫二维码，关注我的公众号「全栈追逐者-AI」</p>

## 许可

代码与文档采用 [MIT License](LICENSE)。本仓库不包含诗词数据，界面截图仅作演示；字体与图片素材的来源见 [致谢.md](致谢.md)。

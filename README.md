# 微信 Bot 管理系统

基于 iLink 协议的微信机器人管理系统：扫码登录、AI 自动回复、人设管理、多会话管理、消息历史与 AI 记忆。

前端 React + Vite，后端 Node.js Express + PostgreSQL，可完全自建部署。

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [SELF_HOST_DEPLOY.md](./SELF_HOST_DEPLOY.md) | **部署教程**（Nginx + Node.js + PostgreSQL 从零搭建） |
| [AGENTS.md](./AGENTS.md) | 项目技术上下文 / 开发约定 / 踩坑经验（供 AI Agent 阅读） |
| [server/.env.example](./server/.env.example) | 后端环境变量模板（复制为 `server/.env` 后填写） |

## 目录结构

```
server/                后端（Node.js Express + PostgreSQL）
  index.js             后端入口：认证 / iLink 代理 / AI 调用 / 常驻监听
  init_schema.sql      数据库初始化脚本
  .env.example         环境变量模板
src/                   前端源码（React + Vite + TanStack Router）
  services/weixinBot.ts  iLink API 封装（二维码 / 轮询 / 收发消息）
  lib/api.ts             后端 API 客户端
  lib/reveal-engine.ts   消息解析与分片
  routes/                页面（首页扫码、登录、人设、管理后台）
  components/ui/         shadcn/ui 组件
```

## 架构

```
用户浏览器 → Nginx(443/80)
              ├── /api/*  → Node.js Express(3001) → PostgreSQL
              └── /*      → 前端静态文件(dist/)
                          ↓
                   iLink API（微信）
```

- `context_token` 是 iLink 消息关联核心，回复必须原样带上
- 扫码确认后返回的 `baseurl` 必须作为后续 API 域名（不能写死 `ilinkai.weixin.qq.com`）
- 单条消息上限约 2000 字符，长文本需分片发送

## 本地开发

```bash
# 前端
pnpm install
pnpm dev          # http://localhost:3015

# 后端（另开终端）
cd server
npm install
cp .env.example .env   # 填写数据库密码 / JWT_SECRET / AI 配置
npm start              # http://localhost:3001
```

数据库初始化：

```bash
psql -U weixin_bot -d weixin_bot -f server/init_schema.sql
```

完整部署步骤见 [SELF_HOST_DEPLOY.md](./SELF_HOST_DEPLOY.md)。

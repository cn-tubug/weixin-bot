# 微信 Bot 管理系统

基于 iLink 协议的微信机器人管理系统：扫码登录、AI 自动回复、人设/模型管理、多会话管理。

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [SELF_HOST_DEPLOY.md](./SELF_HOST_DEPLOY.md) | **自建部署教程**（Nginx + Node.js + PostgreSQL，不依赖 Meoo Cloud） |
| [DEPLOYMENT.md](./DEPLOYMENT.md) | Meoo Cloud 平台部署说明（Edge Function + Supabase） |
| [AGENTS.md](./AGENTS.md) | 项目技术上下文 / 开发约定 / 踩坑经验（供 AI Agent 阅读） |

## 目录结构

```
functions/          Meoo Edge Functions（weixin-bot 统一入口、bot-config）
server/             自建后端（Node.js Express + PostgreSQL）
  index.js          后端入口，实现与 Edge Function 等价的 REST API
  init_schema.sql   自建数据库初始化脚本
migrations/         Supabase 数据库迁移（Meoo 平台）
src/                前端源码（React + Vite + TanStack Router）
  services/weixinBot.ts  iLink API 封装
  lib/api.ts             后端 API 客户端
```

## 启动项目

```bash
pnpm install
pnpm dev
```

开发服务器端口：**3015**（`http://localhost:3015`）

## 开发约束

- **技术栈**：react + vite，不要更换框架或构建工具（如切换为 Angular / Svelte），否则导入时会被拒绝
- **不要删除以下文件**：`meoo-manifest.json`、`meoo-cloud-snapshot.json`（重新导入时需要；同名隐藏文件为平台兼容副本）

## 云服务（Supabase）

### 数据库

- `src/supabase/client.ts` — Supabase 客户端配置，**不要删除或重命名此文件**（平台靠它检测云服务状态）
- 修改数据库结构时，在 `migrations/` 目录下**新增** `.sql` 文件，不要修改或删除已有的 migration 文件
- 命名格式：`YYYYMMDD_HHmmss_name.sql`，name 为纯小写 snake_case（如 `20260605_120000_add_orders_table.sql`）
- 平台按文件名字典序执行，时间戳前缀保证顺序
- **必须使用幂等语法**：`CREATE TABLE IF NOT EXISTS`、`CREATE OR REPLACE FUNCTION`、`DROP ... IF EXISTS` + `CREATE`，因为导入时所有 migration 会重新执行
- SQL 内容为纯 DDL（CREATE / ALTER / DROP），整个文件作为一条语句执行

### Edge Functions

- 云函数放在 `functions/<函数名>/index.ts`
- 每个函数一个目录，入口必须是 `index.ts`
- 导入后平台会自动部署所有检测到的云函数

### 环境变量

- 系统变量（`SUPABASE_URL`、`SUPABASE_ANON_KEY` 等）导入后自动配置，无需手动管理
- 自定义环境变量（如第三方 API Key）导入后需要在平台上重新设置

## 导入回平台

1. 将项目打包为 ZIP（排除 `node_modules`、`.git`、`dist` 目录）
2. 在 Meoo 首页点击输入框的「+」→「导入项目」
3. 上传 ZIP → 平台自动验证 → 创建新项目
4. 点击「确认开启云服务」一键恢复数据库和云函数

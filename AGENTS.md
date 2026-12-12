# 项目技术上下文

## Architecture

- **后端 `server/index.js`**（Node.js Express + PostgreSQL）：唯一后端入口
  - 认证：`/api/auth/*`，bcrypt 密码哈希 + JWT（`Authorization: Bearer <token>`）
  - 业务：`/api/personas`、`/api/config`、`/api/bot/*`、`/api/memories`、`/api/admin/*`
  - 常驻监听：服务端定时 `get_updates` 拉消息 → 调 AI → `sendmessage` 回复，无需浏览器常开
- **前端服务层 `src/services/weixinBot.ts`**：封装所有 iLink API 调用，经后端代理转发避免 CORS
- **前端 API 客户端 `src/lib/api.ts`**：统一 `fetch`，token 存 localStorage，401 自动清 token
- **数据流**：浏览器 → `/api/*` → Express → PostgreSQL / iLink API / AI API

## Dependencies

- `express` / `pg` / `jsonwebtoken` / `bcryptjs` — 后端 Web 框架、数据库、认证
- `qrcode` — 前端本地生成二维码图片，iLink API 返回的图片格式不兼容时降级使用
- `@tanstack/react-router` + `router-plugin` — 文件式路由（`src/routes/`），改路由后需重新生成 `routeTree.gen.ts`

## 数据表（server/init_schema.sql）

| 表 | 用途 |
| --- | --- |
| `profiles` / `user_credentials` / `user_roles` | 用户、密码哈希、角色（admin/user） |
| `bot_personas` | 人设（system_prompt、is_active） |
| `bot_api_configs` | 每用户的 AI 接口配置（base_url / key / model / 温度） |
| `bot_bindings` | 持久化 bot_token / baseurl / 当前人设，重启免重复扫码 |
| `bot_memories` | AI 多轮记忆（最近 N 条作为上下文） |
| `bot_messages` | 收发消息历史 |

## 开发约定

- 数据库改动只在 `server/init_schema.sql` 里用幂等语法维护（`CREATE TABLE IF NOT EXISTS`、`CREATE INDEX IF NOT EXISTS`）
- 环境变量只从 `server/.env` 读取，禁止硬编码密钥；模板见 `server/.env.example`
- AI 接口按 OpenAI 兼容格式调用：base 以 `/v1` 结尾则拼 `/chat/completions`，否则拼 `/v1/chat/completions`

## Lessons

- tanstack/router-plugin 的 `^` 版本范围可能导致 router-core 版本不匹配，需锁定精确版本号
- iLink 协议的 `context_token` 是消息关联核心，回复时必须原样带上
- `X-WECHAT-UIN` 请求头每次随机生成 uint32 → base64，起防重放作用
- ❌ 长轮询游标用 useState 存储 → state 更新触发 useEffect 重跑形成死循环 → 改用 useRef 存储游标
- iLink API 返回的 `qrcode_img_content` 格式不一定是浏览器可渲染的图片，需用 qrcode 库本地生成兜底
- iLink 扫码确认后返回的 `baseurl` 是后续 API 调用的正确域名，不能用固定的 `ilinkai.weixin.qq.com`，否则 send_message 返回 200 但消息实际未送达
- 长轮询中读取 state（autoReply/selectedModel）会因闭包捕获旧值导致切换不生效，需同步到 ref
- iLink get_updates 可能返回已处理过的消息，需用 context_token 做 Set 去重
- iLink sendmessage 必须包含完整字段：`from_user_id: ""`（空字符串）、`client_id`（唯一UUID）、`message_type: 2`、`message_state: 2`、`base_info: { channel_version: "1.0.0" }`，缺少任一字段会导致 API 返回 200 但消息静默丢弃（参考 epiral/weixin-bot SDK）
- iLink 长文本需分片发送，单条消息上限约 2000 字符

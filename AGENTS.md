# 项目技术上下文

## Dependencies
- `@supabase/supabase-js` — Meoo Cloud 客户端，用于调用 Edge Function 和数据库操作

## Architecture
- **Edge Function `weixin-bot`**：统一入口，通过 `action` 参数路由不同操作（get_qrcode / poll_status / get_updates / send_message / chat_ai）
- **前端服务层 `src/services/weixinBot.ts`**：封装所有 iLink API 调用，通过 Edge Function 代理避免 CORS
- **数据流**：前端 → Edge Function → iLink API / Meoo AI API

## Dependencies
- `qrcode` — 前端本地生成二维码图片，iLink API 返回的图片格式不兼容时降级使用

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

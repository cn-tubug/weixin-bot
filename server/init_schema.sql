-- 微信 Bot 管理系统 - PostgreSQL 初始化脚本
-- 使用方法: psql -U weixin_bot -d weixin_bot -f init_schema.sql

-- 用户资料表
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY,
  username VARCHAR(100) UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 用户凭证表（密码存储）
CREATE TABLE IF NOT EXISTS user_credentials (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL
);

-- 用户角色表
CREATE TABLE IF NOT EXISTS user_roles (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  role VARCHAR(20) NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bot 人设表
CREATE TABLE IF NOT EXISTS bot_personas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  system_prompt TEXT NOT NULL,
  description TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- API 配置表
CREATE TABLE IF NOT EXISTS bot_api_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  api_base_url TEXT NOT NULL DEFAULT 'https://api.meoo.host',
  api_key TEXT NOT NULL DEFAULT '',
  model VARCHAR(100) NOT NULL DEFAULT 'gemini-3.5-flash-thinking-high',
  max_tokens INTEGER NOT NULL DEFAULT 2048,
  temperature NUMERIC(3,2) NOT NULL DEFAULT 0.70,
  is_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 索引
CREATE INDEX IF NOT EXISTS idx_personas_user_id ON bot_personas(user_id);
CREATE INDEX IF NOT EXISTS idx_personas_active ON bot_personas(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_api_configs_user_id ON bot_api_configs(user_id);

-- 机器人绑定表（每个用户持久保存 bot_token，刷新/重新登录自动恢复，无需重复扫码）
CREATE TABLE IF NOT EXISTS bot_bindings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bot_token TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  persona_name TEXT NOT NULL DEFAULT '',
  persona_prompt TEXT NOT NULL DEFAULT '',
  owner_wechat_id TEXT NOT NULL DEFAULT '',
  last_context_token TEXT NOT NULL DEFAULT '',
  listening BOOLEAN NOT NULL DEFAULT false,
  auto_reply BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- AI 记忆表（按用户持久化对话历史，供多轮上下文使用）
CREATE TABLE IF NOT EXISTS bot_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role VARCHAR(10) NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON bot_memories(user_id, created_at);

-- 消息历史表（服务端常驻监听时存储收发消息）
CREATE TABLE IF NOT EXISTS bot_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  direction VARCHAR(10) NOT NULL DEFAULT 'inbound',
  from_user_id TEXT NOT NULL DEFAULT '',
  to_user_id TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  context_token TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bot_messages_user ON bot_messages(user_id, created_at);

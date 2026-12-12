require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ===== 数据库连接 =====
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME || 'weixin_bot',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',
});

const JWT_SECRET = process.env.JWT_SECRET || 'change-me';
const PORT = parseInt(process.env.PORT || '3001');

// ===== 表结构初始化（启动时自动创建，无需手动执行 SQL） =====
async function ensureTables() {
  const sql = `
    CREATE TABLE IF NOT EXISTS bot_bindings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID UNIQUE NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      bot_token TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE bot_bindings ADD COLUMN IF NOT EXISTS persona_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE bot_bindings ADD COLUMN IF NOT EXISTS persona_prompt TEXT NOT NULL DEFAULT '';
    ALTER TABLE bot_bindings ADD COLUMN IF NOT EXISTS owner_wechat_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE bot_bindings ADD COLUMN IF NOT EXISTS last_context_token TEXT NOT NULL DEFAULT '';
    ALTER TABLE bot_bindings ADD COLUMN IF NOT EXISTS listening BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE bot_bindings ADD COLUMN IF NOT EXISTS auto_reply BOOLEAN NOT NULL DEFAULT false;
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
    CREATE TABLE IF NOT EXISTS bot_memories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      role VARCHAR(10) NOT NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_memories_user ON bot_memories(user_id, created_at);
  `;
  try {
    await pool.query(sql);
    console.log('[weixin-bot-server] 表结构就绪 (bot_bindings, bot_memories)');
  } catch (e) {
    console.error('[weixin-bot-server] 表初始化失败:', e.message);
  }
}

// ===== iLink 常量 =====
const ILINK_BASE = 'https://ilinkai.weixin.qq.com';
const CHANNEL_VERSION = '1.0.0';
const MAX_TEXT_CHUNK = 2000;

// ===== 工具函数 =====
function randomWechatUin() {
  const uin = crypto.randomInt(0, 4294967296);
  return Buffer.from(String(uin)).toString('base64');
}

function makeIlinkHeaders(botToken) {
  const headers = {
    'Content-Type': 'application/json',
    'AuthorizationType': 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
  };
  if (botToken) headers['Authorization'] = `Bearer ${botToken}`;
  return headers;
}

function generateClientId() {
  return `bot-${uuidv4().replace(/-/g, '').slice(0, 12)}`;
}

function chunkText(text, limit) {
  const chunks = [];
  for (let i = 0; i < text.length; i += limit) {
    chunks.push(text.slice(i, i + limit));
  }
  return chunks.length > 0 ? chunks : [''];
}

// 按换行拆分为多条消息发送（而非一次性发一大段）：
// - 空行 = 段落分隔，每个自然段独立成条
// - 段内每行独立成条（有换行就分开）
// - 列表行（- / 1. 等开头）合并为一条列表消息，避免刷屏
// - 普通短句（≤10字符）最多与上一行合并一次，其余独立
// - 单条不超过 limit 字符（超长行硬切）
function splitReplyIntoMessages(text, limit) {
  const MAX_BLOCK = 500;
  const isBullet = (l) => /^[-*•·>]\s|^\d+[.)]\s/.test(l);
  const paragraphs = text.split(/\n\s*\n/);
  const messages = [];

  for (const para of paragraphs) {
    const lines = para.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    let buf = '';
    let shortMerged = 0;
    for (const line of lines) {
      if (!buf) {
        buf = line;
        shortMerged = 0;
        continue;
      }
      const bullet = isBullet(line) && isBullet(buf);
      const shortLine = line.length <= 10 && shortMerged < 1 && !isBullet(line);
      if (buf.length + line.length + 1 <= MAX_BLOCK && (bullet || shortLine)) {
        buf += '\n' + line;
        if (!bullet) shortMerged++;
      } else {
        messages.push(buf);
        buf = line;
        shortMerged = 0;
      }
    }
    if (buf) messages.push(buf);
  }

  const out = [];
  for (const m of messages) {
    out.push(...(m.length > limit ? chunkText(m, limit) : [m]));
  }
  return out.length > 0 ? out : [text || ''];
}

// ===== 服务端常驻监听：AI 调用 / 消息存储 / 监听管理器 =====
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 按用户配置调用 AI（人设快照优先 + 记忆上下文），返回回复文本
async function callAIWithUserConfig(userId, messages, model) {
  let aiBase = process.env.DEFAULT_AI_BASE_URL || 'https://api.meoo.host';
  let apiKey = process.env.DEFAULT_AI_API_KEY || '';
  let useModel = model || process.env.DEFAULT_AI_MODEL || 'grok-4.3-low';
  let systemPrompt = '';

  try {
    const configResult = await pool.query('SELECT * FROM bot_api_configs WHERE user_id = $1 LIMIT 1', [userId]);
    if (configResult.rows.length > 0) {
      const config = configResult.rows[0];
      aiBase = config.api_base_url || aiBase;
      if (config.api_key) apiKey = config.api_key;
    }
    // 机器人绑定的人设快照优先
    const bindingResult = await pool.query(
      'SELECT persona_prompt FROM bot_bindings WHERE user_id = $1 AND persona_prompt != \'\' LIMIT 1',
      [userId]
    );
    if (bindingResult.rows.length > 0) {
      systemPrompt = bindingResult.rows[0].persona_prompt;
    } else {
      const personaResult = await pool.query(
        'SELECT system_prompt FROM bot_personas WHERE user_id = $1 AND is_active = true LIMIT 1',
        [userId]
      );
      if (personaResult.rows.length > 0) systemPrompt = personaResult.rows[0].system_prompt;
    }
  } catch (e) {
    console.warn('Failed to load user config:', e.message);
  }

  if (!apiKey) throw new Error('API Key 未配置');

  // 记忆上下文（最近 20 条，时间正序）
  let history = [];
  try {
    const hist = await pool.query(
      'SELECT role, content FROM (SELECT role, content, created_at FROM bot_memories WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20) t ORDER BY created_at ASC',
      [userId]
    );
    history = hist.rows;
  } catch (e) {
    console.warn('Failed to load memories:', e.message);
  }

  const finalMessages = [
    ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
    ...history,
    ...messages,
  ];

  const normalizedBase = aiBase.replace(/\/+$/, '');
  let chatPath;
  if (normalizedBase.includes('api.meoo.host')) chatPath = '/meoo-ai/compatible-mode/v1/chat/completions';
  else if (normalizedBase.endsWith('/v1')) chatPath = '/chat/completions';
  else chatPath = '/v1/chat/completions';

  const requestUrl = `${normalizedBase}${chatPath}`;
  console.info(`[chat] url=${requestUrl} model=${useModel}`);

  const resp = await fetch(requestUrl, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: useModel, messages: finalMessages, stream: false }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    console.error(`[chat] error: status=${resp.status} body=${text.slice(0, 500)}`);
    const err = new Error(`AI 调用失败: ${resp.status}`);
    err.status = resp.status;
    err.detail = text.slice(0, 300);
    throw err;
  }
  const data = await resp.json();
  return data.choices?.[0]?.message?.content || '';
}

async function saveMemory(userId, role, content) {
  try {
    await pool.query(
      'INSERT INTO bot_memories (user_id, role, content) VALUES ($1, $2, $3)',
      [userId, role, String(content).slice(0, 4000)]
    );
  } catch (e) {
    console.warn('Failed to save memory:', e.message);
  }
}

async function saveBotMessage(userId, direction, fromUserId, toUserId, content, contextToken) {
  try {
    await pool.query(
      'INSERT INTO bot_messages (user_id, direction, from_user_id, to_user_id, content, context_token) VALUES ($1,$2,$3,$4,$5,$6)',
      [userId, direction, fromUserId || '', toUserId || '', String(content).slice(0, 4000), contextToken || '']
    );
  } catch (e) {
    console.warn('Failed to save bot message:', e.message);
  }
}

// 发送微信消息（自动分条）
async function sendWechatMessage(botToken, baseUrl, toUserId, text, contextToken) {
  const apiBase = baseUrl || ILINK_BASE;
  const chunks = splitReplyIntoMessages(text, MAX_TEXT_CHUNK);
  for (const chunk of chunks) {
    const msg = {
      from_user_id: '',
      to_user_id: toUserId,
      client_id: generateClientId(),
      message_type: 2,
      message_state: 2,
      context_token: contextToken,
      item_list: [{ type: 1, text_item: { text: chunk } }],
    };
    const resp = await fetch(`${apiBase}/ilink/bot/sendmessage`, {
      method: 'POST',
      headers: makeIlinkHeaders(botToken),
      body: JSON.stringify({ msg, base_info: { channel_version: CHANNEL_VERSION } }),
    });
    if (!resp.ok) {
      const t = await resp.text();
      throw new Error(`发送消息失败: ${resp.status} ${t.slice(0, 200)}`);
    }
    if (chunks.length > 1) await sleep(400);
  }
}

// ===== 服务端常驻监听任务（PM2 守护，浏览器关闭仍持续运行） =====
const listeningWorkers = new Map();

async function startListening(userId, autoReply) {
  // 已在监听：仅更新自动回复开关
  if (listeningWorkers.has(userId)) {
    listeningWorkers.get(userId).autoReply = !!autoReply;
    await pool.query('UPDATE bot_bindings SET auto_reply=$1, listening=true WHERE user_id=$2', [!!autoReply, userId]);
    return { started: true };
  }

  const bind = await pool.query('SELECT bot_token FROM bot_bindings WHERE user_id=$1 AND bot_token != \'\' LIMIT 1', [userId]);
  if (bind.rows.length === 0) throw new Error('尚未绑定机器人，请先扫码绑定');

  await pool.query('UPDATE bot_bindings SET listening=true, auto_reply=$1 WHERE user_id=$2', [!!autoReply, userId]);

  const worker = {
    userId,
    autoReply: !!autoReply,
    pending: new Map(),
    processing: false,
    stopped: false,
    processedTokens: new Set(),
  };
  listeningWorkers.set(userId, worker);

  // 批量合并回复：AI 处理期间到达的消息并入下一批
  const processReplies = async () => {
    if (worker.processing) return;
    worker.processing = true;
    try {
      do {
        const batch = Array.from(worker.pending.values());
        worker.pending.clear();
        for (const item of batch) {
          try {
            const combined = item.texts.length > 1
              ? `用户连续发送了 ${item.texts.length} 条消息，请一次性回复全部：\n` +
                item.texts.map((t, i) => `[${i + 1}] ${t}`).join('\n')
              : item.texts[0];
            const reply = await callAIWithUserConfig(userId, [{ role: 'user', content: combined }]);
            for (const t of item.texts) await saveMemory(userId, 'user', t);
            await saveMemory(userId, 'assistant', reply);
            const b = await pool.query('SELECT bot_token, base_url FROM bot_bindings WHERE user_id=$1 LIMIT 1', [userId]);
            await sendWechatMessage(b.rows[0].bot_token, b.rows[0].base_url, item.from, reply, item.context_token);
            await saveBotMessage(userId, 'outbound', '', item.from, reply, item.context_token);
            console.log(`[listener] user=${userId} replied (${item.texts.length} msg merged)`);
          } catch (e) {
            console.error(`[listener] reply failed user=${userId}:`, e.message);
          }
        }
        if (worker.pending.size > 0) await sleep(2500);
      } while (worker.pending.size > 0);
    } finally {
      worker.processing = false;
    }
  };

  const enqueue = (fromUserId, text, contextToken) => {
    const existing = worker.pending.get(fromUserId);
    if (existing) {
      existing.texts.push(text);
      existing.context_token = contextToken || existing.context_token;
    } else {
      worker.pending.set(fromUserId, { from: fromUserId, context_token: contextToken || '', texts: [text] });
    }
    processReplies();
  };

  // 常驻轮询循环
  (async () => {
    let getUpdatesBuf = '';
    while (!worker.stopped) {
      try {
        const b = await pool.query('SELECT bot_token, base_url FROM bot_bindings WHERE user_id=$1 AND bot_token != \'\' LIMIT 1', [userId]);
        if (b.rows.length === 0) break;
        const { bot_token, base_url } = b.rows[0];
        const apiBase = base_url || ILINK_BASE;
        const resp = await fetch(`${apiBase}/ilink/bot/getupdates`, {
          method: 'POST',
          headers: makeIlinkHeaders(bot_token),
          body: JSON.stringify({ get_updates_buf: getUpdatesBuf, base_info: { channel_version: CHANNEL_VERSION } }),
        });
        if (!resp.ok) {
          await sleep(3000);
          continue;
        }
        const data = await resp.json();
        if (data.get_updates_buf) getUpdatesBuf = data.get_updates_buf;
        if (data.msgs && data.msgs.length > 0) {
          for (const msg of data.msgs) {
            if (msg.message_type !== 1) continue;
            if (worker.processedTokens.has(msg.context_token)) continue;
            worker.processedTokens.add(msg.context_token);
            if (worker.processedTokens.size > 500) {
              const first = worker.processedTokens.values().next().value;
              if (first !== undefined) worker.processedTokens.delete(first);
            }
            const text = msg.item_list?.[0]?.text_item?.text || '';
            // 记录用户微信 ID 与会话 token
            try {
              await pool.query(
                `UPDATE bot_bindings
                 SET owner_wechat_id = CASE WHEN owner_wechat_id = '' THEN $2::text ELSE owner_wechat_id END,
                     last_context_token = CASE WHEN $3::text != '' THEN $3::text ELSE last_context_token END,
                     updated_at = NOW()
                 WHERE user_id = $1`,
                [userId, msg.from_user_id, msg.context_token]
              );
            } catch (e) {
              console.warn('record wechat failed:', e.message);
            }
            await saveBotMessage(userId, 'inbound', msg.from_user_id, msg.to_user_id || '', text, msg.context_token);
            if (worker.autoReply && text) {
              enqueue(msg.from_user_id, text, msg.context_token);
            }
          }
        }
      } catch (e) {
        console.error(`[listener] user=${userId} poll error:`, e.message);
        await sleep(3000);
      }
    }
    listeningWorkers.delete(userId);
    try {
      await pool.query('UPDATE bot_bindings SET listening=false WHERE user_id=$1', [userId]);
    } catch (e) { /* 忽略 */ }
    console.log(`[listener] user=${userId} stopped`);
  })();

  return { started: true };
}

async function stopListening(userId) {
  const worker = listeningWorkers.get(userId);
  if (worker) worker.stopped = true;
  await pool.query('UPDATE bot_bindings SET listening=false, auto_reply=false WHERE user_id=$1', [userId]);
  return { stopped: true };
}

// 后端重启后恢复所有监听任务
async function resumeListeners() {
  try {
    const rows = await pool.query("SELECT user_id, auto_reply FROM bot_bindings WHERE listening=true AND bot_token != ''");
    for (const r of rows.rows) {
      try {
        await startListening(r.user_id, r.auto_reply);
        console.log(`[listener] resumed user=${r.user_id}`);
      } catch (e) {
        console.error(`[listener] resume failed user=${r.user_id}:`, e.message);
      }
    }
  } catch (e) {
    console.error('[listener] resume scan failed:', e.message);
  }
}

// ===== JWT 中间件 =====
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: '未登录' });
  }
  try {
    const token = authHeader.slice(7);
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    req.username = decoded.username;
    next();
  } catch {
    return res.status(401).json({ error: 'Token 无效或已过期' });
  }
}

function adminMiddleware(req, res, next) {
  authMiddleware(req, res, async () => {
    try {
      const result = await pool.query(
        'SELECT role FROM user_roles WHERE user_id = $1',
        [req.userId]
      );
      if (!result.rows.length || result.rows[0].role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
      }
      next();
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });
}

// ===== Auth 路由 =====
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: '用户名和密码不能为空' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: '密码至少6位' });
    }

    // 检查用户名是否已存在
    const existing = await pool.query(
      'SELECT id FROM profiles WHERE username = $1',
      [username]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: '用户名已存在' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = uuidv4();

    // 创建用户
    await pool.query(
      'INSERT INTO profiles (id, username) VALUES ($1, $2)',
      [userId, username]
    );

    // 存储密码（单独表或用 profiles 扩展，这里用简单方案）
    await pool.query(
      'CREATE TABLE IF NOT EXISTS user_credentials (user_id UUID PRIMARY KEY REFERENCES profiles(id), password_hash TEXT NOT NULL)'
    );
    await pool.query(
      'INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)',
      [userId, hashedPassword]
    );

    // 默认角色
    await pool.query(
      'INSERT INTO user_roles (user_id, role) VALUES ($1, $2)',
      [userId, 'user']
    );

    const token = jwt.sign({ userId, username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: userId, username, role: 'user' } });
  } catch (e) {
    console.error('Register error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: '用户名和密码不能为空' });
    }

    const userResult = await pool.query(
      'SELECT id, username FROM profiles WHERE username = $1',
      [username]
    );
    if (userResult.rows.length === 0) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const user = userResult.rows[0];

    // 确保 credentials 表存在
    await pool.query(
      'CREATE TABLE IF NOT EXISTS user_credentials (user_id UUID PRIMARY KEY REFERENCES profiles(id), password_hash TEXT NOT NULL)'
    );

    const credResult = await pool.query(
      'SELECT password_hash FROM user_credentials WHERE user_id = $1',
      [user.id]
    );
    if (credResult.rows.length === 0) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const valid = await bcrypt.compare(password, credResult.rows[0].password_hash);
    if (!valid) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    const roleResult = await pool.query(
      'SELECT role FROM user_roles WHERE user_id = $1',
      [user.id]
    );
    const role = roleResult.rows[0]?.role || 'user';

    const token = jwt.sign({ userId: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user.id, username: user.username, role } });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/auth/me', authMiddleware, async (req, res) => {
  try {
    const roleResult = await pool.query(
      'SELECT role FROM user_roles WHERE user_id = $1',
      [req.userId]
    );
    const role = roleResult.rows[0]?.role || 'user';
    res.json({ user: { id: req.userId, username: req.username, role } });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== iLink Bot 路由 =====
app.post('/api/bot/get_qrcode', async (req, res) => {
  try {
    const url = `${ILINK_BASE}/ilink/bot/get_bot_qrcode?bot_type=3`;
    const resp = await fetch(url, { headers: makeIlinkHeaders() });
    if (!resp.ok) {
      const text = await resp.text();
      return res.status(resp.status).json({ error: `获取二维码失败: ${resp.status}`, detail: text.slice(0, 300) });
    }
    const data = await resp.json();
    res.json({ qrcode: data.qrcode, qrcode_img_content: data.qrcode_img_content });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/bot/poll_status', async (req, res) => {
  try {
    const { qrcode } = req.body;
    if (!qrcode) return res.status(400).json({ error: '缺少 qrcode 参数' });

    const url = `${ILINK_BASE}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
    const resp = await fetch(url, {
      headers: { ...makeIlinkHeaders(), 'iLink-App-ClientVersion': '1' },
    });
    if (!resp.ok) {
      const text = await resp.text();
      return res.status(resp.status).json({ error: `轮询状态失败: ${resp.status}`, detail: text.slice(0, 300) });
    }
    const data = await resp.json();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/bot/get_updates', async (req, res) => {
  try {
    const { bot_token, get_updates_buf, base_url } = req.body;
    if (!bot_token) return res.status(400).json({ error: '缺少 bot_token 参数' });

    const apiBase = base_url || ILINK_BASE;
    const body = {
      get_updates_buf: get_updates_buf || '',
      base_info: { channel_version: CHANNEL_VERSION },
    };
    const resp = await fetch(`${apiBase}/ilink/bot/getupdates`, {
      method: 'POST',
      headers: makeIlinkHeaders(bot_token),
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text();
      return res.status(resp.status).json({ error: `收消息失败: ${resp.status}`, detail: text.slice(0, 300) });
    }
    const data = await resp.json();
    if (data.ret !== 0 && data.errcode === -14) {
      return res.status(401).json({ error: 'Session expired', errcode: -14, need_relogin: true });
    }
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/bot/send_message', async (req, res) => {
  try {
    const { bot_token, to_user_id, text, context_token, base_url } = req.body;
    if (!bot_token || !to_user_id || !text || !context_token) {
      return res.status(400).json({ error: '缺少必要参数' });
    }

    const apiBase = base_url || ILINK_BASE;
    const chunks = splitReplyIntoMessages(text, MAX_TEXT_CHUNK);
    const results = [];

    for (const chunk of chunks) {
      const msg = {
        from_user_id: '',
        to_user_id,
        client_id: generateClientId(),
        message_type: 2,
        message_state: 2,
        context_token,
        item_list: [{ type: 1, text_item: { text: chunk } }],
      };
      const reqBody = { msg, base_info: { channel_version: CHANNEL_VERSION } };

      const resp = await fetch(`${apiBase}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: makeIlinkHeaders(bot_token),
        body: JSON.stringify(reqBody),
      });

      const respText = await resp.text();
      if (!resp.ok) {
        return res.status(resp.status).json({ error: `发送消息失败: ${resp.status}`, detail: respText.slice(0, 300) });
      }
      try { results.push(JSON.parse(respText)); } catch { results.push({ raw: respText.slice(0, 500) }); }

      // 分条发送节奏控制，避免被 iLink 限流
      if (chunks.length > 1) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }

    res.json(results.length === 1 ? results[0] : { chunks: results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== AI 对话路由 =====
app.post('/api/bot/chat_ai', authMiddleware, async (req, res) => {
  try {
    const { messages, model, remember } = req.body;
    if (!messages || messages.length === 0) {
      return res.status(400).json({ error: '缺少 messages 参数' });
    }
    const reply = await callAIWithUserConfig(req.userId, messages, model);
    if (remember) {
      for (const m of messages) {
        const content = String(m.content || '').slice(0, 4000);
        if (!content) continue;
        await saveMemory(req.userId, m.role === 'assistant' ? 'assistant' : 'user', content);
      }
      if (reply) await saveMemory(req.userId, 'assistant', reply);
    }
    res.json({ reply });
  } catch (e) {
    console.error('[chat_ai] exception:', e);
    if (e.status) return res.status(e.status).json({ error: e.message, detail: e.detail });
    res.status(500).json({ error: e.message });
  }
});

// ===== 服务端常驻监听路由 =====
app.post('/api/bot/listen', authMiddleware, async (req, res) => {
  try {
    const { auto_reply } = req.body;
    const result = await startListening(req.userId, !!auto_reply);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/bot/unlisten', authMiddleware, async (req, res) => {
  try {
    const result = await stopListening(req.userId);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/bot/listen_status', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT listening, auto_reply FROM bot_bindings WHERE user_id=$1',
      [req.userId]
    );
    const row = result.rows[0] || { listening: false, auto_reply: false };
    const workerActive = listeningWorkers.has(req.userId);
    // 以数据库状态为准（停止监听时立即生效，不等待长轮询收尾）
    res.json({ listening: !!row.listening && workerActive, auto_reply: !!row.auto_reply, worker_active: workerActive });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/bot/messages', authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '50', 10) || 50, 200);
    const result = await pool.query(
      'SELECT id, direction, from_user_id, to_user_id, content, created_at FROM bot_messages WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2',
      [req.userId, limit]
    );
    res.json({ messages: result.rows.reverse() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== 人设管理路由 =====
app.get('/api/personas', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM bot_personas WHERE user_id = $1 ORDER BY created_at DESC',
      [req.userId]
    );
    res.json({ personas: result.rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/personas', authMiddleware, async (req, res) => {
  try {
    const { id, name, system_prompt, description } = req.body;
    if (!name || !system_prompt) {
      return res.status(400).json({ error: '名称和系统提示词不能为空' });
    }

    if (id) {
      const result = await pool.query(
        'UPDATE bot_personas SET name=$1, system_prompt=$2, description=$3, updated_at=NOW() WHERE id=$4 AND user_id=$5 RETURNING *',
        [name, system_prompt, description || '', id, req.userId]
      );
      if (result.rows.length === 0) return res.status(403).json({ error: '更新失败' });
      res.json({ persona: result.rows[0] });
    } else {
      const result = await pool.query(
        'INSERT INTO bot_personas (user_id, name, system_prompt, description, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [req.userId, name, system_prompt, description || '', false]
      );
      res.json({ persona: result.rows[0] });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/personas/:id', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM bot_personas WHERE id=$1 AND user_id=$2 RETURNING id',
      [req.params.id, req.userId]
    );
    if (result.rows.length === 0) return res.status(403).json({ error: '删除失败' });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/personas/:id/activate', authMiddleware, async (req, res) => {
  try {
    await pool.query('UPDATE bot_personas SET is_active=false WHERE user_id=$1', [req.userId]);
    if (req.params.id) {
      await pool.query('UPDATE bot_personas SET is_active=true WHERE id=$1 AND user_id=$2', [req.params.id, req.userId]);
      // 把激活人设快照同步到机器人绑定：人设跟着机器人走
      const p = await pool.query(
        'SELECT name, system_prompt FROM bot_personas WHERE id=$1 AND user_id=$2',
        [req.params.id, req.userId]
      );
      if (p.rows.length > 0) {
        await pool.query(
          `INSERT INTO bot_bindings (user_id, bot_token, base_url, persona_name, persona_prompt)
           VALUES ($1, '', '', $2, $3)
           ON CONFLICT (user_id) DO UPDATE SET persona_name=$2, persona_prompt=$3, updated_at=NOW()`,
          [req.userId, p.rows[0].name, p.rows[0].system_prompt]
        );
      }
    }
    // 切换人设时清空旧对话记忆，避免旧人设风格干扰新回复
    await pool.query('DELETE FROM bot_memories WHERE user_id=$1', [req.userId]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== API 配置路由 =====
app.get('/api/config', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM bot_api_configs WHERE user_id = $1 LIMIT 1',
      [req.userId]
    );
    res.json({ config: result.rows[0] || null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/config', authMiddleware, async (req, res) => {
  try {
    const { api_base_url, api_key, model, max_tokens, temperature } = req.body;
    const existing = await pool.query(
      'SELECT id FROM bot_api_configs WHERE user_id = $1',
      [req.userId]
    );

    const configData = {
      api_base_url: api_base_url || 'https://api.meoo.host',
      api_key: api_key || '',
      model: model || 'grok-4.3-low',
      max_tokens: max_tokens ?? 2048,
      temperature: temperature ?? 0.7,
    };

    if (existing.rows.length > 0) {
      const result = await pool.query(
        'UPDATE bot_api_configs SET api_base_url=$1, api_key=$2, model=$3, max_tokens=$4, temperature=$5, updated_at=NOW() WHERE user_id=$6 RETURNING *',
        [configData.api_base_url, configData.api_key, configData.model, configData.max_tokens, configData.temperature, req.userId]
      );
      res.json({ config: result.rows[0] });
    } else {
      const result = await pool.query(
        'INSERT INTO bot_api_configs (user_id, api_base_url, api_key, model, max_tokens, temperature) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
        [req.userId, configData.api_base_url, configData.api_key, configData.model, configData.max_tokens, configData.temperature]
      );
      res.json({ config: result.rows[0] });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== 管理员路由 =====
app.get('/api/admin/users', adminMiddleware, async (req, res) => {
  try {
    const users = await pool.query('SELECT id, username, created_at FROM profiles ORDER BY created_at DESC');
    const roles = await pool.query('SELECT user_id, role FROM user_roles');
    const roleMap = new Map(roles.rows.map(r => [r.user_id, r.role]));
    const result = users.rows.map(u => ({ ...u, role: roleMap.get(u.id) || 'user' }));
    res.json({ users: result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/set_role', adminMiddleware, async (req, res) => {
  try {
    const { target_user_id, role } = req.body;
    if (!target_user_id || !['admin', 'user'].includes(role)) {
      return res.status(400).json({ error: '参数无效' });
    }
    await pool.query('DELETE FROM user_roles WHERE user_id = $1', [target_user_id]);
    await pool.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [target_user_id, role]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/admin/configs', adminMiddleware, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT c.*, p.username 
      FROM bot_api_configs c 
      LEFT JOIN profiles p ON c.user_id = p.id 
      ORDER BY c.updated_at DESC
    `);
    res.json({ configs: result.rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/update_config', adminMiddleware, async (req, res) => {
  try {
    const { target_user_id, api_base_url, api_key, model, max_tokens, temperature } = req.body;
    if (!target_user_id) return res.status(400).json({ error: '缺少目标用户ID' });

    const existing = await pool.query('SELECT id FROM bot_api_configs WHERE user_id = $1', [target_user_id]);
    const configData = {
      api_base_url: api_base_url || 'https://api.meoo.host',
      api_key: api_key || '',
      model: model || 'grok-4.3-low',
      max_tokens: max_tokens ?? 2048,
      temperature: temperature ?? 0.7,
    };

    if (existing.rows.length > 0) {
      await pool.query(
        'UPDATE bot_api_configs SET api_base_url=$1, api_key=$2, model=$3, max_tokens=$4, temperature=$5, updated_at=NOW() WHERE user_id=$6',
        [configData.api_base_url, configData.api_key, configData.model, configData.max_tokens, configData.temperature, target_user_id]
      );
    } else {
      await pool.query(
        'INSERT INTO bot_api_configs (user_id, api_base_url, api_key, model, max_tokens, temperature) VALUES ($1, $2, $3, $4, $5, $6)',
        [target_user_id, configData.api_base_url, configData.api_key, configData.model, configData.max_tokens, configData.temperature]
      );
    }
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== Bot 绑定持久化路由（机器人跟着用户，刷新不丢） =====
app.post('/api/bot/bind', authMiddleware, async (req, res) => {
  try {
    const { bot_token, base_url } = req.body;
    if (!bot_token) return res.status(400).json({ error: '缺少 bot_token' });
    // 同步当前激活的人设快照，人设跟着机器人走
    const persona = await pool.query(
      'SELECT name, system_prompt FROM bot_personas WHERE user_id=$1 AND is_active=true LIMIT 1',
      [req.userId]
    );
    const pName = persona.rows[0]?.name || '';
    const pPrompt = persona.rows[0]?.system_prompt || '';
    const result = await pool.query(
      `INSERT INTO bot_bindings (user_id, bot_token, base_url, persona_name, persona_prompt) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET bot_token=$2, base_url=$3, persona_name=$4, persona_prompt=$5, updated_at=NOW() RETURNING id, bot_token, base_url, persona_name, updated_at`,
      [req.userId, bot_token, base_url || '', pName, pPrompt]
    );
    res.json({ binding: result.rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/bot/binding', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, bot_token, base_url, persona_name, updated_at FROM bot_bindings WHERE user_id=$1',
      [req.userId]
    );
    res.json({ binding: result.rows[0] || null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/bot/unbind', authMiddleware, async (req, res) => {
  try {
    await pool.query('DELETE FROM bot_bindings WHERE user_id=$1', [req.userId]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 记录用户的微信 ID 和会话 token（收到消息时调用），用于主动发送总结/通知
app.post('/api/bot/record_wechat', authMiddleware, async (req, res) => {
  try {
    const { from_user_id, context_token } = req.body;
    if (!from_user_id) return res.status(400).json({ error: '缺少 from_user_id' });
    await pool.query(
      `UPDATE bot_bindings
       SET owner_wechat_id = CASE WHEN owner_wechat_id = '' THEN $2::text ELSE owner_wechat_id END,
           last_context_token = CASE WHEN $3::text IS NOT NULL AND $3::text != '' THEN $3::text ELSE last_context_token END,
           updated_at = NOW()
       WHERE user_id = $1 AND bot_token != ''`,
      [req.userId, from_user_id, context_token || '']
    );
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== AI 记忆路由（多轮对话上下文持久化） =====
app.get('/api/memory', authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '50', 10) || 50, 200);
    const result = await pool.query(
      'SELECT id, role, content, created_at FROM bot_memories WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2',
      [req.userId, limit]
    );
    res.json({ memories: result.rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/memory', authMiddleware, async (req, res) => {
  try {
    await pool.query('DELETE FROM bot_memories WHERE user_id=$1', [req.userId]);
    res.json({ success: true, cleared: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 导出记忆：全量 JSON 文件下载
app.get('/api/memory/export', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT role, content, created_at FROM bot_memories WHERE user_id=$1 ORDER BY created_at ASC',
      [req.userId]
    );
    const payload = {
      exported_at: new Date().toISOString(),
      count: result.rows.length,
      memories: result.rows,
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ai-memory-${new Date().toISOString().slice(0, 10)}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// AI 总结记忆并发送到用户微信
app.post('/api/memory/summarize', authMiddleware, async (req, res) => {
  try {
    // 1. 加载记忆（最近 200 条，时间正序）
    const mem = await pool.query(
      'SELECT role, content FROM (SELECT role, content, created_at FROM bot_memories WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200) t ORDER BY created_at ASC',
      [req.userId]
    );
    if (mem.rows.length === 0) {
      return res.json({ summary: '暂无记忆可总结，先和 AI 聊聊天吧', sent_to_wechat: false });
    }

    // 2. 加载 AI 配置（用户自定义优先，否则用默认）
    let aiBase = process.env.DEFAULT_AI_BASE_URL || 'https://api.meoo.host';
    let apiKey = process.env.DEFAULT_AI_API_KEY || '';
    let useModel = process.env.DEFAULT_AI_MODEL || 'grok-4.3-low';
    try {
      const cfg = await pool.query(
        'SELECT api_base_url, api_key, model FROM bot_api_configs WHERE user_id=$1 LIMIT 1',
        [req.userId]
      );
      if (cfg.rows.length > 0) {
        if (cfg.rows[0].api_base_url) aiBase = cfg.rows[0].api_base_url;
        if (cfg.rows[0].api_key) apiKey = cfg.rows[0].api_key;
        if (cfg.rows[0].model) useModel = cfg.rows[0].model;
      }
    } catch (e) {
      console.warn('load cfg failed:', e.message);
    }
    if (!apiKey) return res.status(500).json({ error: 'API Key 未配置' });

    // 3. 调 AI 总结
    const transcript = mem.rows
      .map((m) => `[${m.role === 'user' ? '用户' : 'AI'}] ${m.content}`)
      .join('\n');
    const prompt =
      '请总结以下 AI 机器人对话记忆的要点，输出格式：\n' +
      '1. 用户重要信息（名字/喜好/生日等）\n' +
      '2. 主要话题\n' +
      '3. 待办或承诺事项\n' +
      '4. 对话风格\n' +
      '用简洁的中文要点式总结，150 字以内。\n\n对话记忆：\n' +
      transcript.slice(0, 8000);

    const normalizedBase = aiBase.replace(/\/+$/, '');
    let chatPath;
    if (normalizedBase.includes('api.meoo.host')) chatPath = '/meoo-ai/compatible-mode/v1/chat/completions';
    else if (normalizedBase.endsWith('/v1')) chatPath = '/chat/completions';
    else chatPath = '/v1/chat/completions';

    const resp = await fetch(`${normalizedBase}${chatPath}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: useModel, messages: [{ role: 'user', content: prompt }], stream: false }),
    });
    if (!resp.ok) {
      const text = await resp.text();
      console.error(`[memory/summarize] ai error: status=${resp.status} body=${text.slice(0, 300)}`);
      return res.status(resp.status).json({ error: `AI 总结失败: ${resp.status}`, detail: text.slice(0, 300) });
    }
    const data = await resp.json();
    const summary = data.choices?.[0]?.message?.content || '（AI 未返回总结内容）';

    // 4. 发送总结到用户微信（若已记录微信 ID 和会话 token）
    let sentToWechat = false;
    try {
      const binding = await pool.query(
        'SELECT bot_token, base_url, owner_wechat_id, last_context_token FROM bot_bindings WHERE user_id=$1 AND bot_token != \'\' LIMIT 1',
        [req.userId]
      );
      const b = binding.rows[0];
      if (b && b.owner_wechat_id && b.last_context_token) {
        const sendText = `📋 AI 记忆总结\n\n${summary}`;
        const chunks = splitReplyIntoMessages(sendText, MAX_TEXT_CHUNK);
        for (const chunk of chunks) {
          const msg = {
            from_user_id: '',
            to_user_id: b.owner_wechat_id,
            client_id: generateClientId(),
            message_type: 2,
            message_state: 2,
            context_token: b.last_context_token,
            item_list: [{ type: 1, text_item: { text: chunk } }],
          };
          const resp2 = await fetch(`${b.base_url || ILINK_BASE}/ilink/bot/sendmessage`, {
            method: 'POST',
            headers: makeIlinkHeaders(b.bot_token),
            body: JSON.stringify({ msg, base_info: { channel_version: CHANNEL_VERSION } }),
          });
          if (!resp2.ok) {
            console.warn('[memory/summarize] send failed:', resp2.status, (await resp2.text()).slice(0, 200));
            break;
          }
          await new Promise((r) => setTimeout(r, 400));
        }
        sentToWechat = true;
      }
    } catch (e) {
      console.warn('[memory/summarize] send to wechat failed:', e.message);
    }

    res.json({ summary, sent_to_wechat: sentToWechat });
  } catch (e) {
    console.error('[memory/summarize] exception:', e);
    res.status(500).json({ error: e.message });
  }
});

// ===== 健康检查 =====
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ===== 启动服务 =====
ensureTables().then(() => resumeListeners());
app.listen(PORT, () => {
  console.log(`[weixin-bot-server] Running on http://localhost:${PORT}`);
  console.log(`[weixin-bot-server] DB: ${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.DB_NAME}`);
});

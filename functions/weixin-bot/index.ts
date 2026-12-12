// 微信 iLink Bot API + Meoo AI 集成 Edge Function
// 参考: https://github.com/epiral/weixin-bot (Python SDK)
// 支持操作：get_qrcode / poll_status / get_updates / send_message / chat_ai

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const ILINK_BASE = 'https://ilinkai.weixin.qq.com';
const MEOO_AI_BASE = 'https://api.meoo.host';
const MEOO_AK = Deno.env.get('MEOO_PROJECT_API_KEY') || '';
const CHANNEL_VERSION = '1.0.0'; // 与 epiral/weixin-bot SDK 保持一致
const MAX_TEXT_CHUNK = 2000; // 单条消息最大字符数

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResp(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function randomWechatUin(): string {
  const uin = crypto.getRandomValues(new Uint32Array(1))[0];
  return btoa(String(uin));
}

function makeIlinkHeaders(botToken?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'AuthorizationType': 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
  };
  if (botToken) {
    headers['Authorization'] = `Bearer ${botToken}`;
  }
  return headers;
}

function buildBaseInfo() {
  return { channel_version: CHANNEL_VERSION };
}

// 生成唯一 client_id（每条消息必须唯一）
function generateClientId(): string {
  return `bot-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

// 长文本分片
function chunkText(text: string, limit: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += limit) {
    chunks.push(text.slice(i, i + limit));
  }
  return chunks.length > 0 ? chunks : [''];
}

async function handleGetQrcode() {
  const url = `${ILINK_BASE}/ilink/bot/get_bot_qrcode?bot_type=3`;
  const resp = await fetch(url, { headers: makeIlinkHeaders() });
  if (!resp.ok) {
    const text = await resp.text();
    return jsonResp({ error: `获取二维码失败: ${resp.status}`, detail: text.slice(0, 300) }, resp.status);
  }
  const data = await resp.json();
  return jsonResp({ qrcode: data.qrcode, qrcode_img_content: data.qrcode_img_content });
}

async function handlePollStatus(qrcode: string) {
  const url = `${ILINK_BASE}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  const resp = await fetch(url, {
    headers: {
      ...makeIlinkHeaders(),
      'iLink-App-ClientVersion': '1',
    },
  });
  if (!resp.ok) {
    const text = await resp.text();
    return jsonResp({ error: `轮询状态失败: ${resp.status}`, detail: text.slice(0, 300) }, resp.status);
  }
  const data = await resp.json();
  if (data.status === 'confirmed') {
    console.info(`[weixin-bot] poll confirmed keys=${Object.keys(data).join(',')} baseurl=${data.baseurl || 'MISSING'} bot_token_len=${(data.bot_token || '').length}`);
  }
  return jsonResp(data);
}

async function handleGetUpdates(botToken: string, getUpdatesBuf: string, baseUrl?: string) {
  const apiBase = baseUrl || ILINK_BASE;
  const body = {
    get_updates_buf: getUpdatesBuf || '',
    base_info: buildBaseInfo(),
  };
  const resp = await fetch(`${apiBase}/ilink/bot/getupdates`, {
    method: 'POST',
    headers: makeIlinkHeaders(botToken),
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    return jsonResp({ error: `收消息失败: ${resp.status}`, detail: text.slice(0, 300) }, resp.status);
  }
  const data = await resp.json();
  // 检查 session 过期
  if (data.ret !== 0 && data.errcode === -14) {
    return jsonResp({ error: 'Session expired', errcode: -14, need_relogin: true }, 401);
  }
  return jsonResp(data);
}

async function handleSendMessage(
  botToken: string,
  toUserId: string,
  text: string,
  contextToken: string,
  baseUrl?: string
) {
  const apiBase = baseUrl || ILINK_BASE;

  // 长文本分片发送
  const chunks = chunkText(text, MAX_TEXT_CHUNK);
  const results: unknown[] = [];

  for (const chunk of chunks) {
    // 关键：严格按照 epiral/weixin-bot SDK 的格式构造请求体
    const msg = {
      from_user_id: '',           // 必须显式传空字符串
      to_user_id: toUserId,
      client_id: generateClientId(), // 每条消息唯一 ID
      message_type: 2,            // BOT 消息
      message_state: 2,           // FINISH 状态
      context_token: contextToken,
      item_list: [{ type: 1, text_item: { text: chunk } }],
    };

    const reqBody = {
      msg,
      base_info: buildBaseInfo(),
    };

    console.info(`[weixin-bot] send_message base=${apiBase} to=${toUserId} clientId=${msg.client_id} ctxToken_len=${contextToken.length} chunkLen=${chunk.length}`);

    const resp = await fetch(`${apiBase}/ilink/bot/sendmessage`, {
      method: 'POST',
      headers: makeIlinkHeaders(botToken),
      body: JSON.stringify(reqBody),
    });

    const respText = await resp.text();
    console.info(`[weixin-bot] send_message response status=${resp.status} body=${respText.slice(0, 300)}`);

    if (!resp.ok) {
      return jsonResp({ error: `发送消息失败: ${resp.status}`, detail: respText.slice(0, 300) }, resp.status);
    }

    try {
      results.push(JSON.parse(respText));
    } catch {
      results.push({ raw: respText.slice(0, 500) });
    }
  }

  return jsonResp(results.length === 1 ? results[0] : { chunks: results });
}

// 获取用户的 AI 配置和人设
async function getUserAiConfig(userId: string) {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  // 获取 API 配置
  const { data: apiConfig } = await supabase
    .from('bot_api_configs')
    .select('*')
    .eq('user_id', userId)
    .eq('is_active', true)
    .maybeSingle();

  // 获取激活的人设
  const { data: persona } = await supabase
    .from('bot_personas')
    .select('system_prompt, name')
    .eq('user_id', userId)
    .eq('is_active', true)
    .maybeSingle();

  return { apiConfig, persona };
}

async function handleChatAI(
  messages: Array<{ role: string; content: string }>,
  model: string,
  userId?: string,
) {
  // 尝试从数据库获取用户自定义配置
  let aiBase = MEOO_AI_BASE;
  let apiKey = MEOO_AK;
  let useModel = model || 'gemini-3.5-flash-thinking-high';
  let systemPrompt = '';

  if (userId) {
    try {
      const config = await getUserAiConfig(userId);
      if (config.apiConfig) {
        aiBase = config.apiConfig.api_base_url || aiBase;
        if (config.apiConfig.api_key) apiKey = config.apiConfig.api_key;
        // 用户配置的模型仅作为默认值，前端显式选择的模型优先
        // useModel 已由前端传入，此处不覆盖
      }
      if (config.persona?.system_prompt) {
        systemPrompt = config.persona.system_prompt;
      }
    } catch (e) {
      console.warn(`[weixin-bot] failed to load user config: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (!apiKey) {
    return jsonResp({ error: 'API Key 未配置' }, 500);
  }

  // 如果有人设，在消息前面插入 system prompt
  const finalMessages = systemPrompt
    ? [{ role: 'system', content: systemPrompt }, ...messages]
    : messages;

  // Meoo 官方 API 用特殊路径，第三方 API 用标准 OpenAI 兼容路径
  const isMeooApi = aiBase === MEOO_AI_BASE;
  let chatPath: string;
  if (isMeooApi) {
    chatPath = '/meoo-ai/compatible-mode/v1/chat/completions';
  } else {
    // 避免路径重复：如果用户配置的 URL 已包含 /v1，则只追加 /chat/completions
    const normalizedBase = aiBase.replace(/\/+$/, '');
    if (normalizedBase.endsWith('/v1')) {
      chatPath = '/chat/completions';
    } else {
      chatPath = '/v1/chat/completions';
    }
  }
  const requestUrl = `${aiBase.replace(/\/+$/, '')}${chatPath}`;
  console.info(`[weixin-bot] AI request: url=${requestUrl} model=${useModel}`);
  const resp = await fetch(requestUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: useModel, messages: finalMessages, stream: false }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    console.error(`[weixin-bot] AI error: status=${resp.status} body=${text.slice(0, 500)}`);
    return jsonResp({ error: `AI 调用失败: ${resp.status}`, detail: text.slice(0, 300) }, resp.status);
  }
  const data = await resp.json();
  const reply = data.choices?.[0]?.message?.content || '';
  return jsonResp({ reply });
}

Deno.serve(async (req) => {
  const functionName = 'weixin-bot';
  const requestId = crypto.randomUUID().slice(0, 8);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const action = body.action as string;

    console.info(`[${functionName}] request ${requestId} action=${action}`);

    switch (action) {
      case 'get_qrcode':
        return await handleGetQrcode();

      case 'poll_status': {
        const qrcode = body.qrcode as string;
        if (!qrcode) return jsonResp({ error: '缺少 qrcode 参数' }, 400);
        return await handlePollStatus(qrcode);
      }

      case 'get_updates': {
        const botToken = body.bot_token as string;
        if (!botToken) return jsonResp({ error: '缺少 bot_token 参数' }, 400);
        return await handleGetUpdates(botToken, (body.get_updates_buf as string) || '', body.base_url as string | undefined);
      }

      case 'send_message': {
        const { bot_token, to_user_id, text, context_token, base_url } = body;
        if (!bot_token || !to_user_id || !text || !context_token) {
          return jsonResp({ error: '缺少必要参数' }, 400);
        }
        return await handleSendMessage(bot_token, to_user_id, text, context_token, base_url as string | undefined);
      }

      case 'chat_ai': {
        const messages = body.messages as Array<{ role: string; content: string }>;
        const model = (body.model as string) || 'gemini-3.5-flash-thinking-high';
        // 从 JWT 中获取用户 ID 以加载用户自定义配置
        let chatUserId = body.user_id as string | undefined;
        if (!chatUserId) {
          const authHeader = req.headers.get('Authorization') || '';
          console.info(`[weixin-bot] chat_ai authHeader present: ${!!authHeader}`);
          if (authHeader) {
            const supabase = createClient(
              Deno.env.get('SUPABASE_URL')!,
              Deno.env.get('SUPABASE_ANON_KEY')!,
              { global: { headers: { Authorization: authHeader } } },
            );
            const { data: { user: jwtUser }, error: authError } = await supabase.auth.getUser();
            if (authError) {
              console.error(`[weixin-bot] JWT auth error: ${authError.message}`);
            }
            chatUserId = jwtUser?.id;
            console.info(`[weixin-bot] chat_ai resolved userId: ${chatUserId || 'null'}`);
          }
        }
        if (!messages || messages.length === 0) {
          return jsonResp({ error: '缺少 messages 参数' }, 400);
        }
        return await handleChatAI(messages, model, chatUserId);
      }

      default:
        return jsonResp({ error: `未知操作: ${action}` }, 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${functionName}] failed ${requestId}: ${message}`);
    return jsonResp({ error: message }, 500);
  }
});

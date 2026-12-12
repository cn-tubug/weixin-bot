/**
 * 自建后端 API 客户端
 * 统一请求 Node.js Express 后端（token 存 localStorage，401 自动登出）
 */

const API_BASE = import.meta.env.VITE_API_BASE || '/api';

function getToken(): string | null {
  return localStorage.getItem('token');
}

export function setToken(token: string) {
  localStorage.setItem('token', token);
}

export function clearToken() {
  localStorage.removeItem('token');
}

export function isLoggedIn(): boolean {
  return !!getToken();
}

async function request<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };
  const token = getToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `请求失败: ${resp.status}`);
  }
  return data as T;
}

// ===== Auth =====
export async function login(username: string, password: string) {
  const data = await request<{ token: string; user: { id: string; username: string; role: string } }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  setToken(data.token);
  return data;
}

export async function register(username: string, password: string) {
  const data = await request<{ token: string; user: { id: string; username: string; role: string } }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  setToken(data.token);
  return data;
}

export async function getMe() {
  return request<{ user: { id: string; username: string; role: string } }>('/auth/me');
}

export function logout() {
  clearToken();
}

// ===== Bot =====
export async function botGetQrcode() {
  return request<{ qrcode: string; qrcode_img_content: string }>('/bot/get_qrcode', { method: 'POST' });
}

export async function botPollStatus(qrcode: string) {
  return request<{ status: string; bot_token?: string; baseurl?: string }>('/bot/poll_status', {
    method: 'POST',
    body: JSON.stringify({ qrcode }),
  });
}

export async function botGetUpdates(botToken: string, getUpdatesBuf: string, baseUrl?: string) {
  return request<{
    ret: number;
    msgs: Array<{
      from_user_id: string;
      to_user_id: string;
      message_type: number;
      message_state: number;
      context_token: string;
      item_list: Array<{ type: number; text_item?: { text: string } }>;
    }>;
    get_updates_buf: string;
    longpolling_timeout_ms: number;
  }>('/bot/get_updates', {
    method: 'POST',
    body: JSON.stringify({ bot_token: botToken, get_updates_buf: getUpdatesBuf, ...(baseUrl ? { base_url: baseUrl } : {}) }),
  });
}

export async function botSendMessage(
  botToken: string,
  toUserId: string,
  text: string,
  contextToken: string,
  baseUrl?: string
) {
  return request('/bot/send_message', {
    method: 'POST',
    body: JSON.stringify({
      bot_token: botToken,
      to_user_id: toUserId,
      text,
      context_token: contextToken,
      ...(baseUrl ? { base_url: baseUrl } : {}),
    }),
  });
}

export async function botChatAI(
  messages: Array<{ role: string; content: string }>,
  model = 'grok-4.3-low',
  remember = false
) {
  return request<{ reply: string }>('/bot/chat_ai', {
    method: 'POST',
    body: JSON.stringify({ messages, model, remember }),
  });
}

// ===== Bot 绑定持久化 =====
export async function bindBot(botToken: string, baseUrl?: string) {
  return request<{ binding: { bot_token: string; base_url: string; updated_at: string } }>('/bot/bind', {
    method: 'POST',
    body: JSON.stringify({ bot_token: botToken, base_url: baseUrl || '' }),
  });
}

export async function getBotBinding() {
  return request<{ binding: { id: string; bot_token: string; base_url: string; persona_name: string; updated_at: string } | null }>('/bot/binding');
}

export async function exportMemories(): Promise<Blob> {
  const token = getToken();
  const resp = await fetch(`${API_BASE}/memory/export`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error(`导出失败: ${resp.status}`);
  return resp.blob();
}

export async function summarizeMemories() {
  return request<{ summary: string; sent_to_wechat: boolean }>('/memory/summarize', { method: 'POST' });
}

export async function unbindBot() {
  return request('/bot/unbind', { method: 'POST' });
}

export async function recordWechat(fromUserId: string, contextToken?: string) {
  return request('/bot/record_wechat', {
    method: 'POST',
    body: JSON.stringify({ from_user_id: fromUserId, context_token: contextToken || '' }),
  });
}

// ===== 服务端常驻监听（浏览器关闭仍持续运行） =====
export async function startListening(autoReply: boolean) {
  return request<{ started: boolean }>('/bot/listen', {
    method: 'POST',
    body: JSON.stringify({ auto_reply: autoReply }),
  });
}

export async function stopListening() {
  return request<{ stopped: boolean }>('/bot/unlisten', { method: 'POST' });
}

export async function getListenStatus() {
  return request<{ listening: boolean; auto_reply: boolean; worker_active: boolean }>('/bot/listen_status');
}

export async function getBotMessages(limit = 50) {
  return request<{ messages: Array<{ id: string; direction: 'inbound' | 'outbound'; from_user_id: string; to_user_id: string; content: string; created_at: string }> }>(`/bot/messages?limit=${limit}`);
}

// ===== AI 记忆 =====
export async function getMemories(limit = 50) {
  return request<{ memories: Array<{ id: string; role: string; content: string; created_at: string }> }>(`/memory?limit=${limit}`);
}

export async function clearMemories() {
  return request<{ success: boolean }>('/memory', { method: 'DELETE' });
}

// ===== Persona =====
export async function getPersonas() {
  return request<{ personas: Array<{ id: string; name: string; system_prompt: string; description: string; is_active: boolean; created_at: string }> }>('/personas');
}

export async function savePersona(data: { id?: string; name: string; system_prompt: string; description?: string }) {
  return request('/personas', { method: 'POST', body: JSON.stringify(data) });
}

export async function deletePersona(id: string) {
  return request(`/personas/${id}`, { method: 'DELETE' });
}

export async function setActivePersona(id: string) {
  return request(`/personas/${id}/activate`, { method: 'POST' });
}

// ===== API Config =====
export async function getMyApiConfig() {
  return request<{ config: { api_base_url: string; api_key: string; model: string; max_tokens: number; temperature: number } | null }>('/config');
}

export async function saveMyApiConfig(data: { api_base_url: string; api_key: string; model: string; max_tokens: number; temperature: number }) {
  return request('/config', { method: 'POST', body: JSON.stringify(data) });
}

// ===== Admin =====
export async function adminGetUsers() {
  return request<{ users: Array<{ id: string; username: string; role: string; created_at: string }> }>('/admin/users');
}

export async function adminSetRole(userId: string, role: string) {
  return request('/admin/set_role', { method: 'POST', body: JSON.stringify({ target_user_id: userId, role }) });
}

export async function adminGetAllConfigs() {
  return request<{ configs: Array<{ id: string; user_id: string; api_base_url: string; api_key: string; model: string; max_tokens: number; temperature: number; profiles?: { username: string } }> }>('/admin/configs');
}

export async function adminUpdateUserConfig(userId: string, data: { api_base_url: string; api_key: string; model: string; max_tokens: number; temperature: number }) {
  return request('/admin/update_config', { method: 'POST', body: JSON.stringify({ target_user_id: userId, ...data }) });
}

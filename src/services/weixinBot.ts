/**
 * 微信 Bot 服务层
 * 通过自建 Node.js 后端 API 代理 iLink 请求
 */
import {
  botGetQrcode,
  botPollStatus,
  botGetUpdates,
  botSendMessage,
  botChatAI,
} from '@/lib/api';

export async function getQrcode() {
  return botGetQrcode();
}

export async function pollQrcodeStatus(qrcode: string) {
  return botPollStatus(qrcode);
}

export async function getUpdates(botToken: string, getUpdatesBuf: string, baseUrl?: string) {
  return botGetUpdates(botToken, getUpdatesBuf, baseUrl);
}

export async function sendMessage(
  botToken: string,
  toUserId: string,
  text: string,
  contextToken: string,
  baseUrl?: string
) {
  return botSendMessage(botToken, toUserId, text, contextToken, baseUrl);
}

export async function chatAI(
  messages: Array<{ role: string; content: string }>,
  model = 'grok-4.3-low',
  remember = false
) {
  return botChatAI(messages, model, remember);
}

export interface WeixinMessage {
  from_user_id: string;
  to_user_id: string;
  message_type: number;
  message_state: number;
  context_token: string;
  item_list: Array<{
    type: number;
    text_item?: { text: string };
  }>;
}

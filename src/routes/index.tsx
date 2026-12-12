import { useState, useEffect, useRef, useCallback } from 'react';
import { createFileRoute, useNavigate, Link } from '@tanstack/react-router';
import QRCode from 'qrcode';
import {
  QrCode,
  MessageSquare,
  Bot,
  Send,
  RefreshCw,
  Shield,
  Zap,
  Terminal,
  ChevronRight,
  Loader2,
  CheckCircle2,
  XCircle,
  Wifi,
  WifiOff,
  Sparkles,
  LogOut,
  User,
  Trash2,
  BrainCircuit,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  getQrcode,
  pollQrcodeStatus,
  chatAI,
} from '@/services/weixinBot';
import { getMe, getMyApiConfig, getBotBinding, bindBot, clearMemories, summarizeMemories, startListening, stopListening, getListenStatus, getBotMessages, logout, isLoggedIn } from '@/lib/api';
import { genId } from '@/lib/utils';

export const Route = createFileRoute('/')({
  component: WeixinBotDashboard,
});

type BotStatus = 'idle' | 'fetching_qr' | 'waiting_scan' | 'connected' | 'error';

interface BotMessageItem {
  id: string;
  direction: 'inbound' | 'outbound';
  from_user_id: string;
  to_user_id: string;
  content: string;
  created_at: string;
}

interface LogEntry {
  id: string;
  time: string;
  type: 'info' | 'success' | 'error' | 'message';
  content: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

function WeixinBotDashboard() {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] = useState<{ id: string; username: string; role: string } | null>(null);
  const [userApiConfig, setUserApiConfig] = useState<{ api_base_url: string; model: string; max_tokens: number; temperature: number } | null>(null);
  const [botPersonaName, setBotPersonaName] = useState('');

  useEffect(() => {
    if (!isLoggedIn()) { navigate({ to: '/login' }); return; }
    getMe().then(({ user }) => {
      setCurrentUser(user);
    }).catch(() => {
      navigate({ to: '/login' });
    });
    getMyApiConfig().then(({ config }) => {
      if (config) {
        setUserApiConfig(config);
        if (config.model) setSelectedModel(config.model);
      }
    }).catch(() => { /* 静默 */ });
  }, [navigate]);

  const handleLogout = () => {
    logout();
    navigate({ to: '/login' });
  };

  const [status, setStatus] = useState<BotStatus>('idle');
  const [qrImage, setQrImage] = useState<string>('');
  const [qrcodeId, setQrcodeId] = useState<string>('');
  const [botToken, setBotToken] = useState<string>('');
  const [botBaseUrl, setBotBaseUrl] = useState<string>('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [messages, setMessages] = useState<BotMessageItem[]>([]);
  const [serverListening, setServerListening] = useState(false);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [selectedModel, setSelectedModel] = useState('grok-4.3-low');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [isChatting, setIsChatting] = useState(false);
  const [autoReply, setAutoReply] = useState(false);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const seenMsgIdsRef = useRef(new Set<string>());
  const logsEndRef = useRef<HTMLDivElement>(null);

  const addLog = useCallback((type: LogEntry['type'], content: string) => {
    setLogs((prev) => [
      ...prev.slice(-99),
      {
        id: genId().slice(0, 8),
        time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        type,
        content,
      },
    ]);
  }, []);

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  // 恢复上次绑定的 Bot（机器人跟着用户，刷新/重新登录无需重新扫码）
  useEffect(() => {
    if (!isLoggedIn()) return;
    getBotBinding().then(({ binding }) => {
      if (binding?.bot_token) {
        setBotToken(binding.bot_token);
        if (binding.base_url) setBotBaseUrl(binding.base_url);
        setBotPersonaName(binding.persona_name || '');
        setStatus('connected');
        addLog('success', `已自动恢复上次绑定的 Bot 连接${binding.persona_name ? `（人设: ${binding.persona_name}）` : ''}`);
      }
    }).catch(() => { /* 静默 */ });
    // 恢复服务端监听状态（监听任务在服务端常驻，页面刷新不中断）
    getListenStatus().then((s) => {
      setServerListening(s.listening);
      setAutoReply(s.auto_reply);
      if (s.listening) {
        addLog('success', s.worker_active ? '服务端监听任务运行中' : '已恢复监听状态（服务端任务重启中）');
      }
    }).catch(() => { /* 静默 */ });
  }, [addLog]);

  // QR 码轮询
  useEffect(() => {
    if (status === 'waiting_scan' && qrcodeId) {
      pollRef.current = setInterval(async () => {
        try {
          const data = await pollQrcodeStatus(qrcodeId);
          if (data.status === 'confirmed' && data.bot_token) {
            setBotToken(data.bot_token);
            if (data.baseurl) setBotBaseUrl(data.baseurl);
            setStatus('connected');
            addLog('success', `扫码成功，Bot 已连接${data.baseurl ? ` (baseurl: ${data.baseurl})` : ''}`);
            if (pollRef.current) clearInterval(pollRef.current);
            // 持久化绑定：下次访问自动恢复，无需重复扫码
            try {
              await bindBot(data.bot_token, data.baseurl || '');
              addLog('success', '绑定已保存，刷新页面自动恢复连接');
            } catch (e) {
              addLog('error', `绑定保存失败: ${e instanceof Error ? e.message : String(e)}`);
            }
          } else if (data.status === 'expired') {
            setStatus('idle');
            addLog('error', '二维码已过期，请重新获取');
            if (pollRef.current) clearInterval(pollRef.current);
          }
        } catch {
          // 静默处理轮询错误
        }
      }, 2000);
    }
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [status, qrcodeId, addLog]);

  // 消息监控：轮询服务端消息历史（服务端常驻监听任务写入，浏览器关闭不影响）
  useEffect(() => {
    if (status !== 'connected' || !serverListening) return;
    const load = async () => {
      try {
        const { messages: msgs } = await getBotMessages(50);
        setMessages(msgs);
        for (const m of msgs) {
          if (seenMsgIdsRef.current.has(m.id)) continue;
          seenMsgIdsRef.current.add(m.id);
          if (seenMsgIdsRef.current.size > 500) {
            const first = seenMsgIdsRef.current.values().next().value;
            if (first !== undefined) seenMsgIdsRef.current.delete(first);
          }
          if (m.direction === 'inbound') {
            addLog('message', `收到: ${m.from_user_id} → ${m.content.slice(0, 50)}`);
          } else {
            addLog('success', `AI 回复已发送: ${m.content.slice(0, 50)}`);
          }
        }
      } catch { /* 静默 */ }
    };
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [status, serverListening, addLog]);

  // 服务端监听开关：开启后由后端常驻运行，浏览器关闭/刷新都不中断
  const handleListenToggle = async () => {
    try {
      if (serverListening) {
        await stopListening();
        setServerListening(false);
        setAutoReply(false);
        addLog('info', '已停止服务端监听');
      } else {
        if (!botToken) {
          addLog('error', '请先扫码绑定机器人');
          return;
        }
        await startListening(autoReply);
        setServerListening(true);
        addLog('success', autoReply
          ? '✅ 服务端监听已开启（AI 自动回复开启），浏览器关闭后仍持续运行'
          : '✅ 服务端监听已开启，浏览器关闭后仍持续运行');
      }
    } catch (e) {
      addLog('error', `监听操作失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleAutoReplyChange = async (v: boolean) => {
    setAutoReply(v);
    try {
      if (serverListening) {
        await startListening(v); // 服务端实时更新自动回复开关
      }
      addLog('info', v ? 'AI 自动回复已开启' : 'AI 自动回复已关闭');
    } catch (e) {
      addLog('error', `更新自动回复失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleGetQrcode = async () => {
    setStatus('fetching_qr');
    addLog('info', '正在获取登录二维码...');
    try {
      const data = await getQrcode();
      addLog('info', `API 返回: qrcode=${data.qrcode?.slice(0, 20)}..., img_content长度=${(data.qrcode_img_content || '').length}`);
      setQrcodeId(data.qrcode);

      let imgSrc = data.qrcode_img_content || '';
      if (imgSrc) {
        if (!imgSrc.startsWith('data:') && !imgSrc.startsWith('http') && !imgSrc.startsWith('<')) {
          imgSrc = `data:image/png;base64,${imgSrc}`;
        }
      }
      if (!imgSrc || imgSrc.startsWith('<') || imgSrc.length < 100) {
        addLog('info', 'API 图片格式不兼容，使用本地生成二维码');
        const qrContent = data.qrcode_img_content || data.qrcode || '';
        if (qrContent) {
          imgSrc = await QRCode.toDataURL(qrContent, { width: 384, margin: 2, color: { dark: '#000000', light: '#ffffff' } });
          addLog('success', '二维码已通过本地库生成');
        } else {
          addLog('error', 'API 未返回有效的二维码内容');
          setStatus('error');
          return;
        }
      }

      setQrImage(imgSrc);
      setStatus('waiting_scan');
      addLog('success', '二维码已就绪，请使用微信扫码');
    } catch (e) {
      setStatus('error');
      addLog('error', `获取二维码失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleTestChat = async () => {
    if (!chatInput.trim()) return;
    const userMsg: ChatMessage = { id: genId(), role: 'user', content: chatInput.trim(), timestamp: new Date() };
    setChatMessages((prev) => [...prev, userMsg]);
    setChatInput('');
    setIsChatting(true);
    try {
      const allMessages = [...chatMessages, userMsg].map((m) => ({ role: m.role, content: m.content }));
      const resp = await chatAI(allMessages, selectedModel);
      const aiMsg: ChatMessage = { id: genId(), role: 'assistant', content: resp.reply, timestamp: new Date() };
      setChatMessages((prev) => [...prev, aiMsg]);
      addLog('info', `AI 测试回复: ${resp.reply.slice(0, 40)}...`);
    } catch (e) {
      addLog('error', `AI 测试失败: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIsChatting(false);
    }
  };

  const handleClearMemories = async () => {
    try {
      await clearMemories();
      addLog('success', 'AI 记忆已清空');
    } catch (e) {
      addLog('error', `清空记忆失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleSummarizeMemories = async () => {
    if (isSummarizing) return;
    setIsSummarizing(true);
    try {
      addLog('info', '正在用 AI 总结记忆...');
      const { summary, sent_to_wechat } = await summarizeMemories();
      addLog('info', `AI 总结: ${summary.slice(0, 150)}${summary.length > 150 ? '...' : ''}`);
      if (sent_to_wechat) {
        addLog('success', '✅ 总结已发送到你的微信');
      } else {
        addLog('info', '（未检测到可发送的微信会话，仅下载总结文件）');
      }
      // 同时下载总结文本
      const blob = new Blob([`AI 记忆总结（${new Date().toLocaleString('zh-CN', { hour12: false })}）\n\n${summary}`], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ai-memory-summary-${new Date().toISOString().slice(0, 10)}.txt`;
      a.click();
      URL.revokeObjectURL(url);
      addLog('success', '总结文件已下载');
    } catch (e) {
      addLog('error', `记忆总结失败: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIsSummarizing(false);
    }
  };

  const statusConfig = {
    idle: { icon: WifiOff, label: '未连接', color: 'text-muted-foreground' },
    fetching_qr: { icon: Loader2, label: '获取中...', color: 'text-chart-4', spin: true },
    waiting_scan: { icon: QrCode, label: '等待扫码', color: 'text-chart-4' },
    connected: { icon: Wifi, label: '已连接', color: 'text-wechat-green' },
    error: { icon: XCircle, label: '异常', color: 'text-destructive' },
  };
  const currentStatus = statusConfig[status];

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-wechat-green flex items-center justify-center">
              <Bot className="w-5 h-5 text-wechat-green-foreground" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-foreground leading-tight">微信 Bot 控制台</h1>
              <p className="text-xs text-muted-foreground">iLink 协议 · AI 智能助手</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {currentUser && (
              <>
                <Link to="/personas">
                  <Button variant="outline" size="sm"><Sparkles className="w-4 h-4 mr-1" /> 人设</Button>
                </Link>
                <Button variant="outline" size="sm" onClick={handleSummarizeMemories} disabled={isSummarizing} title="AI 总结记忆并发送到微信">
                  <BrainCircuit className="w-4 h-4 mr-1" /> {isSummarizing ? '总结中...' : '总结记忆'}
                </Button>
                <Button variant="outline" size="sm" onClick={handleClearMemories} className="text-destructive hover:text-destructive hover:bg-destructive/10" title="清除 AI 对话记忆">
                  <Trash2 className="w-4 h-4 mr-1" /> 清除记忆
                </Button>
                {currentUser.role === 'admin' && (
                  <Link to="/admin">
                    <Button variant="outline" size="sm"><Shield className="w-4 h-4 mr-1" /> 管理</Button>
                  </Link>
                )}
                <div className="flex items-center gap-1 px-3 py-1.5 rounded-md bg-muted/50 text-sm">
                  <User className="w-3.5 h-3.5 text-muted-foreground" />
                  <span className="text-muted-foreground">{currentUser.username}</span>
                </div>
                <Button variant="ghost" size="sm" onClick={handleLogout}><LogOut className="w-4 h-4" /></Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Login Card */}
          <Card className="overflow-hidden">
            <CardHeader className="pb-4">
              <CardTitle className="flex items-center gap-2 text-base">
                <Shield className="w-4 h-4 text-wechat-green" />
                Bot 登录
              </CardTitle>
              <CardDescription>通过微信扫描二维码完成 iLink Bot 授权</CardDescription>
            </CardHeader>
            <CardContent>
              {status === 'idle' || status === 'error' ? (
                <div className="flex flex-col items-center justify-center py-12 gap-4">
                  <div className="w-20 h-20 rounded-2xl bg-muted/50 flex items-center justify-center">
                    <QrCode className="w-10 h-10 text-muted-foreground" />
                  </div>
                  <p className="text-sm text-muted-foreground text-center max-w-xs">点击下方按钮获取登录二维码，使用微信扫码即可完成 Bot 绑定</p>
                  <Button onClick={handleGetQrcode} className="bg-wechat-green hover:bg-wechat-green/90 text-wechat-green-foreground">获取登录二维码</Button>
                </div>
              ) : status === 'fetching_qr' ? (
                <div className="flex flex-col items-center justify-center py-12 gap-4">
                  <Loader2 className="w-12 h-12 text-chart-4 animate-spin" />
                  <p className="text-sm text-muted-foreground">正在请求 iLink 服务器...</p>
                </div>
              ) : status === 'waiting_scan' ? (
                <div className="flex flex-col items-center justify-center py-8 gap-4">
                  {qrImage ? (
                    <div className="relative">
                      <img src={qrImage} alt="登录二维码" className="w-48 h-48 rounded-xl border-2 border-border shadow-sm object-contain bg-white"
                        onError={(e) => { addLog('error', '二维码图片加载失败'); (e.target as HTMLImageElement).style.display = 'none'; }} />
                    </div>
                  ) : (
                    <div className="w-48 h-48 rounded-xl bg-muted/50 flex items-center justify-center">
                      <Loader2 className="w-8 h-8 text-muted-foreground animate-spin" />
                    </div>
                  )}
                  <div className="flex items-center gap-2 text-sm text-chart-4">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    等待微信扫码确认...
                  </div>
                  <Button variant="outline" size="sm" onClick={() => { setStatus('idle'); setQrImage(''); setQrcodeId(''); if (pollRef.current) clearInterval(pollRef.current); }}>取消</Button>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 gap-4">
                  <CheckCircle2 className="w-16 h-16 text-wechat-green" />
                  <div className="text-center">
                    <p className="font-medium text-foreground">Bot 已成功连接</p>
                    <p className="text-xs text-muted-foreground mt-1">Token: {botToken.slice(0, 12)}...{botToken.slice(-6)}</p>
                    {botBaseUrl && <p className="text-xs text-muted-foreground">BaseURL: {botBaseUrl}</p>}
                    {botPersonaName && <p className="text-xs text-chart-4 mt-1 flex items-center justify-center gap-1"><Sparkles className="w-3 h-3" /> 当前人设: {botPersonaName}</p>}
                    <p className="text-xs text-wechat-green mt-1 flex items-center justify-center gap-1"><BrainCircuit className="w-3 h-3" /> 绑定已持久化，刷新页面自动恢复，切换人设无需重新绑定</p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant={serverListening ? 'default' : 'outline'} onClick={handleListenToggle} className={serverListening ? 'bg-wechat-green hover:bg-wechat-green/90 text-wechat-green-foreground' : ''}>
                      {serverListening ? '停止监听' : '开始监听消息'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => {
                      if (serverListening) {
                        stopListening().catch(() => {});
                      }
                      setStatus('idle'); setBotToken(''); setBotBaseUrl(''); setServerListening(false); setAutoReply(false);
                      setMessages([]);
                      addLog('info', '已断开连接（服务端监听已停止）');
                    }}>断开连接</Button>
                  </div>
                  {serverListening && (
                    <p className="text-xs text-chart-2 flex items-center gap-1 mt-2">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      服务端监听中，浏览器关闭后仍持续运行
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* AI Test Card */}
          <Card className="flex flex-col">
            <CardHeader className="pb-4">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base"><Zap className="w-4 h-4 text-chart-4" />AI 对话测试</CardTitle>
                  <CardDescription>
                    {userApiConfig ? (
                      <span className="flex items-center gap-2 mt-1">
                        <Badge variant="outline" className="text-[10px] bg-wechat-green/10 text-wechat-green border-wechat-green/30">已配置</Badge>
                        <span className="text-xs">{userApiConfig.model} · {userApiConfig.api_base_url.replace(/^https?:\/\//, '').slice(0, 25)}</span>
                      </span>
                    ) : '直接测试 AI 模型回复效果'}
                  </CardDescription>
                </div>
                <Select value={selectedModel} onValueChange={setSelectedModel}>
                  <SelectTrigger className="w-[180px] h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {userApiConfig?.model && (
                      <SelectItem value={userApiConfig.model}>{userApiConfig.model} (自定义)</SelectItem>
                    )}
                    <SelectItem value="grok-4.3-low">Grok-4.3-Low</SelectItem>
                    <SelectItem value="kimi-k2.5">Kimi-K2.5</SelectItem>
                    <SelectItem value="deepseek-v3.2">DeepSeek-V3.2</SelectItem>
                    <SelectItem value="glm-5">GLM-5</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent className="flex-1 flex flex-col gap-3 min-h-[280px]">
              <ScrollArea className="flex-1 rounded-md border border-border p-3">
                {chatMessages.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-sm text-muted-foreground">发送消息测试 AI 回复</div>
                ) : (
                  <div className="space-y-3">
                    {chatMessages.map((msg) => (
                      <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${msg.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'}`}>
                          <p className="whitespace-pre-wrap">{msg.content}</p>
                        </div>
                      </div>
                    ))}
                    {isChatting && <div className="flex justify-start"><div className="bg-muted rounded-lg px-3 py-2"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div></div>}
                  </div>
                )}
              </ScrollArea>
              <div className="flex gap-2">
                <Textarea placeholder="输入测试消息..." value={chatInput} onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleTestChat(); } }}
                  className="min-h-[44px] max-h-[88px] resize-none" rows={1} />
                <Button onClick={handleTestChat} disabled={!chatInput.trim() || isChatting} size="icon" className="shrink-0">
                  {isChatting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Messages + Logs */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="flex flex-col">
            <CardHeader className="pb-4">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base"><MessageSquare className="w-4 h-4 text-chart-2" />消息监控</CardTitle>
                  <CardDescription>{serverListening ? '服务端监听中，消息实时记录' : '连接后点击"开始监听"，服务端常驻运行'}</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                    <input type="checkbox" checked={autoReply} onChange={(e) => handleAutoReplyChange(e.target.checked)} className="rounded border-border" />
                    AI 自动回复
                  </label>
                  <Badge variant="secondary" className="text-xs">{messages.length} 条</Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="flex-1 min-h-[300px]">
              <ScrollArea className="h-[300px]">
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center gap-3 text-muted-foreground">
                    <MessageSquare className="w-10 h-10 opacity-30" /><p className="text-sm">暂无消息</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {messages.map((msg) => {
                      const isInbound = msg.direction === 'inbound';
                      const who = isInbound ? msg.from_user_id : msg.to_user_id;
                      return (
                        <div key={msg.id} className={`flex flex-col gap-1 rounded-lg border border-border p-3 text-sm ${isInbound ? 'bg-card' : 'bg-muted/30'}`}>
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-mono text-muted-foreground truncate max-w-[200px]">{who}</span>
                            <Badge variant="outline" className="text-[10px] shrink-0">{isInbound ? '收到' : '发出'}</Badge>
                          </div>
                          <p className="text-foreground break-all whitespace-pre-wrap">{msg.content || '[非文本消息]'}</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>

          <Card className="flex flex-col">
            <CardHeader className="pb-4">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base"><Terminal className="w-4 h-4 text-muted-foreground" />运行日志</CardTitle>
                  <CardDescription>Bot 运行状态与事件记录</CardDescription>
                </div>
                <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setLogs([])}>清空</Button>
              </div>
            </CardHeader>
            <CardContent className="flex-1 min-h-[300px]">
              <ScrollArea className="h-[300px] font-mono text-xs">
                {logs.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-muted-foreground">暂无日志</div>
                ) : (
                  <div className="space-y-1">
                    {logs.map((log) => (
                      <div key={log.id} className="flex gap-2 py-0.5">
                        <span className="text-muted-foreground shrink-0">{log.time}</span>
                        <span className={log.type === 'error' ? 'text-destructive' : log.type === 'success' ? 'text-wechat-green' : log.type === 'message' ? 'text-chart-2' : 'text-foreground'}>
                          {log.type === 'message' && <ChevronRight className="w-3 h-3 inline mr-1" />}
                          {log.content}
                        </span>
                      </div>
                    ))}
                    <div ref={logsEndRef} />
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>
        </div>

        {/* Info */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            { title: 'iLink 协议', desc: '腾讯官方开放的微信 Bot API，合法稳定', icon: Shield },
            { title: 'AI 驱动', desc: '接入多种大模型，支持自定义 API', icon: Zap },
            { title: '长轮询', desc: '实时消息推送，35秒超时自动重连', icon: RefreshCw },
          ].map((item) => (
            <div key={item.title} className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
              <div className="w-9 h-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                <item.icon className="w-4 h-4 text-muted-foreground" />
              </div>
              <div>
                <h3 className="text-sm font-medium text-foreground">{item.title}</h3>
                <p className="text-xs text-muted-foreground mt-0.5">{item.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}

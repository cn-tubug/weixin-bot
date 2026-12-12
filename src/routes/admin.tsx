import { useState, useEffect } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { Shield, Users, Settings, Loader2, Save, ArrowLeft, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { getMe, adminGetUsers, adminSetRole, adminGetAllConfigs, adminUpdateUserConfig, isLoggedIn } from '@/lib/api';

export const Route = createFileRoute('/admin')({
  component: AdminPage,
});

interface UserInfo { id: string; username: string; role: string; created_at: string; }
interface ApiConfig { id: string; user_id: string; api_base_url: string; api_key: string; model: string; max_tokens: number; temperature: number; profiles?: { username: string }; }

function AdminPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [configs, setConfigs] = useState<ApiConfig[]>([]);
  const [editConfig, setEditConfig] = useState<{ userId: string; api_base_url: string; api_key: string; model: string; max_tokens: number; temperature: number } | null>(null);
  const [showNewConfig, setShowNewConfig] = useState(false);
  const [newConfigUserId, setNewConfigUserId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    checkAuth();
  }, []);

  async function checkAuth() {
    if (!isLoggedIn()) { navigate({ to: '/login' }); return; }
    try {
      const { user } = await getMe();
      if (user.role !== 'admin') { navigate({ to: '/' }); return; }
      setIsAdmin(true);
      await loadData();
    } catch {
      navigate({ to: '/login' });
    }
  }

  async function loadData() {
    setLoading(true);
    try {
      const [usersData, configsData] = await Promise.all([
        adminGetUsers(),
        adminGetAllConfigs(),
      ]);
      setUsers(usersData.users || []);
      setConfigs(configsData.configs || []);
    } catch (e) { console.error(e); }
    setLoading(false);
  }

  async function handleSetRole(userId: string, role: string) {
    await adminSetRole(userId, role);
    await loadData();
  }

  async function handleSaveConfig() {
    if (!editConfig) return;
    setSaving(true);
    await adminUpdateUserConfig(editConfig.userId, editConfig);
    setEditConfig(null);
    setSaving(false);
    await loadData();
  }

  // 还没有 API 配置的用户
  const configuredUserIds = new Set(configs.map((c) => c.user_id));
  const usersWithoutConfig = users.filter((u) => !configuredUserIds.has(u.id));

  async function handleCreateConfig() {
    if (!newConfigUserId) return;
    setSaving(true);
    await adminUpdateUserConfig(newConfigUserId, {
      api_base_url: 'https://api.meoo.host',
      api_key: '',
      model: 'qwen3.6-plus',
      max_tokens: 2048,
      temperature: 0.7,
    });
    setShowNewConfig(false);
    setNewConfigUserId('');
    setSaving(false);
    await loadData();
  }

  if (!isAdmin) return null;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-primary flex items-center justify-center">
              <Shield className="w-5 h-5 text-primary-foreground" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-foreground">管理后台</h1>
              <p className="text-xs text-muted-foreground">超级用户控制面板</p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => navigate({ to: '/' })}>
            <ArrowLeft className="w-4 h-4 mr-1" /> 返回
          </Button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /></div>
        ) : (
          <Tabs defaultValue="users">
            <TabsList className="mb-6">
              <TabsTrigger value="users"><Users className="w-4 h-4 mr-2" />用户管理</TabsTrigger>
              <TabsTrigger value="configs"><Settings className="w-4 h-4 mr-2" />API 配置</TabsTrigger>
            </TabsList>

            <TabsContent value="users">
              <Card>
                <CardHeader><CardTitle>用户列表</CardTitle><CardDescription>管理用户角色权限</CardDescription></CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    {users.map((u) => (
                      <div key={u.id} className="flex items-center justify-between p-3 rounded-lg border border-border">
                        <div>
                          <span className="font-medium">{u.username}</span>
                          <span className="text-xs text-muted-foreground ml-2">{new Date(u.created_at).toLocaleDateString()}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={u.role === 'admin' ? 'default' : 'secondary'}>{u.role === 'admin' ? '超级用户' : '普通用户'}</Badge>
                          <Select value={u.role} onValueChange={(v) => handleSetRole(u.id, v)}>
                            <SelectTrigger className="w-28 h-8 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="user">普通用户</SelectItem>
                              <SelectItem value="admin">超级用户</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="configs">
              {/* 已有配置 */}
              <Card className="mb-6">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div>
                      <CardTitle>用户 API 配置</CardTitle>
                      <CardDescription>查看和修改用户的 AI API 配置</CardDescription>
                    </div>
                    {usersWithoutConfig.length > 0 && (
                      <Button size="sm" onClick={() => { setNewConfigUserId(usersWithoutConfig[0].id); setShowNewConfig(true); }}>
                        <Plus className="w-4 h-4 mr-1" /> 新建配置
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    {configs.map((c) => (
                      <div key={c.id} className="p-3 rounded-lg border border-border">
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-medium">{(c.profiles as unknown as { username: string })?.username || c.user_id.slice(0, 8)}</span>
                          <Button size="sm" variant="outline" onClick={() => setEditConfig({ userId: c.user_id, api_base_url: c.api_base_url, api_key: c.api_key, model: c.model, max_tokens: c.max_tokens, temperature: c.temperature })}>编辑</Button>
                        </div>
                        <div className="text-xs text-muted-foreground grid grid-cols-2 gap-1">
                          <span>模型: {c.model}</span>
                          <span>URL: {c.api_base_url.slice(0, 30)}...</span>
                        </div>
                      </div>
                    ))}
                    {configs.length === 0 && <p className="text-muted-foreground text-sm">暂无配置，点击「新建配置」为用户添加</p>}
                  </div>
                </CardContent>
              </Card>

              {/* 未配置用户快捷入口 */}
              {usersWithoutConfig.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">未配置的用户</CardTitle>
                    <CardDescription>这些用户还没有 API 配置，点击即可快速创建</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-wrap gap-2">
                      {usersWithoutConfig.map((u) => (
                        <Button
                          key={u.id}
                          size="sm"
                          variant="outline"
                          onClick={() => { setNewConfigUserId(u.id); setShowNewConfig(true); }}
                        >
                          <Plus className="w-3 h-3 mr-1" /> {u.username}
                        </Button>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </TabsContent>
          </Tabs>
        )}
      </main>

      {/* 编辑配置弹窗 */}
      {editConfig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="w-full max-w-lg">
            <CardHeader><CardTitle>编辑 API 配置</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>API Base URL</Label>
                <Input value={editConfig.api_base_url} onChange={(e) => setEditConfig({ ...editConfig, api_base_url: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>API Key</Label>
                <Input type="password" value={editConfig.api_key} onChange={(e) => setEditConfig({ ...editConfig, api_key: e.target.value })} placeholder="留空使用默认" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>模型</Label>
                  <Input value={editConfig.model} onChange={(e) => setEditConfig({ ...editConfig, model: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Max Tokens</Label>
                  <Input type="number" value={editConfig.max_tokens} onChange={(e) => setEditConfig({ ...editConfig, max_tokens: Number(e.target.value) })} />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Temperature</Label>
                <Input type="number" step="0.1" min="0" max="2" value={editConfig.temperature} onChange={(e) => setEditConfig({ ...editConfig, temperature: Number(e.target.value) })} />
              </div>
              <div className="flex gap-2 pt-2">
                <Button onClick={handleSaveConfig} disabled={saving} className="flex-1">
                  {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  <Save className="w-4 h-4 mr-2" /> 保存
                </Button>
                <Button variant="outline" onClick={() => setEditConfig(null)} className="flex-1">取消</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* 新建配置弹窗 */}
      {showNewConfig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="w-full max-w-md">
            <CardHeader><CardTitle>为用户新建 API 配置</CardTitle><CardDescription>选择用户后将创建默认配置，之后可再编辑调整</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>选择用户</Label>
                <Select value={newConfigUserId} onValueChange={setNewConfigUserId}>
                  <SelectTrigger><SelectValue placeholder="请选择用户" /></SelectTrigger>
                  <SelectContent>
                    {usersWithoutConfig.map((u) => (
                      <SelectItem key={u.id} value={u.id}>{u.username}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground space-y-1">
                <p>将创建以下默认配置：</p>
                <p>API URL: https://api.meoo.host</p>
                <p>模型: qwen3.6-plus</p>
                <p>Max Tokens: 2048 / Temperature: 0.7</p>
              </div>
              <div className="flex gap-2 pt-2">
                <Button onClick={handleCreateConfig} disabled={saving || !newConfigUserId} className="flex-1">
                  {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  <Plus className="w-4 h-4 mr-2" /> 创建
                </Button>
                <Button variant="outline" onClick={() => setShowNewConfig(false)} className="flex-1">取消</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

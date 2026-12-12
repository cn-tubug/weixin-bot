import { useState, useEffect } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { Sparkles, Plus, Trash2, Check, Loader2, ArrowLeft, Edit3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { getPersonas, savePersona, deletePersona, setActivePersona, isLoggedIn } from '@/lib/api';

export const Route = createFileRoute('/personas')({
  component: PersonasPage,
});

interface Persona { id: string; name: string; system_prompt: string; description: string; is_active: boolean; created_at: string; }

function PersonasPage() {
  const navigate = useNavigate();
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Persona | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [formName, setFormName] = useState('');
  const [formPrompt, setFormPrompt] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { checkAuth(); }, []);

  async function checkAuth() {
    if (!isLoggedIn()) { navigate({ to: '/login' }); return; }
    await loadPersonas();
  }

  async function loadPersonas() {
    setLoading(true);
    try {
      const data = await getPersonas();
      setPersonas(data.personas || []);
    } catch (e) { console.error(e); }
    setLoading(false);
  }

  async function handleSave() {
    if (!formName || !formPrompt) return;
    setSaving(true);
    await savePersona({ id: editing?.id, name: formName, system_prompt: formPrompt, description: formDesc });
    setEditing(null); setShowForm(false); setFormName(''); setFormPrompt(''); setFormDesc('');
    setSaving(false);
    await loadPersonas();
  }

  async function handleDelete(id: string) {
    await deletePersona(id);
    await loadPersonas();
  }

  async function handleSetActive(id: string) {
    await setActivePersona(id);
    await loadPersonas();
  }

  function startEdit(p: Persona) {
    setEditing(p); setFormName(p.name); setFormPrompt(p.system_prompt); setFormDesc(p.description || ''); setShowForm(true);
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-chart-4 flex items-center justify-center">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-foreground">人设管理</h1>
              <p className="text-xs text-muted-foreground">自定义你的 AI 机器人性格</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => navigate({ to: '/' })}><ArrowLeft className="w-4 h-4 mr-1" /> 返回</Button>
            <Button size="sm" onClick={() => { setEditing(null); setFormName(''); setFormPrompt(''); setFormDesc(''); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" /> 新建</Button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {personas.map((p) => (
              <Card key={p.id} className={`relative ${p.is_active ? 'ring-2 ring-wechat-green' : ''}`}>
                {p.is_active && <Badge className="absolute top-3 right-3 bg-wechat-green text-wechat-green-foreground">已激活</Badge>}
                <CardHeader>
                  <CardTitle className="text-base pr-16">{p.name}</CardTitle>
                  <CardDescription className="line-clamp-2">{p.description || '暂无描述'}</CardDescription>
                </CardHeader>
                <CardContent>
                  <p className="text-xs text-muted-foreground line-clamp-3 mb-4 font-mono bg-muted/50 p-2 rounded">{p.system_prompt}</p>
                  <div className="flex gap-2">
                    {!p.is_active && <Button size="sm" variant="outline" onClick={() => handleSetActive(p.id)}><Check className="w-3 h-3 mr-1" /> 激活</Button>}
                    <Button size="sm" variant="outline" onClick={() => startEdit(p)}><Edit3 className="w-3 h-3 mr-1" /> 编辑</Button>
                    <Button size="sm" variant="ghost" onClick={() => handleDelete(p.id)} className="text-destructive hover:text-destructive"><Trash2 className="w-3 h-3" /></Button>
                  </div>
                </CardContent>
              </Card>
            ))}
            {personas.length === 0 && (
              <div className="col-span-full text-center py-20 text-muted-foreground">
                <Sparkles className="w-12 h-12 mx-auto mb-4 opacity-30" />
                <p>还没有人设，点击「新建」创建一个</p>
              </div>
            )}
          </div>
        )}
      </main>

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="w-full max-w-lg">
            <CardHeader><CardTitle>{editing ? '编辑人设' : '新建人设'}</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>名称</Label>
                <Input value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="例如：温柔学姐、技术专家" />
              </div>
              <div className="space-y-2">
                <Label>系统提示词</Label>
                <Textarea value={formPrompt} onChange={(e) => setFormPrompt(e.target.value)} placeholder="定义 AI 的性格、语气和行为规则..." rows={6} className="font-mono text-sm" />
              </div>
              <div className="space-y-2">
                <Label>描述（可选）</Label>
                <Input value={formDesc} onChange={(e) => setFormDesc(e.target.value)} placeholder="简短描述这个人设" />
              </div>
              <div className="flex gap-2 pt-2">
                <Button onClick={handleSave} disabled={saving || !formName || !formPrompt} className="flex-1">
                  {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} 保存
                </Button>
                <Button variant="outline" onClick={() => setShowForm(false)} className="flex-1">取消</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

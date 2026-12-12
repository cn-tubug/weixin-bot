// Bot 配置管理 Edge Function
// 支持操作：get_personas / save_persona / delete_persona / set_active_persona
//           get_api_config / save_api_config
//           admin_get_users / admin_set_role / admin_get_all_configs

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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

function getUserClient(authHeader: string) {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  );
}

function getAdminClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
}

Deno.serve(async (req) => {
  const functionName = 'bot-config';
  const requestId = crypto.randomUUID().slice(0, 8);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const action = body.action as string;
    const authHeader = req.headers.get('Authorization') || '';

    console.info(`[${functionName}] request ${requestId} action=${action}`);

    const supabase = getUserClient(authHeader);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return jsonResp({ error: '未登录' }, 401);
    }

    // 检查角色
    const { data: roles } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', user.id);
    const isAdmin = roles?.some((r: { role: string }) => r.role === 'admin') ?? false;

    switch (action) {
      // ===== 人设管理 =====
      case 'get_personas': {
        const { data, error } = await supabase
          .from('bot_personas')
          .select('*')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false });
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ personas: data || [] });
      }

      case 'save_persona': {
        const { id, name, system_prompt, description, is_active } = body;
        if (!name || !system_prompt) {
          return jsonResp({ error: '名称和系统提示词不能为空' }, 400);
        }
        if (id) {
          const { data, error } = await supabase
            .from('bot_personas')
            .update({ name, system_prompt, description: description || '', updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('user_id', user.id)
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          if (!data || data.length === 0) return jsonResp({ error: '更新失败' }, 403);
          return jsonResp({ persona: data[0] });
        } else {
          const { data, error } = await supabase
            .from('bot_personas')
            .insert({ user_id: user.id, name, system_prompt, description: description || '', is_active: is_active ?? false })
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          if (!data || data.length === 0) return jsonResp({ error: '创建失败' }, 403);
          return jsonResp({ persona: data[0] });
        }
      }

      case 'delete_persona': {
        const { id } = body;
        if (!id) return jsonResp({ error: '缺少 id' }, 400);
        const { data, error } = await supabase
          .from('bot_personas')
          .delete()
          .eq('id', id)
          .eq('user_id', user.id)
          .select();
        if (error) return jsonResp({ error: error.message }, 500);
        if (!data || data.length === 0) return jsonResp({ error: '删除失败' }, 403);
        return jsonResp({ success: true });
      }

      case 'set_active_persona': {
        const { id } = body;
        // 先取消所有激活
        await supabase.from('bot_personas').update({ is_active: false }).eq('user_id', user.id);
        if (id) {
          const { data, error } = await supabase
            .from('bot_personas')
            .update({ is_active: true })
            .eq('id', id)
            .eq('user_id', user.id)
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          if (!data || data.length === 0) return jsonResp({ error: '设置失败' }, 403);
        }
        return jsonResp({ success: true });
      }

      // ===== API 配置管理 =====
      case 'get_api_config': {
        const { data, error } = await supabase
          .from('bot_api_configs')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ config: data });
      }

      case 'save_api_config': {
        const { api_base_url, api_key, model, max_tokens, temperature } = body;
        const { data: existing } = await supabase
          .from('bot_api_configs')
          .select('id')
          .eq('user_id', user.id)
          .maybeSingle();

        const configData = {
          user_id: user.id,
          api_base_url: api_base_url || 'https://api.meoo.host',
          api_key: api_key || '',
          model: model || 'qwen3.6-plus',
          max_tokens: max_tokens ?? 2048,
          temperature: temperature ?? 0.7,
          updated_at: new Date().toISOString(),
        };

        if (existing) {
          const { data, error } = await supabase
            .from('bot_api_configs')
            .update(configData)
            .eq('id', existing.id)
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          return jsonResp({ config: data?.[0] });
        } else {
          const { data, error } = await supabase
            .from('bot_api_configs')
            .insert(configData)
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          return jsonResp({ config: data?.[0] });
        }
      }

      // ===== 管理员操作 =====
      case 'admin_get_users': {
        if (!isAdmin) return jsonResp({ error: '权限不足' }, 403);
        const admin = getAdminClient();
        const { data: profiles, error } = await admin
          .from('profiles')
          .select('id, username, avatar_url, created_at');
        if (error) return jsonResp({ error: error.message }, 500);
        // 获取角色
        const { data: allRoles } = await admin.from('user_roles').select('user_id, role');
        const roleMap = new Map<string, string>();
        for (const r of allRoles || []) {
          roleMap.set(r.user_id, r.role);
        }
        const users = (profiles || []).map((p: { id: string; username: string; avatar_url: string | null; created_at: string }) => ({
          ...p,
          role: roleMap.get(p.id) || 'user',
        }));
        return jsonResp({ users });
      }

      case 'admin_set_role': {
        if (!isAdmin) return jsonResp({ error: '权限不足' }, 403);
        const { target_user_id, role } = body;
        if (!target_user_id || !['admin', 'user'].includes(role)) {
          return jsonResp({ error: '参数无效' }, 400);
        }
        const admin = getAdminClient();
        // 删除旧角色
        await admin.from('user_roles').delete().eq('user_id', target_user_id);
        // 插入新角色
        const { error } = await admin.from('user_roles').insert({ user_id: target_user_id, role });
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ success: true });
      }

      case 'admin_get_all_configs': {
        if (!isAdmin) return jsonResp({ error: '权限不足' }, 403);
        const admin = getAdminClient();
        const { data, error } = await admin
          .from('bot_api_configs')
          .select('*, profiles(username)');
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ configs: data || [] });
      }

      case 'admin_update_user_config': {
        if (!isAdmin) return jsonResp({ error: '权限不足' }, 403);
        const { target_user_id, api_base_url, api_key, model, max_tokens, temperature } = body;
        if (!target_user_id) return jsonResp({ error: '缺少目标用户ID' }, 400);
        const admin = getAdminClient();
        const { data: existing } = await admin
          .from('bot_api_configs')
          .select('id')
          .eq('user_id', target_user_id)
          .maybeSingle();

        const configData = {
          user_id: target_user_id,
          api_base_url: api_base_url || 'https://api.meoo.host',
          api_key: api_key || '',
          model: model || 'qwen3.6-plus',
          max_tokens: max_tokens ?? 2048,
          temperature: temperature ?? 0.7,
          updated_at: new Date().toISOString(),
        };

        if (existing) {
          const { data, error } = await admin
            .from('bot_api_configs')
            .update(configData)
            .eq('id', existing.id)
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          return jsonResp({ config: data?.[0] });
        } else {
          const { data, error } = await admin
            .from('bot_api_configs')
            .insert(configData)
            .select();
          if (error) return jsonResp({ error: error.message }, 500);
          return jsonResp({ config: data?.[0] });
        }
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

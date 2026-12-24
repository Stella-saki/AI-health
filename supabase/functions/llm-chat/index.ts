// 暖阳伴 · 小暖 AI 代理（Supabase Edge Function）
// 部署：Supabase Dashboard → Edge Functions → Deploy new function → 名称 llm-chat → 粘贴本文件
// 必须设置的 Secret：DEEPSEEK_API_KEY（Project Settings → Edge Functions → Secrets）
// 可选：DASHSCOPE_API_KEY（备用供应商）
// 作用：把前端请求转发到 DeepSeek，模型 Key 只存在服务端，不下发到 App

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: { message: '仅支持 POST' } }, 405);

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: { message: '请求内容必须是有效的 JSON' } }, 400);
  }
  const messages = body.messages;
  if (!Array.isArray(messages) || !messages.length) {
    return json({ error: { message: 'messages 不能为空' } }, 400);
  }

  const providers = [];
  const dsKey = Deno.env.get('DEEPSEEK_API_KEY');
  if (dsKey) providers.push({
    name: 'deepseek',
    base: 'https://api.deepseek.com/v1',
    key: dsKey,
    model: 'deepseek-chat',
  });
  const qwenKey = Deno.env.get('DASHSCOPE_API_KEY');
  if (qwenKey) providers.push({
    name: 'qwen',
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    key: qwenKey,
    model: 'qwen-turbo',
  });

  if (!providers.length) {
    return json({ error: { message: 'LLM 未配置：请在 Edge Function Secrets 中设置 DEEPSEEK_API_KEY' } }, 503);
  }

  const errors: string[] = [];
  for (const p of providers) {
    try {
      const upstream = await fetch(p.base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + p.key },
        body: JSON.stringify({
          model: body.model && p.name === 'deepseek' ? body.model : p.model,
          messages,
          temperature: body.temperature ?? 0.7,
          max_tokens: Math.min(Number(body.max_tokens) || 600, 2000),
          stream: false,
        }),
      });
      const text = await upstream.text();
      if (upstream.ok) {
        return new Response(text, { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
      }
      let msg = '';
      try {
        msg = JSON.parse(text)?.error?.message || text.slice(0, 160);
      } catch {
        msg = text.slice(0, 160);
      }
      errors.push(`[${p.name}] ${upstream.status}: ${msg}`);
    } catch (e) {
      errors.push(`[${p.name}] ${(e as Error).message}`);
    }
  }

  return json({ error: { message: '所有 LLM 供应商均不可用：' + errors.join(' | ') } }, 503);
});

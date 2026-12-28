/* 养老院健康陪伴系统 —— Socket.IO 跨设备推送服务
 *
 * 本地启动：cd server && npm install && npm start   （默认 http://localhost:3000）
 * 公网部署：仓库根目录已含 render.yaml，可在 Render 一键部署，得到 https://xxx.onrender.com
 * 各端在页面「设置 → 跨设备推送服务器」填入该地址即可实时互推。
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');


// 本地开发：自动读取根目录 .env（已在 .gitignore 中，密钥不会入库；Render 用平台环境变量）
try{
  const fs = require('fs');
  const envFile = require('path').join(__dirname, '..', '.env');
  if(fs.existsSync(envFile)){
    fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if(m && !process.env[m[1]]) process.env[m[1]] = m[2];
    });
  }
}catch(e){}

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } }); // 演示环境放开跨域

const ROOM_RE = /^[\w\u4e00-\u9fa5-]{1,64}$/; // 房间号白名单
// 需要转发的事件：紧急/SOS、关怀、工单、简报、护理派单、员工任务、体检安排
const EVENTS = ['emergency', 'care', 'order', 'report', 'nursing', 'task', 'checkup'];

app.get('/', (req, res) => {
  res.send('<meta charset="utf-8"><h2>暖阳伴 · Socket.IO 推送服务运行中</h2><p>在 H5 页面「设置」中把推送服务器填为本地址即可。</p>');
});
app.get('/healthz', (req, res) => res.json({ ok: true, ts: Date.now() }));

/* ===== LLM 统一代理：前端永不直连模型供应商 =====
 * 支持多供应商自动回退（按 PRIORITY 顺序尝试，首个成功返回）：
 *   1) DEEPSEEK_API_KEY  →  https://api.deepseek.com/v1  →  deepseek-chat
 *   2) DASHSCOPE_API_KEY  →  https://dashscope.aliyuncs.com/compatible-mode/v1  →  qwen-turbo
 * 模型 Key 只存在服务端环境变量中，绝不向下游下发。
 */
app.use('/api', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if(req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use('/api', express.json({ limit: '2mb' }));
app.use('/api', (err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { message: '请求内容必须是有效的 JSON' } });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: { message: '请求内容过大' } });
  next(err);
});

// 供应商优先级列表（按数组顺序尝试，全部失败才回 503）
const LLM_PROVIDERS = [];
const deepseekKey = process.env.DEEPSEEK_API_KEY;
if(deepseekKey) LLM_PROVIDERS.push({
  name: 'deepseek',
  base: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
  key: deepseekKey,
  defaultModel: 'deepseek-chat',
  // 余额/鉴权失败时不要立即放弃，让下一个供应商接手
  retryOnStatus: new Set([401, 402, 403, 429]),
});
const dashscopeKey = process.env.DASHSCOPE_API_KEY || process.env.DASHSCOPE_KEY;
if(dashscopeKey) LLM_PROVIDERS.push({
  name: 'dashscope',
  base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  key: dashscopeKey,
  defaultModel: 'qwen-turbo',
  retryOnStatus: new Set([401, 402, 403, 429]),
});

const llmHits = new Map();          // IP → 时间戳数组（简单限流）
const LLM_RATE_LIMIT = 30;          // 每 IP 每分钟 30 次
function llmRateOk(ip){
  const now = Date.now();
  const arr = (llmHits.get(ip) || []).filter(t => now - t < 60000);
  if(arr.length >= LLM_RATE_LIMIT){ llmHits.set(ip, arr); return false; }
  arr.push(now); llmHits.set(ip, arr); return true;
}

app.get('/api/llm/health', (req, res) => {
  res.json({
    ok: true,
    providers: LLM_PROVIDERS.map(p => p.name),
    configured: LLM_PROVIDERS.length > 0,
  });
});

app.post('/api/llm/chat', async (req, res) => {
  if(!LLM_PROVIDERS.length){
    if(!res.headersSent) return res.status(503).json({ error: { message: 'LLM 未配置：请设置 DEEPSEEK_API_KEY 或 DASHSCOPE_API_KEY' } });
    return;
  }
  if(!res.headersSent && !llmRateOk(req.ip)) return res.status(429).json({ error: { message: '请求过于频繁' } });
  const body = req.body || {};
  if(!res.headersSent && (!Array.isArray(body.messages) || !body.messages.length))
    return res.status(400).json({ error: { message: 'messages 不能为空' } });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const errors = [];
  try{
    for(const provider of LLM_PROVIDERS){
      if(res.headersSent) return;
      const upstream = await fetch(provider.base + '/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + provider.key },
        body: JSON.stringify({
          model: (body.model && provider.name === 'deepseek') ? body.model : provider.defaultModel,
          messages: body.messages,
          temperature: body.temperature,
          max_tokens: body.max_tokens,
          stream: false
        })
      });
      const text = await upstream.text();
      if(upstream.ok){
        if(!res.headersSent) res.status(upstream.status).type('application/json').send(text);
        return;
      }
      let msg = '';
      try{ msg = (JSON.parse(text) || {}).error?.message || text.slice(0, 160); }catch(_){ msg = text.slice(0, 160); }
      errors.push({ provider: provider.name, status: upstream.status, message: msg });
      if(!provider.retryOnStatus.has(upstream.status)){
        // 非重试类错误（如 400 参数错）直接返回
        if(!res.headersSent) res.status(upstream.status).type('application/json').send(text);
        return;
      }
      // 余额/鉴权/限流：记录后试下一个供应商
    }
    // 全部供应商失败
    const summary = errors.map(e => `[${e.provider}] ${e.status}: ${e.message}`).join(' | ');
    if(!res.headersSent) res.status(503).json({ error: { message: `所有 LLM 供应商均不可用：${summary}` }, providers: LLM_PROVIDERS.map(p => p.name) });
  }catch(e){
    if(!res.headersSent) res.status(502).json({ error: { message: '上游不可用: ' + (e && e.message) } });
  }finally{
    clearTimeout(timer);
  }
});

/* ===== P3 · 员工账号：管理员 JWT 鉴权，service_role 仅在服务端使用 ===== */
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://ktfszowtrlgpkcsufdir.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_yEoFStELPzDkTid5ihEBMA_umPCRyG9';
const STAFF_ROLES = ['admin', 'nurse', 'doctor'];

async function readJson(resp){
  const text = await resp.text();
  try{ return text ? JSON.parse(text) : {}; }catch(e){ return { message: text }; }
}

async function requireStaffAdmin(req){
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if(!token){
    const e = new Error('请先登录机构管理员账号'); e.status = 401; throw e;
  }
  const authHeaders = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token };
  const userResp = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: authHeaders });
  if(!userResp.ok){
    const e = new Error('登录已过期，请重新登录'); e.status = 401; throw e;
  }
  const user = await readJson(userResp);
  const profileResp = await fetch(
    SUPABASE_URL + '/rest/v1/profiles?id=eq.' + encodeURIComponent(user.id)
      + '&select=id,org_id,role,name&limit=1',
    { headers: authHeaders }
  );
  if(!profileResp.ok){
    const e = new Error('无法校验员工身份'); e.status = 403; throw e;
  }
  const rows = await readJson(profileResp);
  const profile = Array.isArray(rows) ? rows[0] : null;
  if(!profile || !profile.org_id || profile.role !== 'admin'){
    const e = new Error('仅机构管理员可以管理员工账号'); e.status = 403; throw e;
  }
  return { token, user, profile };
}

app.get('/api/staff', async (req, res) => {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try{
    const ctx = await requireStaffAdmin(req);
    if(!serviceKey) return res.status(503).json({ error: { message: 'SUPABASE_SERVICE_ROLE_KEY 未配置，请在服务端设置环境变量' } });
    const profileResp = await fetch(
      SUPABASE_URL + '/rest/v1/profiles?org_id=eq.' + encodeURIComponent(ctx.profile.org_id)
        + '&select=id,org_id,role,name,phone,created_at&order=created_at.asc',
      { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + ctx.token } }
    );
    if(!profileResp.ok) return res.status(profileResp.status).send(await profileResp.text());
    const profiles = await readJson(profileResp);
    const usersResp = await fetch(SUPABASE_URL + '/auth/v1/admin/users?page=1&per_page=1000', {
      headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey }
    });
    if(!usersResp.ok) return res.status(usersResp.status).send(await usersResp.text());
    const payload = await readJson(usersResp);
    const users = Array.isArray(payload) ? payload : (payload.users || []);
    const emailById = {};
    users.forEach(u => { emailById[u.id] = u.email || ''; });
    res.json({ accounts: profiles.map(p => ({
      id: p.id, orgId: p.org_id, role: p.role, name: p.name, phone: p.phone,
      createdAt: p.created_at, email: emailById[p.id] || ''
    })) });
  }catch(e){
    res.status(e.status || 502).json({ error: { message: e.message || '员工账号读取失败' } });
  }
});

app.post('/api/staff', async (req, res) => {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try{
    const ctx = await requireStaffAdmin(req);
    if(!serviceKey) return res.status(503).json({ error: { message: 'SUPABASE_SERVICE_ROLE_KEY 未配置，请在服务端设置环境变量' } });
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');
    const role = String(body.role || 'nurse');
    if(!name || name.length > 50) return res.status(400).json({ error: { message: '请输入 1-50 个字符的员工姓名' } });
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: { message: '请输入有效的登录邮箱' } });
    if(password.length < 8 || password.length > 72) return res.status(400).json({ error: { message: '初始密码需为 8-72 个字符' } });
    if(STAFF_ROLES.indexOf(role) < 0) return res.status(400).json({ error: { message: '员工角色不正确' } });

    const serviceHeaders = {
      apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json'
    };
    const createResp = await fetch(SUPABASE_URL + '/auth/v1/admin/users', {
      method: 'POST', headers: serviceHeaders,
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { name } })
    });
    const created = await readJson(createResp);
    if(!createResp.ok){
      const msg = created.msg || created.message || created.error_description || '创建登录账号失败';
      const duplicate = createResp.status === 422 || /already|exists|registered/i.test(msg);
      return res.status(duplicate ? 409 : createResp.status).json({ error: { message: duplicate ? '该邮箱已存在，请更换邮箱' : msg } });
    }
    const userId = created.id || (created.user && created.user.id);
    if(!userId) return res.status(502).json({ error: { message: '认证服务未返回用户 ID' } });

    const profileResp = await fetch(SUPABASE_URL + '/rest/v1/profiles', {
      method: 'POST', headers: Object.assign({}, serviceHeaders, { Prefer: 'return=representation' }),
      body: JSON.stringify({
        id: userId, org_id: ctx.profile.org_id, role, name, phone: phone || null
      })
    });
    if(!profileResp.ok){
      // 资料写入失败时回收刚创建的登录账号，避免留下无法登录的孤立账号
      await fetch(SUPABASE_URL + '/auth/v1/admin/users/' + encodeURIComponent(userId), {
        method: 'DELETE', headers: serviceHeaders
      }).catch(() => {});
      return res.status(500).json({ error: { message: '员工资料写入失败，请重试' } });
    }
    res.status(201).json({ account: {
      id: userId, orgId: ctx.profile.org_id, role, name, phone, email
    } });
  }catch(e){
    res.status(e.status || 502).json({ error: { message: e.message || '员工账号创建失败' } });
  }
});

// Public clients now use the scoped V20 database RPC.
app.use('/api/public', (req,res)=>res.status(410).json({error:{message:'请升级到 V20 客户端并重新授权'}}));

io.on('connection', (socket) => {
  console.log('已连接：' + socket.id);

  // 加入房间（各端加入同一房间，如 wangyeye_001）
  socket.on('join', (room) => {
    if (typeof room === 'string' && ROOM_RE.test(room)) {
      socket.join(room);
      socket.emit('joined', room);
      console.log(socket.id + ' 加入房间 ' + room);
    }
  });

  // 统一转发：把事件发给房间内其他人（不含发送者本人，避免自己弹自己的通知）
  EVENTS.forEach((name) => {
    socket.on(name, (room, payload) => {
      if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
        socket.to(room).emit(name, payload);
        console.log('转发 ' + name + ' → 房间 ' + room);
      }
    });
  });

  socket.on('disconnect', () => console.log('已断开：' + socket.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('推送服务已启动，端口 ' + PORT));

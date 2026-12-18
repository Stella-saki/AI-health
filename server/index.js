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

/* ===== P2 · DeepSeek 代理：API Key 只存服务端环境变量，绝不下发前端 ===== */
app.use(express.json({ limit: '256kb' }));
app.use('/api', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if(req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const LLM_BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
const llmHits = new Map();          // IP → 时间戳数组（简单限流，P4 鉴权后可按用户限流）
const LLM_RATE_LIMIT = 30;          // 每 IP 每分钟 30 次
function llmRateOk(ip){
  const now = Date.now();
  const arr = (llmHits.get(ip) || []).filter(t => now - t < 60000);
  if(arr.length >= LLM_RATE_LIMIT){ llmHits.set(ip, arr); return false; }
  arr.push(now); llmHits.set(ip, arr); return true;
}

app.get('/api/llm/health', (req, res) => {
  res.json({ ok: true, keyConfigured: !!process.env.DEEPSEEK_API_KEY });
});

app.post('/api/llm/chat', async (req, res) => {
  const key = process.env.DEEPSEEK_API_KEY;
  if(!key) return res.status(503).json({ error: { message: 'DEEPSEEK_API_KEY 未配置，请在服务端设置环境变量' } });
  if(!llmRateOk(req.ip)) return res.status(429).json({ error: { message: '请求过于频繁，请稍后再试' } });
  const body = req.body || {};
  if(!Array.isArray(body.messages) || !body.messages.length){
    return res.status(400).json({ error: { message: 'messages 不能为空' } });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try{
    const upstream = await fetch(LLM_BASE + '/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: body.model || 'deepseek-chat',
        messages: body.messages,
        temperature: body.temperature,
        max_tokens: body.max_tokens,
        stream: false
      })
    });
    const text = await upstream.text();
    res.status(upstream.status).type('application/json').send(text);
  }catch(e){
    res.status(502).json({ error: { message: '上游模型服务不可用: ' + (e && e.message) } });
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

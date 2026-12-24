/* 养老院健康陪伴系统 —— Socket.IO 跨设备推送服务
 *
 * 本地启动：cd server && npm install && npm start   （默认 http://localhost:3000）
 * 公网部署：仓库根目录已含 render.yaml，可在 Render 一键部署，得到 https://xxx.onrender.com
 * 各端在页面「设置 → 跨设备推送服务器」填入该地址即可实时互推。
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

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

/* ===== P4 · 公共端身份与数据 API：service_role 仅在服务端，业务身份由随机会话绑定 ===== */
const PUBLIC_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const publicLoginHits = new Map();

function publicLoginRateOk(ip){
  const now = Date.now();
  const arr = (publicLoginHits.get(ip) || []).filter(t => now - t < 60000);
  if(arr.length >= 20){ publicLoginHits.set(ip, arr); return false; }
  arr.push(now); publicLoginHits.set(ip, arr); return true;
}
function serviceHeaders(prefer){
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!key){
    const e = new Error('SUPABASE_SERVICE_ROLE_KEY 未配置，请在服务端设置环境变量');
    e.status = 503; throw e;
  }
  const headers = {
    apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json'
  };
  if(prefer) headers.Prefer = prefer;
  return headers;
}
async function serviceRest(path, options){
  const opts = Object.assign({}, options || {});
  opts.headers = serviceHeaders(opts.prefer);
  delete opts.prefer;
  const resp = await fetch(SUPABASE_URL + '/rest/v1/' + path, opts);
  const data = await readJson(resp);
  if(!resp.ok){
    const e = new Error(data.message || data.error_description || '数据服务请求失败');
    e.status = resp.status >= 400 && resp.status < 500 ? resp.status : 502;
    throw e;
  }
  return data;
}
function queryString(params){
  const q = new URLSearchParams();
  Object.keys(params || {}).forEach(k => {
    if(params[k] !== undefined && params[k] !== null && params[k] !== '') q.set(k, String(params[k]));
  });
  return q.toString();
}
async function serviceList(table, params){
  const rows = await serviceRest(table + '?' + queryString(params));
  return Array.isArray(rows) ? rows : [];
}
async function serviceOne(table, params){
  return (await serviceList(table, Object.assign({}, params, { limit: 1 })))[0] || null;
}
function publicError(message, status){
  const e = new Error(message); e.status = status || 400; return e;
}
function bearer(req){
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if(!token || token.length > 256) throw publicError('公共端会话无效，请重新激活或登录', 401);
  return token;
}
function tokenHash(token){ return crypto.createHash('sha256').update(token).digest('hex'); }
function volunteerView(v){
  if(!v) return null;
  return {
    id: v.id, name: v.name, phone: v.phone, skills: v.skills, community: v.community,
    status: v.status, rating: v.rating, total_orders: v.total_orders,
    joined_at: v.joined_at, org_id: v.org_id
  };
}
async function createPublicSession(role, subject){
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + PUBLIC_SESSION_TTL_MS).toISOString();
  await serviceRest('public_sessions', {
    method: 'POST', prefer: 'return=minimal',
    body: JSON.stringify({
      token_hash: tokenHash(token), role, org_id: subject.org_id,
      elder_id: role === 'volunteer' ? null : subject.id,
      volunteer_id: role === 'volunteer' ? subject.id : null,
      expires_at: expiresAt
    })
  });
  return { token, expiresAt };
}
async function requirePublicSession(req, roles){
  const hash = tokenHash(bearer(req));
  const session = await serviceOne('public_sessions', {
    'token_hash': 'eq.' + hash,
    'expires_at': 'gt.' + new Date().toISOString(),
    'select': 'id,role,org_id,elder_id,volunteer_id,expires_at,created_at'
  });
  if(!session || (roles && roles.indexOf(session.role) < 0)){
    throw publicError('公共端会话已过期或无权执行此操作', 401);
  }
  return session;
}
async function ownElder(session){
  const elder = await serviceOne('elders', {
    id: 'eq.' + session.elder_id, org_id: 'eq.' + session.org_id, select: '*'
  });
  if(!elder) throw publicError('老人档案不存在或已停用，请重新绑定', 404);
  return elder;
}
async function ownVolunteer(session){
  const volunteer = await serviceOne('volunteers', {
    id: 'eq.' + session.volunteer_id, org_id: 'eq.' + session.org_id, select: '*'
  });
  if(!volunteer || volunteer.status !== 'active') throw publicError('志愿者账号不存在或已暂停，请联系机构管理员', 403);
  return volunteer;
}
async function publicSessionPayload(session){
  const payload = {
    role: session.role, orgId: session.org_id,
    elderId: session.elder_id, volunteerId: session.volunteer_id,
    expiresAt: session.expires_at
  };
  if(session.role === 'volunteer') payload.volunteer = volunteerView(await ownVolunteer(session));
  else payload.elder = await ownElder(session);
  return payload;
}
function limitedText(value, max){
  return String(value == null ? '' : value).slice(0, max || 1000);
}
function resultLimit(value){
  return Math.max(1, Math.min(100, Number(value) || 50));
}

app.post('/api/public/elder/activate', async (req, res) => {
  try{
    if(!publicLoginRateOk(req.ip)) throw publicError('尝试过于频繁，请稍后再试', 429);
    const code = limitedText(req.body && req.body.code, 64).trim().toUpperCase();
    if(code.length < 4) throw publicError('请输入有效的老人授权码');
    const elder = await serviceOne('elders', { invite_code: 'eq.' + code, select: '*' });
    if(!elder) throw publicError('授权码不正确，请向机构工作人员或家属核对', 403);
    const session = await createPublicSession('elder', elder);
    res.json({ token: session.token, expiresAt: session.expiresAt, elder });
  }catch(e){ res.status(e.status || 502).json({ error: { message: e.message || '激活失败' } }); }
});

app.post('/api/public/family/bind', async (req, res) => {
  try{
    if(!publicLoginRateOk(req.ip)) throw publicError('尝试过于频繁，请稍后再试', 429);
    const credential = limitedText(req.body && req.body.credential, 64).trim();
    if(credential.length < 4) throw publicError('请输入老人手机号或授权码');
    const digits = credential.replace(/\D/g, '');
    let elder = await serviceOne('elders', { invite_code: 'eq.' + credential.toUpperCase(), select: '*' });
    if(!elder && digits.length >= 6 && digits === credential){
      elder = await serviceOne('elders', { phone: 'eq.' + digits, select: '*' });
    }
    if(!elder) throw publicError('未找到匹配老人，请核对手机号或授权码', 403);
    const session = await createPublicSession('family', elder);
    res.json({ token: session.token, expiresAt: session.expiresAt, elder });
  }catch(e){ res.status(e.status || 502).json({ error: { message: e.message || '绑定失败' } }); }
});

app.post('/api/public/volunteer/login', async (req, res) => {
  try{
    if(!publicLoginRateOk(req.ip)) throw publicError('尝试过于频繁，请稍后再试', 429);
    const identity = limitedText(req.body && req.body.identity, 64).trim();
    const accessCode = limitedText(req.body && req.body.accessCode, 64).trim().toUpperCase();
    if(!identity || accessCode.length < 6) throw publicError('请输入手机号/志愿者编号和登录口令');
    const params = { select: '*' };
    if(/^\d{6,20}$/.test(identity)) params.phone = 'eq.' + identity;
    else if(/^[A-Za-z0-9_-]{1,64}$/.test(identity)) params.id = 'eq.' + identity;
    else throw publicError('手机号或志愿者编号格式不正确');
    const volunteer = await serviceOne('volunteers', params);
    if(!volunteer || String(volunteer.access_code || '').toUpperCase() !== accessCode){
      throw publicError('志愿者身份或登录口令不正确', 403);
    }
    if(volunteer.status !== 'active') throw publicError('当前志愿者已暂停服务，请联系机构管理员', 403);
    const session = await createPublicSession('volunteer', volunteer);
    res.json({
      token: session.token, expiresAt: session.expiresAt,
      volunteer: volunteerView(volunteer)
    });
  }catch(e){ res.status(e.status || 502).json({ error: { message: e.message || '登录失败' } }); }
});

app.get('/api/public/session', async (req, res) => {
  try{ res.json(await publicSessionPayload(await requirePublicSession(req))); }
  catch(e){ res.status(e.status || 502).json({ error: { message: e.message || '会话校验失败' } }); }
});

app.post('/api/public/logout', async (req, res) => {
  try{
    const hash = tokenHash(bearer(req));
    await serviceRest('public_sessions?token_hash=' + encodeURIComponent('eq.' + hash), {
      method: 'DELETE', prefer: 'return=minimal'
    });
    res.json({ ok: true });
  }catch(e){ res.status(e.status || 502).json({ error: { message: e.message || '退出失败' } }); }
});

async function handlePublicData(session, action, params){
  const p = params || {};
  if(action === 'elder.get'){
    if(session.role !== 'elder' && session.role !== 'family') throw publicError('无权读取老人档案', 403);
    return { data: await ownElder(session) };
  }
  if(action === 'alert.list'){
    if(session.role !== 'elder' && session.role !== 'family') throw publicError('无权读取告警', 403);
    const q = {
      org_id: 'eq.' + session.org_id, elder_id: 'eq.' + session.elder_id,
      select: '*', order: 'created_at.desc', limit: resultLimit(p.limit)
    };
    if(p.status) q.status = 'eq.' + limitedText(p.status, 30);
    return { data: await serviceList('alerts', q) };
  }
  if(action === 'alert.insert'){
    if(session.role !== 'elder') throw publicError('仅老人本人可以发起该告警', 403);
    const elder = await ownElder(session);
    const row = {
      id: 'a' + Date.now() + crypto.randomBytes(3).toString('hex'),
      org_id: session.org_id, elder_id: elder.id, elder_name: elder.name,
      room: elder.room_no || elder.room || null,
      type: limitedText(p.type || 'emergency', 30), source: limitedText(p.source, 40) || null,
      level: limitedText(p.level || 'critical', 20), status: 'pending',
      text: limitedText(p.text, 2000), code: limitedText(p.code, 40) || null,
      ts: Number(p.ts) || Date.now()
    };
    const rows = await serviceRest('alerts', { method: 'POST', prefer: 'return=representation', body: JSON.stringify(row) });
    return { data: rows[0] || row };
  }
  if(action === 'daily.list'){
    if(session.role !== 'elder' && session.role !== 'family') throw publicError('无权读取日常记录', 403);
    const q = {
      org_id: 'eq.' + session.org_id, elder_id: 'eq.' + session.elder_id,
      select: '*', order: 'created_at.desc', limit: resultLimit(p.limit)
    };
    if(p.type) q.type = 'eq.' + limitedText(p.type, 30);
    if(p.date) q.record_date = 'eq.' + limitedText(p.date, 10);
    return { data: await serviceList('daily_records', q) };
  }
  if(action === 'daily.insert'){
    if(session.role !== 'elder') throw publicError('仅老人本人可以写入该记录', 403);
    await ownElder(session);
    const row = {
      org_id: session.org_id, elder_id: session.elder_id,
      type: limitedText(p.type || 'checkin', 30), title: limitedText(p.title, 100) || null,
      content: limitedText(p.content, 4000) || null,
      value: p.value == null || p.value === '' ? null : Number(p.value),
      unit: limitedText(p.unit, 20) || null,
      record_date: limitedText(p.recordDate || new Date().toISOString().slice(0, 10), 10)
    };
    if(row.value !== null && !Number.isFinite(row.value)) throw publicError('记录数值不正确');
    const rows = await serviceRest('daily_records', { method: 'POST', prefer: 'return=representation', body: JSON.stringify(row) });
    return { data: rows[0] || row };
  }
  if(action === 'medication.list'){
    if(session.role !== 'elder' && session.role !== 'family') throw publicError('无权读取用药信息', 403);
    const q = {
      org_id: 'eq.' + session.org_id, elder_id: 'eq.' + session.elder_id,
      select: '*', order: 'created_at.asc', limit: 100
    };
    if(p.active === true) q.active = 'eq.true';
    return { data: await serviceList('medications', q) };
  }
  if(action === 'medication.take'){
    if(session.role !== 'elder') throw publicError('仅老人本人可以服药打卡', 403);
    const med = await serviceOne('medications', {
      id: 'eq.' + limitedText(p.id, 80), org_id: 'eq.' + session.org_id,
      elder_id: 'eq.' + session.elder_id, select: '*'
    });
    if(!med) throw publicError('药品不存在或不属于当前老人', 404);
    const rows = await serviceRest('medications?id=' + encodeURIComponent('eq.' + med.id)
      + '&org_id=' + encodeURIComponent('eq.' + session.org_id)
      + '&elder_id=' + encodeURIComponent('eq.' + session.elder_id), {
      method: 'PATCH', prefer: 'return=representation',
      body: JSON.stringify({ stock: Math.max(0, (Number(med.stock) || 0) - 1) })
    });
    return { data: rows[0] || null };
  }
  if(action === 'volunteer.me'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可读取本人档案', 403);
    return { data: volunteerView(await ownVolunteer(session)) };
  }
  if(action === 'care_task.list'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可读取任务', 403);
    await ownVolunteer(session);
    const volunteerId = session.volunteer_id;
    return { data: await serviceList('care_tasks', {
      org_id: 'eq.' + session.org_id, type: 'eq.volunteer', select: '*',
      or: '(volunteer_id.eq.' + volunteerId + ',and(status.eq.pending,volunteer_id.is.null))',
      order: 'created_at.desc', limit: 100
    }) };
  }
  if(action === 'care_task.accept'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可以接单', 403);
    const volunteer = await ownVolunteer(session);
    const volunteerId = session.volunteer_id;
    const q = queryString({
      id: 'eq.' + limitedText(p.id, 80), org_id: 'eq.' + session.org_id,
      type: 'eq.volunteer', status: 'eq.pending',
      or: '(volunteer_id.is.null,volunteer_id.eq.' + volunteerId + ')'
    });
    const rows = await serviceRest('care_tasks?' + q, {
      method: 'PATCH', prefer: 'return=representation',
      body: JSON.stringify({
        status: 'accepted', volunteer_id: volunteerId, volunteer_name: volunteer.name,
        accepted_at: new Date().toISOString()
      })
    });
    if(!rows.length) throw publicError('任务已被接取、已处理或不属于当前机构', 409);
    return { data: rows[0] };
  }
  if(action === 'care_task.update'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可以更新服务任务', 403);
    await ownVolunteer(session);
    const row = {};
    if(p.status === 'done'){
      row.status = 'done'; row.completed_at = new Date().toISOString();
      row.completed_by = limitedText(p.completedBy, 80) || null;
      row.record_content = limitedText(p.recordContent, 4000);
      row.record_photos = limitedText(p.recordPhotos, 1500000);
      row.duration_min = Math.max(1, Math.min(1440, Number(p.durationMin) || 0));
    }else if(p.exception){
      row.exception = limitedText(p.exception, 1000);
    }else throw publicError('不支持的任务更新操作');
    const q = queryString({
      id: 'eq.' + limitedText(p.id, 80), org_id: 'eq.' + session.org_id,
      volunteer_id: 'eq.' + session.volunteer_id, status: 'eq.accepted'
    });
    const rows = await serviceRest('care_tasks?' + q, {
      method: 'PATCH', prefer: 'return=representation', body: JSON.stringify(row)
    });
    if(!rows.length) throw publicError('任务不存在、未接单或已完成', 404);
    return { data: rows[0] };
  }
  if(action === 'work_order.list'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可读取本人收益', 403);
    const q = {
      org_id: 'eq.' + session.org_id, volunteer_id: 'eq.' + session.volunteer_id,
      select: '*', order: 'created_at.desc', limit: 100
    };
    if(p.period) q.period = 'eq.' + limitedText(p.period, 7);
    if(p.status) q.status = 'eq.' + limitedText(p.status, 20);
    return { data: await serviceList('work_orders', q) };
  }
  if(action === 'work_order.insert'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可以生成本人服务工单', 403);
    const volunteer = await ownVolunteer(session);
    const task = await serviceOne('care_tasks', {
      id: 'eq.' + limitedText(p.taskId, 80), org_id: 'eq.' + session.org_id,
      volunteer_id: 'eq.' + session.volunteer_id, status: 'eq.done', select: '*'
    });
    if(!task) throw publicError('仅已完成的本人的任务可以生成收益工单', 409);
    const duration = Math.max(1, Math.min(1440, Number(task.duration_min) || 0));
    const unitPrice = 30, subsidy = 10;
    const row = {
      id: 'WO' + Date.now() + crypto.randomBytes(2).toString('hex'),
      org_id: session.org_id, volunteer_id: volunteer.id, volunteer_name: volunteer.name,
      task_id: task.id, elder_name: task.elder_name || '社区老人',
      service_type: task.service_type || task.title || '志愿服务', duration_min: duration,
      unit_price: unitPrice, subsidy: subsidy,
      amount: Math.round(unitPrice * duration / 60 + subsidy),
      status: 'unsettled', period: new Date().toISOString().slice(0, 7)
    };
    const rows = await serviceRest('work_orders', { method: 'POST', prefer: 'return=representation', body: JSON.stringify(row) });
    return { data: rows[0] || row };
  }
  if(action === 'volunteer.incrementOrders'){
    if(session.role !== 'volunteer') throw publicError('仅志愿者可以更新本人服务次数', 403);
    const volunteer = await ownVolunteer(session);
    const rows = await serviceRest('volunteers?id=' + encodeURIComponent('eq.' + volunteer.id)
      + '&org_id=' + encodeURIComponent('eq.' + session.org_id), {
      method: 'PATCH', prefer: 'return=representation',
      body: JSON.stringify({ total_orders: (Number(volunteer.total_orders) || 0) + 1 })
    });
    return { data: volunteerView(rows[0] || volunteer) };
  }
  if(action === 'emergency.list'){
    const q = { org_id: 'eq.' + session.org_id, select: '*', order: 'created_at.desc', limit: resultLimit(p.limit) };
    if(session.role === 'elder' || session.role === 'family') q.elder_id = 'eq.' + session.elder_id;
    else if(session.role === 'volunteer') q.volunteer_id = 'eq.' + session.volunteer_id;
    else throw publicError('无权读取应急事件', 403);
    if(p.status) q.status = 'eq.' + limitedText(p.status, 30);
    return { data: await serviceList('emergency_events', q) };
  }
  throw publicError('不支持的数据操作', 400);
}

app.post('/api/public/data', async (req, res) => {
  try{
    const body = req.body || {};
    const action = limitedText(body.action, 60);
    const session = await requirePublicSession(req);
    res.json(await handlePublicData(session, action, body.params));
  }catch(e){ res.status(e.status || 502).json({ error: { message: e.message || '公共端数据请求失败' } }); }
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

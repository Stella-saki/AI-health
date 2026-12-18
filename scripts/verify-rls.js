/* P4 实测：匿名拒绝 + A/B 多机构隔离 + 公共端最小权限
 * 前置：先执行 supabase/migrate-v9-rls.sql，并重启 server/index.js
 * 用法：node scripts/verify-rls.js
 * 仅使用 .env 中的 service_role；不会打印密码、令牌或 service_role。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
try{
  const envFile = path.join(ROOT, '.env');
  if(fs.existsSync(envFile)){
    fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if(m && !process.env[m[1]]) process.env[m[1]] = m[2];
    });
  }
}catch(e){}

const cfgText = fs.readFileSync(path.join(ROOT, 'deploy-config.js'), 'utf8');
const URL = process.env.SUPABASE_URL || (cfgText.match(/url:\s*'([^']+)'/) || [])[1];
const PUBLISHABLE = process.env.SUPABASE_PUBLISHABLE_KEY || (cfgText.match(/key:\s*'([^']+)'/) || [])[1];
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
const API = String(process.env.PUBLIC_API_BASE || 'http://localhost:3000').replace(/\/+$/, '');
if(!URL || !PUBLISHABLE || !SERVICE) throw new Error('缺少 SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY / SUPABASE_SERVICE_ROLE_KEY');

const suffix = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const ids = {
  elderA: 'rls_a_' + suffix, elderB: 'rls_b_' + suffix,
  volunteerA: 'rls_va_' + suffix, volunteerB: 'rls_vb_' + suffix,
  taskA: crypto.randomUUID(), taskB: crypto.randomUUID(),
  medA: 'rls_ma_' + suffix
};
const codeA = 'A' + suffix.toUpperCase();
const codeB = '9' + String(Date.now()).slice(-8); // 纯数字授权码：防止被误判为手机号
const volunteerCodeA = 'VA' + suffix.toUpperCase(), volunteerCodeB = 'VB' + suffix.toUpperCase();
const userA = { email: 'rls-a-' + suffix + '@example.com', password: crypto.randomBytes(18).toString('base64url') };
const userB = { email: 'rls-b-' + suffix + '@example.com', password: crypto.randomBytes(18).toString('base64url') };
const created = { orgA: null, orgB: null, userA: null, userB: null };
let passed = 0;

function assert(condition, message){
  if(!condition) throw new Error(message);
  passed++; console.log('  ✓ ' + message);
}
async function json(resp){
  const text = await resp.text();
  try{ return text ? JSON.parse(text) : {}; }catch(e){ return { message: text }; }
}
async function rest(path, options, key){
  const opts = Object.assign({}, options || {});
  const token = key || SERVICE;
  opts.headers = Object.assign({
    apikey: token === SERVICE ? SERVICE : PUBLISHABLE,
    Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'
  }, opts.headers || {});
  const resp = await fetch(URL + '/rest/v1/' + path, opts);
  const data = await json(resp);
  return { ok: resp.ok, status: resp.status, data };
}
async function service(path, options){
  const r = await rest(path, options, SERVICE);
  if(!r.ok) throw new Error('service REST ' + path + ' → HTTP ' + r.status + ': ' + (r.data.message || r.data.error || '失败'));
  return r.data;
}
async function insert(table, row){
  const rows = await service(table, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
  return rows[0];
}
async function authRequest(path, body, admin){
  const key = admin ? SERVICE : PUBLISHABLE;
  const resp = await fetch(URL + '/auth/v1/' + path, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await json(resp);
  if(!resp.ok) throw new Error('Auth ' + path + ' → HTTP ' + resp.status + ': ' + (data.msg || data.error_description || '失败'));
  return data;
}
async function signIn(user){
  return authRequest('token?grant_type=password', { email: user.email, password: user.password });
}
async function api(path, body, token, method){
  const resp = await fetch(API + path, {
    method: method || 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: method === 'GET' ? undefined : JSON.stringify(body || {})
  });
  const data = await json(resp);
  return { ok: resp.ok, status: resp.status, data };
}
async function publicData(token, action, params){
  const r = await api('/api/public/data', { action, params: params || {} }, token);
  return {
    ok: r.ok, status: r.status,
    data: r.data && Object.prototype.hasOwnProperty.call(r.data, 'data') ? r.data.data : r.data,
    error: r.data && r.data.error
  };
}
async function cleanup(){
  console.log('\n清理临时测试数据…');
  const orgs = [created.orgA, created.orgB].filter(Boolean);
  for(const org of orgs){
    for(const table of ['public_sessions','work_orders','care_tasks','alerts','daily_records','medications','emergency_events','volunteers','elders','care_staff','profiles']){
      try{ await service(table + '?org_id=' + encodeURIComponent('eq.' + org), { method: 'DELETE', headers: { Prefer: 'return=minimal' } }); }catch(e){}
    }
  }
  for(const id of [created.userA, created.userB].filter(Boolean)){
    try{
      await fetch(URL + '/auth/v1/admin/users/' + encodeURIComponent(id), {
        method: 'DELETE', headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE }
      });
    }catch(e){}
  }
  for(const org of orgs){
    try{ await service('orgs?id=' + encodeURIComponent('eq.' + org), { method: 'DELETE', headers: { Prefer: 'return=minimal' } }); }catch(e){}
  }
}

(async () => {
  try{
    console.log('P4 RLS 与公共端隔离验证开始');
    const orgA = await insert('orgs', { name: 'RLS 测试机构 A ' + suffix, code: 'RLS_A_' + suffix });
    const orgB = await insert('orgs', { name: 'RLS 测试机构 B ' + suffix, code: 'RLS_B_' + suffix });
    created.orgA = orgA.id; created.orgB = orgB.id;

    const authA = await authRequest('admin/users', Object.assign({ email_confirm: true }, userA), true);
    const authB = await authRequest('admin/users', Object.assign({ email_confirm: true }, userB), true);
    created.userA = authA.id; created.userB = authB.id;
    await insert('profiles', { id: authA.id, org_id: orgA.id, role: 'admin', name: '测试管理员 A' });
    await insert('profiles', { id: authB.id, org_id: orgB.id, role: 'admin', name: '测试管理员 B' });

    await insert('elders', { id: ids.elderA, org_id: orgA.id, name: '隔离测试老人 A', phone: '18800000001', invite_code: codeA });
    await insert('elders', { id: ids.elderB, org_id: orgB.id, name: '隔离测试老人 B', phone: '18800000002', invite_code: codeB });
    await insert('volunteers', { id: ids.volunteerA, org_id: orgA.id, name: '隔离测试志愿者 A', phone: '18811110001', status: 'active', access_code: volunteerCodeA });
    await insert('volunteers', { id: ids.volunteerB, org_id: orgB.id, name: '隔离测试志愿者 B', phone: '18811110002', status: 'active', access_code: volunteerCodeB });
    await insert('care_tasks', { id: ids.taskA, org_id: orgA.id, type: 'volunteer', title: 'A 机构任务', status: 'pending' });
    await insert('care_tasks', { id: ids.taskB, org_id: orgB.id, type: 'volunteer', title: 'B 机构任务', status: 'pending' });
    await insert('medications', { id: ids.medA, org_id: orgA.id, elder_id: ids.elderA, name: '隔离测试药品', stock: 2, active: true });

    console.log('\n1. 匿名与员工 JWT 隔离');
    const anon = await rest('elders?select=id,org_id', {}, PUBLISHABLE);
    assert((!anon.ok && (anon.status === 401 || anon.status === 403))
      || (anon.ok && Array.isArray(anon.data) && anon.data.length === 0), '匿名读取 elders 被拒绝或返回 0 行');
    const sessionA = await signIn(userA), sessionB = await signIn(userB);
    const tokenA = sessionA.access_token, tokenB = sessionB.access_token;
    const listA = await rest('elders?select=id,org_id', {}, tokenA);
    const listB = await rest('elders?select=id,org_id', {}, tokenB);
    assert(listA.ok && listA.data.length === 1 && listA.data[0].id === ids.elderA, 'A 员工只能看到 A 老人（HTTP ' + listA.status + ' ' + JSON.stringify(listA.data) + '）');
    assert(listB.ok && listB.data.length === 1 && listB.data[0].id === ids.elderB, 'B 员工只能看到 B 老人（HTTP ' + listB.status + ' ' + JSON.stringify(listB.data) + '）');
    const crossRead = await rest('elders?id=' + encodeURIComponent('eq.' + ids.elderB) + '&select=id', {}, tokenA);
    assert(crossRead.ok && crossRead.data.length === 0, 'A 按 ID 读取 B 老人返回 0 行');
    const crossUpdate = await rest('elders?id=' + encodeURIComponent('eq.' + ids.elderB), {
      method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: '越权' })
    }, tokenA);
    assert(crossUpdate.ok && crossUpdate.data.length === 0, 'A 更新 B 老人影响 0 行');
    const crossInsert = await rest('elders', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ id: 'rls_cross_' + suffix, org_id: orgB.id, name: '越权老人' })
    }, tokenA);
    assert(!crossInsert.ok, 'A 向 B 机构插入老人被 RLS 拒绝');
    const noSessionRead = await rest('public_sessions?select=id', {}, tokenA);
    assert(!noSessionRead.ok, '员工 JWT 也不能读取公共端令牌哈希表');

    console.log('\n2. 本机构员工 CRUD');
    const ownId = 'rls_own_' + suffix;
    const ownInsert = await rest('elders', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ id: ownId, org_id: orgA.id, name: 'A 本机构 CRUD' })
    }, tokenA);
    assert(ownInsert.ok && ownInsert.data.length === 1, 'A 可新增本机构老人');
    const ownUpdate = await rest('elders?id=' + encodeURIComponent('eq.' + ownId), {
      method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: '良好' })
    }, tokenA);
    assert(ownUpdate.ok && ownUpdate.data.length === 1 && ownUpdate.data[0].status === '良好', 'A 可更新本机构老人');
    const ownDelete = await rest('elders?id=' + encodeURIComponent('eq.' + ownId), {
      method: 'DELETE', headers: { Prefer: 'return=representation' }
    }, tokenA);
    assert(ownDelete.ok && ownDelete.data.length === 1, 'A 可删除本机构老人');

    console.log('\n3. 老人与家属公共会话');
    const noToken = await publicData(null, 'elder.get');
    assert(noToken.status === 401, '无令牌调用公共数据 API 返回 401');
    const wrongCode = await api('/api/public/elder/activate', { code: 'NOT-EXIST' });
    assert(wrongCode.status === 403, '错误老人授权码不能激活');
    const elderAuth = await api('/api/public/elder/activate', { code: codeA });
    assert(elderAuth.ok && elderAuth.data.elder.id === ids.elderA, '老人授权码由服务端校验并签发会话');
    const elderToken = elderAuth.data.token;
    const elderGet = await publicData(elderToken, 'elder.get', { id: ids.elderB, orgId: orgB.id });
    assert(elderGet.ok && elderGet.data.id === ids.elderA && elderGet.data.org_id === orgA.id, '篡改 id/orgId 后老人仍只能读取本人 A 档案（HTTP ' + elderGet.status + ' ' + JSON.stringify(elderGet.data) + '）');
    const alertInsert = await publicData(elderToken, 'alert.insert', { elderId: ids.elderB, orgId: orgB.id, type: 'emergency', text: '隔离验证告警' });
    assert(alertInsert.ok && alertInsert.data.elder_id === ids.elderA && alertInsert.data.org_id === orgA.id, '老人告警的 elder_id/org_id 由服务端强制写入');
    const alertList = await publicData(elderToken, 'alert.list', { elderId: ids.elderB });
    assert(alertList.ok && alertList.data.length === 1 && alertList.data[0].elder_id === ids.elderA, '老人只能列出本人告警');
    const alertForB = await rest('alerts?select=id&elder_id=' + encodeURIComponent('eq.' + ids.elderA), {}, tokenB);
    assert(alertForB.ok && alertForB.data.length === 0, 'B 员工看不到 A 老人告警');
    const dailyInsert = await publicData(elderToken, 'daily.insert', { elderId: ids.elderB, type: 'checkin', content: '隔离验证记录' });
    assert(dailyInsert.ok && dailyInsert.data.elder_id === ids.elderA && dailyInsert.data.org_id === orgA.id, '老人日常记录只能写入本人机构');
    const medTake = await publicData(elderToken, 'medication.take', { id: ids.medA, stock: 999 });
    assert(medTake.ok && medTake.data.stock === 1, '服药打卡由服务端扣减 1，忽略伪造库存');
    const familyAuth = await api('/api/public/family/bind', { credential: codeB });
    assert(familyAuth.ok && familyAuth.data.elder.id === ids.elderB, '家属授权码绑定由服务端校验');
    const familyForbidden = await publicData(familyAuth.data.token, 'care_task.accept', { id: ids.taskA });
    assert(familyForbidden.status === 403, '家属会话不能执行志愿者接单');

    console.log('\n4. 志愿者最小权限');
    const volLogin = await api('/api/public/volunteer/login', { identity: ids.volunteerA, accessCode: volunteerCodeA });
    assert(volLogin.ok && volLogin.data.volunteer.id === ids.volunteerA && !volLogin.data.volunteer.access_code, '志愿者登录成功且响应不回传口令');
    const volToken = volLogin.data.token;
    const volTasks = await publicData(volToken, 'care_task.list');
    assert(volTasks.ok && volTasks.data.some(x => x.id === ids.taskA) && !volTasks.data.some(x => x.id === ids.taskB), '志愿者任务列表包含 A、排除 B');
    const crossAccept = await publicData(volToken, 'care_task.accept', { id: ids.taskB, volunteerId: ids.volunteerA });
    assert(crossAccept.status === 409 || crossAccept.status === 404, 'A 志愿者不能接取 B 机构任务');
    const accept = await publicData(volToken, 'care_task.accept', { id: ids.taskA, volunteerId: ids.volunteerB });
    assert(accept.ok && accept.data.volunteer_id === ids.volunteerA && accept.data.org_id === orgA.id, '接单身份与机构由服务端覆盖伪造字段');
    const done = await publicData(volToken, 'care_task.update', { id: ids.taskA, status: 'done', recordContent: '隔离验证完成', durationMin: 30 });
    assert(done.ok && done.data.status === 'done', '志愿者可完成本人已接任务');
    const workOrder = await publicData(volToken, 'work_order.insert', { taskId: ids.taskA, amount: 999999 });
    assert(workOrder.ok && workOrder.data.volunteer_id === ids.volunteerA && workOrder.data.amount === 25, '收益工单归属与金额由服务端计算');
    const orders = await publicData(volToken, 'work_order.list');
    assert(orders.ok && orders.data.length === 1 && orders.data[0].volunteer_id === ids.volunteerA, '志愿者只能读取本人收益工单');
    const logout = await api('/api/public/logout', {}, elderToken);
    const afterLogout = await publicData(elderToken, 'elder.get');
    assert(logout.ok && afterLogout.status === 401, '退出后公共端令牌立即失效');

    console.log('\n验证完成：' + passed + ' 项全部通过。');
  }catch(e){
    console.error('\n✗ 验证失败：' + e.message);
    process.exitCode = 1;
  }finally{
    await cleanup();
  }
})();

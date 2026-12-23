/* ============================================================
 * 暖阳伴 · 演示管理员账号初始化
 * 用法：node scripts/provision-admin.js
 * 作用：确保 admin@nuanyangban.com / 123456 是真实的 Supabase Auth 用户，
 *       并 upsert 对应的 profiles 记录（role=admin, org_id=默认机构）。
 * 依赖：.env 中的 SUPABASE_SERVICE_ROLE_KEY（只在本地/服务端使用，绝不下发前端）
 * 可重复执行，幂等。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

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
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
const ORG_ID = process.env.DEFAULT_ORG_ID || 'ec502e15-db02-44b1-b668-4cf1009a74ee';
const EMAIL = process.env.DEMO_ADMIN_EMAIL || 'admin@nuanyangban.com';
const PASSWORD = process.env.DEMO_ADMIN_PASSWORD || '123456';

if(!URL || !SERVICE){
  console.error('缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY（应放在 .env）');
  process.exit(1);
}

async function json(resp){
  const text = await resp.text();
  try{ return { ok: resp.ok, status: resp.status, data: text ? JSON.parse(text) : {} }; }
  catch(e){ return { ok: resp.ok, status: resp.status, data: { message: text } }; }
}
async function main(){
  const authHeaders = { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, 'Content-Type': 'application/json' };

  // 1. 找已有用户
  const listResp = await fetch(URL + '/auth/v1/admin/users?per_page=200', { headers: authHeaders });
  const listData = await json(listResp);
  if(!listData.ok){ throw new Error('读取 Auth 用户失败: HTTP ' + listData.status + ' ' + JSON.stringify(listData.data).slice(0, 300)); }
  let user = (listData.data.users || []).find(u => String(u.email || '').toLowerCase() === EMAIL.toLowerCase());

  // 2. 没有就创建，有就重置演示密码
  if(!user){
    const createResp = await fetch(URL + '/auth/v1/admin/users', {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ email: EMAIL, password: PASSWORD, email_confirm: true, user_metadata: { name: '系统管理员' } })
    });
    const createData = await json(createResp);
    if(!createData.ok){ throw new Error('创建 Auth 用户失败: HTTP ' + createData.status + ' ' + JSON.stringify(createData.data).slice(0, 300)); }
    user = createData.data;
    console.log('✓ 已创建 Auth 用户:', user.email, user.id);
  }else{
    const updResp = await fetch(URL + '/auth/v1/admin/users/' + user.id, {
      method: 'PUT', headers: authHeaders,
      body: JSON.stringify({ password: PASSWORD, email_confirm: true, user_metadata: { name: '系统管理员' } })
    });
    if(!updResp.ok){
      const t = await updResp.text();
      throw new Error('重置演示密码失败: HTTP ' + updResp.status + ' ' + t.slice(0, 300));
    }
    console.log('✓ Auth 用户已存在，已重置演示密码:', user.email, user.id);
  }

  // 3. upsert profiles（org_id -> 默认机构；role=admin）
  const profile = { id: user.id, org_id: ORG_ID, role: 'admin', name: '系统管理员' };
  const pr = await fetch(URL + '/rest/v1/profiles', {
    method: 'POST',
    headers: { ...authHeaders, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify(profile)
  });
  if(!pr.ok){
    const t = await pr.text();
    throw new Error('写入 profiles 失败: HTTP ' + pr.status + ' ' + t.slice(0, 300));
  }
  console.log('✓ profiles 已写入: role=admin, org_id=' + ORG_ID);
  console.log('完成。登录账号: ' + EMAIL + ' （密码按 DEMO_ADMIN_PASSWORD，默认 123456）');
}
main().catch(e => { console.error('初始化失败:', e.message); process.exit(1); });

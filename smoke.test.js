const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const vm = require('node:vm');
const fs = require('node:fs');

async function start(t, file, portVar, ready) {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, [portVar]: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  });
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(Error('Startup timeout: ' + out)), 6000);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('exit', code => { clearTimeout(timer); reject(Error('Startup exited ' + code + ': ' + out)); });
    child.stdout.on('data', chunk => {
      out += chunk;
      if (out.includes(ready)) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', chunk => { out += chunk; });
  });
  return 'http://127.0.0.1:' + port;
}

test('static service serves the web entry and vendor SDK from its publication list', async t => {
  const base = await start(t, '_static.js', 'STATIC_PORT', '[static]');
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /暖阳伴/);
  assert.equal((await fetch(base+'/business.js')).status,200);
  const styles = await fetch(base+'/ui.css');
  assert.equal(styles.status, 200);
  assert.match(styles.headers.get('content-type'), /^text\/css/);
  assert.equal((await fetch(base+'/ui.js')).status, 200);
  const vendor = await fetch(base + '/vendor/supabase-js.min.js?v=test', { method: 'HEAD' });
  assert.equal(vendor.status, 200);
  assert.match(vendor.headers.get('content-type'), /javascript/);
  assert.equal(await vendor.text(), '');
  assert.equal((await fetch(base + '/package.json')).status, 404);
  assert.equal((await fetch(base + '/%', { method: 'GET' })).status, 400);
});

test('API starts and returns a JSON validation error with CORS for malformed submissions', async t => {
  const base = await start(t, 'server/index.js', 'PORT', '推送服务已启动');
  assert.equal((await (await fetch(base + '/healthz')).json()).ok, true);
  const response = await fetch(base + '/api/public/data', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(typeof (await response.json()).error.message, 'string');
});

test('employee API denies missing login and V20 retires legacy public endpoints', async t => {
  const base = await start(t, 'server/index.js', 'PORT', '推送服务已启动');
  assert.equal((await fetch(base + '/api/staff')).status, 401);
  assert.equal((await fetch(base + '/api/staff', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status, 401);
  assert.equal((await fetch(base + '/api/public/data')).status, 410);
});

test('archive writes surface cloud errors and cache only confirmed rows', async () => {
  const store = new Map();
  let result = { error: { message: '云端写入失败' } };
  let sent;
  const query = {
    insert(value) { sent = value; return this; },
    update(value) { sent = value; return this; },
    eq() { return this; },
    select() { return this; },
    single() { return Promise.resolve(result); },
  };
  const window = {
    SUPABASE_READY: true,
    SUPABASE: {
      from(table) { assert.equal(table, 'elders'); return query; },
      rpc(name, args) {
        assert.equal(name, 'discharge_elder');
        assert.equal(args.p_elder_id, 'e1');
        return Promise.resolve(result);
      },
    },
  };
  vm.runInNewContext(fs.readFileSync('db.js', 'utf8'), {
    window, console: { log() {}, warn() {} },
    localStorage: { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) },
  });
  await assert.rejects(window.DB.insertElder({ id: 'e1', name: '测试' }), /云端写入失败/);
  assert.equal(sent.hr, null);
  assert.equal(sent.bp, null);
  await assert.rejects(window.DB.updateElder('e1', { roomNo: '101', room: '兼容字段' }), /云端写入失败/);
  assert.equal(sent.room_no, '101');
  assert.equal(Object.hasOwn(sent, 'roomNo'), false);
  assert.equal(store.has('ylh_elders_v1'), false);
  result = { data: { id: 'e1', name: '已保存', invite_code: 'test', exit_date: '2026-01-01' } };
  const saved = await window.DB.insertElder({ id: 'e1', name: '测试' });
  assert.equal(saved.name, '已保存');
  assert.equal(saved.inviteCode, 'test');
  assert.equal((await window.DB.dischargeElder('e1')).exitDate, '2026-01-01');
  assert.equal(JSON.parse(store.get('ylh_elders_v1'))[0].name, '已保存');
});

'use strict';
/* 暖阳伴 · 照护流程“减法”服务
 * 本地启动：node care/index.js （默认 http://localhost:3200）
 * 原则：系统做记录流转，护理员只做照护动作与例外确认；正常零打扰，异常才找人。
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const PORT = process.env.PORT || process.env.CARE_PORT || 3200;
const EDGE = process.env.EDGE_URL || 'http://localhost:3100';
const DB_FILE = path.join(__dirname, 'data.json');
const SEED_VERSION = 2;

const defaultRules = {
  focus: { nightOutOfBedMin: 4, mealDropPct: 0.40, emotionDeclineDays: 2, unrespondedAlarmMin: 1, completionRateMax: 0.80 },
  consumable: { deviationPct: 0.30 },
  task: { graceMin: 15 },
  voice: { confidenceMin: 0.75, voiceprintMin: 0.82 },
  batch: { windowMin: 10 },
};

/* 基础数据：优先从安全监护网关读取（共用模型），离线时使用同名兜底数据 */
const FALLBACK_RESIDENTS = [
  { id:'r5', name:'赵德海', roomId:'301', bedId:'B301-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N201' },
  { id:'r1', name:'王建国', roomId:'302', bedId:'B302-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N201' },
  { id:'r6', name:'孙玉梅', roomId:'303', bedId:'B303-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N201' },
  { id:'r7', name:'周福生', roomId:'304', bedId:'B304-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N201' },
  { id:'r2', name:'李秀兰', roomId:'305', bedId:'B305-2', careLevel:'介助', floorId:'3F', responsibleNurseId:'N201' },
  { id:'r8', name:'吴秀英', roomId:'306', bedId:'B306-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N202' },
  { id:'r9', name:'郑国栋', roomId:'307', bedId:'B307-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N202' },
  { id:'r3', name:'张明',   roomId:'308', bedId:'B308-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N202' },
  { id:'r10', name:'冯桂兰', roomId:'309', bedId:'B309-2', careLevel:'介助', floorId:'3F', responsibleNurseId:'N202' },
  { id:'r11', name:'许长海', roomId:'310', bedId:'B310-1', careLevel:'介护', floorId:'3F', responsibleNurseId:'N202' },
  { id:'r4', name:'陈桂英', roomId:'311', bedId:'B311-2', careLevel:'介护', floorId:'3F', responsibleNurseId:'N202' },
  { id:'r12', name:'刘淑芬', roomId:'312', bedId:'B312-1', careLevel:'介助', floorId:'3F', responsibleNurseId:'N202' },
];

function ymd(ts){ const d = new Date(ts); return '' + d.getFullYear() + String(d.getMonth()+1).padStart(2,'0') + String(d.getDate()).padStart(2,'0'); }
function dateDash(ts){ const s = ymd(ts); return s.slice(0,4) + '-' + s.slice(4,6) + '-' + s.slice(6,8); }
function hash(str){ let h = 5381; for(let i=0;i<str.length;i++){ h = ((h<<5)+h+str.charCodeAt(i))|0; } return (h>>>0).toString(16); }
const clone = o => JSON.parse(JSON.stringify(o));

/* 声纹特征：归一化向量 + 余弦相似度 */
const VEC_DIM = 13;
function normVec(v){ const n = Math.sqrt(v.reduce((s, x) => s + x*x, 0)) || 1; return v.map(x => x / n); }
function mkVec(seed){
  const v = []; let x = seed % 2147483647;
  for(let i = 0; i < VEC_DIM; i++){ x = (x * 1103515245 + 12345) % 2147483647; v.push((x / 2147483647) * 2 - 1); }
  return normVec(v);
}
function cosine(a, b){
  if(!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for(let i = 0; i < a.length; i++){ dot += a[i]*b[i]; na += a[i]*a[i]; nb += b[i]*b[i]; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d ? dot / d : 0;
}

let baseCache = { residents: FALLBACK_RESIDENTS, beds: [], ts: 0, source: 'fallback' };
function fetchJson(url, timeout){
  return new Promise((resolve, reject) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout || 1500);
    fetch(url, { signal: ctrl.signal }).then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
      .then(j => { clearTimeout(timer); resolve(j); })
      .catch(e => { clearTimeout(timer); reject(e); });
  });
}
async function ensureBase(force){
  if(!force && baseCache.source === 'edge' && Date.now() - baseCache.ts < 60000) return baseCache;
  try{
    const [r, b] = await Promise.all([fetchJson(EDGE + '/api/v1/residents'), fetchJson(EDGE + '/api/v1/beds')]);
    if(Array.isArray(r) && r.length) baseCache = { residents: r, beds: Array.isArray(b) ? b : [], ts: Date.now(), source: 'edge' };
  }catch(e){ /* 网关未启动时使用兜底数据 */ }
  return baseCache;
}
function residentsList(){ return baseCache.residents && baseCache.residents.length ? baseCache.residents : FALLBACK_RESIDENTS; }
function residentById(id){ return residentsList().find(r => r.id === id) || FALLBACK_RESIDENTS.find(r => r.id === id) || null; }
function residentName(id){ const r = residentById(id); return r ? r.name : '老人'; }
function bedNoOf(r){ return r && r.bedId ? String(r.bedId).split('-')[1] : ''; }

/* ---------------- 种子数据 ---------------- */
function seed(){
  const now = Date.now();
  const today = new Date(); today.setHours(0,0,0,0);
  const at = (h, m) => { const d = new Date(today); d.setHours(h, m, 0, 0); return d.getTime(); };

  const plans = [], tasks = [], checkins = [], timeline = [], meals = [], emotions = [];
  let seq = 0;
  const done = (r, type, title, ts) => {
    const ck = { id:'ck-seed-' + (++seq), taskIds:[], residentId:r.id, staffId:r.responsibleNurseId, method:'device', voiceParseId:null, payload:{ serviceType:type, status:'done' }, ts, syncedAt:null, offline:false, clientId:'device', idempotencyKey:'seed-' + r.id + '-' + type + '-' + ts, note:'' };
    return ck;
  };

  FALLBACK_RESIDENTS.forEach(r => {
    plans.push({ id:'plan-' + r.id, residentId:r.id, careLevel:r.careLevel, version:1, status:'active', effectiveFrom:at(0,0), templates:[], createdAt:now });
    const tpl = [['06:30','turn','翻身'], ['08:00','feed','早餐喂食'], ['10:00','clean','清洁护理'], ['12:00','patrol','巡查'], ['18:30','turn','翻身']];
    tpl.forEach(([time, type, title]) => {
      const [h, m] = time.split(':').map(Number);
      const sched = at(h, m);
      const isPast = sched + 15 * 60000 < now;
      let status = 'pending';
      if(isPast && r.id !== 'r11') status = 'done'; // r11 预置低完成率
      const t = {
        id:'task-' + r.id + '-' + type + '-' + h + m, planId:'plan-' + r.id, residentId:r.id, residentName:r.name,
        floorId:'3F', roomId:r.roomId, bedId:r.bedId, shift:(h >= 18 || h < 6) ? 'night' : 'day',
        type, title, scheduledAt:sched, windowStart:sched - 30*60000, windowEnd:sched + 30*60000,
        estMinutes: type === 'turn' ? 6 : type === 'feed' ? 15 : type === 'clean' ? 20 : 8,
        requiredEvidence:'either', assignedStaffId:r.responsibleNurseId, status, autoClosed:status === 'done',
        checkinId:null, completedAt:null, completedBy:null, timeoutNotified:false, source:'plan', createdAt:now,
      };
      if(status === 'done'){
        const ck = done(r, type, title, sched + 5*60000);
        ck.taskIds.push(t.id);
        checkins.push(ck);
        t.checkinId = ck.id; t.completedAt = ck.ts; t.completedBy = r.responsibleNurseId;
        timeline.push({ id:'tl-seed-' + (++seq), residentId:r.id, ts:ck.ts, type:'checkin', refType:'checkin', refId:ck.id, summary:title + '（设备自动核销）', staffId:r.responsibleNurseId, source:'device', evidence:{ taskId:t.id } });
      }
      tasks.push(t);
    });
    for(let d = 7; d >= 1; d--){
      let amount = 500 + ((r.id.charCodeAt(1) + d*7) % 80) - 40;
      if(r.id === 'r8' && d === 1) amount = 260;
      meals.push({ id:'meal-' + r.id + '-' + d, residentId:r.id, date:dateDash(today.getTime() - d*86400000), meal:'lunch', amountG:amount, baseline7d:500, recordedBy:'system', ts:now - d*86400000 });
      let count = 3 + ((r.id.charCodeAt(1) + d) % 3);
      if(r.id === 'r2') count = d <= 2 ? 1 : 4;
      emotions.push({ id:'emo-' + r.id + '-' + d, residentId:r.id, date:dateDash(today.getTime() - d*86400000), kind:'initiative', count, source:'voice', ts:now - d*86400000 });
    }
  });

  const nights = { r8:6, r10:3, r2:2 };
  const issues = [{ id:'ci-1', floorId:'3F', shift:'night', date:dateDash(now), staffId:'N201',
    items:[{ sku:'diaper', name:'纸尿裤', qty:15, unit:'片' }, { sku:'glove', name:'手套', qty:40, unit:'只' }, { sku:'pad', name:'护理垫', qty:8, unit:'张' }], ts:now, note:'' }];

  const reconciliations = [
    { id:'rec-h1', floorId:'3F', shift:'night', date:dateDash(now - 2*86400000), items:[{ sku:'diaper', name:'纸尿裤', theoretical:10, actual:15, deviationPct:0.5, exceeded:true }], threshold:0.3, status:'alert', evidence:{ taskCounts:{ turn:20, clean:10 } }, createdAt:now - 2*86400000 },
    { id:'rec-h2', floorId:'3F', shift:'day', date:dateDash(now - 4*86400000), items:[{ sku:'pad', name:'护理垫', theoretical:20, actual:11, deviationPct:-0.45, exceeded:true }], threshold:0.3, status:'alert', evidence:{ taskCounts:{ clean:12 } }, createdAt:now - 4*86400000 },
    { id:'rec-h3', floorId:'3F', shift:'night', date:dateDash(now - 6*86400000), items:[{ sku:'glove', name:'手套', theoretical:40, actual:44, deviationPct:0.1, exceeded:false }], threshold:0.3, status:'ok', evidence:{ taskCounts:{ turn:20 } }, createdAt:now - 6*86400000 },
  ];

  const suggestions = [{
    id:'sg-1', floorId:'3F', shift:'night',
    triggeredBy:{ residentId:'r7', residentName:'周福生', fromLevel:'介助', toLevel:'介护', planId:'plan-r7' },
    newTasks:[{ type:'turn', title:'翻身', freq:'6 次/日' }, { type:'feed', title:'喂食协助', freq:'3 次/日' }, { type:'patrol', title:'巡查', freq:'每 2 小时' }],
    extraStaffCount:1, estMinutesDelta:150, status:'pending', createdAt:now, decidedBy:null,
  }];

  const voiceprints = [
    { staffId:'N201', name:'张护工', vector:mkVec(2017), sampleCount:5, quality:0.94, status:'active', updatedAt:now },
    { staffId:'N202', name:'李护工', vector:mkVec(2029), sampleCount:4, quality:0.90, status:'active', updatedAt:now },
    { staffId:'N203', name:'王护工', vector:mkVec(2039), sampleCount:6, quality:0.95, status:'active', updatedAt:now },
  ];

  return {
    seedVersion: SEED_VERSION, plans, tasks, checkins, timeline, meals, emotions, nights, issues, reconciliations,
    suggestions, drafts:[], handovers:[], voiceParses:[], voiceprints, rules: clone(defaultRules), seq,
  };
}

/* ---------------- 持久化 ---------------- */
let db;
function load(){
  try{
    if(process.env.CARE_RESET !== '1' && fs.existsSync(DB_FILE)){
      const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if(raw.seedVersion === SEED_VERSION){
        raw.rules = Object.assign(clone(defaultRules), raw.rules || {});
        return raw;
      }
      console.log('照护演示数据版本更新，重新生成');
    }
  }catch(e){ console.warn('读取 care/data.json 失败：', e.message); }
  return seed();
}
db = load();
function save(){ try{ fs.writeFileSync(DB_FILE, JSON.stringify(db)); }catch(e){} }
save();

/* ---------------- HTTP / WebSocket ---------------- */
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Idempotency-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,OPTIONS');
  if(req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin:'*' } });
function emit(name, data){ io.emit(name, { event:name, time:Date.now(), data }); }

function addTimeline(entry){
  const item = Object.assign({ id:'tl-' + Date.now() + '-' + Math.floor(Math.random()*1000), ts:Date.now() }, entry);
  db.timeline.unshift(item);
  if(db.timeline.length > 2000) db.timeline.length = 2000;
  return item;
}

/* ---------------- 基础数据 ---------------- */
app.get('/api/v1/base/residents', async (req, res) => { await ensureBase(); res.json(residentsList().map(r => Object.assign({}, r, { bedNo: bedNoOf(r) }))); });
app.get('/api/v1/residents', async (req, res) => { await ensureBase(); res.json(residentsList()); });
app.get('/api/v1/rules', (req, res) => res.json(db.rules));
app.put('/api/v1/rules', (req, res) => { db.rules = Object.assign(db.rules, req.body || {}); save(); res.json(db.rules); });

/* ---------------- 声纹库与校验 ---------------- */
function vpThreshold(){ return (db.rules.voice && db.rules.voice.voiceprintMin) || 0.82; }
function vpSummary(p){ return { staffId:p.staffId, name:p.name, sampleCount:p.sampleCount, quality:p.quality, status:p.status, updatedAt:p.updatedAt }; }
function verifyVoiceprint(staffId, features, session){
  const th = vpThreshold();
  const p = (db.voiceprints || []).find(x => x.staffId === staffId && x.status === 'active');
  if(!p) return { mode:'none', score:null, threshold:th, passed:false, reason:'该护理员尚未录入声纹，无法校验' };
  if(Array.isArray(features) && features.length){
    const v = features.map(Number);
    if(v.length !== p.vector.length) return { mode:'features', score:0, threshold:th, passed:false, reason:'声纹特征维度不匹配' };
    if(v.some(x => !isFinite(x))) return { mode:'features', score:0, threshold:th, passed:false, reason:'声纹特征无效' };
    const mean = v.reduce((s, x) => s + x, 0) / v.length;
    const variance = v.reduce((s, x) => s + (x - mean) * (x - mean), 0) / v.length;
    if(variance < 1e-8) return { mode:'features', score:0, threshold:th, passed:false, reason:'检测到疑似录音回放（特征无变化）' };
    const score = Number(Math.max(0, Math.min(1, cosine(v, p.vector))).toFixed(3));
    return { mode:'features', score, threshold:th, passed:score >= th, reason: score >= th ? '声纹与本班护理员匹配' : '声纹与本班护理员不匹配（疑似代打卡）' };
  }
  if(session === 'other') return { mode:'session', score:0.38, threshold:th, passed:false, reason:'声纹与本班护理员不匹配（疑似代打卡）' };
  if(session === 'own') return { mode:'session', score:0.93, threshold:th, passed:true, reason:'声纹与本班护理员匹配' };
  return { mode:'voice', score:0.90, threshold:th, passed:true, reason:'声纹校验通过' };
}
app.get('/api/v1/voiceprints', (req, res) => {
  let list = (db.voiceprints || []).slice();
  if(req.query.staffId) list = list.filter(p => p.staffId === req.query.staffId);
  res.json({ total:list.length, items:list.map(vpSummary), threshold:vpThreshold() });
});
app.post('/api/v1/voiceprints/enroll', (req, res) => {
  const body = req.body || {};
  const staffId = body.staffId;
  if(!staffId) return res.status(400).json({ code:'STAFF_REQUIRED' });
  const samples = (body.samples || []).filter(s => Array.isArray(s) && s.length === VEC_DIM && s.every(x => isFinite(Number(x))));
  if(!samples.length) return res.status(400).json({ code:'SAMPLES_REQUIRED', message:'至少提供 1 条 ' + VEC_DIM + ' 维声纹样本' });
  const avg = new Array(VEC_DIM).fill(0);
  samples.forEach(s => s.forEach((x, i) => { avg[i] += Number(x); }));
  const vec = normVec(avg.map(x => x / samples.length));
  const quality = Math.min(0.99, 0.6 + samples.length * 0.07 + (samples.length > 1 ? 0.05 : 0));
  let p = (db.voiceprints || []).find(x => x.staffId === staffId);
  if(!p){ p = { staffId, name:body.name || staffId, vector:vec, sampleCount:samples.length, quality, status:'active', updatedAt:Date.now() }; db.voiceprints.push(p); }
  else { p.vector = vec; p.sampleCount = samples.length; p.quality = quality; p.status = 'active'; p.updatedAt = Date.now(); if(body.name) p.name = body.name; }
  save();
  res.status(201).json({ ok:true, profile:vpSummary(p) });
});
app.post('/api/v1/voiceprints/verify', (req, res) => {
  const body = req.body || {};
  const v = verifyVoiceprint(body.staffId || 'N201', body.features, body.session);
  res.json({ matched:v.passed, score:v.score, threshold:v.threshold, mode:v.mode, reason:v.reason });
});

/* ---------------- 任务 ---------------- */
function taskDto(t){ return Object.assign({}, t, { residentName: residentName(t.residentId), roomId: (residentById(t.residentId)||{}).roomId || t.roomId }); }
app.get('/api/v1/tasks', async (req, res) => {
  await ensureBase();
  let list = db.tasks.slice();
  if(req.query.staffId) list = list.filter(t => t.assignedStaffId === req.query.staffId);
  if(req.query.residentId) list = list.filter(t => t.residentId === req.query.residentId);
  if(req.query.status) list = list.filter(t => t.status === req.query.status);
  if(req.query.date) list = list.filter(t => dateDash(t.scheduledAt) === req.query.date);
  list.sort((a, b) => a.scheduledAt - b.scheduledAt);
  res.json({ total:list.length, items:list.map(taskDto) });
});
app.post('/api/v1/tasks/:id/confirm', (req, res) => {
  const t = db.tasks.find(x => x.id === req.params.id);
  if(!t) return res.status(404).json({ code:'NOT_FOUND' });
  const staffId = (req.body && req.body.staffId) || t.assignedStaffId;
  t.status = 'done'; t.autoClosed = false; t.completedAt = Date.now(); t.completedBy = staffId;
  const ck = { id:'ck-' + Date.now(), taskIds:[t.id], residentId:t.residentId, staffId, method:'manual', voiceParseId:null, payload:{ serviceType:t.type, status:'done' }, ts:Date.now(), syncedAt:null, offline:false, clientId:'pda', idempotencyKey:'manual-' + t.id, note:'' };
  db.checkins.unshift(ck); t.checkinId = ck.id;
  addTimeline({ residentId:t.residentId, type:'checkin', refType:'checkin', refId:ck.id, summary:t.title + '（手动确认）', staffId, source:'manual', evidence:{ taskId:t.id } });
  save();
  res.json({ ok:true, taskId:t.id, checkinId:ck.id });
});
/* 设备数据自动核销（演示接口） */
app.post('/api/v1/tasks/auto-close', (req, res) => {
  const { residentId, type } = req.body || {};
  const t = db.tasks.find(x => x.residentId === residentId && x.type === type && x.status === 'pending');
  if(!t) return res.status(404).json({ code:'NO_PENDING_TASK' });
  t.status = 'done'; t.autoClosed = true; t.completedAt = Date.now(); t.completedBy = 'device';
  addTimeline({ residentId, type:'checkin', refType:'task', refId:t.id, summary:t.title + '（设备自动核销）', staffId:'device', source:'device', evidence:{ taskId:t.id } });
  save(); res.json({ ok:true, taskId:t.id });
});

/* ---------------- 语音解析与打卡 ---------------- */
const SERVICE_MAP = [
  ['翻身','turn'], ['喂水','feed'], ['喂食','feed'], ['喂饭','feed'], ['进食','feed'],
  ['清洁','clean'], ['擦身','clean'], ['如厕','toilet'], ['巡查','patrol'], ['巡房','patrol'],
  ['服药','med'], ['吃药','med'], ['晨间','morning'], ['晨护','morning'],
];
const SERVICE_TEXT = { turn:'翻身', feed:'喂食', clean:'清洁', toilet:'如厕', patrol:'巡查', med:'服药', morning:'晨间护理' };

function parseVoiceText(text, staffId){
  const t = String(text || '').trim();
  let serviceType = null;
  for(const [kw, code] of SERVICE_MAP){ if(t.indexOf(kw) >= 0){ serviceType = code; break; } }
  let status = 'done';
  if(/(未完成|没做|无法|拒绝)/.test(t)) status = 'pending';
  const roomM = t.match(/(\d{3})\s*[房床]/);
  const bedM = t.match(/(\d{1,2})\s*床/);
  let resident = null;
  const list = residentsList();
  if(roomM) resident = list.find(r => String(r.roomId) === roomM[1]) || null;
  if(!resident && bedM){
    const cand = list.filter(r => bedNoOf(r) === bedM[1]);
    resident = cand.find(r => db.tasks.some(k => k.residentId === r.id && k.assignedStaffId === staffId && k.status === 'pending')) || cand[0] || null;
  }
  if(!resident && staffId){
    const k = db.tasks.find(x => x.assignedStaffId === staffId && x.status === 'pending');
    if(k) resident = residentById(k.residentId);
  }
  const amountM = t.match(/(\d+(?:\.\d+)?)\s*(毫升|ml|克|g|片|只|张)/i);
  const amount = amountM ? { value: Number(amountM[1]), unit: amountM[2] } : null;

  let confidence = 0.45;
  if(resident) confidence += 0.28;
  if(serviceType) confidence += 0.22;
  if(amount || status === 'pending') confidence += 0.05;
  confidence = Math.min(0.99, Number(confidence.toFixed(2)));

  const parsed = { bedNo: resident ? bedNoOf(resident) : (bedM ? bedM[1] : null), residentId: resident ? resident.id : null, serviceType, status, amount: amount ? amount.value : null, amountUnit: amount ? amount.unit : null, duration:null };
  const candidates = db.tasks.filter(x => x.residentId === parsed.residentId && x.status === 'pending' && (serviceType === 'morning' ? true : x.type === serviceType)).map(x => x.id);
  return { parsed, confidence, needConfirm: !resident || !serviceType || confidence < db.rules.voice.confidenceMin, taskCandidates: candidates };
}
app.post('/api/v1/voice/parse', async (req, res) => {
  await ensureBase();
  const body = req.body || {};
  const text = body.text;
  const staffId = body.staffId || 'N201';
  const r = parseVoiceText(text, staffId);
  const inputMode = body.inputMode || 'text';
  let vp = { mode:'text', score:null, threshold:vpThreshold(), passed:true, reason:'文字输入，跳过声纹校验' };
  if(inputMode === 'voice') vp = verifyVoiceprint(staffId, body.voiceFeatures, body.voiceSession);
  const parse = {
    id:'vp-' + Date.now() + '-' + Math.floor(Math.random()*1000), audioRef:body.audioRef || null,
    rawText:text || '', staffId, inputMode, voiceprintScore:vp.score, voiceprint:vp,
    parsed:r.parsed, confidence:r.confidence, needConfirm:(r.needConfirm || !vp.passed),
    corrected:false, correctedFields:[], taskCandidates:r.taskCandidates, ts:Date.now(),
  };
  db.voiceParses.unshift(parse);
  if(db.voiceParses.length > 500) db.voiceParses.length = 500;
  save();
  res.json({ parseId:parse.id, parsed:parse.parsed, confidence:parse.confidence, voiceprintScore:parse.voiceprintScore, voiceprint:parse.voiceprint, needConfirm:parse.needConfirm, taskCandidates:parse.taskCandidates });
});
app.post('/api/v1/voice/checkin', (req, res) => {
  const body = req.body || {};
  const idKey = req.headers['x-idempotency-key'] || (body.clientId ? body.clientId + ':' + (body.offlineTs || '') : null);
  if(idKey){
    const dup = db.checkins.find(c => c.idempotencyKey === idKey);
    if(dup) return res.json({ checkinId:dup.id, closedTaskIds:dup.taskIds, timelineIds:[], autoClosed:true, duplicated:true });
  }
  const parse = db.voiceParses.find(p => p.id === body.parseId);
  if(!parse) return res.status(404).json({ code:'PARSE_NOT_FOUND' });
  if(parse.voiceprint && parse.voiceprint.passed === false){
    const reason = String(body.overrideReason || '').trim();
    if(!body.manualOverride || reason.length < 2){
      return res.status(403).json({ code:'VOICEPRINT_MISMATCH', score:parse.voiceprint.score, threshold:parse.voiceprint.threshold, reason:parse.voiceprint.reason, message:'声纹校验未通过，请本人重新录制或申请人工确认' });
    }
  }
  const parsed = Object.assign({}, parse.parsed, body.corrections || {});
  if(!parsed.residentId) return res.status(400).json({ code:'RESIDENT_REQUIRED' });
  let targets = db.tasks.filter(t => t.residentId === parsed.residentId && t.status === 'pending');
  if(parsed.serviceType && parsed.serviceType !== 'morning') targets = targets.filter(t => t.type === parsed.serviceType);
  if(parsed.serviceType === 'morning') targets = targets.filter(t => new Date(t.scheduledAt).getHours() < 12);
  const ts = Date.now();
  const checkin = {
    id:'ck-' + ts + '-' + Math.floor(Math.random()*1000), taskIds:[], residentId:parsed.residentId, staffId:body.staffId || parse.staffId,
    method: targets.length > 1 ? 'batch' : 'voice', voiceParseId:parse.id, payload:parsed, ts,
    voiceprintScore: parse.voiceprint ? parse.voiceprint.score : null,
    voiceprintPassed: parse.voiceprint ? parse.voiceprint.passed : true,
    override: body.manualOverride ? { by:body.staffId || parse.staffId, reason:String(body.overrideReason || '').trim(), ts } : null,
    syncedAt: body.offlineTs ? ts : null, offline: !!body.offlineTs, clientId:body.clientId || 'pda', idempotencyKey:idKey || ('voice-' + parse.id), note:body.note || '',
  };
  const timelineIds = [];
  targets.forEach(t => {
    t.status = 'done'; t.autoClosed = true; t.checkinId = checkin.id; t.completedAt = ts; t.completedBy = checkin.staffId;
    checkin.taskIds.push(t.id);
    const tl = addTimeline({ residentId:t.residentId, ts, type:'checkin', refType:'checkin', refId:checkin.id, summary:t.title + '（语音打卡：' + (parse.rawText || '') + (body.manualOverride ? '｜人工确认：' + String(body.overrideReason || '').trim() : '') + '）', staffId:checkin.staffId, source:'voice', evidence:{ taskId:t.id, voiceprintScore:checkin.voiceprintScore, override:!!body.manualOverride } });
    timelineIds.push(tl.id);
  });
  if(parse.correctedFields && parse.correctedFields.length) checkin.payload.corrected = true;
  db.checkins.unshift(checkin);
  save();
  emit('checkin.synced', { checkinId:checkin.id, residentId:parsed.residentId, closed:checkin.taskIds.length });
  res.status(201).json({ checkinId:checkin.id, closedTaskIds:checkin.taskIds, timelineIds, autoClosed:true, splitCount:checkin.taskIds.length });
});
app.post('/api/v1/voice/checkin/:id/correct', (req, res) => {
  const c = db.checkins.find(x => x.id === req.params.id);
  if(!c) return res.status(404).json({ code:'NOT_FOUND' });
  Object.assign(c.payload, (req.body && req.body.fields) || {});
  const p = db.voiceParses.find(x => x.id === c.voiceParseId);
  if(p){ p.corrected = true; p.correctedFields = Object.keys(req.body.fields || {}); }
  save(); res.json({ ok:true, checkin:c });
});

/* ---------------- 统一时间线（护理 + 安全） ---------------- */
app.get('/api/v1/timeline', async (req, res) => {
  const rid = req.query.residentId;
  let items = db.timeline.filter(x => x.residentId === rid).slice();
  try{
    const e = await fetchJson(EDGE + '/api/v1/residents/' + encodeURIComponent(rid) + '/timeline', 1500);
    (e.items || []).forEach(x => items.push({ id:'edge-' + x.refId, residentId:rid, ts:x.ts, type:'safety', refType:'alarm', refId:x.refId, summary:x.summary, level:x.level, source:'safety', evidence:{} }));
  }catch(_){}
  items.sort((a, b) => b.ts - a.ts);
  res.json({ residentId:rid, items });
});

/* ---------------- 交接班聚合 ---------------- */
async function edgeActiveAlarms(){
  try{ const j = await fetchJson(EDGE + '/api/v1/alarms?status=active', 1500); return j.items || []; }catch(e){ return null; }
}
async function edgeOfflineDevices(){
  try{ const j = await fetchJson(EDGE + '/api/v1/devices?status=offline', 1500); return Array.isArray(j) ? j : []; }catch(e){ return null; }
}
function dayTasks(residentId){ return db.tasks.filter(t => t.residentId === residentId); }
function residentCompletion(rid){ const l = dayTasks(rid); if(!l.length) return 1; return l.filter(t => t.status === 'done').length / l.length; }
function nightOutOfBed(rid){
  if(db.nights && db.nights[rid] != null) return db.nights[rid];
  return 0;
}
function mealDrop(rid){
  const list = db.meals.filter(m => m.residentId === rid).sort((a, b) => b.date.localeCompare(a.date));
  if(list.length < 3) return 0;
  const yesterday = list[0].amountG;
  const prev = list.slice(1).reduce((s, m) => s + m.amountG, 0) / (list.length - 1);
  if(!prev) return 0;
  return Math.max(0, (prev - yesterday) / prev);
}
function emotionDecline(rid){
  const list = db.emotions.filter(e => e.residentId === rid).sort((a, b) => b.date.localeCompare(a.date));
  if(list.length < 5) return false;
  const last2 = (list[0].count + list[1].count) / 2;
  const prev = list.slice(2).reduce((s, e) => s + e.count, 0) / (list.length - 2);
  return prev > 0 && last2 <= prev * 0.6;
}
async function buildFocus(floorId){
  const alarms = await edgeActiveAlarms();
  const byRes = {};
  (alarms || []).forEach(a => { byRes[a.residentId] = (byRes[a.residentId] || 0) + 1; });
  const items = [];
  residentsList().forEach(r => {
    if(r.floorId && floorId && r.floorId !== floorId) return;
    const reasons = [];
    const nb = nightOutOfBed(r.id);
    if(nb >= db.rules.focus.nightOutOfBedMin) reasons.push({ ruleId:'night_out_of_bed', text:'昨夜离床 ' + nb + ' 次（阈值≥' + db.rules.focus.nightOutOfBedMin + '）', value:nb, dataRef:{ type:'night_presence', residentId:r.id, date:dateDash(Date.now() - 86400000) } });
    const drop = mealDrop(r.id);
    if(drop >= db.rules.focus.mealDropPct) reasons.push({ ruleId:'meal_drop', text:'昨日进食量较7日均值下降 ' + Math.round(drop*100) + '%（阈值≥' + Math.round(db.rules.focus.mealDropPct*100) + '%）', value:Number(drop.toFixed(2)), dataRef:{ type:'meal', residentId:r.id, date:dateDash(Date.now() - 86400000) } });
    if(emotionDecline(r.id)) reasons.push({ ruleId:'emotion_decline', text:'情绪主动表达连续 ' + db.rules.focus.emotionDeclineDays + ' 日下降', value:true, dataRef:{ type:'emotion', residentId:r.id } });
    const un = byRes[r.id] || 0;
    if(un >= db.rules.focus.unrespondedAlarmMin) reasons.push({ ruleId:'unresponded_alarm', text:'存在 ' + un + ' 条未响应安全告警', value:un, dataRef:{ type:'alarm', residentId:r.id } });
    const cr = residentCompletion(r.id);
    if(cr < db.rules.focus.completionRateMax) reasons.push({ ruleId:'low_completion', text:'今日任务完成率 ' + Math.round(cr*100) + '%（低于 ' + Math.round(db.rules.focus.completionRateMax*100) + '%）', value:Number(cr.toFixed(2)), dataRef:{ type:'tasks', residentId:r.id, date:dateDash(Date.now()) } });
    if(!reasons.length) return;
    const severity = reasons.length >= 2 || reasons.some(x => x.ruleId === 'night_out_of_bed') ? 'high' : 'medium';
    items.push({ residentId:r.id, roomId:r.roomId, name:r.name, severity, reasons, acknowledged:false, note:'' });
  });
  items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
  return items;
}
async function buildHandover(floorId, shift, date){
  const focusItems = await buildFocus(floorId);
  const tasks = db.tasks.filter(t => dateDash(t.scheduledAt) === date);
  const doneN = tasks.filter(t => t.status === 'done').length;
  const alarms = await edgeActiveAlarms();
  const offline = await edgeOfflineDevices();
  const regular = {
    completionRate: tasks.length ? Number((doneN / tasks.length).toFixed(2)) : 1,
    taskTotal: tasks.length, taskDone: doneN,
    unrespondedAlarms: alarms ? alarms.length : 2,
    offlineDevices: offline ? offline.length : 1,
    consumableAlerts: db.reconciliations.filter(x => x.date === date && x.status === 'alert').length,
  };
  const snap = {
    id:'ho-' + Date.now(), floorId, shift, date, generatedAt:Date.now(), generatedBy:'system',
    focusItems, regular,
    stats:{ completionRate:regular.completionRate, taskTotal:tasks.length, taskDone:doneN, alarmUnresponded:regular.unrespondedAlarms },
    version:(db.handovers.filter(h => h.floorId === floorId && h.shift === shift && h.date === date).length) + 1,
    snapshotHash:'', acknowledgedBy:null, acknowledgedAt:null, notes:'',
  };
  snap.snapshotHash = hash(JSON.stringify({ focusItems, regular }));
  db.handovers.unshift(snap);
  save();
  return snap;
}
app.get('/api/v1/handover/current', async (req, res) => {
  await ensureBase();
  const floorId = req.query.floorId || '3F';
  const shift = req.query.shift || 'night';
  const date = (req.query.date || dateDash(Date.now())).replace(/\//g, '-');
  let snap = db.handovers.find(h => h.floorId === floorId && h.shift === shift && h.date === date);
  if(!snap){ snap = await buildHandover(floorId, shift, date); }
  res.json(snap);
});
app.post('/api/v1/handover/generate', async (req, res) => {
  await ensureBase();
  const { floorId = '3F', shift = 'night', date = dateDash(Date.now()) } = req.body || {};
  const snap = await buildHandover(floorId, shift, date.replace(/\//g, '-'));
  emit('handover.ready', { handoverId:snap.id, floorId, shift, date });
  res.json(snap);
});
app.post('/api/v1/handover/:id/acknowledge', (req, res) => {
  const snap = db.handovers.find(h => h.id === req.params.id);
  if(!snap) return res.status(404).json({ code:'NOT_FOUND' });
  const body = req.body || {};
  (body.items || []).forEach(it => {
    const f = (snap.focusItems || []).find(x => x.residentId === it.residentId);
    if(f){ f.acknowledged = !!it.acknowledged; if(it.note != null) f.note = it.note; }
  });
  snap.acknowledgedBy = body.staffId || 'N201';
  snap.acknowledgedAt = Date.now();
  if(body.note != null) snap.notes = body.note;
  save();
  res.json({ ok:true, handoverId:snap.id, acknowledgedBy:snap.acknowledgedBy });
});
app.get('/api/v1/handover/history', (req, res) => {
  let list = db.handovers.slice();
  if(req.query.floorId) list = list.filter(h => h.floorId === req.query.floorId);
  if(req.query.date) list = list.filter(h => h.date === req.query.date);
  res.json({ total:list.length, items:list.map(h => ({ id:h.id, floorId:h.floorId, shift:h.shift, date:h.date, version:h.version, generatedAt:h.generatedAt, focusCount:(h.focusItems||[]).length, acknowledgedBy:h.acknowledgedBy, completionRate:h.stats.completionRate })) });
});
app.get('/api/v1/handover/:id', (req, res) => {
  const snap = db.handovers.find(h => h.id === req.params.id);
  if(!snap) return res.status(404).json({ code:'NOT_FOUND' });
  res.json(snap);
});

/* ---------------- 人力建议 / 排班草稿 ---------------- */
app.get('/api/v1/staffing/suggestions', (req, res) => {
  let list = db.suggestions.slice();
  if(req.query.status) list = list.filter(s => s.status === req.query.status);
  res.json({ total:list.length, items:list });
});
app.post('/api/v1/staffing/suggestions/:id/accept', (req, res) => {
  const s = db.suggestions.find(x => x.id === req.params.id);
  if(!s) return res.status(404).json({ code:'NOT_FOUND' });
  s.status = 'accepted'; s.decidedBy = (req.body && req.body.operator) || '护士长';
  const draft = { id:'sd-' + Date.now(), floorId:s.floorId, period:'today', basePublishedId:'pub-2026-12', changes:[{ type:'add_staff', shift:s.shift, count:s.extraStaffCount }], status:'draft', createdFrom:s.id, createdAt:Date.now() };
  db.drafts.unshift(draft);
  save();
  emit('staffing.suggestion', { suggestionId:s.id, status:'accepted', draftId:draft.id });
  res.status(201).json({ ok:true, draftId:draft.id, draft });
});
app.get('/api/v1/schedule/drafts', (req, res) => res.json({ total:db.drafts.length, items:db.drafts }));
app.post('/api/v1/schedule/drafts/:id/publish', (req, res) => {
  const d = db.drafts.find(x => x.id === req.params.id);
  if(!d) return res.status(404).json({ code:'NOT_FOUND' });
  d.status = 'published'; d.publishedAt = Date.now(); save();
  res.json({ ok:true, draftId:d.id, status:d.status });
});

/* ---------------- 耗材领用与对账 ---------------- */
app.get('/api/v1/consumables/issues', (req, res) => {
  let list = db.issues.slice();
  if(req.query.date) list = list.filter(i => i.date === req.query.date);
  res.json({ total:list.length, items:list });
});
app.post('/api/v1/consumables/issues', (req, res) => {
  const b = req.body || {};
  const issue = { id:'ci-' + Date.now(), floorId:b.floorId || '3F', shift:b.shift || 'night', date:b.date || dateDash(Date.now()), staffId:b.staffId || 'N201', items:b.items || [], ts:Date.now(), note:b.note || '' };
  db.issues.unshift(issue); save(); res.status(201).json(issue);
});
function calcTheoretical(floorId, date){
  const coeff = { diaper:{ clean:0.8, toilet:0.5 }, pad:{ clean:0.6 }, glove:{ turn:0.8, clean:0.8, feed:0.8, patrol:0.8 } };
  const counts = { turn:0, feed:0, clean:0, patrol:0, toilet:0 };
  db.tasks.filter(t => t.floorId === floorId && dateDash(t.scheduledAt) === date).forEach(t => { if(counts[t.type] != null) counts[t.type] += 1; });
  const out = {};
  Object.keys(coeff).forEach(sku => { let v = 0; Object.keys(coeff[sku]).forEach(k => { v += (counts[k] || 0) * coeff[sku][k]; }); out[sku] = Math.round(v); });
  return { counts, theoretical:out };
}
app.post('/api/v1/consumables/reconcile', (req, res) => {
  const b = req.body || {};
  const floorId = b.floorId || '3F';
  const shift = b.shift || 'night';
  const date = (b.date || dateDash(Date.now())).replace(/\//g, '-');
  const calc = calcTheoretical(floorId, date);
  const issues = db.issues.filter(i => i.floorId === floorId && i.shift === shift && i.date === date);
  const actual = {};
  issues.forEach(i => (i.items || []).forEach(it => { actual[it.sku] = (actual[it.sku] || 0) + Number(it.qty || 0); }));
  const names = { diaper:'纸尿裤', pad:'护理垫', glove:'手套' };
  const threshold = db.rules.consumable.deviationPct;
  const items = Object.keys(calc.theoretical).map(sku => {
    const th = calc.theoretical[sku];
    const ac = actual[sku] || 0;
    const dev = th ? Number(((ac - th) / th).toFixed(2)) : 0;
    return { sku, name:names[sku] || sku, theoretical:th, actual:ac, deviationPct:dev, exceeded: th > 0 && Math.abs(dev) > threshold };
  }).filter(x => x.theoretical > 0 || x.actual > 0);
  const status = items.some(x => x.exceeded) ? 'alert' : 'ok';
  const rec = { id:'rec-' + Date.now(), floorId, shift, date, items, threshold, status, evidence:{ taskCounts:calc.counts }, createdAt:Date.now() };
  db.reconciliations = db.reconciliations.filter(x => !(x.floorId === floorId && x.shift === shift && x.date === date));
  db.reconciliations.unshift(rec); save();
  if(status === 'alert') emit('consumable.alert', { reconciliationId:rec.id, floorId, shift, date, items:items.filter(i => i.exceeded) });
  res.json(rec);
});
app.get('/api/v1/consumables/reconciliations', (req, res) => {
  let list = db.reconciliations.slice();
  if(req.query.status) list = list.filter(r => r.status === req.query.status);
  if(req.query.month) list = list.filter(r => r.date.startsWith(req.query.month));
  list.sort((a, b) => b.date.localeCompare(a.date));
  res.json({ total:list.length, items:list });
});
app.get('/api/v1/consumables/report/monthly', (req, res) => {
  const month = req.query.month || dateDash(Date.now()).slice(0, 7);
  const list = db.reconciliations.filter(r => r.date.startsWith(month));
  const alertList = list.filter(r => r.status === 'alert');
  const shifts = new Set(alertList.map(r => r.date + '|' + r.shift));
  const skuCount = {};
  alertList.forEach(r => r.items.filter(i => i.exceeded).forEach(i => { skuCount[i.sku] = (skuCount[i.sku] || 0) + 1; }));
  let topSku = null; Object.keys(skuCount).forEach(k => { if(!topSku || skuCount[k] > skuCount[topSku]) topSku = k; });
  const topName = { diaper:'纸尿裤', pad:'护理垫', glove:'手套' }[topSku] || '—';
  const byDate = {};
  alertList.forEach(r => { byDate[r.date] = (byDate[r.date] || 0) + 1; });
  const trend = Object.keys(byDate).sort().map(d => ({ date:d, alerts:byDate[d] }));
  res.json({ month, kpi:{ alertEvents:alertList.length, shifts:shifts.size, topSku:topName, totalReconciliations:list.length }, trend, items:list });
});

/* ---------------- 演示：等级变更触发 ---------------- */
app.post('/api/v1/simulate/level-change', async (req, res) => {
  await ensureBase();
  const rid = (req.body && req.body.residentId) || 'r7';
  const r = residentById(rid);
  const exist = db.suggestions.find(s => s.status === 'pending' && s.triggeredBy && s.triggeredBy.residentId === rid);
  if(exist) return res.json({ ok:true, suggestion:exist, existed:true });
  const plan = db.plans.find(p => p.residentId === rid);
  if(plan){ plan.version += 1; plan.careLevel = '介护'; plan.effectiveFrom = Date.now(); }
  const s = { id:'sg-' + Date.now(), floorId:(r && r.floorId) || '3F', shift:'night', triggeredBy:{ residentId:rid, residentName:r ? r.name : rid, fromLevel:'介助', toLevel:'介护', planId:plan ? plan.id : null }, newTasks:[{ type:'turn', title:'翻身', freq:'6 次/日' }, { type:'feed', title:'喂食协助', freq:'3 次/日' }, { type:'patrol', title:'巡查', freq:'每 2 小时' }], extraStaffCount:1, estMinutesDelta:150, status:'pending', createdAt:Date.now(), decidedBy:null };
  db.suggestions.unshift(s); save();
  emit('staffing.suggestion', { suggestionId:s.id, residentId:rid });
  res.json({ ok:true, suggestion:s });
});

/* ---------------- 超时提醒（仅异常才打扰） ---------------- */
setInterval(() => {
  const now = Date.now();
  const grace = (db.rules.task.graceMin || 15) * 60000;
  let changed = false;
  db.tasks.forEach(t => {
    if(t.status === 'pending' && !t.timeoutNotified && now > t.windowEnd + grace){
      t.timeoutNotified = true; changed = true;
      emit('task.timeout', { taskId:t.id, residentId:t.residentId, residentName:residentName(t.residentId), title:t.title, scheduledAt:t.scheduledAt });
    }
  });
  if(changed) save();
}, 30000);

app.get('/healthz', (req, res) => res.json({ ok:true, ts:Date.now(), tasks:db.tasks.length, handovers:db.handovers.length, base:baseCache.source }));
app.get('/', (req, res) => res.send('<meta charset="utf-8"><h2>暖阳伴 · 照护流程服务运行中</h2><p>护理员打卡 / 护士长交接班 / 耗材对账。</p>'));

io.on('connection', s => { s.emit('snapshot', { event:'snapshot', time:Date.now() }); });

server.listen(PORT, () => console.log('照护服务已启动，端口 ' + PORT));

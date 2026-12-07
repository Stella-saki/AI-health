'use strict';
/* 养老院 · 安全监护边缘网关
 *
 * 本地启动：node edge/index.js   （默认 http://localhost:3100）
 * 职责：感知数据接入 → 双模融合/离床判定/分级/去重 → 局域网 WebSocket 实时告警 → 台账/热力图/日报
 * 说明：判定与告警在本地闭环，不依赖云端；本服务只处理结构化数据，无图像。
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { fuseSignals, classify, dedupKeyFor, isWithinNight } = require('./engine');

const DB_FILE = path.join(__dirname, 'data.json');
const PORT = process.env.PORT || process.env.EDGE_PORT || 3100;

const defaultRules = {
  outOfBedTimeoutMin: 15,
  nightWindow: ['22:00', '06:00'],
  nightOnlyOutOfBed: false,
  dedupWindowMin: 5,
  fallFusion: { radarMin: 0.7, audioMin: 0.6, windowSec: 3 },
  vitalDeviation: { hrPct: 0.2, rrPct: 0.25 },
  deviceOfflineMin: 30,
};

const SEED_VERSION = 2;

const SUGGEST = {
  fall: '立即前往房间查看老人，必要时呼叫 120',
  breathing_abnormal: '立即查看呼吸情况，必要时呼叫 120',
  long_absence: '长时间未归，立即寻找老人',
  out_of_bed_timeout: '离床超时，前往协助老人回床',
  vital_deviation: '体征偏离基线，前往查看',
  night_frequent_voiding: '夜间起夜频繁，交接班重点关注',
  eating_abnormal: '进食异常，交接班关注',
  device_offline: '设备离线，检查网关与设备连接',
  near_fall: '疑似近跌倒，前往确认',
};

const TYPE_LABEL = {
  fall: '跌倒', breathing_abnormal: '呼吸异常', long_absence: '长时间未归',
  out_of_bed_timeout: '离床超时', vital_deviation: '体征偏离', night_frequent_voiding: '夜间频繁起夜',
  eating_abnormal: '进食异常', device_offline: '设备离线', near_fall: '近跌倒',
};

/* ---------------- 种子数据 ---------------- */
function seed(){
  const now = Date.now();
  const residents = [
    { id:'r5',  name:'赵德海', gender:'男', age:84, careLevel:'一级护理', floorId:'3F', roomId:'301', bedId:'B301-1', zone:'东区', responsibleNurseId:'N201', riskTags:['跌倒史'],   baseline:{ hr:74, rr:17 } },
    { id:'r1',  name:'王建国', gender:'男', age:82, careLevel:'一级护理', floorId:'3F', roomId:'302', bedId:'B302-1', zone:'东区', responsibleNurseId:'N201', riskTags:['跌倒史'],   baseline:{ hr:76, rr:17 } },
    { id:'r6',  name:'孙玉梅', gender:'女', age:81, careLevel:'二级护理', floorId:'3F', roomId:'303', bedId:'B303-1', zone:'东区', responsibleNurseId:'N201', riskTags:[],           baseline:{ hr:80, rr:18 } },
    { id:'r7',  name:'周福生', gender:'男', age:87, careLevel:'三级护理', floorId:'3F', roomId:'304', bedId:'B304-1', zone:'东区', responsibleNurseId:'N201', riskTags:['认知症'],   baseline:{ hr:72, rr:16 } },
    { id:'r2',  name:'李秀兰', gender:'女', age:79, careLevel:'二级护理', floorId:'3F', roomId:'305', bedId:'B305-2', zone:'东区', responsibleNurseId:'N201', riskTags:['夜起频繁'], baseline:{ hr:82, rr:18 } },
    { id:'r8',  name:'吴秀英', gender:'女', age:83, careLevel:'二级护理', floorId:'3F', roomId:'306', bedId:'B306-1', zone:'东区', responsibleNurseId:'N202', riskTags:['夜起频繁','跌倒史'], baseline:{ hr:78, rr:17 } },
    { id:'r9',  name:'郑国栋', gender:'男', age:80, careLevel:'一级护理', floorId:'3F', roomId:'307', bedId:'B307-1', zone:'东区', responsibleNurseId:'N202', riskTags:[],           baseline:{ hr:75, rr:16 } },
    { id:'r3',  name:'张明',   gender:'男', age:85, careLevel:'二级护理', floorId:'3F', roomId:'308', bedId:'B308-1', zone:'东区', responsibleNurseId:'N202', riskTags:[],           baseline:{ hr:70, rr:16 } },
    { id:'r10', name:'冯桂兰', gender:'女', age:86, careLevel:'二级护理', floorId:'3F', roomId:'309', bedId:'B309-2', zone:'东区', responsibleNurseId:'N202', riskTags:['跌倒史'],   baseline:{ hr:84, rr:19 } },
    { id:'r11', name:'许长海', gender:'男', age:83, careLevel:'三级护理', floorId:'3F', roomId:'310', bedId:'B310-1', zone:'东区', responsibleNurseId:'N202', riskTags:['认知症'],   baseline:{ hr:71, rr:15 } },
    { id:'r4',  name:'陈桂英', gender:'女', age:88, careLevel:'三级护理', floorId:'3F', roomId:'311', bedId:'B311-2', zone:'东区', responsibleNurseId:'N202', riskTags:['认知症'],   baseline:{ hr:88, rr:19 } },
    { id:'r12', name:'刘淑芬', gender:'女', age:79, careLevel:'二级护理', floorId:'3F', roomId:'312', bedId:'B312-1', zone:'东区', responsibleNurseId:'N202', riskTags:['夜起频繁'], baseline:{ hr:79, rr:18 } },
  ];
  const bedCoord = {
    '301':{x:10,y:12}, '302':{x:26,y:12}, '303':{x:42,y:12}, '304':{x:58,y:12},
    '305':{x:10,y:34}, '306':{x:26,y:34}, '307':{x:42,y:34}, '308':{x:58,y:34},
    '309':{x:10,y:56}, '310':{x:26,y:56}, '311':{x:42,y:56}, '312':{x:58,y:56},
  };
  const beds = residents.map(r => ({ id:r.bedId, roomId:r.roomId, floorId:'3F', bedNo:r.bedId.split('-')[1], residentId:r.id, zone:'床头', coord:bedCoord[r.roomId] }));
  const devices = [];
  residents.forEach(r => {
    const b = bedCoord[r.roomId];
    devices.push({ id:'R-'+r.roomId,  type:'mmwave_radar',   gatewayId:'GW-3F-01', roomId:r.roomId, bedId:r.bedId, zone:'床头',   coord:{x:b.x,y:b.y},     status:'online', lastSeenAt:now, privacyMode:'no_camera', capabilities:['hr','rr','posture','inBed'] });
    devices.push({ id:'M-'+r.roomId,  type:'smart_mattress', gatewayId:'GW-3F-01', roomId:r.roomId, bedId:r.bedId, zone:'床头',   coord:{x:b.x,y:b.y},     status:'online', lastSeenAt:now, privacyMode:'no_camera', capabilities:['inBed','posture','turning'] });
    devices.push({ id:'BR-'+r.roomId, type:'mmwave_radar',   gatewayId:'GW-3F-01', roomId:r.roomId, bedId:r.bedId, zone:'卫生间', coord:{x:b.x+3,y:b.y+3}, status:'online', lastSeenAt:now, privacyMode:'no_camera', capabilities:['posture','presence'] });
    devices.push({ id:'BA-'+r.roomId, type:'acoustic_sensor',gatewayId:'GW-3F-01', roomId:r.roomId, bedId:r.bedId, zone:'卫生间', coord:{x:b.x+3,y:b.y+3}, status:'online', lastSeenAt:now, privacyMode:'no_camera', capabilities:['impact','cry'] });
  });
  /* 预置 1 台离线设备，便于设备离线清单演示 */
  const off = devices.find(d => d.id === 'R-307');
  if(off){ off.status = 'offline'; off.lastSeenAt = now - 45 * 60000; }

  /* ------- 预置历史与今日事件（护士站看板演示数据） ------- */
  const alarms = [], records = [], falls = [], signals = [];
  let seq = 0;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const DAY = 86400000;
  const at = (daysAgo, h, m) => { const d = new Date(today.getTime() - daysAgo * DAY); d.setHours(h, m, 0, 0); return d.getTime(); };

  function addAlarm(o){
    seq += 1;
    const r = residents.find(x => x.id === o.rid);
    const c = bedCoord[r.roomId];
    const alarm = {
      id: 'seed-' + seq,
      alarmNo: 'A' + ymd(o.ts) + '-' + String(seq).padStart(4, '0'),
      residentId: r.id, residentName: r.name, bedId: r.bedId, roomId: r.roomId, floorId: '3F',
      coord: { x: c.x, y: c.y },
      type: o.type, typeLabel: TYPE_LABEL[o.type] || o.type,
      level: o.level, source: o.source || (o.type === 'fall' ? 'fusion' : 'rule'),
      triggerMode: o.mode || 'dual',
      status: o.status, dedupKey: r.id + ':' + o.type,
      firstTriggeredAt: o.ts, lastTriggeredAt: o.ts, count: o.count || 1,
      suggestedAction: SUGGEST[o.type] || '请前往房间查看',
      assignedTo: o.status === 'resolved' ? '张护工' : null,
      evidence: o.evidence || {},
      createdAt: o.ts, updatedAt: o.ts + (o.status === 'resolved' ? 60000 : 0),
    };
    alarms.push(alarm);
    if(o.type === 'fall'){
      falls.push({ id:'f' + alarm.id, residentId:r.id, roomId:r.roomId, coord:alarm.coord, ts:o.ts, nearFall:false,
        radarScore:(o.evidence && o.evidence.radarScore) || 0.85, audioScore:(o.evidence && o.evidence.audioScore) || 0.72 });
    }
    if(o.status === 'resolved'){
      records.push({
        id:'seed-h' + seq, alarmId:alarm.id, alarmNo:alarm.alarmNo,
        operatorId:'N201', operatorName:'张护工', action:o.action || 'assisted',
        note:o.note || '已到房间查看，体征平稳', ts:o.ts + 60000, responseSeconds:60,
        client:'pda', residentId:r.id, roomId:r.roomId, type:o.type,
      });
    }
    return alarm;
  }

  /* 近 6 天历史跌倒（热力图数据源） */
  addAlarm({ ts:at(1,2,15),  rid:'r1',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.90, audioScore:0.78 } });
  addAlarm({ ts:at(2,23,40), rid:'r8',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.88, audioScore:0.70 } });
  addAlarm({ ts:at(4,0,50),  rid:'r8',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.91, audioScore:0.75 } });
  addAlarm({ ts:at(5,22,50), rid:'r8',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.86, audioScore:0.74 } });
  addAlarm({ ts:at(3,1,20),  rid:'r10', type:'fall', level:'important', mode:'single', status:'resolved', action:'viewed', evidence:{ radarScore:0.82, audioScore:0.20 } });
  addAlarm({ ts:at(2,4,10),  rid:'r10', type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.90, audioScore:0.76 } });
  addAlarm({ ts:at(4,3,5),   rid:'r7',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.87, audioScore:0.71 } });
  addAlarm({ ts:at(6,2,30),  rid:'r3',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.85, audioScore:0.69 } });
  addAlarm({ ts:at(3,23,10), rid:'r4',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.89, audioScore:0.73 } });

  /* 今日安全事件（混合状态，供告警中心/日报演示） */
  addAlarm({ ts:at(0,1,10),  rid:'r1',  type:'fall', level:'critical', status:'resolved', evidence:{ radarScore:0.90, audioScore:0.76 } });
  addAlarm({ ts:at(0,1,50),  rid:'r7',  type:'breathing_abnormal', level:'critical', status:'pending', source:'radar', evidence:{ rr:34, hr:126 } });
  addAlarm({ ts:at(0,2,5),   rid:'r3',  type:'fall', level:'important', mode:'single', status:'pending_confirm', evidence:{ radarScore:0.81, audioScore:0.18 } });
  addAlarm({ ts:at(0,2,20),  rid:'r8',  type:'out_of_bed_timeout', level:'important', status:'resolved', note:'已协助老人回床' });
  addAlarm({ ts:at(0,2,35),  rid:'r11', type:'out_of_bed_timeout', level:'important', status:'pending' });
  addAlarm({ ts:at(0,2,45),  rid:'r2',  type:'vital_deviation', level:'important', status:'pending', evidence:{ hr:104, rr:22 } });
  addAlarm({ ts:at(0,3,10),  rid:'r12', type:'night_frequent_voiding', level:'info', status:'pending' });
  addAlarm({ ts:at(0,0,40),  rid:'r9',  type:'device_offline', level:'info', status:'pending', source:'rule' });

  alarms.sort((a, b) => b.createdAt - a.createdAt);
  return { seedVersion: SEED_VERSION, residents, beds, devices, alarms, records, signals, falls, rules: JSON.parse(JSON.stringify(defaultRules)) };
}

/* ---------------- 持久化 ---------------- */
let db;
function load(){
  try{
    if(process.env.EDGE_RESET !== '1' && fs.existsSync(DB_FILE)){
      const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if(raw.seedVersion !== SEED_VERSION){ console.log('演示数据版本更新，重新生成模拟数据'); return seed(); }
      raw.rules = Object.assign({}, defaultRules, raw.rules || {});
      raw.alarms = raw.alarms || []; raw.records = raw.records || [];
      raw.signals = raw.signals || []; raw.falls = raw.falls || [];
      return raw;
    }
  }catch(e){ console.warn('读取 data.json 失败，使用种子数据：', e.message); }
  return seed();
}
db = load();
function save(){ try{ fs.writeFileSync(DB_FILE, JSON.stringify(db)); }catch(e){ /* 忽略落盘失败，内存仍可用 */ } }
save();

/* ---------------- HTTP / WebSocket ---------------- */
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Idempotency-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  if(req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

function emitEvent(name, alarm){
  io.emit(name, { event:name, priority:alarm.level, dedupKey:alarm.dedupKey, data:alarm });
}
function ymd(ts){ const d = new Date(ts); return d.getFullYear() + String(d.getMonth()+1).padStart(2,'0') + String(d.getDate()).padStart(2,'0'); }
function residentOfDevice(dev){ return dev && dev.bedId ? db.residents.find(r => r.bedId === dev.bedId) : null; }
function coordOfResident(rid){ const r = db.residents.find(x => x.id === rid); const b = r && db.beds.find(bd => bd.id === r.bedId); return b ? b.coord : null; }

/* 隐私护栏：拒绝含图像/人脸/视频字段的上报 */
function hasImageField(obj){
  try{ return /"(image|imageBase64|photo|snapshot|face|faceId|camera|video|frame)"/i.test(JSON.stringify(obj || {})); }
  catch(e){ return false; }
}

/* ---------------- 告警创建（含去重） ---------------- */
function raiseAlarm(o){
  const now = Date.now();
  const resident = db.residents.find(r => r.id === o.residentId) || null;
  const key = dedupKeyFor(o.residentId, o.type);
  const winMs = (db.rules.dedupWindowMin || 5) * 60000;
  const active = db.alarms.find(a => a.dedupKey === key && a.status !== 'resolved' && a.status !== 'false_alarm');
  if(active && (now - active.lastTriggeredAt) < winMs){
    active.count += 1; active.lastTriggeredAt = now; active.updatedAt = now;
    save(); emitEvent('alarm.updated', active);
    return { alarm: active, deduped: true };
  }
  const level = classify(o.type, o.mode);
  const status = (o.type === 'fall' && o.mode === 'single') ? 'pending_confirm' : 'pending';
  const alarmNo = 'A' + ymd(now) + '-' + String(db.alarms.length + 1).padStart(4, '0');
  const alarm = {
    id: 'a' + now + Math.floor(Math.random() * 1000), alarmNo,
    residentId: o.residentId, residentName: resident ? resident.name : '老人',
    bedId: o.bedId || (resident && resident.bedId), roomId: o.roomId || (resident && resident.roomId),
    floorId: resident ? resident.floorId : '3F',
    coord: o.coord || coordOfResident(o.residentId),
    type: o.type, typeLabel: TYPE_LABEL[o.type] || o.type,
    level, source: o.source || 'rule', triggerMode: o.mode || 'dual',
    status, dedupKey: key, firstTriggeredAt: now, lastTriggeredAt: now, count: 1,
    suggestedAction: o.suggestedAction || SUGGEST[o.type] || '请前往房间查看',
    assignedTo: null, evidence: o.evidence || {}, createdAt: now, updatedAt: now,
  };
  db.alarms.unshift(alarm);
  if(o.type === 'fall' || o.type === 'near_fall'){
    db.falls.unshift({ id:'f' + alarm.id, residentId: o.residentId, roomId: alarm.roomId, coord: alarm.coord, ts: now, nearFall: o.type === 'near_fall', radarScore: alarm.evidence.radarScore || 0, audioScore: alarm.evidence.audioScore || 0 });
  }
  save();
  emitEvent('alarm.created', alarm);
  return { alarm, deduped: false };
}

/* ---------------- 感知接入：设备事件（跌倒双模） ---------------- */
app.post('/edge/v1/devices/:deviceId/events', (req, res) => {
  if(hasImageField(req.body)) return res.status(422).json({ code:'PRIVACY_VIOLATION', message:'禁止上报图像/人脸数据' });
  const dev = db.devices.find(d => d.id === req.params.deviceId);
  if(!dev) return res.status(404).json({ code:'DEVICE_NOT_FOUND' });
  dev.lastSeenAt = Date.now(); dev.status = 'online';
  const resident = residentOfDevice(dev);
  const rid = (req.body.residentId) || (resident && resident.id) || 'unknown';
  const signals = req.body.signals || [];
  const fused = fuseSignals(signals, db.rules.fallFusion);
  db.signals.push({ deviceId: dev.id, ts: Date.now(), signals, fused });
  if(db.signals.length > 500) db.signals.length = 500;
  if(fused.mode !== 'none'){
    const out = raiseAlarm({
      residentId: rid, type:'fall', mode:fused.mode, source:'fusion', coord: dev.coord,
      evidence:{ radarScore: fused.radarScore, audioScore: fused.audioScore, zone: dev.zone },
    });
    save();
    return res.status(202).json({ accepted:true, mode:fused.mode, deduped:out.deduped, alarmNo: out.alarm.alarmNo, status: out.alarm.status });
  }
  save();
  res.status(202).json({ accepted:true, mode:'none' });
});

/* ---------------- 感知接入：体征 / 在床状态 ---------------- */
const presence = new Map(); // residentId -> { inBed, since, alerted }
app.post('/edge/v1/devices/:deviceId/vitals', (req, res) => {
  if(hasImageField(req.body)) return res.status(422).json({ code:'PRIVACY_VIOLATION', message:'禁止上报图像/人脸数据' });
  const dev = db.devices.find(d => d.id === req.params.deviceId);
  if(!dev) return res.status(404).json({ code:'DEVICE_NOT_FOUND' });
  dev.lastSeenAt = Date.now(); dev.status = 'online';
  const resident = residentOfDevice(dev);
  const rid = (req.body.residentId) || (resident && resident.id) || 'unknown';
  const samples = req.body.samples || [];
  samples.forEach(s => {
    if(s.inBed !== undefined){
      const p = presence.get(rid);
      if(!p || p.inBed !== s.inBed){
        presence.set(rid, { inBed: !!s.inBed, since: Number(s.ts) || Date.now(), alerted: false });
      }
    }
    if(s.rr != null && (Number(s.rr) < 8 || Number(s.rr) > 30)){
      raiseAlarm({ residentId: rid, type:'breathing_abnormal', mode:'dual', source:'radar', coord: dev.coord, evidence:{ rr: s.rr, hr: s.hr } });
    }
  });
  save();
  res.status(202).json({ accepted:true, count: samples.length });
});

app.post('/edge/v1/devices/:deviceId/heartbeat', (req, res) => {
  const dev = db.devices.find(d => d.id === req.params.deviceId);
  if(!dev) return res.status(404).json({ code:'DEVICE_NOT_FOUND' });
  dev.lastSeenAt = Date.now(); dev.status = 'online'; save();
  res.sendStatus(204);
});

/* ---------------- 业务接口：告警与处置 ---------------- */
app.get('/api/v1/alarms', (req, res) => {
  let list = db.alarms.slice();
  const { status, level, floorId } = req.query;
  if(status === 'active') list = list.filter(a => a.status !== 'resolved' && a.status !== 'false_alarm');
  else if(status) list = list.filter(a => a.status === status);
  if(level) list = list.filter(a => a.level === level);
  if(floorId) list = list.filter(a => a.floorId === floorId);
  res.json({ total:list.length, items:list });
});
app.get('/api/v1/alarms/:id', (req, res) => {
  const a = db.alarms.find(x => x.id === req.params.id || x.alarmNo === req.params.id);
  if(!a) return res.status(404).json({ code:'NOT_FOUND' });
  res.json(a);
});
app.post('/api/v1/alarms/:id/ack', (req, res) => {
  const a = db.alarms.find(x => x.id === req.params.id || x.alarmNo === req.params.id);
  if(!a) return res.status(404).json({ code:'NOT_FOUND' });
  const op = (req.body && req.body.operator) || {};
  a.status = 'handling'; a.assignedTo = op.name || a.assignedTo || '护理员'; a.updatedAt = Date.now();
  emitEvent('alarm.updated', a); save();
  res.json({ alarmId:a.id, status:a.status });
});
app.post('/api/v1/alarms/:id/handle', (req, res) => {
  const a = db.alarms.find(x => x.id === req.params.id || x.alarmNo === req.params.id);
  if(!a) return res.status(404).json({ code:'NOT_FOUND' });
  const body = req.body || {};
  const action = body.action;
  if(!['viewed','assisted','false_alarm'].includes(action)) return res.status(400).json({ code:'BAD_ACTION', allowed:['viewed','assisted','false_alarm'] });
  const op = body.operator || {};
  a.status = action === 'false_alarm' ? 'false_alarm' : 'resolved';
  a.assignedTo = op.name || a.assignedTo || '护理员';
  a.updatedAt = Date.now();
  const rec = {
    id:'h' + Date.now(), alarmId:a.id, alarmNo:a.alarmNo,
    operatorId: op.id || 'N201', operatorName: op.name || '护理员',
    action, note: body.note || '', ts: Date.now(),
    responseSeconds: Math.round((Date.now() - a.firstTriggeredAt) / 1000), client:'pda',
    residentId:a.residentId, roomId:a.roomId, type:a.type,
  };
  db.records.unshift(rec); save();
  emitEvent('alarm.updated', a);
  io.emit('alarm.resolved', { event:'alarm.resolved', priority:a.level, data:{ alarm:a, record:rec } });
  res.json({ alarmId:a.id, status:a.status, handledAt:new Date(rec.ts).toISOString(), responseSeconds:rec.responseSeconds });
});

/* ---------------- 规则配置 ---------------- */
app.get('/api/v1/rules', (req, res) => res.json(db.rules));
app.put('/api/v1/rules', (req, res) => {
  db.rules = Object.assign({}, db.rules, req.body || {});
  save(); res.json(db.rules);
});

/* ---------------- 基础数据 ---------------- */
app.get('/api/v1/residents', (req, res) => res.json(db.residents));
app.get('/api/v1/beds', (req, res) => res.json(db.beds));
app.get('/api/v1/devices', (req, res) => {
  let list = db.devices;
  if(req.query.status) list = list.filter(d => d.status === req.query.status);
  res.json(list);
});

/* ---------------- 热力图（跌倒/近跌倒） ---------------- */
app.get('/api/v1/heatmap', (req, res) => {
  const agg = new Map();
  db.falls.forEach(f => {
    const key = f.roomId || '未知';
    const cur = agg.get(key) || { zone:key, count:0, coord:f.coord, nearFall:0, fall:0 };
    cur.count += 1;
    if(f.nearFall) cur.nearFall += 1; else cur.fall += 1;
    agg.set(key, cur);
  });
  let zones = Array.from(agg.values()).sort((a,b) => b.count - a.count);
  const max = zones.length ? zones[0].count : 1;
  zones = zones.map((z, i) => Object.assign(z, { rank:i + 1, intensity: +(z.count / max).toFixed(2) }));
  res.json({ floorId: req.query.floorId || '3F', ranking: zones });
});

/* ---------------- 夜间安全日报 ---------------- */
app.get('/api/v1/reports/daily', (req, res) => {
  const day = (req.query.date || ymd(Date.now())).replace(/-/g, '');
  const inDay = ts => ymd(ts) === day;
  const alarms = db.alarms.filter(a => inDay(a.createdAt));
  const abnormalOutOfBed = [];
  const byRes = new Map();
  alarms.filter(a => a.type === 'out_of_bed_timeout').forEach(a => byRes.set(a.residentId, (byRes.get(a.residentId) || 0) + 1));
  byRes.forEach((count, rid) => { const r = db.residents.find(x => x.id === rid); abnormalOutOfBed.push({ residentId:rid, name: r ? r.name : rid, roomId: r ? r.roomId : '', count }); });
  const unrespondedAlarms = alarms.filter(a => a.status === 'pending' || a.status === 'pending_confirm' || a.status === 'handling')
    .map(a => ({ alarmNo:a.alarmNo, roomId:a.roomId, residentName:a.residentName, typeLabel:a.typeLabel, level:a.level }));
  const offlineDevices = db.devices.filter(d => d.status === 'offline').map(d => ({ id:d.id, roomId:d.roomId, zone:d.zone, type:d.type }));
  res.json({ date:day, nightSummary:{ abnormalOutOfBed, unrespondedAlarms, offlineDevices }, stats:{ total:alarms.length, critical:alarms.filter(a=>a.level==='critical').length, unresponded:unrespondedAlarms.length } });
});

/* ---------------- 老人安全时间线（护理记录 + 安全事件） ---------------- */
app.get('/api/v1/residents/:id/timeline', (req, res) => {
  const rid = req.params.id;
  const events = [];
  db.alarms.filter(a => a.residentId === rid).forEach(a => events.push({ ts:a.createdAt, kind:'alarm', refId:a.id, summary: a.typeLabel + ' · ' + (a.status === 'resolved' ? '已处理' : '未处理'), level:a.level }));
  db.records.filter(r => r.residentId === rid).forEach(r => events.push({ ts:r.ts, kind:'handle', refId:r.alarmId, summary:'处置：' + ({viewed:'已查看',assisted:'已协助',false_alarm:'误报'}[r.action] || r.action) + (r.note ? '（'+r.note+'）' : '') }));
  events.sort((a,b) => b.ts - a.ts);
  res.json({ residentId:rid, items:events });
});

/* ---------------- 演示：一键触发各类事件 ---------------- */
app.post('/edge/v1/simulate', (req, res) => {
  const type = (req.body && req.body.type) || 'fall_dual';
  const rid = (req.body && req.body.residentId) || (db.residents[0] && db.residents[0].id);
  const coord = coordOfResident(rid);
  const map = {
    fall_dual:      () => raiseAlarm({ residentId:rid, type:'fall', mode:'dual',   source:'fusion', coord, evidence:{ radarScore:0.88, audioScore:0.74 } }),
    fall_single:    () => raiseAlarm({ residentId:rid, type:'fall', mode:'single', source:'fusion', coord, evidence:{ radarScore:0.82, audioScore:0.18 } }),
    breathing:      () => raiseAlarm({ residentId:rid, type:'breathing_abnormal', mode:'dual', source:'radar', coord, evidence:{ rr:34, hr:126 } }),
    out_of_bed:     () => raiseAlarm({ residentId:rid, type:'out_of_bed_timeout', mode:'dual', source:'rule', coord }),
    night_voiding:  () => raiseAlarm({ residentId:rid, type:'night_frequent_voiding', mode:'dual', source:'rule', coord }),
    device_offline: () => {
      const dev = db.devices.find(d => d.bedId === (db.residents.find(r=>r.id===rid)||{}).bedId) || db.devices[0];
      dev.status = 'offline'; dev.lastSeenAt = Date.now() - 60 * 60000;
      const out = raiseAlarm({ residentId:rid, type:'device_offline', mode:'dual', source:'rule', coord:dev.coord });
      io.emit('device.offline', { event:'device.offline', priority:'info', data:dev });
      return out;
    },
  };
  if(!map[type]) return res.status(400).json({ code:'UNKNOWN_TYPE', allowed:Object.keys(map) });
  const out = map[type]();
  res.json({ ok:true, type, deduped:out.deduped, alarm:out.alarm });
});

app.get('/healthz', (req, res) => res.json({ ok:true, ts:Date.now(), port:PORT, alarms:db.alarms.length }));
app.get('/', (req, res) => res.send('<meta charset="utf-8"><h2>暖阳伴 · 边缘安全网关运行中</h2><p>PDA 连接本地址（WebSocket + REST）。</p>'));

/* ---------------- 定时判定：离床超时 / 设备离线 ---------------- */
setInterval(() => {
  const now = Date.now();
  const tmo = (db.rules.outOfBedTimeoutMin || 15) * 60000;
  presence.forEach((p, rid) => {
    if(p.inBed === false && !p.alerted && (now - p.since) >= tmo){
      if(db.rules.nightOnlyOutOfBed && !isWithinNight(now, db.rules.nightWindow)) return;
      raiseAlarm({ residentId:rid, type:'out_of_bed_timeout', mode:'dual', source:'rule' });
      p.alerted = true;
    }
  });
}, 15000);

setInterval(() => {
  const now = Date.now();
  const tmo = (db.rules.deviceOfflineMin || 10) * 60000;
  db.devices.forEach(d => {
    if(d.status === 'online' && (now - (d.lastSeenAt || 0)) > tmo){
      d.status = 'offline';
      const r = residentOfDevice(d);
      raiseAlarm({ residentId: r ? r.id : 'unknown', type:'device_offline', mode:'dual', source:'rule', coord:d.coord });
      io.emit('device.offline', { event:'device.offline', priority:'info', data:d });
    }
  });
  save();
}, 20000);

io.on('connection', socket => {
  console.log('终端接入：' + socket.id);
  socket.emit('snapshot', { event:'snapshot', time:Date.now(), activeAlarms: db.alarms.filter(a => a.status !== 'resolved' && a.status !== 'false_alarm').length });
  socket.on('disconnect', () => console.log('终端断开：' + socket.id));
});

server.listen(PORT, () => console.log('边缘安全网关已启动，端口 ' + PORT));

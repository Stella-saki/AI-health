/* ============================================================
 * 暖阳伴 · 统一数据访问层 V2
 *
 * 覆盖表：elders / alerts / daily_records / care_tasks
 * 特性：
 *   - 云端优先 + localStorage 降级
 *   - 所有写操作双写（云端异步，本地同步）
 *   - 多表 Realtime 订阅（订阅多个表，自动转换字段名）
 *   - 兼容写法：不依赖 v2 专有 API
 *
 * 依赖：deploy-config.js → supabase-init.js（先加载）
 * ============================================================ */
(function(){
  'use strict';

  var LS_KEY_ELDERS = 'ylh_elders_v1';
  var LS_KEY_EMERGENCY = 'ylh_emergency_v1';
  var LS_KEY_DAILY = 'ylh_daily_v1';

  function isReady(){ return !!(window.SUPABASE && window.SUPABASE_READY); }
  function waitReady(timeout){
    return new Promise(function(resolve){
      var t = timeout || 3500, start = Date.now();
      (function check(){
        if(isReady()) return resolve(true);
        if(Date.now() - start > t) return resolve(false);
        setTimeout(check, 80);
      })();
    });
  }
  function safeLS(key, fallback){
    try{ return JSON.parse(localStorage.getItem(key) || 'null') || fallback; }catch(e){ return fallback; }
  }
  function safeSetLS(key, val, maxLen){
    try{
      var list = Array.isArray(val) && maxLen ? val.slice(0, maxLen) : val;
      localStorage.setItem(key, JSON.stringify(list));
    }catch(e){}
  }

  function camelRow(row){
    // Supabase snake_case → JS camelCase
    if(!row) return row;
    return {
      id: row.id,
      name: row.name,
      age: row.age,
      gender: row.gender,
      elderId: row.elder_id,
      elderName: row.elder_name,
      room: row.room,
      type: row.type,
      source: row.source,
      level: row.level,
      status: row.status,
      text: row.text,
      code: row.code,
      ts: row.ts,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      // daily_records
      title: row.title,
      content: row.content,
      value: row.value,
      unit: row.unit,
      recordDate: row.record_date,
      // care_tasks
      assignee: row.assignee,
      shift: row.shift,
      completedAt: row.completed_at,
      completedBy: row.completed_by,
      // elders 扩展
      inviteCode: row.invite_code,
      caregiver: row.caregiver,
      exitDate: row.exit_date,
      ability: row.ability,
      history: row.history,
      allergy: row.allergy,
      careLevel: row.care_level,
      community: row.community,
      family: row.family,
      phone: row.phone,
      living: row.living,
      responder: row.responder,
      hr: row.hr,
      bp: row.bp,
      mood: row.mood,
      alert: row.alert,
      careSent: row.care_sent
    };
  }
  function camelRows(rows){ return (rows || []).map(camelRow); }

  // ======================================================
  // elders CRUD
  // ======================================================
  function listElders(){
    if(!isReady()) return Promise.resolve(safeLS(LS_KEY_ELDERS, []));
    return window.SUPABASE.from('elders').select('*').then(function(r){
      if(r.error) throw r.error;
      var list = camelRows(r.data);
      if(list.length) safeSetLS(LS_KEY_ELDERS, list);
      return list;
    }).catch(function(e){
      console.warn('[DB.listElders]', e.message, '→ 本地');
      return safeLS(LS_KEY_ELDERS, []);
    });
  }

  function getElder(id){
    if(!isReady()){
      return Promise.resolve(safeLS(LS_KEY_ELDERS, []).find(function(x){ return x.id === id; }) || null);
    }
    return window.SUPABASE.from('elders').select('*').eq('id', id).limit(1).then(function(r){
      if(r.error) throw r.error;
      return camelRow((r.data || [])[0]) || null;
    }).catch(function(){
      return safeLS(LS_KEY_ELDERS, []).find(function(x){ return x.id === id; }) || null;
    });
  }

  function findElderByInviteCode(code){
    if(!isReady()){
      return Promise.resolve(safeLS(LS_KEY_ELDERS, []).find(function(x){ return x.inviteCode === code; }) || null);
    }
    return window.SUPABASE.from('elders').select('*').eq('invite_code', code.toUpperCase()).limit(1).then(function(r){
      if(r.error) throw r.error;
      return camelRow((r.data || [])[0]) || null;
    }).catch(function(){ return null; });
  }

  function findElderByPhone(phone){
    var digits = String(phone || '').replace(/\D/g, '');
    if(!digits || digits.length < 6) return Promise.resolve(null);
    if(!isReady()){
      return Promise.resolve(safeLS(LS_KEY_ELDERS, []).find(function(x){
        return String(x.phone || '').replace(/\D/g, '') === digits;
      }) || null);
    }
    return window.SUPABASE.from('elders').select('*').ilike('phone', '%' + digits + '%').limit(5).then(function(r){
      if(r.error) throw r.error;
      var list = camelRows(r.data);
      // 精确匹配优先
      var exact = list.find(function(x){ return String(x.phone || '').replace(/\D/g, '') === digits; });
      return exact || list[0] || null;
    }).catch(function(){ return null; });
  }

  function insertElder(data){
    var id = data.id || ('e' + Date.now() + Math.random().toString(36).slice(2,6));
    var inviteCode = data.inviteCode || (function(){
      var now = new Date();
      var p = function(n){ return String(n).padStart(2,'0'); };
      return '' + now.getFullYear() + p(now.getMonth()+1) + p(now.getDate()) + id.slice(-3);
    })();
    var row = {
      id: id,
      name: data.name,
      room: data.room || null,
      age: Number(data.age) || null,
      gender: data.gender || '男',
      ability: data.ability || '完全自理',
      history: data.history || '',
      allergy: data.allergy || '',
      care_level: data.careLevel || '二级护理',
      community: data.community || '',
      family: data.family || '',
      phone: data.phone || null,
      living: data.living || '机构养老',
      responder: data.responder || '院内护士',
      caregiver: data.caregiver || null,
      hr: Number(data.hr) || 75,
      bp: data.bp || '120/80',
      status: data.status || '良好',
      mood: data.mood || '平静',
      alert: data.alert || false,
      care_sent: data.careSent || false,
      invite_code: inviteCode
    };
    // 本地先加
    var ls = safeLS(LS_KEY_ELDERS, []);
    ls.push(camelRow(row));
    safeSetLS(LS_KEY_ELDERS, ls);
    // 云端
    if(isReady()){
      window.SUPABASE.from('elders').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertElder]', r.error.message);
        else console.log('[DB.insertElder] ✓', row.name, '授权码:', inviteCode);
      }).catch(function(e){ console.warn('[DB.insertElder]', e.message); });
    }
    return Promise.resolve(Object.assign({ inviteCode: inviteCode }, data, { id: id }));
  }

  function updateElder(id, patch){
    // 本地先更新
    var ls = safeLS(LS_KEY_ELDERS, []);
    var idx = ls.findIndex(function(x){ return x.id === id; });
    if(idx >= 0){ ls[idx] = Object.assign({}, ls[idx], patch); safeSetLS(LS_KEY_ELDERS, ls); }
    // 云端
    if(isReady()){
      var row = {};
      Object.keys(patch).forEach(function(k){
        // camelCase → snake_case（只映射已知字段）
        var map = { ability:'ability', history:'history', allergy:'allergy', careLevel:'care_level',
                    community:'community', family:'family', phone:'phone', living:'living',
                    responder:'responder', caregiver:'caregiver', hr:'hr', bp:'bp', status:'status',
                    mood:'mood', alert:'alert', careSent:'care_sent', room:'room', age:'age',
                    name:'name', inviteCode:'invite_code', exitDate:'exit_date' };
        row[map[k] || k] = patch[k];
      });
      row.updated_at = new Date().toISOString();
      window.SUPABASE.from('elders').update(row).eq('id', id).then(function(r){
        if(r.error) console.warn('[DB.updateElder]', r.error.message);
      });
    }
    return Promise.resolve();
  }

  function deleteElder(id){
    // 本地
    var ls = safeLS(LS_KEY_ELDERS, []).filter(function(x){ return x.id !== id; });
    safeSetLS(LS_KEY_ELDERS, ls);
    // 云端
    if(isReady()){
      window.SUPABASE.from('elders').delete().eq('id', id).then(function(r){
        if(r.error) console.warn('[DB.deleteElder]', r.error.message);
        else console.log('[DB.deleteElder] ✓ 已办理出院', id);
      });
    }
    return Promise.resolve();
  }

  // ======================================================
  // alerts CRUD
  // ======================================================
  function insertAlert(ev){
    var row = {
      id: ev.id || ('a' + Date.now() + Math.random().toString(36).slice(2,6)),
      elder_id: ev.elderId || null,
      elder_name: ev.elderName || null,
      room: ev.room || null,
      type: ev.type || 'emergency',
      source: ev.source || null,
      level: ev.level || 'critical',
      status: ev.status || 'pending',
      text: ev.text || '',
      code: ev.code || null,
      ts: ev.ts || Date.now()
    };
    var lsList = safeLS(LS_KEY_EMERGENCY, []);
    lsList.unshift(ev);
    safeSetLS(LS_KEY_EMERGENCY, lsList, 20);
    if(isReady()){
      window.SUPABASE.from('alerts').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertAlert]', r.error.message);
        else console.log('[DB.insertAlert] ✓', row.type, row.code);
      });
    }
    return Promise.resolve();
  }

  function listAlerts(filter){
    var f = filter || {};
    if(!isReady()){
      var all = safeLS(LS_KEY_EMERGENCY, []);
      if(f.elderId) all = all.filter(function(x){ return x.elderId === f.elderId; });
      if(f.status) all = all.filter(function(x){ return x.status === f.status; });
      return Promise.resolve(all);
    }
    var q = window.SUPABASE.from('alerts').select('*').order('created_at', { ascending: false });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.status) q = q.eq('status', f.status);
    if(f.limit) q = q.limit(f.limit);
    return q.then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    }).catch(function(){ return safeLS(LS_KEY_EMERGENCY, []); });
  }

  function updateAlertStatus(id, status){
    var ls = safeLS(LS_KEY_EMERGENCY, []);
    var found = ls.find(function(x){ return x.id === id; });
    if(found){ found.status = status; safeSetLS(LS_KEY_EMERGENCY, ls, 20); }
    if(isReady()){
      window.SUPABASE.from('alerts').update({ status: status, updated_at: new Date().toISOString() }).eq('id', id);
    }
    return Promise.resolve();
  }

  // ======================================================
  // daily_records CRUD
  // ======================================================
  function insertDailyRecord(data){
    var row = {
      elder_id: data.elderId,
      type: data.type,
      title: data.title || null,
      content: data.content || null,
      value: data.value != null ? Number(data.value) : null,
      unit: data.unit || null,
      record_date: data.recordDate || new Date().toISOString().slice(0,10)
    };
    if(isReady()){
      window.SUPABASE.from('daily_records').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertDailyRecord]', r.error.message);
        else console.log('[DB.insertDailyRecord] ✓', data.type, data.elderId);
      });
    }
    // 本地缓存（兜底）
    var ls = safeLS(LS_KEY_DAILY, []);
    ls.unshift(Object.assign({}, row, { id: 'd' + Date.now(), createdAt: new Date().toISOString() }));
    safeSetLS(LS_KEY_DAILY, ls, 100);
    return Promise.resolve();
  }

  function listDailyRecords(filter){
    var f = filter || {};
    if(!isReady()){
      var all = safeLS(LS_KEY_DAILY, []);
      if(f.elderId) all = all.filter(function(x){ return x.elder_id === f.elderId; });
      if(f.type) all = all.filter(function(x){ return x.type === f.type; });
      if(f.date) all = all.filter(function(x){ return x.record_date === f.date; });
      return Promise.resolve(all);
    }
    var q = window.SUPABASE.from('daily_records').select('*').order('created_at', { ascending: false });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.type) q = q.eq('type', f.type);
    if(f.date) q = q.eq('record_date', f.date);
    if(f.limit) q = q.limit(f.limit);
    return q.then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    }).catch(function(){ return safeLS(LS_KEY_DAILY, []); });
  }

  // ======================================================
  // care_tasks CRUD
  // ======================================================
  function insertCareTask(data){
    var row = {
      elder_id: data.elderId || null,
      type: data.type || 'custom',
      title: data.title || '',
      content: data.content || null,
      status: data.status || 'pending',
      assignee: data.assignee || null,
      shift: data.shift || null
    };
    if(isReady()){
      window.SUPABASE.from('care_tasks').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertCareTask]', r.error.message);
      });
    }
    return Promise.resolve();
  }

  function updateCareTaskStatus(id, status, completedBy){
    if(isReady()){
      var row = { status: status };
      if(status === 'done'){ row.completed_at = new Date().toISOString(); row.completed_by = completedBy || null; }
      window.SUPABASE.from('care_tasks').update(row).eq('id', id);
    }
    return Promise.resolve();
  }

  function listCareTasks(filter){
    var f = filter || {};
    if(!isReady()) return Promise.resolve([]);
    var q = window.SUPABASE.from('care_tasks').select('*').order('created_at', { ascending: false });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.status) q = q.eq('status', f.status);
    if(f.shift) q = q.eq('shift', f.shift);
    if(f.type) q = q.eq('type', f.type);
    return q.then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    }).catch(function(){ return []; });
  }

  // ======================================================
  // Realtime：多表订阅 + 全局连接状态跟踪
  // ======================================================
  var _channels = {};
  var _rtStatus = 'connecting';   // connecting | connected | error
  var _statusCbs = [];
  function setRtStatus(s){
    if(_rtStatus === s) return;
    _rtStatus = s;
    _statusCbs.forEach(function(cb){ try{ cb(s); }catch(e){} });
  }

  function subscribeTable(table, onEvent){
    /* 订阅单表 postgres_changes，自动转换 snake_case → camelCase */
    waitReady(8000).then(function(ready){
      if(!ready){
        console.log('[DB.subscribeTable] 无 Supabase，降级 storage');
        setRtStatus('error');
        return;
      }
      try{
        var chName = 'rt-' + table;
        if(_channels[chName]){ try{ _channels[chName].unsubscribe(); }catch(e){} }
        _channels[chName] = window.SUPABASE.channel(chName, {
          config: {
            broadcast: { self: true },
            realtime: { params: { eventsPerSecond: 2 } }  // 限流防抖
          }
        })
          .on('postgres_changes', { event: '*', schema: 'public', table: table }, function(payload){
            var raw = payload.new || payload.old || {};
            onEvent({
              event: payload.eventType.toUpperCase(),
              data: camelRow(raw),
              table: table
            });
          })
          .subscribe(function(status, err){
            if(status === 'SUBSCRIBED'){
              console.log('[DB.subscribeTable] ✓', table, 'Realtime 已订阅');
              setRtStatus('connected');
            } else if(status === 'CHANNEL_ERROR' || status === 'TIMED_OUT'){
              console.error('[DB.subscribeTable] ✗', table, '→', status,
                err ? ('详情: ' + (err.message || JSON.stringify(err))) : '(无附加信息)',
                '| 排查: 1) anon key 是否有效 2) 表是否已加入 supabase_realtime 发布 3) 网络/防火墙');
              setRtStatus('error');
            } else if(status === 'CLOSED'){
              console.warn('[DB.subscribeTable]', table, '→ 通道关闭（自动重连中）');
              setRtStatus('error');
            } else {
              console.log('[DB.subscribeTable]', table, '→', status);
            }
          });
      }catch(e){ console.warn('[DB.subscribeTable]', table, e.message); setRtStatus('error'); }
    });
  }

  function subscribeAlerts(cb){ subscribeTable('alerts', cb); }
  function subscribeElders(cb){ subscribeTable('elders', cb); }
  function subscribeDailyRecords(cb){ subscribeTable('daily_records', cb); }
  function subscribeCareTasks(cb){ subscribeTable('care_tasks', cb); }

  // ======================================================
  // 导出全局 API
  // ======================================================
  window.DB = {
    ready: isReady,
    waitReady: waitReady,
    camelRow: camelRow,
    // elders
    listElders: listElders,
    getElder: getElder,
    findElderByInviteCode: findElderByInviteCode,
    findElderByPhone: findElderByPhone,
    insertElder: insertElder,
    updateElder: updateElder,
    deleteElder: deleteElder,
    // alerts
    insertAlert: insertAlert,
    listAlerts: listAlerts,
    updateAlertStatus: updateAlertStatus,
    // daily_records
    insertDailyRecord: insertDailyRecord,
    listDailyRecords: listDailyRecords,
    // care_tasks
    insertCareTask: insertCareTask,
    updateCareTaskStatus: updateCareTaskStatus,
    listCareTasks: listCareTasks,
    // realtime
    subscribeTable: subscribeTable,
    subscribeAlerts: subscribeAlerts,
    subscribeElders: subscribeElders,
    subscribeDailyRecords: subscribeDailyRecords,
    subscribeCareTasks: subscribeCareTasks,
    // realtime 连接状态：'connecting' | 'connected' | 'error'
    realtimeStatus: function(){ return _rtStatus; },
    onRealtimeStatus: function(cb){
      _statusCbs.push(cb);
      if(_rtStatus !== 'connecting'){ try{ cb(_rtStatus); }catch(e){} }
    }
  };

  console.log('[DB V2] 统一数据层已加载（Supabase ' + (isReady() ? '就绪' : '未连接') + '，表: elders/alerts/daily_records/care_tasks）');
})();

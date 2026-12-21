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
  var _staffOrgId = null;

  function publicBase(){
    return String((window.NYB_CONFIG && window.NYB_CONFIG.push) || '').replace(/\/+$/, '');
  }
  function publicContext(){
    var onVolunteerPage = /\/staff\.html$/i.test(location.pathname);
    var volunteerAuth = safeLS('ylh_volunteer_auth_v1', null);
    if(onVolunteerPage) return { role: 'volunteer', token: volunteerAuth && volunteerAuth.token || '' };
    var session = safeLS('ylh_session_v1', null);
    if(session && session.role === 'elder'){
      var elderAuth = safeLS('ylh_elder_auth_v1', null);
      return { role: 'elder', token: elderAuth && elderAuth.token || '' };
    }
    if(session && session.role === 'family'){
      var binding = safeLS('ylh_family_bind_v1', null);
      var items = binding && Array.isArray(binding.elders) ? binding.elders : [];
      var active = items.find(function(x){ return x.id === binding.activeId; }) || items[0] || null;
      return { role: 'family', token: active && active.token || '' };
    }
    return null;
  }
  function publicApi(path, options, token){
    var base = publicBase();
    if(!base) return Promise.reject(new Error('未配置公共服务地址'));
    var opts = Object.assign({}, options || {});
    opts.headers = Object.assign({}, opts.headers || {}, { 'Content-Type': 'application/json' });
    if(token) opts.headers.Authorization = 'Bearer ' + token;
    return fetch(base + path, opts).then(function(resp){
      return resp.text().then(function(text){
        var data = {};
        try{ data = text ? JSON.parse(text) : {}; }catch(e){ data = { error: { message: text } }; }
        if(!resp.ok){
          var err = new Error(data && data.error && data.error.message || ('公共端请求失败（HTTP ' + resp.status + '）'));
          err.status = resp.status;
          throw err;
        }
        return data;
      });
    });
  }
  function publicData(action, params){
    var ctx = publicContext();
    if(!ctx || !ctx.token){
      var e = new Error('请先完成老人激活、家属绑定或志愿者登录');
      e.code = 'PUBLIC_AUTH_REQUIRED';
      return Promise.reject(e);
    }
    return publicApi('/api/public/data', {
      method: 'POST', body: JSON.stringify({ action: action, params: params || {} })
    }, ctx.token).then(function(result){ return result.data; });
  }
  function cacheElder(elder){
    if(!elder || !elder.id) return;
    var list = safeLS(LS_KEY_ELDERS, []);
    var idx = list.findIndex(function(x){ return x.id === elder.id; });
    if(idx >= 0) list[idx] = Object.assign({}, list[idx], elder); else list.push(elder);
    safeSetLS(LS_KEY_ELDERS, list);
  }
  function activateElder(code){
    return publicApi('/api/public/elder/activate', {
      method: 'POST', body: JSON.stringify({ code: code })
    }).then(function(result){
      var elder = camelRow(result.elder);
      safeSetLS('ylh_elder_auth_v1', { token: result.token, expiresAt: result.expiresAt, elderId: elder.id });
      safeSetLS('ylh_session_v1', { role: 'elder', elderId: elder.id, name: elder.name + '（老人端）', ts: Date.now() });
      cacheElder(elder);
      return { elder: elder, expiresAt: result.expiresAt };
    });
  }
  function bindFamily(credential){
    return publicApi('/api/public/family/bind', {
      method: 'POST', body: JSON.stringify({ credential: credential })
    }).then(function(result){
      var elder = camelRow(result.elder);
      cacheElder(elder);
      return { elder: elder, token: result.token, expiresAt: result.expiresAt };
    });
  }
  function loginVolunteer(identity, accessCode){
    return publicApi('/api/public/volunteer/login', {
      method: 'POST', body: JSON.stringify({ identity: identity, accessCode: accessCode })
    }).then(function(result){
      var volunteer = camelRow(result.volunteer);
      safeSetLS('ylh_volunteer_auth_v1', {
        token: result.token, expiresAt: result.expiresAt, volunteerId: volunteer.id
      });
      safeSetLS('ylh_vol_id', volunteer.id);
      return volunteer;
    });
  }
  function getPublicSession(){
    var ctx = publicContext();
    if(!ctx || !ctx.token) return Promise.reject(new Error('公共端登录已过期，请重新登录'));
    return publicApi('/api/public/session', { method: 'GET' }, ctx.token).then(function(result){
      if(result.elder) cacheElder(camelRow(result.elder));
      return result;
    });
  }
  function revokePublicToken(token){
    if(!token) return Promise.resolve();
    return publicApi('/api/public/logout', { method: 'POST', body: '{}' }, token).catch(function(){});
  }
  function withStaffOrg(row){
    if(_staffOrgId) row.org_id = _staffOrgId;
    return row;
  }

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
      orgId: row.org_id,
      name: row.name,
      age: row.age,
      gender: row.gender,
      elderId: row.elder_id,
      elderName: row.elder_name,
      room: row.room_no || row.room,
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
      volunteerId: row.volunteer_id,
      volunteerName: row.volunteer_name,
      address: row.address,
      contact: row.contact,
      note: row.note,
      serviceType: row.service_type,
      acceptedAt: row.accepted_at,
      recordContent: row.record_content,
      recordPhotos: row.record_photos,
      durationMin: row.duration_min,
      exception: row.exception,
      // volunteers
      skills: row.skills,
      rating: row.rating,
      totalOrders: row.total_orders,
      accessCode: row.access_code,
      joinedAt: row.joined_at,
      // work_orders
      taskId: row.task_id,
      unitPrice: row.unit_price,
      subsidy: row.subsidy,
      amount: row.amount,
      period: row.period,
      // medications
      dosage: row.dosage,
      freq: row.freq,
      times: row.times,
      stock: row.stock,
      active: row.active,
      // emergency_events
      alertId: row.alert_id,
      triggerText: row.trigger_text,
      called120: row.called_120,
      ambulanceNo: row.ambulance_no,
      videoRoom: row.video_room,
      // elders 扩展
      inviteCode: row.invite_code,
      caregiver: row.caregiver,
      exitDate: row.exit_date,
      ability: row.ability,
      history: row.history,
      allergy: row.allergy,
      // 机构养老扩展（新字段优先，兼容旧字段）
      livingType: row.living_type || row.living,
      roomNo: row.room_no || row.room,
      bedNo: row.bed_no,
      nursingLevel: row.nursing_level || row.care_level,
      primaryNurseId: row.primary_nurse_id,
      doctorId: row.doctor_id,
      admissionDate: row.admission_date,
      baselineVitals: row.baseline_vitals,
      careLevel: row.nursing_level || row.care_level,
      community: row.community,
      family: row.family,
      phone: row.phone,
      living: row.living_type || row.living,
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
    if(publicContext()) return publicData('elder.get').then(function(row){ return [camelRow(row)]; });
    function run(){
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
    // 页面初始化可能早于 Supabase 就绪：充分等待后查询；超时但客户端已存在时仍尝试查询
    if(!isReady()) return waitReady(10000).then(function(ok){
      if(ok || window.SUPABASE) return run();
      return safeLS(LS_KEY_ELDERS, []);
    });
    return run();
  }

  function getElder(id){
    if(publicContext()) return publicData('elder.get').then(camelRow);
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
      room: data.roomNo || data.room || null,
      room_no: data.roomNo || data.room || null,
      bed_no: data.bedNo || null,
      age: Number(data.age) || null,
      gender: data.gender || '男',
      ability: data.ability || '完全自理',
      history: data.history || '',
      allergy: data.allergy || '',
      care_level: data.nursingLevel || data.careLevel || '二级护理',
      nursing_level: data.nursingLevel || data.careLevel || '二级护理',
      primary_nurse_id: data.primaryNurseId || null,
      doctor_id: data.doctorId || null,
      admission_date: data.admissionDate || null,
      baseline_vitals: data.baselineVitals || null,
      community: data.community || '',
      address: data.address || null,
      family: data.family || '',
      phone: data.phone || null,
      living: data.livingType || data.living || '机构养老',
      living_type: data.livingType || data.living || '机构养老',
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
    // 云端：就绪前保存也要等待，避免页面刚打开时新增只写本地、刷新后丢失
    function cloudInsert(){
      withStaffOrg(row);
      return window.SUPABASE.from('elders').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertElder]', r.error.message);
        else console.log('[DB.insertElder] ✓', row.name, '授权码:', inviteCode);
        return Object.assign({ inviteCode: inviteCode }, data, { id: id });
      }).catch(function(e){
        console.warn('[DB.insertElder]', e.message);
        return Object.assign({ inviteCode: inviteCode }, data, { id: id });
      });
    }
    if(isReady()) return cloudInsert();
    return waitReady(8000).then(function(ok){
      if(ok || window.SUPABASE) return cloudInsert();
      return Object.assign({ inviteCode: inviteCode }, data, { id: id });
    });
  }

  function updateElder(id, patch){
    // 本地先更新
    var ls = safeLS(LS_KEY_ELDERS, []);
    var idx = ls.findIndex(function(x){ return x.id === id; });
    if(idx >= 0){ ls[idx] = Object.assign({}, ls[idx], patch); safeSetLS(LS_KEY_ELDERS, ls); }
    // 云端
    function cloudUpdate(){
      var row = {};
      Object.keys(patch).forEach(function(k){
        // camelCase → snake_case（只映射已知字段）
        var map = { ability:'ability', history:'history', allergy:'allergy', careLevel:'care_level',
                    community:'community', address:'address', family:'family', phone:'phone', living:'living',
                    responder:'responder', caregiver:'caregiver', hr:'hr', bp:'bp', status:'status',
                    mood:'mood', alert:'alert', careSent:'care_sent', room:'room', age:'age',
                    name:'name', inviteCode:'invite_code', exitDate:'exit_date' };
        row[map[k] || k] = patch[k];
      });
      // 机构养老字段：新旧字段双写，兼容老人端 / 家属端旧读取逻辑
      if(patch.livingType !== undefined){ row.living_type = patch.livingType; row.living = patch.livingType; }
      if(patch.living !== undefined){ row.living_type = patch.living; }
      if(patch.roomNo !== undefined){ row.room_no = patch.roomNo; row.room = patch.roomNo; }
      if(patch.room !== undefined){ row.room_no = patch.room; }
      if(patch.bedNo !== undefined) row.bed_no = patch.bedNo;
      if(patch.nursingLevel !== undefined){ row.nursing_level = patch.nursingLevel; row.care_level = patch.nursingLevel; }
      if(patch.primaryNurseId !== undefined) row.primary_nurse_id = patch.primaryNurseId;
      if(patch.doctorId !== undefined) row.doctor_id = patch.doctorId;
      if(patch.admissionDate !== undefined) row.admission_date = patch.admissionDate || null;
      if(patch.baselineVitals !== undefined) row.baseline_vitals = patch.baselineVitals;
      row.updated_at = new Date().toISOString();
      return window.SUPABASE.from('elders').update(row).eq('id', id).then(function(r){
        if(r.error) console.warn('[DB.updateElder]', r.error.message);
      });
    }
    if(isReady()) return cloudUpdate();
    return waitReady(8000).then(function(ok){ if(ok || window.SUPABASE) return cloudUpdate(); });
  }

  function deleteElder(id){
    // 本地
    var ls = safeLS(LS_KEY_ELDERS, []).filter(function(x){ return x.id !== id; });
    safeSetLS(LS_KEY_ELDERS, ls);
    // 云端
    function cloudDelete(){
      return window.SUPABASE.from('elders').delete().eq('id', id).then(function(r){
        if(r.error) console.warn('[DB.deleteElder]', r.error.message);
        else console.log('[DB.deleteElder] ✓ 已办理出院', id);
      });
    }
    if(isReady()) return cloudDelete();
    return waitReady(8000).then(function(ok){ if(ok || window.SUPABASE) return cloudDelete(); });
  }

  // ======================================================
  // alerts CRUD
  // ======================================================
  function insertAlert(ev){
    if(publicContext()) return publicData('alert.insert', ev).then(camelRow);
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
      withStaffOrg(row);
      window.SUPABASE.from('alerts').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertAlert]', r.error.message);
        else console.log('[DB.insertAlert] ✓', row.type, row.code);
      });
    }
    return Promise.resolve();
  }

  function listAlerts(filter){
    var f = filter || {};
    if(publicContext()) return publicData('alert.list', f).then(camelRows);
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
    if(publicContext()) return publicData('daily.insert', data).then(camelRow);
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
      withStaffOrg(row);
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
    if(publicContext()) return publicData('daily.list', f).then(camelRows);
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
      elder_name: data.elderName || null,
      type: data.type || 'custom',
      title: data.title || '',
      content: data.content || null,
      status: data.status || 'pending',
      assignee: data.assignee || null,
      shift: data.shift || null,
      volunteer_id: data.volunteerId || null,
      volunteer_name: data.volunteerName || null,
      address: data.address || null,
      contact: data.contact || null,
      note: data.note || null,
      service_type: data.serviceType || null
    };
    if(isReady()){
      withStaffOrg(row);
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
    if(publicContext()) return publicData('care_task.list', f).then(camelRows);
    function run(){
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
    // 页面初始化可能早于 Supabase 就绪：等一小段再查，避免误判为「无任务」
    if(!isReady()) return waitReady(10000).then(function(ok){ return ok ? run() : []; });
    return run();
  }

  // 通用更新（服务记录 / 接单 / 异常上报等）
  function updateCareTask(id, patch){
    if(publicContext()){
      var action = patch.status === 'accepted' ? 'care_task.accept' : 'care_task.update';
      return publicData(action, Object.assign({}, patch, { id: id })).then(camelRow);
    }
    if(!isReady()) return Promise.resolve();
    var row = {};
    if(patch.status !== undefined)        row.status = patch.status;
    if(patch.volunteerId !== undefined)   row.volunteer_id = patch.volunteerId;
    if(patch.volunteerName !== undefined) row.volunteer_name = patch.volunteerName;
    if(patch.acceptedAt !== undefined)    row.accepted_at = patch.acceptedAt;
    if(patch.recordContent !== undefined) row.record_content = patch.recordContent;
    if(patch.recordPhotos !== undefined)  row.record_photos = patch.recordPhotos;
    if(patch.durationMin !== undefined)   row.duration_min = patch.durationMin;
    if(patch.exception !== undefined)     row.exception = patch.exception;
    if(patch.completedBy !== undefined)   row.completed_by = patch.completedBy;
    if(patch.status === 'done'){ row.completed_at = new Date().toISOString(); }
    return window.SUPABASE.from('care_tasks').update(row).eq('id', id).then(function(r){
      if(r.error) console.warn('[DB.updateCareTask]', r.error.message);
    });
  }

  // ======================================================
  // volunteers 志愿者档案 CRUD
  // ======================================================
  function listVolunteers(filter){
    var f = filter || {};
    if(publicContext()) return publicData('volunteer.me').then(function(row){ return [camelRow(row)]; });
    if(!isReady()) return Promise.resolve(safeLS('ylh_volunteers_v1', []));
    var q = window.SUPABASE.from('volunteers').select('*').order('joined_at', { ascending: true });
    if(f.status) q = q.eq('status', f.status);
    return q.then(function(r){
      if(r.error) throw r.error;
      var rows = camelRows(r.data);
      safeSetLS('ylh_volunteers_v1', rows);
      return rows;
    }).catch(function(){ return safeLS('ylh_volunteers_v1', []); });
  }

  /* 机构员工（责任护士 / 医生）—— 下拉数据从 Supabase 读取 */
  function listCareStaff(){
    function run(){
      return window.SUPABASE.from('care_staff').select('*').order('role', { ascending: true }).then(function(r){
        if(r.error) throw r.error;
        return (r.data || []).filter(function(x){ return x.active !== false; }).map(function(x){
          return { id:x.id, name:x.name, role:x.role, phone:x.phone, active:x.active };
        });
      }).catch(function(){ return []; });
    }
    if(!isReady()) return waitReady(10000).then(function(ok){ return ok ? run() : []; });
    return run();
  }

  function insertVolunteer(data){
    var random = new Uint8Array(8);
    if(window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(random);
    else for(var i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256);
    var accessCode = data.accessCode || Array.prototype.map.call(random, function(n){
      return ('0' + n.toString(16)).slice(-2);
    }).join('').slice(0, 10).toUpperCase();
    var row = {
      id: data.id || ('v' + Date.now()),
      name: data.name || '',
      phone: data.phone || null,
      skills: data.skills || null,
      community: data.community || null,
      status: data.status || 'active',
      rating: data.rating || 5.0,
      total_orders: data.totalOrders || 0,
      access_code: accessCode
    };
    if(isReady()){
      withStaffOrg(row);
      window.SUPABASE.from('volunteers').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertVolunteer]', r.error.message);
      });
    }
    return Promise.resolve({ id: row.id, accessCode: accessCode });
  }

  function updateVolunteer(id, patch){
    if(publicContext()) return publicData('volunteer.incrementOrders', { id: id }).then(camelRow);
    if(!isReady()) return Promise.resolve();
    var row = {};
    if(patch.name !== undefined)   row.name = patch.name;
    if(patch.phone !== undefined)  row.phone = patch.phone;
    if(patch.skills !== undefined) row.skills = patch.skills;
    if(patch.status !== undefined) row.status = patch.status;
    if(patch.rating !== undefined) row.rating = patch.rating;
    if(patch.totalOrders !== undefined) row.total_orders = patch.totalOrders;
    return window.SUPABASE.from('volunteers').update(row).eq('id', id).then(function(r){
      if(r.error) console.warn('[DB.updateVolunteer]', r.error.message);
    });
  }

  // ======================================================
  // work_orders 收益工单
  // ======================================================
  function insertWorkOrder(data){
    if(publicContext()) return publicData('work_order.insert', data).then(function(row){ return camelRow(row).id; });
    var row = {
      id: data.id || ('WO' + Date.now()),
      volunteer_id: data.volunteerId || null,
      volunteer_name: data.volunteerName || null,
      task_id: data.taskId || null,
      elder_name: data.elderName || null,
      service_type: data.serviceType || null,
      duration_min: data.durationMin || 0,
      unit_price: data.unitPrice == null ? 30 : data.unitPrice,
      subsidy: data.subsidy == null ? 10 : data.subsidy,
      amount: data.amount || 0,
      status: data.status || 'unsettled',
      period: data.period || (new Date().toISOString().slice(0, 7))
    };
    if(isReady()){
      withStaffOrg(row);
      window.SUPABASE.from('work_orders').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertWorkOrder]', r.error.message);
      });
    }
    return Promise.resolve(row.id);
  }

  function listWorkOrders(filter){
    var f = filter || {};
    if(publicContext()) return publicData('work_order.list', f).then(camelRows);
    if(!isReady()) return Promise.resolve([]);
    var q = window.SUPABASE.from('work_orders').select('*').order('created_at', { ascending: false });
    if(f.volunteerId) q = q.eq('volunteer_id', f.volunteerId);
    if(f.period) q = q.eq('period', f.period);
    if(f.status) q = q.eq('status', f.status);
    return q.then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    }).catch(function(){ return []; });
  }

  function updateWorkOrderStatus(id, status){
    if(!isReady()) return Promise.resolve();
    return window.SUPABASE.from('work_orders').update({ status: status }).eq('id', id).then(function(r){
      if(r.error) console.warn('[DB.updateWorkOrderStatus]', r.error.message);
    });
  }

  // ======================================================
  // medications 药品管理
  // ======================================================
  function listMedications(filter){
    var f = filter || {};
    if(publicContext()) return publicData('medication.list', f).then(camelRows);
    if(!isReady()) return Promise.resolve(safeLS('ylh_meds_v1', []));
    var q = window.SUPABASE.from('medications').select('*').order('created_at', { ascending: true });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.active === true) q = q.eq('active', true);
    return q.then(function(r){
      if(r.error) throw r.error;
      var rows = camelRows(r.data);
      safeSetLS('ylh_meds_v1', rows);
      return rows;
    }).catch(function(){ return safeLS('ylh_meds_v1', []); });
  }

  function insertMedication(data){
    var row = {
      id: data.id || ('m' + Date.now()),
      elder_id: data.elderId || null,
      elder_name: data.elderName || null,
      name: data.name || '',
      dosage: data.dosage || null,
      freq: data.freq || null,
      times: data.times || null,
      stock: data.stock == null ? 0 : Number(data.stock),
      unit: data.unit || '片',
      note: data.note || null,
      active: data.active !== false
    };
    if(isReady()){
      withStaffOrg(row);
      window.SUPABASE.from('medications').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertMedication]', r.error.message);
      });
    }
    return Promise.resolve(row.id);
  }

  function updateMedication(id, patch){
    if(publicContext()) return publicData('medication.take', { id: id }).then(camelRow);
    if(!isReady()) return Promise.resolve();
    var row = {};
    if(patch.stock !== undefined) row.stock = patch.stock;
    if(patch.active !== undefined) row.active = patch.active;
    if(patch.dosage !== undefined) row.dosage = patch.dosage;
    if(patch.times !== undefined) row.times = patch.times;
    if(patch.note !== undefined) row.note = patch.note;
    return window.SUPABASE.from('medications').update(row).eq('id', id).then(function(r){
      if(r.error) console.warn('[DB.updateMedication]', r.error.message);
    });
  }

  // ======================================================
  // emergency_events 应急处置全链路
  // ======================================================
  var LS_KEY_EMG_EVENTS = 'ylh_emg_events_v1';

  function listEmergencyEvents(filter){
    var f = filter || {};
    if(publicContext()) return publicData('emergency.list', f).then(camelRows);
    if(!isReady()){
      var all = safeLS(LS_KEY_EMG_EVENTS, []);
      if(f.elderId) all = all.filter(function(x){ return x.elderId === f.elderId; });
      if(f.volunteerId) all = all.filter(function(x){ return x.volunteerId === f.volunteerId; });
      if(f.status) all = all.filter(function(x){ return x.status === f.status; });
      return Promise.resolve(all);
    }
    var q = window.SUPABASE.from('emergency_events').select('*').order('created_at', { ascending: false });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.volunteerId) q = q.eq('volunteer_id', f.volunteerId);
    if(f.status) q = q.eq('status', f.status);
    if(f.limit) q = q.limit(f.limit);
    return q.then(function(r){
      if(r.error) throw r.error;
      var rows = camelRows(r.data);
      safeSetLS(LS_KEY_EMG_EVENTS, rows, 50);
      return rows;
    }).catch(function(){ return safeLS(LS_KEY_EMG_EVENTS, []); });
  }

  function insertEmergencyEvent(data){
    var now = new Date().toISOString();
    var row = {
      id: data.id || ('ee' + Date.now() + Math.random().toString(36).slice(2,6)),
      alert_id: data.alertId || null,
      elder_id: data.elderId || null,
      elder_name: data.elderName || null,
      type: data.type || 'sos',
      trigger_text: data.triggerText || null,
      address: data.address || null,
      contact: data.contact || null,
      status: data.status || 'reported',
      called_120: !!data.called120,
      ambulance_no: data.ambulanceNo || null,
      volunteer_id: data.volunteerId || null,
      volunteer_name: data.volunteerName || null,
      video_room: data.videoRoom || null,
      timeline: data.timeline || [{ ts: Date.now(), text: '报警已接入，等待处置', by: '社区端' }],
      created_at: now,
      updated_at: now
    };
    // 本地缓存
    var ls = safeLS(LS_KEY_EMG_EVENTS, []);
    ls.unshift(camelRow(row));
    safeSetLS(LS_KEY_EMG_EVENTS, ls, 50);
    if(isReady()){
      withStaffOrg(row);
      window.SUPABASE.from('emergency_events').insert(row).then(function(r){
        if(r.error) console.warn('[DB.insertEmergencyEvent]', r.error.message);
        else console.log('[DB.insertEmergencyEvent] ✓', row.id, row.type);
      });
    }
    return Promise.resolve(camelRow(row));
  }

  function updateEmergencyEvent(id, patch){
    var row = { updated_at: new Date().toISOString() };
    if(patch.status !== undefined)        row.status = patch.status;
    if(patch.called120 !== undefined)     row.called_120 = !!patch.called120;
    if(patch.ambulanceNo !== undefined)   row.ambulance_no = patch.ambulanceNo;
    if(patch.volunteerId !== undefined)   row.volunteer_id = patch.volunteerId;
    if(patch.volunteerName !== undefined) row.volunteer_name = patch.volunteerName;
    if(patch.videoRoom !== undefined)     row.video_room = patch.videoRoom;
    if(patch.timeline !== undefined)      row.timeline = patch.timeline;
    if(patch.address !== undefined)       row.address = patch.address;
    // 本地
    var ls = safeLS(LS_KEY_EMG_EVENTS, []);
    var idx = ls.findIndex(function(x){ return x.id === id; });
    if(idx >= 0){
      ls[idx] = Object.assign({}, ls[idx], camelRow(row));
      safeSetLS(LS_KEY_EMG_EVENTS, ls, 50);
    }
    if(isReady()){
      return window.SUPABASE.from('emergency_events').update(row).eq('id', id).then(function(r){
        if(r.error) console.warn('[DB.updateEmergencyEvent]', r.error.message);
      });
    }
    return Promise.resolve();
  }

  // ======================================================
  // Supabase Auth：机构员工邮箱登录 + 员工资料
  // 必须成功写入 sb-xxxx-auth-token 到 LocalStorage
  // ======================================================
  function signInWithPassword(email, password){
    return waitReady(15000).then(function(ok){
      if(!ok) throw new Error('[认证服务连接失败] Supabase 客户端未就绪');
      console.log('[DB.signInWithPassword] →', email);
      return window.SUPABASE.auth.signInWithPassword({ email: email, password: password });
    }).then(function(r){
      // 【要求 1】必须验证 session 真的落地
      if(r.error){
        console.error('[DB.signInWithPassword] ❌ Supabase 返回 error:', r.error);
        throw r.error;
      }
      var session = r.data && r.data.session;
      var sbToken = session && session.access_token;
      var sbUser  = session && session.user;
      console.log('[DB.signInWithPassword] ✓ session=', !!session, 'user=', sbUser ? sbUser.email : null, 'token=', sbToken ? ('len=' + sbToken.length) : null);
      if(!session || !sbToken){
        throw new Error('[认证异常] Supabase 返回成功但没有 session');
      }
      // 强制验证 LocalStorage 里确实写入了 sb- token
      setTimeout(function(){
        var lsKeys = Object.keys(localStorage).filter(function(k){ return k.indexOf('sb-') === 0; });
        console.log('[DB.signInWithPassword] LocalStorage sb- keys =', lsKeys);
      }, 100);
      return r.data;
    });
  }

  function signOut(){
    _staffOrgId = null;
    return waitReady(5000).then(function(ok){
      if(!ok) return;
      return window.SUPABASE.auth.signOut();
    }).then(function(r){
      if(r && r.error) throw r.error;
    });
  }

  function getSession(){
    return waitReady(10000).then(function(ok){
      if(!ok) throw new Error('认证服务连接失败，请检查网络后重试');
      return window.SUPABASE.auth.getSession();
    }).then(function(r){
      if(r.error) throw r.error;
      return r.data.session || null;
    });
  }

  function onAuthStateChange(cb){
    return waitReady(10000).then(function(ok){
      return ok ? window.SUPABASE.auth.onAuthStateChange(cb) : null;
    });
  }

  function getProfile(userId){
    var idPromise = userId ? Promise.resolve(userId) : getSession().then(function(session){
      return session && session.user ? session.user.id : null;
    });
    return idPromise.then(function(id){
      if(!id) return null;
      return window.SUPABASE.from('profiles')
        .select('id,org_id,role,name,phone,created_at')
        .eq('id', id).limit(1);
    }).then(function(r){
      if(!r) return null;
      if(r.error) throw r.error;
      var p = (r.data || [])[0];
      if(p && p.org_id) _staffOrgId = p.org_id;
      return p ? {
        id: p.id, orgId: p.org_id, role: p.role, name: p.name,
        phone: p.phone, createdAt: p.created_at
      } : null;
    });
  }

  function requireStaffSession(roles){
    var allowed = roles || ['admin', 'nurse', 'doctor'];
    return getSession().then(function(session){
      if(!session || !session.user){
        var e = new Error('请先使用员工邮箱和密码登录');
        e.code = 'AUTH_REQUIRED';
        throw e;
      }
      return getProfile(session.user.id).then(function(profile){
        if(!profile || !profile.orgId){
          var e = new Error('该账号尚未配置员工档案或所属机构，请联系管理员');
          e.code = 'PROFILE_REQUIRED';
          throw e;
        }
        if(allowed.indexOf(profile.role) < 0){
          var e = new Error('当前账号无权进入机构工作台');
          e.code = 'ROLE_FORBIDDEN';
          throw e;
        }
        profile.email = session.user.email || '';
        return { user: session.user, accessToken: session.access_token, profile: profile };
      });
    });
  }

  function staffApi(path, options){
    return getSession().then(function(session){
      if(!session) throw new Error('登录已过期，请重新登录');
      var base = String((window.NYB_CONFIG && window.NYB_CONFIG.push) || '').replace(/\/+$/, '');
      if(!base) throw new Error('未配置员工管理服务器地址');
      var opts = options || {};
      opts.headers = Object.assign({}, opts.headers || {}, {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + session.access_token
      });
      return fetch(base + path, opts);
    }).then(function(resp){
      return resp.text().then(function(text){
        var data = {};
        try{ data = text ? JSON.parse(text) : {}; }catch(e){ data = { error: { message: text } }; }
        if(!resp.ok){
          var msg = data && data.error && data.error.message;
          throw new Error(msg || ('员工管理请求失败（HTTP ' + resp.status + '）'));
        }
        return data;
      });
    });
  }

  function listStaffAccounts(){ return staffApi('/api/staff', { method: 'GET' }); }
  function createStaffAccount(data){
    return staffApi('/api/staff', { method: 'POST', body: JSON.stringify(data) });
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

  function subscribePublicTable(table, onEvent){
    var chName = 'rt-' + table;
    if(_channels[chName]){ try{ _channels[chName].unsubscribe(); }catch(e){} }
    var previous = {}, first = true, stopped = false, timer = null;
    function loadRows(){
      if(table === 'elders') return listElders();
      if(table === 'alerts') return listAlerts({ limit: 50 });
      if(table === 'daily_records') return listDailyRecords({ limit: 50 });
      if(table === 'care_tasks') return listCareTasks({});
      if(table === 'volunteers') return listVolunteers({});
      if(table === 'work_orders') return listWorkOrders({});
      if(table === 'medications') return listMedications({});
      if(table === 'emergency_events') return listEmergencyEvents({ limit: 50 });
      return Promise.resolve([]);
    }
    function poll(){
      if(stopped) return;
      loadRows().then(function(rows){
        if(stopped) return;
        setRtStatus('connected');
        var current = {};
        (rows || []).forEach(function(row){
          if(!row || !row.id) return;
          var serialized = JSON.stringify(row);
          current[row.id] = serialized;
          if(!first && previous[row.id] !== serialized){
            onEvent({ event: previous[row.id] ? 'UPDATE' : 'INSERT', data: row, table: table });
          }
        });
        if(!first) Object.keys(previous).forEach(function(id){
          if(!current[id]) onEvent({ event: 'DELETE', data: { id: id }, table: table });
        });
        previous = current; first = false;
      }).catch(function(e){
        console.warn('[DB.publicRealtime]', table, e.message);
        setRtStatus('error');
      });
    }
    var channel = { unsubscribe: function(){ stopped = true; if(timer) clearInterval(timer); } };
    _channels[chName] = channel;
    poll(); timer = setInterval(poll, 10000);
    return channel;
  }

  function subscribeTable(table, onEvent){
    if(publicContext()) return subscribePublicTable(table, onEvent);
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
  function subscribeVolunteers(cb){ subscribeTable('volunteers', cb); }
  function subscribeWorkOrders(cb){ subscribeTable('work_orders', cb); }
  function subscribeMedications(cb){ subscribeTable('medications', cb); }
  function subscribeEmergencyEvents(cb){ subscribeTable('emergency_events', cb); }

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
    updateCareTask: updateCareTask,
    listCareTasks: listCareTasks,
    // volunteers
    listVolunteers: listVolunteers,
    listCareStaff: listCareStaff,
    insertVolunteer: insertVolunteer,
    updateVolunteer: updateVolunteer,
    // work_orders
    insertWorkOrder: insertWorkOrder,
    listWorkOrders: listWorkOrders,
    updateWorkOrderStatus: updateWorkOrderStatus,
    // medications
    listMedications: listMedications,
    insertMedication: insertMedication,
    updateMedication: updateMedication,
    // emergency_events
    listEmergencyEvents: listEmergencyEvents,
    insertEmergencyEvent: insertEmergencyEvent,
    updateEmergencyEvent: updateEmergencyEvent,
    // auth + 员工账号
    signInWithPassword: signInWithPassword,
    signOut: signOut,
    getSession: getSession,
    activateElder: activateElder,
    bindFamily: bindFamily,
    loginVolunteer: loginVolunteer,
    getPublicSession: getPublicSession,
    revokePublicToken: revokePublicToken,
    onAuthStateChange: onAuthStateChange,
    getProfile: getProfile,
    requireStaffSession: requireStaffSession,
    listStaffAccounts: listStaffAccounts,
    createStaffAccount: createStaffAccount,
    // realtime
    subscribeTable: subscribeTable,
    subscribeAlerts: subscribeAlerts,
    subscribeElders: subscribeElders,
    subscribeDailyRecords: subscribeDailyRecords,
    subscribeCareTasks: subscribeCareTasks,
    subscribeVolunteers: subscribeVolunteers,
    subscribeWorkOrders: subscribeWorkOrders,
    subscribeMedications: subscribeMedications,
    subscribeEmergencyEvents: subscribeEmergencyEvents,
    // realtime 连接状态：'connecting' | 'connected' | 'error'
    realtimeStatus: function(){ return _rtStatus; },
    onRealtimeStatus: function(cb){
      _statusCbs.push(cb);
      if(_rtStatus !== 'connecting'){ try{ cb(_rtStatus); }catch(e){} }
    }
  };

  console.log('[DB V2] 统一数据层已加载（Supabase ' + (isReady() ? '就绪' : '未连接') + '，表: elders/alerts/daily_records/care_tasks/emergency_events）');
})();

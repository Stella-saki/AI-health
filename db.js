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
  /* 云端回显会覆盖 ylh_* 当前缓存；机构端首次加载前先把旧缓存快照到 legacy，
   * 这样“云端已有 2 条、本机旧缓存有 12 条”时，迁移仍能把多出来的 10 条补上。 */
  var LEGACY_KEYS = {
    elders: 'ylh_elders_legacy_v1',
    volunteers: 'ylh_volunteers_legacy_v1',
    care_tasks: 'ylh_tasks_legacy_v1',
    medications: 'ylh_meds_legacy_v1',
    orders: 'ylh_orders_legacy_v1'
  };
  var LEGACY_FLAG = 'ylh_legacy_snapshot_v1';

  function publicBase(){
    return String((window.NYB_CONFIG && window.NYB_CONFIG.push) || '').replace(/\/+$/, '');
  }
  function publicContext(){
    var onVolunteerPage = /\/staff\.html$/i.test(location.pathname);
    var volunteerAuth = safeLS('ylh_volunteer_auth_v1', null);
    if(onVolunteerPage) return { role: 'volunteer', token: volunteerAuth && volunteerAuth.token || '' };
    var session = safeLS('ylh_session_v1', null);
    if(/\/(admin|nurse|pda)\.html$/i.test(location.pathname)) return null;
    if(location.pathname.endsWith('/family.html')) session={role:'family'};
    if(location.pathname.endsWith('/elder.html')) session={role:'elder'};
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
  async function rpc20(name, args){
    const client=await requireCloud();
    const {data,error}=await client.rpc(name,args);
    if(error) throw Object.assign(new Error(error.message),{code:error.code});
    return data;
  }
  async function dashboardCounts(orgId){
    const client = window.SUPABASE;
    if(!client || !isReady() || !orgId) throw new Error('机构数据尚未连接');

    const count = async (table, filter = query => query) => {
      const { count, error } = await filter(client.from(table)
        .select('org_id', {count:'exact',head:true}).eq('org_id',orgId))
        .abortSignal(AbortSignal.timeout(12000));
      if(error || !Number.isInteger(count)) throw error || new Error('未返回统计数量');
      return {value:count};
    };
    const communityOrders = query => query.eq('workflow',true).eq('type','volunteer');
    const queries = {
      elders: count('elders'),
      orders: count('care_tasks', communityOrders),
      residents: count('admissions', query=>query.eq('state','active')),
      enabledBeds: count('facility_beds', query=>query.eq('enabled',true)),
      nursing: count('care_tasks', query=>query.in('type',['turnover','medication','vital_check','round']).in('status',['pending','accepted'])),
      risks: count('alerts', query=>query.eq('is_simulated',false)),
      completed: count('care_tasks', query=>communityOrders(query).eq('status','done')),
      eligible: count('care_tasks', query=>communityOrders(query).not('status','in','(cancelled,rejected)'))
    };
    const settled = await Promise.allSettled(Object.values(queries));
    const values = Object.fromEntries(Object.keys(queries).map((key,index)=>[
      key,settled[index].status==='fulfilled' ? settled[index].value : {error:true}
    ]));
    function ratio(numerator,denominator,emptyNote){
      if(numerator.error || denominator.error) return {error:true};
      if(!denominator.value) return {note:emptyNote};
      return {value:(100*numerator.value/denominator.value).toFixed(1)+'%',
        note:numerator.value+' / '+denominator.value};
    }
    const {elders,orders,residents,nursing,risks,enabledBeds,completed,eligible} = values;
    return {elders,orders,residents,nursing,risks,
      beds:ratio(residents,enabledBeds,'暂无启用床位'),
      completion:ratio(completed,eligible,'暂无可计入的预约')};
  }
  function manage(op,p={}){return rpc20('manage20',{op,p});}
  async function publicData(op,p={}){
    const ctx=publicContext();
    if(!ctx?.token) throw new Error('请先激活或绑定');
    try{
      const result=await rpc20('portal20',{ticket:ctx.token,op,p});
      if(publicContext()?.token!==ctx.token) throw new Error('已切换授权');
      return result;
    }catch(err){
      if(err.code==='28000' && publicContext()?.token===ctx.token)
        window.dispatchEvent(new CustomEvent('nyb-revoked',{detail:ctx.role}));
      throw err;
    }
  }
  async function issueSession(kind,code,identity=''){
    const session=await rpc20('session20',{kind,credential:String(code||'').trim(),identity_key:identity});
    const op=kind==='volunteer'?'volunteer.me':'elder.get';
    const row=await rpc20('portal20',{ticket:session.token,op,p:{}});
    if(kind==='volunteer'){
      safeSetLS('ylh_volunteer_auth_v1',{...session,volunteerId:row.id});
      safeSetLS('ylh_vol_id',row.id);
      return camelRow(row);
    }
    const elder=camelRow(row);
    if(kind==='elder'){
      safeSetLS('ylh_elder_auth_v1',{...session,elderId:elder.id});
      safeSetLS('ylh_session_v1',{role:'elder',elderId:elder.id,name:elder.name,ts:Date.now()});
      cacheElder(elder);
    }
    return {...session,elder};
  }
  function cacheElder(elder){
    if(!elder || !elder.id) return;
    var list = safeLS(LS_KEY_ELDERS, []);
    var idx = list.findIndex(function(x){ return x.id === elder.id; });
    if(idx >= 0) list[idx] = Object.assign({}, list[idx], elder); else list.push(elder);
    safeSetLS(LS_KEY_ELDERS, list);
  }
  function activateElder(code){return issueSession('elder',code);}
  function bindFamily(code){return issueSession('family',code);}
  function loginVolunteer(id,code){return issueSession('volunteer',code,id);}
  async function getPublicSession(){
    const role=publicContext()?.role;
    if(role==='volunteer') return {role,volunteer:await publicData('volunteer.me')};
    return {role,elder:camelRow(await publicData('elder.get'))};
  }
  async function revokePublicToken(token){
    if(!token || token.startsWith('local-')) return;
    await rpc20('portal20',{ticket:token,op:'logout',p:{}}).catch(e=>console.warn('远程注销未确认',e.message));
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
  /* 云端强校验：管理员/机构端查询必须明确知道“没连上”还是“空表”，
   * 不能像普通页面那样静默返回本地缓存，否则云端故障会被误当成“有数据”。 */
  function requireCloud(timeout){
    return waitReady(timeout || 15000).then(function(ok){
      if(!ok || !window.SUPABASE){
        var msg = window.SUPABASE_LOAD_ERROR || 'Supabase 客户端未就绪（请检查网络或 vendor/supabase-js.min.js）';
        throw new Error(msg);
      }
      return window.SUPABASE;
    });
  }
  function withOrg(q, orgId){ return orgId ? q.eq('org_id', orgId) : q; }
  function ensureId(list){
    return (list || []).filter(function(x){ return x && x.id; });
  }
  function listEldersCloud(orgId){
    return requireCloud().then(function(sb){
      var q = sb.from('elders').select('*').order('created_at', { ascending: true });
      q = withOrg(q, orgId);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      var list = camelRows(r.data);
      safeSetLS(LS_KEY_ELDERS, list);
      return list;
    });
  }
  function listVolunteersCloud(orgId){
    return requireCloud().then(function(sb){
      var q = sb.from('volunteers').select('*').order('joined_at', { ascending: true });
      q = withOrg(q, orgId);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      var rows = camelRows(r.data);
      if(rows.length) safeSetLS('ylh_volunteers_v1', rows);
      return rows;
    });
  }
  async function getResponseTask(orgId,elderId,taskId){
    const client=await requireCloud();
    const {data,error}=await client.from('care_tasks')
      .select('id,status,volunteer_name,record_content,exception')
      .eq('org_id',orgId).eq('elder_id',elderId).eq('id',taskId).maybeSingle();
    if(error)throw error;
    return data ? camelRow(data) : null;
  }
  function listCareTasksCloud(orgId){
    return requireCloud().then(function(sb){
      var q = sb.from('care_tasks').select('*').order('created_at', { ascending: false });
      q = withOrg(q, orgId);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    });
  }
  function listMedicationsCloud(orgId){
    return requireCloud().then(function(sb){
      var q = sb.from('medications').select('*').order('created_at', { ascending: true });
      q = withOrg(q, orgId);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      var rows = camelRows(r.data);
      if(rows.length) safeSetLS('ylh_meds_v1', rows);
      return rows;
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
      archiveState:row.archive_state,careNeeds:row.care_needs,scopes:row.scopes,handler:row.handler,workflow:row.workflow,steps:row.steps,score:row.score,review:row.review,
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
      expiresAt: row.expires_at,
      // daily_records
      title: row.title,
      content: row.content,
      value: row.value,
      unit: row.unit,
      recordDate: row.record_date, doseKey:row.dose_key,
      // care_tasks
      assignee: row.assignee,
      shift: row.shift,
      completedAt: row.completed_at,
      completedBy: row.completed_by,
      scheduledAt: row.scheduled_at,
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
      responseTaskId: row.response_task_id,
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
      expiryDate: row.expiry_date,
      batchNo: row.batch_no,
      // 设备 / 体征 / 护理记录 / 简报（V17）
      deviceId: row.device_id,
      deviceType: row.device_type,
      metric: row.metric,
      measurementId: row.measurement_id,
      isSimulated: row.is_simulated,
      recordedAt: row.recorded_at,
      recordedBy: row.recorded_by,
      recordType: row.record_type,
      briefDate: row.brief_date,
      doctorVersion: row.doctor_version,
      familyVersion: row.family_version,
      model: row.model,
      isFallback: row.is_fallback,
      dataSnapshot: row.data_snapshot,
      kind: row.kind,
      lastSeen: row.last_seen,
      raw: row.raw,
      // emergency_events
      timeline: row.timeline,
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
  // 本地旧缓存 → Supabase 迁移（阶段一：老人 / 志愿者 / 任务 / 药品）
  // 规则：只补云端没有的 id，不覆盖云端已有记录；orgId 统一写成 org_id。
  // ======================================================
  function snapshotLocalLegacy(){
    if(safeLS(LEGACY_FLAG, null)) return { ok: true, skipped: true };
    var map = {
      elders: LS_KEY_ELDERS,
      volunteers: 'ylh_volunteers_v1',
      care_tasks: 'ylh_tasks_v1',
      medications: 'ylh_meds_v1',
      orders: 'ylh_orders_v1'
    };
    var counts = {};
    Object.keys(map).forEach(function(k){
      var list = ensureId(safeLS(map[k], []));
      if(list.length){ safeSetLS(LEGACY_KEYS[k], list); counts[k] = list.length; }
    });
    safeSetLS(LEGACY_FLAG, { ts: Date.now(), counts: counts });
    console.log('[DB.snapshotLocalLegacy] 已备份本机旧缓存：', counts);
    return { ok: true, counts: counts };
  }
  function mergeSource(currentKey, legacyKey){
    var byId = {};
    ensureId(safeLS(legacyKey, [])).forEach(function(x){ byId[x.id] = x; });
    ensureId(safeLS(currentKey, [])).forEach(function(x){ byId[x.id] = x; });
    return Object.keys(byId).map(function(id){ return byId[id]; });
  }
  function migrateNum(v){
    if(v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isNaN(n) ? null : n;
  }
  function migrateBool(v){ return v === true || v === 'true' || v === 1 || v === '1'; }
  function migrateIso(v){
    if(!v) return undefined;
    if(typeof v === 'number'){ try{ return new Date(v).toISOString(); }catch(e){ return undefined; } }
    var d = new Date(v);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  /* care_tasks.id 在云端是 uuid；本地历史任务 id 多是 't+时间戳'。
   * 用本地 id 生成稳定 UUID，同一任务重复迁移仍落到同一行。 */
  function migrateUuid(seed){
    var s = String(seed || '');
    if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return s;
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for(var i = 0; i < s.length; i++){
      h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 16777619);
      h2 = Math.imul(h2 ^ s.charCodeAt(i), 2246822519);
    }
    function hx(n){ return ('00000000' + ((n >>> 0).toString(16))).slice(-8); }
    var p1 = hx(h1), p2 = hx(h2), p3 = hx(h1 ^ h2), p4 = hx(Math.imul(h1, h2));
    return p1 + '-' + p2.slice(0,4) + '-4' + p2.slice(4,7) + '-8' + p3.slice(0,3) + '-' + p3.slice(3,7) + p4;
  }
  function mapElderRow(x, orgId){
    var row = {
      id: x.id,
      name: x.name || '未填',
      room: x.room || x.room_no || x.roomNo || null,
      room_no: x.room_no || x.roomNo || x.room || null,
      bed_no: x.bed_no || x.bedNo || null,
      age: migrateNum(x.age),
      gender: x.gender || null,
      ability: x.ability || null,
      history: x.history || null,
      allergy: x.allergy || null,
      care_level: x.care_level || x.careLevel || x.nursing_level || x.nursingLevel || null,
      nursing_level: x.nursing_level || x.nursingLevel || x.care_level || x.careLevel || null,
      community: x.community || null,
      family: x.family || null,
      phone: x.phone || null,
      living: x.living || x.living_type || x.livingType || null,
      living_type: x.living_type || x.livingType || x.living || null,
      responder: x.responder || null,
      address: x.address || null,
      hr: migrateNum(x.hr),
      bp: x.bp || null,
      status: x.status || null,
      mood: x.mood || null,
      alert: migrateBool(x.alert),
      care_sent: migrateBool(x.care_sent || x.careSent),
      invite_code: x.invite_code || x.inviteCode || null,
      caregiver: x.caregiver || null,
      exit_date: x.exit_date || x.exitDate || null,
      status_text: x.status_text || x.statusText || null,
      primary_nurse_id: x.primary_nurse_id || x.primaryNurseId || null,
      doctor_id: x.doctor_id || x.doctorId || null,
      admission_date: x.admission_date || x.admissionDate || null,
      baseline_vitals: x.baseline_vitals || x.baselineVitals || null,
      /* 以当前登录机构为准，避免旧 orgId 非法值/串机构 */
      org_id: orgId || x.org_id || x.orgId || null
    };
    return row;
  }
  function mapVolunteerRow(x, orgId){
    return {
      id: x.id,
      name: x.name || '未填',
      phone: x.phone || null,
      skills: x.skills || null,
      community: x.community || null,
      status: x.status || 'active',
      rating: migrateNum(x.rating),
      total_orders: migrateNum(x.total_orders || x.totalOrders),
      joined_at: migrateIso(x.joined_at || x.joinedAt),
      access_code: x.access_code || x.accessCode || null,
      org_id: orgId || x.org_id || x.orgId || null
    };
  }
  function mapTaskRow(x, orgId){
    var status = x.status || 'pending';
    if(status === 'processing') status = 'accepted';
    return {
      id: migrateUuid(x.id),
      elder_id: x.elder_id || x.elderId || null,
      elder_name: x.elder_name || x.elderName || null,
      type: x.type || 'staff_task',
      title: x.title || x.text || '本机任务',
      content: x.content || x.text || null,
      status: status,
      assignee: x.assignee || x.assigneeName || null,
      completed_by: x.completed_by || x.completedBy || null,
      completed_at: migrateIso(x.completed_at || x.completedAt),
      shift: x.shift || null,
      created_at: migrateIso(x.created_at || x.createdAt || x.ts),
      volunteer_id: x.volunteer_id || x.volunteerId || null,
      volunteer_name: x.volunteer_name || x.volunteerName || null,
      address: x.address || null,
      contact: x.contact || x.contactPhone || null,
      note: x.note || null,
      service_type: x.service_type || x.serviceType || null,
      accepted_at: migrateIso(x.accepted_at || x.acceptedAt),
      record_content: x.record_content || x.recordContent || null,
      record_photos: x.record_photos || x.recordPhotos || null,
      duration_min: migrateNum(x.duration_min || x.durationMin),
      exception: x.exception || null,
      org_id: orgId || x.org_id || x.orgId || null
    };
  }
  function mapMedicationRow(x, orgId){
    return {
      id: x.id,
      elder_id: x.elder_id || x.elderId || null,
      elder_name: x.elder_name || x.elderName || null,
      name: x.name || '未填',
      dosage: x.dosage || null,
      freq: x.freq || x.frequency || null,
      times: x.times || x.time_of_day || null,
      stock: migrateNum(x.stock),
      unit: x.unit || null,
      note: x.note || null,
      active: x.active !== false && x.active !== 'false',
      org_id: orgId || x.org_id || x.orgId || null
    };
  }
  function migrateLocalData(orgId){
    var defaultOrg = orgId || (safeLS('ylh_session_v1', {}) || {}).orgId || 'ec502e15-db02-44b1-b668-4cf1009a74ee';
    var sources = {
      elders: mergeSource(LS_KEY_ELDERS, LEGACY_KEYS.elders),
      volunteers: mergeSource('ylh_volunteers_v1', LEGACY_KEYS.volunteers),
      care_tasks: mergeSource('ylh_tasks_v1', LEGACY_KEYS.care_tasks),
      medications: mergeSource('ylh_meds_v1', LEGACY_KEYS.medications)
    };
    var mapped = {
      elders: sources.elders.map(function(x){ return mapElderRow(x, defaultOrg); }),
      volunteers: sources.volunteers.map(function(x){ return mapVolunteerRow(x, defaultOrg); }),
      care_tasks: sources.care_tasks.map(function(x){ return mapTaskRow(x, defaultOrg); }),
      medications: sources.medications.map(function(x){ return mapMedicationRow(x, defaultOrg); })
    };
    var result = { ok:true, total:0, inserted:{ elders:0, volunteers:0, care_tasks:0, medications:0 }, attempted:{}, errors:[] };
    Object.keys(mapped).forEach(function(k){ result.attempted[k] = mapped[k].length; });
    console.log('[DB.migrateLocalData] 本机待迁移：', result.attempted, '→ org', defaultOrg);
    return requireCloud().then(function(sb){
      return Object.keys(mapped).reduce(function(chain, table){
        return chain.then(function(){
          var rows = mapped[table];
          if(!rows.length) return;
          return sb.from(table).upsert(rows, { onConflict:'id', ignoreDuplicates:true }).then(function(r){
            if(r.error){
              console.error('[DB.migrateLocalData] ' + table + ' 迁移失败：', r.error);
              result.errors.push({ table: table, message: r.error.message });
            }else{
              result.inserted[table] = rows.length;
              result.total += rows.length;
              console.log('[DB.migrateLocalData] ' + table + ' 已提交 ' + rows.length + ' 条（云端已存在的 id 自动跳过）');
            }
          }).catch(function(e){
            console.error('[DB.migrateLocalData] ' + table + ' 异常：', e);
            result.errors.push({ table: table, message: e.message || String(e) });
          });
        });
      }, Promise.resolve()).then(function(){
        result.ok = result.errors.length === 0;
        console.log('[DB.migrateLocalData] 完成：', result);
        return result;
      });
    });
  }

  /* 旧本地生活服务叫单 ylh_orders_v1 → Supabase care_tasks（幂等 upsert） */
  function migrateLegacyOrders(orgId){
    var defaultOrg = orgId || (safeLS('ylh_session_v1', {}) || {}).orgId || 'ec502e15-db02-44b1-b668-4cf1009a74ee';
    var sources = mergeSource('ylh_orders_v1', LEGACY_KEYS.orders);
    var rows = sources.map(function(o){
      var row = mapTaskRow(o, defaultOrg);
      row.type = 'volunteer';
      row.title = '生活服务：' + (o.type || '生活服务');
      row.content = o.text || o.content || o.title || '';
      row.service_type = o.type || o.serviceType || '其他生活服务';
      row.note = '来源：' + (o.source === 'family' ? '家属代下单' : '老人语音叫单')
        + '；旧工单号 ' + (o.code || o.id || '') + '；已从本地迁移';
      row.address = o.address || null;
      row.contact = o.contact || o.phone || null;
      return row;
    });
    if(!rows.length) return Promise.resolve({ ok:true, total:0, inserted:0, errors:[] });
    return requireCloud().then(function(sb){
      return sb.from('care_tasks').upsert(rows, { onConflict: 'id' }).then(function(r){
        if(r.error){
          return { ok:false, total:rows.length, inserted:0, errors:[{ table:'care_tasks(orders)', message:r.error.message }] };
        }
        return { ok:true, total:rows.length, inserted:rows.length, errors:[] };
      });
    }).catch(function(e){
      return { ok:false, total:rows.length, inserted:0, errors:[{ table:'care_tasks(orders)', message:e.message || String(e) }] };
    });
  }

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
      hr: data.hr == null || data.hr === '' ? null : Number(data.hr),
      bp: data.bp || null,
      status: data.status || null,
      mood: data.mood || null,
      alert: data.alert || false,
      care_sent: data.careSent || false,
      invite_code: inviteCode
    };
    return requireCloud().then(function(sb){
      withStaffOrg(row);
      return sb.from('elders').insert(row).select('*').single();
    }).then(function(r){
      if(r.error) throw new Error(r.error.message);
      var elder = camelRow(r.data);
      cacheElder(elder);
      return elder;
    });
  }

  function updateElder(id, patch){
    return requireCloud().then(function(sb){
      var row = {};
      Object.keys(patch).forEach(function(k){
        // camelCase → snake_case（只映射已知字段）
        var map = { ability:'ability', history:'history', allergy:'allergy', careLevel:'care_level',
                    community:'community', address:'address', family:'family', phone:'phone', living:'living',
                    responder:'responder', caregiver:'caregiver', hr:'hr', bp:'bp', status:'status',
                    mood:'mood', alert:'alert', careSent:'care_sent', room:'room', age:'age',
                    name:'name', inviteCode:'invite_code', exitDate:'exit_date', livingType:'living_type', roomNo:'room_no', bedNo:'bed_no', nursingLevel:'nursing_level', primaryNurseId:'primary_nurse_id', doctorId:'doctor_id', admissionDate:'admission_date', baselineVitals:'baseline_vitals' };
        row[map[k] || k] = patch[k];
      });
      // 机构养老字段：新旧字段双写，兼容老人端 / 家属端旧读取逻辑
      if(patch.livingType !== undefined){ row.living_type = patch.livingType; row.living = patch.livingType; }
      if(patch.living !== undefined){ row.living_type = patch.living; }
      if(patch.roomNo !== undefined){ row.room_no = patch.roomNo; row.room = patch.roomNo; }
      if(patch.roomNo === undefined && patch.room !== undefined){ row.room_no = patch.room; }
      if(patch.bedNo !== undefined) row.bed_no = patch.bedNo;
      if(patch.nursingLevel !== undefined){ row.nursing_level = patch.nursingLevel; row.care_level = patch.nursingLevel; }
      if(patch.primaryNurseId !== undefined) row.primary_nurse_id = patch.primaryNurseId;
      if(patch.doctorId !== undefined) row.doctor_id = patch.doctorId;
      if(patch.admissionDate !== undefined) row.admission_date = patch.admissionDate || null;
      if(patch.baselineVitals !== undefined) row.baseline_vitals = patch.baselineVitals;
      row.updated_at = new Date().toISOString();
      return withOrg(sb.from('elders').update(row).eq('id', id), _staffOrgId).select('*').single();
    }).then(function(r){
      if(r.error) throw new Error(r.error.message);
      var elder = camelRow(r.data);
      cacheElder(elder);
      return elder;
    });
  }

  function dischargeElder(id){
    return requireCloud().then(function(sb){
      return sb.rpc('discharge_elder', { p_elder_id: id });
    }).then(function(r){
      if(r.error) throw new Error(r.error.message);
      var elder = camelRow(r.data);
      cacheElder(elder);
      return elder;
    });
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
      ts: ev.ts || Date.now(),
      is_simulated: ev.isSimulated === true,
      device_id: ev.deviceId || null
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
    if(f.cloudOnly && !isReady()) return Promise.reject(new Error('云端数据库未连接'));
    if(!isReady()){
      var all = safeLS(LS_KEY_EMERGENCY, []);
      if(f.elderId) all = all.filter(function(x){ return x.elderId === f.elderId; });
      if(f.status) all = all.filter(function(x){ return x.status === f.status; });
      return Promise.resolve(all);
    }
    var q = withOrg(window.SUPABASE.from('alerts').select('*'),_staffOrgId).order('created_at', { ascending: false });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.status) q = q.eq('status', f.status);
    if(f.limit) q = q.limit(f.limit);
    return q.then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    });
  }

  function updateAlertStatus(id, status){
    var ls = safeLS(LS_KEY_EMERGENCY, []);
    var found = ls.find(function(x){ return x.id === id; });
    if(found){ found.status = status; safeSetLS(LS_KEY_EMERGENCY, ls, 20); }
    if(isReady()){
      return window.SUPABASE.from('alerts').update({ status: status, updated_at: new Date().toISOString() }).eq('id', id)
        .then(function(r){ if(r.error) throw r.error; });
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
    if(f.cloudOnly && !isReady()) return Promise.reject(new Error('云端数据库未连接'));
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
    }).catch(function(error){ if(f.cloudOnly) throw error; return safeLS(LS_KEY_DAILY, []); });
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

  /* 机构护理任务：返回真实插入结果，失败会 throw（给 admin 生成任务用） */
  function createCareTask(data){
    if(publicContext())return publicData('order.create',data).then(camelRow);
    var row = {
      org_id: data.orgId || _staffOrgId || null,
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
    /* V17 才有的列：只有调用方明确传入时才写，避免未执行 V17 时志愿者派单插入失败 */
    if(data.scheduledAt) row.scheduled_at = data.scheduledAt;
    return requireCloud().then(function(sb){
      return sb.from('care_tasks').insert(row).select().single();
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRow(r.data);
    });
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

  /* 公共端：按老人读取非应急处置的生活服务任务（老人/家属“我的订单”） */
  function listServiceTasksByElder(elderId, orgId){
    if(publicContext())return publicData('care_task.list',{elderId}).then(camelRows);
    if(!elderId) return Promise.resolve([]);
    return requireCloud().then(function(sb){
      var q = sb.from('care_tasks').select('*')
        .eq('type', 'volunteer').eq('elder_id', elderId)
        .order('created_at', { ascending: false }).limit(50);
      if(orgId) q = q.eq('org_id', orgId);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data).filter(function(t){ return t.serviceType !== '应急处置'; });
    });
  }

  /* 公共端：直接订阅 care_tasks，页面自行按 elderId 过滤；不使用服务端轮询 */
  function subscribeServiceTasks(cb){
    if(publicContext())return subscribePublicTable('care_tasks',cb);
    return waitReady(8000).then(function(ready){
      if(!ready) throw new Error('Supabase 未就绪');
      var chName = 'rt-service-tasks-' + Date.now() + '-' + Math.random().toString(36).slice(2,6);
      var ch = window.SUPABASE.channel(chName)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'care_tasks' }, function(payload){
          try{ cb({ event: payload.eventType, data: camelRow(payload.new || payload.old) }); }
          catch(e){ console.error('[DB.subscribeServiceTasks]', e); }
        })
        .subscribe(function(status){
          if(status === 'SUBSCRIBED') console.log('[DB.subscribeServiceTasks] subscribed');
        });
      return { unsubscribe: function(){ try{ window.SUPABASE.removeChannel(ch); }catch(e){} } };
    });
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

  var DEFAULT_ORG_ID = 'ec502e15-db02-44b1-b668-4cf1009a74ee';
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
      access_code: accessCode,
      org_id: data.orgId || _staffOrgId || DEFAULT_ORG_ID
    };
    if(isReady()){
      return window.SUPABASE.from('volunteers').insert(row).select().then(function(r){
        if(r.error) throw new Error('注册写入失败：' + r.error.message);
        return { id: row.id, accessCode: accessCode };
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
    if(f.cloudOnly && !isReady()) return Promise.reject(new Error('云端数据库未连接'));
    if(!isReady()) return Promise.resolve(safeLS('ylh_meds_v1', []));
    var q = window.SUPABASE.from('medications').select('*').order('created_at', { ascending: true });
    if(f.elderId) q = q.eq('elder_id', f.elderId);
    if(f.active === true) q = q.eq('active', true);
    return q.then(function(r){
      if(r.error) throw r.error;
      var rows = camelRows(r.data);
      safeSetLS('ylh_meds_v1', rows);
      return rows;
    });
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
      expiry_date: data.expiryDate || null,
      active: data.active !== false
    };
    return requireCloud().then(async sb=>{
      withStaffOrg(row);
      const {error}=await sb.from('medications').insert(row);
      if(error)throw error;
      return row.id;
    });
  }

  function updateMedication(id, patch){
    if(publicContext()) return publicData('medication.take', { id: id,time:patch.time }).then(camelRow);
    if(!isReady())return Promise.reject(new Error('云端未连接'));
    var row = {};
    if(patch.stock !== undefined) row.stock = patch.stock;
    if(patch.active !== undefined) row.active = patch.active;
    if(patch.dosage !== undefined) row.dosage = patch.dosage;
    if(patch.times !== undefined) row.times = patch.times;
    if(patch.note !== undefined) row.note = patch.note;
    if(patch.expiryDate !== undefined) row.expiry_date = patch.expiryDate || null;
    return window.SUPABASE.from('medications').update(row).eq('id', id).then(function(r){
      if(r.error)throw r.error;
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
    });
  }

  function insertEmergencyEvent(data){
    if(!isReady())return Promise.reject(new Error('接警需要连接云端'));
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
    if(isReady()){
      withStaffOrg(row);
      return window.SUPABASE.from('emergency_events').insert(row).then(function(r){
        if(r.error) throw r.error;
        return camelRow(row);
      });
    }
    return Promise.resolve(camelRow(row));
  }

  function updateEmergencyEvent(id, patch){
    if(!isReady())return Promise.reject(new Error('处置需要连接云端'));
    var row = { updated_at: new Date().toISOString() };
    if(patch.status !== undefined)        row.status = patch.status;
    if(patch.called120 !== undefined)     row.called_120 = !!patch.called120;
    if(patch.ambulanceNo !== undefined)   row.ambulance_no = patch.ambulanceNo;
    if(patch.volunteerId !== undefined)   row.volunteer_id = patch.volunteerId;
    if(patch.volunteerName !== undefined) row.volunteer_name = patch.volunteerName;
    if(patch.videoRoom !== undefined)     row.video_room = patch.videoRoom;
    if(patch.timeline !== undefined)      row.timeline = patch.timeline;
    if(patch.address !== undefined)       row.address = patch.address;
    if(isReady()){
      return window.SUPABASE.from('emergency_events').update(row).eq('id', id).select('*').single().then(function(r){
        if(r.error) throw r.error;
        return camelRow(r.data);
      });
    }
    return Promise.resolve();
  }

  // ======================================================
  // V17 机构养老：devices / vital_signs / care_records / daily_briefs
  // 全部写 Supabase；localStorage 不作第二数据源。
  // ======================================================
  function listDevices(filter){
    var f = filter || {};
    return requireCloud().then(function(sb){
      var q = sb.from('devices').select('*').order('created_at', { ascending: true });
      q = withOrg(q, f.orgId || _staffOrgId);
      if(f.elderId) q = q.eq('elder_id', f.elderId);
      if(f.type) q = q.eq('type', f.type);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    });
  }

  /* 家属绑定真实会话（只读视图，不含 token_hash） */
  async function listFamilyBindings(){
    return (await manage('grants')).map(r=>({...camelRow(r),revokedAt:r.revoked_at}));
  }

  function listVitalSigns(filter){
    if(publicContext())return publicData('vital.list',filter||{}).then(camelRows);
    var f = filter || {};
    return requireCloud().then(function(sb){
      var q = sb.from('vital_signs').select('*').order('recorded_at', { ascending: false });
      q = withOrg(q, f.orgId || _staffOrgId);
      if(f.elderId) q = q.eq('elder_id', f.elderId);
      if(f.metric) q = q.eq('metric', f.metric);
      if(f.since) q = q.gte('recorded_at', f.since);
      q = q.limit(f.limit || 100);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    });
  }

  function insertVitalSign(data){
    var row = {
      org_id: data.orgId || _staffOrgId || null,
      elder_id: data.elderId || null,
      device_id: data.deviceId || null,
      device_type: data.deviceType || null,
      metric: data.metric || 'unknown',
      value: data.value == null || data.value === '' ? null : Number(data.value),
      unit: data.unit || null,
      source: data.source || 'simulator',
      is_simulated: data.isSimulated !== false,
      recorded_at: data.recordedAt || new Date().toISOString(),
      raw: data.raw || null
    };
    return requireCloud().then(function(sb){
      return sb.from('vital_signs').insert(row).select().single();
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRow(r.data);
    });
  }

  function listCareRecords(filter){
    if(publicContext())return publicData('care.list',filter||{}).then(camelRows);
    var f = filter || {};
    return requireCloud().then(function(sb){
      var q = sb.from('care_records').select('*').order('recorded_at', { ascending: false });
      q = withOrg(q, f.orgId || _staffOrgId);
      if(f.elderId) q = q.eq('elder_id', f.elderId);
      if(f.taskId) q = q.eq('task_id', f.taskId);
      if(f.since) q = q.gte('recorded_at', f.since);
      q = q.limit(f.limit || 100);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    });
  }

  function insertCareRecord(data){
    var row = {
      org_id: data.orgId || _staffOrgId || null,
      elder_id: data.elderId || null,
      elder_name: data.elderName || null,
      task_id: data.taskId || null,
      record_type: data.recordType || data.type || 'custom',
      content: data.content || null,
      value: data.value == null || data.value === '' ? null : Number(data.value),
      unit: data.unit || null,
      recorded_by: data.recordedBy || null,
      shift: data.shift || null,
      is_simulated: data.isSimulated === true,
      recorded_at: data.recordedAt || new Date().toISOString(),
      raw: data.raw || null
    };
    return requireCloud().then(function(sb){
      return sb.from('care_records').insert(row).select().single();
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRow(r.data);
    });
  }

  function listDailyBriefs(filter){
    if(publicContext())return publicData('brief.list',filter||{}).then(camelRows);
    var f = filter || {};
    return requireCloud().then(function(sb){
      var q = sb.from('daily_briefs').select('*').order('created_at', { ascending: false });
      q = withOrg(q, f.orgId || _staffOrgId);
      if(f.elderId) q = q.eq('elder_id', f.elderId);
      if(f.kind) q = q.eq('kind', f.kind);
      q = q.limit(f.limit || 20);
      return q;
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRows(r.data);
    });
  }

  function insertDailyBrief(data){
    var row = {
      org_id: data.orgId || _staffOrgId || null,
      elder_id: data.elderId || null,
      elder_name: data.elderName || null,
      kind: data.kind || 'daily',
      brief_date: data.briefDate || new Date().toISOString().slice(0, 10),
      shift: data.shift || null,
      doctor_version: data.doctorVersion || null,
      family_version: data.familyVersion || null,
      source: data.source || 'fallback',
      model: data.model || null,
      is_fallback: data.isFallback === true,
      data_snapshot: data.dataSnapshot || null
    };
    return requireCloud().then(function(sb){
      return sb.from('daily_briefs').insert(row).select().single();
    }).then(function(r){
      if(r.error) throw r.error;
      return camelRow(r.data);
    });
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

  /* 员工邮箱登录：Auth 成功后再取 profiles 档案，返回 index 顶部登录面板需要的 { user, profile } */
  function signIn(email, password){
    return signInWithPassword(email, password).then(function(data){
      var uid = data && data.user && data.user.id;
      if(!uid) throw new Error('登录成功但缺少用户信息');
      return getProfile(uid).then(function(profile){
        if(!profile || !profile.orgId){
          var e = new Error('该账号尚未配置员工档案或所属机构，请联系管理员');
          e.code = 'PROFILE_REQUIRED';
          throw e;
        }
        return { user: data.user, session: data.session, profile: profile };
      });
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
      if(table === 'daily_briefs') return listDailyBriefs();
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
    poll(); timer = setInterval(poll, ['care_tasks','emergency_events'].includes(table) ? 2500 : 10000);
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

  /* 家属端读取 AI 每日简报：直接订阅 daily_briefs（V17 已加入 publication） */
  function subscribeDailyBriefs(cb){
    if(publicContext())return subscribePublicTable('daily_briefs',cb);
    return waitReady(8000).then(function(ready){
      if(!ready) throw new Error('Supabase 未就绪');
      var chName = 'rt-daily_briefs-' + Date.now() + '-' + Math.random().toString(36).slice(2,6);
      var ch = window.SUPABASE.channel(chName)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_briefs' }, function(payload){
          try{ cb({ event: payload.eventType, data: camelRow(payload.new || payload.old) }); }
          catch(e){ console.error('[DB.subscribeDailyBriefs]', e); }
        })
        .subscribe(function(status){
          if(status === 'SUBSCRIBED') console.log('[DB.subscribeDailyBriefs] subscribed');
        });
      return { unsubscribe: function(){ try{ window.SUPABASE.removeChannel(ch); }catch(e){} } };
    });
  }

  // ======================================================
  // 导出全局 API
  // ======================================================
  window.DB = {
    manage, publicData,
    ready: isReady,
    waitReady: waitReady,
    camelRow: camelRow,
    // 云端强校验查询（机构端用，失败会 throw，不静默回退）
    dashboardCounts: dashboardCounts,
    listEldersCloud: listEldersCloud,
    listVolunteersCloud: listVolunteersCloud,
    listCareTasksCloud: listCareTasksCloud,
    getResponseTask: getResponseTask,
    listMedicationsCloud: listMedicationsCloud,
    migrateLocalData: migrateLocalData,
    migrateLegacyOrders: migrateLegacyOrders,
    snapshotLocalLegacy: snapshotLocalLegacy,
    // elders
    listElders: listElders,
    getElder: getElder,
    findElderByInviteCode: findElderByInviteCode,
    findElderByPhone: findElderByPhone,
    insertElder: insertElder,
    updateElder: updateElder,
    dischargeElder: dischargeElder,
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
    createCareTask: createCareTask,
    updateCareTaskStatus: updateCareTaskStatus,
    updateCareTask: updateCareTask,
    listCareTasks: listCareTasks,
    listServiceTasksByElder: listServiceTasksByElder,
    subscribeServiceTasks: subscribeServiceTasks,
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
    // 机构养老 V17
    listFamilyBindings: listFamilyBindings,
    listDevices: listDevices,
    listVitalSigns: listVitalSigns,
    insertVitalSign: insertVitalSign,
    listCareRecords: listCareRecords,
    insertCareRecord: insertCareRecord,
    listDailyBriefs: listDailyBriefs,
    insertDailyBrief: insertDailyBrief,
    // emergency_events
    listEmergencyEvents: listEmergencyEvents,
    insertEmergencyEvent: insertEmergencyEvent,
    updateEmergencyEvent: updateEmergencyEvent,
    // auth + 员工账号
    signIn: signIn,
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
    subscribeDailyBriefs: subscribeDailyBriefs,
    // realtime 连接状态：'connecting' | 'connected' | 'error'
    realtimeStatus: function(){ return _rtStatus; },
    onRealtimeStatus: function(cb){
      _statusCbs.push(cb);
      if(_rtStatus !== 'connecting'){ try{ cb(_rtStatus); }catch(e){} }
    }
  };

  console.log('[DB V2] 统一数据层已加载（Supabase ' + (isReady() ? '就绪' : '未连接') + '，表: elders/alerts/daily_records/care_tasks/emergency_events）');
})();

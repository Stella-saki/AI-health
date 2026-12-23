/* ============================================================
 * 暖阳伴 · 机构养老设备监测与模拟器
 * 说明：没有真实硬件时，本模块用定时器模拟手环/雷达/床垫/声学数据，
 *       所有写入都带 is_simulated=true，界面也会标注“设备模拟数据”。
 * 逻辑：读取 -> 三级告警判定 -> 5 分钟同类告警抑制 -> 写 vital_signs / alerts
 * 医疗边界：只做记录、提醒、观察建议，不做诊断/处方。
 * ============================================================ */
(function(){
  'use strict';

  var ALERT_LEVEL = { critical:'紧急', important:'重要', info:'提示' };
  var DEVICE_LABEL = { band:'手环', radar:'毫米波雷达', mattress:'智能床垫', acoustic:'声学监测' };
  var METRIC_LABEL = { hr:'心率', rr:'呼吸', spo2:'血氧', bp_sys:'收缩压', fall:'跌倒信号', out_of_bed:'夜间离床', device_offline:'设备离线', motion:'体动', bed_state:'在床状态' };

  function num(v){ var n = Number(v); return isNaN(n) ? null : n; }
  function isNightAt(iso){
    var d = iso ? new Date(iso) : new Date();
    var h = d.getHours();
    return h >= 22 || h < 6;
  }
  function baselineHr(elder){
    var b = elder && elder.baselineVitals && num(elder.baselineVitals.hr);
    if(!b || b > 110 || b < 50) b = num(elder && elder.hr);
    if(!b || b > 110 || b < 50) b = 75;
    return b;
  }
  function baselineBpSys(elder){
    var bp = elder && elder.baselineVitals && elder.baselineVitals.bp;
    if(!bp && elder && elder.bp) bp = elder.bp;
    if(bp){
      var m = String(bp).match(/(\d{2,3})/);
      if(m) return num(m[1]) || 120;
    }
    return 120;
  }

  /* 纯判定函数：输入一条设备读数，输出告警（无告警返回 null） */
  function evaluateReading(reading, elder){
    if(!reading || !elder) return null;
    var metric = reading.metric;
    var value = num(reading.value);
    var raw = reading.raw || {};
    var src = reading.deviceType || 'device';
    var ts = reading.recordedAt || new Date().toISOString();

    if(metric === 'fall'){
      var posture = raw.postureChange === true || raw.posture_change === true;
      var acoustic = raw.acousticAnomaly === true || raw.acoustic_anomaly === true;
      if(posture && acoustic){
        return { level:'critical', type:'fall', source:'radar+acoustic',
          text:'[设备模拟] 雷达姿态突变 + 声学异常，疑似跌倒（双模态）；请立即核实并启动应急处置。' };
      }
      if(posture || acoustic){
        return { level:'important', type:'fall', source: posture ? 'radar' : 'acoustic',
          text:'[设备模拟] 仅' + (posture ? '雷达姿态' : '声学') + '单模信号，待确认；请查看老人并联系核实。' };
      }
      return null;
    }

    if(metric === 'out_of_bed'){
      var night = raw.night === true || isNightAt(ts);
      if(!night || value == null) return null;
      var mins = Math.round(value / 60);
      if(value >= 600){
        return { level:'critical', type:'out_of_bed', source:src,
          text:'[设备模拟] 夜间离床已 ' + mins + ' 分钟（≥10 分钟），请立即核实是否有跌倒/不适。' };
      }
      if(value >= 300){
        return { level:'important', type:'out_of_bed', source:src,
          text:'[设备模拟] 夜间离床已 ' + mins + ' 分钟（≥5 分钟），请核实是否如厕或需要协助。' };
      }
      if(value >= 60){
        return { level:'info', type:'out_of_bed', source:src,
          text:'[设备模拟] 夜间离床 ' + mins + ' 分钟，持续观察；超过 5 分钟会升级为重要告警。' };
      }
      return null;
    }

    if(metric === 'device_offline'){
      return { level:'important', type:'device_offline', source:src,
        text:'[设备模拟] ' + (DEVICE_LABEL[src] || src) + ' 离线，请检查设备与网络。' };
    }

    if(metric === 'hr'){
      var b = baselineHr(elder);
      if(value == null) return null;
      if(value >= 135 || value <= 45){
        return { level:'critical', type:'vital_deviation', source:src,
          text:'[设备模拟] 心率 ' + value + ' bpm，明显偏离基线 ' + b + ' bpm；请立即复测并联系医护人员观察。' };
      }
      if(Math.abs(value - b) >= 30){
        return { level:'important', type:'vital_deviation', source:src,
          text:'[设备模拟] 心率 ' + value + ' bpm，偏离基线 ' + b + ' bpm；建议复测并持续观察。' };
      }
      if(Math.abs(value - b) >= 15){
        return { level:'info', type:'vital_deviation', source:src,
          text:'[设备模拟] 心率 ' + value + ' bpm，略偏离基线 ' + b + ' bpm，继续观察。' };
      }
      return null;
    }

    if(metric === 'spo2'){
      if(value == null) return null;
      if(value < 90) return { level:'critical', type:'vital_deviation', source:src, text:'[设备模拟] 血氧 ' + value + '%，明显偏低；请立即核实并联系医护人员。' };
      if(value < 94) return { level:'important', type:'vital_deviation', source:src, text:'[设备模拟] 血氧 ' + value + '%，低于日常范围，建议复测并观察。' };
      if(value < 96) return { level:'info', type:'vital_deviation', source:src, text:'[设备模拟] 血氧 ' + value + '%，略低，继续观察。' };
      return null;
    }

    if(metric === 'rr'){
      if(value == null) return null;
      if(value > 30 || value < 8) return { level:'critical', type:'vital_deviation', source:src, text:'[设备模拟] 呼吸 ' + value + ' 次/分，明显偏离日常范围；请立即核实并联系医护人员。' };
      if(Math.abs(value - 16) >= 6) return { level:'important', type:'vital_deviation', source:src, text:'[设备模拟] 呼吸 ' + value + ' 次/分，偏离日常范围，建议复测并观察。' };
      if(Math.abs(value - 16) >= 3) return { level:'info', type:'vital_deviation', source:src, text:'[设备模拟] 呼吸 ' + value + ' 次/分，略偏离日常范围，继续观察。' };
      return null;
    }

    if(metric === 'bp_sys'){
      var bbp = baselineBpSys(elder);
      if(value == null) return null;
      if(value >= 180 || value <= 90) return { level:'critical', type:'vital_deviation', source:src, text:'[设备模拟] 收缩压 ' + value + ' mmHg，明显偏离基线 ' + bbp + '；请立即复测并联系医护人员。' };
      if(Math.abs(value - bbp) >= 30) return { level:'important', type:'vital_deviation', source:src, text:'[设备模拟] 收缩压 ' + value + ' mmHg，偏离基线 ' + bbp + '；建议复测并持续观察。' };
      if(Math.abs(value - bbp) >= 15) return { level:'info', type:'vital_deviation', source:src, text:'[设备模拟] 收缩压 ' + value + ' mmHg，略偏离基线 ' + bbp + '，继续观察。' };
      return null;
    }

    return null;
  }

  function findDevice(devices, elderId, type){
    var list = devices || [];
    for(var i = 0; i < list.length; i++){
      if(String(list[i].elderId || list[i].elder_id) === String(elderId) && String(list[i].type) === type) return list[i];
    }
    return null;
  }

  function makeReading(opts){
    var elder = opts.elder;
    var type = opts.deviceType;
    var devices = opts.devices || [];
    var dev = findDevice(devices, elder.id, type);
    var now = new Date().toISOString();
    return {
      orgId: opts.orgId,
      elderId: elder.id,
      elderName: elder.name || '未填',
      deviceId: dev ? dev.id : ('sim-' + elder.id + '-' + type),
      deviceType: type,
      metric: opts.metric,
      value: opts.value,
      unit: opts.unit || null,
      source: opts.source || type,
      recordedAt: now,
      isSimulated: true,
      raw: opts.raw || {}
    };
  }

  /* 场景生成：每个场景都返回一条明确标注模拟的 reading */
  function scenarioReading(scenario, elder, orgId, devices){
    var b = baselineHr(elder);
    if(scenario === 'normal'){
      var vals = [72, 76, 80, 84, 88];
      var v = vals[Math.floor(Math.random() * vals.length)];
      return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'hr', value:v, unit:'bpm' });
    }
    if(scenario === 'hr_info')  return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'hr', value:Math.round(b + 20), unit:'bpm' });
    if(scenario === 'hr_important') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'hr', value:Math.round(b + 35), unit:'bpm' });
    if(scenario === 'hr_critical') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'hr', value:Math.max(140, Math.round(b + 60)), unit:'bpm' });
    if(scenario === 'fall_single') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'radar', metric:'fall', value:1, raw:{ postureChange:true, acousticAnomaly:false } });
    if(scenario === 'fall_dual') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'radar', metric:'fall', value:1, raw:{ postureChange:true, acousticAnomaly:true } });
    if(scenario === 'oob_info') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'mattress', metric:'out_of_bed', value:120, unit:'s', raw:{ night:true } });
    if(scenario === 'oob_important') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'mattress', metric:'out_of_bed', value:480, unit:'s', raw:{ night:true } });
    if(scenario === 'oob_critical') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'mattress', metric:'out_of_bed', value:720, unit:'s', raw:{ night:true } });
    if(scenario === 'offline') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'device_offline', value:1, raw:{} });
    if(scenario === 'spo2_low') return makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'spo2', value:91, unit:'%' });
    return null;
  }

  function uuid(){
    try{ if(window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID(); }catch(e){}
    return 'a' + Date.now() + Math.random().toString(36).slice(2, 8);
  }

  function getSb(){
    if(!window.SUPABASE) throw new Error('Supabase 客户端未就绪');
    return window.SUPABASE;
  }

  async function isSuppressed(alert, orgId){
    try{
      var sb = getSb();
      var since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      var q = sb.from('alerts').select('id').eq('elder_id', alert.elderId).eq('type', alert.type).gt('created_at', since).limit(1);
      if(orgId) q = q.eq('org_id', orgId);
      var r = await q;
      if(r.error){ console.warn('[NYBMonitor] 误报抑制查询失败：', r.error.message); return false; }
      return !!(r.data && r.data.length);
    }catch(e){
      console.warn('[NYBMonitor] 误报抑制查询异常：', e.message || e);
      return false;
    }
  }

  async function emitReading(reading, elder, opts){
    opts = opts || {};
    if(!reading || !elder) throw new Error('缺少读数或老人档案');
    var orgId = reading.orgId || opts.orgId;
    if(!orgId) throw new Error('缺少 org_id');
    if(!window.DB || !window.DB.insertVitalSign) throw new Error('数据层未加载');

    // 1) 写体征/设备事件
    var vital = await window.DB.insertVitalSign({
      orgId: orgId, elderId: elder.id, deviceId: reading.deviceId,
      deviceType: reading.deviceType, metric: reading.metric, value: reading.value,
      unit: reading.unit, source: reading.source, isSimulated: true,
      recordedAt: reading.recordedAt, raw: reading.raw
    });

    // 2) 设备最后在线时间
    try{
      if(reading.deviceId){
        await getSb().from('devices').update({
          last_seen: new Date().toISOString(),
          status: reading.metric === 'device_offline' ? 'offline' : 'online'
        }).eq('id', reading.deviceId);
      }
    }catch(e){ console.warn('[NYBMonitor] 更新设备状态失败：', e.message || e); }

    // 3) 三级告警判定
    var alert = evaluateReading(reading, elder);
    if(!alert) return { vital: vital, alert: null, suppressed: false };

    var alertRow = {
      id: uuid(),
      org_id: orgId,
      elder_id: elder.id,
      elder_name: elder.name || '未填',
      room: elder.roomNo || elder.room || null,
      type: alert.type,
      source: alert.source || reading.deviceType || 'device',
      level: alert.level,
      status: 'pending',
      text: alert.text,
      code: 'SIM-' + Date.now().toString(36).toUpperCase(),
      ts: Date.now(),
      is_simulated: true,
      device_id: reading.deviceId || null
    };

    // 4) 5 分钟内同类告警抑制
    if(await isSuppressed(alertRow, orgId)){
      console.log('[NYBMonitor] 同类告警 5 分钟内已存在，已抑制：', alertRow.type, elder.name);
      return { vital: vital, alert: null, suppressed: true, wouldBe: alertRow };
    }

    // 5) 写告警
    var ins = await getSb().from('alerts').insert(alertRow).select().single();
    if(ins.error) throw ins.error;
    console.log('[NYBMonitor] 已写告警：', alertRow.level, alertRow.type, elder.name);
    return { vital: vital, alert: alertRow, suppressed: false };
  }

  async function triggerScenario(scenario, elder, orgId, devices){
    var reading = scenarioReading(scenario, elder, orgId, devices);
    if(!reading) throw new Error('未知模拟场景：' + scenario);
    return emitReading(reading, elder, { orgId: orgId });
  }

  var autoTimer = null;
  function stopAuto(){
    if(autoTimer){ clearInterval(autoTimer); autoTimer = null; }
    return true;
  }
  function startAuto(opts){
    stopAuto();
    opts = opts || {};
    var interval = Math.max(3000, Number(opts.intervalMs) || 8000);
    var tick = 0;
    autoTimer = setInterval(function(){
      try{
        var elder = opts.getElder && opts.getElder();
        if(!elder) return;
        var orgId = opts.getOrgId && opts.getOrgId();
        var devices = opts.getDevices ? opts.getDevices() : [];
        var scenarios = ['normal', 'normal', 'normal', 'normal', 'spo2_normal', 'rr_normal'];
        var sc = scenarios[tick % scenarios.length]; tick++;
        var reading;
        if(sc === 'spo2_normal'){
          reading = makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'band', metric:'spo2', value: 97 + (tick % 2), unit:'%' });
        }else if(sc === 'rr_normal'){
          reading = makeReading({ elder:elder, orgId:orgId, devices:devices, deviceType:'mattress', metric:'rr', value: 15 + (tick % 3), unit:'次/分' });
        }else{
          reading = scenarioReading('normal', elder, orgId, devices);
        }
        emitReading(reading, elder, { orgId: orgId }).then(function(res){
          if(opts.onLog) opts.onLog('正常模拟：' + (METRIC_LABEL[reading.metric] || reading.metric) + ' ' + reading.value + ' ' + (reading.unit || '') + (res.suppressed ? '（同类告警已抑制）' : ''));
        }).catch(function(e){
          if(opts.onLog) opts.onLog('模拟写入失败：' + (e.message || e));
        });
      }catch(e){
        if(opts.onLog) opts.onLog('模拟器异常：' + (e.message || e));
      }
    }, interval);
    return true;
  }
  function isAutoRunning(){ return !!autoTimer; }

  window.NYBMonitor = {
    ALERT_LEVEL: ALERT_LEVEL,
    DEVICE_LABEL: DEVICE_LABEL,
    METRIC_LABEL: METRIC_LABEL,
    evaluateReading: evaluateReading,
    scenarioReading: scenarioReading,
    emitReading: emitReading,
    triggerScenario: triggerScenario,
    startAuto: startAuto,
    stopAuto: stopAuto,
    isAutoRunning: isAutoRunning,
    baselineHr: baselineHr
  };
})();

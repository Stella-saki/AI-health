'use strict';
/* 边缘网关 —— 规则引擎（纯函数，便于单测/复用） */

/** 跌倒双模融合：雷达姿态突变 + 声学异常同时达标才算 dual */
function fuseSignals(signals, cfg){
  const c = cfg || {};
  const radarMin = c.radarMin != null ? c.radarMin : 0.7;
  const audioMin = c.audioMin != null ? c.audioMin : 0.6;
  let radar = 0, audio = 0;
  (signals || []).forEach(s => {
    const score = Number(s && s.score) || 0;
    if(s.kind === 'radar_impact') radar = Math.max(radar, score);
    if(s.kind === 'audio_impact' || s.kind === 'audio_cry') audio = Math.max(audio, score);
  });
  const radarHit = radar >= radarMin;
  const audioHit = audio >= audioMin;
  if(radarHit && audioHit) return { mode:'dual', radarScore:radar, audioScore:audio };
  if(radarHit || audioHit) return { mode:'single', radarScore:radar, audioScore:audio };
  return { mode:'none', radarScore:radar, audioScore:audio };
}

/** 分级：紧急/重要/提示 */
function classify(type, mode){
  if(type === 'fall') return mode === 'dual' ? 'critical' : 'important';
  if(type === 'breathing_abnormal' || type === 'long_absence') return 'critical';
  if(type === 'out_of_bed_timeout' || type === 'vital_deviation') return 'important';
  return 'info'; // night_frequent_voiding / eating_abnormal / device_offline / near_fall
}

/** 去重键：同一老人同一类事件视为同一事件 */
function dedupKeyFor(residentId, type){ return String(residentId) + ':' + String(type); }

/** 是否落在夜间时段（如 22:00-06:00） */
function isWithinNight(ts, nightWindow){
  if(!Array.isArray(nightWindow) || nightWindow.length !== 2) return true;
  const d = new Date(ts);
  const cur = d.getHours() * 60 + d.getMinutes();
  const toMin = s => { const p = String(s).split(':'); return (+p[0]) * 60 + (+p[1] || 0); };
  const a = toMin(nightWindow[0]), b = toMin(nightWindow[1]);
  return a <= b ? (cur >= a && cur < b) : (cur >= a || cur < b); // 跨零点
}

module.exports = { fuseSignals, classify, dedupKeyFor, isWithinNight };

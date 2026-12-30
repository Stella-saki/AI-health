/* V20 shared controls for the existing resident, family and office screens. */
window.Business=(()=>{
 const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const time=x=>x && Number.isFinite(Date.parse(x))?new Date(x).toLocaleString('zh-CN',{hour12:false}):'未记录时间';
 const local=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
 const statuses={review:'待审核',approved:'已审核',pending:'已派单',accepted:'服务中',done:'已完成',exception:'异常待处理',rejected:'已拒绝',cancelled:'已取消'};
 const scopes={health:'健康与用药',care:'护理',service:'服务订单与代办',risk:'风险事件与联系电话'};
 const metrics={hr:['心率','bpm'],bp_sys:['收缩压','mmHg'],bp_dia:['舒张压','mmHg'],glucose:['血糖','mmol/L'],weight:['体重','kg'],spo2:['血氧','%']};
 const catalog={'上门理发':'个人照护 · 上门修剪头发，工具与费用需提前确认','代买药品':'生活代办 · 按清单代取常用药，不提供处方或用药建议','买菜代购':'生活代办 · 按清单采购并送到家','打扫卫生':'居家保洁 · 清扫地面与整理房间','其他生活服务':'生活协助 · 请说明事项与所需协助'};
 const option=(v,t)=>`<option value="${escape(v)}">${escape(t)}</option>`;
 const options=obj=>Object.entries(obj).map(([k,v])=>option(k,v)).join('');
 const btn=(key,text)=>`<button type="button" data-op="${escape(key)}">${escape(text)}</button>`;
 const rows=(list,render)=>list.length?list.map((x,i)=>`<article>${render(x,i)}</article>`).join(''):'<p>暂无记录</p>';
 const css=document.createElement('style');
 css.textContent=`.biz{color:#233849;font-size:15px;line-height:1.65;text-align:left;overflow-wrap:anywhere}
 .biz article{padding:10px 0;border-bottom:1px solid #dae4e8}.biz h4{margin:16px 0 5px;font-size:17px}
 .biz button,.biz input,.biz select,.biz textarea{font:inherit;max-width:100%;box-sizing:border-box;border:1px solid #c3d3de;border-radius:9px;padding:7px 10px;margin:4px 5px 4px 0;background:white;color:#23475a}
 .biz button{background:#e9f5f2;color:#125e55;cursor:pointer;font-weight:600}.biz button:disabled{opacity:.55}
 .biz small{display:block;color:#536779;font-size:13px}.biz label{display:block;margin-top:7px}
 dialog.biz{margin:auto;background:white;width:min(530px,94vw);max-height:88vh;border:0;border-radius:18px;padding:20px;box-shadow:0 18px 55px #122a3c38}
 dialog.biz::backdrop{background:#12253780}dialog.biz input:not([type=checkbox]),dialog.biz select,dialog.biz textarea{width:100%}
 dialog.biz h3{margin:0 0 10px}dialog.biz footer{display:flex;justify-content:flex-end;margin-top:14px;position:static;background:white}
 dialog.biz button[type=submit]{background:#12675f;color:white}.biz details{margin:10px 0}.biz summary{cursor:pointer;font-weight:700}
 #detailModal .dialog{width:800px;max-height:90vh;overflow:auto}#detailModal .acts{position:sticky;bottom:0;background:white}
 #bizFamily{background:white;border-radius:14px;padding:14px;margin:12px 0}#bizElder{font-size:20px;text-align:center}
 @media print{body *{visibility:hidden}#bizReport,#bizReport *{visibility:visible}#bizReport{position:absolute;inset:0}}`;
 document.head.append(css);
 function form(title,html,submit='保存'){
  return new Promise(resolve=>{
   const d=document.createElement('dialog'); d.className='biz';
   d.setAttribute('aria-label',title);
   d.innerHTML=`<form><h3>${escape(title)}</h3>${html}<footer>${btn('close','关闭')}${submit?'<button type="submit">'+escape(submit)+'</button>':''}</footer></form>`;
   document.body.append(d);
   d.querySelector('[data-op=close]').onclick=()=>d.close();
   d.onclose=()=>{d.remove();resolve(null)};
   d.querySelector('form').onsubmit=ev=>{
    ev.preventDefault();
    for(const field of ev.target.querySelectorAll('input[required]:not([type=checkbox]),textarea[required]')){
     if(field.value.trim())continue;
     field.setCustomValidity('请填写有效内容');
     field.reportValidity();
     field.addEventListener('input',()=>field.setCustomValidity(''),{once:true});
     return;
    }
    const fd=new FormData(ev.target),data=Object.fromEntries(fd);
    data.scopes=fd.getAll('scopes');
    resolve(data);d.close();
   };
   d.showModal();
  });
 }
 const field=(label,key,value='',type='text',extra='required')=>`<label>${escape(label)}<input name="${key}" type="${type}" value="${escape(value)}" ${extra}></label>`;
 const select=(label,key,opts)=>`<label>${label}<select required name="${key}">${opts}</select></label>`;
 async function attempt(fn){
  try{return await fn()}catch(e){alert(e.code==='23505'?'记录重复或床位已被占用，请刷新后核对':e.message||String(e))}
 }
 async function appointment(type,address,content,scheduledAt){
  const min=local(new Date(Date.now()+60000));
  const data=await form(type,`<p>${escape(catalog[type])}</p>`+
   field('预约时间','scheduledAt',scheduledAt?local(new Date(scheduledAt)):'','datetime-local','required min="'+min+'"')+
   field('服务地址','address',address)+field('服务要求','content',content),'确认预约');
  if(!data)return null;
  data.scheduledAt=new Date(data.scheduledAt).toISOString();
  return {...data,serviceType:type};
 }
 function orderText(t){
  return `<b>${escape(t.elderName||t.elderId)} · ${escape(t.serviceType)}</b> <span class="service-status" data-status="${escape(t.status)}">${escape(statuses[t.status]||t.status)}</span>
  <small>${time(t.scheduledAt)}　${escape(t.address)}　${escape(t.volunteerName||'未分配')}</small>
  ${escape(t.content)} ${escape(t.recordContent)} ${escape(t.exception)}
  ${t.score?' · '+t.score+' 星 '+escape(t.review):''}
  <small>${(t.steps||[]).map(s=>time(s.at)+' '+escape(statuses[s.status]||s.status)+(s.reason?' '+escape(s.reason):'')).join(' → ')}</small>`;
 }
 function orders(box,list,reload,admin){
  box.classList.add('biz');
  box.innerHTML=Object.keys(statuses).map(k=>[statuses[k],list.filter(t=>t.status===k).length]).filter(a=>a[1]).map(a=>a.join(' ')).join('　')+
   rows(list,(t,i)=>{
    const act=(op,txt)=>btn(i+':'+op,txt);
    let controls='';
    if(t.workflow){
     if(admin){
      if(t.status==='review')controls=act('approved','通过审核')+act('rejected','拒绝');
      if(['approved','exception'].includes(t.status))controls=act('pending','分配人员');
      if(['review','approved','pending','exception'].includes(t.status))controls+=act('cancelled','取消订单');
     }else{
      if(t.status==='review')controls=act('edit','改约');
      if(['review','approved','pending'].includes(t.status))controls+=act('cancel','取消订单');
      if(t.status==='done'&&!t.score)controls+=act('rate','评价');
     }
    }
    return orderText(t)+controls;
   });
  box.onclick=ev=>attempt(async()=>{
   const key=ev.target.dataset.op;if(!key)return;
   const [i,action]=key.split(':'),t=list[i];
   if(action==='approved'&&!confirm('确认通过此服务订单的审核？'))return;
   let data={};
   if(action==='edit')data=await appointment(t.serviceType,t.address,t.content,t.scheduledAt);
   if(action==='rate')data=await form('评价服务',select('评分','score',[5,4,3,2,1].map(n=>option(n,n+' 星')).join(''))+field('意见','review','','text',''));
   if(['cancel','rejected','cancelled'].includes(action))data=await form(ev.target.textContent,field('原因','reason'));
   if(action==='pending')data=await form('指定在岗人员',select('志愿者','volunteer',option('','请选择')+admin.filter(v=>v.status==='active').map(v=>option(v.id,v.name+' · '+(v.skills||v.id))).join('')));
   if(!data)return;
   ev.target.disabled=true;
   try{
    if(admin)await DB.manage('order',{...data,id:t.id,next:action});
    else await DB.publicData('order.change',{...data,id:t.id,action,elderId:t.elderId});
    await reload();
   }finally{ev.target.disabled=false}
  });
 }
 async function read(table,e,sort='created_at',limit=500){
  const {data,error}=await SUPABASE.from(table).select('*').eq('org_id',e.orgId).eq('elder_id',e.id).order(sort,{ascending:false}).limit(limit);
  if(error)throw error;
  return data.map(DB.camelRow);
 }
 function valid(v){
  return metrics[v.metric] && v.isSimulated===false && v.source!=='simulator' && v.value!=null && v.value!=='' && Number.isFinite(+v.value) && v.unit===metrics[v.metric][1] && Number.isFinite(Date.parse(v.recordedAt));
 }
 function summary(values){
  if(!values.length)return '暂无有效测量';
  const nums=values.map(v=>+v.value),unit=values[0].unit;
  const change=+(nums[0]-nums.at(-1)).toFixed(2);
  return `${nums.length} 次，最近 ${nums[0]} ${unit}（${time(values[0].recordedAt)}），范围 ${Math.min(...nums)}–${Math.max(...nums)} ${unit}，${nums.length<2?'单次无法判断趋势':'期末较期初 '+(change>0?'+':'')+change+' '+unit}`;
 }
 function plot(values){
  if(!values.length)return '';
  const nums=values.map(v=>+v.value),lo=Math.min(...nums),hi=Math.max(...nums);
  const start=Date.parse(values.at(-1).recordedAt),span=Date.parse(values[0].recordedAt)-start;
  const xy=values.map(v=>[span?16+438*(Date.parse(v.recordedAt)-start)/span:235,104-80*(+v.value-lo)/(hi-lo||1)]);
  return `<svg viewBox="0 0 470 132" width="100%" aria-label="按实际测量时间排序"><path d="M16 12V110H454" stroke="#bad3d3" fill="none"/>
   <polyline points="${xy.map(a=>a.join(',')).join(' ')}" fill="none" stroke="#08756e" stroke-width="2"/>
   ${xy.map(([x,y],i)=>`<circle fill="#08756e" cx="${x}" cy="${y}" r="3"><title>${time(values[i].recordedAt)} ${nums[i]}</title></circle>`).join('')}
   <text x="16" y="128" font-size="12">${time(values.at(-1).recordedAt)}</text><text x="454" y="128" font-size="12" text-anchor="end">${time(values[0].recordedAt)}</text></svg>`;
 }

 async function detail(box,e,admin=false,refresh=()=>{},measurementId=null){
  const token=Symbol();box.live=token;box.classList.add('biz');
  const yes=k=>admin||e.scopes?.includes(k);
  box.textContent='正在读取授权范围内的记录…';
  const f={orgId:e.orgId,elderId:e.id,limit:500};
  const load=(allow,table,method,sort)=>!yes(allow)?[]:admin?read(table,e,sort):DB[method](f);
  try{
   const [vitals,daily,meds,care,tasks,alerts]=await Promise.all([
    load('health','vital_signs','listVitalSigns','recorded_at'),load('health','daily_records','listDailyRecords'),
    load('health','medications','listMedications'),load('care','care_records','listCareRecords','recorded_at'),
    admin?read('care_tasks',e):[],load('risk','alerts','listAlerts')]);
   if(box.live!==token)return;
   const results=vitals.filter(valid),actualCare=care.filter(c=>c.isSimulated===false);
   const profile=admin?`<header class="warm-record-head"><span aria-hidden="true">${escape((e.name||'未').slice(0,1))}</span><div><h3>${escape(e.name||'未登记姓名')}</h3><small>${escape([e.id,e.livingType||e.living,e.nursingLevel||e.careLevel].filter(Boolean).join(' · '))}</small></div></header><div class="profile-grid"><section class="business-section"><h4>基本信息</h4>${escape([e.id,e.name,e.gender,e.age?e.age+' 岁':null,e.phone,e.living,e.exitDate?'已退住':e.archiveState,e.address,e.roomNo,e.bedNo].filter(Boolean).join(' · '))}
    </section><section class="business-section"><h4>健康与照护</h4>病史　${escape(e.history||'未填')}<br>过敏　${escape(e.allergy||'未填')}<br>${escape(e.nursingLevel||'未评定')} · ${escape(e.ability||'未评定')} · ${escape(e.careNeeds||'未填护理需求')}
    </section><section class="business-section"><h4>家庭信息</h4>${escape(e.family||'未登记')} · ${escape(e.community||'未填社区')}</section></div>
    <div>${btn('grant','签发授权码')}${btn('archive','档案状态与护理需求')}${btn('measure','录入测量')}${btn('risk','登记已核实异常')}${e.living==='机构养老'&&!e.exitDate?btn('plan','安排护理任务'):''}</div>`:'';
   box.innerHTML=profile+(yes('health')?`<header class="warm-health-head"><h4>健康监测</h4><small>${escape(e.name)} · 指标、趋势与测量记录</small></header>
    <small>每类最多取最近 500 条。仅统计有时间、数值和匹配单位的非模拟测量。数据仅供随访，AI 建议不能代替医疗诊断。</small>
    <select data-days aria-label="健康记录时间范围">${options({7:'近 7 天',30:'近 30 天',90:'近 90 天',0:'全部已加载'})}</select>
    <select data-metric aria-label="健康趋势指标">${Object.entries(metrics).map(([k,[name,unit]])=>option(k,name+' · '+unit)).join('')}</select>
    <div id="bizReport"></div>
    <details><summary>用药计划与打卡</summary>${rows(meds,m=>escape([m.name,m.dosage,m.times,m.active?'在用':'停用'].filter(Boolean).join(' · ')))}
    ${rows(daily.filter(r=>['med','medication'].includes(r.type)),r=>time(r.createdAt)+' '+escape(r.content))}</details>
    <details><summary>健康与饮食记录</summary>${rows(daily.filter(r=>['health','symptom','meal','checkin'].includes(r.type)),r=>time(r.createdAt)+' '+escape(r.content||r.title))}</details>`:'')+
    (yes('care')?`<details data-care-records><summary>护理记录（${actualCare.length}）</summary>${rows(actualCare,r=>time(r.recordedAt)+' '+escape([r.content,r.value!=null?r.value+(r.unit||' 单位未填'):'',r.recordedBy].join(' ')))}</details>`:'')+
    (admin?`<details><summary>服务历史与护理计划（${tasks.length}）</summary>${rows(tasks,r=>r.type==='volunteer'?orderText(r):time(r.scheduledAt||r.createdAt)+' '+escape([r.title,r.content,r.assignee,r.status==='done'?'已完成':'待执行'].join(' ')))}</details>`:'')+
    (yes('risk')?`<details><summary>风险记录（${alerts.filter(a=>!a.isSimulated).length}）</summary>${rows(alerts.filter(a=>!a.isSimulated),r=>time(r.createdAt)+' '+escape([r.text,r.level,r.status,r.handler].filter(Boolean).join(' · ')))}</details>`:'');
   if(yes('health')){
    const days=box.querySelector('[data-days]'),metric=box.querySelector('[data-metric]');
    function draw(){
     const since=+days.value?Date.now()-days.value*86400000:0;
     const subset=results.filter(r=>Date.parse(r.recordedAt)>=since);
     const selected=subset.filter(r=>r.metric===metric.value);
     box.querySelector('#bizReport').innerHTML='<div class="health-metrics">'+Object.entries(metrics).map(([k,[label]])=>`<div class="health-metric" aria-current="${k===metric.value}"><strong>${label}</strong><small>${escape(summary(subset.filter(r=>r.metric===k)))}</small></div>`).join('')+'</div>'+
       plot(selected)+`<small>${metrics[metric.value][0]} · ${selected.length} 次有效测量</small>`+
       (selected.length?`<details data-readings><summary>查看逐次测量</summary>${rows(selected,r=>'<span data-reading-id="'+escape(r.id)+'">'+time(r.recordedAt)+'　'+escape(r.value+' '+r.unit)+' · '+escape(r.source==='manual'?'人工录入':r.source||'来源未填')+'</span>'+(admin&&r.id?btn('risk:'+r.id,'关联异常'):''))}</details>`:'');
    }
    days.onchange=metric.onchange=draw;
    const linked=admin&&measurementId?results.find(row=>row.id===measurementId):null;
    if(linked){days.value='0';metric.value=linked.metric;}
    draw();
    if(linked){
     box.querySelector('[data-readings]').open=true;
     const reading=[...box.querySelectorAll('[data-reading-id]')].find(node=>node.dataset.readingId===measurementId);
     if(reading){reading.tabIndex=-1;reading.focus();}
    }else if(admin&&measurementId){
     box.querySelector('#bizReport').insertAdjacentHTML('afterbegin','<p role="status">关联测量未包含在当前加载的记录中。</p>');
    }
   }
   if(!admin)return;
   box.onclick=event=>attempt(async()=>{
    const op=event.target.dataset.op;
    const base={elderId:e.id,orgId:e.orgId};
    if(op==='measure'){
     const data=await form('人工测量记录',select('指标','metric',options({hr:'心率 bpm',bp:'血压 mmHg',weight:'体重 kg',glucose:'血糖 mmol/L',spo2:'血氧 %'}))+
      field('实测值（血压填收缩压）','value','','number','required min="0.01" step="any"')+
      field('舒张压（仅血压必填）','dia','','number','min="1" step="1"')+
      field('测量时间','at',local(new Date()),'datetime-local','required max="'+local(new Date())+'"')+field('测量条件 / 备注','note','','text',''));
     if(!data)return;
     const bp=data.metric==='bp';
     if(bp&&(!+data.dia||+data.dia>=+data.value))throw Error('请核对收缩压与舒张压');
     if(data.metric==='spo2'&&+data.value>100)throw Error('血氧百分比不能超过 100');
     const group=(k,value)=>({org_id:e.orgId,elder_id:e.id,metric:k,value:+value,unit:metrics[k][1],source:'manual',is_simulated:false,recorded_at:new Date(data.at).toISOString(),raw:{note:data.note}});
     const {error}=await SUPABASE.from('vital_signs').insert(bp?[group('bp_sys',data.value),group('bp_dia',data.dia)]:[group(data.metric,data.value)]);
     if(error)throw error;
    }else if(op==='archive'){
     const data=await form('档案与照护',(e.exitDate?'<p>已退住，重新入住需审核。</p>':select('管理状态','archive_state',[...new Set([e.archiveState||'在管','在管','暂停服务'])].map(v=>option(v,v)).join('')))+field('护理需求','care_needs',e.careNeeds||'','text',''), '保存');
     if(!data)return;
     delete data.scopes;
     Object.assign(e,await DB.updateElder(e.id,data));
    }else if(op==='risk'||op?.startsWith('risk:')){
     const measurement=op==='risk'?null:results.find(row=>String(row.id)===op.slice(5));
     if(op!=='risk'&&!measurement)throw Error('测量记录已变化，请刷新档案');
     const evidence=measurement?metrics[measurement.metric][0]+' '+measurement.value+' '+measurement.unit+' · '+time(measurement.recordedAt):'';
     const data=await form('健康异常登记','<small>仅按已审核的机构标准或医护人员确认结果登记，不自动推断异常。</small>'+(evidence?'<p>关联实测：'+escape(evidence)+'</p>':'')+select('处置优先级','level',options({important:'重点跟进',critical:'紧急',info:'提醒'}))+field(measurement?'异常说明（授权家属可见）':'异常说明（授权家属可见）','text')+field('核实人员与依据或标准编号','basis'));
     if(!data)return;
     const {error}=await SUPABASE.from('alerts').insert({id:crypto.randomUUID(),elder_id:e.id,elder_name:e.name,org_id:e.orgId,type:'health',level:data.level,source:'manual',text:[data.text,data.basis].filter(Boolean).join(' · '),ts:Date.now(),status:'pending',is_simulated:false,...(measurement?{measurement_id:measurement.id}:{})});
     if(error?.code==='23505'&&measurement)throw Error('这条测量已有未结案异常，请在风险中心继续处理');
     if(error)throw error;
    }else if(op==='plan'){
     const data=await form('新增护理计划',select('护理项目','type',options({round:'巡房',turnover:'翻身',medication:'用药协助',vital_check:'体征测量'}))+field('护理要求','content',e.careNeeds)+field('责任人','assignee')+field('计划时间','scheduledAt','','datetime-local','required min="'+local(new Date())+'"'));
     if(!data)return;
     await DB.createCareTask({...data,...base,elderName:e.name,title:data.content,scheduledAt:new Date(data.scheduledAt).toISOString()});
    }else if(op==='grant'){
     const data=await form('授权给 '+e.name+' 的关联设备',select('授权对象','kind',options({family:'家属',elder:'老人本人设备'}))+field('领用人及关系','recipient')+'<small>家属仅获所选权限。本人设备可使用全部本人功能。</small>'+Object.entries(scopes).map(([k,v])=>`<label><input type="checkbox" name="scopes" value="${k}"> ${v}</label>`).join(''),'生成一次性码');
     if(!data)return;
     if(data.kind==='family'&&!data.scopes.length)throw Error('请选择家属授权范围');
     const code=await DB.manage('ticket',{...data,elderId:e.id});
     await form('仅交给指定领用人','<p>30 分钟内使用一次，绑定后有效期 30 天。请在家属绑定页管理设备授权。</p><input readonly value="'+escape(code)+'">',null);return;
    }else return;
    await refresh();await detail(box,e,true,refresh);
   });
  }catch(err){if(box.live===token)box.textContent='记录读取失败，请重试。'+err.message}
 }

 async function facility(elders,refresh){
  const org=await DB.manage('facility');
  const all=async table=>{
   const {data,error}=await SUPABASE.from(table).select('*').eq('org_id',org.id);
   if(error)throw error;return data;
  };
  const [beds,apps]=await Promise.all([all('facility_beds'),all('admissions')]);
  const name=id=>elders.find(x=>x.id===id)?.name||id;
  const occupied=b=>apps.find(a=>a.room===b.room&&a.bed===b.bed&&a.state==='active');
  const label=b=>b.room+' 室 '+b.bed+' 床';
  const available=beds.filter(b=>b.enabled&&!occupied(b));
  const eligible=elders.filter(e=>!apps.some(a=>a.elder_id===e.id&&['pending','active'].includes(a.state)));
  const d=document.createElement('dialog');d.className='biz';
  d.innerHTML=`<h3>${escape(org.name)} · 入住管理</h3><p>${escape([org.address,org.contact].filter(Boolean).join(' · '))}</p>
   ${btn('profile','机构资料')}${btn('bed','新增房间床位')}${btn('apply','申请入住')}${btn('close','关闭')}
   <h4>${beds.length} 床 · ${beds.filter(occupied).length} 在住 · ${available.length} 空闲</h4>
   <div class="bed-grid">${beds.length?beds.map((bed,i)=>{
    const resident=occupied(bed);
    const state=resident?'occupied':bed.enabled?'available':'disabled';
    return '<article data-state="'+state+'"><strong>'+escape(label(bed))+'</strong><small>'
     + (resident?'在住 · '+escape(name(resident.elder_id)):bed.enabled?'空闲':'停用')+'</small>'
     + (resident?'':btn('bed:'+i,bed.enabled?'停用床位':'启用床位'))+'</article>';
   }).join(''):'<p>暂无床位</p>'}</div>
   <h4>申请及入住档案 · ${apps.filter(a=>a.state==='pending').length} 待审核</h4>
   ${rows(apps.sort((a,b)=>b.created_at.localeCompare(a.created_at)),(a,i)=>escape(name(a.elder_id)+'　'+label(a)+'　'+({active:'在住',pending:'待审核',exited:'已退住',rejected:'已拒绝'})[a.state])+
    '<small>'+time(a.created_at)+' '+escape([a.reason,a.admitted_on,a.exited_on].filter(Boolean).join(' · '))+'</small>'+
    (a.state==='pending'?btn('admit:'+i,'批准入住')+btn('reject:'+i,'拒绝'):''))}`;
  document.body.append(d);d.onclose=()=>d.remove();d.showModal();
  d.onclick=event=>attempt(async()=>{
   if(!event.target.dataset.op)return;
   const [op,i]=event.target.dataset.op.split(':');
   if(op==='close')return d.close();
   let p;
   if(op==='profile')p=await form('机构资料',field('机构名称','name',org.name)+field('地址','address',org.address)+field('联系电话','contact',org.contact));
   if(op==='bed')p=i==null?await form('新增床位',field('房间','room')+field('床号','bed')):{...beds[i],enabled:!beds[i].enabled};
   if(op==='apply'){
    if(!eligible.length||!available.length)throw Error('请先建档并确认有空闲床位');
    p=await form('申请入住',select('老人','elderId',eligible.map(e=>option(e.id,e.name+' · '+e.id)).join(''))+select('床位','place',available.map((b,i)=>option(i,label(b))).join(''))+field('入住需求','reason'));
    if(p)Object.assign(p,available[p.place]);
   }
   if(op==='admit'&&confirm('确认办理入住并占用床位？'))p={id:apps[i].id};
   if(op==='reject'){p=await form('拒绝入住',field('原因','reason'));if(p)p.id=apps[i].id}
   if(!p)return;
   await DB.manage(op==='profile'?'facility':op,p);
   d.close();await facility(await refresh(),refresh);
  });
 }
 async function elderOrders(e){
  const d=document.createElement('dialog');d.className='biz';
  d.innerHTML='<h3>服务预约与进度</h3>'+btn('close','关闭')+Object.keys(catalog).map(k=>btn(k,k)).join('')+'<div></div>';
  document.body.append(d);d.onclose=()=>d.remove();d.showModal();
  const box=d.querySelector('div');
  async function reload(){
   box.setAttribute('aria-busy','true');
   box.innerHTML='<p class="ui-message" role="status">正在读取服务订单…</p>';
   try{
    orders(box,await DB.listServiceTasksByElder(e.id,e.orgId),reload);
   }catch(error){
    box.innerHTML='<p class="ui-message" data-state="error" role="status">服务订单读取失败。 <button type="button">重试</button></p>';
    box.querySelector('button').onclick=reload;
   }finally{
    box.setAttribute('aria-busy','false');
   }
  }
  d.querySelectorAll(':scope > button').forEach(b=>b.onclick=()=>attempt(async()=>{
   const k=b.dataset.op;if(k==='close')return d.close();
   const data=await appointment(k,e.address||'',catalog[k]);
   if(data){await DB.createCareTask({...data,elderId:e.id});await reload()}
  }));
  await reload();
 }
 return {detail,orders,appointment,facility,elderOrders,statuses,attempt,valid,summary};
})();

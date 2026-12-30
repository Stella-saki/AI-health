const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
const elder={id:'demo',name:'测试老人',orgId:'org',living:'居家养老',archiveState:'在管',scopes:['risk','service','health','care']};
const sdk=()=>{
 const elder=window.fixture;
 const from=table=>{
  const filters={};
  let head=false;
  let proxy;
  const result={
   select(fields,options){head=!!options?.head;return proxy;},
   eq(field,value){filters[field]=value;return proxy;},
   not(field){filters.exclude=field;return proxy;},
   insert(row){if(table==='alerts')window.insertedAlert=row;return proxy;},
   catch(){return proxy;},
   then(resolve){
    if(!head){
     const data=table==='vital_signs'&&filters.elder_id==='demo'?[{id:'measurement-demo',metric:'hr',value:72,unit:'bpm',recorded_at:new Date().toISOString(),is_simulated:false}]:[];
     return Promise.resolve({data,error:null}).then(resolve);
    }
    if(window.failStats && table==='alerts')return resolve({count:null,error:{message:'test read failure'}});
    const counts={elders:8,admissions:3,facility_beds:6,alerts:2};
    const count=table==='care_tasks' ? (filters.status==='done'?3:filters.exclude?4:filters.type==='volunteer'?5:2) : counts[table];
    return resolve({count,error:null});
   }
  };
  proxy=new Proxy(result,{get:(o,k)=>o[k]||(()=>proxy)});
  return proxy;
 };
 window.SUPABASE_READY=true;
 window.SUPABASE={from,channel:()=>from("channel"),rpc:async(name,args)=>({data:args.op==='elder.get'?{...elder,org_id:'org'}:args.op==='facility'?{id:'org',name:'机构'}:args.op==='alert.insert'?{id:'sos-demo-'+args.p.code,elder_id:'demo'}:[]})};
};
async function preview(page,file){
 await page.evaluate(()=>{
  if(document.querySelector('#fixtureMark'))return;
  const mark=document.createElement('span');mark.id='fixtureMark';
  mark.textContent='本地验收 · 模拟接口与测试数据';
  mark.style.cssText='position:fixed;bottom:10px;right:10px;z-index:99999;pointer-events:none;background:#17333d;color:white;padding:6px 10px;border-radius:6px';
  document.body.append(mark);
 });
 await page.screenshot({path:require('node:path').join(process.env.NYB_UI_SCREENSHOTS,file),animations:'disabled'});
}
async function run(){
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
 for(const role of ['admin','elder','family','staff','index','nurse','pda','care-pda','handover','consumables']){
  const desktop=['admin','nurse','handover','consumables'].includes(role);
  const page=await browser.newPage({viewport:{width:desktop?1366:390,height:900}});
  page.setDefaultTimeout(4500);
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message,e.stack?.slice(0,160))});
  await page.addInitScript(({elder,role})=>{
   window.fixture=elder;
   const put=(k,v)=>localStorage.setItem('ylh_'+k+'_v1',JSON.stringify(v));
   put('session',{role,elderId:elder.id});put('elders',[elder]);
   const token='test',expiresAt='2099-01-01';
   put('elder_auth',{token,elderId:elder.id,expiresAt});
   put('family_bind',{elders:[{id:elder.id,elder,token,expiresAt}],activeId:elder.id});
  },{elder,role});
  const modelInputs=[];
  let modelMode='success';
  await page.route('**/*',r=>{
   if(new URL(r.request().url()).pathname==='/api/llm/chat'){
    if(role==='elder')return r.fulfill({status:503,json:{error:{message:'模拟 AI 不可用'}}});
    modelInputs.push(r.request().postDataJSON());
    const content=modelMode==='success'?JSON.stringify({doctor:'## 测试医生简报\n| 指标 | 数值 |\n| --- | --- |\n| 心率 | 72 bpm |',family:'测试家属简报'}):'无效 JSON';
    return r.fulfill({json:{choices:[{message:{content}}],model:'mock-acceptance'}});
   }
   const u=new URL(r.request().url()),file=u.pathname.slice(1);
   if(u.hostname!=='nyb.test'||!/^[-\w.]+\.(js|html|css)$/.test(file))return r.abort();
   if(file==='deploy-config.js')return r.fulfill({contentType:'application/javascript',body:'window.NYB_CONFIG={llmProxy:"/api/llm/chat"}'});
   if(file==='supabase-init.js')return r.fulfill({contentType:'application/javascript',body:'('+sdk+')()'});
   let body=fs.readFileSync(file,'utf8');
   if(file==='db.js' && role==='admin')body+=";window.savedBriefs=[];DB.insertDailyBrief=async data=>savedBriefs.push(data);DB.listDailyBriefs=async()=>savedBriefs.map((record,index)=>({...record,id:index+1,createdAt:new Date().toISOString()}));DB.listVitalSigns=async()=>{if(window.failVitals)throw Error('fixture read failure');return window.noVitals?[]:[{metric:'hr',value:72,unit:'bpm',recordedAt:new Date().toISOString(),isSimulated:false},{metric:'hr',value:65,unit:'bpm',recordedAt:new Date(Date.now()-60000).toISOString(),isSimulated:false},{metric:'hr',value:199,unit:'bpm',recordedAt:new Date().toISOString(),isSimulated:true}]}";
   if(file==='db.js')body+=";Object.assign(DB,{requireStaffSession:async()=>({user:{id:'staff'},profile:{role:'admin',orgId:'org'}}),listEldersCloud:async()=>[fixture,...Array.from({length:12},(_,i)=>({...fixture,id:`qa-${i}`,name:`分页测试 ${i}`}))],listCareTasksCloud:async()=>[],listVolunteersCloud:async()=>[],listStaffAccounts:async()=>({accounts:[]}),onRealtimeStatus:()=>{}})";
   return r.fulfill({body,contentType:file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':'application/javascript'});
  });
  await page.goto('https://nyb.test/'+role+'.html');
  await page.waitForFunction(()=>getComputedStyle(document.body).getPropertyValue('--ui-primary').trim()==='#245b4d');
  if(role==='admin'){
   await page.waitForFunction(()=>document.querySelector('#uiMetrics').getAttribute('aria-busy')==='false');
   assert.equal(await page.locator('[data-metric=beds] dd').textContent(),'50.0%');
   assert.equal(await page.locator('[data-metric=completion] dd').textContent(),'75.0%');
   if(process.env.NYB_UI_SCREENSHOTS)await preview(page,'warm-dashboard.png');
   assert.equal(await page.locator('.metric-primary .ui-metric').count(),3);
   assert.equal(await page.locator('.metric-secondary .ui-metric').count(),4);
   assert.equal(await page.locator('#opsBedMeter').getAttribute('value'),'50');
   await page.evaluate(()=>{window.noVitals=true});
   await page.click('#uiDashboardRefresh');
   await page.waitForSelector('#overviewHrChart[data-state=empty]');
   assert.equal(await page.locator('#overviewHrChart canvas').count(),0);
   assert.match(await page.innerText('#overviewHrChart'),/暂无有效心率/);
   if(process.env.NYB_UI_SCREENSHOTS)await preview(page,'warm-dashboard-empty.png');
   await page.waitForFunction(()=>!document.querySelector('#uiDashboardRefresh').disabled);
   await page.evaluate(()=>{window.noVitals=false;window.failVitals=true;window.failStats=true});
   await page.click('#uiDashboardRefresh');
   await page.waitForSelector('[data-metric=risks][data-state=error]');
   assert.equal(await page.locator('[data-metric=risks] dd').textContent(),'—');
   await page.waitForSelector('#overviewHrChart[data-state=error]');
   assert.match(await page.innerText('#overviewHrChart'),/fixture read failure/);
   await page.evaluate(()=>{window.failVitals=false;window.failStats=false});
   await page.click('[data-dashboard-link=nursing]');
   await page.waitForSelector('#page-nursing.on');
   for(const width of [1920,1366,1024]){
    await page.setViewportSize({width,height:768});
    for(const item of await page.locator('#sidebar [data-page]').all()){
     if(!await item.isVisible())continue;
     await item.click();
     assert.equal(await page.locator('#sidebar [aria-current=page]').count(),1);
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }
   }
   await page.click('[data-page=archives]');
   assert.equal(await page.locator('#archiveTbl [data-profile]').count(),12);
   await page.click('#archiveNext');
   assert.equal(await page.locator('#archiveTbl [data-profile]').count(),1);
   await page.click('#archivePrev');
   await page.click('#addElderBtn2');
   await page.fill('#fName','测试档案');
   await page.fill('#fAge','20');
   await page.click('#addElderSave');
   assert.match(await page.innerText('#toast'),/有效年龄/);
   await page.keyboard.press('Escape');
   await page.waitForSelector('#addElderModal',{state:'hidden'});
   await page.fill('#archiveQuery','demo');
   await page.click('[data-profile]');
   await page.waitForSelector('#bizReport');
   await page.getByText('查看逐次测量').click();
   await page.click('[data-op="risk:measurement-demo"]');
   await page.fill('dialog input[name=text]','测试异常描述');
   await page.fill('dialog input[name=basis]','测试核实依据');
   await page.click('dialog button[type=submit]');
   await page.waitForFunction(()=>window.insertedAlert?.measurement_id==='measurement-demo');
   assert.equal(await page.evaluate(()=>window.insertedAlert.text),'测试异常描述 · 测试核实依据');
   await page.click('[data-op=measure]');
   await page.waitForSelector('dialog input[name=value]');
   await page.keyboard.press('Escape');
   await page.keyboard.press('Escape');
   await page.waitForSelector('#detailModal',{state:'hidden'});
   await page.click('#facilityManage');
   await page.waitForSelector('dialog [data-op=apply]');
   await page.keyboard.press('Escape');
   await page.click('[data-page=brief]');
   await page.waitForFunction(()=>document.querySelector('#briefElder option[value=demo]'));
   await page.selectOption('#briefElder','demo');
   await page.click('#genBriefBtn');
   await page.waitForSelector('#briefResult [data-publish-brief]').catch(async error=>{console.error(await page.innerText('#briefResult'));throw error});
   assert.equal(await page.evaluate(()=>savedBriefs.length),0);
   page.once('dialog',dialog=>dialog.dismiss());
   await page.click('#briefResult [data-publish-brief]');
   assert.equal(await page.evaluate(()=>savedBriefs.length),0);
   page.once('dialog',dialog=>dialog.accept());
   await page.click('#briefResult [data-publish-brief]');
   await page.waitForFunction(()=>window.savedBriefs.length===1);
   assert.match(await page.innerText('#briefResult'),/测试医生简报/);
   assert.equal(await page.locator('#briefResult table td').last().textContent(),'72 bpm');
   assert.match(await page.innerText('#aiActivity [data-label="健康测量"]'),/已读取.*2 条/);
   assert.match(await page.innerText('.report-metrics'),/72 bpm/);
   assert.equal(await page.innerText('#aiThreadState'),'已发布');
   await page.click('.ai-sources summary');
   assert.equal(await page.locator('.ai-sources').getAttribute('open'),null);
   await page.click('.ai-sources summary');
   if(process.env.NYB_UI_SCREENSHOTS){
    await page.setViewportSize({width:1440,height:900});
    await preview(page,'warm-ai.png');
   }
   const snapshot=JSON.parse(modelInputs.at(-1).messages[1].content);
   for(const field of ['name','room','history','allergy'])assert.equal(Object.hasOwn(snapshot.elder,field),false);
   assert.deepEqual(snapshot.vitals.map(v=>[v.metric,v.last,v.count]),[['hr',72,2]]);
   modelMode='invalid';
   await page.click('#genBriefBtn');
   await page.waitForSelector('#briefResult [data-publish-brief]').catch(async error=>{console.error(await page.innerText('#briefResult'));throw error});
   page.once('dialog',dialog=>dialog.accept());
   await page.click('#briefResult [data-publish-brief]');
   await page.waitForFunction(()=>window.savedBriefs.length===2);
   assert.match(await page.innerText('#briefResult'),/本地兜底/);
   assert.equal(await page.evaluate(()=>savedBriefs[1].isFallback),true);
   await page.evaluate(()=>{window.failVitals=true});
   await page.click('#genBriefBtn');
   await page.waitForFunction(()=>document.querySelector('#briefResult').textContent.includes('部分业务记录读取失败'));
   assert.equal(modelInputs.length,2);
   await page.evaluate(()=>{window.failVitals=false;window.noVitals=true});
   await page.click('#genBriefBtn');
   await page.waitForSelector('#briefResult [data-publish-brief]').catch(async error=>{console.error(await page.innerText('#briefResult'));throw error});
   assert.match(await page.innerText('#briefResult'),/当日暂无可汇总的业务记录/);
   assert.equal(modelInputs.length,2);
   for(const task of ['nursing','trend','weekly','operations']){
    await page.click('[data-ai-task='+task+']');
    await page.waitForFunction(()=>document.querySelector('#briefResult').textContent.includes('业务数据 · 未调用模型'));
   }
   await page.fill('#aiHistoryQuery','不会匹配的档案');
   await page.waitForSelector('[data-history-empty]');
   await page.fill('#aiHistoryQuery','测试老人');
   await page.locator('#briefHistory .hist-item').first().click();
   assert.equal(await page.innerText('#aiThreadState'),'历史简报');
   assert.match(await page.innerText('.report-metrics'),/72 bpm/);
   await page.click('#aiReset');
   assert.match(await page.innerText('#briefResult'),/今天需要查看什么/);
  }else if(role==='index'){
   await page.setViewportSize({width:1366,height:850});
   await page.goto('https://nyb.test/index.html?view=org');
   await page.waitForSelector('.warm-signin');
   await page.fill('#orgAcc','test@example.invalid');
   await page.fill('#orgPwd','test-only');
   assert.equal(await page.inputValue('#orgAcc'),'test@example.invalid');
   await page.fill('#orgAcc','');await page.fill('#orgPwd','');
   if(process.env.NYB_UI_SCREENSHOTS)await preview(page,'warm-login.png');
  }else if(role==='elder'){
   await page.setViewportSize({width:360,height:800});
   await page.click('[data-prompt] >> nth=0');
   assert.equal(await page.inputValue('#typeInput'),'陪我聊聊天');
   await page.click('#bookService');await page.click('dialog [data-op="买菜代购"]');
   await page.waitForSelector('dialog input[name=scheduledAt]');
   await page.keyboard.press('Escape');await page.keyboard.press('Escape');
   assert.equal(await page.evaluate(async()=>(await fetch('/api/llm/chat',{method:'POST'})).status),503);
   await page.click('#goSOS');await page.click('#sosSureBtn');
   await page.waitForFunction(()=>document.querySelector('#sosDelivery').textContent.includes('平台已收到'));
  }else if(role==='family'){
   await page.setViewportSize({width:360,height:800});
   await page.waitForSelector('#bizReport');
   assert.match(await page.innerText('#uiFamilyScopes'),/护理记录/);
   await page.click('#uiFamilyRecords');
   assert.equal(await page.locator('[data-care-records]').getAttribute('open'),'');
   await page.click('#uiFamilyAlerts');
   await page.waitForSelector('#tab-alerts.active');
   await page.click('[data-tab=overview]');
   assert.match(await page.innerText('#bizReport'),/暂无有效测量/);
   await page.click('[data-type="上门理发"]');await page.waitForSelector('dialog input[name=address]');
  }
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,role+' viewport overflow');
  assert.deepEqual(errors,[]);console.log('PASS',role);await page.close();
 }
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});

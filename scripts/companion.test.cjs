const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const read=f=>fs.readFileSync(f,'utf8').replace(/\r/g,'');
const family=read('family.html'),elder=read('elder.html');
for(const page of [family,elder,read('admin.html'),read('index.html'),read('staff.html'),read('nurse.html')]) for(const match of page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(match[1]);
new vm.Script(read('db.js'));new vm.Script(read('business.js'));
const noop=()=>{}, controls={}, $=id=>controls[id]??={classList:{contains:()=>id==='emgDetail',remove:()=>controls[id].hidden=true,add:noop}};
async function test(){
 const alert={elderId:'one',id:'cloud',code:'c1',ts:Date.now(),type:'emergency',createdAt:'now'};
 const event={elderId:'one',alertId:'cloud',timeline:[{text:'accepted'}]};
 let notices=0,progress='';
 const ctx={SOURCE_LABEL:{},document:{},elderInfo:{id:'one'},getElder:()=>ctx.elderInfo,window:{DB:true},DB:{listAlerts:async()=>[alert,{...alert,id:'other',elderId:'two'}],listEmergencyEvents:async()=>[structuredClone(event)]},emgList:[],localStorage:{setItem:noop},$,syncingElder:null,detailEv:null,currentEv:null,showBanner:e=>ctx.currentEv=e,showSosPopup:()=>notices++,openEmgDetail:e=>progress=ctx.progressText(e),renderEmgList:noop,renderTodayActivity:noop,updateVitals:noop,toast:noop,speak:noop,console};
 vm.runInNewContext(family.slice(family.indexOf('function completed('),family.indexOf('\n}',family.indexOf('function onEmergency('))+2),ctx);
 ctx.onEmergency({...alert,id:'socket',time:'now'},true);
 ctx.detailEv=ctx.currentEv;
 await ctx.syncEmergencies();
 assert.equal(ctx.emgList.length,1);assert.equal(ctx.emgList[0].id,'cloud');assert.match(progress,/accepted/);
 event.status='closed';event.timeline.push({text:'finished'});await ctx.syncEmergencies();
 assert.match(progress,/finished/);assert.equal(notices,1);assert.ok($('sosPopup').hidden);
 for(const native of [true,false]){
 let result='',sr,handlers={},partial,alarms=0;
 const el={style:{},classList:{add:noop,remove:noop},addEventListener:(k,f)=>handlers[k]=f,setAttribute:noop};
 const voice={offlineMic:null,fireVoiceCrisis:()=>alarms++,window:native?{Capacitor:{Plugins:{ElderSpeech:{addListener:(_,cb)=>partial=cb,finish:noop,listen:async()=>({text:'hello'})}}}}:{SpeechRecognition:class{constructor(){sr=this}start(){} stop(){}}},hitCrisis:()=>false,setTimeout:noop,toast:noop};
 vm.runInNewContext(elder.slice(elder.indexOf('let rec = null'),elder.indexOf('let currentEchoEl = null;')+26),voice);
 voice.bindHold(el,el,t=>result=t);
 if(native)await handlers.click();
 else {const e={preventDefault:noop};handlers.pointerdown(e);handlers.pointerup(e);assert.equal(result,'');sr.onresult({results:[{isFinal:true,0:{transcript:'hello'}}]});sr.onend()}
 assert.equal(result,'hello');
 if(native){
   voice.hitCrisis = t=>t==='SOS';
   voice.window.Capacitor.Plugins.ElderSpeech.listen = async()=>{
     partial({text:''});
     partial({text:'SOS'});
     partial({text:'SOS'});
     return {text:'SOS'};
   };
   await handlers.click();
   assert.equal(alarms,1);
   assert.equal(result,'hello');
   assert.equal(voice.offlineMic,null);
 }
 }
 console.log('PASS: syntax, dedup, isolation, timeline, closure, native and delayed Web Speech');
}
test();


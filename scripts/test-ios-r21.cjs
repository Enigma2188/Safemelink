const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function load(path,modules={}){
 const exports={};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('services/'+path+'.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
 {exports,setTimeout,clearTimeout,AbortController,require:k=>{assert.ok(k in modules,k);return modules[k];}});
 return exports;
}
const canon=load('IOSCanonicalSOSContract');
const contract=load('IOSWatchdogContract',{'@/services/IOSCanonicalSOSContract':canon});
const owner='a',ticket='aaaaaaab-1234-4234-8234-123456789012';
let missing=false;
let user=owner,session=null,allowed=true,online=true,loss=false,granted=true,starts=0,rpcCalls=0;
const storage=new Map();
const platform={OS:'ios'};
const conf={url:'https://lwkxufnbjrpsehdkfmgy.supabase.co'};
const now=new Date().toISOString();
const rpc=(name,a)=>{rpcCalls++;return {setHeader(k,v){
 assert.equal(name,'sml_r21_control');assert.equal(k,'Authorization');assert.equal(v,'Bearer TEST');
 return {async abortSignal(){
  if(missing)return {error:{code:'PGRST202'}};
  if(!allowed)return {data:{eligible:false}};
  if(a.p_action==='start'){
    assert.equal(a.p_ticket,ticket);starts++;
    session={id:ticket,operation_id:ticket,request_id:ticket,user_id:owner,state:'ACTIVE',mode:a.p_mode,
      duration_minutes:a.p_minutes,repeat_interval_minutes:a.p_interval,repeat_total:a.p_total,generation:1,
      repeat_completed:0,sos_id:null,created_at:now,updated_at:now,next_check_at:now,confirmation_deadline_at:new Date(Date.parse(now)+30000).toISOString()};
    if(loss)throw Error('response lost');
  }
  if(a.p_action==='cancel')session={...session,state:'CANCELLED'};
  if(a.p_action==='confirm')session={...session,state:'COMPLETE',repeat_completed:1};
  return {data:{eligible:true,ready:online,ticket:a.p_action==='prepare'?ticket:null,session,serverTime:now}};
 }};
}};};
const {IOSPilotControl:c,pilotEnvironment,validatePilotConfig}=load('IOSPilotControl',{
 '@react-native-async-storage/async-storage':{default:{getItem:async k=>storage.get(k),setItem:async(k,v)=>storage.set(k,v),removeItem:async k=>storage.delete(k)}},
 'expo-notifications':{IosAuthorizationStatus:{PROVISIONAL:3},getPermissionsAsync:async()=>({granted})},
 'react-native':{AppState:{currentState:'active'},Platform:platform},
 '@/backend/config':{supabaseConfig:conf},'@/backend/supabaseClient':{requireSupabaseClient:()=>({rpc})},
 '@/services/SOSSessionTimeout':{getSOSSessionWithTimeout:async()=>({user:{id:user},access_token:'TEST'})},
 '@/services/IOSLocalCheck':{IOSLocalCheck:{inspect:async()=>null}},
 '@/storage/SafetyNotificationPreferenceStorage':{SafetyNotificationPreferenceStorage:{get:async()=>true}},
 '@/services/IOSCanonicalSOSContract':canon,'@/services/IOSWatchdogContract':contract
});
const run=(op,target,mode='CHECKPOINT')=>c.run(owner,op,()=>true,{mode,durationMinutes:1,repeatIntervalMinutes:1,repeatTotal:1},target);
(async()=>{
 for(const mode of ['CHECKPOINT','HOME_RETURN']){
  const config={mode,durationMinutes:720,repeatIntervalMinutes:720,repeatTotal:1};
  assert.doesNotThrow(()=>validatePilotConfig(config));
  for(const invalid of [{...config,durationMinutes:721},{...config,repeatIntervalMinutes:721},{...config,durationMinutes:721,repeatIntervalMinutes:721}]){
   await assert.rejects(c.run(owner,'start',()=>true,invalid));
   assert.equal(rpcCalls,0,'unsupported R21 configuration must fail before any RPC');
   assert.equal(storage.size,0,'no pending marker for a rejected local configuration');
  }
 }
 platform.OS='android';assert.equal(pilotEnvironment(),false);platform.OS='ios';
 const url=conf.url;conf.url='https://invalid.example';await assert.rejects(run('start'));conf.url=url;
 missing=true;await assert.rejects(run('status'),/missing_control/);missing=false;
 granted=false;await assert.rejects(run('start'));granted=true;
 user='b';await assert.rejects(run('start'));user=owner;
 allowed=false;await assert.rejects(run('start'));allowed=true;
 online=false;await assert.rejects(run('start'));online=true;
 assert.equal(starts,0);
 loss=true;await assert.rejects(run('start'));loss=false;
 assert.equal(await c.pending(owner),'pending');
 await assert.rejects(c.beforeLogout(owner));c.release(owner);
 await assert.rejects(run('start'));
 const s=await run('status');assert.equal(starts,1);
 online=false;assert.equal((await run('cancel',s.session)).session.state,'CANCELLED');
 online=true;const home=await run('start',null,'HOME_RETURN');
 assert.equal((await run('confirm',home.session)).session.state,'COMPLETE');
 await c.beforeLogout(owner);await assert.rejects(run('start'));c.release(owner);
 assert.equal(storage.size,0);
 console.log('PASS client R21: OS, project, permissions, account, pilot, worker, lost reply, no replay, logout, stop and confirmation.');
})().catch(err=>{console.error(err);process.exitCode=1;});

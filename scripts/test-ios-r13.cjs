const assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs');
function load(path,imports={},enable=false){
 let source=fs.readFileSync(path,'utf8');
 if(enable)source=source.replace('const pilot = false;', 'const pilot = true;');
 const api={};
 new Function('exports','require',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(api,n=>{assert.ok(n in imports,n);return imports[n]});
 return api;
}
const id='10000000-0000-4000-8000-000000000001',owner='user';
const contract=load('services/IOSCanonicalSOSContract.ts');
const imports={'@/services/IOSCanonicalSOSContract':contract};
const {parseWatchdogSession}=load('services/IOSWatchdogContract.ts',imports);
const start=new Date().toISOString();
const session={mode:'SOS_COUNTDOWN',id,request_id:id,operation_id:id,user_id:owner,generation:1,state:'AWAITING_CONFIRMATION',
 duration_minutes:1,repeat_interval_minutes:1,repeat_total:1,repeat_completed:0,sos_id:null,
 next_check_at:start,created_at:start,updated_at:start,confirmation_deadline_at:new Date(Date.parse(start)+10000).toISOString()};
assert.equal(parseWatchdogSession(session,owner).mode,'SOS_COUNTDOWN');
assert.throws(()=>parseWatchdogSession({...session,mode:'CHECKPOINT'},owner));
assert.throws(()=>parseWatchdogSession({...session,state:'ACTIVE'},owner));
let raw=null,command,response;
const calls=[];
Object.assign(imports,{
 '@react-native-async-storage/async-storage':{default:{getItem:async()=>raw,setItem:async(_,s)=>{raw=s},removeItem:async()=>{raw=null}}},
 'expo-modules-core':{uuid:{v4:()=>id}},
 '@/services/IOSAccountSafetyBarrier':load('services/IOSAccountSafetyBarrier.ts'),
 '@/services/IOSWatchdogGate':{isIOSWatchdogEnabled:()=>true},
 '@/services/SOSSessionTimeout':{getSOSSessionWithTimeout:async()=>({user:{id:owner},access_token:'test'})},
 '@/backend/supabaseClient':{requireSupabaseClient:()=>({rpc:(_,args)=>({setHeader(){return this},async abortSignal(signal){
  calls.push(args.p_action);
  if(args.p_action==='start')return new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(Error('aborted')));command()});
  return {data:response};
 }})})}
});
(async()=>{
 const api=load('services/IOSCountdown.ts',imports,true).IOSCountdown;
 const sent=new Promise(r=>{command=r});response={state:'CANCELLED'};
 const pending=assert.rejects(api.start(owner));await sent;
 await api.cancel(owner,id);await pending;
 assert.deepEqual(calls,['start','stop']);assert.equal(raw,null);
 raw=JSON.stringify({id,issued:start,stopping:false});
 response={state:'ESCALATED',request_id:id,session_id:id,operation_id:id,sos_id:id,deadline:start,server_time:start};
 await api.reconcile(owner,async()=>({active:true}));assert.ok(raw);
 await assert.rejects(api.reconcile(owner,async()=>{throw Error('offline')}));assert.ok(raw);
 await api.reconcile(owner,async()=>null);assert.equal(raw,null);
 const host=load('tools/r8/pilot-host.ts',{'npm:@supabase/supabase-js@2.109.0':{},
 '../../supabase/functions/_shared/safetyWatchdogWorker.ts':{watchdogRecipientHash:async x=>x},
 '../../supabase/functions/_shared/safetyWatchdogV2Runner.ts':{}});
 const ctrl=new AbortController();let sends=0;
 await host.pilotHost({},ctrl.signal);
 const send=host.pilotTransport(new Set(['allowed']),ctrl.signal,async(_,init)=>{assert.match(init.body,/TEST/);sends++});
 const test=to=>send('https://exp.host/--/api/v2/push/send',{method:'POST',body:JSON.stringify([{to}])});
 await assert.rejects(test('unknown'));await test('allowed');ctrl.abort();await assert.rejects(test('allowed'));assert.equal(sends,1);
 console.log('PASS R13 countdown contract, STOP before response, terminal recovery and pilot transport');
})().catch(e=>{console.error(e);process.exitCode=1});

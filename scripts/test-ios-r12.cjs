const assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs');
const load=(file,mocks={},lab=false)=>{
 let source=fs.readFileSync('services/'+file+'.ts','utf8');
 if(lab)source=source.replace('const pilot = false;', 'const pilot = true;');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const api={};new Function('exports','require',js)(api,n=>{assert.ok(n in mocks,n);return mocks[n]});return api;
};
const id='10000000-0000-4000-8000-000000000001',sid='10000000-0000-4000-8000-000000000002';
const AppState={currentState:'active'};
let task,tracking=false,owner='a',allowed=true,preference=true,record=null,lose=false;
const calls=[];
const mocks={
 'react-native':{AppState,Platform:{OS:'ios'}},
 'expo-location':{Accuracy:{Balanced:3},hasStartedLocationUpdatesAsync:async()=>tracking,
 startLocationUpdatesAsync:async()=>{tracking=true},stopLocationUpdatesAsync:async()=>{tracking=false},
 requestBackgroundPermissionsAsync:async()=>({granted:allowed}),getBackgroundPermissionsAsync:async()=>({granted:allowed}),
 hasServicesEnabledAsync:async()=>true},
 'expo-task-manager':{defineTask:(_,f)=>{task=f},isAvailableAsync:async()=>true},
 '@/services/SOSSessionTimeout':{getSOSSessionWithTimeout:async()=>({user:{id:owner},access_token:'test'})},
 '@/backend/repositories/SOSNetworkPresenceRepository':{SOSNetworkPresenceRepository:{getPreference:async()=>preference}},
 '@/backend/supabaseClient':{requireSupabaseClient:()=>({rpc:(name,args)=>({
 setHeader(){return this},async abortSignal(){
 calls.push(args.p_action??args.update_source);
 if(lose){lose=false;throw Error('timeout')}
 return {data:args.p_action?{state:args.p_action==='stop'?'CANCELLED':'ARMED',request_id:id,session_id:sid,
 deadline:'2026-01-01T00:00:10Z',server_time:'2026-01-01T00:00:00Z'}:'ok'};
 }})})},
 '@react-native-async-storage/async-storage':{default:{getItem:async()=>record,setItem:async(_,v)=>{record=v},removeItem:async()=>{record=null}}},
 'expo-modules-core':{uuid:{v4:()=>id}},
 '@/services/IOSCanonicalSOSContract':load('IOSCanonicalSOSContract'),
 '@/services/IOSAccountSafetyBarrier':load('IOSAccountSafetyBarrier'),
 '@/services/IOSWatchdogGate':{isIOSWatchdogEnabled:()=>true},
};
(async()=>{
 const n=load('IOSNearby',mocks);
 const fix=(timestamp=Date.now(),accuracy=12)=>task({data:{locations:[{timestamp,coords:{accuracy,latitude:44,longitude:10}}]}});
 assert.equal(tracking,false);allowed=false;await assert.rejects(n.startNearby('a'));allowed=true;
 await n.startNearby('a');assert.ok(tracking);await fix();AppState.currentState='background';
 await fix(Date.now()-130000);await fix(Date.now(),101);assert.equal(calls.length,0);
 const t=Date.now();await fix(t);await fix(t);assert.deepEqual(calls,['background']);
 owner='b';await new Promise(r=>setTimeout(r,5));await fix();assert.equal(tracking,false);
 assert.equal(calls.length,1);owner='a';AppState.currentState='active';
 await n.startNearby('a');preference=false;AppState.currentState='background';await fix();assert.equal(tracking,false);
 await fix();assert.equal(calls.length,1);
 const prod=load('IOSCountdown',mocks);
 await assert.rejects(prod.IOSCountdown.start('a'));assert.equal(record,null);
 assert.throws(()=>prod.parseCountdown({state:'ESCALATED',request_id:sid},id));
 calls.length=0;const api=load('IOSCountdown',mocks,true).IOSCountdown;
 lose=true;assert.equal((await api.start('a')).remaining,10000);
 assert.deepEqual(calls,['start','read']);await assert.rejects(api.start('a'));
 await assert.rejects(api.cancel('a',sid));lose=true;
 assert.equal((await api.cancel('a',id)).stopPending,true);
 assert.equal((await api.recover('a')).stopPending,true);
 assert.equal((await api.cancel('a',id)).state,'CANCELLED');assert.equal(record,null);
 assert.deepEqual(calls,['start','read','stop','read','read','stop']);
 console.log('PASS iOS nearby consent, freshness, account, pause, countdown gate, recovery and stop');
})().catch(e=>{console.error(e);process.exitCode=1});

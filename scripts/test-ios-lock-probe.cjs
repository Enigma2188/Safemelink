const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
let permission,request,change,cleanup,timer,settle,calls=0;
const platform={OS:'ios'};
const mocks={
 'expo-notifications':{
  IosAuthorizationStatus:{PROVISIONAL:3},SchedulableTriggerInputTypes:{TIME_INTERVAL:'timeInterval'},
  getPermissionsAsync:async()=>permission,scheduleNotificationAsync:async r=>{request=r},
  addPushTokenListener:f=>{change=f;return {remove(){}}}
 },
 'react-native':{Platform:platform,AppState:{addEventListener:()=>({remove(){}})}},
 react:{useRef:current=>({current}),useEffect:f=>{cleanup=f()}},
 '@/backend/auth/AuthProvider':{useAuth:()=>({session:{user:{id:'test'}}})},
 '@/services/PushNotificationService':{PushNotificationService:{
  registerDeviceForUser:()=>{calls++;return new Promise(r=>{settle=r})},isSOSChannelSilenced:async()=>false}}
};
function load(name){
 const target={};
 const js=ts.transpileModule(fs.readFileSync(name,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('exports','require','setTimeout','clearTimeout',js)(target,n=>mocks[n],f=>(timer=f),()=>{timer=null});
 return target;
}
(async()=>{
 const probe=load('services/IOSLockProbe.ts');
 for(const p of [{granted:false},{granted:true,ios:{status:3}},{granted:true,ios:{allowsDisplayOnLockScreen:false}}]){
  permission=p;await probe.scheduleLockProbe();assert.equal(request,undefined);
 }
 permission={granted:true,ios:{allowsDisplayOnLockScreen:true,allowsSound:false}};
 assert.match(await probe.scheduleLockProbe(),/Suono: no/);
 assert.equal(request.trigger.seconds,15);assert.equal(request.trigger.repeats,false);
 assert.deepEqual(request.content.data,{type:'safety_check_test'});
 platform.OS='android';await assert.rejects(probe.scheduleLockProbe());platform.OS='ios';
 const flush=()=>new Promise(r=>setImmediate(r));
 load('components/PushTokenRegistrar.tsx').PushTokenRegistrar();
 change();change();settle('fake');await flush();assert.equal(calls,1);timer();assert.equal(calls,2);
 change();settle('fake');await flush();assert.ok(timer);cleanup();assert.equal(timer,null);
 console.log('PASS lock probe, denied, provisional, silent, token changes coalesced, logout');
})().catch(e=>{console.error(e);process.exitCode=1});

const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const vm=require('node:vm');
const source=file=>fs.readFileSync('components/'+file+'.tsx','utf8');
const code=ts.transpileModule(source('PushTokenRegistrar'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
let cleanup,resolve,auth={session:{user:{id:'A'}}};
const calls=[],api={},platform={OS:'ios'},state={currentState:'active',addEventListener:()=>({remove(){}})};
const modules={
 react:{useRef:current=>({current}),useEffect:f=>{cleanup=f();}},
 'expo-notifications':{addPushTokenListener:()=>({remove(){}})},
 'react-native':{Platform:platform,AppState:state},
 '@/backend/auth/AuthProvider':{useAuth:()=>auth},
 '@/services/PushNotificationService':{NotificationPermissionError:class extends Error{},PushNotificationService:{
 registerDeviceForUser:id=>{calls.push(id);return new Promise(r=>{resolve=r;});},isSOSChannelSilenced:async()=>false}}
};
vm.runInNewContext(code,{exports:api,require:k=>modules[k],console:{log(){},warn(){}},setTimeout,clearTimeout});
(async()=>{
 api.PushTokenRegistrar();
 assert.equal(await api.retryIOSPush('A'),'in corso');
 resolve('private');await Promise.resolve();
 await new Promise(r=>setImmediate(r));
 assert.match(api.iosPushStatus('A'),/^confermata/);
 await api.retryIOSPush('B');
 state.currentState='background';await api.retryIOSPush('A');
 assert.deepEqual(calls,['A']);
 state.currentState='active';
 const attempt=api.retryIOSPush('A');
 assert.equal(await api.retryIOSPush('A'),'in corso');
 resolve('private');assert.match(await attempt,/^confermata/);
 const late=api.retryIOSPush('A');cleanup();resolve('private');
 assert.match(await late,/Sessione cambiata/);
 assert.match(api.iosPushStatus('A'),/^non verificata/);
 auth.isOffline=true;api.PushTokenRegistrar();await api.retryIOSPush('A');
 platform.OS='android';auth.isOffline=false;api.PushTokenRegistrar();await api.retryIOSPush('A');cleanup();
 assert.deepEqual(calls,['A','A','A','A']);
 assert.ok(source('IOSVoicePanel').includes('[2,10,30,60,120]'));
 assert.ok(source('IOSDiagnostics').includes('retryIOSPush(owner)'));
 console.log('PASS iOS push retry, busy, isolation, background, stale response, offline, Android exclusion, durations');
})().catch(err=>{console.error(err);process.exitCode=1;});

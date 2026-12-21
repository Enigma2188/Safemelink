const assert=require('node:assert/strict');
const load=require('./r14-test-loader.cjs');
const owner='tester', valid=()=>true;
let stored=null,enabled=true,denyFollow=false,crash=false,cancelFails=false, provisional=false;
const pending=new Map();
const mocks={
  '@react-native-async-storage/async-storage':{default:{
    getItem:async()=>stored,removeItem:async()=>{stored=null;},
    setItem:async(_,raw)=>{
      if(crash && JSON.parse(raw).cleanup && pending.size===4)throw Error('interrupted write');
      stored=raw;
    },
  }},
  '@/storage/SafetyNotificationPreferenceStorage':{SafetyNotificationPreferenceStorage:{get:async()=>enabled}},
  'expo-notifications':{
    SchedulableTriggerInputTypes:{DATE:'date'},IosAuthorizationStatus:{PROVISIONAL:3},
    getPermissionsAsync:async()=>({granted:true,ios:{status:provisional?3:2,allowsAlert:true,allowsSound:false,allowsDisplayOnLockScreen:false}}),
    getAllScheduledNotificationsAsync:async()=>[...pending.values()],
    scheduleNotificationAsync:async req=>{
      if(denyFollow && req.identifier.endsWith('-again'))throw Error('quota');
      pending.set(req.identifier,req);
    },
    cancelScheduledNotificationAsync:async id=>{
      if(cancelFails && !id.endsWith('-again'))throw Error('cancel');
      pending.delete(id);
    },
    dismissNotificationAsync:async()=>{},
  },
};
const fresh=()=>load('services/IOSLocalCheck.ts',mocks);
const {IOSLocalCheck:checks,localTap}=fresh();
const run=()=>checks.start(owner,'goHome',7,valid,{travel:'cycling',followUp:true});
(async()=>{
  provisional=true;await assert.rejects(run());provisional=false;
  denyFollow=true;await assert.rejects(run());denyFollow=false;
  assert.equal(pending.size,0);assert.equal(stored,null);
  const a=await run();
  assert.equal(pending.size,2);
  assert.equal(pending.get(a.id+'-again').trigger.date.getTime(),a.due+120000);
  for(const n of pending.values()){
    const raw=JSON.stringify(n.content);
    assert.doesNotMatch(raw,/tester|goHome|cycling|latitud|longitud/);
  }
  assert.equal(localTap(a,a.id,a.due-1),false);
  assert.equal(localTap(a,a.id,a.due+1000),true);
  assert.equal(localTap(a,a.id+'-again',a.due+120000),true);
  assert.equal(localTap(a,a.id+'-again',a.due+1500000),false);
  const view=await checks.inspect(owner);
  assert.equal(view.scheduled,true);assert.equal(view.secondScheduled,true);
  assert.equal(view.locked,false);assert.equal(view.sound,false);
  await assert.rejects(checks.extend('other',a.id,5,valid));
  await assert.rejects(checks.extend(owner,a.id,13,valid));
  denyFollow=true;await assert.rejects(checks.extend(owner,a.id,5,valid));denyFollow=false;
  assert.equal(pending.size,2);assert.equal((await checks.inspect(owner)).id,a.id);
  crash=true;await assert.rejects(checks.extend(owner,a.id,5,valid));crash=false;
  assert.equal(pending.size,4);
  const afterRestart=fresh().IOSLocalCheck;
  assert.equal((await afterRestart.inspect(owner)).id,a.id);
  assert.equal(pending.size,2);
  cancelFails=true;await assert.rejects(afterRestart.extend(owner,a.id,5,valid));
  cancelFails=false;
  const b=await afterRestart.inspect(owner);
  assert.notEqual(b.id,a.id);assert.equal(b.due,a.due+300000);
  assert.equal(pending.size,2);assert.equal(b.travel,'cycling');
  assert.equal(localTap(b,a.id,b.due),false);
  assert.equal(await afterRestart.cancel(owner,a.id),false);
  const pair=await Promise.allSettled([5,15].map(m=>afterRestart.extend(owner,b.id,m,valid)));
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(pending.size,2);
  await afterRestart.cancel(owner);
  assert.equal(pending.size,0);assert.equal(stored,null);
  const first=await afterRestart.start(owner,'checkpoint',1,valid,{followUp:true});
  stored=JSON.stringify({...first,due:Date.now()-40000});
  const now=Date.now();
  const next=await afterRestart.extend(owner,first.id,15,valid);
  assert.ok(next.due>=now+900000);
  enabled=false;await assert.rejects(afterRestart.extend(owner,next.id,5,valid));
  await afterRestart.cancel(owner);assert.equal(pending.size,0);
  const {usableHomeFix}=load('services/IOSHomeFix.ts');
  const pos={source:'fresh',latitude:44,longitude:10,accuracy:13,observedAt:new Date(now).toISOString()};
  assert.equal(usableHomeFix(pos,pos,now),true);
  for(const changes of [{source:'recent'},{longitude:181},{latitude:NaN},{accuracy:null},{accuracy:110},
      {observedAt:new Date(now-120001).toISOString()},{observedAt:new Date(now+100).toISOString()}])
    assert.equal(usableHomeFix({...pos,...changes},pos,now),false);
  console.log('PASS R14 local reminders: two alarms, stale responses, double extension, rollback, crash recovery, permissions, logout and home fix accuracy');
})().catch(e=>{console.error(e);process.exitCode=1;});

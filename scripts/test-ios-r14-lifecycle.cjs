const assert=require('node:assert/strict');
const load=require('./r14-test-loader.cjs');
const flush=()=>new Promise(r=>setImmediate(r));
const fs=require('node:fs');

async function responses(){
  let owner='a',alert,clean,change,seen=0,cancels=0;
  let current={kind:'goHome',owner,id:'sml-local-1000-1',due:Date.now()-4000};
  const response={actionIdentifier:'default',notification:{request:{
    identifier:current.id,content:{data:{localReminder:true,type:'safety_check'}},
  }}};
  const app={currentState:'background',addEventListener(_,f){change=f;return {remove(){change=null;}};}};
  let routes=0;
  const mod=load('components/IOSReminderResponse.tsx',{
    'expo-router':{useRouter:()=>({dismissTo:path=>{assert.equal(path,'/(tabs)');routes++;}})},
    '@/services/IOSPilotControl':{pilotEnvironment:()=>true,IOSPilotControl:{pending:async id=>id==='a'?'active':null}},
    '@/services/IOSWatchdogContract':{parseWatchdogNotification:d=>d.sessionId==='valid'},
    react:{useEffect:f=>{clean=f();},useRef:v=>({current:v})},
    'react-native':{AppState:app,Alert:{alert:(_,msg,actions)=>{++seen;alert=actions;}}},
    'expo-notifications':{useLastNotificationResponse:()=>response,DEFAULT_ACTION_IDENTIFIER:'default'},
    '@/backend/auth/AuthProvider':{useAuth:()=>({session:{user:{id:owner}}})},
    '@/services/IOSLocalCheck':{
      localTap:(c,id)=>c.id===id,
      IOSLocalCheck:{
        inspect:async user=>current?.owner===user?current:null,
        cancel:async(user,id)=>{assert.equal(user,'a');assert.equal(id,current.id);cancels++;return true;},
      },
    },
  });
  mod.IOSReminderResponse();await flush();assert.equal(seen,0);
  app.currentState='active';change('active');change('active');await flush();
  assert.equal(seen,1);assert.equal(cancels,0);assert.equal(alert[1].text,'Sono a casa');
  clean();alert[1].onPress();await flush();assert.equal(cancels,0);
  owner='b';mod.IOSReminderResponse();await flush();assert.equal(seen,1);clean();
  owner='a';mod.IOSReminderResponse();await flush();alert[1].onPress();await flush();
  assert.equal(cancels,1);clean();
  current={...current,id:'sml-local-2000-2'};mod.IOSReminderResponse();await flush();
  assert.equal(seen,2);clean();
  response.notification.request.content.data.type='sos_alert';
  mod.IOSReminderResponse();await flush();assert.equal(seen,2);assert.equal(change,null);
  assert.equal(routes,0);
  response.notification.request.content.data={type:'safety_check_due',sessionId:'valid'};
  owner='b';mod.IOSReminderResponse();await flush();assert.equal(routes,0);
  owner='a';mod.IOSReminderResponse();await flush();assert.equal(routes,1);
  assert.equal(cancels,1);assert.equal(seen,2);
}
async function lifecycle(){
  let owner='a',enabled=true,stops=0,returns=0,changed,previous;
  const slots=[];
  let i=0;
  function effect(f,deps){
    const number=i++,old=slots[number];
    if(old && deps.every((v,n)=>v===old.deps[n]))return;
    old?.cleanup?.();slots[number]={deps,cleanup:f()};
  }
  const boundary=load('components/IOSNearbyLifecycle.tsx',{
    react:{useEffect:effect,useLayoutEffect:effect,useSyncExternalStore:()=>{}},
    'react-native':{AppState:{addEventListener(_,f){changed=f;return {remove(){changed=null;}};}}},
    '@/backend/auth/AuthProvider':{useAuth:()=>({session:{user:{id:owner}}})},
    './SOSNetworkPresenceProvider':{useSOSNetworkPresence:()=>({enabled})},
    '@/services/IOSNearby':{
      stopNearby:async()=>{stops++;previous=null;},resumeNearby:async()=>{returns++;},
      expireNearby:()=>{},nearbyStore:{},nearbyState:u=>u===previous?{until:Date.now()+60000}:null,
    },
  });
  const render=()=>{i=0;boundary.IOSNearbyLifecycle();};
  try{
    render();previous='a';render();render();
    assert.equal(stops,0);changed('active');assert.equal(returns,1);
    owner='b';render();assert.equal(stops,1);assert.equal(changed,null);
    previous='b';render();enabled=false;render();assert.ok(stops>=2);
    assert.equal(previous,null);
    const panel=fs.readFileSync('components/IOSNearbyPanel.tsx','utf8');
    assert.doesNotMatch(panel,/return\s*\(\)\s*=>\s*\{[^}]*stopNearby\(/);
  }finally{slots.forEach(s=>s.cleanup?.());}
}
(async()=>{
  await responses();await lifecycle();
  console.log('PASS R14 lifecycle: permission to confirm only for current reminder, late alert rejected, GPS survives view change and ends on account switch or opt-out');
})().catch(e=>{console.error(e);process.exitCode=1;});

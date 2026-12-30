const assert=require('node:assert/strict');
const load=require('./r14-test-loader.cjs');
let stored=null,now=1000000,denied=false,refuse=false;
const valid=()=>true;
const pending=new Map();
class Clock extends Date {static now(){return now;}}
const mocks={
  '@react-native-async-storage/async-storage':{default:{
    getItem:async()=>stored,removeItem:async()=>{stored=null;},setItem:async(_,raw)=>{stored=raw;}
  }},
  '@/storage/SafetyNotificationPreferenceStorage':{SafetyNotificationPreferenceStorage:{get:async()=>!denied}},
  'expo-notifications':{
    SchedulableTriggerInputTypes:{DATE:'date'},getPermissionsAsync:async()=>({granted:true}),
    getAllScheduledNotificationsAsync:async()=>[...pending.values()],
    scheduleNotificationAsync:async req=>{
      if(refuse && req.identifier.endsWith('-again'))throw Error('quota');
      pending.set(req.identifier,req);
    },
    cancelScheduledNotificationAsync:async id=>pending.delete(id),dismissNotificationAsync:async()=>{}
  },
};
const fresh=()=>load('services/IOSLocalCheck.ts',mocks,{Date:Clock});
const {IOSLocalCheck:c,localPhase}=fresh();
async function exercise(){
 let clock=5000,callback,tracking=false;
 const app={currentState:'active'};
 const gps=load('services/IOSNearby.ts',{
   'react-native':{AppState:app,Platform:{OS:'ios'}},
   'expo-location':{Accuracy:{Balanced:3},hasStartedLocationUpdatesAsync:async()=>tracking,
     startLocationUpdatesAsync:async()=>{tracking=true;},stopLocationUpdatesAsync:async()=>{tracking=false;},
     requestBackgroundPermissionsAsync:async()=>({granted:true,ios:{scope:'always'}}),
     getBackgroundPermissionsAsync:async()=>({granted:true,ios:{scope:'always'}}),hasServicesEnabledAsync:async()=>true},
   'expo-task-manager':{defineTask:(_,f)=>{callback=f;},isAvailableAsync:async()=>true},
   '@/services/SOSSessionTimeout':{getSOSSessionWithTimeout:async()=>({user:{id:'a'},access_token:'test'})},
   '@/backend/repositories/SOSNetworkPresenceRepository':{SOSNetworkPresenceRepository:{getPreference:async()=>true}},
   '@/backend/supabaseClient':{requireSupabaseClient:()=>{throw Error('unexpected network');}}
 },{Date:{now:()=>clock}});
 await assert.rejects(gps.startNearby('a',121));
 for(const n of [30,60,120]){
   app.currentState='active';
   await gps.startNearby('a',n);assert.equal(gps.nearbyState('a').until,clock+n*60000);
   app.currentState='background';clock+=n*60000;
   await callback({data:{locations:[]}});assert.equal(tracking,false);assert.equal(gps.nearbyState('a'),null);
 }
 for(const bad of [{rounds:11},{rounds:0},{interval:721},{interval:1.5},{simulation:true,followUp:true}]){
   await assert.rejects(c.start('a','checkpoint',1,valid,bad));
 }
 await assert.rejects(c.start('a','goHome',1,valid,{rounds:2}));
 let item=await c.start('a','checkpoint',1,valid,{rounds:10,interval:5,simulation:true});
 await assert.rejects(c.confirm('a',item.id,valid));
 for(let step=1;step<=10;step++){
   assert.equal(item.step,step);assert.equal(pending.size,2);
   assert.equal(pending.get(item.id+'-again').trigger.date.getTime(),item.due+30000);
   now=item.due+29999;
   assert.equal(localPhase(item,now),'due');
   await assert.rejects(c.confirm('b',item.id,valid));
   const previous=item.id;
   if(step===1){
     denied=true;await assert.rejects(c.confirm('a',item.id,valid));denied=false;
     refuse=true;await assert.rejects(c.confirm('a',item.id,valid));refuse=false;
     assert.equal((await c.inspect('a')).id,previous);assert.equal(pending.size,2);
   }
   const [first,second]=await Promise.allSettled([c.confirm('a',item.id,valid),c.confirm('a',item.id,valid)]);
   assert.equal(first.status,'fulfilled');assert.equal(second.status,'rejected');item=first.value;
   if(step<10)assert.equal(item.due,now+300000);
 }
 assert.equal(stored,null);assert.equal(pending.size,0);
 const home=await c.start('a','goHome',1,valid,{simulation:true});
 now=home.due+30000;
 const restored=await fresh().IOSLocalCheck.inspect('a');
 assert.equal(localPhase(restored,now),'missed');
 await assert.rejects(c.confirm('a',home.id,valid));await assert.rejects(c.extend('a',home.id,5,valid));
 assert.equal(await c.cancel('a',home.id),true);assert.equal(pending.size,0);
 let count=0;
 const {messageChoices,openMessage}=load('services/IOSTrustedMessage.ts',{'expo-modules-core':{requireOptionalNativeModule:()=>({trustedMessage:async()=>{count++;return 'cancelled';}})}});
 const choices=messageChoices(['+39 1234567','+391234567','123;123','+391234568','12345679','12345670'].map((phone,i)=>({name:'Tester',priority:i,phone})));
 assert.equal(choices.length,3);assert.equal(choices[0].phone,'+391234567');
 assert.equal(await openMessage('123;123','TEST'),'unavailable');assert.equal(count,0);
 assert.equal(await openMessage(choices[0].phone,'TEST'),'cancelled');assert.equal(count,1);
}
exercise().then(()=>console.log('PASS GPS limits, 10 rounds, rollback, timer edge, privacy, restore, ownership, manual composer')).catch(e=>{console.error(e);process.exitCode=1;});

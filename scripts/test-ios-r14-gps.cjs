const assert=require('node:assert/strict');
const load=require('./r14-test-loader.cjs');
const app={currentState:'active'};
let task,tracking=false,owner='a',consent=true,scope='always',clock=Date.now(),pause,failStop=false;
let config,attempt=0;
class Clock extends Date {static now(){return clock;}}
const sent=[];
const gps=load('services/IOSNearby.ts',{
  'react-native':{AppState:app,Platform:{OS:'ios'}},
  'expo-location':{Accuracy:{Balanced:3},hasStartedLocationUpdatesAsync:async()=>tracking,
    startLocationUpdatesAsync:async(_,opts)=>{config=opts;tracking=true;},
    stopLocationUpdatesAsync:async()=>{if(failStop)throw Error();tracking=false;},
    requestBackgroundPermissionsAsync:async()=>({granted:true,ios:{scope}}),
    getBackgroundPermissionsAsync:async()=>({granted:true,ios:{scope}}),hasServicesEnabledAsync:async()=>true},
  'expo-task-manager':{defineTask:(_,f)=>{task=f;},isAvailableAsync:async()=>true},
  '@/services/SOSSessionTimeout':{getSOSSessionWithTimeout:async()=>({user:{id:owner},access_token:'test'})},
  '@/backend/repositories/SOSNetworkPresenceRepository':{SOSNetworkPresenceRepository:{
    getPreference:async()=>{if(pause)await pause;return consent;}}},
  '@/backend/supabaseClient':{requireSupabaseClient:()=>({rpc:(name,args)=>({
    setHeader(header,value){assert.equal(value,'Bearer test');return this;},
    async abortSignal(signal){
      assert.equal(name,'update_my_sos_network_presence');
      assert.equal(args.update_source,'background');
      assert.equal(signal.aborted,false);
      sent.push(args.position_latitude);
      if(++attempt===3)return {error:{code:'timeout'}};
      return {data:new Date(clock).toISOString()};
    },
  })})},
},{Date:Clock});
const point=(latitude=44,timestamp=clock,accuracy=17)=>({timestamp,coords:{accuracy,latitude,longitude:10}});
const emit=(...locations)=>task({data:{locations}});
(async()=>{
  const changes=[];const off=gps.nearbyStore.subscribe(()=>changes.push(gps.nearbyStore.get()));
  scope='whenInUse';await assert.rejects(gps.startNearby(owner));assert.equal(tracking,false);
  scope='always';await gps.startNearby(owner);assert.ok(tracking);
  assert.ok(config.pausesUpdatesAutomatically && config.showsBackgroundLocationIndicator);
  await emit(point());assert.equal(sent.length,0);
  app.currentState='background';clock+=1000;
  await emit(point(42,clock-200),point(100),point(45,clock-100),point(46,clock,120),point('47'));
  assert.deepEqual(sent,[45]);assert.equal(gps.nearbyState(owner).last,clock-100);
  await emit(point(43));assert.equal(sent.length,1);
  clock+=16000;await emit(point(44));assert.equal(sent.length,2);
  let release;pause=new Promise(r=>{release=r;});
  clock+=20000;
  const running=emit(point(45));clock+=1000;await emit(point(46));clock+=1000;await emit(point(47));
  release();pause=undefined;await running;
  assert.deepEqual(sent,[45,44,45,47]);
  assert.equal(gps.nearbyState('other'),null);
  assert.equal(gps.nearbyState(owner).failed,false);
  pause=new Promise(r=>{release=r;});
  clock+=30000;const stale=emit(point(48));await new Promise(r=>setImmediate(r));
  await gps.stopNearby();release();pause=undefined;await stale;assert.equal(sent.length,4);
  app.currentState='active';await gps.startNearby(owner);
  scope='whenInUse';await gps.resumeNearby();assert.equal(tracking,false);scope='always';
  await gps.startNearby(owner);app.currentState='background';clock+=3600001;await emit(point());
  assert.equal(tracking,false);assert.equal(sent.length,4);
  app.currentState='active';await gps.startNearby(owner);owner='b';await gps.resumeNearby();
  assert.equal(tracking,false);
  await gps.startNearby(owner);consent=false;app.currentState='background';await emit(point());
  assert.equal(tracking,false);assert.equal(sent.length,4);
  consent=true;app.currentState='active';await gps.startNearby(owner);
  failStop=true;await assert.rejects(gps.stopNearby());assert.equal(gps.nearbyStopUnconfirmed(),true);
  app.currentState='background';await emit(point());assert.equal(sent.length,4);
  failStop=false;await gps.stopNearby();assert.equal(gps.nearbyStopUnconfirmed(),false);
  off();assert.ok(changes.length>10);
  console.log('PASS R14 GPS: opt-in, valid batch selection, rate limit, coalescing, late callback, consent, expiry, logout and failed stop');
})().catch(e=>{console.error(e);process.exitCode=1;});

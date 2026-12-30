const assert = require('node:assert/strict');
const fs = require('node:fs');
const load = require('./r14-test-loader.cjs');
const source = fs.readFileSync('scripts/test-safety-expirations.cjs','utf8');
const fixture = new Function('require',source.slice(0,source.indexOf('async function main()'))+'\nreturn fixture;')(require);
const {wakeLockedCountdown:wake} = load('services/IOSVoiceBridge.ts',{'expo-modules-core':{}},{Date:{now:()=>1000000}});
const due = new Date(1000000).toISOString();
const voice = {kind:'manual_sos', sessionId:'ios-voice/'+due, phase:'waiting', expiresAt:due, confirmationExpiresAt:due};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function main(){
  let resolve, ready=false, current=true, calls=0;
  const arm=new Promise(r=>{resolve=r;});
  const api={wakeCountdown:async()=>{ready=true;return true;}};
  const job=wake(api,'ticket',1000000,arm,()=>current,async()=>calls++);
  assert.equal(ready,true);
  await tick();assert.equal(calls,0);
  current=false;resolve();await job;assert.equal(calls,0);
  await assert.rejects(wake(api,'ticket',1000001,arm,()=>true,async()=>calls++));
  await assert.rejects(wake({wakeCountdown:async()=>false},'ticket',1000000,arm,()=>true,async()=>calls++));
  assert.equal(calls,0);
  const f=fixture(voice,'ios',true);
  await f.runtime.processDue('a','ios-voice/old');
  assert.equal(f.deliveries,0);
  await Promise.all([wake(api,'ticket',1000000,arm,()=>true,()=>f.runtime.processDue('a',voice.sessionId)),f.runtime.processDue('a')]);
  await tick();assert.equal(f.deliveries,1);
  const wrong=fixture(voice,'ios',true,{pushResult:{sosCreated:true,sosId:'another'}});
  await wrong.runtime.processDue('a');await tick();
  assert.equal(wrong.stored.phase,'failed');
  let now=1000000, granted=true, requests=0, accuracy=10;
  const {LocationService:g}=load('services/LocationService.ts',{
    'expo-location':{Accuracy:{High:1},getForegroundPermissionsAsync:async()=>({status:granted?'granted':'denied'}),
      hasServicesEnabledAsync:async()=>true,getCurrentPositionAsync:async()=>{
        requests++;return {coords:{latitude:44,longitude:10,accuracy},timestamp:now};
      }},
    '@/storage/SOSNetworkLocationStorage':{SOSNetworkLocationStorage:{get:async()=>null}}
  },{Date:class extends Date{static now(){return now;}},setTimeout:()=>0,clearTimeout:()=>{},console:{warn(){}}});
  const read=id=>g.getCurrentLocation({allowRecentNetworkLocationForUserId:id,allowLastKnownLocation:true});
  await g.prepareVoiceFix('a','x');now+=10000;
  assert.equal((await read('b')).source,'fresh');
  assert.equal((await read('a')).source,'recent');
  assert.equal(requests,2);
  assert.equal((await read('a')).source,'fresh');
  await g.prepareVoiceFix('a','y');g.clearVoiceFix('y');assert.equal((await read('a')).source,'fresh');
  await g.prepareVoiceFix('a','z');now+=15001;assert.equal((await read('a')).source,'fresh');
  accuracy=999;await g.prepareVoiceFix('a','bad');accuracy=10;assert.equal((await read('a')).source,'fresh');
  granted=false;const before=requests;await g.prepareVoiceFix('a','off');assert.equal(requests,before);
  console.log('PASS R23 immediate registration, delayed arm, cancellation, stale ticket, race, wrong response, GPS expiry, isolation, permissions');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

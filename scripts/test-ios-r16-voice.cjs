const assert=require('node:assert/strict');
const fs=require('node:fs');
const load=require('./r14-test-loader.cjs');
const source=fs.readFileSync('scripts/test-safety-expirations.cjs','utf8');
const fixture=new Function('require',source.slice(0,source.indexOf('async function main()'))+'\nreturn fixture;')(require);
const {renewal}=load('services/IOSRearm.ts');
const consent={owner:'a',until:7200000,local:'l',remote:'r',locked:true};
const event={id:'l',remoteSosId:'r'};
assert.equal(renewal(consent,'a',event,'r',0),7200000);
for(const c of [{locked:false},{until:7200001},{until:1999},{owner:'other'},{remote:'other'}])
  assert.equal(renewal({...consent,...c},'a',event,'r',0),0);
const {voiceReport}=load('components/IOSVoiceLab.tsx',{
  'react/jsx-runtime':{},react:{},'expo-modules-core':{},'react-native':{StyleSheet:{create:x=>x}}
});
const report=voiceReport({state:'match',inputKind:'bluetooth',outputKind:'PRIVATE',phrase:'PRIVATE',owner:'PRIVATE',session:'PRIVATE',seconds:120,batteryStart:88,batteryEnd:86,backgroundHit:true},true);
assert.match(report,/Bluetooth/);assert.match(report,/88% → 86%/);assert.doesNotMatch(report,/PRIVATE/);
const tick=()=>new Promise(r=>setImmediate(r));
async function countdown(){
  const due=new Date(1001000).toISOString();
  const original={kind:'manual_sos',phase:'waiting',sessionId:'ios-voice/'+due,expiresAt:due,confirmationExpiresAt:due};
  for(const ms of [1000,16000,16001,60000]){
    const f=fixture(original);
    f.advance(ms);
    await Promise.all([f.runtime.processDue('a'),f.runtime.processDue('a')]);await tick();
    assert.equal(f.deliveries,ms<=16000?1:0);
    if(ms>16000)assert.equal(f.stored.phase,'failed');
  }
  const f=fixture(original);f.advance(60000);await f.runtime.expedite('a');assert.equal(f.deliveries,0);
  const c=fixture(original);await c.runtime.cancel('a','manual_sos');c.advance(1000);
  await c.runtime.processDue('a');assert.equal(c.deliveries,0);
  const slow=fixture(original);slow.advance(1000);
  let unfreeze;slow.hold(new Promise(r=>unfreeze=r));
  const pending=slow.runtime.processDue('a');await tick();slow.advance(20000);unfreeze();await pending;
  assert.equal(slow.deliveries,0);
}
async function voice(){
  let poll,done,now=1000,visible=true,status='running',sent=0;
  const {runLockedVoice}=load('services/IOSVoiceBridge.ts',{'expo-modules-core':{}},{Date:{now:()=>now},setInterval:fn=>{poll=fn;},clearInterval:()=>{}});
  const states=[];
  const api={listen:(id,p,f,end,resume)=>{assert.equal(end,7201000);assert.equal(resume,true);return new Promise(r=>done=r);},
    monitor:async()=>({state:status,seconds:10,lastAudio:10}),disarm:async()=>{},claim:async()=>true};
  runLockedVoice(api,'stella',7201000,(_,__,s)=>states.push(s),()=>{sent++;return true;},false,true,()=>visible);
  poll();await tick();visible=false;poll();await tick();visible=true;status='paused';poll();await tick();
  status='running';poll();await tick();now=7201001;done('match');await tick();
  assert.equal(sent,0);assert.deepEqual(states,['listening','paused','listening','interrupted']);
}
Promise.all([voice(),countdown()]).then(()=>console.log('PASS R16 countdown, stale storage, cancellation, rearm, privacy and interruption')).catch(e=>{console.error(e);process.exitCode=1;});

const assert=require('node:assert/strict');
const load=require('./r14-test-loader.cjs');
const {validPhrase}=load('services/IOSVoiceSession.ts');
for(const word of ['aiuto','caffè','gatto rosso','sole mare cielo luna stella']) assert.ok(validPhrase(word));
for(const word of ['','  ','a','ciao 7','casa!', 'uno due tre quattro cinque sei','a'.repeat(55)]) assert.ok(!validPhrase(word));
let now=1000;
const {runLockedVoice}=load('services/IOSVoiceBridge.ts',{'expo-modules-core':{}},{Date:{now:()=>now},setInterval,clearInterval});
const tick=()=>new Promise(r=>setImmediate(r));
async function exercise(mode){
  now=1000;
  let resolve,claim,claimed=0,stops=0,sent=0,ticket;
  const api={
    listen(id,p,filter){assert.equal(filter,mode==='ok');assert.equal(p,'caffè');ticket=id;return new Promise(r=>resolve=r);},
    claim(id){assert.equal(id,ticket);claimed++;return new Promise(r=>claim=r);},
    disarm:async id=>{assert.equal(id,ticket);stops++;},
    listening:async()=>true
  };
  const cancel=runLockedVoice(api,'caffè',5000,()=>{},id=>{
    assert.equal(id,ticket);
    if(mode==='owner')return false;
    sent++;return true;
  },mode==='ok');
  if(mode==='stop')cancel();
  if(mode==='expired')now=5000;
  resolve(mode==='interruption'?'stopped':'match');resolve('match');await tick();
  if(mode==='race')cancel();
  if(mode==='late')now=5001;
  if(claim)claim(mode!=='refused');
  await tick();cancel();cancel();
  assert.equal(sent,mode==='ok'?1:0,mode);
  assert.equal(stops,mode==='ok'?0:1,mode);
  assert.equal(claimed,['stop','expired','interruption'].includes(mode)?0:1,mode);
}
(async()=>{
  for(const mode of ['stop','expired','interruption','race','late','owner','refused','ok'])await exercise(mode);
  console.log('PASS word rules and 8 mocked native handoff scenarios');
})().catch(e=>{console.error(e);process.exitCode=1;});

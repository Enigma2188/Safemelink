const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const api = {};
const js = ts.transpileModule(fs.readFileSync('services/IOSVoiceSession.ts','utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
new Function('exports',js)(api);
const {patchIOS} = require('../plugins/withLocalSpeechRecognition.cjs');
const native = fs.readFileSync('node_modules/expo-speech-recognition/ios/ExpoSpeechRecognizer.swift','utf8');
const patched = patchIOS(native);
assert.equal(patchIOS(patched),patched);
assert.match(patched,/!options.requiresOnDeviceRecognition \|\| recognizer.supportsOnDeviceRecognition else/);
assert.throws(()=>patchIOS('unknown'));
const phrase = 'stella polare';
assert.equal(api.validPhrase('aiuto'),true);
assert.equal(api.validPhrase(phrase),true);
let available = true, count = 0, starts = 0, granted = true, status;
const handlers = new Map();
const speech = {
  addListener(k,f){handlers.set(k,f);return {remove(){handlers.delete(k)}}},
  abort(){assert.equal(handlers.size,0)},
  requestPermissionsAsync: async()=>({granted}),
  getStateAsync:async()=>'inactive',
  start(options){
    assert.equal(options.requiresOnDeviceRecognition,true);
    assert.equal(options.recordingOptions.persist,false);
    assert.equal(options.lang,'it-IT');
    starts++;
    handlers.get('start')();
  },
};
const s=api.createSession(speech,()=>available,m=>{status=m},()=>count++,true);
const result=(transcript,isFinal=true)=>({isFinal,results:[{transcript}]});
(async()=>{
  granted=false;
  await s.begin('sos',phrase);
  assert.equal(starts,0);
  granted=true;
  const delayed=s.begin('sos',phrase);
  s.stop();
  await delayed;
  assert.equal(starts,0);
  await s.begin('test',phrase);
  handlers.get('result')(result(phrase));
  assert.equal(count,0);
  assert.equal(status,null);
  await s.begin('sos',phrase);
  const old=handlers.get('result');
  old(result(phrase,false));
  old(result('non dire stella polare'));
  assert.equal(count,0);
  old(result('Stella, POLARE!'));
  old(result(phrase));
  assert.equal(count,1);
  await s.begin('sos',phrase);
  old(result(phrase));
  assert.equal(count,1);
  available=false;
  handlers.get('result')(result(phrase));
  assert.equal(count,1);
  assert.equal(handlers.size,0);
  available=true;
  for(const event of ['end','error']){
    await s.begin('sos',phrase);
    handlers.get(event)();
    assert.equal(status,null);
    assert.equal(handlers.size,0);
  }
  await s.begin('sos',phrase);
  const now=Date.now;
  Date.now=()=>now()+56000;
  handlers.get('result')(result(phrase));
  Date.now=now;
  assert.equal(count,1);
  await s.begin('sos',phrase);
  handlers.get('result')(result(phrase));
  assert.equal(count,2);
  assert.equal(handlers.size,0);
  console.log('PASS iOS voice session and local-only guard');
})().catch(e=>{s.stop();console.error(e);process.exitCode=1});

// Exercise the actual renewal timers without waiting a minute or using a microphone.
async function renewalTest(){
  let now=1000, n=0, starts=0, events=0;
  const timers=new Map(), listeners=new Map(), mod={};
  require('node:vm').runInNewContext(js,{
    exports:mod,Date:{now:()=>now},
    setTimeout:(f,ms)=>{timers.set(++n,{f,ms});return n;},
    clearTimeout:id=>timers.delete(id),
  });
  const tick=async ms=>{
    assert.equal(timers.size,1);
    const [id,t]=[...timers][0];
    assert.equal(t.ms,ms);
    now+=ms;timers.delete(id);t.f();
    await new Promise(resolve=>setImmediate(resolve));
  };
  const recognizer={
    addListener(k,f){listeners.set(k,f);return {remove(){listeners.delete(k)}}},
    requestPermissionsAsync:async()=>({granted:true}),
    getStateAsync:async()=>'inactive',
    start(){starts++;listeners.get('start')();},abort(){assert.equal(listeners.size,0)},
  };
  const s=mod.createSession(recognizer,()=>true,()=>{},()=>events++,true);
  await s.begin('sos',phrase,now+600000);
  const old=listeners.get('result');
  const lateEnd=listeners.get('end');
  await tick(55000);
  assert.equal(listeners.size,0);
  lateEnd(); old(result(phrase)); assert.equal(events,0);
  await tick(1000);
  assert.equal(starts,2);
  old(result(phrase));assert.equal(events,0);
  await tick(55000);s.stop();
  assert.equal(timers.size,0);
  await s.begin('test',phrase,now+600000);
  await tick(55000);await tick(1000);
  listeners.get('result')(result(phrase));
  assert.equal(events,0);assert.equal(timers.size,0);
  console.log('PASS timed restart, stale handler, stop during gap, test isolation');
}
renewalTest().catch(e=>{console.error(e);process.exitCode=1});

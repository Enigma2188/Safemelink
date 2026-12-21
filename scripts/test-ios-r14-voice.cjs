const assert=require('node:assert/strict');
const load=require('./r14-test-loader.cjs');
const fs=require('node:fs');
let now=1000, uid=0, active=true, awaiting, starts=0, triggers=0, options;
const phrase='stella polare';
const timers=new Map(), listeners=new Map(), messages=[];
const voice=load('services/IOSVoiceSession.ts',{},{
  Date:{now:()=>now},setTimeout:(fn,delay)=>{timers.set(++uid,{fn,delay});return uid;},
  clearTimeout:id=>timers.delete(id),
});
const speech={
  requestPermissionsAsync(){return new Promise(resolve=>{awaiting=resolve;});},
  getStateAsync:async()=>'inactive',
  addListener(k,f){listeners.set(k,f);return {remove(){listeners.delete(k);}};},
  start(o){starts++;options=o;listeners.get('start')();},
  abort(){assert.equal(listeners.size,0);},
};
const session=voice.createSession(speech,()=>active,(_,s)=>messages.push(s),()=>triggers++,false);
const state=s=>{active=s==='active';session.appState(s);};
const say=(t,final=true)=>listeners.get('result')({isFinal:final,results:[{transcript:t}]});
const open=async mode=>{const job=session.begin(mode,phrase,now+600000,true);awaiting({granted:true});await job;};
const flush=()=>new Promise(r=>setImmediate(r));
(async()=>{
  const job=session.begin('test',phrase,now+600000,true);
  state('inactive');awaiting({granted:true});await flush();
  assert.equal(starts,0);
  state('active');await job;assert.equal(starts,1);
  assert.equal(options.iosVoiceProcessingEnabled,true);
  assert.equal(options.requiresOnDeviceRecognition,true);
  assert.equal(options.recordingOptions.persist,false);
  say(phrase,false);assert.match(messages.at(-1),/Voce rilevata/);
  say('altra frase');assert.match(messages.at(-1),/Frase diversa/);
  listeners.get('end')();
  assert.equal(timers.size,1);
  const [id,t]=[...timers][0];
  assert.equal(t.delay,1000);timers.delete(id);now+=t.delay;t.fn();
  awaiting({granted:true});await flush();
  assert.equal(starts,2);assert.equal(options.iosVoiceProcessingEnabled,true);
  say(phrase);assert.equal(triggers,0);assert.equal(timers.size,0);
  const paused=session.begin('sos',phrase);
  state('inactive');awaiting({granted:true});await flush();
  state('background');state('active');await paused;
  assert.equal(starts,2);
  await open('sos');
  const stale=listeners.get('result');
  listeners.get('error')({error:'interrupted',message:phrase});
  assert.match(messages.at(-1),/Chiamata/);assert.equal(timers.size,0);
  await open('sos');
  stale({isFinal:true,results:[{transcript:phrase}]});
  say(phrase,false);say('non '+phrase);say(phrase+' 22');assert.equal(triggers,0);
  state('inactive');state('active');assert.equal(timers.size,0);
  await open('sos');say(phrase);assert.equal(triggers,1);
  assert.equal(messages.some(s=>s.includes(phrase)),false);
  assert.equal(listeners.size,0);assert.equal(timers.size,0);
  const lab=fs.readFileSync('modules/sml-voice-lab/ios/SMLVoiceLabModule.swift','utf8');
  assert.match(lab,/if result.isFinal && exact/);
  assert.doesNotMatch(lab,/speechRecognitionMetadata|console|print\(|URLSession/);
  console.log('PASS R14 voice: permission handoff, audio options, bounded renewal, interruption, background, stale callback and phrase privacy');
})().catch(e=>{session.stop();console.error(e);process.exitCode=1;});

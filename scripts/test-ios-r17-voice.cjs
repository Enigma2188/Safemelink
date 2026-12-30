const assert=require('node:assert/strict');
const fs=require('node:fs');
const load=require('./r14-test-loader.cjs');
const source=fs.readFileSync('scripts/test-safety-expirations.cjs','utf8');
const fixture=new Function('require',source.slice(0,source.indexOf('async function main()'))+'\nreturn fixture;')(require);
const {probeText,voiceReport}=load('components/IOSVoiceLab.tsx',{
 'react/jsx-runtime':{},react:{},'expo-modules-core':{},'react-native':{StyleSheet:{create:x=>x}}
});
const result={state:'match',probe:'background',probeMs:10100,phrase:'PRIVATE',seconds:32,lastAudio:31};
assert.match(probeText(result),/in background.*10.1/);
assert.match(probeText({...result,probe:'late'}),/fuori tempo/);
assert.match(probeText({...result,probe:'foreground'}),/fuori dal background/);
assert.doesNotMatch(voiceReport({...result,probe:'PRIVATE',probeMs:'PRIVATE'},false),/PRIVATE/);
const tick=()=>new Promise(r=>setImmediate(r));
async function exercise(){
 const due=new Date(1010000).toISOString();
 const newer={kind:'manual_sos',phase:'waiting',sessionId:'ios-voice/'+due,expiresAt:due,confirmationExpiresAt:due};
 const f=fixture(newer);
 await f.runtime.expedite('a','ios-voice/previous');await tick();
 assert.equal(f.deliveries,0);assert.equal(f.stored.expiresAt,due);
 await f.runtime.expedite('a',newer.sessionId);await tick();assert.equal(f.deliveries,1);
 let start,decline,poll,grant,count=0;
 const {runLockedVoice}=load('services/IOSVoiceBridge.ts',{'expo-modules-core':{}},{Date:{now:()=>1},setInterval:fn=>{poll=fn;},clearInterval:()=>{}});
 const api={listen:()=>new Promise(r=>start=r),monitor:()=>new Promise((_,r)=>decline=r),
  claim:()=>new Promise(r=>grant=r),disarm:async()=>{}};
 runLockedVoice(api,'stella',60000,()=>{},()=>{count++;return true;});
 poll();start('match');await tick();decline(Error());await tick();grant(true);await tick();
 assert.equal(count,1);
}
exercise().then(()=>console.log('PASS session identity, monitoring race and private timing results')).catch(e=>{console.error(e);process.exitCode=1;});

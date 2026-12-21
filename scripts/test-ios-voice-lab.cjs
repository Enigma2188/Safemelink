const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const read = f=>fs.readFileSync(f,'utf8');
const swift=read('modules/sml-voice-lab/ios/SMLVoiceLabModule.swift');
const ui=read('components/IOSVoiceLab.tsx');
const config=JSON.parse(read('app.json')).expo;
assert.ok(config.ios.infoPlist.UIBackgroundModes.includes('audio'));
assert.deepEqual(JSON.parse(read('modules/sml-voice-lab/expo-module.config.json')).platforms,['apple']);
for(const text of ['.supportsOnDeviceRecognition','req.requiresOnDeviceRecognition = true',
  'self.generation == id','self.session == token','now < until','self.now >= self.deadline',
  'removeTap(onBus:', 'task?.cancel()', 'AVAudioSession.interruptionNotification',
  'AVAudioSession.routeChangeNotification','self.stop("match")','self.stop("lost")',
  'UIApplication.shared.applicationState == .active','self.feed.replace(nil, deadline: 0)'])assert.ok(swift.includes(text),text);
assert.doesNotMatch(swift,/URLSession|AVAudioFile|UserDefaults|FileManager|print\(|sendEvent|SOS|Supabase/);
assert.doesNotMatch(ui,/onTrigger|startSOS|fetch\(|AsyncStorage|supabase|@\/services/);
const js=ts.transpileModule(ui,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const flush=()=>new Promise(r=>setImmediate(r));
async function simulate(scenario){
  let cleanup,resolvePermission,confirm,tick,change,starts=0,stops=0,reads=0;
  let state='active';
  const permission=new Promise(r=>{resolvePermission=r});
  const native={
    begin:async(p,m)=>{assert.equal(p,'stella polare');assert.equal(m,2);starts++;return {state:'running'}},
    stop:async()=>{stops++;return {state:'stopped'}},
    read:async()=>{reads++;return {state:'match'}},
  };
  const button=new Map();
  function jsx(tag,props,key){if(key)button.set(key,props.onPress);return null}
  const modules={
    'react/jsx-runtime':{jsx,jsxs:jsx},react:{useLayoutEffect:f=>{cleanup=f()},useState:v=>[v,()=>{}],useRef:v=>({current:v})},
    'react-native':{Alert:{alert:(_,msg,actions)=>{confirm=actions[1].onPress}},StyleSheet:{create:x=>x},
      AppState:{get currentState(){return state},addEventListener:(_,f)=>{change=f;return {remove(){}}}}},
    'expo-speech-recognition':{ExpoSpeechRecognitionModule:{requestPermissionsAsync:()=>permission}},
    'expo-modules-core':{requireOptionalNativeModule:()=>native},
  };
  const api={};
  new Function('exports','require','setInterval','clearInterval',js)(api,name=>modules[name],f=>{tick=f},()=>{});
  api.IOSVoiceLab({phrase:'stella polare',back(){}});
  button.get('Avvia prova locale')();
  assert.equal(starts,0);
  confirm();await flush();
  if(scenario==='unmount')cleanup();
  if(scenario==='locked')state='background';
  resolvePermission({granted:scenario!=='denied'});await flush();
  assert.equal(starts,scenario==='ok'?1:0);
  if(scenario==='ok'){
    state='background';change(state);tick();await flush();
    assert.equal(stops,0);assert.equal(reads,0);
    state='active';change(state);await flush();
    assert.equal(reads,1);
    tick();await flush();assert.equal(reads,1);
  }
  if(scenario!=='unmount')cleanup();
  assert.equal(stops,1);
}
(async()=>{
  for(const s of ['unmount','locked','denied','ok'])await simulate(s);
  console.log('PASS R7 simulated panel lifecycle, consent, late permission, resume, cleanup and native source guards. No hardware tested.');
})().catch(e=>{console.error(e);process.exitCode=1});

const assert=require('node:assert/strict');
const fs=require('node:fs');
const load=require('./r14-test-loader.cjs');
const invite=load('services/IOSBetaInvite.ts');
assert.equal(invite.betaLink,'https://testflight.apple.com/join/TQFPEy1y');
assert.equal(invite.testFlightStore,'https://apps.apple.com/it/app/testflight/id899247664');
assert.match(invite.betaInvite,/Riscatta codice/);
assert.equal(invite.betaInvite.match(/https:/g).length,2);
assert.match(fs.readFileSync('components/IOSBetaInvite.tsx','utf8'),/QRCode value=\{betaLink\}/);
const stubs={
  'react-native':{Platform:{OS:'ios',Version:18}},
  'expo-constants':{default:{expoConfig:{version:'1.0.0'},platform:{ios:{buildNumber:'4'}}}},
  'expo-location':{hasServicesEnabledAsync:async()=>true,
    getForegroundPermissionsAsync:async()=>({granted:true}),getBackgroundPermissionsAsync:async()=>({granted:false})},
  'expo-notifications':{getPermissionsAsync:async()=>({granted:true,ios:{status:2,allowsAlert:true,allowsSound:false}}),
    IosAuthorizationStatus:{PROVISIONAL:3}},
  'expo-modules-core':{requireOptionalNativeModule:()=>null},
  'expo-speech-recognition':{ExpoSpeechRecognitionModule:{
    getMicrophonePermissionsAsync:async()=>({granted:false,status:'denied'}),
    getSpeechRecognizerPermissionsAsync:async()=>{throw Error('secret');},
  }},
  '@/services/IOSNearby':{nearbyState:()=>({running:true,failed:true}),nearbyStopUnconfirmed:()=>false},
};
stubs['@/services/IOSLockProbe']=load('services/IOSLockProbe.ts',stubs);
const {inspectIOS}=load('services/IOSDiagnostics.ts',stubs);
(async()=>{
  const text=(await inspectIOS('sensitive-user')).join('\n');
  for(const label of ['build 4','Microfono · negato','Riconoscimento vocale · da verificare','assente in questa build',
    'Suono: no','Posizione in background · non confermata','ultimo invio non confermato'])assert.ok(text.includes(label),label);
  assert.doesNotMatch(text,/secret|sensitive-user/);
  stubs['react-native'].Platform.OS='android';
  assert.equal((await inspectIOS('owner')).length,0);
  const gates=['IOSCanonicalSOSGate','IOSWatchdogGate','IOSCountdown'];
  for(const file of gates)assert.match(fs.readFileSync('services/'+file+'.ts','utf8'),/const (?:pilot|[A-Z_0-9]+_ENABLED) = false;/);
  console.log('PASS R14 public invitation and diagnostics, fallback without native module, no PII, all pilot gates off');
})().catch(e=>{console.error(e);process.exitCode=1;});

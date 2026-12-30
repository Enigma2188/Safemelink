import Constants from 'expo-constants';
import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { lockStatus } from '@/services/IOSLockProbe';
import { nearbyState, nearbyStopUnconfirmed } from '@/services/IOSNearby';

async function read<T>(work:()=>Promise<T>,render:(value:T)=>string) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    return render(await Promise.race([
      work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error()),4500);}),
    ]));
  }catch{return 'da verificare';}
  finally{clearTimeout(timer);}
}
function permission(value:{granted:boolean;status:string}) {
  if(value.granted)return 'consentito';
  return value.status==='undetermined'?'da autorizzare':'negato · controlla Impostazioni';
}

// Passive checks only. Never return credentials, user ID, phrase, coordinates or native errors.
export async function inspectIOS(owner:string) {
  if(Platform.OS!=='ios')return [];
  const voice=async()=>(await import('expo-speech-recognition')).ExpoSpeechRecognitionModule;
  const [mic,speech,alerts,gps,fg,bg,lab]=await Promise.all([
    read(async()=>(await voice()).getMicrophonePermissionsAsync(),permission),
    read(async()=>(await voice()).getSpeechRecognizerPermissionsAsync(),permission),
    read(()=>Notifications.getPermissionsAsync(),lockStatus),
    read(()=>Location.hasServicesEnabledAsync(),on=>on?'attiva':'disattivata'),
    read(()=>Location.getForegroundPermissionsAsync(),p=>p.granted?'consentita · verifica Posizione precisa in Impostazioni':permission(p)),
    read(()=>Location.getBackgroundPermissionsAsync(),p=>p.granted?'sempre':'non confermata'),
    read(async()=>requireOptionalNativeModule<{listen?:unknown;wakeCountdown?:unknown;trustedMessage?:unknown}>('SMLVoiceLab'),
      api=>!api?'assente in questa build':typeof api.listen==='function'&&typeof api.wakeCountdown==='function'
        ?'modulo presente · verifica ascolto con una prova. Messaggi '+(typeof api.trustedMessage==='function'?'presente':'da verificare'):'solo prova locale'),
  ]);
  const state=owner?nearbyState(owner):null;
  const nearby=nearbyStopUnconfirmed()?'arresto non confermato':
    !state?'prova spenta':!state.running?'avvio':state.failed?'ultimo invio non confermato':
    !state.last?'in attesa di un primo invio':'ultimo riscontro '+new Date(state.last).toLocaleTimeString('it-IT');
  return [
    'SafeMeLink '+(Constants.expoConfig?.version??'–')+' · build '+(Constants.platform?.ios?.buildNumber??'da verificare')+
      ' · iOS '+Platform.Version,
    'Microfono · '+mic, 'Riconoscimento vocale · '+speech, 'Laboratorio vocale · '+lab,
    'Notifiche · '+alerts,'Localizzazione · '+gps,'Posizione in uso · '+fg,
    'Posizione in background · '+bg,'GPS vicini · '+nearby,
  ];
}

import { useRouter } from 'expo-router';
import { IOSPilotControl, pilotEnvironment } from '@/services/IOSPilotControl';
import { parseWatchdogNotification } from '@/services/IOSWatchdogContract';
import * as Notifications from 'expo-notifications';
import { useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';
import { useAuth } from '@/backend/auth/AuthProvider';
import { IOSLocalCheck, localTap } from '@/services/IOSLocalCheck';

// Only handle our device-local reminder. Don't clear a newer SOS response.
export function IOSReminderResponse() {
  const {session,isInitializing}=useAuth();
  const owner=session?.user.id;
  const response=Notifications.useLastNotificationResponse();
  const router=useRouter();
  const pilotTap=useRef('');
  useEffect(()=>{
    const request=response?.notification.request;
    if(!pilotEnvironment()||!owner||isInitializing||!request||request.content.data?.type!=='safety_check_due'||
      !parseWatchdogNotification(request.content.data)||response?.actionIdentifier!==Notifications.DEFAULT_ACTION_IDENTIFIER)return;
    let live=true;
    const open=async()=>{
      if(AppState.currentState!=='active'||pilotTap.current===request.identifier)return;
      const marker=await IOSPilotControl.pending(owner).catch(()=>null);
      if(!marker||!live||AppState.currentState!=='active'||pilotTap.current===request.identifier)return;
      pilotTap.current=request.identifier;
      // Navigation only. Never accept or cancel a session from notification data.
      router.dismissTo('/(tabs)');
    };
    void open();
    const sub=AppState.addEventListener('change',()=>void open());
    return ()=>{live=false;sub.remove();};
  },[response,owner,isInitializing,router]);
  const handled=useRef('');
  useEffect(()=>{
    const request=response?.notification.request;
    if (!owner || isInitializing || !request || request.content.data?.type!=='safety_check' ||
        request.content.data.localReminder!==true ||
        response?.actionIdentifier!==Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    let live=true;
    const show=async()=>{
      if (!live || AppState.currentState!=='active' || handled.current===request.identifier) return;
      const item=await IOSLocalCheck.inspect(owner).catch(()=>null);
      if (!item || !live || AppState.currentState!=='active' || handled.current===request.identifier ||
          !localTap(item,request.identifier,Date.now())) return;
      handled.current=request.identifier;
      if(item.simulation&&Date.now()>=item.due+30000){
        Alert.alert('Prova terminata','Nessuna conferma in tempo. Nessun SOS inviato. Verifica sulla Home.');
        return;
      }
      const repeat=(item.step??1)<(item.rounds??1);
      Alert.alert(item.kind==='goHome'?'Sei a casa?':'Stai bene?',
        repeat?'Confermando programmi il prossimo controllo. Nessun SOS automatico.':'Confermando chiudi il promemoria locale. Nessun SOS automatico.',[
          {text:'Chiudi finestra',style:'cancel'},
          {text:item.kind==='goHome'?'Sono a casa':'Sto bene',onPress:()=>{
            if (!live) return;
            const operation=repeat||item.simulation
              ? IOSLocalCheck.confirm(owner,item.id,()=>live && AppState.currentState==='active').then(()=>true)
              : IOSLocalCheck.cancel(owner,item.id);
            void operation.then(ok=>{
              if (!ok && live) Alert.alert('Promemoria cambiato','Controlla la scadenza in Home.');
            }).catch(()=>{if(live)Alert.alert('Chiusura non confermata','Riprova dalla Home.');});
          }},
        ]);
    };
    void show();
    const sub=AppState.addEventListener('change',state=>{if(state==='active')void show();});
    return ()=>{live=false;sub.remove();};
  },[owner,response,isInitializing]);
  return null;
}

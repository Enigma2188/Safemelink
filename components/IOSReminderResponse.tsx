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
      Alert.alert(item.kind==='goHome'?'Sei a casa?':'Stai bene?',
        'Confermando chiudi il promemoria locale. Nessun SOS automatico.',[
          {text:'Chiudi finestra',style:'cancel'},
          {text:item.kind==='goHome'?'Sono a casa':'Sto bene',onPress:()=>{
            if (!live) return;
            void IOSLocalCheck.cancel(owner,item.id).then(ok=>{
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

import { lockStatus } from '@/services/IOSLockProbe';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { liveTrackingStatus, SOSLiveLocationService } from '@/services/SOSLiveLocationService';

export function IOSLiveStatus({owner,id}:{owner:string;id:string}) {
  const snapshot=useSyncExternalStore(liveTrackingStatus.subscribe,liveTrackingStatus.get);
  const [now,setNow]=useState(Date.now);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let t:ReturnType<typeof setInterval>;
    const resume=()=>{
      clearInterval(t);
      if(AppState.currentState==='active'){
        setNow(Date.now());
        t=setInterval(()=>setNow(Date.now()),5000);
      }
    };
    resume();
    const sub=AppState.addEventListener('change',resume);
    return ()=>{sub.remove();clearInterval(t);};
  },[]);
  const current=snapshot?.userId===owner && snapshot.sosId===id ? snapshot : null;
  const age=(ms:number)=>Math.max(0,Math.floor((now-ms)/1000));
  const stale=!current?.lastAckAt || age(current.lastAckAt)>90 || current.uploadFailed;
  return <View style={s.box}>
    <Text style={s.head}>GPS live · {current ? ({
      starting:'Avvio',foreground:'Solo app aperta',background:'Sessione in background',
      permission:'Permesso mancante',unavailable:'Non disponibile',
    })[current.mode]:'In attesa'}</Text>
    <Text style={s.text}>{current?.lastFixAt?'Ultimo rilevamento '+age(current.lastFixAt)+' s fa':'In attesa di una posizione valida'}</Text>
    <Text style={stale?s.warn:s.text}>{current?.lastAckAt?'Ultima conferma del server '+age(current.lastAckAt)+' s fa':'Invio posizione non confermato'}</Text>
    {stale && <Text style={s.warn}>La posizione vista dai destinatari potrebbe essere assente o superata.</Text>}
    {stale && <Pressable accessibilityRole="button" disabled={pending} onPress={()=>{
      setPending(true);setError(false);
      void SOSLiveLocationService.restore(owner,id,true).catch(()=>setError(true)).finally(()=>setPending(false));
    }}><Text style={s.link}>{pending?'Verifica…':'Ricontrolla sessione GPS'}</Text></Pressable>}
    {error&&<Text style={s.warn}>Verifica non riuscita. Controlla rete e permessi.</Text>}
  </View>;
}

export function IOSPermissions(){
  const [summary,setSummary]=useState('Controllo permessi…');
  useEffect(()=>{
    let request=0;
    async function check(){
      const n=++request;
      try{
        const [notification,fg,bg,gps]=await Promise.all([Notifications.getPermissionsAsync(),
          Location.getForegroundPermissionsAsync(),Location.getBackgroundPermissionsAsync(),Location.hasServicesEnabledAsync()]);
        if(n===request)setSummary([
          lockStatus(notification),
          'Posizione '+(!gps?'disattivata':!fg.granted?'negata':bg.granted?'sempre':'in uso'),
          'Per gli SOS verifica Posizione precisa nelle impostazioni'
        ].join('   ·   '));
      }catch{if(n===request)setSummary('Permessi da verificare nelle Impostazioni.');}
    }
    void check();
    const sub=AppState.addEventListener('change',state=>{if(state==='active')void check();});
    return ()=>{request++;sub.remove();};
  },[]);
  return <View style={s.box}>
    <Text style={s.head}>Permessi iPhone</Text><Text style={s.text}>{summary}</Text>
    <Text style={s.text}>I permessi non confermano la consegna degli avvisi. Verifica anche Full immersion.</Text>
    <Pressable accessibilityRole="button" onPress={()=>void Linking.openSettings().catch(()=>setSummary('Apri Impostazioni → SafeMeLink.'))}><Text style={s.link}>Apri impostazioni iPhone</Text></Pressable>
  </View>;
}
const s=StyleSheet.create({box:{backgroundColor:'#10243C',padding:14,gap:6,borderRadius:16,width:'100%'},
  head:{fontSize:16,fontWeight:'700',color:'white'},text:{color:'#D2E7FF',lineHeight:20},warn:{color:'#FFD09A'},
  link:{fontWeight:'700',color:'#82EEE0',paddingVertical:12}});

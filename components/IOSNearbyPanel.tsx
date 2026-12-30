import {useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Alert,Pressable,Text,View} from 'react-native';
import {nearbyMessage,nearbyState,nearbyStore,nearbyStopUnconfirmed,startNearby,stopNearby} from '@/services/IOSNearby';

export function IOSNearbyPanel({owner}:{owner:string}){
  useSyncExternalStore(nearbyStore.subscribe,nearbyStore.get);
  const state=nearbyState(owner);
  const [minutes,setMinutes]=useState(60);
  const [message,notice]=useState('');
  const live=useRef(false);
  const action=useRef(0);
  useLayoutEffect(()=>{
    live.current=true;
    return ()=>{live.current=false;};
  },[owner]);
  const change=async(on:boolean)=>{
    if(!live.current)return;
    const id=++action.current;
    notice('');
    try{await (on?startNearby(owner,minutes):stopNearby());}
    catch{
      if(live.current && id===action.current)notice(on?'Avvio non confermato. Verifica Posizione → Sempre e riprova.':'Arresto GPS non confermato. Verifica i permessi di iPhone.');
    }
  };
  const problem=message || nearbyMessage(owner);
  const stopping=!!state || nearbyStopUnconfirmed();
  return <View style={{padding:14,backgroundColor:'#10243C',borderRadius:16,gap:8}}>
    <Text style={{color:'white',fontWeight:'700'}}>Posizione per i vicini · Beta iPhone</Text>
    <Text style={{color:'#D2E7FF'}}>{state?.running?'Prova GPS fino alle '+new Date(state.until).toLocaleTimeString()+
      (state.last?' · Ultima posizione confermata delle '+new Date(state.last).toLocaleTimeString():' · In attesa della prima conferma in background.'):state?'Avvio in corso…':nearbyStopUnconfirmed()?'Stato GPS da verificare.':'Solo con app aperta.'}</Text>
    <Text style={{color:'#D2E7FF'}}>Puoi cambiare schermata. iOS può sospendere gli aggiornamenti. Fermare il GPS lascia attiva la rete.</Text>
    {state?.failed&&<Text style={{color:'#FFD09A'}}>Ultimo invio non confermato. Verifica connessione e posizione.</Text>}
    {!!problem&&<Text style={{color:'#FFD09A'}}>{problem}</Text>}
    {!stopping&&<View style={{flexDirection:'row',flexWrap:'wrap',gap:10}}>
      {[30,60,120].map(n=><Pressable accessibilityRole="button" accessibilityState={{selected:n===minutes}} key={n}
        onPress={()=>setMinutes(n)} style={{backgroundColor:n===minutes?'#107677':'#233B56',padding:12,borderRadius:12}}>
        <Text style={{color:'white'}}>{n===minutes?'✓ ':''}{n} min</Text></Pressable>)}
    </View>}
    <Pressable accessibilityRole="button" style={{paddingVertical:12}} onPress={()=>stopping?void change(false):Alert.alert('Aggiornare la posizione per '+minutes+' minuti?',
      'Con il permesso Sempre, SafeMeLink può inviare la posizione al server per gli SOS dei vicini, anche cambiando schermata o bloccando l’iPhone. Può consumare batteria. Ferma la prova qui o attiva Non disturbare per i vicini.',
      [{text:'Annulla',style:'cancel'},{text:'Avvia prova',onPress:()=>void change(true)}])}>
      <Text style={{color:'#82EEE0',fontWeight:'700'}}>{stopping?'Ferma GPS in background':'Avvia GPS in background · '+minutes+' min'}</Text>
    </Pressable>
  </View>;
}

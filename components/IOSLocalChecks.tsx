import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { IOSLocalCheck, type CheckKind } from '@/services/IOSLocalCheck';
import type { GoHomeTransportMode } from '@/storage/GoHomeStorage';

type Props = {
  userId:string; panel:CheckKind|'home'; blocked:boolean; homeSaved:boolean;
  transport:GoHomeTransportMode; setTransport:(m:GoHomeTransportMode)=>void;
  configureHome:()=>void; estimate:()=>Promise<number>; home:()=>void; sos:()=>void;
};
type Current = Awaited<ReturnType<typeof IOSLocalCheck.inspect>>;
export function IOSLocalChecks(p:Props) {
  const [check,setCheck]=useState<Current>(null);
  const [minutes,setMinutes]=useState(15);
  const [now,setNow]=useState(Date.now);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [issue,setIssue]=useState('');
  const generation=useRef(0);
  const flight=useRef(false);
  const {userId,panel,blocked}=p;
  const refresh=useCallback(()=>{
    const g=generation.current;
    void IOSLocalCheck.inspect(userId).then(value=>{
      if(g===generation.current){setCheck(value);setNow(Date.now());setIssue('');}
    }).catch(()=>{if(g===generation.current)setIssue('Stato del promemoria non verificato.');});
  },[userId]);
  useLayoutEffect(()=>{
    const current=++generation.current;
    setNotice('');setBusy(false);flight.current=false;
    setMinutes(15);
    refresh();
    return ()=>{generation.current=current+1;};
  },[panel,blocked,refresh]);
  useEffect(()=>{
    const state=AppState.addEventListener('change',s=>{if(s==='active')refresh();});
    const received=Notifications.addNotificationReceivedListener(n=>{
      if(n.request.content.data.localReminder)refresh();
    });
    return ()=>{state.remove();received.remove();};
  },[refresh]);
  useEffect(()=>{
    if(!check)return;
    const t=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(t);
  },[check]);
  const act=async(kind:'start'|'estimate'|'cancel')=>{
    if(flight.current || blocked)return;
    const g=generation.current;
    const valid=()=>g===generation.current;
    flight.current=true;setBusy(true);setNotice('');
    try {
      if(kind==='estimate'){
        const value=await p.estimate();
        if(valid()){
          if(!Number.isFinite(value)||value<1||value>720)throw new Error('estimate');
          setMinutes(Math.ceil(value));
          setNotice('Stima in linea d’aria. Adegua il tempo a percorso e traffico, poi avvia.');
        }
      } else if(kind==='cancel' && check) {
        await IOSLocalCheck.cancel(userId,check.id);
        if(valid())setNotice('Promemoria concluso.');
      } else if(kind==='start' && panel!=='home') {
        await IOSLocalCheck.start(userId,panel,minutes,valid);
      }
    } catch(e) {
      if(valid())setNotice(e instanceof Error && e.message==='preference' ? 'Abilita gli avvisi di sicurezza in SafeMeLink.' :
        kind==='estimate'?'Stima non disponibile. Controlla Casa e GPS oppure imposta il tempo manualmente.':
        'Operazione non confermata. Controlla le notifiche e riprova.');
    } finally {
      if(valid()){flight.current=false;setBusy(false);refresh();}
    }
  };
  if(blocked || (panel==='home'&&!check&&!issue))return null;
  const left=check?Math.max(0,Math.ceil((check.due-now)/1000)):0;
  const button=(label:string,callback:()=>void,selected=false)=>
    <Pressable key={label} accessibilityRole="button" disabled={busy} onPress={callback} style={[s.button,selected&&s.highlight]}><Text style={s.label}>{label}</Text></Pressable>;
  return <View style={s.box}>
    <Text style={s.title}>{(check?.kind??panel)==='goHome'?'Torno a casa':'Checkpoint'} · Promemoria</Text>
    <Text style={s.text}>Avviso solo su questo iPhone. Se non rispondi, nessun SOS parte in automatico. Le notifiche possono essere silenziate o ritardate.</Text>
    {issue ? <><Text style={s.warning}>{issue}</Text>{button('Riprova',refresh)}</> : check ? <>
      <Text style={s.title}>{left ? Math.floor(left/60)+' min '+left%60+' s' : 'Stai bene?'}</Text>
      {!left ? <Text style={s.warning}>Tempo scaduto. Consegna della notifica non verificata.</Text> : !check.scheduled && <Text style={s.warning}>Avviso non confermato da iOS. Annulla e riprogramma.</Text>}
      {button(check.kind==='goHome'?'Sono a casa':'Sto bene',()=>void act('cancel'),true)}
      {button('Annulla promemoria',()=>void act('cancel'))}
    </> : panel!=='home' && <>
      {panel==='goHome'&&<>
        {button(p.homeSaved?'Aggiorna posizione Casa':'Imposta Casa qui',p.configureHome)}
        <View style={s.row}>{(['walking','cycling','driving'] as const).map((mode,i)=>
          button(['A piedi','In bici','In auto'][i],()=>{p.setTransport(mode);setNotice('Ricalcola la stima dopo il cambio di mezzo.');},mode===p.transport))}</View>
        {p.homeSaved && button('Stima durata con GPS',()=>void act('estimate'))}
      </>}
      <Text style={s.title}>{minutes} min</Text>
      <View style={s.row}>{[-5,-1,1,5,30].map(delta=>button((delta>0?'+':'')+delta,()=>setMinutes(v=>Math.max(1,Math.min(720,v+delta)))))}</View>
      {button('Avvia promemoria',()=>void act('start'),true)}
    </>}
    {!!notice&&<Text style={s.text}>{notice}</Text>}
    {busy&&<Text style={s.text}>Verifica in corso…</Text>}
    {panel!=='home'&&<>
      <Pressable accessibilityRole="button" onPress={p.sos} style={s.sos}><Text style={s.label}>Avvia conto alla rovescia SOS</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={p.home} style={s.button}><Text style={s.label}>Torna alla Home</Text></Pressable>
      {button('Impostazioni iPhone',()=>void Linking.openSettings().catch(()=>setNotice('Apri Impostazioni su iPhone.')))}
    </>}
  </View>;
}
const s=StyleSheet.create({
  box:{width:'100%',backgroundColor:'#10243C',padding:16,borderRadius:22,gap:10},
  title:{fontSize:20,fontWeight:'800',color:'#FFFFFF'},text:{fontSize:15,lineHeight:21,color:'#CFE4F6'},
  warning:{color:'#FFCA88'},row:{flexDirection:'row',flexWrap:'wrap',gap:6},
  button:{padding:13,borderRadius:12,backgroundColor:'#233E59'},highlight:{backgroundColor:'#0D726F'},
  label:{textAlign:'center',color:'white',fontWeight:'700'},sos:{backgroundColor:'#AB193B',borderRadius:12,padding:15},
});

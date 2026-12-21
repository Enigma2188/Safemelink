import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { IOSLocalCheck, followUpDelay, type CheckKind } from '@/services/IOSLocalCheck';
import type { GoHomeTransportMode } from '@/storage/GoHomeStorage';

type Props = {
  userId:string; panel:CheckKind|'home'; blocked:boolean; homeSaved:boolean;
  transport:GoHomeTransportMode; setTransport:(m:GoHomeTransportMode)=>void;
  configureHome:()=>void; estimate:(mode:GoHomeTransportMode)=>Promise<number>; home:()=>void; sos:()=>void;
};
type Current = Awaited<ReturnType<typeof IOSLocalCheck.inspect>>;
export function IOSLocalChecks(p:Props) {
  const [check,setCheck]=useState<Current>(null);
  const [followUp,setFollowUp]=useState(false);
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
    setMinutes(15);setFollowUp(false);
    refresh();
    return ()=>{generation.current=current+1;};
  },[panel,blocked,refresh]);
  useEffect(()=>{
    const off=IOSLocalCheck.subscribe(refresh);
    const state=AppState.addEventListener('change',s=>{if(s==='active')refresh();});
    const received=Notifications.addNotificationReceivedListener(n=>{
      if(n.request.content.data?.localReminder)refresh();
    });
    return ()=>{off();state.remove();received.remove();};
  },[refresh]);
  const due=check?.due;
  useEffect(()=>{
    if(!due || blocked)return;
    let timer: ReturnType<typeof setTimeout>;
    const tick=()=>{
      clearTimeout(timer);
      if(AppState.currentState!=='active')return;
      const at=Date.now();
      setNow(at);
      // Avoid a one-second render loop for hours or after expiry.
      const left=due-at;
      if(left>0)timer=setTimeout(tick,Math.min(left,left>60000?10000:1000));
      else if(check?.followUp && left+followUpDelay>0)timer=setTimeout(tick,left+followUpDelay);
    };
    tick();
    const sub=AppState.addEventListener('change',tick);
    return ()=>{clearTimeout(timer);sub.remove();};
  },[due,blocked,check?.followUp]);
  const act=async(kind:'start'|'estimate'|'cancel'|'extend',extra=0)=>{
    if(flight.current || blocked)return;
    const g=generation.current;
    const valid=()=>g===generation.current;
    flight.current=true;setBusy(true);setNotice('');
    try {
      if(kind==='estimate'){
        const value=await p.estimate(check?.travel??p.transport);
        if(valid()){
          if(!Number.isFinite(value)||value<1||value>720)throw new Error('estimate');
          if(check) {
            const margin=Math.floor((check.due-Date.now())/60000)-Math.ceil(value);
            setNotice('Stima in linea d’aria · '+Math.ceil(value)+' min. '+
              (margin<0?'Potrebbero mancare '+(-margin)+' min. Aggiungi tempo se serve.':'Verifica percorso e traffico.')+
              ' La scadenza resta invariata.');
            return;
          }
          setMinutes(Math.ceil(value));
          setNotice('Stima in linea d’aria. Adegua il tempo a percorso e traffico, poi avvia.');
        }
      } else if(kind==='cancel' && check) {
        const done=await IOSLocalCheck.cancel(userId,check.id);
        if(valid())setNotice(done?'Promemoria concluso.':'Scadenza cambiata. Verifica lo stato.');
      } else if(kind==='extend' && check) {
        await IOSLocalCheck.extend(userId,check.id,extra,valid);
        if(valid())setNotice('Tempo aggiunto. Controlla la nuova scadenza.');
      } else if(kind==='start' && panel!=='home') {
        await IOSLocalCheck.start(userId,panel,minutes,valid,{followUp,travel:p.transport});
      }
    } catch(e) {
      if(valid())setNotice(e instanceof Error && e.message==='preference' ? 'Abilita gli avvisi di sicurezza in SafeMeLink.' :
        e instanceof Error && e.message==='limit'?'La scadenza non può superare 12 ore da ora.':
        kind==='estimate'?'Stima non disponibile. Controlla Casa e GPS oppure imposta il tempo manualmente.':
        'Operazione non confermata. Controlla le notifiche e riprova.');
    } finally {
      if(valid()){flight.current=false;setBusy(false);refresh();}
    }
  };
  if(blocked || (panel==='home'&&!check&&!issue))return null;
  const left=check?Math.max(0,Math.ceil((check.due-now)/1000)):0;
  const clock=(time:number)=>new Date(time).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const button=(label:string,callback:()=>void,selected=false)=>
    <Pressable key={label} accessibilityRole="button" disabled={busy} onPress={callback} style={[s.button,selected&&s.highlight]}><Text style={s.label}>{label}</Text></Pressable>;
  return <View style={s.box}>
    <Text style={s.title}>{(check?.kind??panel)==='goHome'?'Torno a casa':'Checkpoint'} · Promemoria</Text>
    <Text style={s.text}>Avviso solo su questo iPhone. Se non rispondi, nessun SOS parte in automatico. Le notifiche possono essere silenziate o ritardate.</Text>
    {issue ? <><Text style={s.warning}>{issue}</Text>{button('Riprova',refresh)}</> : check ? <>
      <Text style={s.title}>{left>60?'Circa '+Math.ceil(left/60)+' min':left?left+' s':check.kind==='goHome'?'Sei a casa?':'Stai bene?'}</Text>
      <Text style={s.text}>Scadenza alle {clock(check.due)}</Text>
      {check.followUp && <Text style={s.text}>{now>=check.due+followUpDelay?'Secondo avviso scaduto.':check.secondScheduled?'Secondo avviso alle '+clock(check.due+followUpDelay):'Secondo avviso non confermato.'}</Text>}
      {(check.locked===false || check.sound===false) && <Text style={s.warning}>Controlla Schermata di blocco e Suoni nelle impostazioni di iPhone.</Text>}
      {!left ? <Text style={s.warning}>Tempo scaduto. Consegna della notifica non verificata.</Text> : !check.scheduled && <Text style={s.warning}>Avviso non confermato da iOS. Annulla e riprogramma.</Text>}
      {button(check.kind==='goHome'?'Sono a casa':'Sto bene',()=>void act('cancel'),true)}
      <View style={s.row}>{[5,15].map(delta=>button('+'+delta+' min',()=>void act('extend',delta)))}</View>
      {check.kind==='goHome' && p.homeSaved && button('Ricalcola tempo con GPS',()=>void act('estimate'))}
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
      <Pressable accessibilityRole="switch" accessibilityState={{checked:followUp}} disabled={busy}
        style={[s.button,followUp && s.highlight]} onPress={()=>setFollowUp(v=>!v)}>
        <Text style={s.label}>Secondo avviso dopo 2 min · {followUp?'Sì':'No'}</Text>
      </Pressable>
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

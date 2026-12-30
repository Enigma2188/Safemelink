import {IOSPilotControl,pilotEnvironment,type PilotState} from '@/services/IOSPilotControl';
import {isWatchdogActive,watchdogPresentation,type IOSWatchdogConfig,type IOSWatchdogSession} from '@/services/IOSWatchdogContract';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { IOSLocalCheck, localPhase, followUpDelay, type CheckKind } from '@/services/IOSLocalCheck';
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
  const [rounds,setRounds]=useState(1);
  const [interval,setIntervalMinutes]=useState(15);
  const [simulation,setSimulation]=useState(false);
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
    setMinutes(15);setFollowUp(false);setRounds(1);setIntervalMinutes(15);setSimulation(false);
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
      else if(check?.simulation && left+30000>0)timer=setTimeout(tick,Math.min(1000,left+30000));
      else if(check?.followUp && left+followUpDelay>0)timer=setTimeout(tick,left+followUpDelay);
    };
    tick();
    const sub=AppState.addEventListener('change',tick);
    return ()=>{clearTimeout(timer);sub.remove();};
  },[due,blocked,check?.followUp,check?.simulation]);
  const [pilot,setPilot]=useState<PilotState|null>(null);
  const [uncertain,setUncertain]=useState(false);
  const [pilotNote,setPilotNote]=useState('');
  const [tick,setTick]=useState(Date.now);
  const remote=pilot?.session;
  const running=!!remote && isWatchdogActive(remote);
  const serverNow=pilot?pilot.serverAt+Math.max(0,tick-pilot.received):tick;
  const phaseRemote=remote?watchdogPresentation(remote,serverNow):null;
  const request=useCallback(async(op:'status'|'start'|'confirm'|'cancel',config?:IOSWatchdogConfig,target?:IOSWatchdogSession)=>{
    if(blocked||flight.current||AppState.currentState!=='active')return;
    const g=generation.current;
    const valid=()=>g===generation.current;
    flight.current=true;setBusy(true);setPilotNote('');
    try{
      const response=await IOSPilotControl.run(userId,op,valid,config,target);
      if(valid()){
        setPilot(response);setTick(Date.now());setUncertain(false);
        if(!response.ready)setPilotNote('Servizio di prova non confermato. Nessuna garanzia di invio.');
      }
    }catch(e){
      if(valid()){
        const pending=await IOSPilotControl.pending(userId).catch(()=>'unknown');
        if(!valid())return;
        setUncertain(!!pending);
        // Keep controls for an existing session, but invalidate stale launch permission.
        setPilot(previous=>previous?{...previous,ready:false,ticket:null}:null);
        setPilotNote(pending?'Esito incerto. La sessione potrebbe essere attiva. Riconnettiti e verifica lo stato.':
          e instanceof Error&&e.message==='missing_control'?'Controllo server non disponibile. I promemoria locali non inviano SOS.':
          e instanceof Error&&e.message==='permission'?'Controlla notifiche, schermata di blocco e avvisi di sicurezza.':'Prova non disponibile. Verifica rete e abilitazione con il team.');
      }
    }finally{
      if(valid()){flight.current=false;setBusy(false);}
    }
  },[userId,blocked]);
  useEffect(()=>{
    if(blocked||!pilotEnvironment())return;
    let live=true;
    const resume=()=>{
      void IOSPilotControl.pending(userId).then(value=>{
        if(live&&value){setUncertain(true);void request('status');}
      }).catch(()=>{if(live)setUncertain(true);});
    };
    resume();
    const sub=AppState.addEventListener('change',state=>{if(state==='active')resume();});
    const notify=Notifications.addNotificationReceivedListener(n=>{
      if(n.request.content.data?.type==='safety_check_due')resume();
    });
    return ()=>{live=false;sub.remove();notify.remove();};
  },[blocked,panel,userId,request]);
  useEffect(()=>{
    if(!running||blocked)return;
    const timer=setInterval(()=>setTick(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[running,blocked]);
  useEffect(()=>{
    if(!running||blocked||uncertain||phaseRemote==='confirmation')return;
    if(phaseRemote==='waiting'&&remote&&pilot&&Date.parse(remote.next_check_at)-pilot.serverAt<15000)return;
    const timer=setTimeout(()=>void request('status'),phaseRemote==='waiting'?12000:5000);
    return ()=>clearTimeout(timer);
  },[running,blocked,uncertain,phaseRemote,request,remote,pilot]);
  const armPilot=()=>{
    if(panel==='home'||busy||blocked||check||uncertain||!pilot?.ready)return;
    if(Date.now()<pilot.received||Date.now()-pilot.received>=15000){
      setPilotNote('Verifica di nuovo l’accesso prima di avviare.');
      setPilot({...pilot,ready:false,ticket:null});
      return;
    }
    const g=generation.current;
    const home=panel==='goHome';
    const config:IOSWatchdogConfig={mode:home?'HOME_RETURN':'CHECKPOINT',durationMinutes:minutes,
      repeatTotal:home?1:rounds,repeatIntervalMinutes:home||rounds===1?minutes:interval};
    Alert.alert('Avviare la prova con invio?',(home?'Torno a casa':'Checkpoint')+' tra '+minutes+' min. '+
      (config.repeatTotal>1?config.repeatTotal+' controlli, poi ogni '+interval+' min. ':'')+
      'Se non confermi entro 30 secondi dalla scadenza, il server può creare un SOS e inviare un avviso ai contatti di prova. Per fermarlo serve conferma dal server. Non usare per emergenze.',
      [{text:'Indietro',style:'cancel'},{text:'Avvia prova server',onPress:()=>{
        if(g===generation.current)void request('start',config);
      }}]);
  };
  const act=async(kind:'start'|'confirm'|'estimate'|'cancel'|'extend',extra=0)=>{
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
      } else if(kind==='confirm' && check) {
        const next=await IOSLocalCheck.confirm(userId,check.id,valid);
        if(valid())setNotice(next?'Conferma registrata. Prossimo controllo programmato.':'Controlli conclusi.');
      } else if(kind==='cancel' && check) {
        const done=await IOSLocalCheck.cancel(userId,check.id);
        if(valid())setNotice(done?'Promemoria concluso.':'Scadenza cambiata. Verifica lo stato.');
      } else if(kind==='extend' && check) {
        await IOSLocalCheck.extend(userId,check.id,extra,valid);
        if(valid())setNotice('Tempo aggiunto. Controlla la nuova scadenza.');
      } else if(kind==='start' && panel!=='home') {
        if(pilotEnvironment()&&await IOSPilotControl.pending(userId))throw Error('pending');
        await IOSLocalCheck.start(userId,panel,minutes,valid,{followUp:followUp&&!simulation,simulation,rounds:panel==='checkpoint'?rounds:1,interval,travel:p.transport});
      }
    } catch(e) {
      if(valid())setNotice(e instanceof Error && e.message==='preference' ? 'Abilita gli avvisi di sicurezza in SafeMeLink.' :
        e instanceof Error && e.message==='outside'?'Tempo di conferma scaduto. Verifica l’esito.':
        e instanceof Error && e.message==='limit'?'La scadenza non può superare 12 ore da ora.':
        kind==='estimate'?'Stima non disponibile. Controlla Casa e GPS oppure imposta il tempo manualmente.':
        'Operazione non confermata. Controlla le notifiche e riprova.');
    } finally {
      if(valid()){flight.current=false;setBusy(false);refresh();}
    }
  };
  if(blocked || (panel==='home'&&!check&&!issue&&!running&&!uncertain&&!pilot?.session))return null;
  const left=check?Math.max(0,Math.ceil((check.due-now)/1000)):0;
  const phase=check?localPhase(check,now):'waiting';
  const clock=(time:number)=>new Date(time).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const button=(label:string,callback:()=>void,selected=false)=>
    <Pressable key={label} accessibilityRole="button" disabled={busy} onPress={callback} style={[s.button,selected&&s.highlight]}><Text style={s.label}>{label}</Text></Pressable>;
  return <View style={s.box}>
    {!running&&!uncertain&&(panel!=='home'||!!check||!!issue)&&<>
    <Text style={s.title}>{(check?.kind??panel)==='goHome'?'Torno a casa':'Checkpoint'} · Promemoria</Text>
    <Text style={s.text}>Avviso solo su questo iPhone. Se non rispondi, nessun SOS parte in automatico. Le notifiche possono essere silenziate o ritardate.</Text>
    {issue ? <><Text style={s.warning}>{issue}</Text>{button('Riprova',refresh)}</> : check ? <>
      {(check.rounds??1)>1&&<Text style={s.text}>Controllo {check.step} di {check.rounds} · dopo ogni conferma riparte tra {check.interval} min</Text>}
      {check.simulation&&<Text style={s.warning}>{phase==='missed'?'Mancata conferma entro 30 s. SOS simulato, nessun invio.':phase==='due'?'Prova · conferma entro '+Math.ceil((check.due+30000-now)/1000)+' s':'Prova locale · 30 secondi per rispondere alla scadenza.'}</Text>}
      {check.simulation&&phase!=='missed'&&!check.secondScheduled&&<Text style={s.warning}>Avviso di fine prova non confermato da iOS.</Text>}
      <Text style={s.title}>{phase==='missed'?'Prova terminata':left>60?'Circa '+Math.ceil(left/60)+' min':left?left+' s':check.kind==='goHome'?'Sei a casa?':'Stai bene?'}</Text>
      <Text style={s.text}>Scadenza alle {clock(check.due)}</Text>
      {left>0 && check.scheduled && <Text style={s.text}>Promemoria presente nella coda di iOS. Consegna da verificare.</Text>}
      {button('Ricontrolla avvisi e permessi',refresh)}
      {check.followUp && <Text style={s.text}>{now>=check.due+followUpDelay?'Secondo avviso scaduto.':check.secondScheduled?'Secondo avviso alle '+clock(check.due+followUpDelay):'Secondo avviso non confermato.'}</Text>}
      {(check.locked===false || check.sound===false) && <Text style={s.warning}>Controlla Schermata di blocco e Suoni nelle impostazioni di iPhone.</Text>}
      {!left ? <Text style={s.warning}>Tempo scaduto. Consegna della notifica non verificata.</Text> : !check.scheduled && <Text style={s.warning}>Avviso non confermato da iOS. Annulla e riprogramma.</Text>}
      {phase==='due'&&button(check.kind==='goHome'?'Sono a casa':'Sto bene',()=>void act('confirm'),true)}
      {phase==='waiting'&&check.kind==='goHome'&&button('Sono già a casa · termina',()=>void act('cancel'),true)}
      {(!check.simulation||left>0)&&<View style={s.row}>{[5,10,15].map(delta=>button('+'+delta+' min',()=>void act('extend',delta)))}</View>}
      {check.kind==='goHome' && p.homeSaved && button('Ricalcola tempo con GPS',()=>void act('estimate'))}
      {button(phase==='missed'?'Chiudi prova':'Annulla tutti i controlli',()=>void act('cancel'))}
    </> : panel!=='home' && <>
      {panel==='goHome'&&<>
        {button(p.homeSaved?'Aggiorna posizione Casa':'Imposta Casa qui',p.configureHome)}
        <View style={s.row}>{(['walking','cycling','driving'] as const).map((mode,i)=>
          button(['A piedi','In bici','In auto'][i],()=>{p.setTransport(mode);setNotice('Ricalcola la stima dopo il cambio di mezzo.');},mode===p.transport))}</View>
        {p.homeSaved && button('Stima durata con GPS',()=>void act('estimate'))}
      </>}
      <Text style={s.title}>{minutes} min</Text>
      <View style={s.row}>{[-5,-1,1,5,30].map(delta=>button((delta>0?'+':'')+delta,()=>setMinutes(v=>Math.max(1,Math.min(720,v+delta)))))}</View>
      {panel==='checkpoint'&&<>
        <Text style={s.text}>Controlli totali · {rounds}</Text>
        <View style={s.row}>{button('−1 controllo',()=>setRounds(v=>Math.max(1,v-1)))}{button('+1 controllo',()=>setRounds(v=>Math.min(10,v+1)))}</View>
        {rounds>1&&<>
          <Text style={s.text}>Dopo ogni conferma attendi {interval} min per il controllo successivo.</Text>
          <View style={s.row}>{[-15,-1,1,15].map(d=>button((d>0?'+':'')+d+' min',()=>setIntervalMinutes(v=>Math.max(1,Math.min(720,v+d)))))}</View>
        </>}
      </>}
      {button(simulation?'Prova mancata risposta · attiva':'Prova mancata risposta · 30 s',()=>setSimulation(v=>!v),simulation)}
      {simulation?<Text style={s.warning}>Conferma entro 30 secondi dalla scadenza. Senza risposta vedrai un SOS simulato. Nessun contatto verrà avvisato.</Text>:<Pressable accessibilityRole="switch" accessibilityState={{checked:followUp}} disabled={busy}
        style={[s.button,followUp && s.highlight]} onPress={()=>setFollowUp(v=>!v)}>
        <Text style={s.label}>Secondo avviso dopo 2 min · {followUp?'Sì':'No'}</Text>
      </Pressable>}
      {button(simulation?'Avvia simulazione':'Avvia promemoria',()=>void act('start'),true)}
    </>}
    </>}
    {pilotEnvironment()&&!check&&!issue&&<>
      {running&&remote?<View style={s.box}>
        <Text style={s.title}>{remote.mode==='HOME_RETURN'?'Torno a casa':'Checkpoint'} · Prova server</Text>
        <Text style={s.text}>Controllo {remote.generation} di {remote.repeat_total} · {clock(Date.parse(remote.next_check_at))}</Text>
        <Text style={s.warning}>Senza conferma il server può generare un SOS di prova. Non affidarti a questa modalità per emergenze.</Text>
        {phaseRemote==='confirmation'&&<>
          <Text style={s.title}>Conferma entro {Math.max(0,Math.ceil((Date.parse(remote.confirmation_deadline_at)-serverNow)/1000))} s</Text>
          {button(remote.mode==='HOME_RETURN'?'Sono a casa':'Sto bene',()=>void request('confirm',undefined,remote),true)}
        </>}
        {phaseRemote==='awaiting_server'&&<Text style={s.warning}>Termine superato. Invio da verificare sul server.</Text>}
        {button('Ferma prova sul server',()=>void request('cancel',undefined,remote))}
      </View>:remote&&<Text style={s.text}>{remote.state==='CANCELLED'?'Prova annullata dal server.':remote.state==='COMPLETE'?'Prova conclusa con conferma.':'SOS associato alla prova. Verifica in Home. Ricezione da confermare sul secondo telefono.'}</Text>}
      {!!pilotNote&&<Text accessibilityLiveRegion="polite" style={s.warning}>{pilotNote}</Text>}
      {uncertain&&<Text style={s.warning}>Stato della prova da verificare. Chiudere l’app non annulla il controllo.</Text>}
      {button(running||uncertain?'Verifica stato sul server':'Verifica accesso al collaudo server',()=>void request('status'))}
      {!running&&!uncertain&&pilot?.ready&&panel!=='home'&&!simulation&&<>
        <Text style={s.warning}>Collaudo separato con possibile invio. Usa i minuti selezionati sopra. Il secondo avviso locale è escluso.</Text>
        {button('Prova con invio al gruppo autorizzato',armPilot)}
      </>}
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

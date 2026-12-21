import {useEffect,useRef,useState} from 'react';
import {Alert,AppState,Pressable,Text,View} from 'react-native';
import {IOSCountdown} from '@/services/IOSCountdown';
import {IOSCanonicalSOSService} from '@/services/IOSCanonicalSOSService';

type Result=Awaited<ReturnType<typeof IOSCountdown.recover>>;
const labels={
  UNKNOWN:'Avvio incerto. Annulla la richiesta o verifica di nuovo.',
  ARMED:'Conto alla rovescia registrato sul server.',
  DUE:'Scadenza raggiunta. Verifica dell’esito in corso.',
  CANCELLED:'Annullamento confermato dal server.',
  ESCALATED:'SOS registrato. Consegna ai destinatari da verificare.',
  ABSORBED:'Richiesta associata a un SOS esistente.',
};
export function IOSCountdownPanel({owner,offline,refresh}:{owner:string;offline:boolean;refresh:()=>void}){
  const [message,setMessage]=useState('Verifica in corso…');
  const [id,setId]=useState('');
  const [ready,setReady]=useState(false);
  const [until,setUntil]=useState(0);
  const [seconds,setSeconds]=useState(0);
  const epoch=useRef(0),flight=useRef(false),mounted=useRef(false),reload=useRef(refresh);
  reload.current=refresh;
  const poll=useRef(false);
  const run=useRef<(action:'start'|'stop'|'read')=>void>(()=>undefined);
  run.current=(action)=>{
    if(!mounted.current||offline||(flight.current&&action!=='stop'))return;
    const token=++epoch.current;
    flight.current=true;
    setReady(false);
    setUntil(0);
    setMessage(action==='stop'?'Annullamento non ancora confermato…':'Verifica server…');
    const apply=(value:Result)=>{
      if(epoch.current!==token)return;
      const terminal=value?.state==='ESCALATED'||value?.state==='ABSORBED';
      const done=!value||value.state==='CANCELLED';
      poll.current=value?.state==='ARMED'||value?.state==='DUE';
      setReady(done);
      setId(done||terminal?'':value.id);
      setMessage(value?(value.stopPending?'Annullamento non confermato. ':'')+labels[value.state]:'Nessuna richiesta locale in sospeso.');
      if(value?.state==='ARMED'){
        setSeconds(Math.ceil(value.remaining/1000));
        setUntil(Date.now()+value.remaining);
      }
      if(terminal)reload.current();
    };
    const job=action==='start'?IOSCountdown.start(owner,key=>{if(token===epoch.current)setId(key);}):
      action==='stop'?IOSCountdown.cancel(owner,id):
      IOSCountdown.reconcile(owner,(user,op)=>IOSCanonicalSOSService.adoptWatchdog(user,op));
    void job.then(apply).catch(()=>{
      if(token===epoch.current){poll.current=false;setMessage('Esito incerto. Verifica la rete e riprova.');}
    }).finally(()=>{if(token===epoch.current)flight.current=false;});
  };
  useEffect(()=>{
    mounted.current=true;
    const check=()=>{if(AppState.currentState==='active')run.current('read');};
    const sub=AppState.addEventListener('change',s=>{if(s==='active')check();});
    const interval=setInterval(()=>{if(poll.current)check();},3000);
    check();
    return ()=>{mounted.current=false;epoch.current+=1;flight.current=false;sub.remove();clearInterval(interval);};
  },[owner,offline]);
  useEffect(()=>{
    if(!until)return;
    const timer=setInterval(()=>setSeconds(Math.max(0,Math.ceil((until-Date.now())/1000))),250);
    return ()=>clearInterval(timer);
  },[until]);
  const button=(title:string,press:()=>void)=><Pressable accessibilityRole="button" disabled={offline} onPress={press}
    style={{padding:14,backgroundColor:'#15566B',borderRadius:12}}><Text style={{color:'white',fontWeight:'700'}}>{title}</Text></Pressable>;
  return <View style={{backgroundColor:'#10243C',padding:16,gap:12}}>
    <Text style={{color:'white'}}>SOS server · pilota</Text>
    <Text style={{color:'#FFDB92'}}>{offline?'Offline. Eventuali richieste sul server possono proseguire.':message}</Text>
    {until>0&&<Text style={{color:'white'}}>Stima locale {seconds} s · vale la scadenza del server</Text>}
    {id?button('Chiedi annullamento',()=>run.current('stop')):null}
    {ready&&button('Avvia SOS server',()=>Alert.alert('Inviare un SOS reale?','Il server attiverà un SOS dopo 10 secondi anche se esci. Solo un annullamento confermato lo ferma.',[
      {text:'Indietro',style:'cancel'},{text:'Avvia',onPress:()=>{if(ready)run.current('start');}},
    ]))}
    {button('Verifica stato',()=>run.current('read'))}
  </View>;
}

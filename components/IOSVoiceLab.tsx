import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

const labels = {
  idle:'Pronta per la prova', starting:'Verifico il microfono…', running:'Microfono attivo · prova locale',
  confirming:'Verifica della frase in corso…', unconfirmed:'Frase incompleta. iOS non ha confermato il risultato in tempo.',
  match:'Frase riconosciuta · prova conclusa', stopped:'Prova fermata', expired:'Tempo terminato senza riconoscimento',
  denied:'Verifica i permessi di microfono e riconoscimento vocale e riprova in primo piano.',
  unsupported:'Riconoscimento italiano locale non disponibile su questo iPhone.',
  lost:'Flusso audio interrotto', interrupted:'Prova interrotta da iOS o dal cambio di dispositivo audio.',
  audio:'Microfono non disponibile', speech:'Riconoscimento interrotto. Riprova in primo piano.',
};
type Sample = { state:keyof typeof labels; seconds:number; cycles:number; lastAudio:number; gapMs:number; backgroundHit:boolean; sawSpeech:boolean; backgroundAudio:boolean };
type Lab = {begin:(phrase:string, minutes:number)=>Promise<Sample>; read:()=>Promise<Sample>; stop:()=>Promise<Sample>};
const getLab = () => requireOptionalNativeModule<Lab>('SMLVoiceLab');
const ongoing = (s: Sample) => ['starting','running','confirming'].includes(s.state);
const clock = (s:number) => Math.floor(s/60)+' min '+s%60+' s';
export function IOSVoiceLab({phrase,back}:{phrase:string;back:()=>void}) {
  const [minutes,setMinutes]=useState(2);
  const [sample,setSample]=useState<Sample|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const generation=useRef(0);
  const active=sample && ongoing(sample);
  const trial=useRef(false);
  const starting=useRef(false);
  const wake=useRef<((ok:boolean)=>void)|undefined>(undefined);
  const live=useRef(false);
  useLayoutEffect(()=>{
    const epoch=generation;
    live.current=true;
    let reading=false;
    const sync=async()=>{
      if(!trial.current || reading || AppState.currentState!=='active')return;
      const id=generation.current;
      reading=true;
      try {
        const value=await getLab()?.read();
        if(id!==generation.current)return;
        if(!value)throw Error();
        setSample(value);
        trial.current=ongoing(value);
        setError('');
      } catch { if(id===generation.current)setError('Stato del microfono incerto. Premi Ferma.'); }
      finally {reading=false;}
    };
    const timer=setInterval(()=>void sync(),1000);
    const sub=AppState.addEventListener('change',s=>{
      if(s==='active'){wake.current?.(true);void sync();}
      if(s==='background')wake.current?.(false);
    });
    return ()=>{
      live.current=false;
      ++epoch.current;
      wake.current?.(false);
      clearInterval(timer);sub.remove();
      void getLab()?.stop().catch(()=>undefined);
    };
  },[]);
  const stop=async()=>{
    const id=++generation.current;
    trial.current=false;
    wake.current?.(false);
    try {
      const value=await getLab()?.stop();
      if(id===generation.current){setSample(value??null);setError('');}
    } catch {if(id===generation.current)setError('Arresto non confermato. Controlla l’indicatore del microfono e chiudi l’app.');}
    finally {if(id===generation.current){starting.current=false;setBusy(false);}}
  };
  const begin=async()=>{
    if(!live.current||trial.current||starting.current||AppState.currentState!=='active')return;
    starting.current=true;
    const id=++generation.current;
    setBusy(true);setError('');setSample(null);
    try {
      const lab=getLab();
      if(!lab){setError('Serve una build con il modulo vocale iOS.');return;}
      const {ExpoSpeechRecognitionModule}=await import('expo-speech-recognition');
      if(id!==generation.current)return;
      const permission=await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if(id!==generation.current)return;
      if(permission.granted && String(AppState.currentState)==='inactive'){
        const activeAgain=await new Promise<boolean>(resolve=>{
          const timer=setTimeout(()=>wake.current?.(false),2000);
          wake.current=ok=>{clearTimeout(timer);wake.current=undefined;resolve(ok);};
        });
        if(id!==generation.current)return;
        if(!activeAgain){setError('Riapri la schermata per avviare la prova.');return;}
      }
      if(!permission.granted||AppState.currentState!=='active'){setError(labels.denied);return;}
      const value=await lab.begin(phrase,minutes);
      if(id!==generation.current)return;
      trial.current=ongoing(value);
      setSample(value);
    } catch {if(id===generation.current){await stop();if(live.current)setError('Prova non confermata. Controlla il microfono.');}}
    finally {if(id===generation.current){starting.current=false;setBusy(false);}}
  };
  const button=(label:string,action:()=>void,selected=false)=>
    <Pressable key={label} accessibilityRole="button" onPress={action} style={[s.button,selected&&s.highlight]}><Text style={s.text}>{label}</Text></Pressable>;
  return <View style={s.box}>
    <Text style={s.title}>Prova a schermo bloccato</Text>
    <Text style={s.warn}>Nessun SOS. Nessun contatto verrà avvisato.</Text>
    <Text style={s.text}>Avvia la prova e attendi “Microfono attivo”. Blocca l’iPhone, pronuncia solo la frase e riapri qui per leggere il risultato. L’ascolto termina al riconoscimento, alla scadenza o in caso di interruzione.</Text>
    <Text accessibilityLiveRegion="polite" style={s.title}>{busy?'Preparazione…':sample?labels[sample.state]:labels.idle}</Text>
    {!!error&&<Text style={s.warn}>{error}</Text>}
    {sample&&<Text style={s.text}>Durata {clock(sample.seconds)} · Rinnovi {sample.cycles}{'\n'}Ultimo audio a {clock(sample.lastAudio)} · Intervallo massimo tra campioni {sample.gapMs} ms
      {'\n'}Parole rilevate · {sample.sawSpeech?'sì':'non confermate'}
      {'\n'}Campioni osservati in background · {sample.backgroundAudio?'sì':'non confermati'}
      {sample.state==='match'?(sample.backgroundHit?'\nConferma in background':'\nConferma fuori dal background'):''}</Text>}
    {(active||busy||!!error)&&button('Ferma prova',()=>void stop(),true)}
    {!active&&!busy&&<>
      <View style={s.row}>{[2,10,30,60,120].map(m=>button(m+' min',()=>setMinutes(m),m===minutes))}</View>
      {button('Avvia prova locale',()=>Alert.alert('Attivare il microfono?', 'Per un massimo di '+minutes+' minuti, anche a schermo bloccato. Audio elaborato sul dispositivo, senza salvare registrazioni. Per fermare riapri questa schermata. Nessun SOS.',[
        {text:'Annulla',style:'cancel'},{text:'Avvia',onPress:()=>void begin()},
      ]),true)}
    </>}
    {button('Termina e torna alla protezione vocale',back)}
  </View>;
}
const s=StyleSheet.create({
  box:{padding:16,borderRadius:20,gap:14,backgroundColor:'#10243C'},
  title:{fontSize:20,color:'#8DF1DE',fontWeight:'800'},text:{fontSize:16,color:'#FFF',lineHeight:22},
  warn:{fontSize:17,fontWeight:'700',color:'#FFDB92'},row:{flexDirection:'row',flexWrap:'wrap',gap:6},
  button:{padding:13,borderRadius:12,backgroundColor:'#294865',alignItems:'center'},highlight:{backgroundColor:'#066A62'},
});

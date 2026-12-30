import { runLockedVoice, voiceNative, type VoicePhase, voiceLabels } from '@/services/IOSVoiceBridge';
import { IOSVoiceLab } from './IOSVoiceLab';
import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { createSession, validPhrase, type Mode } from '@/services/IOSVoiceSession';

function Awake(){useKeepAwake();return null;}
type Props = { compact:boolean; collapse:(compact:boolean)=>void; owner:string; lockedTrigger:(id:string,until:number)=>boolean; filter:boolean; setFilter:(value:boolean)=>void; onManual:()=>void; phrase:string; setPhrase:(s:string)=>void; enabled: boolean; onClose: () => void; takeRenewal:()=>{until:number;locked:boolean}; onTrigger: (until:number) => void };
export function IOSVoicePanel({compact,collapse,owner,lockedTrigger,filter,setFilter,enabled, onManual, onClose, onTrigger, takeRenewal, phrase, setPhrase}: Props) {
  const [durationMin,setDurationMin]=useState(10);
  const [resumeCall,setResumeCall]=useState(false);
  const [renewLocked,setRenewLocked]=useState(false);
  const [phase,setPhase]=useState<VoicePhase>('off');
  const [locked,setLocked]=useState(false);
  const [advanced,setAdvanced]=useState(false);
  const [storage,setStorage]=useState('');
  const [saved,setSaved]=useState(false);
  const pending=useRef(false);
  const attempt=useRef(0);
  const touched=useRef(false);
  const stopNative=useRef<null|(()=>void)>(null);
  const onLocked=useRef(lockedTrigger);
  useLayoutEffect(()=>{onLocked.current=lockedTrigger;},[lockedTrigger]);
  const restore=useRef(setPhrase);
  const existing=useRef(phrase);
  useLayoutEffect(()=>{
    let current=true;
    if(owner) {
      void voiceNative()?.loadWord(owner).then(value=>{
        if(!current||touched.current)return;
        if(value && validPhrase(value)){setSaved(true);if(existing.current)return;restore.current(value);setStorage('Parola salvata su questo iPhone');}
        else if(value)setStorage('Impossibile leggere la parola salvata.');
      }).catch(()=>{if(current)setStorage('Portachiavi non disponibile.');});
    }
    return ()=>{current=false;};
  },[owner]);
  const [lab,setLab]=useState(false);
  const [rearm,setRearm]=useState(false);
  const allowUntil=useRef(0);
  const renewal=useRef(takeRenewal);
  const [extended,setExtended] = useState(false);
  const [visible,setVisible] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [message, setMessage] = useState('Ascolto disattivato');
  const controller = useRef<ReturnType<typeof createSession> | null>(null);
  const trigger = useRef(onTrigger);
  useLayoutEffect(() => { trigger.current = onTrigger; }, [onTrigger]);
  const restart=useRef<(until:number)=>void>(()=>{});
  useLayoutEffect(()=>{restart.current=until=>void startLocked(until,false,false);});
  useLayoutEffect(() => {
    if (!enabled || lab) {
      if(!enabled){setPhase('interrupted');setLab(false);}
      setLocked(false);setMode(null);return;
    }
    let live = true;
    setMode(null);
    setPhase('off');setMessage('Ascolto disattivato');
    // Load only on iOS, after the panel is explicitly opened.
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const {ExpoSpeechRecognitionModule} = require('expo-speech-recognition') as typeof import('expo-speech-recognition');
      const session = createSession(ExpoSpeechRecognitionModule,
        () => live && AppState.currentState === 'active',
        (next, text) => { if (live) {setMode(next); setMessage(text);} },
        () => trigger.current(allowUntil.current), Number.parseInt(String(Platform.Version), 10) >= 18);
      controller.current = session;
      const {until,locked:wasLocked}=renewal.current();
      if(until>Date.now()+2000 && AppState.currentState==='active'){
        if(wasLocked)restart.current(until);
        else {setExtended(true);setRearm(true);allowUntil.current=until;
        void session.begin('sos',phrase,until,filter);}
      }
      const sub = AppState.addEventListener('change', state => {
        session.appState(state);
        if(pending.current && state==='active')setPhase('checking');
      });
      return () => { live = false; stopNative.current?.(); stopNative.current=null; pending.current=false; controller.current = null; sub.remove(); session.stop(); };
    } catch { setMessage('Modulo vocale non disponibile. Usa il tasto SOS.'); }
  }, [enabled,phrase,lab,filter]);
  const ready = enabled && validPhrase(phrase);
  function begin(real: boolean) {
    Keyboard.dismiss();
    const session = controller.current;
    setVisible(false);
    const duration = extended ? 600000 : 55000;
    allowUntil.current=0;
    if (!real) return void session?.begin('test', phrase, Date.now()+duration,filter);
    Alert.alert('Attivare SOS vocale?', 'Chiunque pronunci la frase può avviare il conto alla rovescia. Se non lo annulli partirà un SOS reale.', [
      {text: 'Annulla', style: 'cancel'},
      {text: 'Attiva SOS vocale', onPress: () => { if (session === controller.current) {
        const deadline=Date.now()+duration;
        allowUntil.current=extended && rearm ? deadline : 0;
        void session?.begin('sos', phrase, deadline,filter);
      } }},
    ]);
  }
  function armLocked(){
    if(!ready||mode||pending.current)return;
    const session=controller.current;
    Keyboard.dismiss();setVisible(false);
    Alert.alert('Attivare per '+durationMin+' minuti?',
      'SOS reale. Anche altre voci o registrazioni possono attivarlo. Per annullare riapri l’app entro 10 secondi. Chiamate, rete e sospensioni possono interrompere l’invio. Se il tentativo parte con oltre 15 secondi di ritardo, viene bloccato. Verifica sempre l’esito.'+
      (resumeCall?' Dopo una chiamata può ripartire quando riapri l’app.':'')+
      (renewLocked?' Dopo la chiusura confermata di un SOS riparte una volta, entro la scadenza.':''),
      [{text:'Annulla',style:'cancel'},{text:'Attiva',onPress:()=>{
        if(session===controller.current)void startLocked(Date.now()+durationMin*60000,resumeCall,renewLocked);
      }}]);
  }
  async function startLocked(until:number,resume:boolean,renew:boolean){
    const session=controller.current;
    const native=voiceNative();
    if(!session||!native){setPhase('interrupted');setMessage('Serve la build iOS R18.');return;}
    if(!ready||mode||pending.current||until<=Date.now())return;
    const generation=++attempt.current;
    pending.current=true;
    setLocked(true);setPhase('checking');setMessage('Preparazione microfono…');
    const valid=()=>session===controller.current && pending.current && generation===attempt.current;
    try{
      if(String(AppState.currentState)==='background')throw Error();
      const {ExpoSpeechRecognitionModule}=await import('expo-speech-recognition');
      if(!valid())return;
      const permission=await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if(!valid())return;
      if(!permission.granted)throw Error();
      for(let n=0;n<20 && AppState.currentState==='inactive' && valid();n++){
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      if(!valid())return;
      if(String(AppState.currentState)!=='active')throw Error();
      stopNative.current=runLockedVoice(native,phrase,until,(text,ended,next)=>{
        if(!valid())return;
        setMessage(text);setPhase(next);
        if(ended){pending.current=false;setLocked(false);}
      },id=>valid()&&onLocked.current(id,renew?until:0),filter,resume,()=>AppState.currentState==='active');
    }catch{
      if(valid()){pending.current=false;setLocked(false);setPhase('interrupted');setMessage('Verifica i permessi e riprova con l’app aperta.');}
    }
  }
  function stopLocked(){
    stopNative.current?.();pending.current=false;setLocked(false);setPhase('off');
    setMessage('Arresto richiesto. Verifica che il microfono si spenga.');
  }
  async function remember(value:string){
    touched.current=true;
    try{
      if(await voiceNative()?.saveWord(owner,value)!=='ok')throw Error();
      setSaved(!!value);setStorage(value?'Salvata nel portachiavi di questo iPhone':'Parola eliminata dal portachiavi');
    }catch{setStorage('Salvataggio non riuscito. Riprova.');}
  }
  const badge=<Text accessibilityLiveRegion="polite" style={[s.state,{color:
    phase==='listening'?'#86EFAC':phase==='interrupted'?'#FFA6A6':phase==='off'?'#DBE8FA':'#FFD693'}]}>
    {voiceLabels[phase]}</Text>;
  if(compact)return <View style={s.card}>
    {badge}<Text style={s.copy}>{message}</Text>
    <Pressable style={s.button} onPress={()=>collapse(false)}><Text style={s.label}>Apri protezione vocale</Text></Pressable>
    {locked&&<Pressable style={s.button} onPress={stopLocked}><Text style={s.label}>Ferma ascolto</Text></Pressable>}
  </View>;
  if(lab && ready)return <IOSVoiceLab filter={filter} phrase={phrase} back={()=>setLab(false)}/>;
  return <View style={s.card}>
    {mode && enabled && <Awake/>}
    <Pressable accessibilityRole="button" style={[s.button,s.red]} onPress={()=>{stopNative.current?.();controller.current?.stop();onManual();}}><Text style={s.label}>SOS manuale · avvia conto alla rovescia</Text></Pressable>
    <Text style={s.title}>Protezione vocale · Beta</Text>
    <Text accessibilityLiveRegion="polite" style={s.state}>{enabled ? message : 'Ascolto sospeso. Verifica accesso, rete e modalità attive.'}</Text>
    {!mode&&badge}
    {locked ? <>
      <Pressable style={s.button} onPress={()=>collapse(true)}><Text style={s.label}>Mostra sulla Home</Text></Pressable>
      <Pressable style={s.button} onPress={stopLocked}><Text style={s.label}>Ferma ascolto</Text></Pressable>
    </> : <>
    <Text style={s.copy}>Scegli una parola insolita o una frase fino a 5 parole. Pronunciala da sola e fai una pausa.</Text>
    <TextInput accessibilityLabel="Frase di attivazione" placeholder="Frase di attivazione" placeholderTextColor="#A6BBD4"
      value={phrase} onChangeText={v=>{touched.current=true;setStorage('');setPhrase(v);}} maxLength={54} editable={!mode} secureTextEntry={!visible || !!mode}
      keyboardAppearance="dark" selectionColor="#85EBDC" autoCapitalize="none" autoCorrect={false} style={s.input}/>
    {!mode && !phrase.length && <Text style={s.copy}>Scrivi una parola per abilitare i pulsanti di prova e attivazione.</Text>}
    {!mode && phrase.length>0 && !ready && enabled && <Text style={{color:'#FFDB92'}}>Usa da 1 a 5 parole di almeno due lettere, senza numeri o simboli.</Text>}
    {!mode && <Pressable accessibilityRole="button" onPress={()=>setVisible(v=>!v)}><Text style={s.state}>{visible?'Nascondi frase':'Mostra frase'}</Text></Pressable>}
    {!mode && <>
      {(saved||!!phrase)&&<Pressable style={[s.button,!ready&&!!phrase&&s.disabled]} disabled={!ready && !!phrase} onPress={()=>void remember(phrase)}><Text style={s.label}>{phrase?'Salva su iPhone':'Elimina parola salvata'}</Text></Pressable>}
      {!!storage&&<Text style={s.copy}>{storage}</Text>}
    </>}
    {!mode && <Pressable accessibilityRole="button" disabled={!ready} style={[s.button,!ready&&s.disabled]} onPress={()=>{Keyboard.dismiss();setVisible(false);setLab(true);}}>
      <Text style={s.label}>Prova a schermo bloccato · nessun SOS</Text>
    </Pressable>}
    {!mode && <>
      <Text style={s.copy}>Durata massima dell’ascolto reale</Text>
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
        {[2,10,30,60,120].map(n=><Pressable key={n} accessibilityRole="button" accessibilityState={{selected:n===durationMin}}
          style={[s.button,{padding:9,backgroundColor:n===durationMin?'#107677':'#233B56'}]} onPress={()=>setDurationMin(n)}>
          <Text style={s.label}>{n===durationMin?'✓ ':''}{n} min</Text></Pressable>)}
      </View>
      <Pressable style={[s.button,s.red,!ready&&s.disabled]} disabled={!ready} onPress={armLocked}><Text style={s.label}>Attiva SOS vocale · {durationMin} min</Text></Pressable>
      <Text style={s.copy}>Attendi “Microfono in ascolto”. Il funzionamento a schermo bloccato è sperimentale. Non chiudere l’app.</Text>
      <Pressable style={s.button} onPress={()=>setAdvanced(!advanced)}><Text style={s.label}>{advanced?'Nascondi opzioni':'Filtro musica e altre opzioni'}</Text></Pressable>
    </>}
    {(advanced||!!mode) && <>
    {!mode && <>
      <Pressable accessibilityRole="switch" accessibilityState={{checked:resumeCall}} style={s.button} onPress={()=>setResumeCall(!resumeCall)}>
        <Text style={s.label}>Riprendi dopo una chiamata · {resumeCall?'Sì':'No'}</Text></Pressable>
      <Pressable accessibilityRole="switch" accessibilityState={{checked:renewLocked}} style={s.button} onPress={()=>setRenewLocked(!renewLocked)}>
        <Text style={s.label}>Riattiva dopo un SOS · {renewLocked?'Sì':'No'}</Text></Pressable>
      <Text style={s.copy}>Una sola ripresa per opzione, in primo piano, senza prolungare la sessione. Verifica sempre lo stato.</Text>
      <Pressable accessibilityRole="switch" accessibilityState={{checked:filter}} style={s.button} onPress={()=>setFilter(!filter)}>
        <Text style={s.label}>Filtro musica · {filter?'Attivo':'Disattivato'}</Text>
      </Pressable>
      <Text style={s.copy}>Con musica dallo stesso iPhone prova il filtro senza inviare SOS. Può cambiare volume e uscita audio. Si applica anche alla prova a schermo bloccato.</Text>
    </>}
    {!mode && <Pressable accessibilityRole="switch" accessibilityState={{checked:extended}} style={s.button} onPress={()=>setExtended(v=>!v)}>
      <Text style={s.label}>{extended?'Sessione estesa • fino a 10 min':'Sessione breve • fino a 55 s'}</Text>
    </Pressable>}
    {!mode && extended && <Pressable accessibilityRole="switch" accessibilityState={{checked:rearm}} style={s.button} onPress={()=>setRearm(v=>!v)}>
      <Text style={s.label}>Riarmo solo a schermo acceso · {rearm?'Sì':'No'}</Text>
    </Pressable>}
    {extended && rearm && <Text style={s.copy}>Dopo la chiusura confermata, il microfono può ripartire entro la sessione scelta se rimani qui. Annullare il conto alla rovescia disarma l’ascolto.</Text>}
    {extended && <Text style={s.copy}>L’ascolto si interrompe brevemente a ogni rinnovo. Schermo acceso e maggiore consumo di batteria.</Text>}
    {mode ? <Pressable accessibilityRole="button" style={s.button} onPress={() => controller.current?.stop()}><Text style={s.label}>Ferma ascolto</Text></Pressable> :
      [false,true].map(real => <Pressable key={String(real)} accessibilityRole="button" disabled={!ready}
        style={[s.button,real && s.red,!ready && s.disabled]} onPress={() => begin(real)}>
        <Text style={s.label}>{real ? 'SOS solo a schermo acceso' : 'Prova senza inviare SOS'}</Text>
      </Pressable>)}
    </>}
    </>}
    <Pressable accessibilityRole="button" style={s.back} onPress={() => {stopNative.current?.();controller.current?.stop(); onClose();}}><Text style={s.label}>Ferma e chiudi</Text></Pressable>
  </View>;
}
const s = StyleSheet.create({
  card:{padding:16,borderRadius:22,backgroundColor:'#10243C',gap:12,width:'100%'},
  title:{fontSize:21,fontWeight:'800',color:'#FFF'},copy:{fontSize:15,lineHeight:21,color:'#DBE8FA'},
  input:{padding:14,backgroundColor:'#07192F',borderRadius:12,color:'#FFF',fontSize:17},
  state:{fontSize:16,fontWeight:'700',color:'#85EBDC'},button:{backgroundColor:'#116B76',padding:15,borderRadius:14},
  red:{backgroundColor:'#B52C42'},disabled:{opacity:0.5},label:{color:'#FFF',fontWeight:'700',textAlign:'center'},back:{padding:12},
});

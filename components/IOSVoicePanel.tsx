import { IOSVoiceLab } from './IOSVoiceLab';
import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { createSession, validPhrase, type Mode } from '@/services/IOSVoiceSession';

function Awake(){useKeepAwake();return null;}
type Props = { filter:boolean; setFilter:(value:boolean)=>void; onManual:()=>void; phrase:string; setPhrase:(s:string)=>void; enabled: boolean; onClose: () => void; takeRenewal:()=>number; onTrigger: (until:number) => void };
export function IOSVoicePanel({filter,setFilter,enabled, onManual, onClose, onTrigger, takeRenewal, phrase, setPhrase}: Props) {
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
  useLayoutEffect(() => {
    if (!enabled || lab) return;
    let live = true;
    setMode(null);
    setMessage('Ascolto disattivato');
    // Load only on iOS, after the panel is explicitly opened.
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const {ExpoSpeechRecognitionModule} = require('expo-speech-recognition') as typeof import('expo-speech-recognition');
      const session = createSession(ExpoSpeechRecognitionModule,
        () => live && AppState.currentState === 'active',
        (next, text) => { if (live) {setMode(next); setMessage(text);} },
        () => trigger.current(allowUntil.current), Number.parseInt(String(Platform.Version), 10) >= 18);
      controller.current = session;
      const until=renewal.current();
      if(until>Date.now()+2000 && AppState.currentState==='active'){
        setExtended(true);setRearm(true);allowUntil.current=until;
        void session.begin('sos',phrase,until,filter);
      }
      const sub = AppState.addEventListener('change', state => {
        session.appState(state);
      });
      return () => { live = false; controller.current = null; sub.remove(); session.stop(); };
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
  if(lab && ready)return <IOSVoiceLab phrase={phrase} back={()=>setLab(false)}/>;
  return <View style={s.card}>
    {mode && enabled && <Awake/>}
    <Pressable accessibilityRole="button" style={[s.button,s.red]} onPress={()=>{controller.current?.stop();onManual();}}><Text style={s.label}>SOS manuale · avvia conto alla rovescia</Text></Pressable>
    <Text style={s.title}>Protezione vocale · Beta</Text>
    <Text style={s.copy}>Solo qui con schermo acceso. Il blocco, le chiamate o il cambio app possono fermare la sessione. Dopo l’SOS controlla se l’ascolto è ripartito. Musica e rumore possono impedire il riconoscimento.</Text>
    <Text style={s.copy}>Scegli da 2 a 5 parole italiane, almeno 8 caratteri. Pronuncia solo la frase e fai una pausa. Riconoscimento locale, senza salvare l’audio.</Text>
    <TextInput accessibilityLabel="Frase di attivazione" placeholder="Frase di attivazione" placeholderTextColor="#A6BBD4"
      value={phrase} onChangeText={setPhrase} maxLength={54} editable={!mode} secureTextEntry={!visible || !!mode}
      keyboardAppearance="dark" selectionColor="#85EBDC" autoCapitalize="none" autoCorrect={false} style={s.input}/>
    {!mode && phrase.length>0 && !ready && enabled && <Text style={{color:'#FFDB92'}}>Usa da 2 a 5 parole di almeno due lettere, almeno 8 caratteri totali, senza numeri o simboli.</Text>}
    {!mode && <Pressable accessibilityRole="button" onPress={()=>setVisible(v=>!v)}><Text style={s.state}>{visible?'Nascondi frase':'Mostra frase'}</Text></Pressable>}
    {!mode && <>
      <Pressable accessibilityRole="switch" accessibilityState={{checked:filter}} style={s.button} onPress={()=>setFilter(!filter)}>
        <Text style={s.label}>Filtro musica · {filter?'Attivo':'Disattivato'}</Text>
      </Pressable>
      <Text style={s.copy}>Con musica dallo stesso iPhone prova il filtro senza inviare SOS. Può cambiare volume e uscita audio. Vale solo per l’ascolto a schermo acceso.</Text>
    </>}
    {!mode && <Pressable accessibilityRole="switch" accessibilityState={{checked:extended}} style={s.button} onPress={()=>setExtended(v=>!v)}>
      <Text style={s.label}>{extended?'Sessione estesa • fino a 10 min':'Sessione breve • fino a 55 s'}</Text>
    </Pressable>}
    {!mode && <Pressable accessibilityRole="button" disabled={!ready} style={[s.button,!ready&&s.disabled]} onPress={()=>{Keyboard.dismiss();setVisible(false);setLab(true);}}>
      <Text style={s.label}>Prova a schermo bloccato · nessun SOS</Text>
    </Pressable>}
    {!mode && extended && <Pressable accessibilityRole="switch" accessibilityState={{checked:rearm}} style={s.button} onPress={()=>setRearm(v=>!v)}>
      <Text style={s.label}>Riprendi dopo chiusura SOS · {rearm?'Sì':'No'}</Text>
    </Pressable>}
    {extended && rearm && <Text style={s.copy}>Dopo la chiusura confermata, il microfono può ripartire entro la sessione scelta se rimani qui. Annullare il conto alla rovescia disarma l’ascolto.</Text>}
    {extended && <Text style={s.copy}>L’ascolto si interrompe brevemente a ogni rinnovo. Schermo acceso e maggiore consumo di batteria.</Text>}
    <Text accessibilityLiveRegion="polite" style={s.state}>{enabled ? message : 'Ascolto sospeso. Verifica accesso, rete e modalità attive.'}</Text>
    {mode ? <Pressable accessibilityRole="button" style={s.button} onPress={() => controller.current?.stop()}><Text style={s.label}>Ferma ascolto</Text></Pressable> :
      [false,true].map(real => <Pressable key={String(real)} accessibilityRole="button" disabled={!ready}
        style={[s.button,real && s.red,!ready && s.disabled]} onPress={() => begin(real)}>
        <Text style={s.label}>{real ? 'Attiva SOS vocale' : 'Prova senza inviare SOS'}</Text>
      </Pressable>)}
    <Pressable accessibilityRole="button" style={s.back} onPress={() => {controller.current?.stop(); onClose();}}><Text style={s.label}>Chiudi e torna alla Home</Text></Pressable>
  </View>;
}
const s = StyleSheet.create({
  card:{padding:16,borderRadius:22,backgroundColor:'#10243C',gap:12,width:'100%'},
  title:{fontSize:21,fontWeight:'800',color:'#FFF'},copy:{fontSize:15,lineHeight:21,color:'#DBE8FA'},
  input:{padding:14,backgroundColor:'#07192F',borderRadius:12,color:'#FFF',fontSize:17},
  state:{fontSize:16,fontWeight:'700',color:'#85EBDC'},button:{backgroundColor:'#116B76',padding:15,borderRadius:14},
  red:{backgroundColor:'#B52C42'},disabled:{opacity:0.5},label:{color:'#FFF',fontWeight:'700',textAlign:'center'},back:{padding:12},
});

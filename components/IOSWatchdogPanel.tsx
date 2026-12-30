import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { IOSWatchdogRuntime, type IOSWatchdogSnapshot } from '@/services/IOSWatchdogRuntime';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';
import { isWatchdogActive, watchdogPresentation, type IOSWatchdogMode } from '@/services/IOSWatchdogContract';
import type { GoHomeTransportMode } from '@/storage/GoHomeStorage';

type Props = {
  activeOnly?: boolean; userId: string; mode: IOSWatchdogMode; blocked: boolean;
  transport: GoHomeTransportMode; setTransport: (mode: GoHomeTransportMode) => void;
  configureHome: () => void; estimateHome: () => Promise<number>; openSettings: () => void;
  refreshSOS: () => void;
};

// Separate iOS presentation: never populates Android timer/runtime state.
export function IOSWatchdogPanel(props: Props) {
  const [snapshot, setSnapshot] = useState<IOSWatchdogSnapshot | null>(null);
  const [initial, setInitial] = useState(60);
  const [repeat, setRepeat] = useState(false);
  const [interval, setRepeatInterval] = useState(30);
  const [total, setTotal] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const current = useRef(false);
  const request = useRef(0);
  const flight = useRef(false);
  const refresh = useRef(props.refreshSOS);
  refresh.current = props.refreshSOS;
  const { userId, mode } = props;
  const apply = useCallback((value: IOSWatchdogSnapshot | null) => {
    if (!current.current) return;
    setSnapshot(value); setError('');
    if (value?.sosActive) refresh.current();
  }, []);
  const recover = useCallback(() => {
    if (!isIOSWatchdogEnabled() || flight.current) return;
    const token=++request.current;
    void IOSWatchdogRuntime.recover(userId).then(value=>{if(token===request.current)apply(value);}).catch(() => {
      if (current.current && token===request.current) setError('Stato server non confermato. Riconnettiti e premi Riprova.');
    });
  }, [userId, apply]);
  useEffect(() => {
    if (!isIOSWatchdogEnabled()) return;
    current.current = true; recover();
    const listener = AppState.addEventListener('change', (s) => { if (s === 'active') recover(); });
    return () => { current.current = false; listener.remove(); };
  }, [recover]);
  useEffect(() => {
    if (!snapshot || !isWatchdogActive(snapshot.session)) return;
    // Clock is display only; no local expiry, confirm or SOS mutation.
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [now, snapshot]);
  const overdue=!!snapshot && Date.parse(snapshot.session.confirmation_deadline_at)<=now;
  useEffect(()=>{
    if(!snapshot || !isWatchdogActive(snapshot.session) || props.blocked || busy || error) return;
    if(!overdue)return;
    const timeout=setTimeout(()=>{if(current.current && AppState.currentState==='active' && !flight.current)recover();},2500);
    return ()=>clearTimeout(timeout);
  },[snapshot,props.blocked,busy,error,recover,overdue]);
  const act = async (operation: () => Promise<IOSWatchdogSnapshot | null>) => {
    if (flight.current || !isIOSWatchdogEnabled()) return;
    ++request.current;
    flight.current = true; setBusy(true);
    try { apply(await operation()); }
    catch { if (current.current) setError('Operazione non confermata. Verifica rete, avvisi di sicurezza e permesso notifiche nelle Impostazioni; poi premi Riprova.'); }
    finally { flight.current = false; if (current.current) setBusy(false); }
  };
  const button = (label: string, onPress: () => void, disabled = busy) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.button, disabled && styles.disabled]}>
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
  const step = (label: string, value: number, set: (n: number) => void, max: number, jump = 5) => (
    <View style={styles.row}><Text style={[styles.text, styles.copy]}>{label}: {value}</Text>
      {button(`− ${jump}`, () => set(Math.max(1, value - jump)))}
      {button(`+ ${jump}`, () => set(Math.min(max, value + jump)))}</View>
  );
  if (!isIOSWatchdogEnabled()) return null;
  const active = snapshot && isWatchdogActive(snapshot.session);
  if(props.activeOnly && !active && !error && !snapshot?.actionUnconfirmed && !snapshot?.sosActive)return null;
  const presentation = snapshot ? watchdogPresentation(snapshot.session, now) : null;
  const start = () => {
    if(props.blocked||props.activeOnly||AppState.currentState!=='active')return;
    if (mode === 'CHECKPOINT') {
      Alert.alert('Attivare Checkpoint?', 'Se non confermi entro 30 secondi dalla scadenza, il server può avviare un SOS anche con iPhone bloccato. Per annullare occorre una conferma del server.',[
        {text:'Annulla',style:'cancel'},{text:'Avvia',onPress:()=>{if(current.current&&AppState.currentState==='active')void act(() => IOSWatchdogRuntime.startCheckpoint(userId, initial, repeat ? total : 1, repeat ? interval : initial));}}]);
    } else {
      void act(async () => {
        const minutes = await props.estimateHome();
        const accepted = await new Promise<boolean>((resolve) => Alert.alert('Torno a casa',
          `Tempo indicativo: ${minutes} min. Stima lineare di sicurezza; non considera strade, traffico o deviazioni. Se non confermi entro 30 secondi dalla scadenza il server può avviare un SOS.`,
          [{ text: 'Annulla', style: 'cancel', onPress: () => resolve(false) }, { text: 'Avvia', onPress: () => resolve(true) }],
          { cancelable: true, onDismiss: () => resolve(false) }));
        if (!accepted || !current.current || AppState.currentState!=='active') return snapshot;
        return IOSWatchdogRuntime.startHomeReturn(userId, minutes);
      });
    }
  };
  return <View style={styles.panel}>
    <Text style={styles.title}>{props.activeOnly?'Controllo sul server':mode === 'CHECKPOINT' ? 'Checkpoint' : 'Torno a casa'}</Text>
    {error ? <Text accessibilityLiveRegion="polite" style={styles.warning}>{error}</Text> : null}
    {snapshot?.notificationUnavailable ? <Text style={styles.warning}>Avviso locale non disponibile. Non considerare completa la protezione; verifica le notifiche.</Text> : null}
    {snapshot?.actionUnconfirmed ? <Text style={styles.warning}>STOP/conferma non ancora confermato dal server. La sessione non risulta conclusa.</Text> : null}
    {snapshot?.actionRejected ? <Text style={styles.warning}>L’azione precedente non è stata applicata: lo stato server è cambiato.</Text> : null}
    {active ? <>
      <Text style={styles.text}>{snapshot.session.mode==='SOS_COUNTDOWN'?'Conto alla rovescia SOS':snapshot.session.mode === 'CHECKPOINT' ? 'Checkpoint' : 'Torno a casa'} · controllo {snapshot.session.generation} di {snapshot.session.repeat_total}</Text>
      <Text style={styles.text}>Prossimo controllo: {new Date(snapshot.session.next_check_at).toLocaleTimeString()}</Text>
      {presentation === 'confirmation' && snapshot.session.mode!=='SOS_COUNTDOWN' ? <>
        <Text style={styles.title}>{snapshot.session.mode === 'HOME_RETURN' ? 'Sei arrivato/a?' : 'Stai bene?'}</Text>
        <Text style={styles.text}>{Math.max(0, Math.ceil((Date.parse(snapshot.session.confirmation_deadline_at) - now) / 1000))} secondi</Text>
        {button(snapshot.session.mode === 'HOME_RETURN' ? 'Sì, sono arrivato/a' : 'Sto bene', () => void act(() => IOSWatchdogRuntime.confirm(userId, snapshot.session.id, snapshot.session.generation)))}
      </> : null}
      {presentation === 'awaiting_server' ? <Text style={styles.warning}>Scadenza superata. In attesa dello stato server: nessun invio SOS è confermato localmente.</Text> : null}
      {button('Annulla', () => void act(() => IOSWatchdogRuntime.cancel(userId, snapshot.session.id, snapshot.session.generation)))}
    </> : <>
      {snapshot ? <Text style={styles.text}>Stato server: {snapshot.session.state}. Nessun riarmo automatico.</Text> : null}
      {!props.activeOnly&&<>{mode === 'CHECKPOINT' ? <>
        {step('CONTROLLAMI TRA (min)', initial, setInitial, 779)}
        <View style={styles.row}><Text style={[styles.text, styles.copy]}>RIPETI</Text><Switch accessibilityLabel="Ripeti checkpoint" value={repeat} onValueChange={setRepeat} disabled={busy} /></View>
        {repeat ? <>{step('OGNI (min)', interval, setRepeatInterval, 779)}{step('PER (volte)', total, setTotal, 10, 1)}</> : null}
      </> : <>
        <Text style={styles.text}>Come ti stai spostando?</Text><View style={styles.row}>
          {(['walking', 'cycling', 'driving'] as const).map((transport) => <Pressable key={transport} accessibilityRole="radio" accessibilityState={{ checked: props.transport === transport }} disabled={busy} onPress={() => props.setTransport(transport)} style={styles.button}><Text style={styles.text}>{transport === 'walking' ? 'A piedi' : transport === 'cycling' ? 'In bici' : 'In auto'}{props.transport === transport ? ' ✓' : ''}</Text></Pressable>)}
        </View>{button('Imposta / modifica casa', props.configureHome)}
      </>}
      {button(mode === 'CHECKPOINT' ? 'Avvia Checkpoint' : 'Avvia Torno a casa', start, busy || props.blocked || Boolean(error))}</>}
    </>}
    {button('Riprova / aggiorna stato', recover)}
    {error || snapshot?.notificationUnavailable ? button('Apri impostazioni SafeMeLink', props.openSettings) : null}
  </View>;
}
const styles = StyleSheet.create({
  panel: { paddingVertical: 18, gap: 14 }, row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  title: { color: '#f4f8ff', fontSize: 22, fontWeight: '700' }, text: { color: '#e9f4ff', fontSize: 16 }, copy: { flexGrow: 1, flexShrink: 1 },
  warning: { color: '#ffd08a', fontSize: 16 }, button: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: '#69caff', backgroundColor: '#172644', justifyContent: 'center' }, disabled: { opacity: 0.5 },
});

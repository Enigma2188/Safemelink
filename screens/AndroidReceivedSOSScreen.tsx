import { useIsFocused } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/backend/auth/AuthProvider';
import { ReceivedEmergencyInformation } from '@/components/ReceivedEmergencyInformation';
import { ReceivedSOSMap } from '@/components/ReceivedSOSMap';
import { ReceivedPersonalSafetyInformation } from '@/components/ReceivedPersonalSafetyInformation';
import { describePositionAge, ReceivedSOSDetailController, type ReceivedDetailState } from '@/services/ReceivedSOSDetail';

const labels = { open: 'Attivo', accepted: 'Accettato', closed: 'Chiuso', cancelled: 'Annullato' };
const initial: ReceivedDetailState = { context: null, kind: 'paused', sos: null, lifecycle: null,
  selection: { position: null, lastKnown: false, issue: null }, refreshedAt: null, accepting: false };

export default function NativeReceivedSOSScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const sosId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { session, isInitializing } = useAuth();
  const userId = session?.user.id;
  const focused = useIsFocused();
  const router = useRouter();
  const scroll = useRef<ScrollView>(null);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [state, setState] = useState<ReceivedDetailState>(initial);
  const [navigationError, setNavigationError] = useState(false);
  const controller = useRef<ReceivedSOSDetailController | null>(null);
  if (!controller.current) controller.current = new ReceivedSOSDetailController(setState);
  const allowed = focused && foreground && !isInitializing && !!userId && !!sosId;
  const visible = allowed && state.context?.userId === userId && state.context.sosId === sosId;
  const [mapRequest, setMapRequest] = useState<{ scope: string } | null>(null);
  const mapOwner = useRef<string | null>(null);
  const scope = `${userId}:${sosId}`;
  // Invalidate immediately on render, not only in a passive cleanup effect.
  if (!visible || (state.kind !== 'active' && state.kind !== 'loading')) mapOwner.current = null;
  const showMap = visible && mapOwner.current === scope && mapRequest?.scope === scope &&
    (state.kind === 'active' || state.kind === 'loading');
  const liveContext = useRef({ allowed, userId, sosId, state });
  liveContext.current = { allowed, userId, sosId, state };
  const currentState = () => {
    const current = liveContext.current;
    const identity = current.state.context;
    return current.allowed && identity !== null && identity.userId === current.userId &&
      identity.sosId === current.sosId && current.state.kind === 'active' ? current.state : null;
  };
  const navigating = useRef(false);
  const goBack = () => {
    if (navigating.current) return;
    navigating.current = true;
    try { if (router.canGoBack()) router.back(); else router.replace('/'); }
    catch { navigating.current = false; setNavigationError(true); }
  };

  useEffect(() => {
    const listener = AppState.addEventListener('change', value => {
      if (value !== 'active') controller.current?.configure(null);
      setForeground(value === 'active');
    });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    const current = controller.current!;
    current.configure(allowed && userId && sosId ? { userId, sosId } : null);
    setNavigationError(false);
    return () => current.configure(null);
  }, [allowed, userId, sosId]);
  useEffect(() => {
    if (!focused) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { goBack(); return true; });
    return () => listener.remove();
  });

  const position = visible && state.kind === 'active' ? state.selection.position : null;
  const openNavigator = async () => {
    const point = currentState()?.selection.position;
    if (!point) return;
    try { await Linking.openURL(`https://maps.google.com/?q=${point.latitude},${point.longitude}`); }
    catch { setNavigationError(true); }
  };
  const openMap = () => {
    const verified = currentState();
    if (!verified?.selection.position || `${verified.context?.userId}:${verified.context?.sosId}` !== scope) return;
    controller.current?.openLiveMap();
    mapOwner.current = scope;
    setMapRequest({ scope });
    scroll.current?.scrollTo({ y: 0, animated: false });
  };

  return <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safe}><ScrollView ref={scroll} contentContainerStyle={styles.container}>
    <View style={styles.top}>
      <Text accessibilityRole="header" style={styles.title}>SafeMeLink</Text>
      {visible && state.kind === 'active' && state.sos ?
        <Text style={styles.status}>SOS · {labels[state.sos.sos_status]}</Text> : null}
    </View>
    {showMap ? <ReceivedSOSMap key={scope} authorized={state.kind === 'active'}
      selection={state.selection} trail={state.trail} verifiedAt={state.refreshedAt} /> : null}
    {!userId && !isInitializing ? <Text style={styles.notice}>Accedi per visualizzare questo SOS.</Text> : null}
    {!sosId ? <Text style={styles.notice}>Identificativo SOS non disponibile.</Text> : null}
    {visible && state.kind === 'loading' ? <Text accessibilityLiveRegion="polite" style={styles.notice}>
      {state.accepting ? 'Presa in carico in corso…' : 'Verifica SOS e posizione in corso…'}</Text> : null}
    {visible && state.kind === 'denied' ? <Text style={styles.notice}>SOS non disponibile o accesso non più autorizzato. Aggiornamenti interrotti.</Text> : null}
    {visible && state.kind === 'error' ? <View><Text style={styles.notice}>Impossibile verificare il SOS. I dati protetti non sono mostrati.</Text>
      <Pressable accessibilityRole="button" style={styles.secondary} onPress={() => void controller.current?.refresh()}><Text style={styles.link}>Riprova verifica</Text></Pressable></View> : null}
    {visible && state.kind === 'terminal' ? <View style={styles.card}><Text style={styles.value}>{state.lifecycle ? labels[state.lifecycle.sos_status] : 'SOS concluso'}</Text>
      <Text style={styles.notice}>Emergenza conclusa: posizione e informazioni protette non sono più disponibili.</Text></View> : null}
    {visible && state.kind === 'active' && state.sos ? <View style={styles.card}>
      {!showMap && state.sos.sender_display_name?.trim() ? <Text style={styles.name}>{state.sos.sender_display_name}</Text> : null}

      {position ? <View style={styles.mapActions}>
        {!showMap ? <>
          <Text style={styles.mapHint}>Segui la posizione su {Platform.OS === 'ios' ? 'Apple Maps' : 'Google Maps'}. Aprendo la mappa condividi l’area visualizzata con il provider.</Text>
          <Pressable accessibilityRole="button" style={styles.liveButton} onPress={openMap}><Text style={styles.liveText}>Apri mappa Live SOS</Text></Pressable>
        </> : null}
        <Pressable accessibilityRole="button" style={styles.navigatorButton} onPress={() => void openNavigator()}><Text style={styles.liveText}>Apri nel navigatore</Text></Pressable>
        <Text style={styles.mapHint}>Il navigatore apre il punto selezionato e non segue automaticamente i nuovi aggiornamenti SOS.</Text>
      </View> : null}
      {state.sos.sos_status === 'open' ? <Pressable accessibilityRole="button" style={styles.primary} onPress={() => { if (currentState()) void controller.current?.accept(); }}><Text style={styles.buttonText}>Prendi in carico SOS</Text></Pressable> : null}
      {state.lifecycle?.accepted_by_me ? <Text style={styles.notice}>Hai preso in carico questo SOS.</Text> : null}
    </View> : null}

    {visible && state.kind === 'active' && state.sos ? <View style={styles.card}>
      {showMap && state.sos.sender_display_name?.trim() ? <Text style={styles.name}>{state.sos.sender_display_name}</Text> : null}
      <Text style={styles.label}>Data e ora SOS</Text><Text style={styles.value}>{new Date(state.sos.event_time).toLocaleString()}</Text>
      <Text style={styles.label}>{state.selection.lastKnown ? 'Ultima posizione conosciuta' : 'Posizione'}</Text>
      <Text style={styles.value}>{position ? `${position.latitude}, ${position.longitude}` : 'Posizione utilizzabile non disponibile.'}</Text>
      {position && !showMap ? <>
        <Text style={styles.label}>Rilevazione GPS</Text>
        <Text style={styles.value}>{position.observedAt ? new Date(position.observedAt).toLocaleString() : 'Non disponibile'}</Text>
        <Text style={styles.notice}>{describePositionAge(position.observedAt, state.refreshedAt ?? Date.now())}</Text>
        <Text style={styles.label}>Accuratezza GPS</Text><Text style={styles.value}>{!position.accuracy ? 'Non disponibile' : `Circa ±${Math.ceil(position.accuracy)} m`}</Text>
      </> : null}
      {state.selection.issue ? <Text style={styles.notice}>{state.selection.issue === 'future'
        ? 'Timestamp futuro anomalo: aggiornamento non utilizzato.' : state.selection.issue === 'unchanged'
          ? 'Nessuna nuova rilevazione GPS: è mostrata l’ultima posizione conosciuta.'
          : 'Aggiornamento assente, non valido o fuori ordine: non è una nuova posizione.'}</Text> : null}
      {state.selection.issue === 'future' && state.sos.location_updated_at ? <Text style={styles.value}>Timestamp anomalo ricevuto: {new Date(state.sos.location_updated_at).toLocaleString()}</Text> : null}
      <Text style={styles.label}>Ultima verifica SOS</Text><Text style={styles.value}>{state.refreshedAt ? new Date(state.refreshedAt).toLocaleString() : 'Non disponibile'}</Text>
      <Text style={styles.notice}>La verifica SOS non indica un nuovo rilevamento GPS.</Text>
      <Text style={styles.label}>Riferimento evento</Text><Text style={styles.value}>{state.sos.sos_id.slice(0, 8).toUpperCase()}</Text>
      <ReceivedEmergencyInformation dark key={`${userId}:${sosId}`} sosId={state.sos.sos_id} snapshot={state.sos} />
      {Platform.OS === 'android' && <ReceivedPersonalSafetyInformation key={`private:${userId}:${sosId}`} sosId={state.sos.sos_id} snapshot={state.sos} />}
    </View> : null}
    {navigationError ? <Text style={styles.notice}>Impossibile completare la navigazione. Riprova.</Text> : null}
    <Pressable accessibilityRole="button" style={styles.secondary} onPress={goBack}><Text style={styles.link}>Indietro</Text></Pressable>
  </ScrollView></SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#07162b' },
  container: { flexGrow: 1, paddingHorizontal: 14, paddingBottom: 24 },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 14 },
  title: { color: '#f5fbff', fontSize: 23, fontWeight: '800' },
  status: { color: '#fff', fontSize: 16, fontWeight: '800', backgroundColor: '#b41c38', paddingVertical: 7, paddingHorizontal: 14, borderRadius: 22 },
  card: { backgroundColor: '#102841', borderRadius: 18, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#24445f' },
  name: { color: '#fff', fontSize: 22, fontWeight: '800' },
  label: { color: '#a9c7df', fontSize: 14, fontWeight: '600', marginTop: 12 },
  value: { color: '#f5fbff', fontSize: 17, fontWeight: '600', marginTop: 4, fontVariant: ['tabular-nums'] },
  notice: { color: '#d1e4f4', fontSize: 15, lineHeight: 22, marginTop: 8 },
  mapActions: { gap: 10, marginTop: 10 },
  mapHint: { color: '#bfd6e9', fontSize: 14, lineHeight: 20 },
  liveButton: { backgroundColor: '#40edd8', minHeight: 52, borderRadius: 14, padding: 14, justifyContent: 'center' },
  liveText: { color: '#032033', fontSize: 17, fontWeight: '800', textAlign: 'center' },
  navigatorButton: { backgroundColor: '#40edd8', minHeight: 50, borderRadius: 14, padding: 12, justifyContent: 'center' },
  primary: { backgroundColor: '#b41c38', minHeight: 50, borderRadius: 14, padding: 14, marginTop: 16 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '800', textAlign: 'center' },
  secondary: { minHeight: 48, padding: 14, marginTop: 14 },
  link: { color: '#63f1df', fontSize: 16, fontWeight: '700', textAlign: 'center' },
});

import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Modal, Platform, Pressable, StyleSheet, Text, UIManager, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type MapView from 'react-native-maps';
import { describePositionAge, POSITION_STALE_AFTER_MS, type PositionSelection, type ReceivedPosition } from '@/services/ReceivedSOSDetail';

type SDK = typeof import('react-native-maps');
type Props = { trail?: ReceivedPosition[]; authorized: boolean; selection: PositionSelection; verifiedAt: number | null };
const unavailable = 'Cartografia non disponibile. Puoi usare “Apri nel navigatore”.';

class MapBoundary extends Component<{ children: ReactNode; onFailure: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? <Text style={styles.notice}>{unavailable}</Text> : this.props.children; }
}

// Keep the timestamp across authorization checks, but never retain a coordinate here.
function useFixWave(time: number | null, eligible: boolean) {
  const previous = useRef<number | null>(null);
  const [reduceMotion, setReduceMotion] = useState(true);
  const [wave, setWave] = useState<{ time: number; step: number } | null>(null);

  useEffect(() => {
    let current = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      changed = true;
      if (current) setReduceMotion(value);
    });
    AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (current && !changed) setReduceMotion(value);
    }).catch(() => {});
    return () => { current = false; subscription.remove(); };
  }, []);

  useEffect(() => {
    setWave(null);
    if (time === null) return;
    const observed = time;
    const prior = previous.current;
    if (prior !== null && time <= prior) return;
    previous.current = time;
    if (prior === null || !eligible || reduceMotion) return;

    let step = 0;
    let timer: ReturnType<typeof setTimeout>;
    function advance() {
      if (step === 12) { setWave(null); return; }
      setWave({ time: observed, step });
      step += 1;
      timer = setTimeout(advance, 65);
    }
    advance();
    return () => clearTimeout(timer);
  }, [time, eligible, reduceMotion]);

  return eligible && !reduceMotion && wave && wave.time === time ? wave.step : undefined;
}

// Mounted only after an explicit action in an authorized native SOS detail.
// No GPS acquisition, transport, polling, persistent cache or provider metadata.
export function ReceivedSOSMap({ authorized, selection, verifiedAt, trail }: Props) {
  const [sdk, setSDK] = useState<SDK | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [following, setFollowing] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const viewId = useRef(0);
  const surfaceId = viewId.current;
  const resize = (next: boolean) => {
    if (!alive.current || surfaceId !== viewId.current || (next && !current.current.authorized)) return;
    viewId.current++;
    setFailed(false);
    setReady(false);
    lastCenter.current = null;
    manual.current = false;
    setFollowing(true);
    setExpanded(next);
  };
  const manual = useRef(false);
  const map = useRef<MapView | null>(null);
  const lastCenter = useRef<{ latitude: number; longitude: number } | null>(null);
  const alive = useRef(true);
  const current = useRef({ authorized, position: selection.position });
  current.current = { authorized, position: authorized ? selection.position : null };
  useEffect(() => {
    alive.current = true;
    try {
      if ((Platform.OS !== 'ios' && Platform.OS !== 'android') ||
        (Platform.OS === 'android' && Constants.expoConfig?.extra?.androidMapsConfigured !== true) ||
        !UIManager.getViewManagerConfig('AIRMap')) {
        setFailed(true);
      } else {
        // Do not load/register the native map SDK when the key/capability is absent.
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- Intentional lazy native registration after explicit map consent and capability checks.
        setSDK(require('react-native-maps') as SDK);
      }
    } catch { setFailed(true); }
    return () => { alive.current = false; map.current = null; lastCenter.current = null; current.current = { authorized: false, position: null }; };
  }, []);
  useEffect(() => {
    if (!sdk || ready || failed) return;
    const timer = setTimeout(() => { if (alive.current && surfaceId === viewId.current) setFailed(true); }, 10_000);
    return () => clearTimeout(timer);
  }, [sdk, ready, failed, surfaceId]);
  const latitude = authorized ? selection.position?.latitude : undefined;
  const longitude = authorized ? selection.position?.longitude : undefined;
  useEffect(() => {
    const point = current.current.position;
    if (!alive.current || !current.current.authorized || !point || !ready || !following || manual.current || failed) return;
    if (lastCenter.current?.latitude === point.latitude && lastCenter.current.longitude === point.longitude) return;
    // Partial camera update preserves the user's zoom. Never force a region every render.
    try {
      map.current?.animateCamera({ center: { latitude: point.latitude, longitude: point.longitude } }, { duration: 300 });
      lastCenter.current = { latitude: point.latitude, longitude: point.longitude };
    }
    catch { setFailed(true); }
  }, [latitude, longitude, ready, following, failed, authorized]);
  const recenter = () => {
    const point = current.current.position;
    if (!alive.current || surfaceId !== viewId.current || !current.current.authorized || !point || !ready || failed) return;
    manual.current = false;
    setFollowing(true);
    try {
      map.current?.animateCamera({ center: { latitude: point.latitude, longitude: point.longitude } }, { duration: 300 });
      lastCenter.current = { latitude: point.latitude, longitude: point.longitude };
    }
    catch { setFailed(true); }
  };
  const manualMove = () => {
    if (alive.current && surfaceId === viewId.current && current.current.authorized) {
      manual.current = true;
      setFollowing(false);
    }
  };
  const NativeMap = sdk?.default;
  const Marker = sdk?.Marker;
  const Polyline = sdk?.Polyline;
  const Circle = sdk?.Circle;
  const point = authorized ? selection.position : null;
  const now = verifiedAt ?? Date.now();
  const rawTime = point?.observedAt ? Date.parse(point.observedAt) : NaN;
  const fixTime = Number.isFinite(rawTime) && rawTime <= now ? rawTime : null;
  const recent = fixTime !== null && now - fixTime < POSITION_STALE_AFTER_MS;
  const step = useFixWave(fixTime, recent && !selection.lastKnown && !selection.issue && ready && !failed);
  const accuracy = point?.accuracy;
  const hasAccuracy = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0;
  const fresh = recent && (!selection.issue || selection.issue === 'unchanged');
  const status = !point ? 'Posizione assente' : fixTime === null ? 'Ora GPS incerta' :
    !recent ? 'Posizione obsoleta' : !fresh ? 'Ultimo punto valido' :
    'GPS recente';
  const route = fresh && trail && trail.length > 1 ? trail.map(({ latitude, longitude }) => ({ latitude, longitude })) : [];
  const surface = (
    <MapBoundary onFailure={() => { if (alive.current && surfaceId === viewId.current) setFailed(true); }}>
      <View style={expanded ? styles.large : styles.frame} onStartShouldSetResponderCapture={(event) => {
        if (event.nativeEvent.touches.length >= 2) manualMove();
        return false;
      }}>
        <View style={StyleSheet.absoluteFill} pointerEvents={authorized && ready ? 'auto' : 'none'}
          importantForAccessibility={authorized && ready ? 'auto' : 'no-hide-descendants'}
          accessibilityElementsHidden={!authorized || !ready}>
          {NativeMap && Marker ? <NativeMap ref={map} style={StyleSheet.absoluteFill} provider={Platform.OS === 'android' ? sdk.PROVIDER_GOOGLE : undefined}
            initialRegion={point ? { latitude: point.latitude, longitude: point.longitude, latitudeDelta: 0.01, longitudeDelta: 0.01 } : undefined}
            userInterfaceStyle="light"
            showsUserLocation={false} showsMyLocationButton={false} followsUserLocation={false} toolbarEnabled={false}
            onMapReady={() => { if (alive.current && surfaceId === viewId.current) setReady(true); }} onPanDrag={manualMove}
            onRegionChangeComplete={(_region, details) => { if (details?.isGesture) manualMove(); }}>
            {point && Polyline && route.length > 1 ?
              <Polyline coordinates={route} strokeColor="#1262d5" strokeWidth={4} lineDashPattern={[5, 9]} /> : null}
            {point && Circle && hasAccuracy &&
              <Circle center={{ latitude: point.latitude, longitude: point.longitude }} radius={accuracy}
                fillColor="rgba(43, 120, 236, 0.16)" strokeColor="#14728d" strokeWidth={1} />}
            {point && Circle && step !== undefined ?
              <Circle center={{ latitude: point.latitude, longitude: point.longitude }}
                radius={8 + step * 3} strokeWidth={2} fillColor="transparent"
                strokeColor={`rgba(225, 28, 64, ${(12 - step) / 12})`} /> : null}
            {point ? <Marker pinColor={fresh ? '#dc183a' : '#b96000'} coordinate={{ latitude: point.latitude, longitude: point.longitude }} title="Posizione SOS" /> : null}
          </NativeMap> : null}
        </View>
        {authorized && point && ready ? <View style={styles.controls}>
          <Pressable accessibilityRole="button" style={styles.button} onPress={recenter}>
            <Ionicons accessible={false} name="locate-outline" size={19} color="#effbff" /><Text style={styles.buttonText}>Ricentra</Text>
          </Pressable>
          {!expanded ? <Pressable accessibilityRole="button" style={styles.button} onPress={() => resize(true)}>
            <Ionicons accessible={false} name="expand-outline" size={19} color="#effbff" /><Text style={styles.buttonText}>Espandi</Text>
          </Pressable> : null}
        </View> : null}
        {!authorized || !ready || !point ? <View style={styles.cover} accessibilityLiveRegion="polite">
          <Text style={styles.notice}>{!authorized ? 'Verifica autorizzazione in corso. Posizione nascosta.' : !point ? 'Posizione non disponibile.' : 'Caricamento cartografia…'}</Text>
        </View> : null}
      </View>
    </MapBoundary>
  );
  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.title}>Mappa Live SOS</Text>
    {failed ? <View>
      <Text style={styles.notice}>{unavailable}</Text>
      {sdk && authorized && point ? <Pressable accessibilityRole="button" style={styles.button} onPress={() => resize(false)}>
        <Text style={styles.buttonText}>Riprova mappa</Text>
      </Pressable> : null}
    </View> : expanded ?
      <Modal visible animationType="none" onRequestClose={() => resize(false)}>
        <SafeAreaProvider><SafeAreaView style={styles.full}>
          <View style={styles.bar}>
            <Text style={[styles.summary, !fresh && styles.uncertain]}>{authorized ? status : 'Verifica SOS…'}</Text>
            <Pressable accessibilityRole="button" style={styles.button} onPress={() => resize(false)}>
              <Ionicons accessible={false} name="contract-outline" size={19} color="#effbff" /><Text style={styles.buttonText}>Riduci</Text>
            </Pressable>
          </View>
          {surface}
          {point ? <Text style={styles.notice}>{describePositionAge(point.observedAt, now)}{hasAccuracy ? ' · ±' + Math.ceil(accuracy) + ' m' : ''}</Text> : null}
        </SafeAreaView></SafeAreaProvider>
      </Modal> : surface}
    {authorized && point ? <>
      <View style={styles.readout}>
        <View style={styles.line}>
          <Text style={[styles.summary, !fresh && styles.uncertain]}>● {status}</Text>
          <Text style={[styles.age, !fresh && styles.uncertain]}>{describePositionAge(point.observedAt, now)}</Text>
        </View>
        <View style={styles.metrics}>
          <View style={styles.metric}><Text style={styles.label}>Ora GPS</Text>
            <Text style={styles.value}>{fixTime === null ? 'Non disponibile' : new Date(fixTime).toLocaleTimeString('it-IT')}</Text>
            {fixTime !== null ? <Text style={styles.date}>{new Date(fixTime).toLocaleDateString('it-IT')}</Text> : null}
          </View>
          <View style={styles.metric}><Text style={styles.label}>Precisione stimata</Text>
            <Text style={styles.value}>{hasAccuracy ? (accuracy < 1 ? 'Meno di 1 m' : `±${Math.round(accuracy)} m`) : 'Non disponibile'}</Text>
          </View>
        </View>
      </View>
      {!failed && ready && hasAccuracy ? <Text style={styles.caption}>Area azzurra · precisione GPS stimata.</Text> : null}
      {!failed && ready && route.length > 1 ? <Text style={styles.caption}>Traccia indicativa · {route.length} rilevamenti della sessione. I segmenti collegano i punti GPS.</Text> : null}
      {!failed && ready ? <Text style={styles.notice}>{following ? 'Centratura automatica' : 'Esplorazione manuale · Tocca Ricentra per seguire il punto.'}</Text> : null}
    </> : null}
  </View>;
}

const styles = StyleSheet.create({
  card: { padding: 10, marginBottom: 12, backgroundColor: '#0b1c34', borderRadius: 22, borderWidth: 1, borderColor: '#26445e' },
  title: { fontSize: 20, fontWeight: '800', color: '#f5faff' },
  frame: { height: 370, marginTop: 14, overflow: 'hidden', borderRadius: 14, backgroundColor: '#122943' },
  cover: { ...StyleSheet.absoluteFillObject, backgroundColor: '#122943', padding: 20, justifyContent: 'center' },
  readout: { marginTop: 14, paddingHorizontal: 4 },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  age: { color: '#eef7ff', fontSize: 16, fontWeight: '600', flexShrink: 1 },
  uncertain: { color: '#ffd394' },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  metric: { flexGrow: 1, flexBasis: 126, backgroundColor: '#142f49', borderColor: '#305e88', borderWidth: 1, borderRadius: 12, padding: 12 },
  label: { color: '#b8ccdb', fontSize: 13, fontWeight: '600' },
  value: { color: '#fff', fontSize: 18, fontWeight: '700', marginTop: 4, fontVariant: ['tabular-nums'] },
  date: { color: '#c4d5e0', fontSize: 13, marginTop: 2 },
  caption: { color: '#b8ccdb', fontSize: 13, lineHeight: 19, marginTop: 8 },
  notice: { color: '#d2e0eb', fontSize: 15, lineHeight: 22, marginTop: 10 },
  large: { flex: 1, overflow: 'hidden', borderRadius: 16 },
  full: { flex: 1, backgroundColor: '#07162b', padding: 10 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 8 },
  controls: { position: 'absolute', top: 10, right: 10, gap: 6, maxWidth: '75%' },
  summary: { color: '#53f1d5', fontWeight: '800', fontSize: 18, flexShrink: 1 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 14, backgroundColor: '#0a213c', borderWidth: 1, borderColor: '#446586' },
  buttonText: { flexShrink: 1, color: '#f5fbff', fontSize: 16, fontWeight: '700', textAlign: 'center' },
});

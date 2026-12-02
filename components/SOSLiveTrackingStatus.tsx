import { useEffect, useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { liveTrackingStatus, SOS_GPS_SILENCE_MS } from '@/services/SOSLiveLocationService';

const labels = {
  starting: 'Avvio del GPS in corso.',
  background: 'Aggiornamenti GPS in background richiesti.',
  foreground: 'La posizione si aggiorna solo con SafeMeLink visibile. Tieni aperta l’app.',
  permission: 'Per aggiornare la posizione, autorizza SafeMeLink a usare la posizione nelle impostazioni.',
  unavailable: 'Il servizio GPS non è partito. Riapri SafeMeLink per riprovare.',
};

export function SOSLiveTrackingStatus({ userId, sosId }: { userId: string; sosId: string }) {
  const snapshot = useSyncExternalStore(liveTrackingStatus.subscribe, liveTrackingStatus.get, liveTrackingStatus.get);
  const state = snapshot?.userId === userId && snapshot.sosId === sosId ? snapshot : null;
  const [now, setNow] = useState(Date.now);
  const [settingsError, setSettingsError] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const stale = state && now - (state.lastFixAt ?? state.startedAt) > SOS_GPS_SILENCE_MS;
  const time = (value: number | null) => value === null ? 'in attesa' : new Date(value).toLocaleTimeString();
  return (
    <View style={styles.group}>
      <Text style={styles.title}>Aggiornamenti posizione SOS</Text>
      <Text style={styles.text}>{labels[state?.mode ?? 'starting']}</Text>
      {state && <>
        <Text style={styles.text}>Ultimo rilevamento GPS: {time(state.lastFixAt)}</Text>
        <Text style={styles.text}>Ultima conferma di salvataggio: {time(state.lastAckAt)}</Text>
        {stale && <Text style={styles.text}>Da oltre due minuti manca un nuovo rilevamento GPS valido.</Text>}
        {state.uploadFailed && <Text style={styles.text}>Invio della posizione non confermato. Controlla la connessione.</Text>}
        {state.mode === 'permission' && <Pressable accessibilityRole="button"
          onPress={() => { void Linking.openSettings().catch(() => setSettingsError(true)); }}>
          <Text style={styles.action}>Apri impostazioni dell’app</Text>
        </Pressable>}
        {state.mode === 'permission' && settingsError && <Text style={styles.text}>Apri Impostazioni, SafeMeLink, Posizione.</Text>}
      </>}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginVertical: 8, gap: 4 },
  title: { color: 'white', fontWeight: '700' },
  text: { color: 'white' },
  action: { color: 'white', textDecorationLine: 'underline', paddingVertical: 8 },
});

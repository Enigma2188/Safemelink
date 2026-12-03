import { useIsFocused } from '@react-navigation/native';
import { Link } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useAuth } from '@/backend/auth/AuthProvider';
import { ReceivedSOSRepository } from '@/backend/repositories/ReceivedSOSRepository';

type ActiveRows = Awaited<ReturnType<typeof ReceivedSOSRepository.listActive>>;
type Result = { status: 'loading' | 'error' } | { status: 'ready'; rows: ActiveRows };

function ActiveInbox() {
  const [result, setResult] = useState<Result>({ status: 'loading' });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    ReceivedSOSRepository.listActive().then(
      (rows) => { if (current) setResult({ status: 'ready', rows }); },
      () => { if (current) setResult({ status: 'error' }); },
    );
    return () => { current = false; };
  }, [revision]);

  const refresh = () => {
    setResult({ status: 'loading' });
    setRevision((value) => value + 1);
  };

  return (
    <>
      {result.status === 'loading' && <Text style={styles.message}>Caricamento SOS ricevuti…</Text>}
      {result.status === 'error' && <Text style={styles.message}>Impossibile aggiornare gli SOS ricevuti. Controlla la connessione e riprova.</Text>}
      {result.status === 'ready' && !result.rows.length && <Text style={styles.message}>Nessun SOS ricevuto attivo.</Text>}
      {result.status === 'ready' && result.rows.map((row) => {
        const reference = row.sos_id.slice(0, 8).toUpperCase();
        return (
          <Link key={row.sos_id} href={{ pathname: '/sos/[id]', params: { id: row.sos_id } }} asChild>
            <Pressable accessibilityRole="button" style={styles.card}>
              <Text style={styles.title}>SOS · {reference}</Text>
              <Text style={styles.message}>{new Date(row.event_time).toLocaleString('it-IT')}</Text>
              <Text style={styles.action}>Apri emergenza</Text>
            </Pressable>
          </Link>
        );
      })}
      {result.status !== 'loading' && (
        <Pressable accessibilityRole="button" onPress={refresh} style={styles.refresh}>
          <Text style={styles.action}>{result.status === 'error' ? 'Riprova' : 'Aggiorna elenco'}</Text>
        </Pressable>
      )}
    </>
  );
}

export default function ReceivedEmergenciesScreen() {
  const { session, isInitializing } = useAuth();
  const focused = useIsFocused();
  const [appState, setAppState] = useState(AppState.currentState);
  useEffect(() => {
    const listener = AppState.addEventListener('change', setAppState);
    setAppState(AppState.currentState);
    return () => listener.remove();
  }, []);
  const userId = session?.user.id;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View>
        {isInitializing && <Text style={styles.message}>Verifica account in corso…</Text>}
        {!isInitializing && !userId && <Text style={styles.message}>Accedi per vedere i tuoi SOS ricevuti.</Text>}
        {!isInitializing && userId && focused && appState === 'active' && <ActiveInbox key={userId} />}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#080D20' },
  content: { padding: 20, paddingBottom: 48 },
  card: { backgroundColor: '#142640', borderRadius: 16, padding: 18, marginBottom: 12, gap: 6 },
  title: { color: '#F7FAFF', fontSize: 20, fontWeight: '700' },
  message: { color: '#DAE4F6', fontSize: 16 },
  action: { color: '#79D4FF', fontSize: 16, fontWeight: '700' },
  refresh: { minHeight: 48, justifyContent: 'center', alignItems: 'center', marginTop: 12 },
});

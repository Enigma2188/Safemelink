import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuth } from '@/backend/auth/AuthProvider';
import { NetworkExplorer } from '@/components/NetworkExplorer';
import { NetworkReportPanel } from '@/components/NetworkReportPanel';
import { KeyboardSafeScrollView as ScrollView, KeyboardSafeTextInput as TextInput } from '@/components/KeyboardSafeForm';
import type { NetworkConfirmationKind, NetworkReportCategory } from '@/backend/database.types';
import { BackendError } from '@/backend/errors/BackendError';
import { RemoteRequestTimeoutError } from '@/backend/remoteRequest';
import {
  LocationPermissionError,
  LocationTimeoutError,
  LocationUnavailableError,
} from '@/services/LocationService';
import {
  getNetworkCategoryLabel,
  NETWORK_CATEGORIES,
  NETWORK_FEED_RADIUS_METERS,
  NETWORK_FEED_RADIUS_OPTIONS,
  type NetworkFeedReport,
  type NetworkFeedCursor,
  type NetworkOnboardingStatus,
} from '@/services/NetworkModels';
import { NetworkService } from '@/services/NetworkService';
import { NETWORK_PILOT } from '@/services/NetworkPilotConfig';

const reportIcons = {
  SUSPICIOUS_ACTIVITY: 'eye-outline',
  DISTURBANCE_OR_DANGER: 'alert-circle-outline',
  UNSAFE_AREA: 'location-outline',
  URBAN_HAZARD: 'construct-outline',
  OTHER_SAFETY: 'shield-outline',
} as const satisfies Record<NetworkReportCategory, keyof typeof Ionicons.glyphMap>;

const categoryColors = {
  SUSPICIOUS_ACTIVITY: { background: '#382E54', ink: '#DBC4FF' },
  DISTURBANCE_OR_DANGER: { background: '#4C2936', ink: '#FFBCC6' },
  UNSAFE_AREA: { background: '#263E59', ink: '#A8D9FF' },
  URBAN_HAZARD: { background: '#4A3929', ink: '#FFD098' },
  OTHER_SAFETY: { background: '#1C4246', ink: '#A5E8E3' },
} as const satisfies Record<NetworkReportCategory, { background: string; ink: string }>;

const friendlyError = (fallback: string) => (error: unknown) => {
  if (error instanceof LocationPermissionError) {
    return 'Autorizza SafeMeLink ad accedere alla posizione, poi riprova.';
  }
  if (error instanceof LocationUnavailableError) {
    return 'Attiva la posizione sul dispositivo, poi riprova.';
  }
  if (error instanceof LocationTimeoutError) {
    return 'La posizione non è arrivata in tempo. Controlla il GPS e riprova.';
  }
  if (error instanceof RemoteRequestTimeoutError) {
    return 'Il servizio NETWORK non risponde. Riprova tra poco.';
  }
  if (error instanceof BackendError) {
    if (error.category === 'backend_unavailable') {
      return 'Il servizio NETWORK deve essere aggiornato. Riprova dopo l’aggiornamento.';
    }
    if (error.category === 'unauthenticated') return 'Sessione scaduta. Accedi di nuovo.';
    if (error.category === 'forbidden') return 'Questa operazione NETWORK non è disponibile per il tuo account.';
    if (error.category === 'network') return 'Connessione non disponibile. Riprova tra poco.';
  }
  return fallback;
};

const formatRadius = (meters: number) => meters >= 1_000
  ? `${(meters / 1_000).toFixed(1).replace('.0', '').replace('.', ',')} km`
  : `${meters} m`;

export function NetworkScreen() {
  const router = useRouter();
  const { session } = useAuth();
  const userId = session?.user.id ?? null;
  const mountedRef = useRef(true);
  const accountRef = useRef(userId);
  accountRef.current = userId;
  const generationRef = useRef(0);
  const requestRef = useRef(0);
  const actionRef = useRef(false);
  const [onboarding, setOnboarding] = useState<NetworkOnboardingStatus | null>(null);
  const [reports, setReports] = useState<NetworkFeedReport[]>([]);
  const [dataOwner, setDataOwner] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<NetworkFeedCursor | null>(null);
  const [selectedReport, setSelectedReport] = useState<NetworkFeedReport | null>(null);
  const [feedRadius, setFeedRadius] = useState(NETWORK_FEED_RADIUS_METERS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [nickname, setNickname] = useState('');
  const [phone, setPhone] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [category, setCategory] = useState<NetworkReportCategory>('SUSPICIOUS_ACTIVITY');
  const [description, setDescription] = useState('');
  const [publishMessage, setPublishMessage] = useState<string | null>(null);

  const isCurrent = useCallback((expectedUser: string, generation: number, request?: number) => (
    mountedRef.current
    && accountRef.current === expectedUser
    && generationRef.current === generation
    && (request === undefined || requestRef.current === request)
  ), []);

  const load = useCallback(async (showSpinner = true) => {
    const expectedUser = userId;
    const generation = generationRef.current;
    const request = ++requestRef.current;
    if (!expectedUser) {
      setOnboarding(null);
      setReports([]);
      setLoading(false);
      return;
    }
    if (showSpinner) setLoading(true);
    try {
      const status = await NetworkService.getMyNetworkOnboardingStatus();
      if (!isCurrent(expectedUser, generation, request)) return;
      setOnboarding(status);
      setDataOwner(expectedUser);
      setLoadError(null);
      setFirstName(status.firstName ?? '');
      setLastName(status.lastName ?? '');
      setNickname(status.nickname ?? '');
      setPhone(status.phone ?? '');
      if (!status.eligible || status.restrictionStatus === 'FULL_NETWORK_BLOCKED') {
        setReports([]);
        return;
      }
      const savedRadius = await NetworkService.getFeedRadius();
      if (!isCurrent(expectedUser, generation, request)) return;
      const feed = await NetworkService.loadFeed(savedRadius);
      if (isCurrent(expectedUser, generation, request)) {
        setFeedRadius(savedRadius);
        setReports(feed.reports);
        setNextCursor(feed.nextCursor);
      }
    } catch (error) {
      if (isCurrent(expectedUser, generation, request)) {
        setReports([]); setNextCursor(null);
        setLoadError(friendlyError('Impossibile caricare NETWORK. Riprova tra poco.')(error));
      }
    } finally {
      if (isCurrent(expectedUser, generation, request)) setLoading(false);
    }
  }, [isCurrent, userId]);

  useEffect(() => {
    mountedRef.current = true;
    generationRef.current += 1;
    requestRef.current += 1;
    actionRef.current = false;
    setOnboarding(null);
    setReports([]);
    setDataOwner(null); setNextCursor(null); setSelectedReport(null); setComposerOpen(false); setDescription('');
    setFeedRadius(NETWORK_FEED_RADIUS_METERS);
    setMessage(null);
    setLoadError(null);
    setFirstName('');
    setLastName('');
    setNickname('');
    setPhone('');
    setPublishMessage(null);
    setBusy(false);
    void load();
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      requestRef.current += 1;
      actionRef.current = false;
    };
  }, [load]);

  const loadMore = async () => {
    if (!userId || !nextCursor || loading || actionRef.current || reports.length >= NETWORK_PILOT.maxLoadedReports) return;
    const expectedUser = userId, generation = generationRef.current, request = ++requestRef.current;
    actionRef.current = true; setBusy(true);
    try {
      const page = await NetworkService.loadFeed(feedRadius, nextCursor);
      if (!isCurrent(expectedUser, generation, request)) return;
      setReports(old => [...new Map([...old, ...page.reports].map(report => [report.id, report])).values()].slice(0, NETWORK_PILOT.maxLoadedReports));
      setNextCursor(page.nextCursor); setLoadError(null);
    } catch (error) {
      if (isCurrent(expectedUser, generation, request)) { setReports([]); setNextCursor(null); setLoadError(friendlyError('Caricamento non riuscito. Aggiorna il feed.')(error)); }
    } finally {
      if (isCurrent(expectedUser, generation)) { actionRef.current = false; setBusy(false); }
    }
  };

  const runAction = useCallback(async (
    operation: () => Promise<unknown>,
    success: string,
    onSuccess?: () => void,
    onFeedback?: (feedback: string) => void,
  ) => {
    if (actionRef.current || !userId) return;
    const expectedUser = userId;
    const generation = generationRef.current;
    actionRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await operation();
      if (!isCurrent(expectedUser, generation)) return;
      onSuccess?.();
      (onFeedback ?? setMessage)(success);
      await load(false);
    } catch (error) {
      if (isCurrent(expectedUser, generation)) {
        (onFeedback ?? setMessage)(
          friendlyError('Operazione non riuscita. Riprova tra poco.')(error),
        );
      }
    } finally {
      if (isCurrent(expectedUser, generation)) {
        actionRef.current = false;
        setBusy(false);
      }
    }
  }, [isCurrent, load, userId]);

  const acceptTerms = () => onboarding && void runAction(
    () => NetworkService.acceptCurrentTerms(onboarding),
    'Condizioni NETWORK accettate.',
  );

  const saveIdentity = () => {
    const phoneDigits = phone.replace(/[^0-9]/g, '');
    if (firstName.trim().length < 2 || lastName.trim().length < 2
      || nickname.trim().length < 2 || phoneDigits.length < 6 || phoneDigits.length > 15) {
      setMessage('Completa nome, cognome, nickname e numero di telefono.');
      return;
    }
    void runAction(
      () => NetworkService.updateIdentity({ firstName, lastName, nickname, phone }),
      'Dati NETWORK aggiornati.',
    );
  };

  const publish = () => {
    const clean = description.trim();
    if (clean.length < 10 || clean.length > 500) {
      setPublishMessage('Descrivi la situazione usando da 10 a 500 caratteri.');
      return;
    }
    Keyboard.dismiss();
    setPublishMessage(null);
    void runAction(
      () => NetworkService.createReport(category, clean),
      'Segnalazione pubblicata.',
      () => {
        setDescription('');
        setComposerOpen(false);
      },
      setPublishMessage,
    );
  };

  const respond = (reportId: string, kind: NetworkConfirmationKind) => void runAction(
    () => NetworkService.respond(reportId, kind),
    kind === 'CONFIRMED' ? 'Segnalazione confermata.' : 'Indicazione aggiornata.',
  );

  const changeFeedRadius = (radiusMeters: number) => {
    if (radiusMeters === feedRadius) return;
    void runAction(
      () => NetworkService.setFeedRadius(radiusMeters),
      `Raggio NETWORK aggiornato a ${formatRadius(radiusMeters)}.`,
      () => {
        setFeedRadius(radiusMeters);
        setReports([]);
        setNextCursor(null);
        setLoading(true);
      },
    );
  };

  const resolve = (reportId: string) => void runAction(
    () => NetworkService.resolve(reportId),
    'Segnalazione conclusa.',
  );

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Pressable accessibilityLabel="Torna indietro" hitSlop={12} onPress={() => (
          router.canGoBack() ? router.back() : router.replace('/(tabs)')
        )} style={styles.iconButton}>
          <Ionicons color="#A9E4FF" name="arrow-back" size={24} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.headerTitle}>SafeMeLink <Text style={{ color: '#79E4F5' }}>NETWORK</Text></Text>
          <Text style={styles.headerSubtitle}>Segnalazioni della comunità</Text>
        </View>
        <Pressable accessibilityLabel="Aggiorna NETWORK" disabled={busy || loading} hitSlop={12} onPress={() => void load()} style={styles.iconButton}>
          <Ionicons color="#A9E4FF" name="refresh" size={22} />
        </Pressable>
      </View>

      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScrollView
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          contentContainerStyle={styles.content}
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} tintColor="#45B7FF" />}>
          {(!onboarding?.eligible || dataOwner !== userId) && <View style={styles.hero}>
            <Ionicons accessible={false} color="#79E4F5" name="people-outline" size={28} />
            <Text style={styles.title}>Le segnalazioni vicino a te</Text>
            <Text style={styles.body}>Leggi gli aggiornamenti della comunità o segnala un fatto che hai osservato.</Text>
          </View>}

          {message ? (
            <View accessibilityLiveRegion="polite" style={styles.message}>
              <Text style={styles.messageText}>{message}</Text>
              <Pressable accessibilityLabel="Chiudi messaggio" onPress={() => setMessage(null)}><Ionicons color="#52627A" name="close" size={20} /></Pressable>
            </View>
          ) : null}

          {loadError ? (
            <View accessibilityLiveRegion="polite" style={styles.message}>
              <Text style={styles.messageText}>{loadError}</Text>
              <PrimaryButton compact disabled={loading} label="RIPROVA" onPress={() => void load()} />
            </View>
          ) : null}

          {!userId ? (
            <View style={styles.card}><Text style={styles.cardTitle}>Accedi per usare NETWORK</Text><Text style={styles.body}>Le segnalazioni sono riservate agli account verificati.</Text></View>
          ) : null}

          {userId && dataOwner === userId && onboarding && !onboarding.eligible ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Completa il tuo account</Text>
              <Requirement ok={onboarding.emailVerified} text="Email verificata" />
              <Requirement ok={onboarding.firstNamePresent} text="Nome reale inserito" />
              <Requirement ok={onboarding.lastNamePresent} text="Cognome reale inserito" />
              <Requirement ok={onboarding.nicknamePresent} text="Nickname impostato" />
              <Requirement ok={onboarding.phonePresent} text="Numero di telefono inserito" />
              <Requirement ok={onboarding.termsAccepted} text="Condizioni NETWORK accettate" />
              <Text style={styles.hint}>Nome, cognome e telefono restano dati interni. Nel NETWORK viene mostrato soltanto il nickname.</Text>
              <TextInput autoCapitalize="words" editable={!busy} maxLength={60} onChangeText={setFirstName} placeholder="Nome" placeholderTextColor="#BDD2EE" style={styles.shortInput} value={firstName} />
              <TextInput autoCapitalize="words" editable={!busy} maxLength={60} onChangeText={setLastName} placeholder="Cognome" placeholderTextColor="#BDD2EE" style={styles.shortInput} value={lastName} />
              <TextInput autoCapitalize="none" editable={!busy} maxLength={40} onChangeText={setNickname} placeholder="Nickname pubblico" placeholderTextColor="#BDD2EE" style={styles.shortInput} value={nickname} />
              <TextInput editable={!busy} keyboardType="phone-pad" maxLength={32} onChangeText={setPhone} placeholder="Numero di telefono" placeholderTextColor="#BDD2EE" style={styles.shortInput} value={phone} />
              <PrimaryButton disabled={busy} label="SALVA DATI NETWORK" onPress={saveIdentity} />
              {!onboarding.termsAccepted ? <PrimaryButton disabled={busy} label="ACCETTA LE CONDIZIONI NETWORK" onPress={acceptTerms} /> : null}
              {!onboarding.phoneVerified ? <Text style={styles.hint}>La verifica SMS del telefono è facoltativa in questa versione.</Text> : null}
            </View>
          ) : null}

          {dataOwner === userId && onboarding?.eligible && onboarding.restrictionStatus === 'FULL_NETWORK_BLOCKED' ? (
            <View style={styles.card}><Text style={styles.cardTitle}>NETWORK non disponibile</Text><Text style={styles.body}>L’accesso alla rete è temporaneamente limitato per questo account.</Text></View>
          ) : null}

          {dataOwner === userId && onboarding?.eligible && onboarding.restrictionStatus !== 'FULL_NETWORK_BLOCKED' ? (
            <>
              <View style={styles.hero}>
                <View style={styles.actionRow}>
                  <View style={styles.sectionCopy}>
                    <Text accessibilityRole="header" style={styles.title}>Vicino a te</Text>
                    <Text style={styles.radiusValue}>{formatRadius(feedRadius)}</Text>
                  </View>
                  <View accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.orbit}>
                    <View style={styles.innerOrbit}><Ionicons color="#9BF4E0" name="compass-outline" size={40} /></View>
                  </View>
                </View>
                <Text style={styles.cardTitle}>Scegli il raggio</Text>
                <Text style={styles.hint}>Le segnalazioni mostrano il nickname e la zona approssimativa.</Text>
                <View style={styles.chips}>{NETWORK_FEED_RADIUS_OPTIONS.map((radius) => (
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    accessibilityState={{ selected: feedRadius === radius, disabled: busy }}
                    key={radius}
                    onPress={() => changeFeedRadius(radius)}
                    style={[styles.chip, feedRadius === radius && styles.chipSelected]}>
                    <Text style={[styles.chipText, feedRadius === radius && styles.chipTextSelected]}>{formatRadius(radius)}</Text>
                  </Pressable>
                ))}</View>
                <PrimaryButton
                  disabled={busy || onboarding.restrictionStatus === 'READ_ONLY' || onboarding.restrictionStatus === 'PUBLISH_BLOCKED'}
                  label={composerOpen ? 'CHIUDI' : 'NUOVA SEGNALAZIONE'}
                  onPress={() => {
                    setPublishMessage(null);
                    setComposerOpen((value) => !value);
                  }}
                />
              </View>

              {publishMessage ? (
                <View accessibilityLiveRegion="polite" style={styles.message}>
                  <Text style={styles.messageText}>{publishMessage}</Text>
                  <Pressable accessibilityLabel="Chiudi messaggio pubblicazione" onPress={() => setPublishMessage(null)}>
                    <Ionicons color="#52627A" name="close" size={20} />
                  </Pressable>
                </View>
              ) : null}

              {composerOpen ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Nuova segnalazione</Text>
                  <Text style={styles.hint}>Descrivi fatti osservabili. Non inserire nomi, targhe, indirizzi privati o accuse identificabili. Non usare NETWORK per un’emergenza in corso.</Text>
                  <View style={styles.chips}>{NETWORK_CATEGORIES.map((item) => (
                    <Pressable key={item.value} onPress={() => setCategory(item.value)} style={[styles.chip, category === item.value && styles.chipSelected]}>
                      <Text style={[styles.chipText, category === item.value && styles.chipTextSelected]}>{item.label}</Text>
                    </Pressable>
                  ))}</View>
                  <TextInput
                    accessibilityLabel="Descrizione della segnalazione"
                    maxLength={500}
                    multiline
                    onChangeText={(value) => {
                      setDescription(value);
                      setPublishMessage(null);
                    }}
                    placeholder="Descrivi brevemente la situazione…"
                    placeholderTextColor="#BDD2EE"
                    style={styles.input}
                    value={description}
                  />
                  <Text style={styles.counter}>{description.trim().length}/500</Text>
                  <PrimaryButton disabled={busy} label={busy ? 'PUBBLICAZIONE…' : 'PUBBLICA'} onPress={publish} />
                </View>
              ) : null}

              <NetworkExplorer key={userId} reports={reports} loading={loading} radiusMeters={feedRadius} radiusLabel={formatRadius(feedRadius)} renderReport={report => (
                <View key={report.id} style={styles.card}>
                  <View style={styles.reportHeader}>
                    <View style={styles.categoryCopy}>
                      <View style={[styles.categoryIcon, { backgroundColor: categoryColors[report.category]?.background }]}><Ionicons accessible={false} color={categoryColors[report.category]?.ink ?? '#A7F2FC'} name={reportIcons[report.category] ?? 'shield-outline'} size={19} /></View>
                      <Text style={styles.category}>{getNetworkCategoryLabel(report.category)}</Text>
                    </View>
                    <Text style={[styles.status, report.status !== 'ACTIVE' && styles.statusResolved]}>{report.status === 'ACTIVE' ? 'ATTIVA' : 'CONCLUSA'}</Text>
                  </View>
                  <Text style={styles.description}>{report.description}</Text>
                  <Text style={styles.meta}>Zona approssimativa · {report.publicArea}</Text>
                  <Text style={styles.meta}>Segnalato il {new Date(report.createdAt).toLocaleDateString('it-IT')} alle {new Date(report.createdAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</Text>
                  <Text style={styles.meta}>Segnalata da {report.authorNickname}</Text>
                  <SecondaryButton disabled={busy || loading} icon="reader-outline" label="DETTAGLI E AGGIORNAMENTI" onPress={() => setSelectedReport(report)} selected={false} />
                  {report.status === 'RESOLVED' ? <Text style={styles.body}>Segnalazione conclusa</Text> : null}
                  {report.status === 'ACTIVE' ? (
                    <View style={styles.reportActions}>
                      {report.isMine ? (
                        <SecondaryButton disabled={busy} icon="remove-circle-outline" label="NON PIÙ PRESENTE" onPress={() => resolve(report.id)} selected={false} />
                      ) : (
                        <>
                          <SecondaryButton disabled={busy || onboarding.restrictionStatus === 'READ_ONLY' || onboarding.restrictionStatus === 'INTERACTIONS_BLOCKED'} icon="checkmark-circle-outline" label={`CONFERMA · ${report.confirmationCount}`} onPress={() => respond(report.id, 'CONFIRMED')} selected={report.myConfirmation === 'CONFIRMED'} />
                          <SecondaryButton disabled={busy || onboarding.restrictionStatus === 'READ_ONLY' || onboarding.restrictionStatus === 'INTERACTIONS_BLOCKED'} icon="remove-circle-outline" label="NON PIÙ PRESENTE" onPress={() => respond(report.id, 'NO_LONGER_PRESENT')} selected={report.myConfirmation === 'NO_LONGER_PRESENT'} />
                        </>
                      )}
                    </View>
                  ) : null}
                </View>
              )} />
              {nextCursor && reports.length < NETWORK_PILOT.maxLoadedReports ? <PrimaryButton disabled={busy || loading} label={busy ? 'CARICAMENTO…' : 'CARICA ALTRE SEGNALAZIONI'} onPress={() => void loadMore()} /> : null}
              {reports.length >= NETWORK_PILOT.maxLoadedReports ? <Text style={styles.hint}>Limite locale di {NETWORK_PILOT.maxLoadedReports} segnalazioni caricate. I conteggi non rappresentano il totale del Comune.</Text> : null}

            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
      {userId && dataOwner === userId && selectedReport && onboarding?.eligible && onboarding.restrictionStatus !== 'FULL_NETWORK_BLOCKED' ? <NetworkReportPanel key={`${userId}:${selectedReport.id}`} report={selectedReport} ownerId={userId}
        canPublish={!['READ_ONLY', 'PUBLISH_BLOCKED'].includes(onboarding.restrictionStatus)} canInteract={!['READ_ONLY', 'INTERACTIONS_BLOCKED'].includes(onboarding.restrictionStatus)} onClose={() => setSelectedReport(null)} /> : null}
    </SafeAreaView>
  );
}

function Requirement({ ok, text }: { ok: boolean; text: string }) {
  return <View style={styles.requirement}><Ionicons color={ok ? '#39D98A' : '#FFB85C'} name={ok ? 'checkmark-circle' : 'alert-circle'} size={20} /><Text style={styles.requirementText}>{text}</Text></View>;
}

function PrimaryButton({ compact = false, disabled, label, onPress }: { compact?: boolean; disabled: boolean; label: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.primaryButton, compact && styles.compactButton, disabled && styles.disabled]}>{label === 'NUOVA SEGNALAZIONE' ? <Ionicons accessible={false} color="#062337" name="add" size={22} /> : null}<Text style={styles.primaryText}>{label}</Text></Pressable>;
}

function SecondaryButton({ disabled, icon, label, onPress, selected }: { icon?: keyof typeof Ionicons.glyphMap; disabled: boolean; label: string; onPress: () => void; selected: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [styles.secondaryButton, selected && styles.secondarySelected, (pressed || disabled) && styles.disabled]}>
      {icon && <Ionicons accessible={false} name={icon} color="#A7F2FC" size={18} />}
      <Text style={styles.secondaryText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#061629' }, flex: { flex: 1 },
  header: { minHeight: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, backgroundColor: '#09264E', borderBottomWidth: 1, borderBottomColor: '#346A99' },
  iconButton: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' }, headerCopy: { flex: 1, paddingHorizontal: 8 }, headerTitle: { color: '#F5FAFF', fontSize: 19, fontWeight: '800', letterSpacing: 0.3 }, headerSubtitle: { color: '#BDD2EE', fontSize: 12, marginTop: 4 },
  content: { padding: 16, paddingBottom: 96, gap: 18 }, hero: { gap: 14, padding: 22, backgroundColor: '#0A2A45', borderRadius: 26, borderWidth: 1, borderColor: '#28748B' }, title: { color: '#F5FAFF', fontSize: 29, lineHeight: 36, fontWeight: '800', letterSpacing: -0.5 },
  radiusValue: { color: '#A1F1E5', fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  orbit: { width: 76, height: 76, borderRadius: 38, borderWidth: 1, borderColor: '#367176', backgroundColor: '#113F50', alignItems: 'center', justifyContent: 'center' },
  innerOrbit: { width: 58, height: 58, borderRadius: 29, borderWidth: 1, borderColor: '#518889', alignItems: 'center', justifyContent: 'center' },
  sectionCopy: { flexShrink: 1, gap: 5 },
  body: { color: '#DBE9FA', fontSize: 15, lineHeight: 23 }, card: { backgroundColor: '#0B243D', borderWidth: 1, borderColor: '#28516B', borderRadius: 22, padding: 18, gap: 12 }, emptyCard: { padding: 18, gap: 9 },
  cardTitle: { color: '#F5FAFF', fontSize: 18, fontWeight: '700' }, message: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, padding: 14, backgroundColor: '#DDEFFF' }, messageText: { flex: 1, color: '#122E50', lineHeight: 21 },
  requirement: { flexDirection: 'row', alignItems: 'center', gap: 9 }, requirementText: { color: '#F5FAFF', fontSize: 15 }, hint: { color: '#BDD2EE', fontSize: 13, lineHeight: 19 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  primaryButton: { minHeight: 50, borderRadius: 16, backgroundColor: '#79E4F5', borderWidth: 1, borderColor: '#A7F2FC', flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 12 }, compactButton: { minHeight: 48, flexShrink: 1 }, primaryText: { color: '#062337', fontSize: 14, fontWeight: '800', textAlign: 'center', flexShrink: 1 }, disabled: { opacity: 0.45 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, chip: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: '#5CABDB', borderRadius: 22, paddingHorizontal: 13, paddingVertical: 11 }, chipSelected: { backgroundColor: '#8ADFFF', borderColor: '#B7F0FF' }, chipText: { color: '#F5FAFF', fontSize: 13 }, chipTextSelected: { color: '#08213E', fontWeight: '700' },
  input: { minHeight: 112, borderWidth: 1, borderColor: '#69D5FF', borderRadius: 15, padding: 12, color: '#F5FAFF', backgroundColor: '#102E56', textAlignVertical: 'top', fontSize: 16 }, counter: { color: '#BDD2EE', textAlign: 'right', fontSize: 12 },
  shortInput: { minHeight: 50, borderWidth: 1, borderColor: '#69D5FF', borderRadius: 15, paddingHorizontal: 12, color: '#F5FAFF', backgroundColor: '#102E56', fontSize: 16 },
  reportHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }, categoryCopy: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7 }, category: { flexShrink: 1, color: '#8ADFFF', fontWeight: '700', fontSize: 15 }, categoryIcon: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#16475A', alignItems: 'center', justifyContent: 'center' }, status: { borderRadius: 10, backgroundColor: '#163B3B', paddingVertical: 5, paddingHorizontal: 8, color: '#A8F5C9', fontSize: 12, fontWeight: '800' }, statusResolved: { color: '#D5E1EA', backgroundColor: '#253D50' }, description: { color: '#F5FAFF', fontSize: 17, lineHeight: 25 }, meta: { color: '#BDD2EE', fontSize: 13, lineHeight: 19 }, reportActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 3 },
  secondaryButton: { minHeight: 46, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderWidth: 1, borderColor: '#5CABDB', borderRadius: 14, paddingHorizontal: 13, paddingVertical: 11 }, secondarySelected: { backgroundColor: '#23517C', borderColor: '#8ADFFF' }, secondaryText: { flexShrink: 1, color: '#E1F6FF', fontSize: 12, fontWeight: '700' },
});

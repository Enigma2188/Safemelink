import { Ionicons } from '@expo/vector-icons';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  Share,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuth } from '@/backend/auth/AuthProvider';
import { KeyboardSafeScrollView as ScrollView, KeyboardSafeTextInput as TextInput } from '@/components/KeyboardSafeForm';
import type { Database } from '@/backend/database.types';
import { NeighborhoodNetworkService } from '@/services/NeighborhoodNetworkService';

type Overview = Database['public']['Functions']['get_my_neighborhood_overview']['Returns'][number];
type Member = Database['public']['Functions']['list_my_neighborhood_members']['Returns'][number];
type Invitation = Database['public']['Functions']['list_my_neighborhood_invitations']['Returns'][number];
type InviteToken = Database['public']['Functions']['generate_my_neighborhood_invite_token']['Returns'][number];
type Discussion = Database['public']['Functions']['list_my_neighborhood_discussions']['Returns'][number];
type NeighborhoodMessage = Database['public']['Functions']['list_neighborhood_messages']['Returns'][number];

type ScreenData = {
  network: Overview | null;
  members: Member[];
  invitations: Invitation[];
  discoveryOptIn: boolean;
  discussions: Discussion[];
};

const EMPTY_DATA: ScreenData = { network: null, members: [], invitations: [], discoveryOptIn: false, discussions: [] };

export function NeighborhoodNetworkScreen() {
  const router = useRouter();
  const { session } = useAuth();
  const userId = session?.user.id ?? null;
  const mountedRef = useRef(true);
  const accountRef = useRef(userId);
  accountRef.current = userId;
  const requestRef = useRef(0);
  const sessionGenerationRef = useRef(0);
  const actionSequenceRef = useRef(0);
  const actionRef = useRef<number | null>(null);
  const presenceRefreshRef = useRef<string | null>(null);
  const [loadedData, setData] = useState<ScreenData>(EMPTY_DATA);
  const dataOwner = useRef(userId);
  const data = dataOwner.current === userId ? loadedData : EMPTY_DATA;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [networkName, setNetworkName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [myInviteToken, setMyInviteToken] = useState<InviteToken | null>(null);
  const [discussionTitle, setDiscussionTitle] = useState('');
  const [discussionCategory, setDiscussionCategory] = useState<'Sicurezza' | 'Aiuto' | 'Informazioni' | 'Altro'>('Informazioni');
  const [selectedDiscussionId, setSelectedDiscussionId] = useState<string | null>(null);
  const [discussionMessages, setDiscussionMessages] = useState<NeighborhoodMessage[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const messageDraft = selectedDiscussionId ? drafts[selectedDiscussionId] ?? '' : '';
  const selectedRef = useRef<string | null>(null);
  const messageRequest = useRef(0);
  const [presenceNeedsRetry, setPresenceNeedsRetry] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'members' | 'invites'>('chat');

  const [messagesStatus, setMessagesStatus] = useState<'loading' | 'ready' | 'error'>('ready');

  const [composerOpen, setComposerOpen] = useState(false);
  const [threadFilter, setThreadFilter] = useState<'all' | 'open' | 'closed'>('all');
  const visibleDiscussions = data.discussions.filter(thread => threadFilter === 'all' || thread.status === threadFilter);

  const clearDiscussion = useCallback(() => {
    selectedRef.current = null;
    messageRequest.current += 1;
    setSelectedDiscussionId(null);
    setDiscussionMessages([]);
  }, []);

  const readMessages = useCallback(async (id: string) => {
    const generation = sessionGenerationRef.current;
    const request = ++messageRequest.current;
    setMessagesStatus('loading');
    const current = () => mountedRef.current && accountRef.current === userId &&
      generation === sessionGenerationRef.current && selectedRef.current === id &&
      request === messageRequest.current;
    try {
      const messages = await NeighborhoodNetworkService.listMessages(id);
      if (current()) {
        setDiscussionMessages(messages);
        setMessagesStatus('ready');
      }
    } catch {
      if (current()) {
        setDiscussionMessages([]);
        setMessagesStatus('error');
      }
    }
  }, [userId]);

  const load = useCallback(async (showSpinner = true) => {
    const requestedUserId = userId;
    const requestedGeneration = sessionGenerationRef.current;
    const requestId = ++requestRef.current;
    if (!requestedUserId) {
      setData(EMPTY_DATA);
      setLoading(false);
      return;
    }
    if (showSpinner) setLoading(true);
    try {
      const next = await NeighborhoodNetworkService.load();
      if (
        mountedRef.current
        && accountRef.current === requestedUserId
        && sessionGenerationRef.current === requestedGeneration
        && requestRef.current === requestId
      ) {
        dataOwner.current = requestedUserId;
        setData(next);
        const id = selectedRef.current;
        if (id && next.discussions.some(item => item.discussion_id === id)) void readMessages(id);
        else if (id) clearDiscussion();
      }
    } catch (error) {
      if (
        mountedRef.current
        && accountRef.current === requestedUserId
        && sessionGenerationRef.current === requestedGeneration
        && requestRef.current === requestId
      ) {
        setMessage(error instanceof Error ? error.message : 'Impossibile caricare la rete.');
      }
    } finally {
      if (
        mountedRef.current
        && accountRef.current === requestedUserId
        && sessionGenerationRef.current === requestedGeneration
        && requestRef.current === requestId
      ) setLoading(false);
    }
  }, [clearDiscussion, readMessages, userId]);

  useEffect(() => {
    mountedRef.current = true;
    sessionGenerationRef.current += 1;
    actionRef.current = null;
    setBusy(false);
    setMessage(null);
    setData(EMPTY_DATA);
    setNetworkName('');
    setInviteCode('');
    setMyInviteToken(null);
    setDiscussionTitle('');
    clearDiscussion();
    setDrafts({});
    setComposerOpen(false);
    setThreadFilter('all');
    setActiveTab('chat');
    setPresenceNeedsRetry(false);
    presenceRefreshRef.current = null;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      sessionGenerationRef.current += 1;
      actionRef.current = null;
    };
  }, [clearDiscussion, load]);

  useFocusEffect(useCallback(() => {
    presenceRefreshRef.current = null;
    void load();
  }, [load]));

  useEffect(() => {
    if (!userId || !data.discoveryOptIn || loading || presenceRefreshRef.current === userId) return;
    presenceRefreshRef.current = userId;
    const generation = sessionGenerationRef.current;
    const validPresence = () => mountedRef.current && accountRef.current === userId && sessionGenerationRef.current === generation;
    void NeighborhoodNetworkService.refreshDiscoveryPresence(userId).then(() => {
      if (validPresence()) setPresenceNeedsRetry(false);
    }).catch(() => {
      if (validPresence()) {
        setPresenceNeedsRetry(true);
        setMessage('Disponibilità attiva, ma posizione non aggiornata. Riapri la schermata e riprova.');
      }
    });
  }, [data.discoveryOptIn, loading, userId]);

  // Refresh only the inbox while this screen is visible. A reply started before
  // a manual reload, account change or invitation action cannot overwrite it.
  useFocusEffect(useCallback(() => {
    if (!userId) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (!active || pending || AppState.currentState !== 'active' || actionRef.current !== null ||
          dataOwner.current !== userId) return;
      const request = requestRef.current;
      const action = actionSequenceRef.current;
      const generation = sessionGenerationRef.current;
      pending = true;
      try {
        const invitations = await NeighborhoodNetworkService.listInvitations();
        if (active && mountedRef.current && accountRef.current === userId && requestRef.current === request &&
            actionSequenceRef.current === action && sessionGenerationRef.current === generation) {
          setData(previous => ({ ...previous, invitations }));
        }
      } catch {
        // Keep the last known inbox. Manual refresh can surface connectivity errors.
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(() => void refresh(), 15000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
    });
    return () => { active = false; clearInterval(timer); subscription.remove(); };
  }, [userId]));

  const runAction = useCallback(async <T,>(
    operation: () => Promise<T>,
    success: string,
    onSuccess?: (result: T) => void,
  ) => {
    if (actionRef.current !== null) return;
    const actionUserId = userId;
    if (!actionUserId) {
      setMessage('Accedi per completare questa operazione.');
      return;
    }
    const actionGeneration = sessionGenerationRef.current;
    const operationId = ++actionSequenceRef.current;
    actionRef.current = operationId;
    setBusy(true);
    setMessage(null);
    try {
      const result = await operation();
      if (
        !mountedRef.current
        || accountRef.current !== actionUserId
        || sessionGenerationRef.current !== actionGeneration
        || actionRef.current !== operationId
      ) return;
      onSuccess?.(result);
      setMessage(success);
      await load(false);
    } catch (error) {
      if (
        mountedRef.current
        && accountRef.current === actionUserId
        && sessionGenerationRef.current === actionGeneration
        && actionRef.current === operationId
      ) {
        setMessage(error instanceof Error ? error.message : 'Operazione non riuscita. Riprova.');
        void load(false);
      }
    } finally {
      if (
        mountedRef.current
        && accountRef.current === actionUserId
        && sessionGenerationRef.current === actionGeneration
        && actionRef.current === operationId
      ) {
        actionRef.current = null;
        setBusy(false);
      }
    }
  }, [load, userId]);

  const createNetwork = () => void runAction(
    () => NeighborhoodNetworkService.create(networkName),
    'Rete di quartiere creata.',
    () => setNetworkName(''),
  );

  const sendInvitation = () => {
    if (!data.network) return;
    void runAction(
      () => NeighborhoodNetworkService.invite(data.network!.network_id, inviteCode),
      'Invito inviato.',
      () => setInviteCode(''),
    );
  };

  const generateInviteToken = () => void runAction(
    () => NeighborhoodNetworkService.generateInviteToken(),
    'Codice temporaneo generato. Condividilo soltanto con la persona che deve invitarti.',
    setMyInviteToken,
  );

  const toggleDiscovery = (enabled: boolean) => {
    if (!userId) return;
    if (enabled) presenceRefreshRef.current = userId;
    else presenceRefreshRef.current = null;
    void runAction(
      async () => {
        try {
          await NeighborhoodNetworkService.setDiscoveryPreference(userId, enabled);
        } catch (error) {
          presenceRefreshRef.current = null;
          throw error;
        }
      },
      enabled ? 'Disponibilità agli inviti attivata.' : 'Disponibilità agli inviti disattivata.',
      () => setPresenceNeedsRetry(false),
    );
  };

  const updatePresence = () => {
    if (!userId || !data.discoveryOptIn) return;
    void runAction(() => NeighborhoodNetworkService.refreshDiscoveryPresence(userId),
      'Posizione aggiornata per ricevere inviti dai vicini.', () => setPresenceNeedsRetry(false));
  };

  const inviteNearby = () => {
    if (!userId || !data.network) return;
    void runAction(
      () => NeighborhoodNetworkService.inviteNearby(userId, data.network!.network_id),
      'Richiesta elaborata. I vicini idonei che accettano inviti li vedranno in Inviti ricevuti. Per invitare una persona specifica, usa il codice NQ-.',
    );
  };

  const openDiscussion = (discussion: Discussion) => {
    const id = discussion.discussion_id;
    if (selectedRef.current === id) {
      clearDiscussion();
      return;
    }
    selectedRef.current = id;
    setDiscussionMessages([]);
    setSelectedDiscussionId(id);
    void readMessages(id);
  };

  const createDiscussion = () => {
    if (!data.network) return;
    void runAction(
      () => NeighborhoodNetworkService.createDiscussion(data.network!.network_id, discussionTitle, discussionCategory),
      'Discussione creata.',
      () => { setDiscussionTitle(''); setComposerOpen(false); setThreadFilter('all'); },
    );
  };

  const sendDiscussionMessage = async () => {
    if (!selectedDiscussionId || !messageDraft.trim() || busy) return;
    const discussionId = selectedDiscussionId;
    const text = messageDraft;
    await runAction(
      () => NeighborhoodNetworkService.createMessage(discussionId, text),
      'Messaggio inviato.',
      () => setDrafts(previous => ({ ...previous, [discussionId]: '' })),
    );
  };

  const closeSelectedDiscussion = (discussion: Discussion) => {
    void runAction(
      () => NeighborhoodNetworkService.closeDiscussion(discussion.discussion_id),
      'Discussione chiusa.',
      () => { if (selectedRef.current === discussion.discussion_id) clearDiscussion(); },
    );
  };

  const confirmLeave = () => {
    if (!data.network) return;
    const isAdmin = data.network.my_role === 'admin';
    Alert.alert(
      isAdmin ? 'Eliminare la rete?' : 'Lasciare la rete?',
      isAdmin
        ? 'Puoi eliminare la rete soltanto dopo aver rimosso gli altri membri.'
        : 'Non farai più parte di questa Rete di quartiere.',
      [
        { text: 'Annulla', style: 'cancel' },
        {
          text: isAdmin ? 'Elimina' : 'Lascia',
          style: 'destructive',
          onPress: () => void runAction(
            () => NeighborhoodNetworkService.leave(data.network!.network_id),
            isAdmin ? 'Rete eliminata.' : 'Hai lasciato la rete.',
          ),
        },
      ],
    );
  };

  const received = data.invitations.filter((item) => item.direction === 'received');
  const sent = data.invitations.filter((item) => item.direction === 'sent');
  const isAdmin = data.network?.my_role === 'admin';

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="Torna indietro"
          accessibilityRole="button"
          hitSlop={12}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
          style={styles.iconButton}>
          <Ionicons color="#79E4F5" name="arrow-back" size={24} />
        </Pressable>
        <Text style={styles.headerTitle}>Rete di quartiere</Text>
        <Pressable
          accessibilityLabel="Aggiorna Rete di quartiere"
          accessibilityRole="button"
          disabled={busy || loading}
          hitSlop={12}
          onPress={() => void load()}
          style={styles.refreshButton}>
          <Ionicons color="#79E4F5" name="refresh" size={18} /><Text style={styles.refreshLabel}>Aggiorna</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}>
        <ScrollView
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          contentContainerStyle={styles.content}
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} tintColor="#45B7FF" />}>
          {!data.network && <View style={styles.hero}>
            <View style={styles.groupHeading}>
              <View style={styles.groupSeal}><Ionicons accessible={false} color="#FFDEAE" name="business-outline" size={32} /></View>
              <Text accessibilityRole="header" style={[styles.title, styles.groupCopy]}>La tua rete di quartiere</Text>
            </View>
            <Text style={styles.subtitle}>Crea una rete con i vicini oppure apri un invito ricevuto.</Text>
            <View style={styles.privacyNote}><Ionicons color="#79E4F5" name="lock-closed-outline" size={18} /><Text style={styles.privacyText}>I nickname sono visibili ai membri. La posizione precisa non viene mostrata.</Text></View>
          </View>}

          {message ? (
            <View accessibilityLiveRegion="polite" style={styles.messageCard}>
              <Text style={styles.messageText}>{message}</Text>
              <Pressable accessibilityLabel="Chiudi messaggio" onPress={() => setMessage(null)}>
                <Ionicons color="#C8D5EC" name="close" size={20} />
              </Pressable>
            </View>
          ) : null}

          {!userId ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Accedi per continuare</Text>
              <Text style={styles.body}>La Rete di quartiere è disponibile soltanto per account autenticati.</Text>
              <PrimaryButton disabled={false} label="ACCEDI" onPress={() => router.push('/login' as Href)} />
            </View>
          ) : null}

          {userId && received.length > 0 ? (
            <Section title="Inviti ricevuti">
              {received.map((invitation) => (
                <View key={invitation.invitation_id} style={styles.listItem}>
                  <View style={styles.listText}>
                    <Text style={styles.itemTitle}>{invitation.network_name}</Text>
                    <Text style={styles.itemMeta}>
                      {invitation.invitation_source === 'NEARBY'
                        ? 'Una Rete di quartiere vicina ti invita a partecipare.'
                        : `Invito di ${invitation.counterpart_nickname}`}
                    </Text>
                  </View>
                  <View style={styles.inlineActions}>
                    <SmallButton
                      disabled={busy}
                      label="RIFIUTA"
                      onPress={() => void runAction(
                        () => NeighborhoodNetworkService.respond(invitation.invitation_id, false),
                        'Invito rifiutato.',
                      )}
                    />
                    <SmallButton
                      accent
                      disabled={busy || Boolean(data.network)}
                      label="ACCETTA"
                      onPress={() => void runAction(
                        () => NeighborhoodNetworkService.respond(invitation.invitation_id, true),
                        'Invito accettato.',
                      )}
                    />
                  </View>
                </View>
              ))}
              {data.network ? (
                <Text style={styles.hint}>Per accettare un altro invito devi prima lasciare la rete attuale.</Text>
              ) : null}
            </Section>
          ) : null}

          {userId && !loading && (!data.network || activeTab === 'invites') ? (
            <Section title="Inviti da reti vicine">
              <Text style={styles.body}>
                Attiva la disponibilità per ricevere inviti dalle reti vicine. La posizione è approssimata, privata e si aggiorna quando apri questa schermata.
              </Text>
              <View style={styles.preferenceRow}>
                <Text style={styles.itemTitle}>Ricevi inviti dai vicini</Text>
                <Switch
                  accessibilityLabel="Disponibile agli inviti da reti vicine"
                  disabled={busy}
                  onValueChange={toggleDiscovery}
                  value={data.discoveryOptIn}
                />
              </View>
              {data.discoveryOptIn && presenceNeedsRetry ? <PrimaryButton disabled={busy} label="RIPROVA POSIZIONE" onPress={updatePresence} /> : null}
              <Text style={styles.itemMeta}>Puoi disattivare questa scelta in qualsiasi momento.</Text>
            </Section>
          ) : null}

          {userId && !data.network && !loading ? (
            <>
              <Section title="Fatti invitare">
                <Text style={styles.body}>
                  Genera il codice NQ- e invialo solo all’amministratore. Non serve il GPS. L’invito comparirà qui con il pulsante Accetta.
                </Text>
                {myInviteToken ? (
                  <View style={styles.tokenCard}>
                    <Text selectable style={styles.tokenText}>{myInviteToken.invite_token}</Text>
                    <PrimaryButton label="CONDIVIDI CODICE" disabled={busy} onPress={() => {
                      if (!(Date.parse(myInviteToken.expires_at) > Date.now())) {
                        setMessage('Codice scaduto. Generane uno nuovo.');
                        return;
                      }
                      void Share.share({ message: myInviteToken.invite_token }).catch(() =>
                        Alert.alert('Condivisione non riuscita', 'Tieni premuto sul codice per copiarlo.'));
                    }} />
                    <Text style={styles.itemMeta}>
                      Valido fino al {new Date(myInviteToken.expires_at).toLocaleString('it-IT')} e utilizzabile una sola volta.
                    </Text>
                  </View>
                ) : null}
                <PrimaryButton disabled={busy} label="GENERA CODICE INVITO" onPress={generateInviteToken} />
              </Section>
              <Section title="Crea una rete">
                <Text style={styles.body}>
                  Il creatore diventa amministratore. Nell’MVP puoi appartenere a una sola rete alla volta.
                </Text>
                <TextInput
                  accessibilityLabel="Nome della Rete di quartiere"
                  autoCapitalize="sentences"
                  editable={!busy}
                  maxLength={60}
                  onChangeText={setNetworkName}
                  placeholder="Es. Quartiere Centro"
                  placeholderTextColor="#71809D"
                  style={styles.input}
                  value={networkName}
                />
                <PrimaryButton disabled={busy || networkName.trim().length < 3} label="CREA RETE" onPress={createNetwork} />
              </Section>
            </>
          ) : null}

          {data.network ? (
            <>
              <View style={styles.networkCard}>
                <View style={styles.groupHeading}>
                  <View style={styles.groupSeal}><Ionicons accessible={false} color="#FFDEAE" name="business-outline" size={32} /></View>
                  <View style={styles.groupCopy}>
                    <Text accessibilityRole="header" style={styles.networkName}>{data.network.network_name}</Text>
                    <Text style={styles.groupMeta}>{isAdmin ? 'Amministratore' : 'Membro'} · {data.network.member_count} membri</Text>
                  </View>
                </View>
                {data.members.length ? <Pressable accessibilityRole="button" accessibilityLabel="Apri elenco membri" disabled={busy || loading} onPress={() => setActiveTab('members')} style={({ pressed }) => [styles.memberPreview, pressed && styles.pressed]}>
                  <View style={styles.memberInitials}>{data.members.slice(0, 5).map(member => <View accessible accessibilityLabel={`Membro ${member.nickname}`} key={member.membership_id} style={styles.avatar}><Text style={styles.avatarText}>{memberInitials(member.nickname)}</Text></View>)}</View>
                  <Ionicons accessible={false} name="chevron-forward" color="#FFDEAE" size={19} />
                </Pressable> : <Text style={styles.itemMeta}>Nessun membro caricato. Apri Membri o aggiorna la rete.</Text>}
                {isAdmin ? <PrimaryButton disabled={busy} icon="person-add-outline" label={busy ? "ATTENDI…" : "INVITA ENTRO 500 M"} onPress={inviteNearby} /> : null}
                <Text style={styles.groupPrivacy}>I membri vedono il tuo nickname. La posizione precisa non viene mostrata.</Text>
              </View>

              <View accessibilityLabel="Sezioni Rete di quartiere" style={styles.tabs}>
                {([{ key: 'chat', label: 'Discussioni', icon: 'chatbubbles-outline' }, { key: 'members', label: 'Membri', icon: 'people-outline' }, { key: 'invites', label: 'Inviti', icon: 'mail-outline' }] as const).map(tab => <Pressable key={tab.key} accessibilityRole="button" accessibilityState={{ selected: activeTab === tab.key, disabled: busy || loading }} disabled={busy || loading} onPress={() => setActiveTab(tab.key)} style={[styles.tab, activeTab === tab.key && styles.tabSelected, (busy || loading) && styles.disabled]}><Ionicons name={tab.icon} color={activeTab === tab.key ? '#062337' : '#A9DCEB'} size={20} /><Text style={[styles.tabText, activeTab === tab.key && styles.tabTextSelected]}>{tab.label}</Text></Pressable>)}
              </View>

              {activeTab !== 'chat' ? <Pressable accessibilityRole="button" onPress={() => setActiveTab('chat')} style={styles.backToChat}><Ionicons color="#79E4F5" name="arrow-back" size={18} /><Text style={styles.backToChatText}>Torna alle discussioni</Text></Pressable> : null}

              {activeTab === 'members' ? <Section title="Membri">
                {data.members.map((member) => (
                  <View key={member.membership_id} style={styles.listItem}>
                    <View style={styles.avatar}><Text style={styles.avatarText}>{memberInitials(member.nickname)}</Text></View>
                    <View style={styles.listText}>
                      <Text style={styles.itemTitle}>{member.nickname}</Text>
                      <Text style={styles.itemMeta}>
                        {member.member_role === 'admin' ? 'Amministratore' : 'Membro'}{member.is_me ? ' · Tu' : ''}
                      </Text>
                    </View>
                    {isAdmin && member.member_role === 'member' ? (
                      <SmallButton
                        disabled={busy}
                        label="RIMUOVI"
                        onPress={() => Alert.alert(
                          'Rimuovere il membro?',
                          `${member.nickname} non farà più parte della rete.`,
                          [
                            { text: 'Annulla', style: 'cancel' },
                            {
                              text: 'Rimuovi',
                              style: 'destructive',
                              onPress: () => void runAction(
                                () => NeighborhoodNetworkService.removeMember(data.network!.network_id, member.membership_id),
                                'Membro rimosso.',
                              ),
                            },
                          ],
                        )}
                      />
                    ) : null}
                  </View>
                ))}
              </Section> : null}

              {isAdmin && activeTab === 'invites' ? (
                <Section title="Invita utenti Safe vicini">
                  <Text style={styles.body}>Vuoi invitare un amico specifico? Usa Invita con codice qui sotto. Per gli inviti di zona deve aver attivato Disponibile agli inviti.</Text>
                  <Text style={styles.body}>Cerca una volta le persone che hanno scelto di ricevere inviti entro circa 500 metri. Non vedrai nomi, posizioni o il numero di persone trovate.</Text>
                  <PrimaryButton disabled={busy} label={busy ? 'RICERCA IN CORSO…' : 'INVITA UTENTI SAFE VICINI'} onPress={inviteNearby} />
                  <Text style={styles.itemMeta}>Per tutelare la privacy, puoi ripetere la ricerca dopo 30 minuti.</Text>
                </Section>
              ) : null}

              {isAdmin && activeTab === 'invites' ? (
                <Section title="Invita con codice">
                  <Text style={styles.body}>Chiedi al tuo amico di aprire Rete di quartiere → Fatti invitare → Genera codice invito. Incolla qui il codice NQ- che ti manda. Il codice SML- serve per i contatti fidati.</Text>
                  <TextInput
                    accessibilityLabel="Codice temporaneo Rete di quartiere"
                    autoCapitalize="characters"
                    autoCorrect={false}
                    editable={!busy}
                    maxLength={35}
                    onChangeText={setInviteCode}
                    placeholder="NQ-XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
                    placeholderTextColor="#71809D"
                    style={styles.input}
                    value={inviteCode}
                  />
                  <PrimaryButton disabled={busy || inviteCode.trim().length === 0} icon="mail-outline" label="INVIA INVITO" onPress={sendInvitation} />
                  {sent.map((invitation) => (
                    <View key={invitation.invitation_id} style={styles.listItem}>
                      <View style={styles.listText}>
                        <Text style={styles.itemTitle}>{invitation.counterpart_nickname}</Text>
                        <Text style={styles.itemMeta}>Invito in attesa</Text>
                      </View>
                      <SmallButton
                        disabled={busy}
                        label="ANNULLA"
                        onPress={() => void runAction(
                          () => NeighborhoodNetworkService.cancelInvitation(invitation.invitation_id),
                          'Invito annullato.',
                        )}
                      />
                    </View>
                  ))}
                </Section>
              ) : null}

              {activeTab === 'chat' ? <Section title="Discussioni">
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: composerOpen, disabled: busy }} disabled={busy}
                  onPress={() => setComposerOpen(open => !open)} style={({ pressed }) => [styles.newThread, pressed && styles.pressed]}>
                  <Ionicons accessible={false} name={composerOpen ? 'close' : 'create-outline'} size={20} color="#352716" />
                  <Text style={styles.newThreadText}>{composerOpen ? 'Chiudi editor' : 'NUOVO ARGOMENTO'}</Text>
                </Pressable>
                {composerOpen ? <View style={styles.composer}>
                  <TextInput
                    accessibilityLabel="Titolo nuova discussione"
                    autoCapitalize="sentences"
                    editable={!busy}
                    maxLength={100}
                    onChangeText={setDiscussionTitle}
                    placeholder="Es. Illuminazione della strada"
                    placeholderTextColor="#71809D"
                    style={styles.input}
                    value={discussionTitle}
                  />
                  <View style={styles.categoryRow}>
                    {(['Sicurezza', 'Aiuto', 'Informazioni', 'Altro'] as const).map((category) => (
                      <Pressable key={category} accessibilityRole="button" accessibilityState={{ selected: discussionCategory === category, disabled: busy }} disabled={busy} onPress={() => setDiscussionCategory(category)} style={[styles.categoryChip, discussionCategory === category && styles.categoryChipActive]}>
                        <Text style={[styles.categoryText, discussionCategory === category && styles.categoryTextActive]}>{category}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <PrimaryButton disabled={busy || discussionTitle.trim().length < 3} label="CREA DISCUSSIONE" onPress={createDiscussion} />
                </View> : null}
                {data.discussions.length > 0 && <View style={styles.categoryRow}>
                  {([{ key: 'all', label: 'Tutte' }, { key: 'open', label: 'Aperte' }, { key: 'closed', label: 'Chiuse' }] as const).map(item =>
                    <Pressable key={item.key} accessibilityRole="button" disabled={busy}
                      accessibilityState={{ selected: threadFilter === item.key, disabled: busy }}
                      onPress={() => {
                        setThreadFilter(item.key);
                        if (item.key !== 'all' && !data.discussions.some(d => d.discussion_id === selectedDiscussionId && d.status === item.key)) clearDiscussion();
                      }}
                      style={({ pressed }) => [styles.categoryChip, threadFilter === item.key && styles.categoryChipActive, pressed && styles.pressed]}>
                      <Text style={[styles.categoryText, threadFilter === item.key && styles.categoryTextActive]}>{item.label}</Text>
                    </Pressable>)}
                </View>}
                {!loading && data.discussions.length > 0 && !visibleDiscussions.length &&
                  <Text style={styles.itemMeta}>Nessuna discussione {threadFilter === 'closed' ? 'chiusa' : 'aperta'} tra quelle caricate.</Text>}
                {!loading && data.discussions.length === 0 ? <View style={styles.emptyState}><Ionicons accessible={false} color="#79E4F5" name="chatbubbles-outline" size={30} /><Text style={styles.itemTitle}>Ancora nessuna discussione caricata</Text><Text style={styles.body}>Apri un argomento per iniziare il confronto con la tua rete. Puoi aggiornare la lista con Aggiorna.</Text></View> : null}
                {visibleDiscussions.map((discussion) => {
                  const selected = discussion.discussion_id === selectedDiscussionId;
                  return (
                    <View key={discussion.discussion_id} style={[styles.discussionItem, selected && styles.discussionSelected]}>
                      <Pressable accessibilityRole="button" accessibilityLabel={`${discussion.title}, discussione ${discussion.status === 'closed' ? 'chiusa' : 'aperta'}`} accessibilityState={{ expanded: selected }} onPress={() => openDiscussion(discussion)} style={({ pressed }) => [styles.discussionHeader, pressed && styles.pressed]}>
                        <View style={[styles.threadIcon, discussion.status === 'closed' && styles.threadLocked]}>
                          <Ionicons accessible={false} name={discussion.status === 'closed' ? 'lock-closed-outline' : 'chatbubble-ellipses-outline'}
                            size={21} color={discussion.status === 'closed' ? '#D0D7DE' : '#FFDEAE'} />
                        </View>
                        <View style={styles.listText}>
                          <Text style={styles.itemTitle}>{discussion.title}{discussion.is_general ? ' · Generale' : ''}</Text>
                          <Text style={styles.itemMeta}>{discussion.status === 'closed' ? 'Chiusa' : 'Aperta'} · {discussion.category} · {discussion.message_count} {discussion.message_count === 1 ? 'messaggio' : 'messaggi'} · {new Date(discussion.updated_at).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}</Text>
                          {discussion.last_message ? <Text numberOfLines={2} style={styles.itemMeta}>{discussion.last_message}</Text> : null}
                        </View>
                        <Ionicons color="#7BCBFF" name={selected ? 'chevron-up' : 'chevron-forward'} size={20} />
                      </Pressable>
                      {selected ? (
                        <View style={styles.chatBox}>
                          {messagesStatus === 'loading' && <Text accessibilityLiveRegion="polite" style={styles.itemMeta}>Caricamento messaggi…</Text>}
                          {messagesStatus === 'error' && <View>
                            <Text style={styles.body}>Impossibile caricare i messaggi di questa discussione.</Text>
                            <SmallButton label="RIPROVA" disabled={busy} onPress={() => void readMessages(discussion.discussion_id)} />
                          </View>}
                          {messagesStatus === 'ready' && !discussionMessages.length && <Text style={styles.itemMeta}>Nessun messaggio in questa discussione.</Text>}
                          {discussionMessages.map((item) => {
                            const ownMessage = item.author_nickname === data.members.find((member) => member.is_me)?.nickname;
                            return <View key={item.message_id} style={[styles.chatMessage, ownMessage ? styles.chatMessageOwn : styles.chatMessageOther]}><Text style={styles.chatAuthor}>{item.author_nickname}</Text><Text style={ownMessage ? styles.chatBodyOwn : styles.chatBodyOther}>{item.body}</Text><Text style={styles.chatTime}>{new Date(item.created_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</Text></View>;
                          })}
                          {discussion.status === 'open' ? (
                            <>
                              <TextInput accessibilityLabel="Nuovo messaggio" editable={!busy} maxLength={2000} multiline onChangeText={text => setDrafts(previous => ({ ...previous, [discussion.discussion_id]: text }))} placeholder="Messaggio" placeholderTextColor="#71809D" style={styles.input} value={messageDraft} />
                              <PrimaryButton disabled={busy || !messageDraft.trim()} icon="send-outline" label="INVIA MESSAGGIO" onPress={() => void sendDiscussionMessage()} />
                            </>
                          ) : <Text style={styles.hint}>Discussione chiusa.</Text>}
                          {discussion.can_close && discussion.status === 'open' ? <SmallButton disabled={busy} label="CHIUDI DISCUSSIONE" onPress={() => closeSelectedDiscussion(discussion)} /> : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </Section> : null}

              <Pressable
                accessibilityRole="button"
                disabled={busy || Boolean(isAdmin && data.network.member_count > 1)}
                onPress={confirmLeave}
                style={[styles.leaveButton, (busy || (isAdmin && data.network.member_count > 1)) && styles.disabled]}>
                <Text style={styles.leaveText}>{isAdmin ? 'ELIMINA RETE' : 'ESCI DALLA RETE'}</Text>
              </Pressable>
              {isAdmin && data.network.member_count > 1 ? (
                <Text style={styles.hint}>Per eliminare la rete devi prima rimuovere gli altri membri.</Text>
              ) : null}
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function memberInitials(nickname: string) {
  return nickname.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0] ?? '').join('').toLocaleUpperCase('it-IT') || '—';
}

function Section({ children, title }: { children: ReactNode; title: string }) {
  return <View style={styles.card}><Text style={styles.cardTitle}>{title}</Text>{children}</View>;
}

function PrimaryButton({ disabled, icon, label, onPress }: { icon?: keyof typeof Ionicons.glyphMap; disabled: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.primaryButton, disabled && styles.disabled, pressed && styles.pressed]}>
      {icon && <Ionicons accessible={false} name={icon} size={19} color="#062337" />}
      <Text style={styles.primaryText}>{label}</Text>
    </Pressable>
  );
}

function SmallButton({ accent, disabled, label, onPress }: { accent?: boolean; disabled: boolean; label: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[styles.smallButton, accent && styles.smallAccent, disabled && styles.disabled]}><Text style={[styles.smallText, accent && styles.smallAccentText]}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#061629' },
  flex: { flex: 1 },
  header: { minHeight: 68, paddingHorizontal: 12, gap: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#09243D', borderBottomColor: '#28516B', borderBottomWidth: StyleSheet.hairlineWidth },
  headerTitle: { color: '#F4FAFF', flex: 1, fontSize: 19, fontWeight: '800' },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  refreshButton: { minHeight: 48, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  refreshLabel: { color: '#A7F2FC', fontWeight: '700' },
  content: { padding: 16, paddingBottom: 64, gap: 18 },
  hero: { gap: 14, padding: 22, borderRadius: 26, borderWidth: 1, borderColor: '#795D46', backgroundColor: '#242A31' },
  privacyNote: { borderTopWidth: 1, borderTopColor: '#28516B', paddingTop: 14, flexDirection: 'row', gap: 9 },
  privacyText: { color: '#BBD4E5', fontSize: 13, lineHeight: 20, flex: 1 },
  title: { color: '#F4FAFF', fontSize: 28, lineHeight: 35, letterSpacing: -0.4, fontWeight: '800' },
  subtitle: { color: '#D5E7F3', fontSize: 15, lineHeight: 23 },
  card: { backgroundColor: '#0B243D', borderColor: '#28516B', borderWidth: 1, borderRadius: 22, padding: 18, gap: 12 },
  cardTitle: { color: '#F4FAFF', fontSize: 19, fontWeight: '800' },
  body: { color: '#D5E7F3', fontSize: 14, lineHeight: 22 },
  input: { minHeight: 50, borderRadius: 14, borderWidth: 1, borderColor: '#46748C', color: '#F4FAFF', paddingHorizontal: 14, backgroundColor: '#0A1F34' },
  primaryButton: { minHeight: 50, flexDirection: 'row', gap: 8, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: '#79E4F5', paddingHorizontal: 16, paddingVertical: 12 },
  primaryText: { flexShrink: 1, color: '#062337', fontWeight: '800', letterSpacing: 0.4, textAlign: 'center' },
  disabled: { opacity: 0.45 },
  messageCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#16374D', borderWidth: 1, borderColor: '#46748C', borderRadius: 16, padding: 15 },
  messageText: { color: '#E3F7FC', flex: 1, lineHeight: 22 },
  networkCard: { borderRadius: 24, padding: 20, gap: 12, backgroundColor: '#2C2931', borderColor: '#886B52', borderWidth: 1 },
  groupHeading: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' },
  groupSeal: { width: 58, height: 58, borderRadius: 20, backgroundColor: '#514032', borderColor: '#997551', borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  groupCopy: { flexGrow: 1, flexBasis: 140, gap: 3 },
  groupPrivacy: { color: '#CFD7DF', fontSize: 13, lineHeight: 20 },
  groupMeta: { color: '#EDD7BC', fontSize: 14 },
  newThread: { alignSelf: 'flex-start', minHeight: 46, paddingHorizontal: 15, paddingVertical: 10, borderRadius: 14, gap: 8, flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFD294' },
  newThreadText: { flexShrink: 1, fontWeight: '800', color: '#352716' },
  composer: { gap: 10, paddingVertical: 8 },
  threadIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: '#4C3D35', alignItems: 'center', justifyContent: 'center' },
  threadLocked: { backgroundColor: '#2F4050' },
  pressed: { opacity: 0.75 },
  networkName: { color: '#F4FAFF', fontSize: 23, lineHeight: 30, fontWeight: '800' },
  eyebrow: { color: '#79E4F5', fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },
  memberPreview: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'space-between', paddingVertical: 4 }, memberInitials: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, tab: { flexGrow: 1, minHeight: 64, padding: 12, gap: 6, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#28516B', backgroundColor: '#0B243D', borderRadius: 16 },
  tabSelected: { backgroundColor: '#79E4F5', borderColor: '#A7F2FC' }, tabText: { color: '#D5E7F3', fontSize: 12, fontWeight: '700' }, tabTextSelected: { color: '#062337' },
  emptyState: { gap: 10, padding: 18, borderWidth: 1, borderColor: '#28516B', borderStyle: 'dashed', borderRadius: 18, backgroundColor: '#0A1F34' },
  listItem: { minHeight: 58, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderTopColor: '#28516B', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  listText: { flex: 1 },
  itemTitle: { color: '#F4FAFF', fontSize: 15, fontWeight: '700' },
  itemMeta: { color: '#BBD4E5', fontSize: 13, lineHeight: 20, marginTop: 3 },
  avatar: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, borderColor: '#4C9CB0', alignItems: 'center', justifyContent: 'center', backgroundColor: '#16475A' }, avatarText: { color: '#A7F2FC', fontSize: 12, fontWeight: '800' },
  inlineActions: { flexDirection: 'row', gap: 7 },
  categoryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  categoryChip: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: '#46748C', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 10 },
  categoryChipActive: { backgroundColor: '#79E4F5', borderColor: '#A7F2FC' },
  categoryText: { color: '#D5E7F3', fontSize: 12, fontWeight: '700' },
  categoryTextActive: { color: '#062337' },
  discussionItem: { backgroundColor: '#0D2D45', borderColor: '#28516B', borderWidth: 1, borderRadius: 16, padding: 12, gap: 8 },
  discussionSelected: { borderColor: '#79E4F5', backgroundColor: '#10354C' },
  discussionHeader: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 8 },
  chatBox: { gap: 9, paddingTop: 4 },
  chatMessage: { maxWidth: '86%', borderRadius: 14, padding: 10, gap: 3 },
  chatMessageOther: { alignSelf: 'flex-start', backgroundColor: '#102F48', borderColor: '#28516B', borderWidth: 1, borderBottomLeftRadius: 4 },
  chatMessageOwn: { alignSelf: 'flex-end', backgroundColor: '#174B60', borderColor: '#397F94', borderWidth: 1, borderBottomRightRadius: 4 },
  chatAuthor: { color: '#9AEEFA', fontSize: 12, fontWeight: '700' },
  chatBodyOther: { color: '#F4FAFF', fontSize: 15, lineHeight: 23 },
  chatBodyOwn: { color: '#F4FAFF', fontSize: 15, lineHeight: 23 },
  chatTime: { color: '#BBD4E5', fontSize: 10, textAlign: 'right' },
  preferenceRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  smallButton: { minHeight: 44, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: '#46748C', alignItems: 'center', justifyContent: 'center' },
  smallAccent: { backgroundColor: '#79E4F5', borderColor: '#A7F2FC' },
  smallText: { color: '#D5E7F3', fontSize: 11, fontWeight: '800' },
  smallAccentText: { color: '#062337' },
  hint: { color: '#F2D396', fontSize: 13, lineHeight: 20 },
  tokenCard: { borderRadius: 14, backgroundColor: '#0A1F34', borderWidth: 1, borderColor: '#397F94', padding: 14, gap: 6 },
  tokenText: { color: '#9AEEFA', fontSize: 14, fontWeight: '800', letterSpacing: 0.4 },
  backToChat: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 7 },
  backToChatText: { color: '#79E4F5', fontWeight: '700' },
  leaveButton: { minHeight: 48, borderWidth: 1, borderColor: '#A94255', borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  leaveText: { color: '#FF8397', fontWeight: '800' },
});

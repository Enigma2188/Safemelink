import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Linking,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { ContactPickerButton } from '@/components/ContactPickerButton';
import { parseTrustedContactToken, trustedContactUrl } from '@/services/TrustedContactLink';

import { useAuth } from '@/backend/auth/AuthProvider';
import { KeyboardSafeScrollView as ScrollView, KeyboardSafeTextInput as TextInput } from '@/components/KeyboardSafeForm';
import { ContactsService, type TrustedContact } from '@/services/ContactsService';
import {
  MAX_TRUSTED_CONTACTS,
  TRUSTED_CONTACT_LIMIT_HELP,
  TRUSTED_CONTACT_LIMIT_MESSAGE,
  TrustedContactLimitError,
} from '@/services/TrustedContactLimit';
import type { PreferredSosChannel } from '@/services/SafeMeLinkContact';
import { awaitSmsAuthorization, smsAuthorizationMessage, smsDeviceMessage, smsPermissionHelp, smsDiagnosticSummary, SOSAutomaticSmsService, type SmsAuthorizationState } from '@/services/SOSAutomaticSmsService';
import {
  TrustedLinksService,
  type TrustedLinkRequest,
} from '@/services/TrustedLinksService';

type ContactForm = {
  name: string;
  phone: string;
  preferredChannel: PreferredSosChannel;
};

const emptyForm: ContactForm = {
  name: '',
  phone: '',
  preferredChannel: 'sms',
};

export function TrustedContactsScreen() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const { session, isInitializing, isOffline } = useAuth();
  const userId = session?.user.id ?? null;
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [legacyContacts, setLegacyContacts] = useState<TrustedContact[]>([]);
  const [form, setForm] = useState<ContactForm>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [publicCode, setPublicCode] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState('');
  const [requests, setRequests] = useState<TrustedLinkRequest[]>([]);
  const [showQr, setShowQr] = useState(false);
  const [linkActionPending, setLinkActionPending] = useState(false);
  const [contactActionPending, setContactActionPending] = useState(false);
  const [isLoadingContacts, setIsLoadingContacts] = useState(false);
  const [contactsLoaded, setContactsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const limitReached = contacts.length >= MAX_TRUSTED_CONTACTS;
  const additionsBlocked = !userId || isInitializing || isOffline || !contactsLoaded ||
    isLoadingContacts || Boolean(loadError) || limitReached;
  const formDisabled = contactActionPending || !userId || (!editingId && additionsBlocked);
  const [smsAuthorization, setSmsAuthorization] = useState<{ owner: string; state: SmsAuthorizationState } | null>(null);
  const [smsAuthorizationFeedback, setSmsAuthorizationFeedback] = useState('');
  const authorization = smsAuthorization?.owner === userId ? smsAuthorization.state : null;
  const smsConsent = authorization?.consentVerified === true && authorization.consent;
  const smsPermission = authorization?.permissionVerified === true && authorization.permission;
  const smsSupported = authorization?.supported ?? SOSAutomaticSmsService.isSupported();
  const smsReady = authorization?.verified === true && authorization.problem === null && smsSupported && smsConsent && smsPermission;
  const [smsAuthorizationPending, setSmsAuthorizationPending] = useState(false);
  const smsAuthorizationPendingRef = useRef(false);
  const smsAuthorizationRevisionRef = useRef(0);
  const smsAuthorizationActionRef = useRef<number | null>(null);
  const isFocusedRef = useRef(false);
  const activeUserIdRef = useRef<string | null>(userId);
  const loadGenerationRef = useRef(0);
  const linkActionGenerationRef = useRef(0);
  const linkActionInFlightRef = useRef(false);
  const contactActionGenerationRef = useRef(0);
  const contactActionInFlightRef = useRef(false);
  activeUserIdRef.current = userId;

  const loadContacts = useCallback(async () => {
    const loadUserId = userId;
    const loadGeneration = loadGenerationRef.current + 1;
    loadGenerationRef.current = loadGeneration;

    if (isInitializing || !loadUserId) {
      return;
    }

    setIsLoadingContacts(true);
    setLoadError(null);

    try {
      if (isOffline) {
        const cachedContacts = await ContactsService.listCached(loadUserId);

        if (
          activeUserIdRef.current !== loadUserId ||
          loadGenerationRef.current !== loadGeneration
        ) {
          return;
        }

        setContacts(cachedContacts);
        setContactsLoaded(true);
        setLegacyContacts([]);
        setPublicCode(null);
        setRequests([]);
        return;
      }

      const overview = await TrustedLinksService.loadOverview();

      if (
        activeUserIdRef.current !== loadUserId ||
        loadGenerationRef.current !== loadGeneration
      ) {
        return;
      }

      setContacts(overview.contacts);
      setContactsLoaded(true);
      setLegacyContacts(overview.legacyContacts);
      setPublicCode(overview.publicCode);
      setRequests(overview.requests);
    } catch (error) {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === loadUserId &&
        loadGenerationRef.current === loadGeneration
      ) {
        setLoadError(
          error instanceof Error
            ? error.message
            : 'Impossibile caricare i dati. Controlla la connessione e riprova.',
        );
      }
    } finally {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === loadUserId &&
        loadGenerationRef.current === loadGeneration
      ) {
        setIsLoadingContacts(false);
      }
    }
  }, [isInitializing, isOffline, userId]);

  const loadSmsAuthorization = useCallback(async () => {
    const expectedUserId = userId;
    if (!expectedUserId || smsAuthorizationPendingRef.current) return;
    const revision = ++smsAuthorizationRevisionRef.current;
    // A previous foreground snapshot is not evidence after settings/revocation.
    setSmsAuthorization(null);
    try {
      const state = await SOSAutomaticSmsService.getAuthorizationState(expectedUserId);
      if (isFocusedRef.current && activeUserIdRef.current === expectedUserId && revision === smsAuthorizationRevisionRef.current) {
        setSmsAuthorization({ owner: expectedUserId, state });
        setSmsAuthorizationFeedback(state.requestInProgress
          ? 'Una richiesta precedente è ancora pendente. Puoi verificare lo stato senza aprire un secondo dialogo Android.' : '');
      }
    } catch {
      if (isFocusedRef.current && activeUserIdRef.current === expectedUserId && revision === smsAuthorizationRevisionRef.current) {
        setSmsAuthorization(null);
        setSmsAuthorizationFeedback('Verifica SMS non riuscita. Consenso e permesso non sono stati confermati; riprova la verifica.');
      }
    }
  }, [userId]);

  useEffect(() => {
    loadGenerationRef.current += 1;
    setContacts([]);
    setContactsLoaded(false);
    setLegacyContacts([]);
    setForm(emptyForm);
    setEditingId(null);
    setPublicCode(null);
    setLinkCode('');
    setRequests([]);
    setShowQr(false);
    linkActionGenerationRef.current += 1;
    linkActionInFlightRef.current = false;
    setLinkActionPending(false);
    contactActionGenerationRef.current += 1;
    contactActionInFlightRef.current = false;
    setContactActionPending(false);
    setIsLoadingContacts(false);
    setLoadError(null);
    smsAuthorizationRevisionRef.current++;
    smsAuthorizationPendingRef.current = false;
    smsAuthorizationActionRef.current = null;
    setSmsAuthorization(null);
    setSmsAuthorizationFeedback('');
    setSmsAuthorizationPending(false);
  }, [userId]);

  useEffect(() => {
    const valid = parseTrustedContactToken(token);
    if (token !== undefined) setLinkCode(valid ?? '');
  }, [token, userId]);

  useFocusEffect(
    useCallback(() => {
      isFocusedRef.current = true;
      smsAuthorizationPendingRef.current = false;
      smsAuthorizationActionRef.current = null;
      setSmsAuthorizationPending(false);
      setContactActionPending(contactActionInFlightRef.current);
      setLinkActionPending(linkActionInFlightRef.current);
      void loadContacts();
      void loadSmsAuthorization();

      return () => {
        isFocusedRef.current = false;
        smsAuthorizationRevisionRef.current++;
        loadGenerationRef.current += 1;
      };
    }, [loadContacts, loadSmsAuthorization]),
  );

  const setAutomaticSmsEnabled = async (nextEnabled: boolean) => {
    const expectedUserId = userId;
    if (!expectedUserId || smsAuthorizationPendingRef.current) return;
    smsAuthorizationPendingRef.current = true;
    const revision = ++smsAuthorizationRevisionRef.current;
    smsAuthorizationActionRef.current = revision;
    const current = () => isFocusedRef.current && activeUserIdRef.current === expectedUserId && revision === smsAuthorizationRevisionRef.current;
    setSmsAuthorizationPending(true);
    setSmsAuthorizationFeedback('');
    try {
      const operation = nextEnabled
        ? SOSAutomaticSmsService.requestAuthorization(expectedUserId, current)
        : SOSAutomaticSmsService.revokeAuthorization(expectedUserId).then(() => SOSAutomaticSmsService.getAuthorizationState(expectedUserId));
      const state = await awaitSmsAuthorization(operation);
      if (!current()) return;
      setSmsAuthorization({ owner: expectedUserId, state });
      setSmsAuthorizationFeedback(state.requestInProgress ? 'Una richiesta precedente è ancora pendente. Riprova la verifica; non verrà aperto un secondo dialogo Android.' : '');
    } catch (error) {
      if (current()) {
        // A UI timeout cannot cancel Android's dialog or a pending storage write.
        // Invalidate continuations so a delayed write cannot launch a new dialog.
        smsAuthorizationRevisionRef.current++;
        setSmsAuthorization(null);
        setSmsAuthorizationFeedback(error instanceof Error && error.message === 'sms_authorization_timeout'
          ? 'Richiesta SMS non conclusa entro il tempo previsto. L’esito è da verificare: un dialogo Android o un salvataggio può essere ancora pendente. Premi VERIFICA STATO SMS; nessuna seconda richiesta verrà avviata nel frattempo.'
          : 'Operazione SMS non verificata. Non viene confermata alcuna attivazione. Premi VERIFICA STATO SMS.');
      }
    } finally {
      if (activeUserIdRef.current === expectedUserId && smsAuthorizationActionRef.current === revision) {
        smsAuthorizationPendingRef.current = false;
        smsAuthorizationActionRef.current = null;
        setSmsAuthorizationPending(false);
      }
    }
  };

  useEffect(() => {
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active' && isFocusedRef.current) void loadSmsAuthorization();
    });
    return () => listener.remove();
  }, [loadSmsAuthorization]);

  const resetForm = () => {
    setForm(emptyForm);
    setEditingId(null);
  };

  const saveContact = async () => {
    const actionUserId = userId;

    if (contactActionInFlightRef.current) {
      return;
    }

    if (!actionUserId) {
      Alert.alert('Contatti fidati', 'Accedi per gestire i contatti salvati.');
      return;
    }

    if (!editingId && additionsBlocked) {
      if (limitReached) Alert.alert('Contatti fidati', TRUSTED_CONTACT_LIMIT_MESSAGE);
      return;
    }

    contactActionInFlightRef.current = true;
    const actionGeneration = contactActionGenerationRef.current + 1;
    contactActionGenerationRef.current = actionGeneration;
    setContactActionPending(true);

    try {
      const nextContacts = editingId
        ? await ContactsService.update(editingId, form)
        : await ContactsService.add(form);

      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        contactActionGenerationRef.current === actionGeneration
      ) {
        setContacts(nextContacts);
        resetForm();
        if (!editingId && contacts.length === 0 && nextContacts.length > 0 && !smsConsent && smsSupported) {
          Alert.alert('Invio automatico SOS',
            'SafeMeLink può inviare automaticamente un SMS ai contatti fidati quando attivi un SOS. Possono applicarsi i costi del tuo operatore.', [
              { text: 'NON ORA', style: 'cancel' },
              { text: 'ATTIVA INVIO AUTOMATICO', onPress: () => {
                if (activeUserIdRef.current === actionUserId && isFocusedRef.current) void setAutomaticSmsEnabled(true);
              } },
            ]);
        }
      }
    } catch (error) {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        contactActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert(
          'Contatti fidati',
          error instanceof Error ? error.message : 'Salvataggio non completato. Riprova.',
        );
        if (error instanceof TrustedContactLimitError) void loadContacts();
      }
    } finally {
      if (contactActionGenerationRef.current === actionGeneration) {
        contactActionInFlightRef.current = false;
      }
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        contactActionGenerationRef.current === actionGeneration
      ) {
        setContactActionPending(false);
      }
    }
  };

  const startEdit = (contact: TrustedContact) => {
    setEditingId(contact.id);
    setForm({
      name: contact.name,
      phone: contact.phone,
      preferredChannel: 'sms',
    });
  };

  const deleteContact = async (contact: TrustedContact) => {
    Alert.alert('Elimina contatto', `Vuoi eliminare ${contact.name}?`, [
      {
        text: 'Annulla',
        style: 'cancel',
      },
      {
        text: 'Elimina',
        style: 'destructive',
        onPress: async () => {
          const actionUserId = userId;

          if (!actionUserId || contactActionInFlightRef.current) {
            return;
          }

          contactActionInFlightRef.current = true;
          const actionGeneration = contactActionGenerationRef.current + 1;
          contactActionGenerationRef.current = actionGeneration;
          setContactActionPending(true);

          try {
            const nextContacts = await ContactsService.remove(contact.id);

            if (
              isFocusedRef.current &&
              activeUserIdRef.current === actionUserId &&
              contactActionGenerationRef.current === actionGeneration
            ) {
              setContacts(nextContacts);
              if (editingId === contact.id) {
                resetForm();
              }
            }
          } catch (error) {
            if (
              isFocusedRef.current &&
              activeUserIdRef.current === actionUserId &&
              contactActionGenerationRef.current === actionGeneration
            ) {
              Alert.alert(
                'Contatti fidati',
                error instanceof Error
                  ? error.message
                  : 'Eliminazione non completata. Aggiorna i contatti e riprova.',
              );
            }
          } finally {
            if (contactActionGenerationRef.current === actionGeneration) {
              contactActionInFlightRef.current = false;
            }
            if (
              isFocusedRef.current &&
              activeUserIdRef.current === actionUserId &&
              contactActionGenerationRef.current === actionGeneration
            ) {
              setContactActionPending(false);
            }
          }
        },
      },
    ]);
  };

  const importLegacyContact = async (contact: TrustedContact) => {
    const actionUserId = userId;
    if (!actionUserId || contactActionInFlightRef.current || additionsBlocked) {
      return;
    }

    contactActionInFlightRef.current = true;
    const actionGeneration = contactActionGenerationRef.current + 1;
    contactActionGenerationRef.current = actionGeneration;
    setContactActionPending(true);

    try {
      await ContactsService.importLegacy(contact.id);
      await loadContacts();
    } catch (error) {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        contactActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert(
          'Importa contatto',
          error instanceof Error ? error.message : 'Non riesco a importare il contatto.',
        );
        if (error instanceof TrustedContactLimitError) void loadContacts();
      }
    } finally {
      if (contactActionGenerationRef.current === actionGeneration) {
        contactActionInFlightRef.current = false;
      }
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        contactActionGenerationRef.current === actionGeneration
      ) {
        setContactActionPending(false);
      }
    }
  };

  const discardLegacyContact = (contact: TrustedContact) => {
    Alert.alert(
      'Rimuovi dato locale',
      'Vuoi rimuovere questo vecchio contatto soltanto dal dispositivo?',
      [
        { text: 'Annulla', style: 'cancel' },
        {
          text: 'Rimuovi',
          style: 'destructive',
          onPress: async () => {
            const actionUserId = userId;
            if (!actionUserId || contactActionInFlightRef.current) {
              return;
            }
            contactActionInFlightRef.current = true;
            const actionGeneration = contactActionGenerationRef.current + 1;
            contactActionGenerationRef.current = actionGeneration;
            setContactActionPending(true);
            try {
              await ContactsService.discardLegacy(contact.id);
              await loadContacts();
            } catch {
              if (
                isFocusedRef.current &&
                activeUserIdRef.current === actionUserId &&
                contactActionGenerationRef.current === actionGeneration
              ) {
                Alert.alert('Contatti fidati', 'Non riesco a rimuovere il dato locale.');
              }
            } finally {
              if (contactActionGenerationRef.current === actionGeneration) {
                contactActionInFlightRef.current = false;
              }
              if (
                isFocusedRef.current &&
                activeUserIdRef.current === actionUserId &&
                contactActionGenerationRef.current === actionGeneration
              ) {
                setContactActionPending(false);
              }
            }
          },
        },
      ],
    );
  };

  const sendLinkRequest = async () => {
    if (linkActionInFlightRef.current || additionsBlocked) {
      return;
    }

    if (!parseTrustedContactToken(linkCode)) {
      Alert.alert('Collegamento SafeMeLink', 'Inserisci un codice SafeMeLink valido.');
      return;
    }

    const actionUserId = userId;

    if (!actionUserId) {
      return;
    }

    linkActionInFlightRef.current = true;
    const actionGeneration = linkActionGenerationRef.current + 1;
    linkActionGenerationRef.current = actionGeneration;
    setLinkActionPending(true);

    try {
      await TrustedLinksService.sendRequest(linkCode);

      if (
        !isFocusedRef.current ||
        activeUserIdRef.current !== actionUserId ||
        linkActionGenerationRef.current !== actionGeneration
      ) {
        return;
      }

      setLinkCode('');
      await loadContacts();
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert('Collegamento SafeMeLink', 'Richiesta inviata.');
      }
    } catch (error) {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert(
          'Collegamento SafeMeLink',
          error instanceof Error ? error.message : 'Impossibile inviare la richiesta.',
        );
        if (error instanceof TrustedContactLimitError) void loadContacts();
      }
    } finally {
      if (linkActionGenerationRef.current === actionGeneration) {
        linkActionInFlightRef.current = false;
      }
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        setLinkActionPending(false);
      }
    }
  };

  const respondToRequest = async (requestId: string, accept: boolean) => {
    if (linkActionInFlightRef.current || (accept && additionsBlocked)) {
      return;
    }

    const actionUserId = userId;

    if (!actionUserId) {
      return;
    }

    linkActionInFlightRef.current = true;
    const actionGeneration = linkActionGenerationRef.current + 1;
    linkActionGenerationRef.current = actionGeneration;
    setLinkActionPending(true);

    try {
      await TrustedLinksService.respond(requestId, accept);

      if (
        !isFocusedRef.current ||
        activeUserIdRef.current !== actionUserId ||
        linkActionGenerationRef.current !== actionGeneration
      ) {
        return;
      }

      await loadContacts();
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert(
          'Collegamento SafeMeLink',
          accept ? 'Contatto SafeMeLink collegato.' : 'Richiesta rifiutata.',
        );
      }
    } catch (error) {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert(
          'Collegamento SafeMeLink',
          error instanceof Error ? error.message : 'Impossibile aggiornare la richiesta.',
        );
        if (error instanceof TrustedContactLimitError) void loadContacts();
      }
    } finally {
      if (linkActionGenerationRef.current === actionGeneration) {
        linkActionInFlightRef.current = false;
      }
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        setLinkActionPending(false);
      }
    }
  };

  const cancelRequest = async (requestId: string) => {
    if (linkActionInFlightRef.current) {
      return;
    }

    const actionUserId = userId;

    if (!actionUserId) {
      return;
    }

    linkActionInFlightRef.current = true;
    const actionGeneration = linkActionGenerationRef.current + 1;
    linkActionGenerationRef.current = actionGeneration;
    setLinkActionPending(true);

    try {
      await TrustedLinksService.cancel(requestId);

      if (activeUserIdRef.current !== actionUserId) {
        return;
      }

      await loadContacts();
    } catch (error) {
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        Alert.alert(
          'Collegamento SafeMeLink',
          error instanceof Error ? error.message : 'Impossibile annullare la richiesta.',
        );
      }
    } finally {
      if (linkActionGenerationRef.current === actionGeneration) {
        linkActionInFlightRef.current = false;
      }
      if (
        isFocusedRef.current &&
        activeUserIdRef.current === actionUserId &&
        linkActionGenerationRef.current === actionGeneration
      ) {
        setLinkActionPending(false);
      }
    }
  };

  const receivedRequests = requests.filter(
    (request) => request.direction === 'received' && request.request_status === 'pending',
  );
  const sentRequests = requests.filter(
    (request) => request.direction === 'sent' && request.request_status === 'pending',
  );

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.screen}>
    <ScrollView
      automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
      contentContainerStyle={styles.container}
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
      keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Contatti fidati · {contactsLoaded ? contacts.length : '—'}/{MAX_TRUSTED_CONTACTS}
        </Text>
        <Text style={styles.subtitle}>
          La tua cerchia personale, separata dalla rete generale SafeMeLink.
        </Text>
        {isOffline ? <Text style={styles.sectionHelp}>
          Stai visualizzando i contatti salvati sul dispositivo. Collegati per aggiungere una persona.
        </Text> : null}
      </View>
      {contactsLoaded && limitReached ? (
        <View style={styles.section}>
          <Text accessibilityLiveRegion="polite" style={styles.sectionTitle}>
            {contacts.length === MAX_TRUSTED_CONTACTS
              ? `Hai aggiunto tutti e ${MAX_TRUSTED_CONTACTS} i contatti fidati disponibili.`
              : `Hai già ${contacts.length} contatti fidati. Il limite per nuove aggiunte è ${MAX_TRUSTED_CONTACTS}.`}
          </Text>
          <Text style={styles.sectionHelp}>{TRUSTED_CONTACT_LIMIT_HELP}</Text>
        </View>
      ) : null}
      <ContactPickerButton key={userId ?? 'signed-out'} disabled={formDisabled}
        onPick={(name, phone) => setForm((current) => ({ ...current, name, phone }))} />
      {Platform.OS === 'android' && contacts.length > 0 && !smsReady ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{authorization?.verified ? 'SMS AUTOMATICI NON ATTIVI' : 'STATO SMS DA VERIFICARE'}</Text>
          <Text style={styles.sectionHelp}>I tuoi contatti sono salvati. {smsAuthorizationMessage(authorization)}</Text>
          {!!smsPermissionHelp(authorization) && <Text style={styles.sectionHelp}>{smsPermissionHelp(authorization)}</Text>}
          <Text selectable style={styles.sectionHelp}>{smsDiagnosticSummary(authorization)}</Text>
          <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={() => void Linking.openSettings().catch(() => setSmsAuthorizationFeedback('Apri Impostazioni Android → App → SafeMeLink.'))}>
            <Text style={styles.secondaryButtonText}>INFORMAZIONI APP SAFEMELINK</Text>
          </Pressable>
          {smsSupported ? <Pressable accessibilityRole="button" disabled={!userId || smsAuthorizationPending}
            style={styles.primaryButton} onPress={() => void setAutomaticSmsEnabled(true)}>
            <Text style={styles.primaryButtonText}>{smsAuthorizationPending ? 'VERIFICA IN CORSO…' : 'ATTIVA SMS AUTOMATICI'}</Text>
          </Pressable> : <Text style={styles.sectionHelp}>Invio automatico non disponibile su questo dispositivo. Il composer manuale resta disponibile.</Text>}
        </View>
      ) : null}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{editingId ? 'Modifica contatto' : 'Nuovo contatto'}</Text>
        <Text style={styles.sectionHelp}>
          Usa il numero completo di prefisso internazionale (per esempio +39). Il numero viene
          sincronizzato per il canale SMS, ma non collega un account SafeMeLink.
        </Text>
        <TextInput
          editable={!formDisabled}
          style={styles.input}
          placeholder="Nome"
          placeholderTextColor="#687076"
          value={form.name}
          onChangeText={(name) => setForm((current) => ({ ...current, name }))}
        />
        <Text style={styles.channelLabel}>Canale locale: SMS</Text>
        <TextInput
          editable={!formDisabled}
          style={styles.input}
          placeholder="Numero internazionale (es. +39...)"
          placeholderTextColor="#687076"
          keyboardType="phone-pad"
          value={form.phone}
          onChangeText={(phone) => setForm((current) => ({ ...current, phone }))}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: formDisabled }}
          disabled={formDisabled}
          style={[styles.primaryButton, formDisabled && styles.disabledButton]}
          onPress={saveContact}>
          <Text style={styles.primaryButtonText}>
            {editingId ? 'Salva modifiche' : 'Aggiungi contatto'}
          </Text>
        </Pressable>
        {editingId && (
          <Pressable
            disabled={contactActionPending}
            style={styles.secondaryButton}
            onPress={resetForm}>
            <Text style={styles.secondaryButtonText}>Annulla modifica</Text>
          </Pressable>
        )}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Il mio codice SafeMeLink</Text>
        {publicCode ? (
          <>
            <Text selectable style={styles.publicCode}>
              {publicCode}
            </Text>
            <Pressable
              style={styles.secondaryButton}
              onPress={() => setShowQr((current) => !current)}>
              <Text style={styles.secondaryButtonText}>
                {showQr ? 'Nascondi QR' : 'Mostra QR'}
              </Text>
            </Pressable>
            {showQr && trustedContactUrl(publicCode) && (
              <View style={styles.qrContainer}>
                <QRCode value={trustedContactUrl(publicCode)} size={190} />
              </View>
            )}
          </>
        ) : (
          <Text style={styles.emptyText}>Accedi per visualizzare il tuo codice personale.</Text>
        )}
      </View>

      {publicCode && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Aggiungi tramite codice</Text>
          {token ? <Text style={styles.sectionHelp}>{parseTrustedContactToken(token)
            ? 'Codice ricevuto dal QR. Controllalo e premi Invia richiesta per confermare. Il collegamento richiede anche l’accettazione dell’altra persona.'
            : 'Il QR non contiene un codice SafeMeLink valido. Non è stata inviata alcuna richiesta.'}</Text> : null}
          <Text style={styles.sectionHelp}>
            Una richiesta accettata crea un contatto fidato personale e prioritario per gli SOS.
          </Text>
          <TextInput
            autoCapitalize="characters"
            autoCorrect={false}
            editable={!linkActionPending && !additionsBlocked}
            maxLength={12}
            onChangeText={setLinkCode}
            placeholder="SML-XXXXXXXX"
            placeholderTextColor="#687076"
            style={styles.input}
            value={linkCode}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: linkActionPending || additionsBlocked }}
            disabled={linkActionPending || additionsBlocked}
            onPress={() => void sendLinkRequest()}
            style={[styles.primaryButton, (linkActionPending || additionsBlocked) && styles.disabledButton]}>
            <Text style={styles.primaryButtonText}>Invia richiesta</Text>
          </Pressable>
        </View>
      )}

      {publicCode && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Richieste ricevute</Text>
          {receivedRequests.length === 0 ? (
            <Text style={styles.emptyText}>Nessuna richiesta in attesa.</Text>
          ) : (
            receivedRequests.map((request) => (
              <View key={request.request_id} style={styles.requestRow}>
                <Text style={styles.contactName}>{request.display_name}</Text>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: linkActionPending || additionsBlocked }}
                    disabled={linkActionPending || additionsBlocked}
                    onPress={() => void respondToRequest(request.request_id, true)}
                    style={[styles.smallButton, (linkActionPending || additionsBlocked) && styles.disabledButton]}>
                    <Text style={styles.smallButtonText}>Accetta</Text>
                  </Pressable>
                  <Pressable
                    disabled={linkActionPending}
                    onPress={() => void respondToRequest(request.request_id, false)}
                    style={styles.dangerButton}>
                    <Text style={styles.dangerButtonText}>Rifiuta</Text>
                  </Pressable>
                </View>
              </View>
            ))
          )}

          {sentRequests.length > 0 && (
            <>
              <Text style={styles.pendingTitle}>Richieste inviate</Text>
              {sentRequests.map((request) => (
                <View key={request.request_id} style={styles.requestRow}>
                  <Text style={styles.contactName}>{request.display_name}</Text>
                  <Text style={styles.pendingText}>In attesa</Text>
                  <Pressable
                    disabled={linkActionPending}
                    onPress={() => void cancelRequest(request.request_id)}
                    style={styles.secondaryButton}>
                    <Text style={styles.secondaryButtonText}>Annulla richiesta</Text>
                  </Pressable>
                </View>
              ))}
            </>
          )}
        </View>
      )}

      <View style={styles.section}>
        <View style={styles.smsConsentRow}>
          <View style={styles.smsConsentCopy}>
            <Text style={styles.sectionTitle}>SMS automatici di emergenza</Text>
            <Text style={styles.sectionHelp}>
              {smsAuthorizationPending ? 'Verifica in corso…' : smsReady ? contacts.length > 0 ? 'SMS autorizzati — invio e consegna da verificare' : 'SMS autorizzati — nessun contatto fidato configurato' : authorization?.verified ? 'SMS automatici NON ATTIVI' : 'Stato SMS da verificare'}
            </Text>
            <Text style={styles.sectionHelp}>
              Con il tuo consenso, SafeMeLink invia direttamente un SMS ai numeri fidati quando parte un SOS.
            </Text>
            <Text style={styles.sectionHelp}>{Platform.OS === 'android' ? smsAuthorizationMessage(authorization) : 'Funzione disponibile soltanto su Android.'}</Text>
            {Platform.OS === 'android' ? <>
              <Text style={styles.sectionHelp}>{smsDeviceMessage(authorization)}</Text>
              {!!smsPermissionHelp(authorization) && <Text style={styles.sectionHelp}>{smsPermissionHelp(authorization)}</Text>}
              <Text selectable style={styles.sectionHelp}>{smsDiagnosticSummary(authorization)}</Text>
            </> : null}
            {!!smsAuthorizationFeedback && <Text accessibilityRole="alert" style={styles.legacyPhoneWarning}>{smsAuthorizationFeedback}</Text>}
          </View>
          <Switch
            disabled={!userId || smsAuthorizationPending || !smsSupported}
            onValueChange={(value) => void setAutomaticSmsEnabled(value)}
            value={smsReady}
          />
        </View>
        {smsSupported && contacts.length === 0 && !smsReady ? <Pressable accessibilityRole="button"
          disabled={!userId || smsAuthorizationPending} style={styles.primaryButton}
          onPress={() => void setAutomaticSmsEnabled(true)}><Text style={styles.primaryButtonText}>ATTIVA SMS AUTOMATICI</Text></Pressable> : null}
        {Platform.OS === 'android' ? <Pressable accessibilityRole="button" disabled={!userId || smsAuthorizationPending} onPress={() => void loadSmsAuthorization()}>
          <Text style={styles.secondaryButtonText}>VERIFICA STATO SMS</Text>
        </Pressable> : null}
        {Platform.OS === 'android' && !smsPermission ? <Pressable accessibilityRole="button"
          onPress={() => void Linking.openSettings().catch(() => setSmsAuthorizationFeedback('Impossibile aprire le impostazioni. Apri Impostazioni Android → App → SafeMeLink → Autorizzazioni.'))}>
          <Text style={styles.secondaryButtonText}>INFORMAZIONI APP SAFEMELINK</Text>
        </Pressable> : null}
      </View>


      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Contatti salvati ({contacts.length})</Text>
        {contacts.length === 0 ? (
          <Text style={styles.emptyText}>Nessun contatto salvato.</Text>
        ) : (
          contacts.map((contact) => (
            <View key={contact.id} style={styles.contactRow}>
              <View style={styles.contactInfo}>
                <Text style={styles.contactName}>{contact.name}</Text>
                <Text style={styles.contactPhone}>
                  {contact.phone || 'Contatto SafeMeLink collegato'}
                </Text>
                <Text style={styles.contactMeta}>
                  {contact.userId
                    ? contact.phone
                      ? 'SafeMeLink collegato + numero locale'
                      : 'SafeMeLink collegato'
                    : 'Solo numero locale'}
                  {contact.phone ? ' · Canale SMS' : ''}
                </Text>
                {contact.phone && !contact.phoneE164 ? (
                  <Text style={styles.legacyPhoneWarning}>
                    Aggiungi il prefisso internazionale per identificare correttamente il numero.
                  </Text>
                ) : null}
              </View>
              <View style={styles.actions}>
                <Pressable
                  disabled={contactActionPending}
                  style={styles.smallButton}
                  onPress={() => startEdit(contact)}>
                  <Text style={styles.smallButtonText}>Modifica</Text>
                </Pressable>
                <Pressable
                  disabled={contactActionPending}
                  style={styles.dangerButton}
                  onPress={() => deleteContact(contact)}>
                  <Text style={styles.dangerButtonText}>Elimina</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </View>

      {isLoadingContacts ? (
        <Text style={styles.loadingText}>Aggiornamento contatti in corso…</Text>
      ) : null}
      {loadError ? (
        <View style={styles.loadErrorCard}>
          <Text style={styles.loadErrorText}>{loadError}</Text>
          <Pressable style={styles.secondaryButton} onPress={() => void loadContacts()}>
            <Text style={styles.secondaryButtonText}>Riprova</Text>
          </Pressable>
        </View>
      ) : null}

      {legacyContacts.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Contatti locali precedenti</Text>
          <Text style={styles.sectionHelp}>
            Questi dati non vengono sincronizzati automaticamente. Importali soltanto se vuoi
            conservarli nel tuo account SafeMeLink.
          </Text>
          {legacyContacts.map((contact) => (
            <View key={contact.id} style={styles.contactRow}>
              <View style={styles.contactInfo}>
                <Text style={styles.contactName}>{contact.name}</Text>
                <Text style={styles.contactPhone}>{contact.phone}</Text>
              </View>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: contactActionPending || additionsBlocked }}
                  disabled={contactActionPending || additionsBlocked}
                  onPress={() => void importLegacyContact(contact)}
                  style={[styles.smallButton, (contactActionPending || additionsBlocked) && styles.disabledButton]}>
                  <Text style={styles.smallButtonText}>Importa</Text>
                </Pressable>
                <Pressable
                  disabled={contactActionPending}
                  onPress={() => discardLegacyContact(contact)}
                  style={styles.dangerButton}>
                  <Text style={styles.dangerButtonText}>Rimuovi</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: '#f7f9fb',
    flex: 1,
  },
  container: {
    backgroundColor: '#f7f9fb',
    flexGrow: 1,
    padding: 20,
    paddingBottom: 96,
    paddingTop: 64,
  },
  header: {
    marginBottom: 20,
  },
  title: {
    color: '#11181c',
    fontSize: 30,
    fontWeight: '800',
  },
  subtitle: {
    color: '#52616b',
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
  },
  publicCode: {
    color: '#0a7ea4',
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: 2,
    textAlign: 'center',
  },
  qrContainer: {
    alignItems: 'center',
    backgroundColor: '#fff',
    padding: 14,
  },
  section: {
    backgroundColor: '#fff',
    borderRadius: 8,
    marginBottom: 18,
    padding: 16,
  },
  sectionTitle: {
    color: '#11181c',
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 12,
  },
  input: {
    backgroundColor: '#f0f3f5',
    borderColor: '#d7dee4',
    borderRadius: 6,
    borderWidth: 1,
    color: '#11181c',
    fontSize: 16,
    marginBottom: 10,
    padding: 12,
  },
  loadingText: {
    color: '#52616b',
    fontSize: 13,
    marginBottom: 12,
  },
  loadErrorCard: {
    backgroundColor: '#fff3f3',
    borderRadius: 8,
    marginBottom: 18,
    padding: 14,
  },
  loadErrorText: {
    color: '#9f1d1d',
    fontSize: 14,
    lineHeight: 20,
  },
  channelLabel: {
    color: '#52616b',
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 8,
  },
  smsConsentRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 14,
  },
  smsConsentCopy: {
    flex: 1,
  },
  channelRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  sectionHelp: {
    color: '#52616b',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
  channelButton: {
    borderColor: '#c8d2da',
    borderRadius: 6,
    borderWidth: 1,
    flex: 1,
    padding: 10,
  },
  channelButtonSelected: {
    backgroundColor: '#0a7ea4',
    borderColor: '#0a7ea4',
  },
  channelButtonText: {
    color: '#52616b',
    fontWeight: '700',
    textAlign: 'center',
  },
  channelButtonTextSelected: {
    color: '#fff',
  },
  primaryButton: {
    backgroundColor: '#0a7ea4',
    borderRadius: 6,
    padding: 13,
  },
  primaryButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  secondaryButton: {
    padding: 12,
  },
  secondaryButtonText: {
    color: '#0a7ea4',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  disabledButton: {
    backgroundColor: '#8a8f94',
  },
  emptyText: {
    color: '#687076',
    fontSize: 14,
  },
  contactRow: {
    borderTopColor: '#edf1f4',
    borderTopWidth: 1,
    paddingVertical: 12,
  },
  contactMeta: {
    color: '#687076',
    fontSize: 12,
    marginTop: 4,
  },
  legacyPhoneWarning: {
    color: '#9a6700',
    fontSize: 12,
    marginTop: 4,
  },
  requestRow: {
    borderTopColor: '#edf1f4',
    borderTopWidth: 1,
    gap: 10,
    paddingVertical: 12,
  },
  pendingTitle: {
    color: '#11181c',
    fontSize: 16,
    fontWeight: '800',
    marginTop: 18,
  },
  pendingText: {
    color: '#687076',
    fontSize: 14,
  },
  contactInfo: {
    marginBottom: 10,
  },
  contactName: {
    color: '#11181c',
    fontSize: 16,
    fontWeight: '800',
  },
  contactPhone: {
    color: '#52616b',
    fontSize: 14,
    marginTop: 2,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
  },
  smallButton: {
    backgroundColor: '#e8f3f7',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  smallButtonText: {
    color: '#0a7ea4',
    fontWeight: '800',
  },
  dangerButton: {
    backgroundColor: '#fdecec',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  dangerButtonText: {
    color: '#b71c1c',
    fontWeight: '800',
  },
});

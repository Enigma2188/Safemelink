import * as Notifications from 'expo-notifications';
import {
  type Href,
  usePathname,
  useRootNavigationState,
  useRouter,
} from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/backend/auth/AuthProvider';
import { ReceivedSOSRepository } from '@/backend/repositories/ReceivedSOSRepository';
import {
  isActiveSOSStatus,
  SOSLifecycleDiagnosticError,
  SOSLifecycleService,
} from '@/services/SOSLifecycleService';
import {
  parseSOSNotificationPayload,
  type SOSNotificationPayload,
} from '@/services/SOSNotificationPayload';

type ReceivedSOSState = 'unread' | 'opened' | 'dismissed';

type ReceivedSOSEvent = SOSNotificationPayload & {
  receivedAt: number;
};

const SOS_UNAVAILABLE_MESSAGE =
  'Questa emergenza non è più attiva o non è disponibile per il tuo account.';
const SOS_OPEN_ERROR_MESSAGE =
  'Impossibile verificare ora questa emergenza. Controlla la connessione e riprova.';

const isUnavailableSOS = (error: unknown) =>
  error instanceof SOSLifecycleDiagnosticError &&
  (error.category === 'invalid_sos_id' ||
    error.category === 'not_authorized_or_missing' ||
    error.category === 'unexpected_response');

export function SOSNotificationCenter() {
  const { session, isInitializing } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const rootNavigationState = useRootNavigationState();
  const insets = useSafeAreaInsets();
  const [events, setEvents] = useState<ReceivedSOSEvent[]>([]);
  const [openError, setOpenError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const eventStatesRef = useRef(new Map<string, ReceivedSOSState>());
  const pathnameRef = useRef(pathname);
  const userIdRef = useRef(session?.user.id);
  const isMountedRef = useRef(true);
  const navigationInFlightRef = useRef(false);
  const openRequestGenerationRef = useRef(0);
  const navigationReadyRef = useRef(Boolean(rootNavigationState?.key));
  const authReadyRef = useRef(!isInitializing && Boolean(session?.user.id));
  const pendingResponseRef = useRef<(SOSNotificationPayload & { owner?: string }) | null>(null);
  const lastTapRef = useRef<{ key: string; at: number } | null>(null);
  const eventOwnerRef = useRef(session?.user.id);
  const inboxRequestGenerationRef = useRef(0);
  const inboxRequestInFlightRef = useRef(false);

  pathnameRef.current = pathname;
  userIdRef.current = session?.user.id;
  navigationReadyRef.current = Boolean(rootNavigationState?.key);
  authReadyRef.current = !isInitializing && Boolean(session?.user.id);

  const removeEvent = useCallback((sosId: string, state: ReceivedSOSState) => {
    eventStatesRef.current.set(sosId, state);
    setEvents((currentEvents) => currentEvents.filter((event) => event.sosId !== sosId));
    setOpenError(null);
  }, []);

  const navigateToSOS = useCallback(
    (sosId: string) => {
      if (navigationInFlightRef.current) {
        console.info('[SafeMeLink SOS ricevuto] Navigazione duplicata ignorata.');
        return;
      }

      const routePath = `/sos/${sosId}`;
      if (pathnameRef.current === routePath) {
        removeEvent(sosId, 'opened');
        return;
      }

      navigationInFlightRef.current = true;
      console.info('[SafeMeLink SOS ricevuto] Apertura dettaglio avviata.');

      try {
        router.push(routePath as Href);
        removeEvent(sosId, 'opened');
        console.info('[SafeMeLink SOS ricevuto] Apertura dettaglio richiesta.');
      } catch {
        lastTapRef.current = null;
        eventStatesRef.current.set(sosId, 'unread');
        setEvents(rows => rows.some(row => row.sosId === sosId) ? rows :
          [{ type: 'sos_alert', sosId, receivedAt: Date.now() }, ...rows]);
        setOpenError(SOS_OPEN_ERROR_MESSAGE);
        console.warn('[SafeMeLink SOS ricevuto] Apertura dettaglio non riuscita.', {
          category: 'navigation',
        });
      } finally {
        navigationInFlightRef.current = false;
      }
    },
    [removeEvent, router],
  );

  const enqueueForegroundSOS = useCallback((data: unknown) => {
    const payload = parseSOSNotificationPayload(data);

    if (!payload) {
      return;
    }

    if (!userIdRef.current) {
      console.warn('[SafeMeLink SOS ricevuto] Evento ignorato: sessione non disponibile.');
      return;
    }

    const routePath = `/sos/${payload.sosId}`;
    if (pathnameRef.current === routePath) {
      eventStatesRef.current.set(payload.sosId, 'opened');
      return;
    }

    if (eventStatesRef.current.has(payload.sosId)) {
      console.info('[SafeMeLink SOS ricevuto] Evento duplicato ignorato.');
      return;
    }

    eventStatesRef.current.set(payload.sosId, 'unread');
    setEvents((currentEvents) => [
      ...currentEvents,
      { ...payload, receivedAt: Date.now() },
    ]);
    setOpenError(null);
    console.info('[SafeMeLink SOS ricevuto] SOS_NOTIFICATION_FOREGROUND');
    console.info('[SafeMeLink SOS ricevuto] Avviso interno mostrato.');
  }, []);

  const refreshActiveInbox = useCallback(async () => {
    const expectedUserId = userIdRef.current;
    if (!expectedUserId || inboxRequestInFlightRef.current) {
      return;
    }

    inboxRequestInFlightRef.current = true;
    const requestGeneration = ++inboxRequestGenerationRef.current;
    try {
      const knownAtRequest = new Set(eventStatesRef.current.keys());
      const activeRows = await ReceivedSOSRepository.listActive();
      if (
        !isMountedRef.current ||
        userIdRef.current !== expectedUserId ||
        inboxRequestGenerationRef.current !== requestGeneration
      ) {
        return;
      }

      const activeIds = new Set(activeRows.map((row) => row.sos_id));
      eventStatesRef.current.forEach((state, sosId) => {
        if (state === 'unread' && knownAtRequest.has(sosId) && !activeIds.has(sosId)) {
          eventStatesRef.current.delete(sosId);
        }
      });
      setEvents((currentEvents) => {
        const retained = currentEvents.filter((event) => !knownAtRequest.has(event.sosId) || activeIds.has(event.sosId));
        const retainedIds = new Set(retained.map((event) => event.sosId));
        const recovered = activeRows
          .filter(
            (row) =>
              !retainedIds.has(row.sos_id) &&
              !eventStatesRef.current.has(row.sos_id),
          )
          .map((row) => {
            eventStatesRef.current.set(row.sos_id, 'unread');
            return {
              type: 'sos_alert' as const,
              sosId: row.sos_id,
              receivedAt: Date.parse(row.event_time) || Date.now(),
            };
          });
        return [...retained, ...recovered];
      });
      setOpenError(null);
      return true;
    } catch (error: unknown) {
      console.warn('[SafeMeLink SOS ricevuto] Inbox non aggiornata.', {
        category: error instanceof Error ? error.name : 'unknown',
      });
      return false;
    } finally {
      if (inboxRequestGenerationRef.current === requestGeneration) {
        inboxRequestInFlightRef.current = false;
      }
    }
  }, []);

  const handleNotificationResponse = useCallback(
    (response: Notifications.NotificationResponse) => {
      const payload = parseSOSNotificationPayload(
        response.notification.request.content.data,
      );

      if (!payload) {
        return;
      }

      console.info('[SafeMeLink SOS ricevuto] SOS_NOTIFICATION_RESPONSE');

      const tap = response.notification.request.identifier + '/' + payload.sosId;
      const previous = lastTapRef.current;
      const at = Date.now();
      if (previous?.key === tap && at >= previous.at && at - previous.at < 1500) return;
      lastTapRef.current = { key: tap, at };
      if (!navigationReadyRef.current || !authReadyRef.current) {
        pendingResponseRef.current = { ...payload, owner: userIdRef.current };
        console.info('[SafeMeLink SOS ricevuto] Apertura in attesa della disponibilità app.');
        return;
      }

      openRequestGenerationRef.current += 1;
      setIsOpening(false);
      navigateToSOS(payload.sosId);
    },
    [navigateToSOS],
  );

  useEffect(() => {
    if (eventOwnerRef.current === session?.user.id) return;
    eventOwnerRef.current = session?.user.id;
    const pending = pendingResponseRef.current;
    if (pending?.owner && pending.owner !== session?.user.id) pendingResponseRef.current = null;
    eventStatesRef.current.clear();
    setEvents([]);
    setOpenError(null);
    setNotice(null);
    setIsOpening(false);
    navigationInFlightRef.current = false;
    openRequestGenerationRef.current += 1;
    inboxRequestGenerationRef.current += 1;
    inboxRequestInFlightRef.current = false;
  }, [session?.user.id]);

  useEffect(() => {
    isMountedRef.current = true;
    let subscribed = true;
    let liveTap = false;
    const consume = (response: Notifications.NotificationResponse) => {
      handleNotificationResponse(response);
      void Notifications.clearLastNotificationResponseAsync().catch(() => {
        console.warn('[SafeMeLink SOS ricevuto] Pulizia risposta non riuscita.');
      });
    };
    const ownerAtRead = userIdRef.current;
    const receivedSubscription = Notifications.addNotificationReceivedListener(
      (notification) => {
        if (subscribed) enqueueForegroundSOS(notification.request.content.data);
      },
    );
    const responseSubscription =
      Notifications.addNotificationResponseReceivedListener(response => {
        if (!subscribed || !parseSOSNotificationPayload(response.notification.request.content.data)) return;
        liveTap = true;
        consume(response);
      });

    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response && subscribed && !liveTap && isMountedRef.current &&
            (!ownerAtRead || ownerAtRead === userIdRef.current) &&
            parseSOSNotificationPayload(response.notification.request.content.data)) {
          consume(response);
        }
      })
      .catch(() => {
        console.warn('[SafeMeLink SOS ricevuto] Risposta iniziale non disponibile.', {
          category: 'notification_response_unavailable',
        });
      });

    return () => {
      subscribed = false;
      isMountedRef.current = false;
      receivedSubscription.remove();
      responseSubscription.remove();
      navigationInFlightRef.current = false;
      openRequestGenerationRef.current += 1;
    };
  }, [enqueueForegroundSOS, handleNotificationResponse]);

  useEffect(() => {
    if (isInitializing || !session?.user.id) {
      return;
    }

    const expectedUserId = session.user.id;
    let valid = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const cancel = () => {
      if (retry !== null) clearTimeout(retry);
      retry = null;
    };
    const refresh = async () => {
      if (!valid || userIdRef.current !== expectedUserId || AppState.currentState !== 'active') return;
      const success = await refreshActiveInbox();
      if (success !== false || !valid || userIdRef.current !== expectedUserId ||
          AppState.currentState !== 'active' || attempts >= 3) return;
      cancel();
      retry = setTimeout(() => { void refresh(); }, 5000 * 2 ** attempts++);
    };
    queueMicrotask(() => { void refresh(); });
    const subscription = AppState.addEventListener('change', (nextState) => {
      cancel();
      if (nextState === 'active') {
        attempts = 0;
        void refresh();
      }
    });
    return () => {
      valid = false;
      cancel();
      subscription.remove();
      inboxRequestGenerationRef.current += 1;
      inboxRequestInFlightRef.current = false;
    };
  }, [isInitializing, refreshActiveInbox, session?.user.id]);

  useEffect(() => {
    if (
      !rootNavigationState?.key ||
      isInitializing ||
      !session?.user.id ||
      !pendingResponseRef.current
    ) {
      return;
    }

    const pendingResponse = pendingResponseRef.current;
    pendingResponseRef.current = null;
    openRequestGenerationRef.current += 1;
    setIsOpening(false);
    navigateToSOS(pendingResponse.sosId);
  }, [isInitializing, navigateToSOS, rootNavigationState?.key, session?.user.id]);

  const currentEvent = events[0] ?? null;

  const openCurrentSOS = useCallback(async () => {
    if (!currentEvent || isOpening || navigationInFlightRef.current) {
      return;
    }

    setIsOpening(true);
    setOpenError(null);
    const requestGeneration = ++openRequestGenerationRef.current;

    try {
      const remoteState = await SOSLifecycleService.getStatus(currentEvent.sosId);

      if (
        !isMountedRef.current ||
        requestGeneration !== openRequestGenerationRef.current
      ) {
        return;
      }

      if (!isActiveSOSStatus(remoteState.sos_status)) {
        removeEvent(currentEvent.sosId, 'dismissed');
        setNotice(SOS_UNAVAILABLE_MESSAGE);
        return;
      }

      navigateToSOS(currentEvent.sosId);
    } catch (error: unknown) {
      if (
        isMountedRef.current &&
        requestGeneration === openRequestGenerationRef.current
      ) {
        if (isUnavailableSOS(error)) {
          removeEvent(currentEvent.sosId, 'dismissed');
          setNotice(SOS_UNAVAILABLE_MESSAGE);
        } else {
          setOpenError(SOS_OPEN_ERROR_MESSAGE);
        }
      }
    } finally {
      if (
        isMountedRef.current &&
        requestGeneration === openRequestGenerationRef.current
      ) {
        setIsOpening(false);
      }
    }
  }, [currentEvent, isOpening, navigateToSOS, removeEvent]);

  if (isInitializing || !session?.user.id || eventOwnerRef.current !== session.user.id) return null;
  const displayedEvent = notice ? null : currentEvent;

  if (!displayedEvent && !openError && !notice) {
    return null;
  }

  return (
    <View
      pointerEvents="box-none"
      style={[styles.layer, { paddingTop: insets.top + 8 }]}
    >
      <View
        accessibilityLiveRegion="assertive"
        accessibilityRole="alert"
        style={[styles.banner, !displayedEvent && styles.infoBanner]}
      >
        <View style={styles.headerRow}>
          <Text style={styles.title}>
            {displayedEvent ? 'SOS RICEVUTO' : 'AGGIORNAMENTO SOS'}
          </Text>
          <Pressable
            accessibilityLabel="Chiudi avviso SOS"
            accessibilityRole="button"
            hitSlop={12}
            onPress={() => {
              if (displayedEvent) {
                openRequestGenerationRef.current += 1;
                setIsOpening(false);
                removeEvent(displayedEvent.sosId, 'dismissed');
              } else {
                setOpenError(null);
                setNotice(null);
              }
            }}
          >
            <Text style={styles.closeText}>CHIUDI</Text>
          </Pressable>
        </View>

        <Text style={styles.message}>
          {notice ?? openError ?? 'Un utente SafeMeLink ha attivato un’emergenza.'}
        </Text>

        {displayedEvent ? (
          <>
            {events.length > 1 ? (
              <Text style={styles.queueText}>
                Altre emergenze in attesa: {events.length - 1}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={isOpening}
              style={[styles.openButton, isOpening && styles.disabledButton]}
              onPress={() => void openCurrentSOS()}
            >
              <Text style={styles.openButtonText}>
                {isOpening ? 'VERIFICA IN CORSO…' : 'APRI EMERGENZA'}
              </Text>
            </Pressable>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    left: 12,
    position: 'absolute',
    right: 12,
    top: 0,
    zIndex: 1000,
  },
  banner: {
    backgroundColor: '#7F1024',
    borderColor: '#FF5A72',
    borderRadius: 16,
    borderWidth: 1,
    elevation: 12,
    padding: 16,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
  },
  infoBanner: {
    backgroundColor: '#17213A',
    borderColor: '#45B7FF',
  },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  closeText: {
    color: '#FFE5EA',
    fontSize: 12,
    fontWeight: '800',
  },
  message: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 21,
    marginTop: 8,
  },
  queueText: {
    color: '#FFD5DD',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 8,
  },
  openButton: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  disabledButton: {
    opacity: 0.65,
  },
  openButtonText: {
    color: '#8D1027',
    fontSize: 14,
    fontWeight: '900',
  },
});

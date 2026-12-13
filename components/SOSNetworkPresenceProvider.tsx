import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { useAuth } from '@/backend/auth/AuthProvider';
import { BackendError } from '@/backend/errors/BackendError';
import {
  SOSNetworkPresenceRepository,
  SOSNetworkPresenceTimeoutError,
} from '@/backend/repositories/SOSNetworkPresenceRepository';
import {
  SOSNetworkBackgroundUnavailableError,
  SOSNetworkLocationServicesDisabledError,
  SOSNetworkLocationTimeoutError,
  SOSNetworkPermissionError,
  SOSNetworkPresenceService,
} from '@/services/SOSNetworkPresenceService';
import { SOSNetworkLocationStorage } from '@/storage/SOSNetworkLocationStorage';

export type SOSNetworkAvailabilityStatus =
  | 'loading'
  | 'off'
  | 'position_unconfirmed'
  | 'available'
  | 'foreground_permission_required'
  | 'background_permission_required'
  | 'notification_permission_required'
  | 'location_services_required'
  | 'offline'
  | 'error';

type SOSNetworkContextValue = {
  enabled: boolean;
  isLoading: boolean;
  isSaving: boolean;
  status: SOSNetworkAvailabilityStatus;
  message: string | null;
  setEnabled: (enabled: boolean) => Promise<void>;
};

const SOSNetworkContext = createContext<SOSNetworkContextValue | undefined>(undefined);
const FOREGROUND_REFRESH_MS = 5 * 60 * 1_000;

const userMessageForError = (error: unknown) => {
  if (error instanceof SOSNetworkPermissionError) {
    return error.message;
  }
  if (error instanceof SOSNetworkBackgroundUnavailableError) {
    return error.message;
  }
  if (
    error instanceof SOSNetworkLocationServicesDisabledError ||
    error instanceof SOSNetworkLocationTimeoutError ||
    error instanceof SOSNetworkPresenceTimeoutError ||
    error instanceof BackendError
  ) {
    return error.message;
  }
  return 'Disponibilità rete SOS temporaneamente non verificabile.';
};

export function SOSNetworkPresenceProvider({ children }: PropsWithChildren) {
  const { session, isInitializing, isOffline } = useAuth();
  const userId = session?.user.id ?? null;
  const [enabled, setEnabledState] = useState(false);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<SOSNetworkAvailabilityStatus>('loading');
  const [message, setMessage] = useState<string | null>(null);
  const generationRef = useRef(0);
  const activeUserIdRef = useRef(userId);
  const previousUserIdRef = useRef(userId);
  const saveInFlightRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);
  activeUserIdRef.current = userId;

  useEffect(() => {
    const previousUserId = previousUserIdRef.current;
    previousUserIdRef.current = userId;
    if (previousUserId && previousUserId !== userId) {
      void SOSNetworkPresenceService.stopBackgroundUpdates().catch(() => undefined);
      void SOSNetworkLocationStorage.clear(previousUserId).catch(() => undefined);
    }
  }, [userId]);

  useEffect(() => {
    const generation = ++generationRef.current;
    let isCurrent = true;

    setEnabledState(false);
    setLoadedUserId(null);
    setIsSaving(false);
    setMessage(null);

    if (isInitializing) {
      setIsLoading(true);
      setStatus('loading');
      return () => {
        isCurrent = false;
      };
    }

    if (!userId) {
      setIsLoading(false);
      setStatus('off');
      void SOSNetworkPresenceService.stopBackgroundUpdates().catch(() => undefined);
      return () => {
        isCurrent = false;
      };
    }

    if (isOffline) {
      setIsLoading(false);
      setStatus('offline');
      setMessage('Connettiti per verificare la disponibilità alla rete SOS.');
      return () => {
        isCurrent = false;
      };
    }

    setIsLoading(true);
    setStatus('loading');
    let retry: ReturnType<typeof setTimeout> | null = null;
    let loadingPreference = false;
    let needsRetry = false;
    const loadPreference = async () => {
      if (!isCurrent || generation !== generationRef.current || loadingPreference) return;
      loadingPreference = true;
      needsRetry = false;
      if (retry !== null) clearTimeout(retry);
      try {
        const storedEnabled = await SOSNetworkPresenceRepository.getPreference();
        if (!isCurrent || generation !== generationRef.current) {
          return;
        }
        setEnabledState(storedEnabled);
        setLoadedUserId(userId);
        setStatus(storedEnabled ? 'loading' : 'off');
        console.info('[SafeMeLink Rete SOS] SOS_NETWORK_PREFERENCE_LOADED', {
          enabled: storedEnabled,
        });
      } catch (loadError: unknown) {
        if (!isCurrent || generation !== generationRef.current) {
          return;
        }
        setStatus('error');
        setMessage(userMessageForError(loadError));
        needsRetry = true;
        if (AppState.currentState === 'active') {
          retry = setTimeout(() => {
            if (AppState.currentState === 'active') void loadPreference();
          }, 30_000);
        }
      } finally {
        loadingPreference = false;
        if (isCurrent && generation === generationRef.current) {
          setIsLoading(false);
        }
      }
    };
    void loadPreference();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && needsRetry) void loadPreference();
    });
    return () => {
      if (retry !== null) clearTimeout(retry);
      subscription.remove();
      isCurrent = false;
      generationRef.current += 1;
    };
  }, [isInitializing, isOffline, userId]);

  useEffect(() => {
    let isCurrent = true;
    let appState: AppStateStatus = AppState.currentState;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let operationInFlight = false;
    let consecutiveFailures = 0;
    const expectedUserId = userId;
    const shouldRun = Boolean(
      expectedUserId && loadedUserId === expectedUserId && enabled && !isOffline,
    );

    const clearRefresh = () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
    };

    const isOperationCurrent = () =>
      isCurrent &&
      !isSaving &&
      appState === 'active' &&
      shouldRun &&
      activeUserIdRef.current === expectedUserId;

    const scheduleRefresh = (delayMs = FOREGROUND_REFRESH_MS) => {
      clearRefresh();
      if (!isOperationCurrent()) {
        return;
      }
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshPresence();
      }, delayMs);
    };

    const refreshPresence = async () => {
      if (!expectedUserId || operationInFlight || !isOperationCurrent()) {
        return;
      }
      operationInFlight = true;
      setStatus('loading');
      setMessage('Verifica della posizione per la Rete SOS…');
      let backgroundError: unknown = null;
      try {
        try {
          await SOSNetworkPresenceService.startBackgroundUpdates(expectedUserId);
        } catch (startError: unknown) {
          backgroundError = startError;
        }
        if (!isOperationCurrent()) return;
        const published = await SOSNetworkPresenceService.publishForegroundPresence(
          expectedUserId,
        );
        if (isOperationCurrent()) {
          const backgroundPermissionMissing =
            backgroundError instanceof SOSNetworkPermissionError;
          const notificationPermission =
            await SOSNetworkPresenceService.getNotificationPermissionState();
          if (!isOperationCurrent()) {
            return;
          }
          consecutiveFailures = published && !backgroundError ? 0 : consecutiveFailures + 1;
          if (!published) {
            setStatus('position_unconfirmed');
            setMessage('Posizione per la Rete SOS non aggiornata. SafeMeLink riproverà automaticamente.');
          } else if (backgroundPermissionMissing) {
            setStatus('background_permission_required');
            setMessage('Posizione aggiornata. Consenti la posizione sempre per aggiornarti anche in background.');
          } else if (!notificationPermission.granted) {
            setStatus('notification_permission_required');
            setMessage('Posizione aggiornata. Autorizza le notifiche per ricevere gli avvisi SOS.');
          } else if (backgroundError) {
            setStatus('error');
            setMessage('Posizione aggiornata con app aperta. Aggiornamento in background non disponibile.');
          } else {
            setStatus('available');
            setMessage('Posizione per la Rete SOS aggiornata alle ' +
              new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) + '.');
          }
        }
      } catch (refreshError: unknown) {
        consecutiveFailures += 1;
        if (isOperationCurrent()) {
          setStatus(
            refreshError instanceof SOSNetworkLocationServicesDisabledError
              ? 'location_services_required'
              : refreshError instanceof SOSNetworkPermissionError
                ? refreshError.permission === 'foreground'
                  ? 'foreground_permission_required'
                  : 'background_permission_required'
                : 'error',
          );
          setMessage(userMessageForError(refreshError));
          console.warn('[SafeMeLink Rete SOS] Disponibilità non aggiornata.', {
            category: refreshError instanceof Error ? refreshError.name : 'unknown',
          });
        }
      } finally {
        operationInFlight = false;
        const retryDelay =
          consecutiveFailures > 0 && consecutiveFailures <= 3
            ? 30_000 * 2 ** (consecutiveFailures - 1)
            : FOREGROUND_REFRESH_MS;
        scheduleRefresh(retryDelay);
      }
    };

    const subscription = AppState.addEventListener('change', (nextState) => {
      appState = nextState;
      clearRefresh();
      if (nextState === 'active') {
        void refreshPresence();
      }
    });

    if (shouldRun && appState === 'active') {
      void refreshPresence();
    } else if (expectedUserId && loadedUserId === expectedUserId && !enabled && !isOffline && !isInitializing) {
      // Stop only for a confirmed OFF. Hydration and transient network loss are not opt-outs.
      clearRefresh();
      void SOSNetworkPresenceService.stopBackgroundUpdates().catch(() => undefined);
    }

    return () => {
      isCurrent = false;
      clearRefresh();
      subscription.remove();
    };
  }, [enabled, isInitializing, isOffline, isSaving, loadedUserId, userId]);

  const setEnabled = useCallback(
    (nextEnabled: boolean) => {
      if (saveInFlightRef.current?.userId === userId) {
        return saveInFlightRef.current.promise;
      }
      if (!userId || isOffline) {
        return Promise.reject(new Error('Connessione e sessione necessarie.'));
      }

      const expectedUserId = userId;
      const request = (async () => {
        setIsSaving(true);
        setMessage(null);

        if (nextEnabled) {
          console.info('[SafeMeLink Rete SOS] SOS_NETWORK_OPT_IN_REQUESTED');
          await SOSNetworkPresenceService.requestPermissions();
          if (activeUserIdRef.current !== expectedUserId) {
            return;
          }
          if (!(await SOSNetworkPresenceRepository.updatePreference(true))) {
            throw new Error('Attivazione non confermata.');
          }
          console.info('[SafeMeLink Rete SOS] SOS_NETWORK_OPT_IN_ENABLED');
          if (activeUserIdRef.current !== expectedUserId) {
            await SOSNetworkPresenceService.stopBackgroundUpdates().catch(() => undefined);
            return;
          }
          generationRef.current += 1;
          setIsLoading(false);
          // The enabled-state effect owns both task startup and the first publication.
          setStatus('loading');
          setEnabledState(true);
          setLoadedUserId(expectedUserId);
        } else {
          generationRef.current += 1;
          let stopError: unknown = null;
          try {
            await SOSNetworkPresenceService.stopBackgroundUpdates();
          } catch (backgroundStopError: unknown) {
            stopError = backgroundStopError;
          }
          if (activeUserIdRef.current !== expectedUserId) {
            return;
          }
          if (await SOSNetworkPresenceRepository.updatePreference(false)) {
            throw new Error('Pausa non confermata.');
          }
          if (activeUserIdRef.current !== expectedUserId) {
            return;
          }
          // updatePreference(false) also deactivates presence atomically.
          await SOSNetworkLocationStorage.clear(expectedUserId).catch(() => undefined);
          if (activeUserIdRef.current !== expectedUserId) {
            return;
          }
          setEnabledState(false);
          setLoadedUserId(expectedUserId);
          setStatus('off');
          setMessage(stopError ? 'Avvisi dei vicini sospesi. Arresto GPS da verificare.' : 'Non disturbare per i vicini. Premi ATTIVA per riprendere.');
          if (stopError) {
            console.warn('[SafeMeLink Rete SOS] Arresto task non confermato.', {
              category: stopError instanceof Error ? stopError.name : 'unknown',
            });
          }
        }
      })()
        .catch((saveError: unknown) => {
          if (activeUserIdRef.current === expectedUserId) {
            setStatus(
              saveError instanceof SOSNetworkLocationServicesDisabledError
                ? 'location_services_required'
                : saveError instanceof SOSNetworkPermissionError
                  ? saveError.permission === 'foreground'
                    ? 'foreground_permission_required'
                    : 'background_permission_required'
                  : 'error',
            );
            setMessage(userMessageForError(saveError));
            console.warn('[SafeMeLink Rete SOS] SOS_NETWORK_OPT_IN_FAILURE', {
              category: saveError instanceof Error ? saveError.name : 'unknown',
            });
          }
          throw saveError;
        })
        .finally(() => {
          if (saveInFlightRef.current?.promise === request) {
            saveInFlightRef.current = null;
          }
          if (activeUserIdRef.current === expectedUserId) {
            setIsSaving(false);
          }
        });

      saveInFlightRef.current = { userId: expectedUserId, promise: request };
      return request;
    },
    [isOffline, userId],
  );

  const value = useMemo<SOSNetworkContextValue>(
    () => ({ enabled, isLoading, isSaving, message, setEnabled, status }),
    [enabled, isLoading, isSaving, message, setEnabled, status],
  );

  return <SOSNetworkContext.Provider value={value}>{children}</SOSNetworkContext.Provider>;
}

export function useSOSNetworkPresence() {
  const context = useContext(SOSNetworkContext);
  if (!context) {
    throw new Error('useSOSNetworkPresence deve essere usato nel relativo provider.');
  }
  return context;
}

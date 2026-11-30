import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { Link, useFocusEffect } from 'expo-router';
import { VoiceSOSRecoveryPanel } from '@/components/VoiceSOSRecoveryPanel';
import { voiceLabEnabled } from '@/services/VoiceLabCoordinator';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useAuth } from '@/backend/auth/AuthProvider';
import { KeyboardSafeScrollView as ScrollView, KeyboardSafeTextInput as TextInput } from '@/components/KeyboardSafeForm';
import { VoiceProtectionRuntime, type VoiceRecognitionState } from '@/services/VoiceProtectionRuntime';
import { VoiceProtectionService } from '@/services/VoiceProtectionService';
import { stopVoiceRecognition } from '@/services/VoiceRecognitionStop';
import { voiceReadinessMessage } from '@/services/VoiceRecognitionCapabilities';
import { normalizePassphrase } from '@/storage/PassphraseStorage';
import {
  DEFAULT_VOICE_PROTECTION_SETTINGS,
  type VoiceProtectionDurationMinutes,
  type VoiceProtectionSettings,
  VoiceProtectionStorage,
} from '@/storage/VoiceProtectionStorage';

const DURATION_OPTIONS: {
  label: string;
  value: VoiceProtectionDurationMinutes;
}[] = [
  { label: '30 min', value: 30 },
  { label: '1 ora', value: 60 },
  { label: '2 ore', value: 120 },
  { label: 'Finché la disattivi', value: 0 },
];
const VOICE_SETTINGS_LOAD_TIMEOUT_MS = 8_000;
const VOICE_SETTINGS_SAVE_TIMEOUT_MS = 8_000;

type MicrophoneState = 'off' | 'ready' | 'error';
type PassphraseSaveFeedback = {
  status: 'pending' | 'success' | 'error';
  text: string;
};

const formatRemainingTime = (expiresAt: string | null, now: number) => {
  if (!expiresAt) {
    return 'Fino alla disattivazione manuale';
  }

  const remainingSeconds = Math.max(
    0,
    Math.ceil((new Date(expiresAt).getTime() - now) / 1000),
  );
  const hours = Math.floor(remainingSeconds / 3600);
  const minutes = Math.floor((remainingSeconds % 3600) / 60);
  const seconds = remainingSeconds % 60;

  return hours > 0
    ? `${hours}h ${String(minutes).padStart(2, '0')}m`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
};

const loadSettingsWithTimeout = async (userId: string) => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      VoiceProtectionStorage.get(userId),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Caricamento locale troppo lento. Riprova.')),
          VOICE_SETTINGS_LOAD_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

const runWithTimeout = async <T,>(
  operation: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
) => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

export default function VoiceProtectionScreen() {
  const { session, isInitializing } = useAuth();
  const userId = session?.user.id ?? null;
  const activeUserIdRef = useRef(userId);
  activeUserIdRef.current = userId;
  const [settings, setSettings] = useState<VoiceProtectionSettings>(
    DEFAULT_VOICE_PROTECTION_SETTINGS,
  );
  const [passphraseDraft, setPassphraseDraft] = useState('');
  const [passphraseVisible, setPassphraseVisible] = useState(false);
  const [microphoneState, setMicrophoneState] = useState<MicrophoneState>('off');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [activationFeedback, setActivationFeedback] = useState('');
  const [recognitionState, setRecognitionState] = useState<VoiceRecognitionState>(() =>
    VoiceProtectionRuntime.getRecognitionState(userId));
  const [italianModelDownloadRequired, setItalianModelDownloadRequired] = useState(false);
  const [passphraseSaveFeedback, setPassphraseSaveFeedback] =
    useState<PassphraseSaveFeedback | null>(null);
  const [now, setNow] = useState(Date.now());
  const screenActiveRef = useRef(false);
  const screenGenerationRef = useRef(0);
  const refreshInFlightRef = useRef<symbol | null>(null);
  const refreshRequestedRef = useRef(false);
  const refreshGenerationRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const activationInFlightRef = useRef(false);
  const activationCancellationRef = useRef(0);
  const deactivationInFlightRef = useRef(false);
  const settingsRefreshPendingRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const passphraseEditRevisionRef = useRef(0);
  const passphraseDraftDirtyRef = useRef(false);

  useEffect(() => {
    passphraseEditRevisionRef.current += 1;
    passphraseDraftDirtyRef.current = false;
    setPassphraseDraft('');
    setPassphraseVisible(false);
    setPassphraseSaveFeedback(null);
  }, [userId]);

  useEffect(() => {
    setRecognitionState(VoiceProtectionRuntime.getRecognitionState(userId));
    return VoiceProtectionRuntime.onRecognitionStateChanged((owner, state) => {
      if (owner === userId) setRecognitionState(state);
    });
  }, [userId]);

  useEffect(() => {
    if (!italianModelDownloadRequired) {
      return;
    }

    let verificationGeneration = 0;
    const verifyDownloadedModel = async () => {
      const generation = verificationGeneration + 1;
      verificationGeneration = generation;
      const readiness = await VoiceProtectionService.getRecognitionReadiness('it-IT');
      if (
        generation !== verificationGeneration ||
        !screenActiveRef.current ||
        readiness !== 'ready'
      ) {
        return;
      }
      setItalianModelDownloadRequired(false);
      setMessage('Modello italiano offline disponibile. Ora puoi attivare la protezione.');
    };
    const appStateSubscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void verifyDownloadedModel();
      }
    });

    return () => {
      verificationGeneration += 1;
      appStateSubscription.remove();
    };
  }, [italianModelDownloadRequired]);

  const refreshState = useCallback(async (showLoading = true) => {
    if (refreshInFlightRef.current) {
      refreshRequestedRef.current = true;
      return;
    }

    const request = Symbol();
    refreshInFlightRef.current = request;
    const refreshGeneration = refreshGenerationRef.current + 1;
    refreshGenerationRef.current = refreshGeneration;
    const passphraseEditRevision = passphraseEditRevisionRef.current;

    if (!userId) {
      if (screenActiveRef.current) {
        setSettings(DEFAULT_VOICE_PROTECTION_SETTINGS);
        setPassphraseDraft('');
        setMicrophoneState('off');
        setLoadError(null);
        setIsLoading(false);
      }
      refreshInFlightRef.current = null;
      return;
    }

    if (showLoading && screenActiveRef.current) {
      setIsLoading(true);
    }
    if (screenActiveRef.current) {
      setLoadError(null);
    }

    try {
      const storedSettings = await loadSettingsWithTimeout(userId);
      const hasExpired =
        storedSettings.expiresAt !== null &&
        new Date(storedSettings.expiresAt).getTime() <= Date.now();
      const shouldReconcileStoppedState =
        storedSettings.enabled && (hasExpired || VoiceProtectionRuntime.isRecognitionStopped(userId));
      const reconciledSettings: VoiceProtectionSettings = shouldReconcileStoppedState
        ? {
            ...storedSettings,
            enabled: false,
            enabledAt: null,
            expiresAt: null,
          }
        : storedSettings;

      if (
        shouldReconcileStoppedState &&
        screenActiveRef.current &&
        refreshGenerationRef.current === refreshGeneration
      ) {
        await runWithTimeout(
          VoiceProtectionStorage.save(userId, reconciledSettings),
          VOICE_SETTINGS_SAVE_TIMEOUT_MS,
          'Il salvataggio locale non risponde. Riprova.',
        );
        VoiceProtectionRuntime.notifySettingsChanged(userId);
      }

      if (
        screenActiveRef.current &&
        refreshGenerationRef.current === refreshGeneration
      ) {
        setSettings(reconciledSettings);
        // A background refresh must not replace a phrase typed while it ran.
        if (passphraseEditRevisionRef.current === passphraseEditRevision &&
          !passphraseDraftDirtyRef.current && !saveInFlightRef.current) {
          setPassphraseDraft(reconciledSettings.passphrase);
        }
        setMicrophoneState(reconciledSettings.enabled && VoiceProtectionService.isRunning() &&
          VoiceProtectionRuntime.getRecognitionState(userId) === 'listening' ? 'ready' : 'off');
      }
    } catch (error) {
      if (
        screenActiveRef.current &&
        refreshGenerationRef.current === refreshGeneration
      ) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : 'Impossibile caricare le impostazioni di Protezione Vocale.';
        setSettings(DEFAULT_VOICE_PROTECTION_SETTINGS);
        if (!passphraseDraftDirtyRef.current) setPassphraseDraft('');
        setMicrophoneState('error');
        setLoadError(errorMessage);
        setMessage(errorMessage);
      }
    } finally {
      if (refreshInFlightRef.current === request) {
        refreshInFlightRef.current = null;
        if (screenActiveRef.current) setIsLoading(false);
        if (refreshRequestedRef.current && screenActiveRef.current) {
          refreshRequestedRef.current = false;
          void refreshState(false);
        }
      }
    }
  }, [userId]);

  useEffect(
    () =>
      VoiceProtectionRuntime.onSettingsChanged((changedUserId) => {
        if (changedUserId !== userId || !screenActiveRef.current) {
          return;
        }
        if (activationInFlightRef.current) {
          settingsRefreshPendingRef.current = true;
          return;
        }
        void refreshState(false);
      }),
    [refreshState, userId],
  );

  useFocusEffect(
    useCallback(() => {
      screenActiveRef.current = true;
      screenGenerationRef.current += 1;
      setIsSaving(saveInFlightRef.current);
      void refreshState(true);

      return () => {
        refreshGenerationRef.current += 1;
        refreshRequestedRef.current = false;
        refreshInFlightRef.current = null;
        screenActiveRef.current = false;
      };
    }, [refreshState]),
  );

  useEffect(() => {
    if (!settings.enabled || !settings.expiresAt) {
      return;
    }

    const clock = setInterval(() => {
      const currentTime = Date.now();
      if (screenActiveRef.current) {
        setNow(currentTime);
      }
      const expiresAt = settingsRef.current.expiresAt;

      if (
        screenActiveRef.current &&
        settingsRef.current.enabled &&
        expiresAt &&
        new Date(expiresAt).getTime() <= currentTime
      ) {
        void refreshState(false);
      }
    }, 1000);

    return () => {
      clearInterval(clock);
    };
  }, [refreshState, settings.enabled, settings.expiresAt]);

  const durationLabel = useMemo(
    () =>
      DURATION_OPTIONS.find((option) => option.value === settings.durationMinutes)
        ?.label ?? '1 ora',
    [settings.durationMinutes],
  );

  const savePassphrase = async () => {
    if (settingsRef.current.enabled) {
      setMessage('Disattiva Protezione Vocale prima di modificare la parola d’ordine.');
      return;
    }
    if (saveInFlightRef.current || activationInFlightRef.current || deactivationInFlightRef.current) {
      console.info('[VoiceProtection] salvataggio ignorato: operazione già in corso');
      return;
    }

    if (!userId) {
      const feedback = 'Accedi prima di configurare Protezione Vocale.';
      setPassphraseSaveFeedback({ status: 'error', text: feedback });
      setMessage(feedback);
      return;
    }

    const trimmedPassphrase = passphraseDraft.trim();
    const normalizedPassphrase = normalizePassphrase(trimmedPassphrase);

    if (normalizedPassphrase.length < 3) {
      const feedback = 'La parola d’ordine deve contenere almeno 3 caratteri.';
      setPassphraseSaveFeedback({ status: 'error', text: feedback });
      setMessage(feedback);
      return;
    }

    const startedAt = Date.now();
    const screenGeneration = screenGenerationRef.current;
    saveInFlightRef.current = true;
    refreshGenerationRef.current += 1;
    setIsSaving(true);
    setMessage('');
    setPassphraseSaveFeedback({ status: 'pending', text: 'Salvataggio in corso…' });
    console.info('[VoiceProtection] inizio salvataggio parola');

    try {
      // OFF is requested immediately, but Android teardown is asynchronous.
      // Never commit a different phrase until the native listener is inactive.
      VoiceProtectionRuntime.requestRecognitionStop(userId);
      if (Platform.OS === 'android' && !(await stopVoiceRecognition())) {
        throw new Error('Arresto del microfono non confermato. Riprova prima di salvare.');
      }
      if (screenGenerationRef.current !== screenGeneration || settingsRef.current.enabled) return;
      const updatedSettings: VoiceProtectionSettings = {
        ...settingsRef.current,
        passphrase: trimmedPassphrase,
      };

      console.info('[VoiceProtection] scrittura storage avviata');
      const settingsWrite = VoiceProtectionStorage.save(userId, updatedSettings);
      // Storage completion, not screen lifetime or verification UI, is the
      // configuration commit point. Never leave the old recognizer cache active.
      void settingsWrite.then(() => VoiceProtectionRuntime.notifySettingsChanged(userId), () => undefined);
      await runWithTimeout(
        settingsWrite,
        VOICE_SETTINGS_SAVE_TIMEOUT_MS,
        'Il salvataggio locale non risponde. Riprova.',
      );
      console.info('[VoiceProtection] scrittura storage completata');

      console.info('[VoiceProtection] lettura di verifica avviata');
      const storedSettings = await runWithTimeout(
        VoiceProtectionStorage.get(userId),
        VOICE_SETTINGS_SAVE_TIMEOUT_MS,
        'La verifica del salvataggio locale non risponde. Riprova.',
      );
      console.info('[VoiceProtection] lettura di verifica completata');

      if (storedSettings.passphrase !== trimmedPassphrase) {
        throw new Error('La parola salvata non coincide con il valore inserito. Riprova.');
      }

      console.info('[VoiceProtection] conferma salvataggio riuscita', {
        durationMs: Date.now() - startedAt,
      });
      if (
        screenActiveRef.current &&
        screenGenerationRef.current === screenGeneration
      ) {
        refreshGenerationRef.current += 1;
        setSettings(storedSettings);
        passphraseDraftDirtyRef.current = false;
        setPassphraseDraft(storedSettings.passphrase);
        setMessage('Parola d’ordine salvata soltanto su questo dispositivo.');
        setPassphraseSaveFeedback({
          status: 'success',
          text: 'Parola d’ordine salvata.',
        });
      }
    } catch (error) {
      console.error('[VoiceProtection] salvataggio fallito', {
        durationMs: Date.now() - startedAt,
        category: error instanceof Error ? 'storage_error' : 'unknown_error',
      });
      if (
        screenActiveRef.current &&
        screenGenerationRef.current === screenGeneration
      ) {
        const feedback =
          error instanceof Error &&
          (error.message.startsWith('Il salvataggio locale non risponde') ||
            error.message.startsWith('La verifica del salvataggio locale non risponde') ||
            error.message.startsWith('Arresto del microfono non confermato') ||
            error.message.startsWith('La parola salvata non coincide'))
            ? error.message
            : 'Impossibile salvare la parola d’ordine. Riprova.';
        setPassphraseSaveFeedback({ status: 'error', text: feedback });
        setMessage(feedback);
      }
    } finally {
      saveInFlightRef.current = false;
      console.info('[VoiceProtection] salvataggio terminato', {
        durationMs: Date.now() - startedAt,
      });
      if (screenActiveRef.current) {
        setIsSaving(false);
      }
    }
  };

  const activateProtection = async () => {
    if (saveInFlightRef.current || activationInFlightRef.current || deactivationInFlightRef.current) {
      return;
    }
    if (!userId) {
      const feedback = 'Accedi prima di attivare Protezione Vocale.';
      setActivationFeedback(feedback);
      setMessage(feedback);
      return;
    }
    if (Platform.OS !== 'android') {
      const feedback = 'La Protezione Vocale continua è disponibile su Android. Su iPhone non può restare in ascolto quando iOS sospende l’app.';
      setActivationFeedback(feedback);
      setMessage(feedback);
      return;
    }
    if (!normalizePassphrase(settings.passphrase)) {
      const feedback = 'Configura e salva prima una parola d’ordine.';
      setActivationFeedback(feedback);
      setMessage(feedback);
      return;
    }

    activationInFlightRef.current = true;
    refreshGenerationRef.current += 1;
    setIsSaving(true);
    setMessage('');
    setActivationFeedback('Avvio della protezione in corso…');
    const activationGeneration = activationCancellationRef.current;
    const activationSettings = { ...settings };
    const isActivationCurrent = () => activeUserIdRef.current === userId &&
      activationCancellationRef.current === activationGeneration;
    const assertActivationCurrent = () => {
      if (!isActivationCurrent()) throw new Error('Attivazione annullata.');
    };

    try {
      const recognitionReadiness = await VoiceProtectionService.getRecognitionReadiness('it-IT');
      assertActivationCurrent();
      if (recognitionReadiness !== 'ready' && recognitionReadiness !== 'model_status_unknown') {
        const feedback = voiceReadinessMessage(recognitionReadiness);
        setItalianModelDownloadRequired(recognitionReadiness === 'italian_model_missing');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }

      const permissions = await VoiceProtectionService.requestPermissions();
      assertActivationCurrent();
      if (!permissions.microphoneGranted) {
        const feedback =
          'Permesso microfono non concesso. La protezione non è stata attivata.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }
      if (!permissions.notificationsGranted) {
        const feedback =
          'Autorizza le notifiche per avviare l’avviso persistente di protezione.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }

      const locationEnabled = await Location.hasServicesEnabledAsync();
      assertActivationCurrent();
      if (!locationEnabled) {
        const feedback =
          'Attiva la posizione per consentire alla protezione di completare un SOS.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }
      const locationPermission = await Location.requestForegroundPermissionsAsync();
      assertActivationCurrent();
      if (locationPermission.status !== 'granted') {
        const feedback =
          'Autorizza la posizione per consentire alla protezione di completare un SOS.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }

      const activation = await VoiceProtectionService.start(
        userId,
        activationSettings.durationMinutes,
        isActivationCurrent,
      );
      assertActivationCurrent();
      if (!VoiceProtectionService.isRunning()) {
        await VoiceProtectionService.stop(userId).catch(() => {});
        const feedback =
          'Il servizio di protezione non si è avviato. Il controllo resta disattivato.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }

      const activeSettings: VoiceProtectionSettings = {
        ...settings,
        enabled: true,
        enabledAt: activation.enabledAt,
        expiresAt: activation.expiresAt,
      };

      try {
        await runWithTimeout(
          VoiceProtectionStorage.save(userId, activeSettings),
          VOICE_SETTINGS_SAVE_TIMEOUT_MS,
          'Il salvataggio locale non risponde. Riprova.',
        );
      } catch {
        assertActivationCurrent();
        await VoiceProtectionService.stop(userId).catch(() => {});
        assertActivationCurrent();
        const inactiveSettings: VoiceProtectionSettings = {
          ...activationSettings,
          enabled: false,
          enabledAt: null,
          expiresAt: null,
        };
        setSettings(inactiveSettings);
        void VoiceProtectionStorage.save(userId, inactiveSettings).catch(() => {});
        const feedback =
          'Impossibile salvare l’attivazione. Il servizio è stato arrestato: puoi riprovare.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }

      assertActivationCurrent();
      if (!VoiceProtectionService.isRunning()) {
        const inactiveSettings: VoiceProtectionSettings = {
          ...activationSettings,
          enabled: false,
          enabledAt: null,
          expiresAt: null,
        };
        await VoiceProtectionService.stop(userId).catch(() => {});
        setSettings(inactiveSettings);
        void VoiceProtectionStorage.save(userId, inactiveSettings).catch(() => {});
        const feedback =
          'Il servizio di protezione si è interrotto durante l’attivazione. Puoi riprovare.';
        setMicrophoneState('error');
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }

      const recognitionStarted = VoiceProtectionRuntime.waitForRecognitionStart(userId, 8_000);
      assertActivationCurrent();
      VoiceProtectionRuntime.allowRecognitionStart(userId);
      refreshGenerationRef.current += 1;
      setItalianModelDownloadRequired(false);
      VoiceProtectionRuntime.notifySettingsChanged(userId);
      const didStart = await recognitionStarted;
      assertActivationCurrent();
      if (!didStart || !VoiceProtectionService.isRunning() ||
        VoiceProtectionRuntime.getRecognitionState(userId) !== 'listening') {
        const state = VoiceProtectionRuntime.getRecognitionState(userId);
        if (state === 'verifying_sos' || state === 'sos_active' || state === 'sos_uncertain') {
          setSettings(activeSettings);
          setMicrophoneState('off');
          setActivationFeedback('Ascolto sospeso: verifica lo stato SOS. Nessun nuovo SOS viene inviato.');
          return;
        }
        const inactiveSettings: VoiceProtectionSettings = {
          ...activeSettings,
          enabled: false,
          enabledAt: null,
          expiresAt: null,
        };
        VoiceProtectionRuntime.requestRecognitionStop(userId);
        await VoiceProtectionService.stop(userId).catch(() => {});
        await VoiceProtectionStorage.save(userId, inactiveSettings).catch(() => {});
        refreshGenerationRef.current += 1;
        setSettings(inactiveSettings);
        setMicrophoneState('error');
        VoiceProtectionRuntime.notifySettingsChanged(userId);
        const feedback =
          'Il riconoscimento locale non si è avviato. Verifica il modello italiano e riprova.';
        setActivationFeedback(feedback);
        setMessage(feedback);
        return;
      }
      setSettings(activeSettings);
      setMicrophoneState('ready');
      const feedback = 'Protezione attiva. SafeMeLink sta ascoltando la parola d’ordine.';
      setActivationFeedback(feedback);
      setMessage(feedback);
    } catch {
      VoiceProtectionRuntime.requestRecognitionStop(userId);
      await VoiceProtectionService.stop(userId).catch(() => {});
      if (!isActivationCurrent()) {
        await VoiceProtectionStorage.save(userId, { ...activationSettings, enabled: false, enabledAt: null, expiresAt: null }).catch(() => {});
        if (activeUserIdRef.current === userId) setMicrophoneState('off');
        return;
      }
      const feedback =
        'Il servizio di protezione non si è avviato. Controlla i permessi e riprova.';
      setMicrophoneState('error');
      setActivationFeedback(feedback);
      setMessage(feedback);
    } finally {
      activationInFlightRef.current = false;
      if (activeUserIdRef.current === userId) setIsSaving(false);
      if (activeUserIdRef.current === userId && settingsRefreshPendingRef.current) {
        settingsRefreshPendingRef.current = false;
        void refreshState(false);
      }
    }
  };

  const deactivateProtection = async () => {
    if (!userId) {
      return;
    }

    activationCancellationRef.current += 1;
    VoiceProtectionRuntime.requestRecognitionStop(userId);
    if (deactivationInFlightRef.current) return;
    deactivationInFlightRef.current = true;
    const wasActivating = activationInFlightRef.current;
    activationInFlightRef.current = true;
    refreshGenerationRef.current += 1;
    setIsSaving(true);
    setActivationFeedback('Arresto della protezione in corso…');
    const inactiveSettings: VoiceProtectionSettings = {
      ...settingsRef.current, enabled: false, enabledAt: null, expiresAt: null,
    };
    // OFF is authoritative before native teardown or persistence can settle.
    settingsRef.current = inactiveSettings;
    setSettings(inactiveSettings);
    setMicrophoneState('off');
    try {
      const results = await Promise.allSettled([VoiceProtectionService.stop(userId), runWithTimeout(
        VoiceProtectionStorage.save(userId, inactiveSettings),
        VOICE_SETTINGS_SAVE_TIMEOUT_MS,
        'Il salvataggio locale non risponde. Riprova.',
      )]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      VoiceProtectionRuntime.notifySettingsChanged(userId);
      if (activeUserIdRef.current !== userId) return;
      refreshGenerationRef.current += 1;
      setSettings(inactiveSettings);
      setMicrophoneState('off');
      setActivationFeedback('Protezione disattivata. Puoi riattivarla quando vuoi.');
      setMessage('Protezione disattivata.');
    } catch (error) {
      if (activeUserIdRef.current !== userId) return;
      setMicrophoneState('off');
      setActivationFeedback('Disattivazione non completata. Riprova: l’ascolto è stato interrotto.');
      setMessage(
        error instanceof Error
          ? error.message
          : 'Impossibile disattivare Protezione Vocale.',
      );
    } finally {
      if (!wasActivating) {
        activationInFlightRef.current = false;
        if (activeUserIdRef.current === userId) setIsSaving(false);
      }
      deactivationInFlightRef.current = false;
      if (activeUserIdRef.current === userId && settingsRefreshPendingRef.current) {
        settingsRefreshPendingRef.current = false;
        void refreshState(false);
      }
    }
  };

  const requestItalianModelDownload = async () => {
    if (isSaving) {
      return;
    }

    setIsSaving(true);
    setMessage('Apertura installazione del modello italiano offline…');
    try {
      const result = await VoiceProtectionService.requestItalianModelDownload();
      if (result.status === 'download_success') {
        const readiness = await VoiceProtectionService.getRecognitionReadiness('it-IT');
        const modelReady = readiness === 'ready';
        setItalianModelDownloadRequired(!modelReady);
        setMessage(
          modelReady
            ? 'Modello italiano offline installato. Ora puoi attivare la protezione.'
            : 'Download completato, ma il modello italiano non è ancora verificabile. Riprova la verifica.',
        );
      } else if (result.status === 'opened_dialog') {
        setMessage('Completa l’installazione del modello italiano nella finestra Android.');
      } else {
        setMessage('Installazione annullata. Puoi riprovare quando vuoi.');
      }
    } catch {
      setMessage(
        'Non riesco ad aprire l’installazione automatica. Installa la lingua italiana nelle impostazioni del riconoscimento vocale Android.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const setDuration = async (durationMinutes: VoiceProtectionDurationMinutes) => {
    if (!userId || settingsRef.current.enabled || saveInFlightRef.current ||
        activationInFlightRef.current || deactivationInFlightRef.current) return;

    const generation = screenGenerationRef.current;
    const current = () => activeUserIdRef.current === userId &&
      screenActiveRef.current && screenGenerationRef.current === generation;
    saveInFlightRef.current = true;
    setIsSaving(true);
    refreshGenerationRef.current += 1;
    try {
      await runWithTimeout(
        VoiceProtectionStorage.saveDuration(userId, durationMinutes),
        VOICE_SETTINGS_SAVE_TIMEOUT_MS,
        'Il salvataggio locale non risponde. Riprova.',
      );
      if (current()) {
        refreshGenerationRef.current += 1;
        setSettings(previous => ({ ...previous, durationMinutes }));
      }
    } catch (error) {
      if (current()) {
        setMessage(error instanceof Error ? error.message : 'Impossibile salvare la durata della protezione.');
      }
    } finally {
      saveInFlightRef.current = false;
      if (screenActiveRef.current) setIsSaving(false);
    }
  };

  const microphoneLabel =
    recognitionState === 'error'
      ? 'Stato microfono non verificato'
      : microphoneState === 'error'
      ? 'Richiede attenzione'
      : settings.enabled && recognitionState === 'listening'
        ? 'Ascolto locale attivo'
        : 'Nessuna conferma di ascolto attivo';
  const voiceStatusLabel: Record<VoiceRecognitionState, string> = {
    off: 'DISATTIVATA', listening: 'IN ASCOLTO', verifying_sos: 'VERIFICA SOS',
    sos_active: 'SOS ATTIVO', sos_uncertain: 'ESITO SOS INCERTO', error: 'ASCOLTO NON OPERATIVO',
    starting: 'RIPRISTINO IN CORSO', retrying: 'RIPRISTINO IN CORSO',
  };

  const toggleUnavailableFeedback = isSaving
    ? 'Operazione in corso…'
    : Platform.OS !== 'android'
      ? 'Su iPhone la Protezione Vocale continua non è disponibile.'
    : !userId
      ? 'Accedi per attivare Protezione Vocale.'
      : !settings.enabled && !settings.passphrase
        ? 'Salva prima una parola d’ordine.'
        : '';
  const showPermissionSettings =
    activationFeedback.startsWith('Permesso microfono non concesso') ||
    activationFeedback.startsWith('Autorizza le notifiche');
  // Keep the working OFF handler reachable while native activation is pending.
  const voiceCommandIsStop = settings.enabled || activationInFlightRef.current || deactivationInFlightRef.current;

  if (isInitializing || isLoading) {
    return (
      <SafeAreaView style={styles.screen}>
        <View style={styles.centered}>
          <ActivityIndicator color="#7868FF" size="large" />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.keyboardAvoidingView}>
      <ScrollView
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        contentContainerStyle={styles.content}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <View style={styles.heroIcon}>
            <Ionicons color="#E9E5FF" name="mic-outline" size={34} />
          </View>
          <Text style={styles.eyebrow}>SAFEMELINK LOCAL SECURITY</Text>
          <Text style={styles.title}>PROTEZIONE VOCALE</Text>
          <Text style={styles.subtitle}>
            Una modalità locale che mantiene il dispositivo pronto mentre ti muovi.
          </Text>
        </View>

        {voiceLabEnabled() ? <Link href={'/voice-lab' as never} accessibilityLabel="Apri prova motore vocale senza allarmi" style={{ color: '#BDE9FF', padding: 16 }}>APRI LABORATORIO VOSK · nessun allarme</Link> : null}
        <View style={[styles.card, settings.enabled && styles.cardActive]}>
          <View style={styles.switchRow}>
            <View style={styles.switchCopy}>
              <Text style={styles.cardLabel}>MODALITÀ PROTETTA</Text>
              <Text
                style={[
                  styles.status,
                  settings.enabled ? styles.statusActive : styles.statusInactive,
                ]}>
                {voiceStatusLabel[recognitionState]}
              </Text>
            </View>
            {Platform.OS === 'android' ? <Pressable accessibilityRole="button" accessibilityLabel={voiceCommandIsStop ? 'Disattiva protezione vocale' : 'Attiva protezione vocale'}
              disabled={!userId || Platform.OS !== 'android' || (!voiceCommandIsStop && (isSaving || !settings.passphrase))}
              onPress={() => void (voiceCommandIsStop ? deactivateProtection() : activateProtection())}
              style={{ padding: 16, minHeight: 48, flexShrink: 1, backgroundColor: '#33405F', borderRadius: 12 }}>
              <Text style={[styles.cardDescription, { color: '#F7FAFF', textAlign: 'center' }]}>{voiceCommandIsStop ? 'DISATTIVA PROTEZIONE' : 'ATTIVA PROTEZIONE'}</Text>
            </Pressable> : <Pressable accessibilityRole="button" accessibilityLabel="Disattiva protezione vocale"
              disabled onPress={() => void deactivateProtection()}
              style={{ padding: 16, minHeight: 48, backgroundColor: '#33405F', borderRadius: 12 }}>
              <Text style={styles.cardDescription}>OFF · DISATTIVA</Text>
            </Pressable>}
          </View>
          {Platform.OS !== 'android' && !settings.enabled ? <Pressable accessibilityRole="button"
            disabled onPress={() => void activateProtection()} style={{ padding: 16, minHeight: 48 }}>
            <Text style={styles.cardDescription}>ON · ATTIVA PROTEZIONE</Text>
          </Pressable> : null}

          {toggleUnavailableFeedback || activationFeedback || recognitionState === 'error' || settings.enabled ? (
            <Text accessibilityLiveRegion="polite" style={styles.cardDescription}>
              {toggleUnavailableFeedback || (recognitionState === 'error'
                ? VoiceProtectionRuntime.getRecognitionFailureMessage(userId) || 'Ascolto interrotto. Controlla i permessi e riprova ad attivare la protezione.'
                : recognitionState === 'sos_uncertain'
                  ? 'Esito SOS non verificato. L’ascolto resta sospeso; una risposta vuota non annulla un tentativo incerto.'
                  : recognitionState === 'sos_active'
                    ? 'Ascolto sospeso durante l’emergenza. Attendi una chiusura verificata.'
                    : recognitionState === 'verifying_sos'
                      ? 'Verifica dello stato SOS in corso. Nessun SOS, SMS o push viene inviato.'
                : settings.enabled
                  ? recognitionState === 'listening'
                    ? 'Microfono in ascolto. La parola d’ordine può avviare il countdown SOS.'
                    : 'L’ascolto non è ancora pronto. SafeMeLink sta tentando di ripristinarlo.'
                  : activationFeedback)}
            </Text>
          ) : null}
          <Text selectable style={styles.cardDescription}>Build: {process.env.EXPO_PUBLIC_BUILD_SHA || 'non disponibile'} · {Platform.OS} {Platform.Version}</Text>
          <VoiceSOSRecoveryPanel key={userId ?? 'signed-out'} userId={userId} />
          {settings.enabled && recognitionState !== 'listening' ? (
            <Text accessibilityLiveRegion="polite" style={styles.cardDescription}>
              Modalità abilitata, ma microfono non in ascolto. Premi DISATTIVA PROTEZIONE per arrestarla e modificare la parola d’ordine. L’eventuale verifica SOS resterà conservata.
            </Text>
          ) : null}
          <Text style={styles.cardDescription}>
            {Platform.OS === 'android'
              ? 'Pensata soprattutto per l’uso in background. Attendi “IN ASCOLTO” prima di cambiare schermata. Android può interromperla per risparmio energetico o se il microfono è occupato.'
              : 'iOS non consente a questa modalità di mantenere un ascolto vocale continuo quando sospende l’app.'}
          </Text>
          {showPermissionSettings ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void Linking.openSettings().catch(() => {
                  setMessage('Apri manualmente le impostazioni di SafeMeLink per autorizzare il permesso.');
                });
              }}
              style={styles.batteryButton}>
              <Ionicons color="#C8BEFF" name="settings-outline" size={17} />
              <Text style={styles.batteryButtonText}>APRI IMPOSTAZIONI APP</Text>
            </Pressable>
          ) : null}

          <View style={styles.microphoneRow}>
            <View
              style={[
                styles.microphoneDot,
                recognitionState === 'listening' && settings.enabled && styles.microphoneReady,
                recognitionState === 'error' && styles.microphoneError,
              ]}
            />
            <Text style={styles.microphoneText}>{microphoneLabel}</Text>
          </View>
        </View>

        {!userId ? (
          <View style={styles.warningCard}>
            <Ionicons color="#FFCA72" name="lock-closed-outline" size={22} />
            <Text style={styles.warningText}>
              Accedi dal menu laterale per configurare la protezione sul tuo account.
            </Text>
          </View>
        ) : null}

        {loadError ? (
          <View style={styles.warningCard}>
            <Ionicons color="#FFCA72" name="warning-outline" size={22} />
            <View style={styles.retryCopy}>
              <Text style={[styles.warningText, styles.retryMessage]}>{loadError}</Text>
              <Pressable
                onPress={() => void refreshState(true)}
                style={styles.retryButton}>
                <Text style={styles.retryButtonText}>RIPROVA</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Parola d’ordine</Text>
          <Text style={styles.cardDescription}>
            Rimane nello spazio locale dell’account e non viene inviata al cloud.
          </Text>
          <View style={styles.passphraseInputRow}>
            <TextInput
              autoCapitalize="none"
              editable={!settings.enabled && !isSaving}
              onChangeText={(value) => {
                passphraseEditRevisionRef.current += 1;
                passphraseDraftDirtyRef.current = true;
                setPassphraseDraft(value);
                setPassphraseSaveFeedback(null);
              }}
              placeholder="Inserisci una parola o una breve frase"
              placeholderTextColor={Platform.OS === 'android' ? '#A8B5D1' : '#667391'}
              selectionColor={Platform.OS === 'android' ? '#45B7FF' : undefined}
              secureTextEntry={!passphraseVisible}
              style={styles.passphraseInput}
              value={passphraseDraft}
            />
            <Pressable
              accessibilityLabel={passphraseVisible ? 'Nascondi parola d’ordine' : 'Mostra parola d’ordine'}
              accessibilityRole="button"
              disabled={settings.enabled || isSaving || !userId}
              hitSlop={8}
              onPress={() => setPassphraseVisible((visible) => !visible)}
              style={({ pressed }) => [styles.passphraseVisibilityButton, pressed && styles.buttonPressed, (settings.enabled || isSaving || !userId) && styles.disabled]}>
              <Ionicons color="#A9B7D2" name={passphraseVisible ? 'eye-off-outline' : 'eye-outline'} size={23} />
            </Pressable>
          </View>
          <Pressable
            disabled={settings.enabled || isSaving || !userId}
            onPress={() => void savePassphrase()}
            style={({ pressed }) => [
              styles.secondaryButton,
              pressed && styles.buttonPressed,
              (settings.enabled || isSaving || !userId) && styles.disabled,
            ]}>
            <Text style={styles.secondaryButtonText}>SALVA PAROLA</Text>
          </Pressable>
          {passphraseSaveFeedback ? (
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.passphraseSaveFeedback,
                passphraseSaveFeedback.status === 'success' &&
                  styles.passphraseSaveFeedbackSuccess,
                passphraseSaveFeedback.status === 'error' &&
                  styles.passphraseSaveFeedbackError,
              ]}>
              {passphraseSaveFeedback.text}
            </Text>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Durata della modalità</Text>
          <Text style={styles.durationValue}>{durationLabel}</Text>
          <View style={styles.durationGrid}>
            {DURATION_OPTIONS.map((option) => (
              <Pressable
                disabled={settings.enabled || isSaving || !userId}
                key={option.value}
                onPress={() => void setDuration(option.value)}
                style={[
                  styles.durationChip,
                  settings.durationMinutes === option.value && styles.durationChipSelected,
                  settings.enabled && styles.disabled,
                ]}>
                <Text
                  style={[
                    styles.durationChipText,
                    settings.durationMinutes === option.value &&
                      styles.durationChipTextSelected,
                  ]}>
                  {option.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {settings.enabled ? (
            <View style={styles.remainingRow}>
              <Ionicons color="#78D8FF" name="time-outline" size={18} />
              <Text style={styles.remainingText}>
                {formatRemainingTime(settings.expiresAt, now)}
              </Text>
            </View>
          ) : null}
        </View>

        {Platform.OS === 'android' ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Servizio vocale del telefono</Text>
            <Text style={styles.cardDescription}>
              Questa protezione usa il riconoscitore del telefono. Il pulsante apre le autorizzazioni di SafeMeLink per controllare il microfono. La scelta dell’assistente digitale non configura il laboratorio Vosk, che include già il modello italiano.
            </Text>
            <Pressable accessibilityRole="button" style={styles.batteryButton} onPress={() => {
              void Linking.openSettings()
                .catch(() => setMessage('Apri Impostazioni Android → App → SafeMeLink → Autorizzazioni → Microfono.'));
            }}>
              <Text style={styles.batteryButtonText}>AUTORIZZAZIONI DI SAFEMELINK</Text>
            </Pressable>
          </View>
        ) : null}
        {italianModelDownloadRequired ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Modello italiano offline</Text>
            <Text style={styles.cardDescription}>
              Installa il modello locale richiesto prima di attivare la protezione.
            </Text>
            <Pressable
              disabled={isSaving}
              onPress={() => void requestItalianModelDownload()}
              style={[styles.batteryButton, isSaving && styles.disabled]}>
              <Ionicons color="#C8BEFF" name="download-outline" size={17} />
              <Text style={styles.batteryButtonText}>INSTALLA MODELLO ITALIANO</Text>
            </Pressable>
          </View>
        ) : null}

        {message ? (
          <View style={styles.messageCard}>
            <Text style={styles.messageText}>{message}</Text>
          </View>
        ) : null}

        <View style={styles.privacyCard}>
          <Ionicons color="#A78BFA" name="shield-checkmark-outline" size={24} />
          <View style={styles.privacyCopy}>
            <Text style={styles.privacyTitle}>Privacy locale</Text>
            <Text style={styles.privacyText}>
              {Platform.OS === 'android'
                ? 'Nessuna registrazione permanente e nessun servizio cloud. Android mostra una notifica persistente quando la protezione è attiva. Il consumo dipende dal dispositivo e dalle impostazioni di risparmio energetico.'
                : 'Nessuna registrazione permanente e nessun servizio cloud. Su iPhone la modalità continua resta disattivata perché iOS può sospendere microfono e riconoscimento vocale.'}
            </Text>
            <Pressable
              onPress={() => void VoiceProtectionService.openBatterySettings()}
              style={styles.batteryButton}>
              <Ionicons color="#C8BEFF" name="battery-half-outline" size={17} />
              <Text style={styles.batteryButtonText}>IMPOSTAZIONI BATTERIA</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: '#050816', flex: 1 },
  keyboardAvoidingView: { flex: 1 },
  content: { gap: 14, padding: 18, paddingBottom: 42 },
  centered: { alignItems: 'center', flex: 1, justifyContent: 'center' },
  hero: { alignItems: 'center', paddingBottom: 8, paddingTop: 12 },
  heroIcon: {
    alignItems: 'center',
    backgroundColor: 'rgba(120, 104, 255, 0.2)',
    borderColor: 'rgba(167, 139, 250, 0.5)',
    borderRadius: 32,
    borderWidth: 1,
    height: 64,
    justifyContent: 'center',
    marginBottom: 14,
    shadowColor: '#7868FF',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    width: 64,
  },
  eyebrow: { color: '#7868FF', fontSize: 11, fontWeight: '900', letterSpacing: 1.4 },
  title: {
    color: '#F7FAFF',
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: 0.8,
    marginTop: 5,
  },
  subtitle: {
    color: '#A8B5D1',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
    maxWidth: 330,
    textAlign: 'center',
  },
  card: {
    backgroundColor: 'rgba(12, 20, 48, 0.86)',
    borderColor: 'rgba(120, 104, 255, 0.24)',
    borderRadius: 20,
    borderWidth: 1,
    padding: 17,
  },
  cardActive: {
    borderColor: 'rgba(69, 214, 165, 0.6)',
    shadowColor: '#45D6A5',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.24,
    shadowRadius: 18,
  },
  switchRow: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  switchCopy: { flex: 1 },
  cardLabel: { color: '#8392B2', fontSize: 11, fontWeight: '900', letterSpacing: 1.1 },
  status: { fontSize: 22, fontWeight: '900', marginTop: 4 },
  statusActive: { color: '#45D6A5' },
  statusInactive: { color: '#A8B5D1' },
  microphoneRow: {
    alignItems: 'center',
    borderTopColor: 'rgba(255, 255, 255, 0.08)',
    borderTopWidth: 1,
    flexDirection: 'row',
    gap: 9,
    marginTop: 14,
    paddingTop: 13,
  },
  microphoneDot: { backgroundColor: '#58647E', borderRadius: 6, height: 12, width: 12 },
  microphoneReady: { backgroundColor: '#45D6A5' },
  microphoneError: { backgroundColor: '#FF607A' },
  microphoneText: { color: '#C8D3EA', fontSize: 13, fontWeight: '700' },
  warningCard: {
    alignItems: 'center',
    backgroundColor: 'rgba(90, 57, 15, 0.35)',
    borderColor: 'rgba(255, 202, 114, 0.35)',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    padding: 14,
  },
  warningText: { color: '#FFE0A8', flex: 1, fontSize: 13, lineHeight: 18 },
  retryCopy: { flex: 1 },
  retryMessage: { flex: 0 },
  retryButton: { alignSelf: 'flex-start', marginTop: 9, paddingVertical: 4 },
  retryButtonText: { color: '#FFCA72', fontSize: 12, fontWeight: '900' },
  cardTitle: { color: '#F7FAFF', fontSize: 18, fontWeight: '900' },
  cardDescription: { color: '#A8B5D1', fontSize: 13, lineHeight: 19, marginTop: 5 },
  input: {
    backgroundColor: 'rgba(5, 8, 22, 0.7)',
    borderColor: 'rgba(69, 183, 255, 0.28)',
    borderRadius: 14,
    borderWidth: 1,
    color: '#F7FAFF',
    fontSize: 15,
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  passphraseInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#334260',
    borderRadius: 14,
    backgroundColor: '#0C1530',
  },
  passphraseInput: {
    flex: 1,
    ...(Platform.OS === 'android' ? {
      color: '#F7FAFF',
      fontSize: 16,
      paddingHorizontal: 14,
      paddingVertical: 13,
    } : {}),
    borderWidth: 0,
    backgroundColor: 'transparent',
    minHeight: 50,
    paddingRight: 4,
  },
  passphraseVisibilityButton: {
    width: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButton: {
    alignItems: 'center',
    borderColor: 'rgba(69, 183, 255, 0.55)',
    borderRadius: 13,
    borderWidth: 1,
    marginTop: 11,
    padding: 12,
  },
  secondaryButtonText: {
    color: '#78D8FF',
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  passphraseSaveFeedback: {
    color: '#A8B5D1',
    fontSize: 13,
    lineHeight: 18,
    marginTop: 10,
    textAlign: 'center',
  },
  passphraseSaveFeedbackSuccess: { color: '#45D6A5' },
  passphraseSaveFeedbackError: { color: '#FF9AAA' },
  durationValue: { color: '#A78BFA', fontSize: 15, fontWeight: '800', marginTop: 5 },
  durationGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 13 },
  durationChip: {
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    borderColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  durationChipSelected: {
    backgroundColor: 'rgba(120, 104, 255, 0.22)',
    borderColor: '#7868FF',
  },
  durationChipText: { color: '#A8B5D1', fontSize: 12, fontWeight: '700' },
  durationChipTextSelected: { color: '#E9E5FF' },
  remainingRow: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 15 },
  remainingText: { color: '#78D8FF', fontSize: 14, fontWeight: '800' },
  buttonPressed: { opacity: 0.82, transform: [{ scale: 0.99 }] },
  disabled: { opacity: 0.45 },
  messageCard: {
    backgroundColor: 'rgba(69, 183, 255, 0.1)',
    borderColor: 'rgba(69, 183, 255, 0.28)',
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
  },
  messageText: { color: '#CFEAFF', fontSize: 13, lineHeight: 18, textAlign: 'center' },
  privacyCard: {
    alignItems: 'flex-start',
    backgroundColor: 'rgba(88, 55, 145, 0.18)',
    borderColor: 'rgba(167, 139, 250, 0.3)',
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    padding: 16,
  },
  privacyCopy: { flex: 1 },
  privacyTitle: { color: '#E9E5FF', fontSize: 15, fontWeight: '900' },
  privacyText: { color: '#A8B5D1', fontSize: 12, lineHeight: 18, marginTop: 4 },
  batteryButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexDirection: 'row',
    gap: 7,
    marginTop: 12,
  },
  batteryButtonText: {
    color: '#C8BEFF',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
});

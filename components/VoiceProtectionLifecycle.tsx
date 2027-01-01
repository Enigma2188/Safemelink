import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
  type ExpoSpeechRecognitionOptions,
} from 'expo-speech-recognition';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { useAuth } from '@/backend/auth/AuthProvider';
import { VoiceProtectionRuntime } from '@/services/VoiceProtectionRuntime';
import { logVoiceEngineError } from '@/services/VoiceRecognitionCapabilities';
import { VoiceProtectionService } from '@/services/VoiceProtectionService';
import { stopVoiceRecognition } from '@/services/VoiceRecognitionStop';
import { withSafetyTimeout } from '@/services/SafetyOperation';
import { normalizePassphrase } from '@/storage/PassphraseStorage';
import { VoiceProtectionStorage } from '@/storage/VoiceProtectionStorage';
import { SOSStorage } from '@/storage/SOSStorage';
import { VoiceSOSRecovery } from '@/services/VoiceSOSRecovery';

const MIN_RESTART_DELAY_MS = 1_500;
const MAX_RESTART_DELAY_MS = 30_000;
const RAPID_TERMINATION_MS = 3_000;
const MAX_CONSECUTIVE_FAILURES = 5;
const MAX_RECOGNIZER_SESSION_MS = 15 * 60_000;
const SPEECH_IN_PROGRESS_MS = 30_000;
const RESULT_GRACE_MS = 8_000;
const CLOSE_RECHECK_MS = [3_000, 6_000, 12_000];
const VOICE_TRIGGER_COOLDOWN_MS = 30_000;
let recognitionOwnerSequence = 0;

export function VoiceProtectionLifecycle() {
  const { session, isInitializing } = useAuth();
  const userId = session?.user.id ?? null;
  const previousUserIdRef = useRef<string | null>(null);
  const accountCleanupPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const activeUserIdRef = useRef(userId);
  const passphraseRef = useRef('');
  const cachedSettingsRef = useRef<Awaited<ReturnType<typeof VoiceProtectionStorage.get>> | null>(null);
  const recognitionReadyRef = useRef(false);
  const shouldListenRef = useRef(false);
  const recognitionStartedRef = useRef(false);
  const recognitionGenerationRef = useRef(0);
  const recognitionStartedAtRef = useRef(0);
  const consecutiveFailuresRef = useRef(0);
  const sosRequestedForSessionRef = useRef(false);
  const lastVoiceTriggerAtRef = useRef(0);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nativeStopRef = useRef<Promise<boolean> | null>(null);
  const postSOSRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recognitionConfirmedRef = useRef(false);
  const sosSuspendedRef = useRef(false);
  const recognitionOwnerRef = useRef(0);
  const recognitionAccountRef = useRef<string | null>(null);
  const recoveryVerifiedRef = useRef(false);
  const nativeDiagnosticsRef = useRef(new Set<string>());
  // Session-local timing only. Audio energy alone never implies a stalled decoder.
  const speechProgress = useRef<{ started: number | null; unanswered: number[] }>({ started: null, unanswered: [] });
  const audioPulse = useRef({ count: 0, last: 0 });
  const healthCheck = useRef<ReturnType<typeof setTimeout> | null>(null);
  const partialMatchAt = useRef<number | null>(null);
  if (!recognitionOwnerRef.current) recognitionOwnerRef.current = ++recognitionOwnerSequence;
  activeUserIdRef.current = userId;
  // The local Android config plugin tags events at native emission time.
  // Events from a previous recognizer (including already queued bridge events)
  // are never authority for the current owner/generation.
  const isCurrentNativeEvent = (event: unknown, kind: 'start' | 'result' | 'nomatch' | 'error' | 'end' | 'volumechange' | 'speechstart' | 'speechend') => {
    const generation = (event as { safemelinkGeneration?: unknown } | null)?.safemelinkGeneration;
    const accepted = recognitionAccountRef.current === activeUserIdRef.current && typeof generation === 'string' &&
      generation === recognitionOwnerRef.current + ':' + recognitionGenerationRef.current;
    const category = accepted ? 'accepted' : recognitionAccountRef.current !== activeUserIdRef.current
      ? 'account_mismatch' : typeof generation !== 'string' ? 'missing_generation' : 'stale_generation';
    const key = kind + ':' + category;
    // Once per category/session: never log payloads, transcripts or passphrases.
    if (!nativeDiagnosticsRef.current.has(key)) {
      nativeDiagnosticsRef.current.add(key);
      console.info('[VoiceProtection] native_event', { kind, category, generation: recognitionGenerationRef.current });
    }
    return accepted;
  };

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const clearPostSOSRecoveryTimer = useCallback(() => {
    if (postSOSRecoveryTimerRef.current) {
      clearTimeout(postSOSRecoveryTimerRef.current);
      postSOSRecoveryTimerRef.current = null;
    }
  }, []);

  const stopRecognition = useCallback(() => {
    if (healthCheck.current) clearTimeout(healthCheck.current);
    healthCheck.current = null;
    recognitionGenerationRef.current += 1;
    partialMatchAt.current = null;
    nativeDiagnosticsRef.current.clear();
    clearRestartTimer();
    clearPostSOSRecoveryTimer();
    recognitionStartedRef.current = false;
    recognitionConfirmedRef.current = false;
    if (startTimerRef.current) clearTimeout(startTimerRef.current);
    startTimerRef.current = null;
    sosRequestedForSessionRef.current = false;
    if (!nativeStopRef.current) {
      const stopping = stopVoiceRecognition();
      nativeStopRef.current = stopping;
      void stopping.then(() => {
        if (nativeStopRef.current === stopping) nativeStopRef.current = null;
      });
    }
    return nativeStopRef.current;
  }, [clearPostSOSRecoveryTimer, clearRestartTimer]);

  // Layout cleanup invalidates a queued native start before passive account effects.
  useLayoutEffect(() => {
    return () => { VoiceProtectionRuntime.invalidateVoiceLab?.(); shouldListenRef.current = false; stopRecognition(); };
  }, [userId, stopRecognition]);

  const disableProtection = useCallback(async (
    targetUserId: string,
    category: 'permission' | 'readiness' | 'start' | 'circuit_breaker',
  ) => {
    if (activeUserIdRef.current !== targetUserId) return;
    shouldListenRef.current = false;
    cachedSettingsRef.current = null;
    recognitionReadyRef.current = false;
    stopRecognition();
    VoiceProtectionRuntime.setRecognitionFailure(targetUserId, category);
    VoiceProtectionRuntime.blockRecognition(targetUserId);
    VoiceProtectionRuntime.setRecognitionState(targetUserId, 'error');
    const generation = recognitionGenerationRef.current;

    try {
      await VoiceProtectionService.stop(targetUserId);
      if (generation !== recognitionGenerationRef.current || activeUserIdRef.current !== targetUserId) return;
      const storedSettings = await VoiceProtectionStorage.get(targetUserId);
      if (generation !== recognitionGenerationRef.current || activeUserIdRef.current !== targetUserId) return;
      await VoiceProtectionStorage.save(targetUserId, {
        ...storedSettings,
        enabled: false,
        enabledAt: null,
        expiresAt: null,
      });
      VoiceProtectionRuntime.notifySettingsChanged(targetUserId);
    } catch {
      console.warn('[VoiceProtection] disattivazione automatica incompleta', { category });
      return;
    }

    console.warn('[VoiceProtection] protezione disattivata automaticamente', { category });
  }, [stopRecognition]);

  const reportMissingService = useCallback((targetUserId: string) => {
    if (activeUserIdRef.current !== targetUserId || !shouldListenRef.current ||
      VoiceProtectionRuntime.isRecognitionStopped(targetUserId)) return;
    stopRecognition();
    VoiceProtectionRuntime.setRecognitionFailure(targetUserId, 'start');
    VoiceProtectionRuntime.setRecognitionState(targetUserId, 'error');
  }, [stopRecognition]);

  const startRecognition = useCallback(async function startSession(
    targetUserId: string, refreshConfiguration = false, closeRecheck: number | null = null,
  ): Promise<void> {
    if (Platform.OS !== 'android') return;
    if (VoiceProtectionRuntime.isMicrophoneReservedForLab?.()) return;
    if (activeUserIdRef.current !== targetUserId) return;
    if (VoiceProtectionRuntime.isRecognitionStopped(targetUserId)) {
      shouldListenRef.current = false;
      stopRecognition();
      return;
    }
    if (recognitionStartedRef.current) return;
    const recognitionGeneration = recognitionGenerationRef.current + 1;
    recognitionGenerationRef.current = recognitionGeneration;
    const current = () => recognitionGenerationRef.current === recognitionGeneration &&
      activeUserIdRef.current === targetUserId && !VoiceProtectionRuntime.isRecognitionStopped(targetUserId);
    if (activeUserIdRef.current !== targetUserId) {
      return;
    }

    if (nativeStopRef.current) {
      const stopped = await nativeStopRef.current;
      if (!current()) return;
      if (!stopped) {
        await disableProtection(targetUserId, 'start');
        return;
      }
    }

    let storedSettings = cachedSettingsRef.current;
    if (refreshConfiguration || !storedSettings) {
      try {
        storedSettings = await withSafetyTimeout(VoiceProtectionStorage.get(targetUserId), 'voice_settings', 5_000);
      } catch {
        if (recognitionGenerationRef.current === recognitionGeneration && activeUserIdRef.current === targetUserId) {
          shouldListenRef.current = false;
          VoiceProtectionRuntime.setRecognitionState(targetUserId, 'error');
        }
        console.warn('[VoiceProtection] impostazioni locali non disponibili');
        return;
      }
    }
    if (
      recognitionGenerationRef.current !== recognitionGeneration ||
      activeUserIdRef.current !== targetUserId
    ) {
      return;
    }
    cachedSettingsRef.current = storedSettings;
    const expired =
      storedSettings.expiresAt !== null &&
      new Date(storedSettings.expiresAt).getTime() <= Date.now();
    const passphrase = normalizePassphrase(storedSettings.passphrase);
    shouldListenRef.current = storedSettings.enabled && !expired && Boolean(passphrase);
    passphraseRef.current = passphrase;

    if (!shouldListenRef.current) {
      stopRecognition();
      if (VoiceProtectionRuntime.getRecognitionState(targetUserId) !== 'error') {
        VoiceProtectionRuntime.setRecognitionState(targetUserId, 'off');
      }
      return;
    }
    // Normal engine restarts reuse this authorization; no network polling loop.
    if (refreshConfiguration || !recoveryVerifiedRef.current ||
      VoiceProtectionRuntime.isSOSSuspended(targetUserId) || sosSuspendedRef.current) {
      recoveryVerifiedRef.current = false;
      // Cold/remount recovery: fail closed if the persisted SOS state is unavailable.
      let events;
      try {
        events = await withSafetyTimeout(SOSStorage.listEvents(targetUserId), 'voice_sos_recovery', 5_000);
        if (!Array.isArray(events) || events.some(event => !event || typeof event.id !== 'string')) {
          throw new Error('Invalid SOS recovery state');
        }
      } catch {
        if (current()) { stopRecognition(); VoiceProtectionRuntime.setRecognitionState(targetUserId, 'error'); }
        return;
      }
      if (!current()) return;
      VoiceProtectionRuntime.setRecognitionState(targetUserId, 'verifying_sos');
      const recovery = await withSafetyTimeout(VoiceSOSRecovery.inspect(targetUserId, events), 'voice_server_recovery', 12_000)
        .catch(() => ({kind:'uncertain' as const,attemptId:null,reason:'inspection_timeout' as const}));
      if (!current()) return;
      if ('attempt' in recovery && recovery.attempt) VoiceProtectionRuntime.restoreSOSAttempt(targetUserId, recovery.attempt);
      if (recovery.kind !== 'clear') {
        if ('remoteActiveId' in recovery && recovery.remoteActiveId) {
          VoiceProtectionRuntime.adoptVerifiedActive(targetUserId, recovery.remoteActiveId);
        }
        sosSuspendedRef.current = true;
        stopRecognition();
        VoiceProtectionRuntime.setRecognitionState(targetUserId, recovery.kind === 'active' ? 'sos_active' : 'sos_uncertain');
        // A temporary verification failure after closure must not strand an enabled
        // listener. Re-read all guards and journals on each bounded retry.
        if (closeRecheck !== null && closeRecheck < CLOSE_RECHECK_MS.length &&
            recovery.kind === 'uncertain' &&
            (recovery.reason === 'remote_check_failed' || recovery.reason === 'inspection_timeout')) {
          const stoppedGeneration = recognitionGenerationRef.current;
          postSOSRecoveryTimerRef.current = setTimeout(() => {
            postSOSRecoveryTimerRef.current = null;
            if (recognitionGenerationRef.current !== stoppedGeneration || !shouldListenRef.current ||
                activeUserIdRef.current !== targetUserId || VoiceProtectionRuntime.isRecognitionStopped(targetUserId)) return;
            void startSession(targetUserId, true, closeRecheck + 1);
          }, CLOSE_RECHECK_MS[closeRecheck]);
        }
        return;
      }
      const released = await VoiceProtectionRuntime.clearVerifiedSuspension(targetUserId, recovery.attemptId, 'attempt' in recovery ? recovery.attempt : undefined).catch(() => false);
      if (!current()) return;
      if (!released) { VoiceProtectionRuntime.setRecognitionState(targetUserId, 'sos_uncertain'); return; }
      sosSuspendedRef.current = false;
      recoveryVerifiedRef.current = true;
    }
    VoiceProtectionRuntime.setRecognitionState(targetUserId, 'starting');
    if (!VoiceProtectionService.isRunning()) {
      // Android can recreate a microphone foreground service when the app returns
      // to the foreground. Keep the original expiry and recheck SOS on resume.
      if (AppState.currentState !== 'active') {
        reportMissingService(targetUserId);
        return;
      }
      let restored = false;
      try { restored = await VoiceProtectionService.restoreListeningService(targetUserId, current); }
      catch { console.warn('[VoiceProtection] ripristino servizio foreground fallito'); }
      if (!current()) return;
      if (!restored) {
        if (AppState.currentState !== 'active') {
          reportMissingService(targetUserId);
          return;
        }
        await disableProtection(targetUserId, 'start');
        return;
      }
    }
    const readiness = recognitionReadyRef.current
      ? 'ready'
      : await VoiceProtectionService.getRecognitionReadiness('it-IT').catch(() => 'recognition_unavailable' as const);
    if (!current()) return;
    if (!VoiceProtectionService.isRunning()) { reportMissingService(targetUserId); return; }
    if (readiness !== 'ready' && readiness !== 'model_status_unknown') {
      console.warn('[VoiceProtection] ascolto locale non disponibile', { readiness });
      void disableProtection(targetUserId, 'readiness');
      return;
    }
    recognitionReadyRef.current = true;

    let permission;
    try {
      permission = await withSafetyTimeout(ExpoSpeechRecognitionModule.getPermissionsAsync(), 'voice_permission', 5_000);
    } catch {
      if (recognitionGenerationRef.current !== recognitionGeneration || activeUserIdRef.current !== targetUserId) return;
      console.warn('[VoiceProtection] verifica permesso microfono non riuscita');
      void disableProtection(targetUserId, 'permission');
      return;
    }
    if (!current() || !shouldListenRef.current) {
      return;
    }
    if (!VoiceProtectionService.isRunning()) { reportMissingService(targetUserId); return; }
    if (!permission.granted) {
      console.warn('[VoiceProtection] permesso microfono non disponibile');
      void disableProtection(targetUserId, 'permission');
      return;
    }
    if (recognitionStartedRef.current) {
      return;
    }

    if (VoiceProtectionRuntime.isMicrophoneReservedForLab?.()) return;
    partialMatchAt.current = null;
    speechProgress.current = { started: null, unanswered: [] };
    audioPulse.current = { count: 0, last: 0 };
    recognitionStartedRef.current = true;
    recognitionAccountRef.current = targetUserId;
    recognitionConfirmedRef.current = false;
    sosRequestedForSessionRef.current = false;
    recognitionStartedAtRef.current = Date.now();
    startTimerRef.current = setTimeout(() => {
      startTimerRef.current = null;
      if (recognitionGenerationRef.current === recognitionGeneration && !recognitionConfirmedRef.current) {
        void disableProtection(targetUserId, 'start');
      }
    }, 5_000);
    try {
      ExpoSpeechRecognitionModule.start({
        lang: 'it-IT',
        interimResults: true,
        maxAlternatives: passphrase.length >= 6 && !passphrase.includes(' ') ? 5 : 3,
        contextualStrings: [storedSettings.passphrase],
        continuous: true,
        volumeChangeEventOptions: { enabled: true, intervalMillis: 5000 },
        requiresOnDeviceRecognition: true,
        // Private metadata consumed/removed by withLocalSpeechRecognition;
        // it is NOT forwarded to Android's RecognizerIntent extras.
        androidIntentOptions: {
          safemelinkGeneration: recognitionOwnerRef.current + ':' + recognitionGeneration,
        } as unknown as ExpoSpeechRecognitionOptions['androidIntentOptions'],
      });
      // One timer per generation. Native state is local; healthy checks never read the network.
      let unknown = 0;
      const eligible = () => current() && shouldListenRef.current && recognitionStartedRef.current &&
        !sosRequestedForSessionRef.current && !sosSuspendedRef.current &&
        !VoiceProtectionRuntime.isSOSSuspended(targetUserId) &&
        !VoiceProtectionRuntime.getScheduledSOS(targetUserId) &&
        !VoiceProtectionRuntime.isMicrophoneReservedForLab?.();
      const monitor = (delay: number) => {
        if (!eligible()) return;
        if (healthCheck.current) clearTimeout(healthCheck.current);
        healthCheck.current = setTimeout(async () => {
          if (!eligible()) return;
          healthCheck.current = null;
          if (!recognitionConfirmedRef.current) return monitor(2000);
          if (!VoiceProtectionService.isRunning()) return reportMissingService(targetUserId);
          const state = await withSafetyTimeout(
            Promise.resolve().then(() => ExpoSpeechRecognitionModule.getStateAsync()), 'voice_state', 2000,
          ).catch(() => null);
          if (!eligible() || !recognitionConfirmedRef.current) return;
          if (!VoiceProtectionService.isRunning()) return reportMissingService(targetUserId);
          const pulse = audioPulse.current;
          const now = Date.now();
          // RMS callbacks are optional. Only infer a gap after observing a regular stream.
          const gap = pulse.count >= 3 && now - pulse.last >= 45000;
          const progress = speechProgress.current;
          const unanswered = progress.unanswered;
          // Wait for late partial/final/nomatch callbacks. Never interrupt a new utterance.
          const stalled = progress.started === null && unanswered.length === 3 &&
            now - unanswered[0] <= 75000 && now - unanswered[2] >= RESULT_GRACE_MS &&
            pulse.count >= 3 && now >= pulse.last && now - pulse.last <= 12000;
          // A provider can report "recognizing" without decoding anything.
          // Replace long-lived sessions even when callbacks cannot prove a fault.
          const recentSpeech = progress.started !== null && now - progress.started < SPEECH_IN_PROGRESS_MS;
          const lastSpeechEnd = unanswered[unanswered.length - 1];
          const waitingForResult = lastSpeechEnd !== undefined && now - lastSpeechEnd < RESULT_GRACE_MS;
          const recentPartialMatch = partialMatchAt.current !== null && now - partialMatchAt.current <= 2_000;
          const healthy = state === 'recognizing' && !gap && !stalled;
          const renewalDue = healthy && now - recognitionStartedAtRef.current >= MAX_RECOGNIZER_SESSION_MS;
          const renew = renewalDue && !recentSpeech && !waitingForResult && !recentPartialMatch;
          if (healthy && !renew) {
            if (now - recognitionStartedAtRef.current >= 120000 && pulse.count >= 3 &&
                now >= pulse.last && now - pulse.last <= 12000) consecutiveFailuresRef.current = 0;
            unknown = 0;
            return monitor(renewalDue ? 2500 : 15000);
          }
          if (!renew && state !== 'inactive' && !gap && !stalled && ++unknown < 2) return monitor(2500);
          console.warn('[VoiceProtection] native_health', {
            category: renew ? 'session_renewal' : state === 'inactive' ? 'inactive' : gap ? 'pulse_gap' : stalled ? 'no_decoder_response' : 'unconfirmed',
          });
          stopRecognition();
          if (!renew && ++consecutiveFailuresRef.current >= MAX_CONSECUTIVE_FAILURES) {
            await disableProtection(targetUserId, 'circuit_breaker');
            return;
          }
          VoiceProtectionRuntime.setRecognitionState(targetUserId, 'retrying');
          const restartGeneration = recognitionGenerationRef.current;
          const retryDelay = renew || consecutiveFailuresRef.current === 1 ? 250 :
            MIN_RESTART_DELAY_MS * 2 ** (consecutiveFailuresRef.current - 1);
          restartTimerRef.current = setTimeout(() => {
            restartTimerRef.current = null;
            if (recognitionGenerationRef.current !== restartGeneration ||
                activeUserIdRef.current !== targetUserId || !shouldListenRef.current ||
                VoiceProtectionRuntime.isRecognitionStopped(targetUserId) ||
                VoiceProtectionRuntime.isSOSSuspended(targetUserId) ||
                VoiceProtectionRuntime.getScheduledSOS(targetUserId)) return;
            if (!VoiceProtectionService.isRunning()) return reportMissingService(targetUserId);
            // Renewal preserves the active service and verified SOS state.
            void startSession(targetUserId, !renew).catch(() => {
              if (activeUserIdRef.current === targetUserId && shouldListenRef.current &&
                  recognitionGenerationRef.current === restartGeneration + 1) reportMissingService(targetUserId);
            });
          }, retryDelay);
        }, delay);
      };
      monitor(closeRecheck !== null ? 4000 : 15000);
    } catch {
      recognitionStartedRef.current = false;
      console.warn('[VoiceProtection] avvio ascolto protetto fallito', {
        category: 'native_start',
      });
      void disableProtection(targetUserId, 'start');
    }
  }, [disableProtection, reportMissingService, stopRecognition]);

  const scheduleRestart = useCallback((rapidTermination: boolean, technicalError = false) => {
    const currentUserId = activeUserIdRef.current;
    clearRestartTimer();
    if (!currentUserId || !shouldListenRef.current) {
      return;
    }
    if (!VoiceProtectionService.isRunning()) {
      reportMissingService(currentUserId);
      return;
    }

    consecutiveFailuresRef.current = (rapidTermination || technicalError)
      ? consecutiveFailuresRef.current + 1
      : consecutiveFailuresRef.current;
    if (consecutiveFailuresRef.current >= MAX_CONSECUTIVE_FAILURES) {
      console.warn('[VoiceProtection] arresto dopo interruzioni consecutive');
      void disableProtection(currentUserId, 'circuit_breaker');
      return;
    }

    const delayMs = Math.min(
      MAX_RESTART_DELAY_MS,
      MIN_RESTART_DELAY_MS * 2 ** consecutiveFailuresRef.current,
    );

    VoiceProtectionRuntime.setRecognitionState(currentUserId, 'retrying');

    restartTimerRef.current = setTimeout(() => {
      restartTimerRef.current = null;
      void startRecognition(currentUserId, false);
    }, delayMs);
  }, [clearRestartTimer, disableProtection, reportMissingService, startRecognition]);

  const rejectMissingService = () => {
    const currentUserId = activeUserIdRef.current;
    if (!currentUserId || !shouldListenRef.current || VoiceProtectionService.isRunning()) return false;
    // A queued native callback is not proof that Android still owns the service.
    // Preserve the saved ON intent for a verified foreground recovery, but never
    // display listening or accept a phrase while the required service is gone.
    reportMissingService(currentUserId);
    return true;
  };

  useSpeechRecognitionEvent('start', (event) => {
    if (!isCurrentNativeEvent(event, 'start')) return;
    if (rejectMissingService()) return;
    recognitionStartedAtRef.current = Date.now();
    const currentUserId = activeUserIdRef.current;
    if (currentUserId && VoiceProtectionRuntime.isRecognitionStopped(currentUserId)) {
      shouldListenRef.current = false;
      stopRecognition();
      return;
    }
    if (currentUserId && shouldListenRef.current && recognitionStartedRef.current && !nativeStopRef.current) {
      if (startTimerRef.current) clearTimeout(startTimerRef.current);
      startTimerRef.current = null;
      recognitionConfirmedRef.current = true;
      VoiceProtectionRuntime.notifyRecognitionStarted(currentUserId);
    }
  });

  useSpeechRecognitionEvent('speechstart', (event) => {
    if (!isCurrentNativeEvent(event, 'speechstart') || !recognitionConfirmedRef.current ||
        !shouldListenRef.current || !recognitionStartedRef.current) return;
    speechProgress.current.started = Date.now();
  });

  useSpeechRecognitionEvent('speechend', (event) => {
    if (!isCurrentNativeEvent(event, 'speechend') || !recognitionConfirmedRef.current ||
        !shouldListenRef.current || !recognitionStartedRef.current) return;
    const progress = speechProgress.current;
    const started = progress.started;
    progress.started = null;
    const now = Date.now();
    if (started === null || now - started < 250 || now - started > 30000) return;
    const recent = progress.unanswered.filter(t => now >= t && now - t <= 45000);
    if (!recent.length || now - recent[recent.length - 1] >= 1000) recent.push(now);
    progress.unanswered = recent.slice(-3);
  });

  useSpeechRecognitionEvent('volumechange', (event) => {
    if (!isCurrentNativeEvent(event, 'volumechange') || !recognitionConfirmedRef.current ||
        !shouldListenRef.current || !recognitionStartedRef.current) return;
    // Never store volume or audio. A silent sample is still a valid callback.
    const now = Date.now();
    const pulse = audioPulse.current;
    pulse.count = now >= pulse.last && now - pulse.last <= 12000 ? Math.min(3, pulse.count + 1) : 1;
    pulse.last = now;
  });

  useSpeechRecognitionEvent('nomatch', (event) => {
    if (!isCurrentNativeEvent(event, 'nomatch')) return;
    speechProgress.current = { started: null, unanswered: [] };
    // Segmented recognition can finish an utterance without a result while
    // keeping the session open. Do not confirm across that boundary.
    partialMatchAt.current = null;
  });

  useSpeechRecognitionEvent('result', (event) => {
    if (!isCurrentNativeEvent(event, 'result')) return;
    if (rejectMissingService()) return;
    if (
      !shouldListenRef.current ||
      !recognitionConfirmedRef.current
    ) {
      return;
    }

    if (event.results.some(item => item.transcript?.trim())) {
      speechProgress.current = { started: null, unanswered: [] };
    }
    audioPulse.current.last = Date.now();
    const expected = passphraseRef.current;
    const containsPhrase = (transcript: string) => Boolean(expected &&
      ` ${normalizePassphrase(transcript)} `.includes(` ${expected} `));
    const now = Date.now();
    let matches: boolean;
    if (event.isFinal) {
      consecutiveFailuresRef.current = 0;
      const elapsed = partialMatchAt.current === null ? -1 : now - partialMatchAt.current;
      partialMatchAt.current = null;
      matches = event.results.slice(0, 3).some(result => containsPhrase(result.transcript ?? ''));
      // Extra alternatives require a prior primary match and an isolated exact word.
      if (!matches && expected.length >= 6 && !expected.includes(' ') && elapsed >= 250 && elapsed <= 2000) {
        matches = event.results.slice(3, 5).some(r => normalizePassphrase(r.transcript ?? '') === expected);
      }
    } else {
      // Music can delay the end of an utterance. Require the complete phrase
      // in two consecutive primary hypotheses, both from this native session.
      if (!containsPhrase(event.results[0]?.transcript ?? '')) {
        partialMatchAt.current = null;
        return;
      }
      const elapsed = partialMatchAt.current === null ? -1 : now - partialMatchAt.current;
      if (elapsed < 0 || elapsed > 2000) partialMatchAt.current = now;
      matches = elapsed >= 250 && elapsed <= 2000;
    }
    if (
      matches &&
      !sosRequestedForSessionRef.current &&
      now - lastVoiceTriggerAtRef.current >= VOICE_TRIGGER_COOLDOWN_MS
    ) {
      const currentUserId = activeUserIdRef.current;
      const generation = recognitionGenerationRef.current;
      partialMatchAt.current = null;
      if (!currentUserId || !VoiceProtectionRuntime.requestSOS(currentUserId)) return;
      // Do not latch a rejected request or write through a synchronous teardown.
      if (generation !== recognitionGenerationRef.current || activeUserIdRef.current !== currentUserId) return;
      console.info('[VoiceProtection Lifecycle] VOICE_MATCH_OK');
      sosRequestedForSessionRef.current = true;
      lastVoiceTriggerAtRef.current = now;
    }
  });

  useSpeechRecognitionEvent('error', (event) => {
    if (!isCurrentNativeEvent(event, 'error')) return;
    if (
      !shouldListenRef.current ||
      !recognitionStartedRef.current
    ) {
      return;
    }
    logVoiceEngineError(event.error);
    recognitionStartedRef.current = false;
    recognitionConfirmedRef.current = false;
    if (startTimerRef.current) clearTimeout(startTimerRef.current);
    startTimerRef.current = null;
    if (
      event.error === 'language-not-supported' ||
      event.error === 'not-allowed' ||
      event.error === 'service-not-allowed'
    ) {
      const currentUserId = activeUserIdRef.current;
      if (currentUserId) {
        void disableProtection(
          currentUserId,
          event.error === 'language-not-supported' ? 'readiness' : 'permission',
        );
      }
      return;
    }
    stopRecognition();
    const normalSilence = event.error === 'no-speech' || event.error === 'speech-timeout';
    scheduleRestart(!normalSilence && Date.now() - recognitionStartedAtRef.current < RAPID_TERMINATION_MS, !normalSilence);
  });

  useSpeechRecognitionEvent('end', (event) => {
    if (!isCurrentNativeEvent(event, 'end')) return;
    if (
      !shouldListenRef.current ||
      !recognitionStartedRef.current
    ) {
      return;
    }
    recognitionStartedRef.current = false;
    recognitionConfirmedRef.current = false;
    if (startTimerRef.current) clearTimeout(startTimerRef.current);
    startTimerRef.current = null;
    scheduleRestart(Date.now() - recognitionStartedAtRef.current < RAPID_TERMINATION_MS);
  });

  useEffect(() => {
    if (isInitializing) {
      return;
    }

    const previousUserId = previousUserIdRef.current;
    previousUserIdRef.current = userId;
    if (!previousUserId || previousUserId === userId) {
      return;
    }

    accountCleanupPromiseRef.current = (async () => {
      try {
        await VoiceProtectionService.stop(previousUserId);
        if (activeUserIdRef.current === previousUserId) return;
        const previousSettings = await VoiceProtectionStorage.get(previousUserId);
        if (activeUserIdRef.current === previousUserId) return;
        await VoiceProtectionStorage.save(previousUserId, {
          ...previousSettings,
          enabled: false,
          enabledAt: null,
          expiresAt: null,
        });
      } catch {
        console.warn('[VoiceProtection] cleanup cambio account non completato');
      }
    })();
  }, [isInitializing, userId]);

  useEffect(() => {
    if (isInitializing || !userId) {
      shouldListenRef.current = false;
      stopRecognition();
      return;
    }

    cachedSettingsRef.current = null;
    recognitionReadyRef.current = false;
    consecutiveFailuresRef.current = 0;
    sosSuspendedRef.current = VoiceProtectionRuntime.isSOSSuspended(userId);
    recoveryVerifiedRef.current = false;
    stopRecognition();
    let disposed = false;
    void accountCleanupPromiseRef.current.then(() => {
      if (!disposed && activeUserIdRef.current === userId) {
        return startRecognition(userId, true);
      }
      return undefined;
    }).catch(() => {
      console.warn('[VoiceProtection] bootstrap account non completato');
    });
    const removeSettingsListener = VoiceProtectionRuntime.onSettingsChanged(
      (changedUserId) => {
        if (changedUserId === activeUserIdRef.current) {
          if (VoiceProtectionRuntime.isRecognitionStopped(changedUserId)) {
            shouldListenRef.current = false;
            stopRecognition();
            return;
          }
          if (VoiceProtectionRuntime.getRecognitionState(changedUserId) !== 'error') {
            VoiceProtectionRuntime.setRecognitionState(changedUserId, 'starting');
          }
          stopRecognition();
          cachedSettingsRef.current = null;
          recognitionReadyRef.current = false;
          consecutiveFailuresRef.current = 0;
          void startRecognition(changedUserId, true);
        }
      },
    );
    const removeStopListener = VoiceProtectionRuntime.onRecognitionStopRequested((targetUserId) => {
      if (targetUserId !== activeUserIdRef.current) return;
      shouldListenRef.current = false;
      stopRecognition();
    });
    const removeSOSExecutionListener = VoiceProtectionRuntime.onSOSExecutionStarted((executionUserId) => {
      if (executionUserId !== activeUserIdRef.current) return;
      sosSuspendedRef.current = true;
      recoveryVerifiedRef.current = false;
      // Release the recognizer while the SOS pipeline uses the microphone/location.
      stopRecognition();
    });
    const recoverAfterSOS = (executionUserId: string, closed = false) => {
      const wasSuspended = sosSuspendedRef.current || !recognitionStartedRef.current;
      if (executionUserId === activeUserIdRef.current) sosSuspendedRef.current = false;
      if (!wasSuspended || executionUserId !== activeUserIdRef.current ||
        disposed || VoiceProtectionRuntime.isRecognitionStopped(executionUserId)) return;
      // Reconcile even when an older attempt remains suspended. Only inspect()
      // may release it after checking all remote emergencies and its own IDs.
      // Invalidate an in-flight persisted-state read taken before this close.
      stopRecognition();
      // A confirmed close ends the old emergency, not a new voice cooldown.
      lastVoiceTriggerAtRef.current = 0;
      consecutiveFailuresRef.current = 0;
      clearPostSOSRecoveryTimer();
      VoiceProtectionRuntime.setRecognitionState(executionUserId, 'retrying');
      postSOSRecoveryTimerRef.current = setTimeout(() => {
        postSOSRecoveryTimerRef.current = null;
        if (disposed || activeUserIdRef.current !== executionUserId) return;
        void startRecognition(executionUserId, true, closed ? 0 : null);
      }, 1_500);
    };
    const removeCancel = VoiceProtectionRuntime.onCountdownCancelled((owner) => {
      if (disposed || owner !== activeUserIdRef.current || !shouldListenRef.current ||
          sosSuspendedRef.current || VoiceProtectionRuntime.isRecognitionStopped(owner)) return;
      stopRecognition();
      VoiceProtectionRuntime.setRecognitionState(owner, 'retrying');
      // Keep the original anti-repeat window, discard queued audio and verify before resuming.
      const delay = Math.min(VOICE_TRIGGER_COOLDOWN_MS, Math.max(1500,
        lastVoiceTriggerAtRef.current + VOICE_TRIGGER_COOLDOWN_MS - Date.now()));
      postSOSRecoveryTimerRef.current = setTimeout(() => {
        postSOSRecoveryTimerRef.current = null;
        if (disposed || owner !== activeUserIdRef.current || VoiceProtectionRuntime.isRecognitionStopped(owner)) return;
        void startRecognition(owner, true, 0);
      }, delay);
    });
    const removeSOSClosedListener = VoiceProtectionRuntime.onSOSClosed((executionUserId) => {
      recoverAfterSOS(executionUserId, true);
    });
    const removeSOSFailedListener = VoiceProtectionRuntime.onSOSFailed((executionUserId) => {
      recoverAfterSOS(executionUserId);
    });
    const appStateSubscription = AppState.addEventListener(
      'change',
      (nextState: AppStateStatus) => {
        if (nextState !== 'active') {
          if (!VoiceProtectionService.isRunning()) {
            const owner = activeUserIdRef.current;
            if (owner) reportMissingService(owner);
            else stopRecognition();
          }
          return;
        }
        const currentUserId = activeUserIdRef.current;
        if (currentUserId) {
          const generation = recognitionGenerationRef.current;
          void (async () => {
            // Android can stop the engine while JS is suspended; verify once on resume.
            if (recognitionStartedRef.current) {
              const state = await withSafetyTimeout(
                ExpoSpeechRecognitionModule.getStateAsync(), 'voice_state', 2_000,
              ).catch(() => null);
              if (disposed || activeUserIdRef.current !== currentUserId || recognitionGenerationRef.current !== generation) return;
              if (VoiceProtectionService.isRunning() && (state === 'recognizing' || state === 'starting')) return;
              stopRecognition();
            }
            cachedSettingsRef.current = null;
            recognitionReadyRef.current = false;
            await startRecognition(currentUserId, true);
          })().catch(() => {
            if (!disposed && activeUserIdRef.current === currentUserId) {
              void disableProtection(currentUserId, 'start');
            }
          });
        }
      },
    );
    return () => {
      disposed = true;
      removeSettingsListener();
      removeStopListener();
      removeSOSExecutionListener();
      removeCancel();
      removeSOSClosedListener();
      removeSOSFailedListener();
      clearPostSOSRecoveryTimer();
      appStateSubscription.remove();
      shouldListenRef.current = false;
      stopRecognition();
      VoiceProtectionRuntime.setRecognitionState(userId, 'off');
    };
  }, [clearPostSOSRecoveryTimer, disableProtection, isInitializing, reportMissingService, startRecognition, stopRecognition, userId]);

  return null;
}

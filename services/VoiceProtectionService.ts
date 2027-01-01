import * as Notifications from 'expo-notifications';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { AppState, Linking, Platform } from 'react-native';
import BackgroundService from 'react-native-background-actions';

import { SafetyExpirationRuntime } from '@/services/SafetyExpirationRuntime';
import { reportSafetyError, withSafetyTimeout } from '@/services/SafetyOperation';
import { VoiceProtectionRuntime } from '@/services/VoiceProtectionRuntime';
import { SOSService } from '@/services/SOSService';
import { getVoiceRecognitionReadiness } from '@/services/VoiceRecognitionCapabilities';
import {
  type VoiceProtectionDurationMinutes,
  VoiceProtectionStorage,
} from '@/storage/VoiceProtectionStorage';

export type { VoiceRecognitionReadiness } from '@/services/VoiceRecognitionCapabilities';

const TASK_MAX_SLEEP_MS = 60_000;
let activeTaskUserId: string | null = null;
let serviceQueue: Promise<unknown> = Promise.resolve();
let taskStartGate: Promise<void> = Promise.resolve();
let signalTaskReady = () => {};
let signalTaskExited = () => {};
let taskExited: Promise<void> = Promise.resolve();
let nativeStartUnsettled = false;
const serializeService = <T>(operation: () => Promise<T>) => {
  const result = serviceQueue.then(operation, operation);
  serviceQueue = result.then(() => undefined, () => undefined);
  return result;
};
const stopNativeTask = async () => {
  await withSafetyTimeout(BackgroundService.stop(), 'service_stop');
  VoiceProtectionRuntime.wakeBackgroundTask();
  await withSafetyTimeout(taskExited, 'task_stop');
  // Allow the library's automatic stop continuation to finish before replacement.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

type VoiceProtectionTaskData = {
  expiresAt: string | null;
  userId: string;
  voiceRequested?: boolean;
};

export type VoiceProtectionPermissionState = {
  microphoneGranted: boolean;
  notificationsGranted: boolean;
};

const runVoiceProtectionTask = async (taskData?: VoiceProtectionTaskData) => {
  const exitTask = signalTaskExited;
  const ready = signalTaskReady;
  await taskStartGate;
  ready();
  const voiceStartupUntil = Date.now() + 15_000;
  console.info('[SafetyExpiration] BACKGROUND_TASK_STARTED', { nowMs: Date.now() });
  let transitionFailures = 0;
  try {
  let taskExpiresAtMs = taskData?.expiresAt
    ? new Date(taskData.expiresAt).getTime()
    : null;
  while (BackgroundService.isRunning()) {
    const taskUserId = taskData?.userId ?? null;
    if (taskExpiresAtMs !== null && taskUserId && Date.now() >= taskExpiresAtMs) {
      try {
        try {
          ExpoSpeechRecognitionModule.abort();
        } catch {}
        const storedSettings = await withSafetyTimeout(VoiceProtectionStorage.get(taskUserId), 'voice_settings');
        await withSafetyTimeout(VoiceProtectionStorage.save(taskUserId, {
          ...storedSettings,
          enabled: false,
          enabledAt: null,
          expiresAt: null,
        }), 'voice_expiry');
      } catch {
        console.warn('[VoiceProtection] scadenza non salvata nello storage locale');
      } finally {
        VoiceProtectionRuntime.notifySettingsChanged(taskUserId);
        taskExpiresAtMs = null;
      }
    }

    if (taskUserId && VoiceProtectionRuntime.claimDueSOS(taskUserId)) {
      const voiceAttemptId = VoiceProtectionRuntime.notifySOSExecutionStarted(taskUserId);
      await withSafetyTimeout(VoiceProtectionRuntime.persistSOSAttempt(taskUserId), 'voice_attempt_journal', 2_000).catch(() => undefined);
      try {
        const result = await SOSService.completeSOS(taskUserId, {
          allowRemoteDelivery: true,
          allowRecentNetworkLocation: true,
          allowInteractiveFallback: false,
        });
        VoiceProtectionRuntime.notifySOSCompleted(taskUserId, result, voiceAttemptId);
      } catch (error: unknown) {
        console.warn('[VoiceProtection] completamento SOS non riuscito', {
          category: error instanceof Error ? error.name : 'unknown',
        });
        VoiceProtectionRuntime.notifySOSFailed(taskUserId, error, voiceAttemptId);
      } finally {
        VoiceProtectionRuntime.finishSOSExecution();
      }
      continue;
    }

    let safetyExpiration;
    try {
      safetyExpiration = taskUserId
        ? await SafetyExpirationRuntime.processDue(taskUserId)
        : { schedule: null, waitMs: TASK_MAX_SLEEP_MS };
      transitionFailures = 0;
    } catch {
      reportSafetyError('background_transition');
      transitionFailures += 1;
      await VoiceProtectionRuntime.waitForBackgroundWake(
        transitionFailures <= 3 ? 30_000 * transitionFailures : 24 * 60 * 60 * 1_000,
      );
      continue;
    }
    let settingsUnavailable = false;
    const storedVoiceSettings = taskUserId
      ? await withSafetyTimeout(VoiceProtectionStorage.get(taskUserId), 'voice_settings').catch(() => {
        settingsUnavailable = true;
        return null;
      })
      : null;
    // Storage failure is not an OFF instruction. Keep the existing service and
    // retry quickly, without starting a microphone or extending its expiry.
    if (settingsUnavailable && taskUserId && taskData?.voiceRequested &&
        !VoiceProtectionRuntime.isRecognitionStopped(taskUserId) &&
        (!taskData.expiresAt || Date.now() < Date.parse(taskData.expiresAt))) {
      await VoiceProtectionRuntime.waitForBackgroundWake(Math.min(5000, safetyExpiration.waitMs));
      continue;
    }
    const voiceStillEnabled = (!settingsUnavailable && taskData?.voiceRequested === true && Date.now() < voiceStartupUntil) || (
      storedVoiceSettings?.enabled === true &&
      (storedVoiceSettings.expiresAt === null ||
        Date.parse(storedVoiceSettings.expiresAt) > Date.now()));
    if (!voiceStillEnabled && !safetyExpiration.schedule && !VoiceProtectionRuntime.getScheduledSOS(taskUserId ?? '')) {
      await withSafetyTimeout(BackgroundService.stop(), 'idle_service_stop').catch(() => reportSafetyError('idle_service_stop'));
      break;
    }

    const protectionWaitMs =
      taskExpiresAtMs === null
        ? TASK_MAX_SLEEP_MS
        : Math.max(0, taskExpiresAtMs - Date.now());
    const voiceHasPendingSOS = taskUserId
      ? VoiceProtectionRuntime.getScheduledSOS(taskUserId) !== null
      : false;
    const voiceWaitMs = taskUserId && (voiceStillEnabled || voiceHasPendingSOS)
      ? VoiceProtectionRuntime.getBackgroundWaitMs(
          taskUserId,
          Math.min(TASK_MAX_SLEEP_MS, protectionWaitMs),
        )
      : Number.POSITIVE_INFINITY;
    const waitMs = Math.min(voiceWaitMs, safetyExpiration.waitMs);
    await VoiceProtectionRuntime.waitForBackgroundWake(waitMs);
  }
  } finally {
    console.info('[SafetyExpiration] BACKGROUND_TASK_FINISHED', { nowMs: Date.now() });
    exitTask();
  }
};

const startNativeTask = async (
  options: Parameters<typeof BackgroundService.start<VoiceProtectionTaskData>>[1],
) => {
  if (options.parameters?.voiceRequested && VoiceProtectionRuntime.isMicrophoneReservedForLab?.()) {
    throw new Error('Chiudi il laboratorio vocale prima di avviare la protezione.');
  }
  // Microphone while-in-use authorization is not sufficient for a new service
  // created in background. This guard does not affect safety-only monitoring.
  if (options.parameters?.voiceRequested && AppState.currentState !== 'active') {
    throw new Error('Apri SafeMeLink in primo piano per avviare il microfono. La protezione non è in ascolto.');
  }
  if (nativeStartUnsettled) throw new Error('Avvio precedente ancora in verifica. Riprova.');
  let releaseStart = () => {};
  taskStartGate = new Promise<void>((resolve) => { releaseStart = resolve; });
  const ready = new Promise<void>((resolve) => { signalTaskReady = resolve; });
  taskExited = new Promise<void>((resolve) => { signalTaskExited = resolve; });
  let abandoned = false;
  nativeStartUnsettled = true;
  const nativeStart = BackgroundService.start<VoiceProtectionTaskData>(runVoiceProtectionTask, options);
  void nativeStart.then(async () => {
    if (abandoned) {
      await withSafetyTimeout(BackgroundService.stop(), 'late_start_cleanup').catch(() => reportSafetyError('late_start_cleanup'));
      VoiceProtectionRuntime.wakeBackgroundTask();
    }
  }, () => undefined).finally(() => { nativeStartUnsettled = false; });
  try {
    await withSafetyTimeout(nativeStart, 'service_start', 15_000);
    releaseStart();
    await withSafetyTimeout(ready, 'task_ready', 8_000);
  } catch (error) {
    abandoned = true;
    releaseStart();
    await withSafetyTimeout(BackgroundService.stop(), 'start_cleanup').catch(() => reportSafetyError('start_cleanup'));
    VoiceProtectionRuntime.wakeBackgroundTask();
    throw error;
  }
};

const calculateExpiresAt = (durationMinutes: VoiceProtectionDurationMinutes) =>
  durationMinutes === 0
    ? null
    : new Date(Date.now() + durationMinutes * 60 * 1000).toISOString();

export const VoiceProtectionService = {
  canOpenVoiceLab() { return !nativeStartUnsettled && !BackgroundService.isRunning(); },
  isRunning() {
    return Platform.OS === 'android' && BackgroundService.isRunning();
  },

  async getPermissionState(): Promise<VoiceProtectionPermissionState> {
    const [speechPermission, notificationPermission] = await Promise.all([
      ExpoSpeechRecognitionModule.getPermissionsAsync(),
      Notifications.getPermissionsAsync(),
    ]);

    return {
      microphoneGranted: speechPermission.granted,
      notificationsGranted: notificationPermission.granted,
    };
  },

  async requestPermissions(): Promise<VoiceProtectionPermissionState> {
    const speechPermission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    const notificationPermission = await Notifications.requestPermissionsAsync();

    return {
      microphoneGranted: speechPermission.granted,
      notificationsGranted: notificationPermission.granted,
    };
  },

  getRecognitionReadiness: getVoiceRecognitionReadiness,

  async requestItalianModelDownload() {
    if (Platform.OS !== 'android') {
      throw new Error('Download del modello disponibile soltanto su Android.');
    }
    return ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({ locale: 'it-IT' });
  },

  async start(userId: string, durationMinutes: VoiceProtectionDurationMinutes, isCurrent: () => boolean = () => true) {
    return serializeService(async () => {
    const assertCurrent = () => { if (!isCurrent()) throw new Error('Attivazione annullata.'); };
    assertCurrent();
    if (Platform.OS !== 'android') {
      throw new Error('Protezione Vocale continua non disponibile su questa piattaforma.');
    }
    if (AppState.currentState !== 'active') {
      throw new Error('Apri SafeMeLink in primo piano per avviare il microfono. La protezione non è in ascolto.');
    }

    if (BackgroundService.isRunning()) {
      await stopNativeTask();
    }
    assertCurrent();
    if (activeTaskUserId && activeTaskUserId !== userId) {
      VoiceProtectionRuntime.cancelScheduledSOS(activeTaskUserId);
    }

    const expiresAt = calculateExpiresAt(durationMinutes);
    await startNativeTask({
      taskName: 'SafeMeLinkVoiceProtection',
      taskTitle: 'Servizio protezione vocale',
      taskDesc: 'Apri SafeMeLink per verificare lo stato dell’ascolto.',
      taskIcon: {
        name: 'ic_launcher',
        type: 'mipmap',
      },
      color: '#7868FF',
      foregroundServiceType: ['microphone', 'location', 'specialUse'],
      linkingURI: 'safemelink://voice-protection',
      parameters: {
        expiresAt,
        userId,
        voiceRequested: true,
      },
    });
    activeTaskUserId = userId;
    if (!isCurrent()) {
      await stopNativeTask();
      activeTaskUserId = null;
      throw new Error('Attivazione annullata.');
    }

    return {
      enabledAt: new Date().toISOString(),
      expiresAt,
    };
    });
  },

  async restoreListeningService(userId: string, isCurrent: () => boolean) {
    return serializeService(async () => {
      const permitted = () => Platform.OS === 'android' && isCurrent() &&
        !VoiceProtectionRuntime.isRecognitionStopped(userId) && !VoiceProtectionRuntime.isSOSSuspended(userId);
      const enabled = (settings: Awaited<ReturnType<typeof VoiceProtectionStorage.get>>) =>
        settings.enabled && Boolean(settings.passphrase.trim()) && (settings.expiresAt === null ||
          (Number.isFinite(Date.parse(settings.expiresAt)) && Date.parse(settings.expiresAt) > Date.now()));
      if (!permitted()) return false;
      const settings = await withSafetyTimeout(VoiceProtectionStorage.get(userId), 'voice_settings');
      if (!permitted() || !enabled(settings)) return false;
      if (BackgroundService.isRunning()) return activeTaskUserId === userId;
      if (activeTaskUserId) {
        // isRunning() can be false before the previous task's automatic stop.
        // Drain it before replacement so its continuation cannot stop the new task.
        await stopNativeTask();
        activeTaskUserId = null;
        if (!permitted() || !enabled(settings)) return false;
      }
      // Reuse the saved authorization and original expiry, never a fresh duration.
      await startNativeTask({
        taskName: 'SafeMeLinkVoiceProtection',
        taskTitle: 'Servizio protezione vocale',
        taskDesc: 'Apri SafeMeLink per verificare lo stato dell’ascolto.',
        taskIcon: { name: 'ic_launcher', type: 'mipmap' },
        color: '#7868FF',
        foregroundServiceType: ['microphone', 'location', 'specialUse'],
        linkingURI: 'safemelink://voice-protection',
        parameters: { expiresAt: settings.expiresAt, userId, voiceRequested: true },
      });
      activeTaskUserId = userId;
      const latest = await withSafetyTimeout(VoiceProtectionStorage.get(userId), 'voice_settings').catch(() => null);
      if (!permitted() || !latest || !enabled(latest)) {
        // Serialized cleanup cannot stop a newer account's successor service.
        await stopNativeTask();
        activeTaskUserId = null;
        return false;
      }
      return BackgroundService.isRunning();
    });
  },

  async ensureSafetyMonitoring(userId: string) {
    return serializeService(async () => {
    // iOS owns the first deadline through a scheduled local notification.
    // It cannot emulate Android's foreground service with unrestricted JS execution.
    if (Platform.OS !== 'android') return;
    if (BackgroundService.isRunning() && activeTaskUserId === userId) {
      VoiceProtectionRuntime.wakeBackgroundTask();
      return;
    }
    if (BackgroundService.isRunning()) {
      await stopNativeTask();
    }
    const voiceSettings = await withSafetyTimeout(VoiceProtectionStorage.get(userId), 'voice_settings');
    const voiceEnabled = voiceSettings?.enabled === true;
    await startNativeTask({
      taskName: 'SafeMeLinkSafetyExpiration',
      taskTitle: 'Controllo sicurezza attivo',
      taskDesc: 'SafeMeLink controlla una scadenza di sicurezza.',
      taskIcon: {
        name: 'ic_launcher',
        type: 'mipmap',
      },
      color: '#7868FF',
      foregroundServiceType: voiceEnabled
        ? ['microphone', 'location', 'specialUse']
        : ['specialUse'],
      linkingURI: 'safemelink://',
      parameters: {
        expiresAt: voiceEnabled ? voiceSettings.expiresAt : null,
        userId,
        voiceRequested: voiceEnabled,
      },
    });
    activeTaskUserId = userId;
    });
  },

  async releaseSafetyMonitoring(userId: string) {
    return serializeService(async () => {
    if (Platform.OS !== 'android') return;
    if (activeTaskUserId !== userId) return;
    const [safetySchedule, voiceSettings] = await Promise.all([
      SafetyExpirationRuntime.get(userId),
      withSafetyTimeout(VoiceProtectionStorage.get(userId), 'voice_settings'),
    ]);
    if (safetySchedule || voiceSettings?.enabled) {
      VoiceProtectionRuntime.wakeBackgroundTask();
      return;
    }
    if (BackgroundService.isRunning()) {
      await stopNativeTask();
    }
    activeTaskUserId = null;
    });
  },

  async stop(userId?: string) {
    return serializeService(async () => {
    if (Platform.OS !== 'android') return;
    if (userId !== undefined && activeTaskUserId !== userId) return;
    if (activeTaskUserId) {
      VoiceProtectionRuntime.cancelScheduledSOS(activeTaskUserId);
    }
    VoiceProtectionRuntime.wakeBackgroundTask();
    const safetySchedule = activeTaskUserId
      ? await SafetyExpirationRuntime.get(activeTaskUserId).catch(() => null)
      : null;
    if (BackgroundService.isRunning() && !safetySchedule) {
      await stopNativeTask();
    }
    if (!safetySchedule) activeTaskUserId = null;
    });
  },

  async openBatterySettings() {
    if (Platform.OS === 'android') {
      await Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS');
      return;
    }

    await Linking.openSettings();
  },
};

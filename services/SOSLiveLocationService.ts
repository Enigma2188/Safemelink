import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';

import { AuthService } from '@/backend/auth/AuthService';
import { SOSLiveLocationRepository } from '@/backend/repositories/SOSLiveLocationRepository';
import { SOSLifecycleRepository } from '@/backend/repositories/SOSLifecycleRepository';
import { requestSOSLocation, waitForSOSLocation } from '@/services/SOSLiveLocationRequest';
import { SOSLiveLocationStorage } from '@/storage/SOSLiveLocationStorage';

export const SOS_LIVE_LOCATION_TASK = 'SAFEMELINK_ACTIVE_SOS_LOCATION';
const SOS_LIVE_MIN_DISTANCE_METERS = 12;
const SOS_LIVE_MAX_ACCURACY_METERS = 100;
const SOS_LIVE_INITIAL_FIX_TIMEOUT_MS = 12_000;
const SOS_LIVE_MOVING_INTERVAL_MS = 10_000;
const SOS_LIVE_STILL_INTERVAL_MS = 30_000;
const SOS_LIVE_FIX_RECOVERY_MS = 45_000;
const SOS_LIVE_REPAIR_MS = 2 * SOS_LIVE_FIX_RECOVERY_MS;
const SOS_LIVE_MOVING_SPEED_MPS = 1;

let foregroundSubscription: Location.LocationSubscription | null = null;
let lastStreamFixAt = 0;
let backgroundTaskNeedsPromotion = false;
let fixRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let activeOwner: { userId: string; sosId: string } | null = null;
type ValidFix = Location.LocationObject & { coords: { accuracy: number } };
type Upload = {
  userId: string;
  sosId: string;
  generation: number;
  controller: AbortController;
  latest: ValidFix | null;
  newestTimestamp: number;
};
let upload: Upload | null = null;
let lifecycleGeneration = 0;
let lifecycleQueue: Promise<void> = Promise.resolve();
let lastPublished: { latitude: number; longitude: number; accuracy: number; at: number } | null = null;
let lifecycleRequest = 0;
let desiredOwner: { userId: string; sosId: string } | null = null;
const stoppedUsers = new Set<string>();
const invalidatePublication = () => {
  lifecycleGeneration++;
  if (upload) {
    upload.latest = null;
    upload.controller.abort();
  }
};

type TrackingMode = 'starting' | 'background' | 'foreground' | 'permission' | 'unavailable';
type TrackingStatus = {
  userId: string;
  sosId: string;
  mode: TrackingMode;
  startedAt: number;
  lastFixAt: number | null;
  lastAckAt: number | null;
  uploadFailed: boolean;
};

let status: TrackingStatus | null = null;
const listeners = new Set<() => void>();
function setStatus(value: TrackingStatus | null) {
  status = value;
  listeners.forEach(listener => listener());
}
function updateStatus(userId: string, sosId: string, patch: Partial<TrackingStatus>) {
  if (status?.userId === userId && status.sosId === sosId) setStatus({ ...status, ...patch });
}

export const liveTrackingStatus = {
  get: () => status,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export const SOS_GPS_SILENCE_MS = 120_000;
// expo-location 19 supports a user-initiated Android location foreground service
// with while-in-use permission. It must be started while the activity is visible.
const canStartVisibleService = () =>
  Platform.OS === 'android' && Number(Platform.Version) >= 26 && AppState.currentState === 'active';

const distanceMeters = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const earthRadius = 6_371_000;
  const latitudeDelta = toRadians(b.latitude - a.latitude);
  const longitudeDelta = toRadians(b.longitude - a.longitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude))
      * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
};

const enqueueLifecycleOperation = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = lifecycleQueue.then(operation, operation);
  lifecycleQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
};

export function isUsableSOSFix(location: Location.LocationObject): location is ValidFix {
  const { accuracy, latitude, longitude } = location.coords;
  return accuracy !== null && Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= SOS_LIVE_MAX_ACCURACY_METERS &&
    Number.isFinite(location.timestamp) && location.timestamp >= 0 && location.timestamp <= Date.now() &&
    Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

function uploadInterval(location: ValidFix) {
  if (!lastPublished) return SOS_LIVE_MOVING_INTERVAL_MS;
  const { accuracy, speed } = location.coords;
  const clearDistance = Math.max(SOS_LIVE_MIN_DISTANCE_METERS, lastPublished.accuracy + accuracy);
  const displaced = distanceMeters(lastPublished, location.coords) > clearDistance;
  const moving = typeof speed === 'number' && Number.isFinite(speed) && speed >= SOS_LIVE_MOVING_SPEED_MPS;
  // A substantially narrower estimate is useful even if the person stayed still.
  const improved = lastPublished.accuracy - accuracy >= 10 && accuracy <= lastPublished.accuracy / 2;
  return moving || displaced || improved ? SOS_LIVE_MOVING_INTERVAL_MS : SOS_LIVE_STILL_INTERVAL_MS;
}

// All native callbacks in one generation share a single transport. Keep only the
// newest waiting observation, and re-check the account before every transmission.
async function flushUpload(work: Upload) {
  const { userId, sosId, controller } = work;
  const current = () => work.generation === lifecycleGeneration && !stoppedUsers.has(userId);
  try {
    if ((await AuthService.getSession())?.user.id !== userId) return 'ignored' as const;
    let result: 'updated' | 'stale' | 'inactive' | 'ignored' = 'ignored';
    while (work.latest && current()) {
      while (lastPublished && work.latest && current()) {
        const remaining = lastPublished.at + uploadInterval(work.latest) - Date.now();
        if (remaining <= 0) break;
        // A newer moving fix may replace a waiting stationary fix. Reassess at the moving cadence.
        await waitForSOSLocation(Math.min(remaining, SOS_LIVE_MOVING_INTERVAL_MS), controller.signal);
      }
      if (!current() || !work.latest) return 'ignored' as const;
      let attempted = work.latest;
      let attemptedAt = Date.now();
      const outcome = await requestSOSLocation(async signal => {
        if ((await AuthService.getSession())?.user.id !== userId) throw new Error('GPS owner changed');
        if (!current() || signal.aborted) throw new Error('GPS upload cancelled');
        const location = work.latest ?? attempted;
        work.latest = null;
        attempted = location;
        attemptedAt = Date.now();
        const accuracy = location.coords.accuracy;
        return SOSLiveLocationRepository.update(sosId, {
          latitude: location.coords.latitude,
          longitude: location.coords.longitude,
          accuracy,
          observedAt: new Date(location.timestamp).toISOString(),
        }, signal);
      }, controller.signal, current);
      if (!current()) return 'ignored' as const;
      if (outcome === 'inactive') {
        await SOSLiveLocationService.stop(userId, sosId);
        return outcome;
      }
      if (outcome === 'updated') {
        lastPublished = { latitude: attempted.coords.latitude, longitude: attempted.coords.longitude, accuracy: attempted.coords.accuracy, at: attemptedAt };
        updateStatus(userId, sosId, { lastAckAt: Date.now(), uploadFailed: false });
      }
      result = outcome;
    }
    return result;
  } catch (error) {
    if (work.generation === lifecycleGeneration) updateStatus(userId, sosId, { uploadFailed: true });
    throw error;
  } finally {
    work.latest = null;
    if (upload === work) upload = null;
  }
}

const publishLocation = async (
  userId: string,
  sosId: string,
  location: Location.LocationObject,
) => {
  if (stoppedUsers.has(userId)) return 'ignored' as const;
  if (desiredOwner && (desiredOwner.userId !== userId || desiredOwner.sosId !== sosId)) return 'ignored' as const;
  if (!isUsableSOSFix(location)) {
    console.info('[SafeMeLink SOS] LIVE_LOCATION_SKIPPED', { category: 'accuracy' });
    return 'ignored' as const;
  }
  if (status?.userId === userId && status.sosId === sosId && location.timestamp > (status.lastFixAt ?? 0)) {
    updateStatus(userId, sosId, { lastFixAt: location.timestamp });
  }
  if (upload) {
    if (upload.generation === lifecycleGeneration && upload.userId === userId && upload.sosId === sosId &&
        location.timestamp > upload.newestTimestamp) {
      upload.latest = location;
      upload.newestTimestamp = location.timestamp;
    }
    return 'ignored' as const;
  }
  if (lastPublished && Date.now() - lastPublished.at < uploadInterval(location)) return 'ignored' as const;
  const work: Upload = {
    userId, sosId, generation: lifecycleGeneration, controller: new AbortController(),
    latest: location, newestTimestamp: location.timestamp,
  };
  upload = work;
  return flushUpload(work);
};

// Expo's one-shot read has no cancellation handle. A timed-out native read
// must settle before requesting another one in the same tracking session.
let pendingFixGeneration: number | null = null;
const requestCurrentFix = async (userId: string, sosId: string, generation: number) => {
  if (pendingFixGeneration === generation) return;
  pendingFixGeneration = generation;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    const location = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).finally(() => {
        if (pendingFixGeneration === generation) pendingFixGeneration = null;
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Initial SOS location timeout.')),
          SOS_LIVE_INITIAL_FIX_TIMEOUT_MS,
        );
      }),
    ]);
    const age = Date.now() - location.timestamp;
    if (generation === lifecycleGeneration && age >= 0 && age < SOS_GPS_SILENCE_MS &&
        location.timestamp > (status?.lastFixAt ?? -1)) {
      await publishLocation(userId, sosId, location);
    }
  } catch (error: unknown) {
    console.warn('[SafeMeLink SOS] LIVE_LOCATION_CURRENT_FIX_UNAVAILABLE', {
      category: error instanceof Error ? error.name : 'unknown',
    });
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};

// A native registration alone is not evidence that coordinates still arrive.
// Only repair from a visible app, after fresh server and account verification.
function needsVisibleRepair() {
  return AppState.currentState === 'active' && status !== null &&
    Date.now() - Math.max(status.lastFixAt ?? 0, status.startedAt) >= SOS_LIVE_REPAIR_MS;
}

function scheduleFixRecovery(userId: string, sosId: string, generation: number) {
  if ((Platform.OS !== 'android' && Platform.OS !== 'ios') || generation !== lifecycleGeneration || !status) return;
  const untilDue = (status.lastFixAt ?? status.startedAt) + SOS_LIVE_FIX_RECOVERY_MS - Date.now();
  fixRecoveryTimer = setTimeout(async () => {
    fixRecoveryTimer = null;
    if (generation !== lifecycleGeneration || !status) return;
    try {
      if (needsVisibleRepair()) {
        await SOSLiveLocationService.restore(userId, sosId, true);
      } else if (Date.now() - (status.lastFixAt ?? status.startedAt) >= SOS_LIVE_FIX_RECOVERY_MS &&
          (AppState.currentState === 'active' || (Platform.OS === 'android' && status.mode === 'background'))) {
        await requestCurrentFix(userId, sosId, generation);
      }
    } catch {
      console.warn('[SafeMeLink SOS] LIVE_LOCATION_RECOVERY_UNVERIFIED');
    } finally {
      scheduleFixRecovery(userId, sosId, generation);
    }
  }, untilDue > 0 ? Math.min(untilDue, SOS_LIVE_FIX_RECOVERY_MS) : SOS_LIVE_FIX_RECOVERY_MS);
}

const stopTracking = async (userId?: string, clearSnapshot = true) => {
  invalidatePublication();
  if (fixRecoveryTimer !== null) clearTimeout(fixRecoveryTimer);
  fixRecoveryTimer = null;
  backgroundTaskNeedsPromotion = false;
  lastStreamFixAt = 0;
  const owner = activeOwner;
  activeOwner = null;
  lastPublished = null;
  foregroundSubscription?.remove();
  foregroundSubscription = null;
  if (await Location.hasStartedLocationUpdatesAsync(SOS_LIVE_LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(SOS_LIVE_LOCATION_TASK);
  }
  const storageUserId = userId ?? owner?.userId;
  if (storageUserId && clearSnapshot) {
    await SOSLiveLocationStorage.clear(storageUserId).catch(() => undefined);
  }
  if (owner) console.info('[SafeMeLink SOS] LIVE_LOCATION_STOPPED');
};

const startTracking = async (userId: string, sosId: string, request: number, verifiedRestore = false, repair = false) => {
  if (activeOwner?.userId === userId && activeOwner.sosId === sosId) {
    const backgroundRunning = await Location.hasStartedLocationUpdatesAsync(
      SOS_LIVE_LOCATION_TASK,
    ).catch(() => false);
    if (repair && !needsVisibleRepair()) return;
    const stalled = status && Date.now() - Math.max(lastStreamFixAt, status.startedAt) > SOS_GPS_SILENCE_MS;
    const repairOnResume = (Platform.OS === 'android' || Platform.OS === 'ios') && AppState.currentState === 'active' && stalled;
    if (!repair && backgroundRunning && !repairOnResume && !(backgroundTaskNeedsPromotion && canStartVisibleService())) {
      updateStatus(userId, sosId, { mode: 'background' });
      return;
    }
    const permission = await Location.getBackgroundPermissionsAsync().catch(() => null);
    if (!repair && foregroundSubscription && permission?.status !== 'granted' && !canStartVisibleService()) return;
  }
  if (request !== lifecycleRequest) return;
  // A fresh JS runtime may inherit a working native location service. Tearing
  // it down while locked can make restarting it illegal with while-in-use access.
  const resumeNative = (Platform.OS === 'android' || Platform.OS === 'ios') && !activeOwner && verifiedRestore &&
    AppState.currentState !== 'active' && await Location.hasStartedLocationUpdatesAsync(
      SOS_LIVE_LOCATION_TASK,
    ).catch(() => false);
  if (request !== lifecycleRequest) return;
  if (repair && !needsVisibleRepair()) return;
  if (!resumeNative) await stopTracking(activeOwner?.userId, !repair);
  if (request !== lifecycleRequest) return;
  try {
    stoppedUsers.delete(userId);
    const generation = ++lifecycleGeneration;
    activeOwner = { userId, sosId };
    const previous = status?.userId === userId && status.sosId === sosId ? status : null;
    setStatus({ userId, sosId, mode: 'starting', startedAt: Date.now(),
      lastFixAt: previous?.lastFixAt ?? null, lastAckAt: previous?.lastAckAt ?? null,
      uploadFailed: previous?.uploadFailed ?? false });
    const current = () => generation === lifecycleGeneration && request === lifecycleRequest &&
      activeOwner?.userId === userId && activeOwner.sosId === sosId;
    if (!resumeNative) await SOSLiveLocationStorage.save(userId, {
      sosId,
      startedAt: new Date().toISOString(),
    });
    if (generation !== lifecycleGeneration || activeOwner?.userId !== userId) return;

    const foregroundPermission = await Location.getForegroundPermissionsAsync();
    if (!current()) return;
    if (foregroundPermission.status !== 'granted') {
      updateStatus(userId, sosId, { mode: 'permission' });
      await stopTracking(userId, false);
      return;
    }
    if (generation !== lifecycleGeneration || activeOwner?.userId !== userId) return;

    // The initial fix/upload must not delay the long-lived task or block stop().
    // Its captured generation prevents a late fix from publishing after stop.
    void requestCurrentFix(userId, sosId, generation);
    if (generation !== lifecycleGeneration || activeOwner?.userId !== userId) return;

    let backgroundPermission = await Location.getBackgroundPermissionsAsync().catch(() => null);
    if (!current()) return;
    if (Platform.OS === 'ios' && !verifiedRestore && AppState.currentState === 'active' &&
        backgroundPermission && backgroundPermission.status !== 'granted' && backgroundPermission.canAskAgain) {
      backgroundPermission = await Location.requestBackgroundPermissionsAsync().catch(() => null);
    }
    if (!current()) return;
    let backgroundStarted = resumeNative;
    if (resumeNative) backgroundTaskNeedsPromotion = true;
    try {
      const canRunBackground =
        (Platform.OS === 'android' || Platform.OS === 'ios') &&
        (backgroundPermission?.status === 'granted' || canStartVisibleService()) &&
        (await TaskManager.isAvailableAsync());
      if (!current()) return;
      backgroundStarted = resumeNative || (canRunBackground &&
        await Location.hasStartedLocationUpdatesAsync(SOS_LIVE_LOCATION_TASK));
      if (!current()) return;
      if (canRunBackground && !backgroundStarted) {
        const options: Location.LocationTaskOptions = {
          accuracy: Location.Accuracy.High,
          distanceInterval: Platform.OS === 'ios' || Platform.OS === 'android' ? 0 : SOS_LIVE_MIN_DISTANCE_METERS,
          timeInterval: SOS_LIVE_MOVING_INTERVAL_MS,
          deferredUpdatesDistance: 0,
          deferredUpdatesInterval: 0,
          pausesUpdatesAutomatically: false,
          ...(Platform.OS === 'ios' ? { showsBackgroundLocationIndicator: true } : {}),
        };
        if (canStartVisibleService()) {
          options.foregroundService = {
            notificationTitle: 'SafeMeLink — SOS attivo',
            notificationBody: 'Aggiornamento della posizione dell’emergenza in corso.',
            notificationColor: '#FF3B5C',
            killServiceOnDestroy: false,
          };
        }
        try {
          await Location.startLocationUpdatesAsync(SOS_LIVE_LOCATION_TASK, options);
        } catch (error) {
          // The activity can be backgrounded between checking and calling native.
          if (!options.foregroundService || canStartVisibleService() ||
              backgroundPermission?.status !== 'granted' || !current()) throw error;
          delete options.foregroundService;
          await Location.startLocationUpdatesAsync(SOS_LIVE_LOCATION_TASK, options);
        }
        backgroundTaskNeedsPromotion = Platform.OS === 'android' && !options.foregroundService;
        backgroundStarted = true;
      }
    } catch (error: unknown) {
      console.warn('[SafeMeLink SOS] LIVE_LOCATION_BACKGROUND_UNAVAILABLE', {
        category: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!current()) return;
    if (!backgroundStarted) {
      const subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          distanceInterval: Platform.OS === 'ios' || Platform.OS === 'android' ? 0 : SOS_LIVE_MIN_DISTANCE_METERS,
          timeInterval: SOS_LIVE_MOVING_INTERVAL_MS,
        },
        (location) => {
          if (generation === lifecycleGeneration && activeOwner?.userId === userId && activeOwner.sosId === sosId) {
            void publishLocation(userId, sosId, location).catch((error: unknown) => {
              console.warn('[SafeMeLink SOS] LIVE_LOCATION_UPDATE_FAILED', {
                category: error instanceof Error ? error.name : 'unknown',
              });
            });
          }
        },
      );
      if (generation !== lifecycleGeneration || activeOwner?.userId !== userId) {
        subscription.remove();
        return;
      }
      foregroundSubscription = subscription;
    }
    updateStatus(userId, sosId, { mode: backgroundStarted ? 'background' : 'foreground' });
    scheduleFixRecovery(userId, sosId, generation);
    console.info('[SafeMeLink SOS] LIVE_LOCATION_STARTED', { backgroundStarted });
  } catch (error) {
    if (activeOwner?.userId === userId && activeOwner.sosId === sosId) {
      // Keep the snapshot on startup failure; future recovery must still verify
      // ownership and active server status before retrying the native task.
      updateStatus(userId, sosId, { mode: 'unavailable' });
      await stopTracking(userId, false).catch(() => undefined);
    }
    throw error;
  }
};

function queueTrackingStart(userId: string, sosId: string, verifiedRestore = false, repair = false) {
  desiredOwner = { userId, sosId };
  const request = ++lifecycleRequest;
  if (activeOwner?.userId !== userId || activeOwner.sosId !== sosId) invalidatePublication();
  return enqueueLifecycleOperation(async () => {
    if (request === lifecycleRequest) await startTracking(userId, sosId, request, verifiedRestore, repair);
  });
}

export const SOSLiveLocationService = {
  start(userId: string, sosId: string) {
    return queueTrackingStart(userId, sosId);
  },

  async restore(userId: string, sosId: string, repair = false) {
    const request = lifecycleRequest;
    const stored = await SOSLiveLocationStorage.get(userId);
    if (stored?.sosId !== sosId || request !== lifecycleRequest || stoppedUsers.has(userId)) return;
    const cancellation = new AbortController();
    const timeout = setTimeout(() => cancellation.abort(), 12_000);
    const state = await Promise.race([
      SOSLifecycleRepository.getStatus(sosId, cancellation.signal),
      new Promise<never>((_, reject) => {
        cancellation.signal.addEventListener('abort', () => reject(new Error('SOS verification timeout')), { once: true });
      }),
    ]).finally(() => clearTimeout(timeout));
    if (cancellation.signal.aborted) return;
    const session = await AuthService.getSession();
    if (request !== lifecycleRequest || session?.user.id !== userId || state.sos_id !== sosId || state.is_owner !== true) return;
    if (state.sos_status === 'open' || state.sos_status === 'accepted') await queueTrackingStart(userId, sosId, true, repair);
    else if (state.sos_status === 'closed' || state.sos_status === 'cancelled') await this.stop(userId);
  },

  stop(userId?: string, expectedSosId?: string) {
    const ownerNow = desiredOwner ?? activeOwner;
    if (userId && ownerNow && ownerNow.userId !== userId) return SOSLiveLocationStorage.clear(userId);
    if (expectedSosId && ownerNow && ownerNow.sosId !== expectedSosId) return Promise.resolve();
    desiredOwner = null;
    setStatus(null);
    const request = ++lifecycleRequest;
    const owner = userId ?? activeOwner?.userId;
    if (owner) stoppedUsers.add(owner);
    invalidatePublication();
    foregroundSubscription?.remove();
    foregroundSubscription = null;
    return enqueueLifecycleOperation(async () => {
      if (request === lifecycleRequest) await stopTracking(userId);
    });
  },

  publishBackgroundLocation(userId: string, sosId: string, location: Location.LocationObject) {
    if (activeOwner?.userId === userId && activeOwner.sosId === sosId &&
        isUsableSOSFix(location) && location.timestamp <= Date.now()) {
      lastStreamFixAt = Math.max(lastStreamFixAt, location.timestamp);
    }
    return publishLocation(userId, sosId, location);
  },
};

let foregroundRecoveryInFlight = false;
AppState.addEventListener('change', state => {
  if (state !== 'active' || foregroundRecoveryInFlight) return;
  foregroundRecoveryInFlight = true;
  const request = lifecycleRequest;
  void (async () => {
    const session = await AuthService.getSession();
    if (!session || request !== lifecycleRequest || stoppedUsers.has(session.user.id)) return;
    const stored = await SOSLiveLocationStorage.get(session.user.id);
    if (stored && request === lifecycleRequest) await SOSLiveLocationService.restore(session.user.id, stored.sosId);
  })().catch(() => {
    console.warn('[SafeMeLink SOS] LIVE_LOCATION_RECOVERY_UNVERIFIED');
  }).finally(() => { foregroundRecoveryInFlight = false; });
});

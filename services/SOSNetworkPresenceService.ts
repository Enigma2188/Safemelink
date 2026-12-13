import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import {
  SOSNetworkPresenceRepository,
  type SOSNetworkPresenceSource,
} from '@/backend/repositories/SOSNetworkPresenceRepository';
import { SOSNetworkLocationStorage } from '@/storage/SOSNetworkLocationStorage';

export const SOS_NETWORK_LOCATION_TASK = 'SAFEMELINK_SOS_NETWORK_LOCATION';
export const SOS_NETWORK_MAX_ACCURACY_METERS = 100;
const BACKGROUND_UPDATE_INTERVAL_MS = 10 * 60 * 1_000;
const ANDROID_INTERVAL_MS = 5 * 60 * 1_000;
let lastRecovery: { user: string; at: number } | null = null;
const BACKGROUND_UPDATE_DISTANCE_METERS = 100;
const FOREGROUND_LOCATION_TIMEOUT_MS = 20_000;

export class SOSNetworkPermissionError extends Error {
  constructor(
    public readonly permission: 'foreground' | 'background',
  ) {
    super(
      permission === 'background'
        ? 'Consenti la posizione sempre per risultare disponibile alla rete SOS.'
        : 'Consenti la posizione per aderire alla rete SOS.',
    );
    this.name = 'SOSNetworkPermissionError';
  }
}

export class SOSNetworkBackgroundUnavailableError extends Error {
  constructor() {
    super('Gli aggiornamenti in background non sono disponibili su questo dispositivo.');
    this.name = 'SOSNetworkBackgroundUnavailableError';
  }
}

export class SOSNetworkLocationServicesDisabledError extends Error {
  constructor() {
    super('Attiva la posizione del dispositivo per renderti disponibile nella Rete SOS.');
    this.name = 'SOSNetworkLocationServicesDisabledError';
  }
}

export class SOSNetworkLocationTimeoutError extends Error {
  constructor() {
    super('La posizione non è arrivata in tempo. Controlla il GPS e riprova.');
    this.name = 'SOSNetworkLocationTimeoutError';
  }
}

export type SOSNetworkPermissionState = {
  foregroundGranted: boolean;
  backgroundGranted: boolean;
};

export type SOSNetworkNotificationPermissionState = {
  granted: boolean;
  canAskAgain: boolean;
};

let lifecycleGeneration = 0;
let presenceStopped = false;
let lifecycleQueue: Promise<unknown> = Promise.resolve();
const enqueueLifecycle = (operation: () => Promise<void>) => {
  const result = lifecycleQueue.then(operation, operation);
  lifecycleQueue = result.catch(() => undefined);
  return result;
};
let publicationInFlight: { userId: string; promise: Promise<boolean> } | null = null;

export function isUsableNetworkFix(location: Location.LocationObject, now = Date.now()) {
  const { latitude, longitude, accuracy } = location.coords;
  const age = now - location.timestamp;
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
    Number.isFinite(age) && age >= -120_000 && age <= 600_000 &&
    typeof accuracy === 'number' && Number.isFinite(accuracy) &&
    accuracy >= 0 && accuracy <= SOS_NETWORK_MAX_ACCURACY_METERS;
}

const publishLocation = async (
  location: Location.LocationObject,
  source: SOSNetworkPresenceSource,
  expectedUserId: string,
  generation = lifecycleGeneration,
) => {
  const current = () => !presenceStopped && generation === lifecycleGeneration;
  if (!current()) return false;
  const accuracy = location.coords.accuracy;
  if (accuracy === null || !isUsableNetworkFix(location)) {
    console.info('[SafeMeLink Rete SOS] Posizione ignorata.', {
      category: 'accuracy_insufficient',
      source,
    });
    return false;
  }

  const session = await getSOSSessionWithTimeout();
  if (!current() || session?.user.id !== expectedUserId) {
    console.info('[SafeMeLink Rete SOS] Pubblicazione obsoleta ignorata.', {
      category: 'account_changed',
      source,
    });
    return false;
  }

  await SOSNetworkPresenceRepository.updatePresence({
    latitude: location.coords.latitude,
    longitude: location.coords.longitude,
    accuracy,
    observedAt: new Date(location.timestamp).toISOString(),
    source,
  });
  if (!current() || (await getSOSSessionWithTimeout())?.user.id !== expectedUserId || !current()) return false;
  await SOSNetworkLocationStorage.save(expectedUserId, {
    latitude: location.coords.latitude,
    longitude: location.coords.longitude,
    accuracy,
    observedAt: new Date(location.timestamp).toISOString(),
  }).catch(() => {
    console.warn('[SafeMeLink Rete SOS] Cache posizione non aggiornata.', {
      category: 'local_storage',
    });
  });
  console.info('[SafeMeLink Rete SOS] SOS_NETWORK_PRESENCE_SUCCESS', { source });
  return true;
};

export const SOSNetworkPresenceService = {
  async requestPermissions(): Promise<SOSNetworkPermissionState> {
    const locationServicesEnabled = await Location.hasServicesEnabledAsync();
    if (!locationServicesEnabled) {
      console.info('[SafeMeLink Rete SOS] SOS_NETWORK_LOCATION_SERVICES', {
        enabled: false,
      });
      throw new SOSNetworkLocationServicesDisabledError();
    }
    console.info('[SafeMeLink Rete SOS] SOS_NETWORK_LOCATION_SERVICES', {
      enabled: true,
    });

    const foreground = await Location.requestForegroundPermissionsAsync();
    console.info('[SafeMeLink Rete SOS] SOS_NETWORK_PERMISSION_FOREGROUND', {
      granted: foreground.status === 'granted',
    });
    if (foreground.status !== 'granted') {
      throw new SOSNetworkPermissionError('foreground');
    }

    const background = await Location.requestBackgroundPermissionsAsync();
    console.info('[SafeMeLink Rete SOS] SOS_NETWORK_PERMISSION_BACKGROUND', {
      granted: background.status === 'granted',
    });
    return {
      foregroundGranted: true,
      backgroundGranted: background.status === 'granted',
    };
  },

  async getNotificationPermissionState(): Promise<SOSNetworkNotificationPermissionState> {
    const permission = await Notifications.getPermissionsAsync();
    return {
      granted: permission.granted,
      canAskAgain: permission.canAskAgain,
    };
  },

  async hasRequiredPermissions() {
    const [foreground, background] = await Promise.all([
      Location.getForegroundPermissionsAsync(),
      Location.getBackgroundPermissionsAsync(),
    ]);
    return foreground.status === 'granted' && background.status === 'granted';
  },

  startBackgroundUpdates(expectedUserId?: string) {
    const generation = ++lifecycleGeneration;
    presenceStopped = false;
    return enqueueLifecycle(async () => {
      const current = () => generation === lifecycleGeneration && !presenceStopped;
      if (!current()) return;
      if (!(await TaskManager.isAvailableAsync())) {
        throw new SOSNetworkBackgroundUnavailableError();
      }

      if (!current()) return;
      if (!(await this.hasRequiredPermissions())) {
        throw new SOSNetworkPermissionError('background');
      }

      if (!current()) return;
      const android = Platform.OS === 'android';
      if (await Location.hasStartedLocationUpdatesAsync(SOS_NETWORK_LOCATION_TASK)) {
        if (!android || !current()) return;
        // An in-place APK update can retain the previously registered 100 m filter.
        const existing = await TaskManager.getTaskOptionsAsync<Location.LocationTaskOptions | null>(
          SOS_NETWORK_LOCATION_TASK,
        );
        // Android can retain a registered task even when fixes stop arriving.
        const cached = expectedUserId
          ? await SOSNetworkLocationStorage.get(expectedUserId).catch(() => null)
          : null;
        if (!current()) return;
        const age = cached ? Date.now() - Date.parse(cached.observedAt) : Infinity;
        const needsRenewal = expectedUserId && !(age >= -120_000 && age < 15 * 60_000);
        if (!needsRenewal && existing?.distanceInterval === 0 && existing.deferredUpdatesDistance === 0 &&
            existing.timeInterval === ANDROID_INTERVAL_MS && existing.deferredUpdatesInterval === 0) return;
      }

      if (!current()) return;
      await Location.startLocationUpdatesAsync(SOS_NETWORK_LOCATION_TASK, {
        accuracy: Location.Accuracy.Balanced,
        activityType: Location.ActivityType.Other,
        distanceInterval: android ? 0 : BACKGROUND_UPDATE_DISTANCE_METERS,
        timeInterval: android ? ANDROID_INTERVAL_MS : BACKGROUND_UPDATE_INTERVAL_MS,
        deferredUpdatesDistance: android ? 0 : BACKGROUND_UPDATE_DISTANCE_METERS,
        deferredUpdatesInterval: android ? 0 : BACKGROUND_UPDATE_INTERVAL_MS,
        pausesUpdatesAutomatically: true,
        showsBackgroundLocationIndicator: true,
        ...(Platform.OS === 'android'
          ? {
              foregroundService: {
                notificationTitle: 'SafeMeLink — Rete SOS',
                notificationBody: 'Disponibilità occasionale alle emergenze nelle vicinanze attiva.',
                notificationColor: '#45B7FF',
                killServiceOnDestroy: false,
              },
            }
          : {}),
      });
    });
  },

  stopBackgroundUpdates() {
    lifecycleGeneration += 1;
    presenceStopped = true;
    return enqueueLifecycle(async () => {
      if (await Location.hasStartedLocationUpdatesAsync(SOS_NETWORK_LOCATION_TASK)) {
        await Location.stopLocationUpdatesAsync(SOS_NETWORK_LOCATION_TASK);
      }
    });
  },

  async recoverBackgroundFix(expectedUserId: string) {
    const generation = lifecycleGeneration;
    const current = () => !presenceStopped && generation === lifecycleGeneration;
    if (Platform.OS !== 'android' || !current() || publicationInFlight) return false;
    const now = Date.now();
    if (lastRecovery?.user === expectedUserId && now >= lastRecovery.at &&
        now - lastRecovery.at < 240_000) return false;
    lastRecovery = { user: expectedUserId, at: now };
    if (!(await this.hasRequiredPermissions()) || !current() ||
        !(await SOSNetworkPresenceRepository.getPreference()) || !current() ||
        (await getSOSSessionWithTimeout())?.user.id !== expectedUserId || !current() ||
        publicationInFlight) return false;
    return this.publishForegroundPresence(expectedUserId, 'background');
  },

  publishForegroundPresence(expectedUserId: string, source: SOSNetworkPresenceSource = 'foreground'): Promise<boolean> {
    if (publicationInFlight) {
      if (publicationInFlight.userId === expectedUserId) {
        return publicationInFlight.promise;
      }
      return publicationInFlight.promise
        .catch(() => false)
        .then(() => this.publishForegroundPresence(expectedUserId, source));
    }

    const generation = lifecycleGeneration;
    const request = (async () => {
      console.info('[SafeMeLink Rete SOS] SOS_NETWORK_PRESENCE_ATTEMPT', {
        source,
      });
      const foreground = await Location.getForegroundPermissionsAsync();
      if (foreground.status !== 'granted') {
        throw new SOSNetworkPermissionError('foreground');
      }
      if (!(await Location.hasServicesEnabledAsync())) {
        console.info('[SafeMeLink Rete SOS] SOS_NETWORK_LOCATION_SERVICES', {
          enabled: false,
        });
        throw new SOSNetworkLocationServicesDisabledError();
      }

      if (presenceStopped || generation !== lifecycleGeneration) return false;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      let location: Location.LocationObject;
      try {
        location = await Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(
              () => reject(new SOSNetworkLocationTimeoutError()),
              FOREGROUND_LOCATION_TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
      try {
        if (source === 'background' && location.timestamp < Date.now() - 60_000) return false;
        return await publishLocation(location, source, expectedUserId, generation);
      } catch (error: unknown) {
        console.warn('[SafeMeLink Rete SOS] SOS_NETWORK_PRESENCE_FAILURE', {
          category: error instanceof Error ? error.name : 'unknown',
          source,
        });
        throw error;
      }
    })().finally(() => {
      if (publicationInFlight?.promise === request) {
        publicationInFlight = null;
      }
    });

    publicationInFlight = { userId: expectedUserId, promise: request };
    return request;
  },

  publishBackgroundLocation(location: Location.LocationObject, expectedUserId: string) {
    return publishLocation(location, 'background', expectedUserId);
  },
};

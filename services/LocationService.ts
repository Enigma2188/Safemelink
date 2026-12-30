import * as Location from 'expo-location';
import { SOSNetworkLocationStorage } from '@/storage/SOSNetworkLocationStorage';

export type SOSLocation = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  observedAt?: string;
  source?: 'fresh' | 'recent';
};

export const CURRENT_LOCATION_TIMEOUT_MS = 30_000;
export const INTERACTIVE_LOCATION_TIMEOUT_MS = 15_000;
const SOS_NETWORK_CACHED_LOCATION_MAX_AGE_MS = 10 * 60 * 1_000;
const SOS_NETWORK_CACHED_LOCATION_MAX_ACCURACY_METERS = 100;

export class LocationPermissionError extends Error {
  constructor() {
    super('Autorizzazione posizione non concessa.');
    this.name = 'LocationPermissionError';
  }
}

export class LocationUnavailableError extends Error {
  constructor() {
    super('GPS non disponibile o disattivato. Attivalo e riprova.');
    this.name = 'LocationUnavailableError';
  }
}

export class LocationTimeoutError extends Error {
  constructor() {
    super('La posizione non è arrivata in tempo. Controlla il GPS e riprova.');
    this.name = 'LocationTimeoutError';
  }
}

const getCurrentPositionWithTimeout = async (
  timeoutMs: number,
  accuracy: Location.LocationAccuracy,
) => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      Location.getCurrentPositionAsync({
        accuracy,
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new LocationTimeoutError()),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

// Only populated by an explicit iOS voice countdown. Never persisted.
type VoiceFix = { owner: string; ticket: string; started: number; fix?: SOSLocation };
let pendingVoiceFix: VoiceFix | undefined;
export const LocationService = {
  clearVoiceFix(ticket: string) {
    if (pendingVoiceFix?.ticket === ticket) pendingVoiceFix = undefined;
  },
  async prepareVoiceFix(owner: string, ticket: string) {
    if (!owner || !ticket) return;
    const pending: VoiceFix = { owner, ticket, started: Date.now() };
    pendingVoiceFix = pending;
    setTimeout(() => { if (pendingVoiceFix === pending) pendingVoiceFix = undefined; }, 25000);
    try {
      if ((await Location.getForegroundPermissionsAsync()).status !== 'granted' ||
          !(await Location.hasServicesEnabledAsync()) || pendingVoiceFix !== pending) return;
      const pos = await getCurrentPositionWithTimeout(8500, Location.Accuracy.High);
      const { latitude, longitude, accuracy } = pos.coords;
      if (pendingVoiceFix !== pending || !Number.isFinite(pos.timestamp) ||
          pos.timestamp < pending.started || pos.timestamp > Date.now() ||
          !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
          accuracy === null || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) return;
      pending.fix = { latitude, longitude, accuracy, observedAt: new Date(pos.timestamp).toISOString(), source:'recent' };
    } catch { /* The SOS path can still acquire a position or send without it. */ }
  },
  async getCurrentLocation(options?: {
    timeoutMs?: number;
    accuracy?: 'balanced' | 'high';
    allowRecentNetworkLocationForUserId?: string;
    allowLastKnownLocation?: boolean;
  }): Promise<SOSLocation> {
    try {
      const permission = options?.allowRecentNetworkLocationForUserId
        ? await Location.getForegroundPermissionsAsync()
        : await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        throw new LocationPermissionError();
      }
      if (!(await Location.hasServicesEnabledAsync())) {
        throw new LocationUnavailableError();
      }

      const pending = pendingVoiceFix;
      const voice = pending && pending.owner === options?.allowRecentNetworkLocationForUserId &&
        Date.now() >= pending.started && Date.now() - pending.started <= 25000 && options.allowLastKnownLocation;
      if (voice && pending) {
        pendingVoiceFix = undefined;
        const age = Date.now() - Date.parse(pending.fix?.observedAt ?? '');
        if (pending.fix && age >= 0 && age <= 15000) return pending.fix;
      }
      const position = await getCurrentPositionWithTimeout(
        voice ? 2500 : options?.timeoutMs ?? CURRENT_LOCATION_TIMEOUT_MS,
        options?.accuracy === 'balanced'
          ? Location.Accuracy.Balanced
          : Location.Accuracy.High,
      );

      return {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        observedAt: new Date(position.timestamp).toISOString(),
        source: 'fresh',
      };
    } catch (error) {
      console.warn('[SafeMeLink Location] Acquisizione GPS non riuscita.', {
        category: error instanceof Error ? error.name : 'unknown',
      });
      const fallbackUserId = options?.allowRecentNetworkLocationForUserId;
      if (fallbackUserId) {
        const cached = await SOSNetworkLocationStorage.get(fallbackUserId).catch(() => null);
        const observedAtMs = cached ? Date.parse(cached.observedAt) : Number.NaN;
        const cachedAgeMs = Date.now() - observedAtMs;
        if (
          cached &&
          Number.isFinite(observedAtMs) &&
          cachedAgeMs >= 0 &&
          cachedAgeMs <= SOS_NETWORK_CACHED_LOCATION_MAX_AGE_MS &&
          cached.accuracy >= 0 &&
          cached.accuracy <= SOS_NETWORK_CACHED_LOCATION_MAX_ACCURACY_METERS
        ) {
          console.info('[SafeMeLink Location] Posizione recente Rete SOS utilizzata.', {
            category: 'recent_network_location',
          });
          return {
            latitude: cached.latitude,
            longitude: cached.longitude,
            accuracy: cached.accuracy,
            observedAt: cached.observedAt,
            source: 'recent',
          };
        }
      }
      // Read an already cached OS fix, never start another watcher/request.
      const lastKnown = options?.allowLastKnownLocation ? await Location.getLastKnownPositionAsync({
        maxAge: SOS_NETWORK_CACHED_LOCATION_MAX_AGE_MS,
        requiredAccuracy: SOS_NETWORK_CACHED_LOCATION_MAX_ACCURACY_METERS,
      }).catch(() => null) : null;
      if (lastKnown && lastKnown.coords.accuracy !== null && lastKnown.coords.accuracy >= 0 &&
          lastKnown.coords.accuracy <= SOS_NETWORK_CACHED_LOCATION_MAX_ACCURACY_METERS &&
          Date.now() - lastKnown.timestamp >= 0 && Date.now() - lastKnown.timestamp <= SOS_NETWORK_CACHED_LOCATION_MAX_AGE_MS) {
        return { latitude: lastKnown.coords.latitude, longitude: lastKnown.coords.longitude,
          accuracy: lastKnown.coords.accuracy, observedAt: new Date(lastKnown.timestamp).toISOString(), source: 'recent' };
      }
      if (
        error instanceof LocationTimeoutError ||
        error instanceof LocationPermissionError ||
        error instanceof LocationUnavailableError
      ) {
        throw error;
      }
      throw new LocationUnavailableError();
    }
  },
};

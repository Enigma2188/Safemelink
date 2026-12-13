import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import { AuthService } from '@/backend/auth/AuthService';
import {
  isUsableNetworkFix,
  SOS_NETWORK_LOCATION_TASK,
  SOSNetworkPresenceService,
} from '@/services/SOSNetworkPresenceService';

type BackgroundLocationTaskData = {
  locations?: Location.LocationObject[];
};

TaskManager.defineTask<BackgroundLocationTaskData>(
  SOS_NETWORK_LOCATION_TASK,
  async ({ data, error }) => {
    if (error) {
      console.warn('[SafeMeLink Rete SOS] Aggiornamento background non riuscito.', {
        category: 'native_task',
      });
      return;
    }

    const now = Date.now();
    const latestLocation = data?.locations?.filter((fix) => isUsableNetworkFix(fix, now)).reduce<Location.LocationObject | null>(
      (latest, location) => (!latest || location.timestamp > latest.timestamp ? location : latest),
      null,
    );
    try {
      console.info('[SafeMeLink Rete SOS] SOS_NETWORK_PRESENCE_ATTEMPT', {
        source: 'background',
      });
      let session = await AuthService.getSession();
      if (!session) {
        console.info('[SafeMeLink Rete SOS] Aggiornamento ignorato: sessione non disponibile.');
        return;
      }

      const expectedUserId = session.user.id;
      if ((session.expires_at ?? 0) * 1_000 <= Date.now() + 60_000) {
        session = await AuthService.refreshSession();
      }
      if (session?.user.id !== expectedUserId) return;
      if (!latestLocation) {
        await SOSNetworkPresenceService.recoverBackgroundFix(expectedUserId);
        return;
      }

      await SOSNetworkPresenceService.publishBackgroundLocation(
        latestLocation,
        session.user.id,
      );
    } catch (taskError: unknown) {
      console.warn('[SafeMeLink Rete SOS] SOS_NETWORK_PRESENCE_FAILURE', {
        category: taskError instanceof Error ? taskError.name : 'unknown',
        source: 'background',
      });
    }
  },
);

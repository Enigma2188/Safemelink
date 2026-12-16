import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import { AuthService } from '@/backend/auth/AuthService';
import {
  SOS_LIVE_LOCATION_TASK,
  SOSLiveLocationService,
  isUsableSOSFix,
} from '@/services/SOSLiveLocationService';
import { SOSLiveLocationStorage } from '@/storage/SOSLiveLocationStorage';

TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(
  SOS_LIVE_LOCATION_TASK,
  async ({ data, error }) => {
    if (error) {
      console.warn('[SafeMeLink SOS] LIVE_LOCATION_TASK_FAILED', { category: 'native_task' });
      return;
    }
    const locations = data?.locations;
    if (!locations?.length) return;
    try {
      const session = await AuthService.getSession();
      if (!session) return;
      const active = await SOSLiveLocationStorage.get(session.user.id);
      if (!active) return;
      // A late batch can belong to a prior SOS. Never attach an old fix to the new event.
      const startedAt = Date.parse(active.startedAt);
      if (!Number.isFinite(startedAt)) return;
      let location: (Location.LocationObject & { coords: { accuracy: number } }) | undefined;
      for (const fix of locations) {
        if (fix.timestamp < startedAt || !isUsableSOSFix(fix)) continue;
        if (!location || fix.timestamp > location.timestamp ||
            (fix.timestamp === location.timestamp && fix.coords.accuracy < location.coords.accuracy)) {
          location = fix;
        }
      }
      if (!location) return;
      await SOSLiveLocationService.publishBackgroundLocation(
        session.user.id,
        active.sosId,
        location,
      );
    } catch (taskError: unknown) {
      console.warn('[SafeMeLink SOS] LIVE_LOCATION_TASK_FAILED', {
        category: taskError instanceof Error ? taskError.name : 'unknown',
      });
    }
  },
);

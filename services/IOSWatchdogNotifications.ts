import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';
import { isWatchdogActive, type IOSWatchdogSession } from '@/services/IOSWatchdogContract';
import { SafetyNotificationPreferenceStorage } from '@/storage/SafetyNotificationPreferenceStorage';

const identifier = (s: IOSWatchdogSession) => `ios-watchdog:${s.id}:${s.generation}`;
export const IOSWatchdogNotifications = {
  async prepare(userId: string) {
    if (Platform.OS !== 'ios' || !isIOSWatchdogEnabled()) throw new Error('Watchdog iOS disattivato.');
    if (AppState.currentState !== 'active') throw new Error('Apri SafeMeLink prima di autorizzare le notifiche.');
    if (!await SafetyNotificationPreferenceStorage.get(userId)) throw new Error('Attiva gli avvisi di sicurezza prima di avviare la sessione.');
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) throw new Error('Abilita le notifiche nelle impostazioni iOS prima di avviare la sessione.');
  },
  async cancel(s: IOSWatchdogSession) {
    if (Platform.OS !== 'ios' || !isIOSWatchdogEnabled()) return;
    await Notifications.cancelScheduledNotificationAsync(identifier(s));
  },
  async reconcile(previous: IOSWatchdogSession | undefined, current: IOSWatchdogSession) {
    if (Platform.OS !== 'ios' || !isIOSWatchdogEnabled()) return;
    if (previous && (previous.id !== current.id || previous.generation !== current.generation || !isWatchdogActive(current))) {
      await this.cancel(previous);
    }
    if (!isWatchdogActive(current) || Date.parse(current.next_check_at) <= Date.now()) return;
    if (!await SafetyNotificationPreferenceStorage.get(current.user_id) || !(await Notifications.getPermissionsAsync()).granted) {
      throw new Error('Avviso locale non autorizzato; stato server da verificare.');
    }
    // Stable identifier replaces a pending prompt; local delivery is only UX.
    await Notifications.cancelScheduledNotificationAsync(identifier(current));
    await Notifications.scheduleNotificationAsync({
      identifier: identifier(current),
      content: { title: current.mode === 'CHECKPOINT' ? 'Checkpoint' : 'Torno a casa',
        body: 'Stai bene? Apri SafeMeLink per verificare e confermare lo stato server.', sound: 'default',
        data: { type: 'safety_check', watchdogSessionId: current.id, generation: current.generation } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(current.next_check_at) },
    });
  },
};

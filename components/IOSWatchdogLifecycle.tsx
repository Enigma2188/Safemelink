import { useEffect, useRef } from 'react';
import { AppState, Alert } from 'react-native';
import * as Notifications from 'expo-notifications';
import { useRootNavigationState, useRouter, type Href } from 'expo-router';
import { useAuth } from '@/backend/auth/AuthProvider';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';
import { parseWatchdogNotification } from '@/services/IOSWatchdogContract';
import { IOSWatchdogRuntime } from '@/services/IOSWatchdogRuntime';

// Mounted only behind the literal OFF iOS gate; no Android listener is installed.
export function IOSWatchdogLifecycle() {
  const { session, isInitializing } = useAuth();
  const router = useRouter();
  const navigation = useRootNavigationState();
  const consumed = useRef(new Set<string>());
  useEffect(() => {
    if (!isIOSWatchdogEnabled() || isInitializing || !session?.user.id || !navigation?.key) return;
    const userId = session.user.id;
    const consumedResponses = consumed.current;
    let current = true;
    let noticeShown = false;
    const warn = () => {
      if (!current || noticeShown) return;
      noticeShown = true;
      Alert.alert('Verifica di sicurezza', 'Stato server non confermato. Apri SafeMeLink e riprova; nessuna sessione è stata annullata.');
    };
    const recover = () => {
      void IOSWatchdogRuntime.recover(userId).catch(warn);
    };
    const open = async (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data;
      if (!parseWatchdogNotification(data)) return;
      const id = `${userId}:${response.notification.request.identifier}:${response.actionIdentifier}`;
      if (consumedResponses.has(id)) return;
      consumedResponses.add(id);
      try {
        await IOSWatchdogRuntime.openNotification(userId, data);
        if (!current) return;
        router.push('/' as Href);
        await Notifications.clearLastNotificationResponseAsync();
      } catch {
        consumedResponses.delete(id);
        warn();
      }
    };
    const response = Notifications.addNotificationResponseReceivedListener((r) => { void open(r); });
    const received = Notifications.addNotificationReceivedListener((n) => {
      if (parseWatchdogNotification(n.request.content.data)) recover();
    });
    const appState = AppState.addEventListener('change', (state) => { if (state === 'active') recover(); });
    void Notifications.getLastNotificationResponseAsync().then((r) => { if (current && r) void open(r); }).catch(warn);
    recover();
    return () => { current = false; consumedResponses.clear(); response.remove(); received.remove(); appState.remove(); };
  }, [session?.user.id, isInitializing, navigation?.key, router]);
  return null;
}

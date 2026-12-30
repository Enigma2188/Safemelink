import { useEffect, useRef } from 'react';
import * as Notifications from 'expo-notifications';
import { Alert, AppState, Linking, Platform } from 'react-native';

import { useAuth } from '@/backend/auth/AuthProvider';
import {
  NotificationPermissionError,
  PushNotificationService,
} from '@/services/PushNotificationService';

let registration:{owner:string;state:string}|undefined;
export function iosPushStatus(owner:string) {
  return registration?.owner===owner?registration.state:'non verificata in questa sessione';
}

let retryIOS:{owner:string;run:()=>Promise<void>}|undefined;
export async function retryIOSPush(owner:string) {
  const request=retryIOS;
  if(!owner || Platform.OS!=='ios' || AppState.currentState!=='active' || request?.owner!==owner)
    return 'Apri l’app con una connessione attiva e riprova.';
  await request.run();
  return retryIOS===request ? iosPushStatus(owner) : 'Sessione cambiata. Ripeti il controllo.';
}

const MAX_AUTOMATIC_RETRY_ATTEMPTS = 5;

export function PushTokenRegistrar() {
  const { isOffline, session } = useAuth();
  const permissionAlertShownForUser = useRef(new Set<string>());
  const channelAlertShown = useRef(false);

  useEffect(() => {
    const userId = session?.user.id;

    if (!userId || isOffline) {
      return;
    }

    let isCurrent = true;
    const report=(state:string)=>{
      if(isCurrent && Platform.OS==='ios')registration={owner:userId,state};
    };
    let retryAttempt = 0;
    let registering = false;
    let refreshPending = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const clearRetry = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const scheduleRetry = () => {
      if (!isCurrent || retryTimer) {
        return;
      }

      if (retryAttempt >= MAX_AUTOMATIC_RETRY_ATTEMPTS) {
        console.warn('[SafeMeLink Push] Tentativi automatici sospesi.', {
          retryAttempt,
        });
        return;
      }

      const delayMs = Math.min(60_000, 5_000 * 2 ** retryAttempt);
      retryAttempt += 1;
      console.warn('[SafeMeLink Push] Nuovo tentativo registrazione programmato.', {
        retryAttempt,
        delayMs,
      });
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void registerDevice('retry');
      }, delayMs);
    };

    const registerDevice = async (reason: 'login' | 'foreground' | 'token_changed' | 'retry' | 'manual') => {
      if (!isCurrent) return;
      if (Platform.OS === 'ios' && registering) {
        if (reason === 'token_changed') refreshPending = true;
        return;
      }
      registering = true;
      report('in corso');
      clearRetry();
      if (reason !== 'retry') {
        retryAttempt = 0;
      }
      console.log('[SafeMeLink Push] Avvio registrazione dispositivo.', {
        reason,
      });

      try {
        const token = await PushNotificationService.registerDeviceForUser(userId);

        if (!isCurrent) {
          return;
        }

        report(token && !refreshPending ? 'confermata in questa sessione' : 'da verificare');
        if (token) {
          if (!refreshPending) retryAttempt = 0;
          void PushNotificationService.isSOSChannelSilenced().then((silenced) => {
            if (!isCurrent || !silenced || channelAlertShown.current) return;
            channelAlertShown.current = true;
            Alert.alert('Avvisi SOS silenziati',
              'Il canale SOS non ha un avviso sonoro attivo. Puoi verificarlo nelle impostazioni Android. Non disturbare e modalità silenziosa restano rispettati.', [
                { text: 'Non ora', style: 'cancel' },
                { text: 'Apri impostazioni', onPress: () => {
                  void PushNotificationService.openSOSChannelSettings().catch(() => console.warn('[SafeMeLink Push] Apertura impostazioni non riuscita.'));
                } },
              ]);
          }).catch(() => console.warn('[SafeMeLink Push] Stato canale non verificabile.'));
          console.log('[SafeMeLink Push] Registrazione dispositivo verificata.', {
            reason,
          });
        } else {
          console.warn('[SafeMeLink Push] Registrazione senza token, nuovo tentativo necessario.', {
            reason,
          });
          scheduleRetry();
        }
      } catch (error: unknown) {
        if (!isCurrent) {
          return;
        }

        report('non confermata · verifica rete e notifiche');
        if (error instanceof NotificationPermissionError) {
          if (!permissionAlertShownForUser.current.has(userId)) {
            permissionAlertShownForUser.current.add(userId);
            Alert.alert(
              'Notifiche non autorizzate',
              error.message,
              [
                { text: 'Non ora', style: 'cancel' },
                {
                  text: 'Apri impostazioni',
                  onPress: () => {
                    void Linking.openSettings().catch((settingsError: unknown) => {
                      console.warn(
                        '[SafeMeLink Push] Apertura impostazioni non riuscita.',
                        {
                          category:
                            settingsError instanceof Error ? settingsError.name : 'unknown',
                        },
                      );
                    });
                  },
                },
              ],
            );
          }
        } else {
          scheduleRetry();
        }

        console.warn('[SafeMeLink Push] Registrazione Expo Push non riuscita.', {
          reason,
          category: error instanceof Error ? error.name : 'unknown',
        });
      } finally {
        registering = false;
        // A change during the previous upsert must survive request deduplication.
        if (isCurrent && refreshPending) {
          refreshPending = false;
          if (!retryTimer) scheduleRetry();
        }
      }
    };

    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        permissionAlertShownForUser.current.delete(userId);
        void registerDevice('foreground');
      }
    });
    const pushTokenSubscription = Notifications.addPushTokenListener(() => {
      console.log('[SafeMeLink Push] Token nativo modificato, sincronizzazione richiesta.', {
        reason: 'token_changed',
      });
      void registerDevice('token_changed');
    });

    const manual={owner:userId,run:()=>registerDevice('manual')};
    if(Platform.OS==='ios')retryIOS=manual;
    void registerDevice('login');

    return () => {
      isCurrent = false;
      if(retryIOS===manual){retryIOS=undefined;registration=undefined;}
      clearRetry();
      appStateSubscription.remove();
      pushTokenSubscription.remove();
    };
  }, [isOffline, session?.user.id]);

  return null;
}

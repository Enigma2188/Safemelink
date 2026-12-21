import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export function lockStatus(p: Notifications.NotificationPermissionsStatus) {
  if (p.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL)
    return 'Autorizzazione provvisoria: verifica gli avvisi nelle impostazioni iPhone.';
  if (!p.granted) return 'Notifiche non autorizzate.';
  const label = (v?: boolean | null) => v === true ? 'sì' : v === false ? 'no' : 'da verificare';
  return 'Schermata di blocco: '+label(p.ios?.allowsDisplayOnLockScreen)+
    ' · Suono: '+label(p.ios?.allowsSound)+' · Avvisi: '+label(p.ios?.allowsAlert);
}

export async function scheduleLockProbe() {
  if (Platform.OS !== 'ios') throw Error('Solo iPhone');
  const p = await Notifications.getPermissionsAsync();
  if (!p.granted || p.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ||
    p.ios?.allowsDisplayOnLockScreen === false)
    return lockStatus(p)+' Apri Impostazioni → Notifiche → SafeMeLink e abilita Schermata di blocco.';
  await Notifications.scheduleNotificationAsync({
    identifier:'sml-ios-lock-probe',
    content:{title:'SafeMeLink · Prova locale', body:'Test della schermata di blocco. Nessun SOS inviato.',
      sound:'default',data:{type:'safety_check_test'}},
    trigger:{type:Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,seconds:15,repeats:false},
  });
  return 'Blocca ora l’iPhone. Avviso locale previsto tra 15 secondi. '+lockStatus(p);
}

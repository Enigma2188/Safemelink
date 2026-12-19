import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { SafetyNotificationPreferenceStorage } from '@/storage/SafetyNotificationPreferenceStorage';

export type CheckKind = 'checkpoint' | 'goHome';
export type Check = { owner: string; kind: CheckKind; due: number; id: string };
const key = 'safemelink.ios.local-check.v1';
let tail = Promise.resolve();
function serial<T>(work: () => Promise<T>) {
  const operation = tail.then(work);
  tail = operation.then(() => undefined, () => undefined);
  return operation;
}
async function read(): Promise<Check | null> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  const item = JSON.parse(raw);
  if (!item || typeof item.owner !== 'string' || typeof item.id !== 'string' ||
      !/^sml-local-\d+-\d+$/.test(item.id) || !Number.isSafeInteger(item.due) ||
      !['checkpoint','goHome'].includes(item.kind)) throw new Error('Dati del promemoria non validi.');
  return item;
}
async function clear(item: Check) {
  await Notifications.cancelScheduledNotificationAsync(item.id);
  await Notifications.dismissNotificationAsync(item.id).catch(() => undefined);
  await AsyncStorage.removeItem(key);
}
export const IOSLocalCheck = {
  inspect(owner: string) {
    return serial(async () => {
      const item = await read();
      if (!item || item.owner !== owner) return null;
      const pending =
        (await Notifications.getAllScheduledNotificationsAsync()).some(n => n.identifier === item.id);
      const allowed = await Notifications.getPermissionsAsync();
      return { ...item, scheduled: item.due > Date.now() && pending && allowed.granted && allowed.ios?.allowsAlert !== false };
    });
  },
  cancel(owner: string, id?: string) {
    return serial(async () => {
      const item = await read();
      if (item?.owner === owner && (!id || id === item.id)) await clear(item);
    });
  },
  start(owner: string, kind: CheckKind, minutes: number, valid: () => boolean) {
    return serial(async () => {
      if (!owner || !Number.isInteger(minutes) || minutes < 1 || minutes > 720 || !valid()) throw new Error('invalid');
      if (!(await SafetyNotificationPreferenceStorage.get(owner))) throw new Error('preference');
      const current = await read();
      if (current?.owner === owner) throw new Error('duplicate');
      if (current) await clear(current);
      const p = await Notifications.getPermissionsAsync();
      const permission = !p.granted && p.canAskAgain ? await Notifications.requestPermissionsAsync() : p;
      if (!permission.granted || permission.ios?.allowsAlert === false) throw new Error('permission');
      if (!valid()) throw new Error('cancelled');
      const due = Date.now() + minutes * 60000;
      const id = 'sml-local-' + due + '-' + Math.floor(Math.random()*1e9);
      const item = {owner,kind,due,id};
      await AsyncStorage.setItem(key, JSON.stringify(item));
      try {
        await Notifications.scheduleNotificationAsync({
          identifier:id,
          content:{title:'SafeMeLink',body:'Stai bene? Apri l’app per confermare. Nessun SOS automatico.',
            sound:'default',data:{type:'safety_check', localReminder:true}},
          trigger:{type:Notifications.SchedulableTriggerInputTypes.DATE,date:new Date(due)},
        });
        if (!(await Notifications.getAllScheduledNotificationsAsync()).some(n => n.identifier === id) || !valid())
          throw new Error('unconfirmed');
        return item;
      } catch (error) {
        await clear(item);
        throw error;
      }
    });
  },
};

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { SafetyNotificationPreferenceStorage } from '@/storage/SafetyNotificationPreferenceStorage';
import type { GoHomeTransportMode } from '@/storage/GoHomeStorage';

export type CheckKind = 'checkpoint' | 'goHome';
type Options = { followUp?: boolean; travel?: GoHomeTransportMode };
export type Check = Options & { owner: string; kind: CheckKind; due: number; id: string };
type RecordOnDisk = Check & { cleanup?: string };
export const followUpDelay = 120000;
const key = 'safemelink.ios.local-check.v1';
const validId = (id: unknown): id is string => typeof id === 'string' && /^sml-local-\d+-\d+$/.test(id);
const second = (id: string) => id+'-again';
const listeners = new Set<() => void>();
let tail = Promise.resolve();
function serial<T>(work: () => Promise<T>) {
  const operation = tail.then(work);
  tail = operation.then(() => undefined, () => undefined);
  return operation;
}
async function read(): Promise<RecordOnDisk | null> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return null;
  const item: RecordOnDisk = JSON.parse(raw);
  if (!item || typeof item.owner !== 'string' || !item.owner || !validId(item.id) ||
      !Number.isSafeInteger(item.due) || item.due<1 || !['checkpoint','goHome'].includes(item.kind) ||
      (item.cleanup!==undefined && (!validId(item.cleanup) || item.id===item.cleanup)) ||
      (item.followUp!==undefined && typeof item.followUp!=='boolean') ||
      (item.travel!==undefined && !['walking','cycling','driving'].includes(item.travel)))
    throw Error('Dati del promemoria non validi.');
  return item;
}
const write = (value:RecordOnDisk) => AsyncStorage.setItem(key,JSON.stringify(value));
async function unschedule(id:string) {
  // Always clear both IDs, including if interrupted after scheduling just one.
  await Promise.all([id,second(id)].map(async identifier => {
    await Notifications.cancelScheduledNotificationAsync(identifier);
    await Notifications.dismissNotificationAsync(identifier).catch(()=>undefined);
  }));
}
async function settle(item:RecordOnDisk): Promise<Check> {
  if (!item.cleanup) return item;
  const {cleanup,...current}=item;
  await unschedule(cleanup);
  await write(current);
  return current;
}
async function clear(item:RecordOnDisk) {
  await unschedule(item.id);
  if (item.cleanup) await unschedule(item.cleanup);
  await AsyncStorage.removeItem(key);
  listeners.forEach(f=>f());
}
async function permitted(owner:string, valid:()=>boolean) {
  if (!valid()) throw Error('cancelled');
  if (!await SafetyNotificationPreferenceStorage.get(owner)) throw Error('preference');
  const p = await Notifications.getPermissionsAsync();
  if (!valid()) throw Error('cancelled');
  const permission = !p.granted && p.canAskAgain ? await Notifications.requestPermissionsAsync() : p;
  if (!permission.granted || permission.ios?.allowsAlert === false ||
      (permission.ios && permission.ios.status === Notifications.IosAuthorizationStatus.PROVISIONAL))
    throw Error('permission');
  if (!valid()) throw Error('cancelled');
}
function makeCheck(owner:string,kind:CheckKind,due:number,options:Options): Check {
  return {owner,kind,due,id:'sml-local-'+due+'-'+Math.floor(Math.random()*1e9),
    followUp:options.followUp===true,travel:kind==='goHome'?options.travel:undefined};
}
async function schedule(item:Check, valid:()=>boolean) {
  const ids = item.followUp ? [item.id,second(item.id)] : [item.id];
  for (const [index,id] of ids.entries()) {
    if (!valid() || Date.now()>=item.due) throw Error('cancelled');
    await Notifications.scheduleNotificationAsync({
      identifier:id,
      content:{ title:'SafeMeLink',
        body:index?'Secondo avviso. Apri l’app per confermare. Nessun SOS automatico.':
          'Stai bene? Apri l’app per confermare. Nessun SOS automatico.',
        sound:'default',data:{type:'safety_check', localReminder:true}},
      trigger:{type:Notifications.SchedulableTriggerInputTypes.DATE,date:new Date(item.due+index*followUpDelay)},
    });
  }
  const pending=await Notifications.getAllScheduledNotificationsAsync();
  if (!ids.every(id=>pending.some(n=>n.identifier===id)) ||
      !await SafetyNotificationPreferenceStorage.get(item.owner) || !valid() || item.due<=Date.now())
    throw Error('unconfirmed');
}
export function localTap(check:Check,identifier:string,now:number) {
  const time=identifier===check.id ? check.due :
    check.followUp && identifier===second(check.id) ? check.due+followUpDelay : NaN;
  return now>=time && now-time<=15*60000;
}

export const IOSLocalCheck = {
  subscribe(listener:()=>void) {
    listeners.add(listener);
    return ()=>{listeners.delete(listener);};
  },
  inspect(owner: string) {
    return serial(async () => {
      const record = await read();
      if (!record || record.owner !== owner) return null;
      const item=await settle(record);
      const enabled = await SafetyNotificationPreferenceStorage.get(owner);
      const pending=await Notifications.getAllScheduledNotificationsAsync();
      const p=await Notifications.getPermissionsAsync();
      const allows=enabled && p.granted && p.ios?.allowsAlert!==false &&
        (!p.ios || p.ios.status!==Notifications.IosAuthorizationStatus.PROVISIONAL);
      return {...item, scheduled:allows && item.due>Date.now() && pending.some(n=>n.identifier===item.id),
        locked:p.ios?.allowsDisplayOnLockScreen, sound:p.ios?.allowsSound,
        secondScheduled:!!item.followUp && allows && item.due+followUpDelay>Date.now() &&
          pending.some(n=>n.identifier===second(item.id))};
    });
  },
  cancel(owner: string, id?: string) {
    return serial(async () => {
      const item = await read();
      if (!item || item.owner !== owner || (id!==undefined && id!==item.id)) return false;
      await clear(item);
      return true;
    });
  },
  start(owner:string, kind:CheckKind, minutes:number, valid:()=>boolean, options:Options={}) {
    return serial(async () => {
      if (!owner || !['checkpoint','goHome'].includes(kind) || !Number.isInteger(minutes) ||
          minutes<1 || minutes>720) throw Error('invalid');
      const current=await read();
      if (current?.owner===owner) throw Error('duplicate');
      await permitted(owner,valid);
      if (current) await clear(current);
      if (!valid()) throw Error('cancelled');
      const item=makeCheck(owner,kind,Date.now()+minutes*60000,options);
      await write(item);
      try {
        await schedule(item,valid);
        listeners.forEach(f=>f());
        return item;
      } catch (error) {
        await clear(item);
        throw error;
      }
    });
  },
  extend(owner:string,id:string,minutes:number,valid:()=>boolean) {
    return serial(async()=>{
      const record=await read();
      if (!record || record.owner!==owner || record.id!==id || ![5,10,15].includes(minutes)) throw Error('stale');
      const before=await settle(record);
      await permitted(owner,valid);
      const now=Date.now();
      const due=Math.max(now,before.due)+minutes*60000;
      if (due>now+720*60000) throw Error('limit');
      const next=makeCheck(owner,before.kind,due,before);
      // One durable journal. A crash before commit preserves the previous reminder.
      await write({...before,cleanup:next.id});
      try {
        await schedule(next,valid);
      } catch (error) {
        await settle({...before,cleanup:next.id});
        throw error;
      }
      const committed={...next,cleanup:before.id};
      await write(committed);
      listeners.forEach(f=>f());
      return settle(committed);
    });
  },
};

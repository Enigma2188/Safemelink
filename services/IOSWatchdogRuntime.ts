import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { uuid } from 'expo-modules-core';
import { IOSWatchdogRepository } from '@/backend/repositories/IOSWatchdogRepository';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';
import { isSOSOperationUUID } from '@/services/IOSCanonicalSOSContract';
import { IOSCanonicalSOSService } from '@/services/IOSCanonicalSOSService';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import { IOSWatchdogNotifications } from '@/services/IOSWatchdogNotifications';
import { IOSAccountSafetyBarrier } from '@/services/IOSAccountSafetyBarrier';
import { parseWatchdogSession, parseWatchdogNotification, validateWatchdogConfig, watchdogPresentation,
  isWatchdogActive, type IOSWatchdogConfig, type IOSWatchdogSession } from '@/services/IOSWatchdogContract';

type Action = { kind: 'confirm' | 'cancel'; generation: number };
type Pending = { requestId: string; config: IOSWatchdogConfig; session?: IOSWatchdogSession; action?: Action };
export type IOSWatchdogSnapshot = {
  session: IOSWatchdogSession; presentation: ReturnType<typeof watchdogPresentation>;
  actionUnconfirmed: boolean; notificationUnavailable: boolean;
  sosActive: boolean | null;
  actionRejected: boolean;
};
const key = (userId: string) => `safemelink:ios:watchdog-v2:${userId}`;
const queues = new Map<string, Promise<unknown>>();
function ordered<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(userId) ?? Promise.resolve();
  const result = previous.then(action, action);
  const settled = result.then(() => undefined, () => undefined);
  queues.set(userId, settled);
  void settled.then(() => { if (queues.get(userId) === settled) queues.delete(userId); });
  return result;
}
async function owner(userId: string) {
  if (Platform.OS !== 'ios' || !isIOSWatchdogEnabled()) throw new Error('Watchdog iOS disattivato.');
  if ((await getSOSSessionWithTimeout())?.user.id !== userId) throw new Error('Account watchdog cambiato.');
}
async function bounded<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Esito watchdog incerto: riconcilia il server.')); }, 15_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
async function read(userId: string): Promise<Pending | null> {
  const raw = await AsyncStorage.getItem(key(userId));
  if (!raw) return null;
  const p = JSON.parse(raw) as Pending;
  // Older durable requests used one interval; preserve that exact meaning.
  p.config.repeatIntervalMinutes ??= p.config.durationMinutes;
  if (!isSOSOperationUUID(p.requestId)) throw new Error('Identita watchdog locale non valida.');
  validateWatchdogConfig(p.config);
  if (p.config.mode==='SOS_COUNTDOWN' && !p.session) throw new Error('Recuperare il countdown dal server.');
  if (p.session) parseWatchdogSession(p.session, userId);
  if (p.action && (!['confirm', 'cancel'].includes(p.action.kind) || !Number.isInteger(p.action.generation) || p.action.generation < 1)) {
    throw new Error('Azione watchdog locale non valida.');
  }
  return p;
}
async function save(userId: string, p: Pending) {
  await owner(userId);
  await AsyncStorage.setItem(key(userId), JSON.stringify(p));
}
function actionCompleted(s: IOSWatchdogSession, action: Action) {
  return action.kind === 'cancel' ? s.state === 'CANCELLED'
    : s.generation > action.generation || s.state === 'COMPLETE';
}
async function retain(userId: string, pending: Pending, session: IOSWatchdogSession): Promise<IOSWatchdogSnapshot> {
  await owner(userId);
  if (session.request_id !== pending.requestId || session.mode !== pending.config.mode ||
    session.duration_minutes !== pending.config.durationMinutes || session.repeat_total !== pending.config.repeatTotal ||
    session.repeat_interval_minutes !== pending.config.repeatIntervalMinutes) {
    throw new Error('Identita/configurazione watchdog server discordante.');
  }
  const completed = pending.action ? actionCompleted(session, pending.action) : false;
  const rejected = Boolean(pending.action && !completed &&
    (!isWatchdogActive(session) || session.generation > pending.action.generation));
  const action = pending.action && !completed && !rejected ? pending.action : undefined;
  await save(userId, { ...pending, session, action });
  let notificationUnavailable = false;
  try {
    await IOSWatchdogNotifications.reconcile(pending.session, session);
  } catch { notificationUnavailable = true; } // Return a visible degraded state, not a false full-protection claim.
  await owner(userId);
  let sosActive: boolean | null = null;
  if (session.state === 'ESCALATED' || session.state === 'ABSORBED') {
    sosActive = (await IOSCanonicalSOSService.adoptWatchdog(userId, session.operation_id)) !== null;
    await owner(userId);
  }
  return { session, presentation: watchdogPresentation(session), actionUnconfirmed: Boolean(action), actionRejected: rejected, notificationUnavailable, sosActive };
}
async function recover(userId: string): Promise<IOSWatchdogSnapshot | null> {
  await owner(userId);
  const pending = await read(userId);
  if (pending && (!pending.session || isWatchdogActive(pending.session) || pending.action)) {
    // A lost start response reuses the durable request. No new generation/UUID.
    const session = pending.session
      ? await bounded((signal) => IOSWatchdogRepository.get(userId, pending.session!.id, signal))
      : await bounded((signal) => IOSWatchdogRepository.start(userId, pending.requestId, pending.config, signal));
    if (!session) throw new Error('Sessione watchdog non riconciliata.');
    return retain(userId, pending, session);
  }
  const session = await bounded((signal) => IOSWatchdogRepository.discover(userId, signal));
  if (!session) {
    if (pending) throw new Error('Storico watchdog non confermato dal server.');
    return null;
  }
  return retain(userId, { requestId: session.request_id,
    config: { mode: session.mode, durationMinutes: session.duration_minutes, repeatIntervalMinutes: session.repeat_interval_minutes, repeatTotal: session.repeat_total } }, session);
}
function start(userId: string, config: IOSWatchdogConfig) {
  return ordered(userId, async () => {
    IOSAccountSafetyBarrier.assertLaunchAllowed(userId);
    await owner(userId);
    validateWatchdogConfig(config);
    // Request OS permission only on this explicit foreground intent, never recovery.
    await bounded(() => IOSWatchdogNotifications.prepare(userId));
    await owner(userId);
    const uncertainStart = await read(userId);
    const previous = await recover(userId);
    if (uncertainStart && !uncertainStart.session && previous) {
      if (uncertainStart.config.mode !== config.mode || uncertainStart.config.durationMinutes !== config.durationMinutes ||
        uncertainStart.config.repeatTotal !== config.repeatTotal || uncertainStart.config.repeatIntervalMinutes !== config.repeatIntervalMinutes) throw new Error('Avvio precedente da riconciliare prima di cambiare configurazione.');
      return previous; // Even a terminal lost-start replay is NOT a new start.
    }
    if (previous && isWatchdogActive(previous.session)) {
      if (previous.session.mode !== config.mode || previous.session.duration_minutes !== config.durationMinutes ||
        previous.session.repeat_total !== config.repeatTotal || previous.session.repeat_interval_minutes !== config.repeatIntervalMinutes || previous.actionUnconfirmed) throw new Error('Sessione preventiva gia presente o azione da riconciliare.');
      return previous;
    }
    if (previous?.actionUnconfirmed || (previous && ['ABSORBED', 'ESCALATED'].includes(previous.session.state) && previous.sosActive !== false)) {
      throw new Error('Sessione consumata da SOS: chiudi e riconcilia prima di un nuovo avvio.');
    }
    const requestId = uuid.v4();
    if (!isSOSOperationUUID(requestId)) throw new Error('UUID sicuro watchdog non disponibile.');
    const pending = { requestId, config };
    await save(userId, pending); // BEFORE server arming; ambiguous errors retain this exact identity.
    IOSAccountSafetyBarrier.assertLaunchAllowed(userId);
    const session = await bounded((signal) => IOSWatchdogRepository.start(userId, requestId, config, signal));
    return retain(userId, pending, session);
  });
}
function transition(userId: string, sessionId: string, generation: number, kind: Action['kind']) {
  return ordered(userId, async () => {
    await owner(userId);
    const pending = await read(userId);
    if (!pending?.session || pending.session.id !== sessionId) throw new Error('Sessione watchdog da recuperare.');
    const current = await bounded((signal) => IOSWatchdogRepository.get(userId, sessionId, signal));
    if (!current) throw new Error('Sessione watchdog non disponibile.');
    if (generation !== current.generation || !isWatchdogActive(current)) return retain(userId, pending, current);
    if(current.mode==='SOS_COUNTDOWN' && kind==='confirm') throw new Error('Countdown non confermabile.');
    // Never let retry of confirmation generation N consume generation N+1.
    const action: Action = { kind, generation };
    const intent = { ...pending, action };
    await save(userId, intent);
    try {
      const session = await bounded((signal) => IOSWatchdogRepository.transition(userId, sessionId, generation, kind, signal));
      return retain(userId, intent, session);
    } catch (error) {
      const current = await bounded((signal) => IOSWatchdogRepository.get(userId, sessionId, signal));
      if (!current) throw error;
      // One READ reconciliation. Unconfirmed intent remains durable; no blind retry.
      return retain(userId, intent, current);
    }
  });
}
export const IOSWatchdogRuntime = {
  startCheckpoint(userId: string, durationMinutes: number, repeatTotal = 1, repeatIntervalMinutes = durationMinutes) {
    return start(userId, { mode: 'CHECKPOINT', durationMinutes, repeatIntervalMinutes, repeatTotal });
  },
  startHomeReturn(userId: string, durationMinutes: number) {
    return start(userId, { mode: 'HOME_RETURN', durationMinutes, repeatIntervalMinutes: durationMinutes, repeatTotal: 1 });
  },
  confirm(userId: string, sessionId: string, generation: number) { return transition(userId, sessionId, generation, 'confirm'); },
  cancel(userId: string, sessionId: string, generation: number) { return transition(userId, sessionId, generation, 'cancel'); },
  recover(userId: string) { return ordered(userId, () => recover(userId)); },
  openNotification(userId: string, data: unknown) {
    return ordered(userId, async () => {
      await owner(userId);
      const payload = parseWatchdogNotification(data);
      if (!payload) throw new Error('Avviso watchdog non valido.');
      // The payload is a hint, NEVER authority. Owner + generation come from RPC.
      // An old push must never replace a durable, unacknowledged start.
      const pending = await read(userId);
      if (pending && !pending.session) throw new Error('Avvio in attesa di verifica. Riapri la protezione.');
      const latest = await recover(userId);
      if (!latest || latest.session.id !== payload.sessionId) {
        throw new Error('Avviso storico diverso dalla sessione corrente.');
      }
      return latest;
    });
  },
};

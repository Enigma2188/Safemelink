import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Linking, Platform } from 'react-native';
import { uuid } from 'expo-modules-core';
import { IOSCanonicalSOSRepository } from '@/backend/repositories/IOSCanonicalSOSRepository';
import { SOSPushService } from '@/backend/functions/SOSPushService';
import { isIOSCanonicalSOSEnabled } from '@/services/IOSCanonicalSOSGate';
import { isSOSOperationUUID, type CanonicalSOSState } from '@/services/IOSCanonicalSOSContract';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import { LocationService, type SOSLocation } from '@/services/LocationService';
import { SOSStorage } from '@/storage/SOSStorage';
import { SOSLiveLocationService } from '@/services/SOSLiveLocationService';
import { VoiceProtectionRuntime } from '@/services/VoiceProtectionRuntime';
import { SOSService, type ActiveSOSEvent, type SOSCompletionResult } from '@/services/SOSService';
import { ContactsService } from '@/services/ContactsService';
import { getPhoneIdentityKey } from '@/services/PhoneIdentity';
import type { SOSLocalDeliveryResult } from '@/services/SOSAlertService';
import { IOSAccountSafetyBarrier } from '@/services/IOSAccountSafetyBarrier';

type Pending = { operationId: string; location: SOSLocation | null; positionPrepared?: true; submitted?: true; canonical?: CanonicalSOSState; origin?: 'watchdog'; closure?: { sosId: string; status: 'closed' | 'cancelled' } };
export class IOSCanonicalSOSInactiveError extends Error {}
const key = (userId: string) => `safemelink:ios:canonical-sos-v2:${userId}`;
const inFlight = new Map<string, Promise<SOSCompletionResult>>();
const composerInFlight = new Set<string>();
const accountQueues = new Map<string, Promise<unknown>>();
function ordered<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const previous = accountQueues.get(userId) ?? Promise.resolve();
  const request = previous.then(action, action);
  const settled = request.then(() => undefined, () => undefined);
  accountQueues.set(userId, settled);
  void settled.then(() => { if (accountQueues.get(userId) === settled) accountQueues.delete(userId); });
  return request;
}
async function assertOwner(userId: string) {
  if (Platform.OS !== 'ios' || !isIOSCanonicalSOSEnabled()) throw new Error('SOS V2 iOS disattivato.');
  if ((await getSOSSessionWithTimeout())?.user.id !== userId) throw new Error('Sessione SOS V2 cambiata.');
}
async function bounded<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([action(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Esito SOS V2 incerto: recuperare la stessa operazione.')); }, 20_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
async function read(userId: string): Promise<Pending | null> {
  const raw = await AsyncStorage.getItem(key(userId));
  if (!raw) return null;
  const pending = JSON.parse(raw) as Pending;
  if (!isSOSOperationUUID(pending.operationId)) throw new Error('Identita SOS V2 locale non valida.');
  return pending;
}
async function save(userId: string, pending: Pending) {
  await assertOwner(userId);
  await AsyncStorage.setItem(key(userId), JSON.stringify(pending));
}
async function complete(userId: string, requestedId?: string): Promise<SOSCompletionResult> {
  await assertOwner(userId);
  let pending = await read(userId);
  if (!pending) {
    // Never manufacture a weak UUID if secure native crypto is unavailable.
    const operationId = requestedId ?? uuid.v4();
    if (!operationId || !isSOSOperationUUID(operationId)) throw new Error('Generatore UUID sicuro SOS V2 non disponibile.');
    const location = await LocationService.getCurrentLocation({ timeoutMs: 12_000, allowLastKnownLocation: true }).catch(() => null);
    pending = { operationId, location, positionPrepared: true };
    await save(userId, pending); // BEFORE the first remote side effect.
  }
  if (!pending.positionPrepared) {
    const location = await LocationService.getCurrentLocation({ timeoutMs: 12_000, allowLastKnownLocation: true }).catch(() => null);
    pending = { ...pending, location, positionPrepared: true };
    await save(userId, pending);
  }
  // Pending identity wins over a fresh ID after an uncertain response.
  await assertOwner(userId);
  pending = { ...pending, submitted: true };
  await save(userId, pending); // Distinguish an armed countdown from a submitted execution.
  const canonical = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, pending!.operationId, pending!.location, signal));
  await assertOwner(userId);
  await save(userId, { ...pending, canonical });
  if (canonical.lifecycle !== 'active' || !canonical.sos) {
    const previous = (await SOSStorage.listEvents(userId)).find((event) => event.remoteSosId === canonical.sos_id);
    if (previous && canonical.status) await SOSStorage.finalizeEvent(userId, previous.id, canonical.status as 'closed' | 'cancelled');
    else if (previous) await SOSStorage.saveEvent(userId, { ...previous, isActive: false, remoteStatus: undefined, location: null, message: null, contactIds: [] });
    await assertOwner(userId);
    await SOSLiveLocationService.stop(userId);
    if (previous?.isActive) VoiceProtectionRuntime.notifySOSClosed(userId);
    // Retain the tombstone: recovery cannot implicitly start another emergency.
    throw new IOSCanonicalSOSInactiveError(canonical.lifecycle === 'missing' ? 'SOS V2 precedente mancante; nessuna nuova emergenza creata.' : 'SOS V2 gia concluso; nessuna nuova emergenza creata.');
  }
  const row = canonical.sos;
  if (pending.closure) throw new Error('Chiusura SOS V2 in riconciliazione; nessun nuovo dispatch o tracking.');
  const existingEvent = (await SOSStorage.listEvents(userId)).find((item) => item.remoteSosId === canonical.sos_id);
  const location: SOSLocation | null = row.latitude !== null && row.longitude !== null
    ? { latitude: row.latitude, longitude: row.longitude, accuracy: row.accuracy, ...(row.location_updated_at ? { observedAt: row.location_updated_at } : {}) } : null;
  const event: ActiveSOSEvent = {
    id: existingEvent?.id ?? canonical.sos_id, remoteSosId: canonical.sos_id, remoteStatus: row.status,
    createdAt: row.created_at, location, message: SOSService.createMessage(location, row.created_at),
    contactIds: existingEvent?.contactIds ?? [], isActive: true, canonicalV2: true,
  };
  await assertOwner(userId);
  const events = await SOSStorage.saveEvent(userId, event);
  await assertOwner(userId);
  // Replayed creations recover delivery through the existing canonical dispatch lease.
  // Reused emergencies never schedule a second dispatch.
  const pushResult = pending.origin !== 'watchdog' && canonical.operation_result === 'created'
    ? await SOSPushService.dispatchCanonical(event, userId, canonical.sos_id)
    : { sosCreated: true, sosId: canonical.sos_id, recipientCount: 0, tokenCount: 0,
      notificationsSent: 0, notificationsFailed: 0, errors: [] };
  await assertOwner(userId);
  await SOSLiveLocationService.start(userId, canonical.sos_id);
  return { event, events, pushResult, localPersistenceFailed: false,
    automaticSmsResult: { status: 'unavailable', reason: 'native_module_unavailable', sentCount: 0, failedCount: 0, skippedCount: 0 },
    localDeliveryResult: { status: 'not_needed', channel: null } };
}
async function finish(userId: string, sosId: string, status: 'closed' | 'cancelled') {
  await assertOwner(userId);
  const pending = await read(userId);
  if (!pending?.submitted || pending.canonical?.sos_id !== sosId) throw new Error('Identita SOS V2 da riconciliare prima della chiusura.');
  await save(userId, { ...pending, closure: { sosId, status } });
  let canonical: CanonicalSOSState;
  try {
    canonical = await bounded((signal) => IOSCanonicalSOSRepository.finish(userId, sosId, status, signal));
  } catch (error) {
    // One bounded replay, never a fresh identity or a blind closure loop.
    const replay = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, pending.operationId, pending.location, signal));
    if (replay.sos_id !== sosId || replay.lifecycle !== 'terminal') throw error;
    canonical = replay;
  }
  if (canonical.sos_id !== sosId) throw new Error('Chiusura SOS V2: identita server inattesa.');
  await assertOwner(userId);
  const confirmed = { ...pending, canonical };
  delete confirmed.closure;
  await save(userId, confirmed);
  // Home preserves finalizeEvent -> tracking stop -> notifySOSClosed after confirmation.
  return canonical;
}
export const IOSCanonicalSOSService = {
  // Explicit new intent only after a fresh server replay proves the previous
  // operation terminal/missing. Never called by retry, recovery or login.
  prepareNewEmergency(userId: string) {
    return ordered(userId, async () => {
    IOSAccountSafetyBarrier.assertLaunchAllowed(userId);
    await assertOwner(userId);
    const pending = await read(userId);
    if (pending?.submitted) {
      const state = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, pending.operationId, pending.location, signal));
      await assertOwner(userId);
      if (state.lifecycle === 'active') return pending.operationId;
    }
    const operationId = uuid.v4();
    if (!operationId || !isSOSOperationUUID(operationId)) throw new Error('Generatore UUID sicuro SOS V2 non disponibile.');
    await save(userId, { operationId, location: null });
    return operationId;
    });
  },
  complete(userId: string, requestedId?: string) {
    const existing = inFlight.get(userId);
    if (existing) return existing;
    const request = ordered(userId, () => {
      IOSAccountSafetyBarrier.assertLaunchAllowed(userId);
      return complete(userId, requestedId);
    }).finally(() => { if (inFlight.get(userId) === request) inFlight.delete(userId); });
    inFlight.set(userId, request);
    return request;
  },
  recover(userId: string) {
    return ordered(userId, async () => {
      await assertOwner(userId);
      // Eligibility must be read in the same queue as new-intent preparation.
      const pending = await read(userId);
      if (!pending?.submitted) return null;
      if (pending.closure) {
        try { await finish(userId, pending.closure.sosId, pending.closure.status); }
        catch (error) {
          const replay = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, pending.operationId, pending.location, signal));
          if (replay.sos_id !== pending.closure.sosId || replay.lifecycle !== 'missing') throw error;
          // Missing is not a confirmed close; complete reconciles stale local tracking.
        }
      }
      try { return await complete(userId); }
      catch (error) { if (error instanceof IOSCanonicalSOSInactiveError) return null; throw error; }
    });
  },
  finish(userId: string, sosId: string, status: 'closed' | 'cancelled') {
    return ordered(userId, () => finish(userId, sosId, status));
  },
  // Only after the owner-authorized watchdog RPC proves ABSORBED/ESCALATED.
  // The watchdog journal already exists; its outbox owns delivery.
  async adoptWatchdog(userId: string, operationId: string) {
    await ordered(userId, async () => {
      await assertOwner(userId);
      const canonical = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, operationId, null, signal));
      if (canonical.outcome !== 'replayed') throw new Error('Journal watchdog V2 non riconciliato.');
      const pending = await read(userId);
      if (pending?.submitted && pending.canonical?.sos_id !== canonical.sos_id) {
        const prior = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, pending.operationId, pending.location, signal));
        if (prior.lifecycle === 'active' && prior.sos_id !== canonical.sos_id) throw new Error('Emergenze V2 discordanti: riconciliazione richiesta.');
      }
      // Keep a manual operation (and any uncertain closure) bound to the same SOS.
      if (pending?.submitted && pending.canonical?.sos_id === canonical.sos_id) return;
      await save(userId, { operationId, location: null, positionPrepared: true, submitted: true, canonical, origin: 'watchdog' });
    });
    return this.recover(userId);
  },
  // Explicit foreground user action ONLY; never called by complete/recover.
  async openTrustedComposer(userId: string, sosId: string): Promise<SOSLocalDeliveryResult> {
    if (composerInFlight.has(userId)) return { status: 'not_needed', channel: null };
    composerInFlight.add(userId);
    try {
      await assertOwner(userId);
      if (AppState.currentState !== 'active') return { status: 'no_channel', channel: null };
      const pending = await read(userId);
      if (!pending?.submitted || pending.canonical?.sos_id !== sosId) throw new Error('SOS canonico non riconciliato.');
      const canonical = await bounded((signal) => IOSCanonicalSOSRepository.create(userId, pending.operationId, pending.location, signal));
      if (canonical.outcome !== 'replayed' || canonical.sos_id !== sosId || canonical.lifecycle !== 'active' || !canonical.sos) {
        return { status: 'no_channel', channel: null };
      }
      const row = canonical.sos;
      const location: SOSLocation | null = row.latitude !== null && row.longitude !== null
        ? { latitude: row.latitude, longitude: row.longitude, accuracy: row.accuracy } : null;
      const contacts = await bounded(() => ContactsService.list(userId));
      await assertOwner(userId);
      const phones = contacts.slice().sort((a, b) => a.priority - b.priority)
        .map((contact) => getPhoneIdentityKey(contact.phone, contact.phoneE164)).filter((phone): phone is string => Boolean(phone));
      const phone = phones[0] ?? '';
      const url = `sms:${phone}&body=${encodeURIComponent(SOSService.createMessage(location, row.created_at))}`;
      if (AppState.currentState !== 'active' || !await bounded(() => Linking.canOpenURL(url))) {
        return { status: 'no_channel', channel: null };
      }
      await assertOwner(userId);
      if (AppState.currentState !== 'active') return { status: 'no_channel', channel: null };
      await bounded(() => Linking.openURL(url));
      return { status: 'sms_opened', channel: 'sms' }; // Opened does not mean sent/delivered.
    } catch {
      return { status: 'technical_error', channel: null }; // No sensitive native error logs.
    } finally { composerInFlight.delete(userId); }
  },
};

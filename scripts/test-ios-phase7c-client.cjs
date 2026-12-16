const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(path, mocks, extra = {}) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (name) => {
    if (!(name in mocks)) throw Error(`Unexpected import: ${name}`);
    return mocks[name];
  }, setTimeout, clearTimeout, AbortController, ...extra });
  return module.exports;
}
const owner = '10000000-0000-4000-8000-000000000001';
const op = '10000000-0000-4000-8000-000000000002';
const sosId = '10000000-0000-4000-8000-000000000003';
const nextOp = '10000000-0000-4000-8000-000000000004';
const contract = load('services/IOSCanonicalSOSContract.ts', {});
const barrier = load('services/IOSAccountSafetyBarrier.ts', {}).IOSAccountSafetyBarrier;
const row = { id: sosId, user_id: owner, status: 'accepted', created_at: '2026-01-01T00:00:00Z', latitude: null, longitude: null, accuracy: null };
const active = { outcome: 'created', operation_result: 'created', sos_id: sosId, status: 'accepted', lifecycle: 'active', sos: row };
assert.equal(contract.parseCanonicalSOS(active, owner).status, 'accepted');
assert.throws(() => contract.parseCanonicalSOS({ ...active, sos: { ...row, user_id: 'outsider' } }, owner));
assert.throws(() => contract.parseCanonicalSOS({ ...active, status: 'open' }, owner));
assert.throws(() => contract.parseCanonicalSOS({ ...active, outcome: 'reused_active' }, owner));
assert.throws(() => contract.parseCanonicalSOS({}, owner));
assert.throws(() => contract.parseCanonicalSOS({ ...active, sos: { ...row, latitude: 91, longitude: 0 } }, owner));
assert.throws(() => contract.parseCanonicalSOS({ ...active, sos: { ...row, latitude: 1 } }, owner));
assert.equal(contract.parseCanonicalSOS({ sos_id: sosId, status: 'closed', lifecycle: 'terminal', sos: { ...row, status: 'closed' } }, owner, true).status, 'closed');
for (const OS of ['android', 'ios']) {
  assert.equal(load('services/IOSCanonicalSOSGate.ts', { 'react-native': { Platform: { OS } } }).isIOSCanonicalSOSEnabled(), false);
}
const storage = new Map(); const events = new Map(); const calls = []; const tracking = new Set();
let actor = owner; let failResponse = true; let terminal = false; let missing = false; let reused = false; let dispatch = 0; let failFinish = true;
let commitThenLoseFinish = false; let watchdogReplay = false;
const appState = { currentState: 'active' };
let composerCalls = 0; let canOpen = true; let failOpen = false; let switchAtCapability = false;
const mocks = {
  '@/services/IOSAccountSafetyBarrier': { IOSAccountSafetyBarrier: barrier },
  'expo-modules-core': { uuid: { v4: () => nextOp } },
  '@react-native-async-storage/async-storage': { default: { getItem: async (key) => storage.get(key) ?? null, setItem: async (key, value) => storage.set(key, value) } },
  'react-native': { Platform: { OS: 'ios' }, AppState: appState, Linking: {
    canOpenURL: async () => { if (switchAtCapability) actor = 'other'; return canOpen; },
    openURL: async () => { composerCalls++; if (failOpen) throw Error('cancel/unavailable'); },
  } },
  '@/services/ContactsService': { ContactsService: { list: async () => [{ phone: '+390000000000', phoneE164: '+390000000000', priority: 1 }] } },
  '@/services/PhoneIdentity': { getPhoneIdentityKey: (_, normalized) => normalized },
  '@/services/IOSCanonicalSOSGate': { isIOSCanonicalSOSEnabled: () => true },
  '@/services/IOSCanonicalSOSContract': contract,
  '@/services/SOSSessionTimeout': { getSOSSessionWithTimeout: async () => ({ user: { id: actor } }) },
  '@/services/LocationService': { LocationService: { getCurrentLocation: async () => null } },
  '@/services/SOSService': { SOSService: { createMessage: () => 'SOS' } },
  '@/services/VoiceProtectionRuntime': { VoiceProtectionRuntime: { notifySOSClosed: () => {} } },
  '@/services/SOSLiveLocationService': { SOSLiveLocationService: { start: async (_, id) => tracking.add(id), stop: async () => tracking.clear() } },
  '@/storage/SOSStorage': { SOSStorage: {
    listEvents: async () => [...events.values()],
    saveEvent: async (_, event) => { events.set(event.id, event); return [...events.values()]; },
    finalizeEvent: async (_, id, status) => events.set(id, { ...events.get(id), isActive: false, remoteStatus: status }),
  } },
  '@/backend/functions/SOSPushService': { SOSPushService: { dispatchCanonical: async (_, __, id) => { dispatch++; assert.equal(id, sosId); return { sosCreated: true, sosId: id }; } } },
  '@/backend/repositories/IOSCanonicalSOSRepository': { IOSCanonicalSOSRepository: {
    create: async (_, id) => {
      calls.push(id);
      assert.ok(watchdogReplay || [...storage.values()].some((raw) => JSON.parse(raw).operationId === id), 'identity persisted first');
      if (failResponse) { failResponse = false; throw Error('lost response'); }
      if (missing) return { ...active, outcome: 'replayed', lifecycle: 'missing', status: null, sos: null };
      if (terminal) return { ...active, outcome: 'replayed', lifecycle: 'terminal', status: 'closed', sos: { ...row, status: 'closed' } };
      if (reused) return { ...active, outcome: 'reused_active', operation_result: 'reused_active' };
      return { ...active, outcome: 'replayed' };
    },
    finish: async (_, id) => {
      assert.equal(id, sosId);
      if (commitThenLoseFinish) { terminal = true; throw Error('closure response lost after commit'); }
      if (failFinish) throw Error('closure uncertain');
      terminal = true; return { ...active, lifecycle: 'terminal', status: 'closed', sos: { ...row, status: 'closed' } };
    },
  } },
};
const service = load('services/IOSCanonicalSOSService.ts', mocks, { crypto: { randomUUID: () => nextOp } }).IOSCanonicalSOSService;
(async () => {
  await assert.rejects(service.complete(owner, op), /lost response/);
  const a = service.complete(owner, nextOp); const b = service.complete(owner, nextOp);
  assert.equal(a, b, 'single flight');
  const result = await a;
  assert.deepEqual(calls, [op, op], 'lost response preserves operation');
  assert.equal(result.event.remoteSosId, sosId);
  assert.equal(result.event.remoteStatus, 'accepted');
  assert.equal(result.event.createdAt, row.created_at);
  await service.recover(owner);
  assert.equal(composerCalls, 0, 'recovery never opens composer');
  const dispatchBeforeComposer = dispatch;
  const idBeforeComposer = events.get(sosId).remoteSosId;
  assert.equal((await service.openTrustedComposer(owner, sosId)).status, 'sms_opened');
  assert.equal(dispatch, dispatchBeforeComposer, 'composer independent from dispatch');
  assert.equal(events.get(sosId).remoteSosId, idBeforeComposer);
  const beforeDoubleTap = composerCalls;
  const firstComposer = service.openTrustedComposer(owner, sosId);
  const secondComposer = service.openTrustedComposer(owner, sosId);
  await Promise.all([firstComposer, secondComposer]);
  assert.equal(composerCalls, beforeDoubleTap + 1, 'double tap opens only one composer');
  switchAtCapability = true;
  const beforeAccountSwitch = composerCalls;
  assert.equal((await service.openTrustedComposer(owner, sosId)).status, 'technical_error');
  assert.equal(composerCalls, beforeAccountSwitch, 'account switch prevents stale composer');
  switchAtCapability = false; actor = owner;
  canOpen = false;
  assert.equal((await service.openTrustedComposer(owner, sosId)).status, 'no_channel');
  canOpen = true; failOpen = true;
  assert.equal((await service.openTrustedComposer(owner, sosId)).status, 'technical_error');
  failOpen = false; appState.currentState = 'background';
  assert.equal((await service.openTrustedComposer(owner, sosId)).status, 'no_channel');
  appState.currentState = 'active';
  assert.equal(events.size, 1); assert.equal(tracking.size, 1);
  reused = true;
  const dispatchBeforeReuse = dispatch;
  await service.complete(owner, nextOp);
  assert.equal(dispatch, dispatchBeforeReuse, 'reuse does not dispatch');
  assert.equal(events.size, 1, 'reuse has one local event');
  reused = false;
  await assert.rejects(service.finish(owner, sosId, 'closed'), /uncertain/);
  assert.equal(events.get(sosId).isActive, true, 'no premature cleanup');
  failFinish = false;
  await service.finish(owner, sosId, 'closed');
  const before = dispatch;
  assert.equal(await service.recover(owner), null);
  assert.equal(dispatch, before); assert.equal(tracking.size, 0);
  missing = true;
  assert.equal(await service.recover(owner), null);
  assert.equal(dispatch, before);
  actor = 'other'; await assert.rejects(service.complete(owner, op), /cambiata/);
  actor = owner;
  assert.equal(await service.prepareNewEmergency(owner), nextOp);
  const beforePreparedRecovery = calls.length;
  assert.equal(await service.recover(owner), null);
  assert.equal(calls.length, beforePreparedRecovery, 'prepared unsent countdown never executes on recovery');
  await service.prepareNewEmergency(owner);
  assert.equal(calls.length, beforePreparedRecovery, 'preparing an unsent intent never calls creation RPC');
  terminal = false; missing = false;
  await service.complete(owner);
  commitThenLoseFinish = true;
  const reconciled = await service.finish(owner, sosId, 'closed');
  assert.equal(reconciled.lifecycle, 'terminal', 'lost closure response reconciles committed server state');
  const closureDispatch = dispatch;
  assert.equal(await service.recover(owner), null);
  assert.equal(dispatch, closureDispatch, 'terminal replay never dispatches');
  commitThenLoseFinish = false; terminal = false; storage.clear(); events.clear(); tracking.clear();
  watchdogReplay = true;
  const beforeAdoption = dispatch;
  await service.adoptWatchdog(owner, op);
  assert.equal(dispatch, beforeAdoption, 'watchdog outbox alone owns dispatch');
  assert.equal(events.size, 1); assert.equal(tracking.size, 1);
  await service.adoptWatchdog(owner, op);
  assert.equal(events.size, 1); assert.equal(tracking.size, 1, 'adoption does not create parallel context');
  terminal = true;
  assert.equal(await service.adoptWatchdog(owner, op), null, 'closed absorbed SOS cannot resurrect');
  assert.equal(dispatch, beforeAdoption);
  const beforeConcurrentIntent = calls.length;
  const newIntent = service.prepareNewEmergency(owner);
  const concurrentRecovery = service.recover(owner);
  await newIntent;
  assert.equal(await concurrentRecovery, null, 'concurrent recovery never executes a newly prepared unsent intent');
  assert.equal(calls.length, beforeConcurrentIntent + 1, 'only prior submitted operation is reconciled');
  barrier.begin(owner);
  const beforeLogout = calls.length;
  await assert.rejects(service.complete(owner), /Disconnessione/);
  await assert.rejects(service.prepareNewEmergency(owner), /Disconnessione/);
  assert.equal(calls.length, beforeLogout, 'logout barrier prevents new canonical RPC');
  barrier.end(owner);
  const source = fs.readFileSync('services/SOSService.ts', 'utf8');
  assert.match(source, /if \(isIOSCanonicalSOSEnabled\(\)\)/);
  assert.match(fs.readFileSync('app/(tabs)/index.tsx', 'utf8'), /Platform.OS === 'ios' && eventToFinish.canonicalV2/);
  const repository = fs.readFileSync('backend/repositories/IOSCanonicalSOSRepository.ts', 'utf8');
  assert.equal((repository.match(/setHeader\('Authorization'/g) || []).length, 3, 'RPCs and active-state read pin original owner JWT');
  console.log('PASS: iOS dormant gate, canonical contract, lost response, single-flight, recovery, terminal/missing, closure, account isolation, unsent countdown, explicit composer isolated from dispatch.');
})().catch((error) => { console.error(error); process.exitCode = 1; });

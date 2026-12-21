const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, mocks) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (name) => {
    assert.ok(name in mocks, `Unexpected import ${name}`); return mocks[name];
  }, setTimeout, clearTimeout, AbortController });
  return module.exports;
}
const owner = '10000000-0000-4000-8000-000000000001';
const request = '10000000-0000-4000-8000-000000000002';
const sessionId = '10000000-0000-4000-8000-000000000003';
const operation = '10000000-0000-4000-8000-000000000004';
const canonical = load('services/IOSCanonicalSOSContract.ts', {});
const contract = load('services/IOSWatchdogContract.ts', { '@/services/IOSCanonicalSOSContract': canonical });
const stamp = Date.now();
const session = { id: sessionId, user_id: owner, request_id: request, mode: 'CHECKPOINT', state: 'ACTIVE',
  generation: 1, duration_minutes: 1, repeat_interval_minutes: 1, repeat_total: 2, repeat_completed: 0, operation_id: operation, sos_id: null,
  created_at: new Date(stamp).toISOString(), updated_at: new Date(stamp).toISOString(),
  next_check_at: new Date(stamp + 60_000).toISOString(), confirmation_deadline_at: new Date(stamp + 90_000).toISOString() };
assert.equal(contract.parseWatchdogSession(session, owner).generation, 1);
assert.equal(contract.parseWatchdogSession([session], owner).id, sessionId);
assert.throws(() => contract.parseWatchdogSession([session, session], owner));
assert.throws(() => contract.parseWatchdogSession({ ...session, user_id: 'other' }, owner));
assert.throws(() => contract.parseWatchdogSession({ ...session, confirmation_deadline_at: session.next_check_at }, owner));
assert.throws(() => contract.parseWatchdogSession({ ...session, state: 'ESCALATED' }, owner));
assert.equal(contract.watchdogPresentation(session, stamp), 'waiting');
assert.equal(contract.watchdogPresentation(session, stamp + 61_000), 'confirmation');
assert.equal(contract.watchdogPresentation(session, stamp + 91_000), 'awaiting_server');
assert.equal(session.state, 'ACTIVE', 'clock never changes server state');
assert.equal(contract.parseWatchdogNotification({ type: 'safety_check', watchdogSessionId: sessionId, generation: 1 }).sessionId, sessionId);
assert.equal(contract.parseWatchdogNotification({ type: 'safety_check', watchdogSessionId: 'bad', generation: 1 }), null);
for (const OS of ['android', 'ios']) assert.equal(load('services/IOSWatchdogGate.ts', {
  'react-native': { Platform: { OS } }, '@/services/IOSCanonicalSOSGate': { isIOSCanonicalSOSEnabled: () => true },
}).isIOSWatchdogEnabled(), false);
function fixture() {
  const store = new Map(); const calls = []; let state = null; let actor = owner;
  let loseStart = true; let loseTransition = false; let transitionCommits = true; let permission = true; let notificationFailure = false;
  let adoptedActive = true; let gate = true;
  const service = load('services/IOSWatchdogRuntime.ts', {
    '@/services/IOSAccountSafetyBarrier': { IOSAccountSafetyBarrier: { assertLaunchAllowed() {} } },
    '@react-native-async-storage/async-storage': { default: { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => store.set(k, v) } },
    'react-native': { Platform: { OS: 'ios' } }, 'expo-modules-core': { uuid: { v4: () => request } },
    '@/services/IOSWatchdogGate': { isIOSWatchdogEnabled: () => gate },
    '@/services/IOSCanonicalSOSContract': canonical, '@/services/IOSWatchdogContract': contract,
    '@/services/SOSSessionTimeout': { getSOSSessionWithTimeout: async () => ({ user: { id: actor } }) },
    '@/services/IOSCanonicalSOSService': { IOSCanonicalSOSService: { adoptWatchdog: async (_, op) => {
      assert.equal(op, operation); calls.push('adopt'); return adoptedActive ? { event: { remoteSosId: sessionId } } : null;
    } } },
    '@/services/IOSWatchdogNotifications': { IOSWatchdogNotifications: {
      prepare: async () => { if (!permission) throw Error('permission denied'); },
      reconcile: async () => { if (notificationFailure) throw Error('local notification unavailable'); },
    } },
    '@/backend/repositories/IOSWatchdogRepository': { IOSWatchdogRepository: {
      discover: async () => { calls.push('discover'); return state; },
      get: async (_, id) => { calls.push('get'); if (id) assert.equal(id, sessionId); return state; },
      start: async (_, id, config) => {
        calls.push(id); assert.equal(JSON.parse([...store.values()][0]).requestId, id, 'persist before server side effect');
        if (!state) state = { ...session, request_id: id, mode: config.mode, duration_minutes: config.durationMinutes,
          repeat_interval_minutes: config.repeatIntervalMinutes, repeat_total: config.repeatTotal, confirmation_deadline_at: session.confirmation_deadline_at };
        if (loseStart) { loseStart = false; throw Error('lost start response'); } return state;
      },
      transition: async (_, id, generation, kind) => {
        calls.push(kind); assert.equal(id, sessionId); assert.equal(generation, state.generation);
        if (transitionCommits) state = kind === 'cancel' ? { ...state, state: 'CANCELLED' }
          : { ...state, generation: 2, repeat_completed: 1, state: 'ACTIVE' };
        if (loseTransition) throw Error('lost transition response'); return state;
      },
    } },
  }).IOSWatchdogRuntime;
  return { service, calls, store, set: (values) => {
    if ('actor' in values) actor = values.actor; if ('loseStart' in values) loseStart = values.loseStart;
    if ('loseTransition' in values) loseTransition = values.loseTransition;
    if ('transitionCommits' in values) transitionCommits = values.transitionCommits;
    if ('state' in values) state = values.state; if ('permission' in values) permission = values.permission;
    if ('notificationFailure' in values) notificationFailure = values.notificationFailure;
    if ('adoptedActive' in values) adoptedActive = values.adoptedActive; if ('gate' in values) gate = values.gate;
  } };
}
(async () => {
  const f = fixture();
  await assert.rejects(f.service.startCheckpoint(owner, 1, 2), /lost start/);
  await assert.rejects(f.service.openNotification(owner,{type:'safety_check',watchdogSessionId:sessionId,generation:1}), /attesa/);
  assert.equal(f.calls.filter(c=>c===request).length,1);
  const recovered = await f.service.recover(owner);
  assert.equal(recovered.session.id, sessionId);
  assert.equal(f.calls.filter((c) => c === request).length, 2, 'lost response retries same request');
  const terminalStart = fixture();
  await assert.rejects(terminalStart.service.startCheckpoint(owner, 1, 2), /lost start/);
  terminalStart.set({ state: { ...session, state: 'COMPLETE', repeat_completed: 2 } });
  assert.equal((await terminalStart.service.startCheckpoint(owner, 1, 2)).session.state, 'COMPLETE');
  assert.equal(terminalStart.calls.filter((c) => c === request).length, 2, 'terminal lost-start replay never rearms');
  f.set({ loseTransition: true });
  const confirmed = await f.service.confirm(owner, sessionId, 1);
  assert.equal(confirmed.session.generation, 2); assert.equal(confirmed.actionUnconfirmed, false);
  const fromOldTap = await f.service.openNotification(owner, { type: 'safety_check', watchdogSessionId: sessionId, generation: 1 });
  assert.equal(fromOldTap.session.generation, 2, 'stale notification routes real current generation, never auto-confirms');
  const confirmations = f.calls.filter((c) => c === 'confirm').length;
  await f.service.confirm(owner, sessionId, 1);
  assert.equal(f.calls.filter((c) => c === 'confirm').length, confirmations, 'stale retry cannot consume next generation');
  f.set({ transitionCommits: false });
  const uncertain = await f.service.cancel(owner, sessionId, 2);
  assert.equal(uncertain.session.state, 'ACTIVE'); assert.equal(uncertain.actionUnconfirmed, true, 'STOP not claimed successful');
  assert.equal((await f.service.recover(owner)).actionUnconfirmed, true);
  f.set({ transitionCommits: true });
  assert.equal((await f.service.cancel(owner, sessionId, 2)).session.state, 'CANCELLED');
  f.set({ actor: 'other' }); await assert.rejects(f.service.recover(owner), /Account/);
  const noPermission = fixture(); noPermission.set({ permission: false });
  await assert.rejects(noPermission.service.startHomeReturn(owner, 20), /permission/); assert.equal(noPermission.store.size, 0);
  const double = fixture(); double.set({ loseStart: false });
  await Promise.all([double.service.startCheckpoint(owner, 1, 2), double.service.startCheckpoint(owner, 1, 2)]);
  assert.equal(double.calls.filter((c) => c === request).length, 1, 'double tap arms one session');
  const home = fixture(); home.set({ loseStart: false });
  const h = await home.service.startHomeReturn(owner, 20); assert.equal(h.session.mode, 'HOME_RETURN'); assert.equal(h.session.repeat_total, 1);
  const dual = fixture(); dual.set({ loseStart: false });
  const d = await dual.service.startCheckpoint(owner, 10, 3, 30);
  assert.equal(d.session.duration_minutes, 10); assert.equal(d.session.repeat_interval_minutes, 30);
  dual.store.clear();
  assert.equal((await dual.service.recover(owner)).session.id, sessionId, 'lost storage discovers owned server session');
  const absorbed = fixture(); absorbed.set({ loseStart: false }); await absorbed.service.startCheckpoint(owner, 1, 2);
  absorbed.set({ state: { ...session, state: 'ABSORBED' } });
  const a = await absorbed.service.recover(owner); assert.equal(a.session.state, 'ABSORBED'); assert.equal(a.sosActive, true);
  await assert.rejects(absorbed.service.startCheckpoint(owner, 1, 2), /consumata/);
  assert.equal(absorbed.calls.filter((c) => c === request).length, 1, 'closing/reading never rearms consumed generation');
  absorbed.set({ adoptedActive: false }); assert.equal((await absorbed.service.recover(owner)).sosActive, false);
  absorbed.store.clear();
  assert.equal((await absorbed.service.recover(owner)).session.state, 'ABSORBED', 'lost storage terminal discovery never rearms');
  const degraded = fixture(); degraded.set({ loseStart: false, notificationFailure: true });
  assert.equal((await degraded.service.startCheckpoint(owner, 1)).notificationUnavailable, true);
  degraded.set({ gate: false }); await assert.rejects(degraded.service.recover(owner), /disattivato/);
  let asked = 0; let allowedPreference = true;
  const appState = { currentState: 'active' };
  let permission = { granted: false, canAskAgain: false };
  const scheduled = [];
  const multi = fixture();
  multi.set({state:{...session,state:'CANCELLED'}});
  await multi.service.recover(owner);
  multi.set({state:{...session,id:operation,request_id:sessionId}});
  assert.equal((await multi.service.recover(owner)).session.id,operation);
  let visible = true;
  const notifications = load('services/IOSWatchdogNotifications.ts', {
    'expo-notifications': {
      getAllScheduledNotificationsAsync: async () => visible ? scheduled : [],
      getPermissionsAsync: async () => permission,
      requestPermissionsAsync: async () => { asked++; return { granted: true, canAskAgain: true }; },
      cancelScheduledNotificationAsync: async () => {}, scheduleNotificationAsync: async (value) => scheduled.push(value),
      SchedulableTriggerInputTypes: { DATE: 'date' },
    },
    'react-native': { Platform: { OS: 'ios' }, AppState: appState },
    '@/services/IOSWatchdogGate': { isIOSWatchdogEnabled: () => true },
    '@/services/IOSWatchdogContract': contract,
    '@/storage/SafetyNotificationPreferenceStorage': { SafetyNotificationPreferenceStorage: { get: async () => allowedPreference } },
  }).IOSWatchdogNotifications;
  await assert.rejects(notifications.prepare(owner), /impostazioni/); assert.equal(asked, 0, 'permanent denial is not re-requested');
  permission = { granted: false, canAskAgain: true };
  await notifications.prepare(owner); assert.equal(asked, 1);
  allowedPreference = false; await assert.rejects(notifications.prepare(owner), /avvisi/); assert.equal(asked, 1);
  allowedPreference = true; appState.currentState = 'background'; await assert.rejects(notifications.prepare(owner), /Apri/);
  appState.currentState = 'active'; permission = { granted: true, canAskAgain: true };
  await notifications.reconcile(undefined, session); await notifications.reconcile(session, session);
  assert.equal(scheduled.length,1,'no cancellation gap on repeated recovery');
  visible=false;
  await assert.rejects(notifications.reconcile(session,session), /confermato/);
  visible=true;
  permission={granted:true,ios:{allowsAlert:false}};
  await assert.rejects(notifications.prepare(owner), /impostazioni/);
  await assert.rejects(notifications.reconcile(session,session), /non autorizzato/);
  assert.equal(scheduled[0].identifier, scheduled[1].identifier, 'stable notification identity');
  assert.equal(scheduled[0].content.data.type, 'safety_check');
  permission = { granted: false, canAskAgain: false };
  await assert.rejects(notifications.reconcile(session, session), /non autorizzato/, 'recovery never hides revoked permission');
  load('components/IOSWatchdogLifecycle.tsx', {
    'react': { useRef: () => ({ current: new Set() }), useEffect: (effect) => effect() },
    'react-native': {}, 'expo-notifications': {},
    'expo-router': { useRootNavigationState: () => ({ key: 'root' }), useRouter: () => ({}) },
    '@/backend/auth/AuthProvider': { useAuth: () => ({ session: { user: { id: owner } }, isInitializing: false }) },
    '@/services/IOSWatchdogGate': { isIOSWatchdogEnabled: () => false },
    '@/services/IOSWatchdogContract': contract, '@/services/IOSWatchdogRuntime': {},
  }).IOSWatchdogLifecycle(); // Any Android/dormant native side effect would fail these empty mocks.
  const source = fs.readFileSync('services/IOSWatchdogRuntime.ts', 'utf8');
  assert.doesNotMatch(source, /setInterval|process_safety_watchdog_v2|process_due_safety_watchdogs|console\./);
  const lifecycle = fs.readFileSync('components/IOSWatchdogLifecycle.tsx', 'utf8');
  for (const API of ['addNotificationResponseReceivedListener', 'getLastNotificationResponseAsync', 'clearLastNotificationResponseAsync', 'response.remove()', 'received.remove()', 'appState.remove()']) assert.ok(lifecycle.includes(API));
  assert.ok(lifecycle.includes('!session?.user.id || !navigation?.key'), 'routing waits for auth/navigation');
  console.log('PASS: dormant iOS watchdog, durable start/recovery, generation retry, uncertain STOP, HOME_RETURN, ABSORBED, account isolation, notification degradation; no local escalation.');
})().catch((error) => { console.error(error); process.exitCode = 1; });

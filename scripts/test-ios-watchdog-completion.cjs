const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function load(file, mocks) {
  const module = { exports: {} };
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: (n) => { assert.ok(n in mocks, n); return mocks[n]; }, AbortController, setTimeout, clearTimeout });
  return module.exports;
}
const owner = '10000000-0000-4000-8000-000000000001';
const barrier = load('services/IOSAccountSafetyBarrier.ts', {}).IOSAccountSafetyBarrier;
function fixture() {
  let gate = true, watchdogGate = true, activeSOS = false, failedRead = false, uncertain = false;
  let state = { session: { id: 'session', generation: 2, state: 'ACTIVE' }, actionUnconfirmed: false };
  const calls = [];
  const service = load('services/IOSLogoutSafety.ts', {
    '@/services/IOSCanonicalSOSGate': { isIOSCanonicalSOSEnabled: () => gate },
    '@/services/IOSWatchdogGate': { isIOSWatchdogEnabled: () => watchdogGate },
    '@/services/IOSAccountSafetyBarrier': { IOSAccountSafetyBarrier: barrier },
    '@/services/IOSCanonicalSOSService': { IOSCanonicalSOSService: { recover: async () => { calls.push('canonical recovery'); if (failedRead) throw Error('network'); } } },
    '@/backend/repositories/IOSCanonicalSOSRepository': { IOSCanonicalSOSRepository: { hasActive: async () => { calls.push('active read'); return activeSOS; } } },
    '@/services/IOSWatchdogRuntime': { IOSWatchdogRuntime: {
      recover: async () => { calls.push('discover'); return state; },
      cancel: async (_, id, generation) => { calls.push('cancel'); assert.equal(id, 'session'); assert.equal(generation, 2);
        return uncertain ? { ...state, actionUnconfirmed: true } : { ...state, session: { ...state.session, state: 'CANCELLED' } }; },
    } },
  }).IOSLogoutSafety;
  return { service, calls, set: (v) => {
    if ('gate' in v) gate = v.gate; if ('watchdogGate' in v) watchdogGate = v.watchdogGate;
    if ('activeSOS' in v) activeSOS = v.activeSOS; if ('failedRead' in v) failedRead = v.failedRead;
    if ('uncertain' in v) uncertain = v.uncertain; if ('state' in v) state = v.state;
  } };
}
(async () => {
  const dormant = fixture(); dormant.set({ gate: false }); await dormant.service.prepare(owner); assert.equal(dormant.calls.length, 0);
  const ok = fixture(); await ok.service.prepare(owner); assert.deepEqual(ok.calls, ['canonical recovery', 'discover', 'cancel', 'active read']);
  assert.throws(() => barrier.assertLaunchAllowed(owner)); ok.service.release(owner); barrier.assertLaunchAllowed(owner);
  const uncertain = fixture(); uncertain.set({ uncertain: true }); await assert.rejects(uncertain.service.prepare(owner), /STOP/); assert.equal(uncertain.calls.includes('active read'), false);
  const offline = fixture(); offline.set({ failedRead: true }); await assert.rejects(offline.service.prepare(owner), /network/); assert.equal(offline.calls.includes('cancel'), false);
  const sos = fixture(); sos.set({ activeSOS: true, state: { session: { state: 'ABSORBED' }, actionUnconfirmed: false } });
  await assert.rejects(sos.service.prepare(owner), /SOS ancora attivo/); assert.equal(sos.calls.includes('cancel'), false);
  barrier.assertLaunchAllowed(owner);
  const contract = load('services/IOSWatchdogContract.ts', { '@/services/IOSCanonicalSOSContract': load('services/IOSCanonicalSOSContract.ts', {}) });
  assert.equal(contract.parseWatchdogNotification({ type: 'safety_check_due', sessionId: owner, generation: 1 }).sessionId, owner, 'real server-worker payload supported');
  const home = read('app/(tabs)/index.tsx');
  const original = execFileSync('git', ['show', 'HEAD:app/(tabs)/index.tsx'], { encoding: 'utf8' });
  function initializer(source, name) {
    const ast = ts.createSourceFile('home.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let found; function visit(n) { if (ts.isVariableDeclaration(n) && n.name.getText(ast) === name) found = n.initializer.getText(ast).replace(/\r\n/g, '\n'); ts.forEachChild(n, visit); } visit(ast);
    assert.ok(found, name); return found;
  }
  for (const name of ['startCheckpoint', 'cancelCheckpoint', 'confirmCheckpoint', 'startGoHome', 'cancelGoHome', 'confirmGoHomeArrival']) {
    assert.equal(initializer(home, name), initializer(original, name), `Android ${name} unchanged`);
  }
  assert.match(home, /isIOSWatchdogEnabled\(\) && userId && \(activePanel === 'checkpoint' \|\| activePanel === 'goHome'\)/);
  const panel = read('components/IOSWatchdogPanel.tsx');
  const effects = [];
  const panelOff = load('components/IOSWatchdogPanel.tsx', {
    'react': { useState: (initial) => [initial, () => {}], useRef: (value) => ({ current: value }), useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn) },
    'react/jsx-runtime': { jsx: () => { throw Error('Dormant panel rendered'); }, jsxs: () => { throw Error('Dormant panel rendered'); } },
    'react-native': { StyleSheet: { create: (v) => v } },
    '@/services/IOSWatchdogGate': { isIOSWatchdogEnabled: () => false },
    '@/services/IOSWatchdogRuntime': {}, '@/services/IOSWatchdogContract': contract,
  }).IOSWatchdogPanel;
  assert.equal(panelOff({ userId: owner, mode: 'CHECKPOINT', refreshSOS() {} }), null);
  effects.forEach((effect) => effect()); // Empty native/runtime mocks prove gate OFF has no side effects.
  assert.doesNotMatch(panel, /SafetyExpiration|startSOS|completeSOS|setInterval\(/);
  assert.match(panel, /IOSWatchdogRuntime\.startCheckpoint\(userId, initial, repeat \? total : 1, repeat \? interval : initial\)/);
  assert.match(panel, /IOSWatchdogRuntime\.startHomeReturn\(userId, minutes\)/);
  assert.match(panel, /IOSWatchdogRuntime\.confirm\(userId, snapshot\.session\.id, snapshot\.session\.generation\)/);
  assert.match(panel, /IOSWatchdogRuntime\.cancel\(userId, snapshot\.session\.id, snapshot\.session\.generation\)/);
  const migration = read('supabase/migrations/20261009120000_watchdog_repeat_interval_and_recovery.sql');
  assert.ok(migration.startsWith('begin;')); assert.match(migration, /commit;\s*$/);
  assert.match(migration, /make_interval\(mins => s\.repeat_interval_minutes\)/);
  assert.doesNotMatch(migration, /alter table public\.sos\b|create trigger|cron\.schedule|http_post/);
  console.log('PASS iOS logout: OFF no-op, confirmed STOP, uncertain/offline blocked, SOS prevents logout, intent barrier; dual interval UI and Android handlers unchanged.');
})().catch((e) => { console.error(e); process.exitCode = 1; });

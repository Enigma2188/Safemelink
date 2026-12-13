const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { isolateLocationTimestamps } = require('../plugins/withIndependentLocationTasks.cjs');

function testAndroidConsumer() {
  assert.ok(require('../app.json').expo.plugins.includes('./plugins/withIndependentLocationTasks.cjs'));
  const root = path.dirname(require.resolve('expo-location/package.json'));
  const file = 'android/src/main/java/expo/modules/location/taskConsumers/LocationTaskConsumer.kt';
  const installed = fs.readFileSync(path.join(root, file), 'utf8');
  for (const newline of ['\n', '\r\n']) {
    const source = installed.replace(/\r?\n/g, newline);
    const updated = isolateLocationTimestamps(source);
    assert.equal(isolateLocationTimestamps(updated), updated);
    const [instance, shared] = updated.split('  companion object {');
    assert.ok(shared);
    assert.doesNotMatch(shared, /lastTaskTimestamp|sLastTimestamp/);
    assert.match(instance, /private var lastTaskTimestamp: Long = 0/);
    assert.match(instance, /if \(timestamp > lastTaskTimestamp\)[\s\S]*?data.add\(bundle\)[\s\S]*?lastTaskTimestamp = timestamp/);
    assert.doesNotMatch(updated, /\bsLastTimestamp\b/);
  }
  assert.throws(() => isolateLocationTimestamps('unrecognized source'));
}

async function testProvider() {
  const timers = new Map(), listeners = new Set(), slots = [];
  let cursor, effects, reads = 0, stops = 0, starts = 0, timerId = 0;
  let resolveRead, rejectRead, context;
  const writes = [];
  const auth = {session: null, isInitializing: true, isOffline: false};
  const app = {currentState: 'background', addEventListener(_, fn) {
    listeners.add(fn); return {remove: () => listeners.delete(fn)};
  }};
  const same = (a,b) => a && a.length === b.length && a.every((v,i) => Object.is(v,b[i]));
  const hooks = {
    createContext: () => ({Provider: 'provider'}),
    useRef(initial) {const i = cursor++; return slots[i] ??= {current: initial};},
    useState(initial) {const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], v => {slots[i] = v;}];},
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useEffect(fn, deps) {
      const i = cursor++, old = slots[i];
      if (!same(old?.deps, deps)) effects.push(() => {
        old?.cleanup?.(); slots[i] = {deps, cleanup: fn()};
      });
    },
  };
  const modules = {
    react: hooks, 'react-native': {AppState: app},
    'react/jsx-runtime': {jsx: (_, props) => props},
    '@/backend/auth/AuthProvider': {useAuth: () => auth},
    '@/backend/errors/BackendError': {BackendError: Error},
    '@/backend/repositories/SOSNetworkPresenceRepository': {
      SOSNetworkPresenceTimeoutError: Error, SOSNetworkPresenceRepository: {async updatePreference(value) {writes.push(value); return value;}, getPreference() {
        reads++; return new Promise((ok,fail) => {resolveRead = ok; rejectRead = fail;});
      }},
    },
    '@/storage/SOSNetworkLocationStorage': {SOSNetworkLocationStorage: {clear: async () => {}}},
    '@/services/SOSNetworkPresenceService': {
      SOSNetworkPermissionError: Error, SOSNetworkBackgroundUnavailableError: Error,
      SOSNetworkLocationTimeoutError: Error, SOSNetworkLocationServicesDisabledError: Error,
      SOSNetworkPresenceService: {
        requestPermissions: async () => ({}),
        stopBackgroundUpdates: async () => {stops++;},
        startBackgroundUpdates: async () => {starts++;},
        publishForegroundPresence: async () => true,
        getNotificationPermissionState: async () => ({granted:true}),
      },
    },
  };
  const exports = {};
  const code = fs.readFileSync('components/SOSNetworkPresenceProvider.tsx','utf8');
  vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  }}).outputText, {exports, require: n => {assert.ok(modules[n],n); return modules[n];},
    console: {info(){},warn(){}}, Date,
    setTimeout: fn => {timers.set(++timerId, fn); return timerId;}, clearTimeout: id => timers.delete(id),
  });
  async function render() {
    cursor = 0; effects = [];
    context = exports.SOSNetworkPresenceProvider({}).value; effects.forEach(run => run());
    for (let i=0; i<10; i++) await Promise.resolve();
  }
  await render();
  assert.equal(stops, 0, 'a persisted native registration survives cold initialization');
  auth.isInitializing = false; auth.session = {user:{id:'A'}};
  await render(); await render();
  assert.equal(reads, 1); assert.equal(stops, 0);
  rejectRead(new Error('offline')); await render();
  app.currentState = 'active'; listeners.forEach(fn => fn('active'));
  assert.equal(reads, 2, 'retry transient preference failure on resume');
  resolveRead(true); await render(); await render();
  assert.equal(starts, 1);
  auth.isOffline = true; await render(); await render();
  assert.equal(stops, 0, 'network loss for the same account preserves registration');
  auth.isOffline = false; await render();
  resolveRead(false); await render(); await render();
  assert.ok(stops > 0, 'confirmed OFF is honored');
  await context.setEnabled(true); await render(); await render();
  assert.equal(context.enabled, true);
  await context.setEnabled(false); await render(); await render();
  assert.equal(context.enabled, false);
  assert.equal(context.status, 'off');
  const pausedStarts = starts;
  for (const state of ['background', 'active']) {
    app.currentState = state; listeners.forEach(fn => fn(state)); await render();
  }
  assert.equal(starts, pausedStarts, 'resume cannot override pause');
  assert.deepEqual(writes, [true, false]);
  const before = stops;
  auth.session = {user:{id:'B'}}; await render(); await render();
  assert.ok(stops > before, 'account switch stops the old registration');
  const switched = stops;
  auth.session = null; await render();
  assert.ok(stops > switched, 'logout stops the registration');
  slots.forEach(s => s?.cleanup?.());
  assert.equal(timers.size, 0);
}
module.exports = async function testNetworkPresenceResume() {
  testAndroidConsumer(); await testProvider();
  console.log('PASS per-task Android timestamp filter and account-scoped presence initialization/recovery');
};
if (require.main === module) module.exports().catch(e => {console.error(e); process.exitCode = 1;});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const drain = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(os = 'ios', version = 15) {
  let now = 1_800_000_000_000, timerId = 0, stored = { sosId: 'remote', startedAt: 'synthetic' };
  const timers = new Map(), calls = [], listeners = [];
  const f = { calls, actor: 'A', background: false, permission: 'granted', starts: 0, watches: 0,
    status: { sos_id: 'remote', is_owner: true, sos_status: 'open' }, statusCalls: 0,
    update: async () => 'updated', fix: null, watcher: null };
  const point = () => ({ timestamp: now, coords: { latitude: 1, longitude: 2, accuracy: 10, speed: 2 } });
  const modules = {
    'react-native': { Platform: { OS: os, Version: version }, AppState: { currentState: 'active', addEventListener: (_event, fn) => { listeners.push(fn); return { remove() {} }; } } },
    'expo-location': {
      hasStartedLocationUpdatesAsync: async () => f.background,
      stopLocationUpdatesAsync: async () => { f.background = false; },
      getForegroundPermissionsAsync: async () => { if (f.foregroundError) throw new Error('temporary permission check failure'); return { status: f.foregroundPermission ?? 'granted' }; },
      getBackgroundPermissionsAsync: async () => f.permissionWait ? f.permissionWait.promise : ({ status: f.permission }),
      getCurrentPositionAsync: () => f.fix?.promise ?? Promise.resolve(point()), Accuracy: { High: 4 },
      startLocationUpdatesAsync: async (_name, options) => { f.starts++; f.options = options; if (f.nativeFailure) throw new Error('registration failed'); f.background = true; },
      watchPositionAsync: async (_options, callback) => { f.watches++; f.watcher = callback; return { remove() {} }; },
    },
    'expo-task-manager': { isAvailableAsync: async () => true, defineTask: (_name, run) => { f.task = run; } },
    '@/backend/auth/AuthService': { AuthService: { getSession: async () => ({ user: { id: f.actor } }) } },
    '@/backend/repositories/SOSLifecycleRepository': { SOSLifecycleRepository: { getStatus: async () => {
      f.statusCalls++; if (f.status instanceof Error) throw f.status; return f.status;
    } } },
    '@/backend/repositories/SOSLiveLocationRepository': { SOSLiveLocationRepository: { update: async (id, position, signal) => {
      calls.push({ id, position, signal }); return f.update(signal);
    } } },
    '@/storage/SOSLiveLocationStorage': { SOSLiveLocationStorage: {
      get: async () => stored, save: async (_user, value) => { stored = value; }, clear: async () => { stored = null; },
    } },
  };
  const load = file => {
    const exports = {};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
      { exports, require: name => { assert.ok(modules[name], name); return modules[name]; }, AbortController,
        Date: class extends Date { constructor(value = now) { super(value); } static now() { return now; } },
        setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, due: now + delay }); return id; },
        clearTimeout: id => timers.delete(id), console: { info() {}, warn() {} } });
    return exports;
  };
  modules['@/services/SOSLiveLocationRequest'] = load('services/SOSLiveLocationRequest.ts');
  const live = load('services/SOSLiveLocationService.ts');
  modules['@/services/SOSLiveLocationService'] = live;
  load('services/SOSLiveLocationBackgroundTask.ts');
  const service = live.SOSLiveLocationService;
  f.openReceiver = (recipient, readRow) => {
    modules['@/backend/errors/BackendError'] = load('backend/errors/BackendError.ts');
    modules['@/backend/repositories/ReceivedSOSRepository'] = { ReceivedSOSRepository: {} };
    modules['@/services/SOSLifecycleService'] = { SOSLifecycleService: {} };
    const { ReceivedSOSDetailController } = load('services/ReceivedSOSDetail.ts');
    let latest;
    const controller = new ReceivedSOSDetailController(state => { latest = state; }, {
      now: () => now,
      status: async () => ({ ...f.status, is_owner: false }),
      detail: async id => readRow(id, recipient),
    });
    controller.configure({ userId: recipient, sosId: 'remote' });
    return { controller, get latest() { return latest; } };
  };
  f.readStatus = live.liveTrackingStatus.get;
  f.appState = modules['react-native'].AppState;
  f.service = service;
  f.publish = () => service.publishBackgroundLocation('A', 'remote', point());
  f.foreground = async () => { listeners.forEach(fn => fn('active')); await drain(); };
  f.tick = async ms => {
    now += ms;
    for (let i = 0; i < 20; i++) {
      const due = [...timers].filter(([, t]) => t.due <= now);
      if (!due.length) break;
      for (const [id, t] of due) { timers.delete(id); t.fn(); }
      await drain();
    }
    await drain();
  };
  return f;
}
const tests = [
  ['entry defines the headless GPS task before loading the router', async () => {
    const entry = fs.readFileSync(JSON.parse(fs.readFileSync('package.json', 'utf8')).main, 'utf8');
    const imports = [];
    vm.runInNewContext(ts.transpileModule(entry, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
      { exports: {}, require: name => imports.push(name) });
    assert.ok(imports.includes('./services/SOSLiveLocationBackgroundTask'));
    assert.ok(imports.indexOf('expo-router/entry') > imports.indexOf('./services/SOSLiveLocationBackgroundTask'));
  }],
  ['visible Android location service with while-in-use permission across API versions', async () => {
    for (const api of [26, 28, 29, 30, 31, 33, 34, 35, 36]) {
      const f = fixture('android', api); f.permission = 'denied'; f.status.sos_status = 'accepted';
      await f.service.restore('A', 'remote'); await drain();
      assert.equal(f.starts, 1); assert.equal(f.watches, 0); assert.ok(f.options.foregroundService);
      assert.equal(f.options.deferredUpdatesDistance, 0);
      assert.equal(f.readStatus().mode, 'background');
      f.appState.currentState = 'background';
      await f.tick(20000); assert.equal(await f.publish(), 'updated');
      assert.equal(f.readStatus().lastAckAt, 1_800_000_020_000);
      f.status.sos_status = 'closed'; await f.service.restore('A', 'remote');
      assert.equal(f.background, false); assert.equal(f.readStatus(), null);
      assert.equal(await f.publish(), 'ignored');
    }
  }],
  ['foreground-only fallback stays visible on failure, then upgrades on return', async () => {
    const f = fixture('android', 34); f.permission = 'denied'; f.nativeFailure = true;
    await f.service.start('A', 'remote'); assert.equal(f.readStatus().mode, 'foreground');
    f.nativeFailure = false; await f.foreground(); assert.equal(f.readStatus().mode, 'background');
    for (const api of [24, 25, 34]) {
      const g = fixture('android', api); g.appState.currentState = 'background'; g.permission = 'denied';
      await g.service.start('A', 'remote'); assert.equal(g.starts, 0); assert.equal(g.readStatus().mode, 'foreground');
    }
  }],
  ['denied location has a visible reason and verified restore after granting permission', async () => {
    const f = fixture('android', 33); f.foregroundPermission = 'denied';
    await f.service.start('A', 'remote'); assert.equal(f.readStatus().mode, 'permission');
    assert.equal(f.starts, 0); assert.equal(f.calls.length, 0);
    f.foregroundPermission = 'granted'; await f.foreground(); assert.equal(f.starts, 1);
  }],
  ['GPS observation advances independently of a successful upload', async () => {
    const f = fixture('android', 33); await f.service.start('A', 'remote'); await drain();
    const ack = f.readStatus().lastAckAt; await f.tick(20000);
    f.update = async () => { throw { code: '42501' }; }; await assert.rejects(f.publish());
    assert.ok(f.readStatus().lastFixAt > ack); assert.equal(f.readStatus().lastAckAt, ack);
    assert.ok(f.readStatus().uploadFailed);
    f.update = async () => 'stale'; await f.publish(); assert.equal(f.readStatus().lastAckAt, ack);
    f.update = async () => 'updated'; await f.publish(); assert.ok(f.readStatus().lastAckAt > ack);
    assert.equal(f.readStatus().uploadFailed, false);
  }],
  ['resume repairs a registered Android task silent for over two minutes', async () => {
    const f = fixture('android', 33); await f.service.start('A', 'remote'); await drain();
    await f.tick(125000); await f.foreground(); assert.equal(f.starts, 2);
    await f.foreground(); assert.equal(f.starts, 2);
  }],
  ['inactive result from a foreground-only watch stops the session', async () => {
    const f = fixture('android', 34); f.nativeFailure = true;
    await f.service.start('A', 'remote'); await drain(); await f.tick(20000);
    f.update = async () => 'inactive';
    await f.watcher({ timestamp: 1_800_000_020_000, coords: { latitude: 1, longitude: 2, accuracy: 10, speed: 2 } });
    await drain(); assert.equal(f.readStatus(), null); assert.equal(await f.publish(), 'ignored');
  }],
  ['an old event cannot publish into the current session', async () => {
    const f = fixture(); await f.service.start('A', 'new-id'); await drain(); await f.tick(20000);
    const count = f.calls.length; assert.equal(await f.publish(), 'ignored'); assert.equal(f.calls.length, count);
  }],
  ['accepted SOS: background task publishes successive fixes on a simulated three-kilometre trip', async () => {
    const f = fixture('android', 33); f.permission = 'denied'; f.status.sos_status = 'accepted';
    await f.service.restore('A', 'remote'); await drain();
    f.appState.currentState = 'background';
    const origin = 1_800_000_000_000;
    for (let step = 1; step <= 6; step++) {
      await f.tick(30000);
      await f.task({ data: { locations: [{ timestamp: origin + step * 30000,
        coords: { latitude: 1 + step * 0.0045, longitude: 2, accuracy: 10, speed: 16 } }] } });
    }
    assert.equal(f.calls.length, 7);
    assert.deepEqual(f.calls.map(call => call.position.observedAt),
      Array.from({ length: 7 }, (_, step) => new Date(origin + step * 30000).toISOString()));
    assert.equal(f.calls[6].position.latitude, 1.027);
  }],
  ['sender task to authorized viewer: moving for 3 km, loss of fixes, recovery and closure', async () => {
    const origin = 1_800_000_000_000;
    for (const [platform, api] of [['android', 24], ['android', 34], ['ios', 15]]) {
      const f = fixture(platform, api);
      let storedPoint;
      f.update = async () => { storedPoint = f.calls.at(-1).position; return 'updated'; };
      await f.service.restore('A', 'remote'); await drain();
      assert.equal(f.options.timeInterval, 10_000);
      assert.equal(f.options.deferredUpdatesInterval, 0);
      f.appState.currentState = 'background';
      const readRow = (id, recipient) => {
        if (recipient !== 'viewer' || id !== 'remote') throw { code: '42501' };
        return { sos_id: id, sos_status: f.status.sos_status, latitude: storedPoint.latitude,
          longitude: storedPoint.longitude, accuracy: storedPoint.accuracy, location_updated_at: storedPoint.observedAt };
      };
      const receiver = f.openReceiver('viewer', readRow);
      const outsider = f.openReceiver('other', readRow);
      await drain();
      receiver.controller.openLiveMap();
      assert.equal(outsider.latest.kind, 'denied');
      assert.equal(outsider.latest.selection.position, null);
      const step = async (second, latitude) => f.task({ data: { locations: [{ timestamp: origin + second * 1000,
        coords: { latitude, longitude: 2, accuracy: 10, speed: 15 } }] } });
      for (let second = 10; second <= 200; second += 10) {
        await f.tick(second === 10 ? 10_000 : 5_000);
        const latitude = 1 + second * 0.000135;
        await step(second, latitude);
        await f.tick(5_000);
        assert.equal(receiver.latest.selection.position.latitude, latitude);
        assert.equal(receiver.latest.selection.position.observedAt, new Date(origin + second * 1000).toISOString());
      }
      const last = receiver.latest.selection.position;
      await f.tick(120_000);
      assert.equal(receiver.latest.selection.lastKnown, true);
      assert.equal(receiver.latest.selection.position.observedAt, last.observedAt);
      await step(325, 1.032);
      await f.tick(5_000);
      assert.equal(receiver.latest.selection.position.latitude, 1.032);
      f.status.sos_status = 'closed';
      await f.service.restore('A', 'remote');
      await f.tick(5_000);
      assert.equal(receiver.latest.kind, 'terminal');
      assert.equal(receiver.latest.selection.position, null);
      const count = f.calls.length;
      await step(335, 1.04);
      assert.equal(f.calls.length, count);
    }
  }],
  ['a queued stationary fix followed by movement returns to the moving cadence', async () => {
    const f = fixture(); const gate = deferred();
    f.update = () => gate.promise;
    const first = f.publish(); await drain();
    const fix = (ms, latitude, speed) => ({ timestamp: 1_800_000_000_000 + ms, coords: { latitude, longitude: 2, accuracy: 10, speed } });
    await f.tick(1000);
    await f.service.publishBackgroundLocation('A', 'remote', fix(1000, 1, 0));
    f.update = async () => 'updated'; gate.resolve('updated'); await drain();
    await f.tick(5000);
    await f.service.publishBackgroundLocation('A', 'remote', fix(6000, 1.002, 8));
    await f.tick(5000);
    assert.equal(f.calls.length, 2); assert.equal(f.calls[1].position.latitude, 1.002);
    await first;
  }],
  ['overlapping observations: slow response, then only the newest point at the regular interval', async () => {
    const f = fixture(); const first = deferred(); f.update = () => first.promise;
    const pending = f.publish(); await drain();
    await f.tick(1000); await f.publish(); await f.tick(1000); await f.publish();
    assert.equal(f.calls.length, 1);
    f.update = async () => 'updated'; first.resolve('updated'); await drain();
    await f.tick(7999); assert.equal(f.calls.length, 1);
    await f.tick(1); assert.equal(await pending, 'updated'); assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].position.observedAt, new Date(1_800_000_002_000).toISOString());
  }],
  ['retry uses the latest valid fix, discards late/out-of-order and inaccurate samples', async () => {
    const f = fixture(); let attempt = 0;
    f.update = async () => { if (!attempt++) throw { message: 'Network request failed' }; return 'updated'; };
    const pending = f.publish(); await drain();
    await f.tick(500); await f.publish();
    const fix = (timestamp, accuracy) => ({ timestamp, coords: { latitude: 3, longitude: 2, accuracy, speed: 4 } });
    await f.service.publishBackgroundLocation('A', 'remote', fix(1_800_000_000_100, 10));
    await f.service.publishBackgroundLocation('A', 'remote', fix(1_800_000_000_750, 200));
    await f.tick(500); assert.equal(await pending, 'updated'); assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].position.observedAt, new Date(1_800_000_000_500).toISOString());
  }],
  ['queued fix is discarded on closure or account change before the follow-up', async () => {
    for (const action of ['close', 'switch', 'remote-inactive']) {
      const f = fixture(); const first = deferred(); f.update = () => first.promise;
      const pending = f.publish().catch(() => 'cancelled'); await drain();
      await f.tick(1000); await f.publish();
      first.resolve(action === 'remote-inactive' ? 'inactive' : 'updated'); await drain();
      if (action === 'close') await f.service.stop('A', 'remote');
      if (action === 'switch') f.actor = 'B';
      await f.tick(90000); await pending; assert.equal(f.calls.length, 1);
    }
  }],
  ['a permanent rejection cannot flush a waiting coordinate', async () => {
    const f = fixture(); const first = deferred(); f.update = async () => { await first.promise; throw { code: '42501' }; };
    const pending = f.publish(); await drain();
    await f.tick(1000); await f.publish(); first.resolve();
    await assert.rejects(pending); await f.tick(90000); assert.equal(f.calls.length, 1);
  }],
  ['accuracy-aware cadence on Android and iOS, preserving original observations', async () => {
    for (const [os, version] of [['android', 24], ['android', 33], ['android', 36], ['ios', 15]]) {
      const base = 1_800_000_000_000;
      async function pair(beforeAccuracy, offset, accuracy, speed, interval) {
        const f = fixture(os, version);
        const fix = (timestamp, latitude, radius) => ({ timestamp, coords: { latitude, longitude: 2, accuracy: radius, speed } });
        await f.service.publishBackgroundLocation('A', 'remote', fix(base, 1, beforeAccuracy));
        await f.tick(interval);
        await f.service.publishBackgroundLocation('A', 'remote', fix(base + interval, 1 + offset, accuracy));
        return f.calls;
      }
      assert.equal((await pair(55, 0.0004, 60, null, 20000)).length, 1, 'overlapping uncertainty at rest');
      const moving = await pair(10, 0.003, 15, 0, 10000);
      assert.equal(moving.length, 2, 'clear displacement even if speed reads zero');
      assert.equal(moving[1].position.latitude, 1.003);
      const improved = await pair(80, 0, 9, 0, 10000);
      assert.equal(improved.length, 2); assert.equal(improved[1].position.accuracy, 9);
      assert.equal((await pair(55, 0.0004, 60, null, 90000)).length, 2, 'stationary heartbeat');
      assert.equal((await pair(80, 0, 9, 0, 9999)).length, 1, 'rate limit');
    }
  }],
  ['temporary network error: bounded backoff and recovery, single flight', async () => {
    const f = fixture(); let count = 0;
    f.update = async () => { if (++count < 3) throw { message: 'Network request failed' }; return 'updated'; };
    const pending = f.publish(); await drain(); assert.equal(f.calls.length, 1);
    assert.equal(await f.publish(), 'ignored');
    await f.tick(999); assert.equal(f.calls.length, 1);
    await f.tick(1); assert.equal(f.calls.length, 2);
    await f.tick(3000); assert.equal(await pending, 'updated'); assert.equal(f.calls.length, 3);
  }],
  ['retry budget exhausted; next native fix can recover without persistent queue', async () => {
    const f = fixture(); f.update = async () => { throw { message: 'Failed to fetch' }; };
    const pending = f.publish().catch(() => 'failed'); await drain(); await f.tick(1000); await f.tick(3000);
    assert.equal(await pending, 'failed'); assert.equal(f.calls.length, 3);
    f.update = async () => 'updated'; assert.equal(await f.publish(), 'updated');
  }],
  ['permission/auth errors are not retried', async () => {
    const f = fixture(); f.update = async () => { throw { code: '42501' }; };
    await assert.rejects(f.publish()); await f.tick(60000); assert.equal(f.calls.length, 1);
  }],
  ['stop during backoff aborts retries and blocks late background callbacks', async () => {
    const f = fixture(); f.update = async () => { throw { message: 'Network request failed' }; };
    const pending = f.publish().catch(() => 'cancelled'); await drain();
    await f.service.stop('A'); await f.tick(10000);
    assert.equal(await pending, 'cancelled'); assert.equal(await f.publish(), 'ignored'); assert.equal(f.calls.length, 1);
  }],
  ['request timeout aborts transport before retry; non-settling transport never overlaps', async () => {
    const f = fixture(); const held = deferred(); f.update = () => held.promise;
    const pending = f.publish().catch(() => 'cancelled'); await drain();
    await f.tick(8000); assert.equal(f.calls[0].signal.aborted, true);
    await f.tick(60000); assert.equal(f.calls.length, 1);
    await f.service.stop('A'); held.resolve('updated'); assert.equal(await pending, 'cancelled');
  }],
  ['abort-aware timeout releases the failed request, then bounded retry can succeed', async () => {
    const f = fixture(); let first = true;
    f.update = signal => {
      if (!first) return Promise.resolve('updated');
      first = false;
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    };
    const pending = f.publish(); await drain(); await f.tick(8000);
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0].signal.aborted, true);
    await f.tick(1000); assert.equal(await pending, 'updated'); assert.equal(f.calls.length, 2);
  }],
  ['account change during backoff does not send another coordinate', async () => {
    const f = fixture(); f.update = async () => { throw { message: 'Network request failed' }; };
    const pending = f.publish().catch(() => 'cancelled'); await drain(); f.actor = 'B'; await f.tick(1000);
    assert.equal(await pending, 'cancelled'); assert.equal(f.calls.length, 1);
  }],
  ['pending initial fix does not delay task/stop or publish a late fix after close', async () => {
    const f = fixture(); f.fix = deferred(); const start = f.service.start('A', 'remote'); await drain();
    assert.equal(f.starts, 1);
    await Promise.all([start, f.service.stop('A')]); assert.equal(f.background, false);
    f.fix.resolve({ timestamp: 1_800_000_000_000, coords: { latitude: 1, longitude: 2, accuracy: 10 } });
    await drain(); assert.equal(f.calls.length, 0); assert.equal(f.starts, 1);
  }],
  ['stop while background prerequisite is pending prevents late native service start', async () => {
    const f = fixture(); f.permissionWait = deferred();
    const start = f.service.start('A', 'remote'); await drain();
    const stop = f.service.stop('A'); f.permissionWait.resolve({ status: 'granted' });
    await Promise.all([start, stop]); assert.equal(f.starts, 0); assert.equal(f.watches, 0);
    const count = f.calls.length; assert.equal(await f.publish(), 'ignored'); assert.equal(f.calls.length, count);
  }],
  ['recovery requires matching owner/id and active state; uncertainty never starts GPS', async () => {
    for (const state of [
      { sos_id: 'other', is_owner: true, sos_status: 'open' },
      { sos_id: 'remote', is_owner: false, sos_status: 'open' },
      { sos_id: 'remote', is_owner: true, sos_status: 'closed' },
      { sos_id: 'remote', is_owner: true, sos_status: 'cancelled' },
      { sos_id: 'remote', is_owner: true, sos_status: 'unexpected' }, new Error('offline'),
    ]) {
      const f = fixture(); f.status = state; await f.service.restore('A', 'remote').catch(() => {});
      assert.equal(f.starts, 0); assert.equal(f.calls.length, 0);
    }
    const active = fixture(); await active.service.restore('A', 'remote'); assert.equal(active.starts, 1);
  }],
  ['foreground return upgrades fallback and recovers interrupted task only after verification', async () => {
    const f = fixture(); f.permission = 'denied'; await f.service.start('A', 'remote'); assert.equal(f.watches, 1);
    await f.service.start('A', 'remote'); f.watcher({ timestamp: 1_800_000_020_000, coords: { latitude: 1, longitude: 2, accuracy: 10 } });
    await f.tick(20000); // retained foreground listener remains usable
    f.permission = 'granted'; await f.foreground(); assert.equal(f.starts, 1); assert.ok(f.statusCalls > 0);
    f.background = false; await f.foreground(); assert.equal(f.starts, 2);
    await f.service.stop('A'); await f.foreground(); assert.equal(f.starts, 2);
  }],
  ['transient startup failure preserves recovery snapshot, without forcing restart', async () => {
    const f = fixture(); f.foregroundError = true;
    await assert.rejects(f.service.start('A', 'remote')); assert.equal(f.starts, 0);
    f.foregroundError = false; await f.foreground(); assert.equal(f.starts, 1); assert.ok(f.statusCalls > 0);
  }],
  ['late stop for another account or previous SOS cannot stop the successor', async () => {
    const f = fixture(); await f.service.start('A', 'remote');
    await f.service.stop('A', 'old-sos'); assert.equal(f.background, true);
    f.actor = 'B'; const successor = f.service.start('B', 'new-sos');
    await f.service.stop('A'); await successor; assert.equal(f.background, true); assert.equal(f.starts, 2);
  }],
];
let completed = 0;
process.once('beforeExit', () => {
  if (!process.exitCode && completed !== tests.length) {
    console.error('Incomplete GPS test suite: ' + completed + '/' + tests.length);
    process.exitCode = 1;
  }
});
(async () => {
  for (const [name, run] of tests) { await run(); completed++; console.log('PASS ' + name); }
  console.log('Controlled real TypeScript runtime; no native GPS, HTTP or emergencies executed.');
})().catch(error => { console.error(error); process.exitCode = 1; });

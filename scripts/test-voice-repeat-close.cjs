const assert = require('node:assert/strict');
const { fixture } = require('./test-voice-lifecycle.cjs');
const owner = 'account-A';
function speak(f, generation = f.generation) {
  f.events.result({ isFinal: true, results: [{ transcript: 'test phrase' }], safemelinkGeneration: generation });
}
async function close(f, i, late = false) {
  const local = 'local-' + i, remote = 'remote-' + i;
  speak(f); speak(f);
  assert.equal(f.requests, i);
  assert.ok(f.runtime.expediteScheduledSOS(owner));
  assert.ok(f.runtime.claimDueSOS(owner));
  const attempt = f.runtime.notifySOSExecutionStarted(owner);
  await f.advance(300);
  f.runtime.notifySOSCompleted(owner, { event: { id: local, remoteSosId: remote } }, attempt);
  if (!late) f.runtime.finishSOSExecution();
  f.runtime.notifySOSClosed(owner, local, remote);
  await f.advance(2100);
}
const cases = {
  async repeated(f) {
    for (let i = 1; i <= 10; i++) {
      const previous = f.generation;
      await close(f, i);
      assert.equal(f.status, 'listening');
      assert.equal(f.starts, i + 1);
      speak(f, previous); assert.equal(f.requests, i);
    }
    speak(f); assert.equal(f.requests, 11);
  },
  async transient(f) {
    f.setRemoteFailure(new Error('temporary'));
    await close(f, 1);
    assert.equal(f.status, 'sos_uncertain');
    speak(f); assert.equal(f.requests, 1);
    f.setRemoteFailure(null); await f.advance(4000);
    assert.equal(f.status, 'listening');
    speak(f); assert.equal(f.requests, 2);
  },
  async lateFinish(f) {
    await close(f, 1, true);
    speak(f); assert.equal(f.requests, 1);
    f.runtime.finishSOSExecution();
    await f.advance(300);
    speak(f); assert.equal(f.requests, 2);
  },
  async bounded(f) {
    f.setRemoteFailure(new Error('temporary'));
    await close(f, 1);
    const before = f.remoteQueries;
    await f.advance(90000);
    assert.equal(f.remoteQueries - before, 3);
    assert.equal(f.starts, 1); assert.equal(f.status, 'sos_uncertain');
  },
  async manualOff(f) {
    f.setRemoteFailure(new Error('temporary'));
    await close(f, 1); f.disable(); f.setRemoteFailure(null);
    await f.advance(60000); assert.equal(f.starts, 1); assert.equal(f.status, 'off');
  },
  async activeAgain(f) {
    f.setRemoteFailure(new Error('temporary'));
    await close(f, 1);
    f.setRemoteActive([{id:'another',status:'open'}]); f.setRemoteFailure(null);
    await f.advance(60000); assert.equal(f.starts, 1); assert.equal(f.status, 'sos_active');
  },
};
(async () => {
  for (const [name, run] of Object.entries(cases)) {
    const f = fixture();
    try {
      await f.advance(250); f.enable(); await f.advance(300);
      await run(f); console.log('PASS', name);
    } catch (error) { console.error('FAIL', name, error.message); process.exitCode = 1; }
    finally { f.unmount(); await f.advance(300); }
  }
})();

const assert = require('node:assert/strict');
const { fixture } = require('./test-voice-lifecycle.cjs');
const owner = 'account-A';
function say(f, generation=f.generation) {
  f.events.result({ isFinal:true, results:[{transcript:'test phrase'}], safemelinkGeneration:generation });
}
async function close(f,n) {
  say(f); assert.equal(f.requests,n);
  assert.ok(f.runtime.expediteScheduledSOS(owner)); assert.ok(f.runtime.claimDueSOS(owner));
  const attempt = f.runtime.notifySOSExecutionStarted(owner);
  await f.advance(300);
  const local='test-local-'+n, remote='test-remote-'+n;
  f.runtime.notifySOSCompleted(owner,{event:{id:local,remoteSosId:remote}},attempt);
  f.runtime.finishSOSExecution();
  f.runtime.notifySOSClosed(owner,local,remote);
  await f.advance(2100); assert.equal(f.status,'listening');
}
async function scenario(label, run) {
  const f=fixture();
  await f.advance(300);f.enable();await f.advance(300);f.appState('background');
  try { await run(f);console.log('PASS',label); }
  finally { f.unmount();await f.advance(1000);assert.equal(f.pendingTimers,0); }
}
async function pulse(f,n) {
  for(let i=0;i<n;i++) {f.events.volumechange({value:2});await f.advance(5000);}
}
async function segment(f,gen=f.generation) {
  const msg={safemelinkGeneration:gen};
  f.events.speechstart?.(msg);await f.advance(800);f.events.speechend?.(msg);
  await pulse(f,1);
}
(async()=>{
  await scenario('after two closures, sound but no results, bounded restart, old events rejected',async f=>{
    await close(f,1);await close(f,2);
    const prev=f.generation, before=f.starts;
    for(let i=0;i<3;i++)await segment(f);
    await pulse(f,6);
    assert.equal(f.starts,before+1);
    assert.equal(f.requests,2);assert.equal(f.status,'listening');
    say(f,prev);assert.equal(f.requests,2);
    say(f);assert.equal(f.requests,3);
  });
  await scenario('silence alone does not trigger an early restart',async f=>{
    await pulse(f,120);assert.equal(f.starts,1);assert.equal(f.requests,0);
  });
  await scenario('an eight-hour background session renews silently and accepts the current recognizer only',async f=>{
    const firstGeneration = f.generation;
    const initialQueries = f.remoteQueries;
    // The provider claims to listen throughout, but produces no audio or speech events.
    await f.advance(8 * 60 * 60_000);
    assert.ok(f.starts >= 30 && f.starts <= 33);
    assert.equal(f.remoteQueries, initialQueries);
    assert.equal(f.status, 'listening');
    assert.equal(f.requests, 0);
    say(f, firstGeneration);
    assert.equal(f.requests, 0);
    say(f);
    assert.equal(f.requests, 1);
  });
  await scenario('renewal waits for an utterance, then replaces a recognizer with a stale speech-start event',async f=>{
    await f.advance(14 * 60_000 + 55_000);
    f.events.speechstart();
    await f.advance(25_000);
    assert.equal(f.starts, 1);
    await f.advance(10_000);
    assert.equal(f.starts, 2);
    assert.equal(f.status, 'listening');
  });
  await scenario('an SOS across the renewal deadline resumes with a new session only after confirmed closure',async f=>{
    await f.advance(14 * 60_000 + 58_000);
    say(f); assert.equal(f.requests, 1);
    assert.ok(f.runtime.expediteScheduledSOS(owner)); assert.ok(f.runtime.claimDueSOS(owner));
    const attempt = f.runtime.notifySOSExecutionStarted(owner);
    await f.advance(60_000);
    assert.equal(f.starts, 1);
    f.runtime.notifySOSCompleted(owner, { event: { id: 'local', remoteSosId: 'remote' } }, attempt);
    f.runtime.finishSOSExecution();
    f.runtime.notifySOSClosed(owner, 'local', 'remote');
    await f.advance(2_100);
    assert.equal(f.starts, 2);
    assert.equal(f.status, 'listening');
    say(f);
    assert.equal(f.requests, 2);
  });
  await scenario('late result, nomatch, stale generation and sparse events do not cause repairs',async f=>{
    for(const kind of ['result','nomatch']){
      for(let i=0;i<3;i++)await segment(f);
      f.events[kind]({isFinal:true,results:[{transcript:'other'}]});
      await pulse(f,8);
    }
    for(let i=0;i<4;i++)await segment(f,'stale');
    for(let i=0;i<3;i++){await segment(f);await pulse(f,18);}
    assert.equal(f.starts,1);assert.equal(f.requests,0);
  });
  await scenario('OFF and account cleanup take priority over suspected stall',async f=>{
    for(let i=0;i<3;i++)await segment(f);
    f.disable();f.commitAccountLayoutCleanup();await f.advance(60000);
    assert.equal(f.starts,1);assert.equal(f.requests,0);
  });
  await scenario('no forced repair while speaking',async f=>{
    for(let i=0;i<3;i++)await segment(f);
    f.events.speechstart();await pulse(f,6);say(f);assert.equal(f.requests,1);
    assert.equal(f.starts,1);
  });
})().catch(err=>{console.error(err);process.exitCode=1;});

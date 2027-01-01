const assert = require('node:assert/strict');
const {fixture}=require('./test-voice-lifecycle.cjs');
async function scenario(label, run) {
  const f=fixture();
  await f.advance(300);f.enable();await f.advance(300);
  f.appState('background');
  assert.equal(f.status,'listening');
  try { await run(f);console.log('PASS',label); }
  finally { f.unmount();await f.advance(1000);assert.equal(f.pendingTimers,0); }
}
async function pulses(f,n){
  for(let i=0;i<n;i++){f.events.volumechange({value:0});await f.advance(5000);}
}
const say=(f,gen=f.generation)=>f.events.result({isFinal:true,results:[{transcript:'test phrase'}],safemelinkGeneration:gen});
(async()=>{
  await scenario('one hour then silent loss and overnight recovery',async f=>{
    await f.advance(3600000);
    const old=f.generation;
    const beforeLoss=f.starts;
    f.loseEngine();await f.advance(17000);
    assert.equal(f.starts,beforeLoss+1);assert.equal(f.status,'listening');
    say(f,old);assert.equal(f.requests,0);
    await f.advance(7*3600000);assert.equal(f.status,'listening');
    say(f);assert.equal(f.requests,1);
  });
  await scenario('eight hours of quiet callbacks with only planned renewals and no server polling',async f=>{
    const reads=f.remoteQueries;
    await pulses(f,5760);
    assert.ok(f.starts >= 30 && f.starts <= 33);
    assert.equal(f.requests,0);assert.equal(f.remoteQueries,reads);
  });
  await scenario('engine still recognizing but established pulse stream lost',async f=>{
    await pulses(f,12);await f.advance(61000);
    assert.equal(f.starts,2);assert.equal(f.status,'listening');
    assert.equal(f.requests,0);
  });
  await scenario('optional or sparse callbacks do not force restarts',async f=>{
    await pulses(f,2);await f.advance(10*60_000);assert.equal(f.starts,1);
  });
  await scenario('missing service shows error and OFF prevents recovery',async f=>{
    f.loseService();await f.advance(16000);assert.equal(f.status,'error');
    f.disable();await f.advance(60000);assert.equal(f.status,'off');assert.equal(f.starts,1);
  });
  await scenario('OFF during a scheduled repair wins',async f=>{
    f.loseEngine();for(let i=0;i<305&&f.status==='listening';i++)await f.advance(50);assert.equal(f.status,'retrying');
    f.disable();await f.advance(45000);assert.equal(f.starts,1);assert.equal(f.status,'off');
  });
  await scenario('no recovery during SOS',async f=>{
    f.runtime.notifySOSExecutionStarted('account-A');await f.advance(300);
    f.loseEngine();await f.advance(60000);assert.equal(f.starts,1);
  });
  await scenario('repeated loss bounded',async f=>{
    for(let i=0;i<5;i++){f.loseEngine();await f.advance(30000);}
    assert.equal(f.starts,5);assert.equal(f.enabled,false);
  });
})().catch(err=>{console.error(err);process.exitCode=1;});

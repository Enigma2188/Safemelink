const assert = require('node:assert/strict');
const {fixture}=require('./test-voice-lifecycle.cjs');
const owner='account-A';
function say(f, words=['test phrase'], isFinal=true, generation=f.generation){
  f.events.result({isFinal,results:words.map(transcript=>({transcript})),safemelinkGeneration:generation});
}
async function test(label,fn){
  const f=fixture();
  try{
    await f.advance(300);f.enable();await f.advance(300);
    await fn(f);console.log('PASS',label);
  }finally{f.unmount();await f.advance(300);}
}
(async()=>{
  await test('three cancellations, stale and duplicate events',async f=>{
    for(let i=1;i<=3;i++){
      const stale=f.generation;
      say(f);assert.equal(f.requests,i);assert.ok(f.runtime.cancelScheduledSOS(owner));
      assert.equal(f.status,'retrying');
      await f.advance(29000);say(f);assert.equal(f.requests,i);
      await f.advance(2100);assert.equal(f.status,'listening');
      say(f,undefined,true,stale);assert.equal(f.requests,i);
    }
    say(f);assert.equal(f.requests,4);
  });
  await test('OFF during cooldown',async f=>{
    say(f);f.runtime.cancelScheduledSOS(owner);f.disable();
    await f.advance(40000);assert.equal(f.status,'off');assert.equal(f.starts,1);
  });
  await test('active remote SOS vetoes recovery',async f=>{
    say(f);f.runtime.cancelScheduledSOS(owner);f.setRemoteActive([{id:'active',status:'open'}]);
    await f.advance(32000);assert.equal(f.status,'sos_active');assert.equal(f.starts,1);
  });
  await test('twice closed, silent engine failure, single recovery',async f=>{
    for(let i=1;i<=2;i++){
      say(f);assert.equal(f.requests,i);f.runtime.expediteScheduledSOS(owner);
      assert.ok(f.runtime.claimDueSOS(owner));const a=f.runtime.notifySOSExecutionStarted(owner);
      await f.advance(300);f.runtime.notifySOSCompleted(owner,{event:{id:'local'+i,remoteSosId:'remote'+i}},a);
      f.runtime.finishSOSExecution();f.runtime.notifySOSClosed(owner,'local'+i,'remote'+i);
      await f.advance(2100);assert.equal(f.status,'listening');
    }
    const before=f.starts;f.loseEngine();await f.advance(5500);
    assert.equal(f.starts,before+1);assert.equal(f.status,'listening');say(f);assert.equal(f.requests,3);
  });
  await test('isolated word requires corroboration on extra alternatives',async f=>{
    f.changePassphrase('girasole');await f.advance(500);
    assert.equal(f.options.maxAlternatives,5);
    const alternatives=['gira','girasoli','sole','girasole'];
    say(f,alternatives);assert.equal(f.requests,0);
    say(f,['girasole'],false);await f.advance(300);say(f,['x','y','z','un girasole']);assert.equal(f.requests,0);
    say(f,['girasole'],false);await f.advance(300);say(f,alternatives);assert.equal(f.requests,1);
  });
})().catch(error=>{console.error(error);process.exitCode=1;});

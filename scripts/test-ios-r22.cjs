const assert = require('node:assert/strict');
const fs = require('node:fs');
const load = require('./r14-test-loader.cjs');
const source = fs.readFileSync('scripts/test-safety-expirations.cjs', 'utf8');
const fixture = new Function('require', source.slice(0, source.indexOf('async function main()')) + '\nreturn fixture;')(require);
const tick = () => new Promise(resolve => setImmediate(resolve));
const id = 'abcdef01-2345-4678-9123-0123456789ab';
const due = new Date(1000000).toISOString();
const voice = {kind:'manual_sos', sessionId:'ios-voice/'+due, phase:'waiting', expiresAt:due, confirmationExpiresAt:due};
async function main() {
  const f = fixture(voice, 'ios', true);
  f.interrupt(true);
  await Promise.all([f.runtime.processDue('a'), f.runtime.processDue('a')]);
  assert.equal(f.stored.iosVoiceId,id);
  assert.equal(f.stored.operationId, undefined);
  assert.deepEqual(f.operationIds,[id]);
  f.restart();
  await f.runtime.processDue('a');
  await f.runtime.processDue('a');
  assert.equal(f.stored.phase,'failed');
  assert.equal(f.deliveries,1);
  const legacy = fixture(voice, 'ios', false, { pushResult: { sosCreated:false } });
  await legacy.runtime.processDue('a'); await tick();
  assert.equal(legacy.stored.phase,'failed');
  assert.deepEqual(legacy.operationIds,[undefined]);
  const late = fixture(voice, 'ios', true);
  late.advance(15001);
  await late.runtime.expedite('a',voice.sessionId);
  assert.equal(late.stored.iosVoiceMissed,true);
  assert.equal(late.deliveries,0);
  const cancel = fixture(voice, 'ios', true);
  await cancel.runtime.cancel('a');
  await cancel.runtime.processDue('a');
  assert.equal(cancel.deliveries,0);
  const manual = fixture({...voice,sessionId:due}, 'ios', true);
  await manual.runtime.processDue('a'); await tick();
  assert.deepEqual(manual.operationIds,[undefined]);
  let user='a', state, reads=0, switchUser=false;
  const {inspectVoiceOutcome: inspect, unknownVoiceOutcome: unknown, missedVoiceOutcome: missed} =
    load('services/IOSVoiceOutcome.ts', {
      '@/services/SOSSessionTimeout': {getSOSSessionWithTimeout: async () => ({user:{id:user}})},
      '@/services/SOSLifecycleService': {SOSLifecycleService:{getStatus: async key => {
        reads++; assert.equal(key,id);
        if(switchUser) user='b';
        if(!state) throw Error('offline');
        return state;
      }}}
    });
  assert.equal(await inspect('a',late.stored),missed);
  assert.equal(await inspect('a',legacy.stored),unknown);
  assert.equal(await inspect('b',f.stored),unknown);
  assert.equal(await inspect('a',{...f.stored,iosVoiceId:'bad'}),unknown);
  assert.equal(reads,0);
  assert.equal(await inspect('a',f.stored),unknown);
  for(const [status,label] of [['open','attivo'],['accepted','attivo'],['closed','chiuso'],['cancelled','annullato']]) {
    state={sos_id:id,is_owner:true,sos_status:status};
    assert.ok((await inspect('a',f.stored)).includes(label));
  }
  for(const invalid of [{is_owner:false},{sos_id:'other'},{sos_status:'bad'}]){
    state={sos_id:id,is_owner:true,sos_status:'open',...invalid};
    assert.equal(await inspect('a',f.stored),unknown);
  }
  state={sos_id:id,is_owner:true,sos_status:'open'};
  switchUser=true;
  assert.equal(await inspect('a',f.stored),unknown);
  assert.equal(f.deliveries,1);
  console.log('PASS R22 voice interruption, expiry, cancellation, legacy, identity, status, account changes, no replay');
}
main().catch(error=>{console.error(error);process.exitCode=1;});

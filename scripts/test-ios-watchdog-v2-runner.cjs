const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
const sql = fs.readFileSync('supabase/migrations/20261009123000_watchdog_v2_isolated_runner.sql', 'utf8');
const runner = fs.readFileSync('supabase/functions/_shared/safetyWatchdogV2Runner.ts', 'utf8');
const body = (name) => {
  const match = sql.match(new RegExp(`function public\\.${name}\\([\\s\\S]*?as \\$\\$([\\s\\S]*?)\\$\\$;`));
  assert.ok(match, name); return match[1];
};
assert.match(sql, /^begin;/);
assert.match(sql, /commit;\s*$/);
assert.doesNotMatch(sql.replace(/--[^\n]*/g,''), /cron\.schedule|http|net\.|alter table public\.sos\b|create trigger/i);
assert.doesNotMatch(sql, /function public\.(?:process_due_safety_watchdogs|claim_safety_watchdog_outbox|claim_safety_watchdog_delivery|reconcile_safety_watchdog_deliveries)\(/);
assert.match(sql, /processor_enabled boolean not null default false/);
assert.match(sql, /consumer_enabled boolean not null default false/);
assert.match(body('safety_watchdog_v2_runner_scope'), /a\.user_id=p_user_id and a\.enabled for share/);
assert.match(body('safety_watchdog_v2_runner_scope'), /c\.pilot_user_id is distinct from p_user_id/);
assert.match(body('start_my_safety_watchdog_v2'), /insert into public\.safety_watchdog_v2_sessions/);
assert.match(body('start_my_safety_watchdog_v2'), /Legacy session cannot enter V2 runner/);
assert.match(body('process_next_safety_watchdog_v2'), /join public\.safety_watchdog_v2_sessions/);
assert.match(body('process_next_safety_watchdog_v2'), /for update of w skip locked/);
for (const name of ['claim_safety_watchdog_outbox_v2','claim_safety_watchdog_delivery_v2','stage_safety_watchdog_deliveries_v2',
  'finish_safety_watchdog_outbox_v2','finish_safety_watchdog_delivery_v2','reconcile_safety_watchdog_deliveries_v2','safety_watchdog_v2_dispatch_action']) {
  assert.match(body(name), /safety_watchdog_v2_runner_scope\(p_user_id,true\)/);
  assert.match(body(name), /safety_watchdog_v2_event_matches/);
}
assert.match(body('safety_watchdog_v2_event_matches'), /j\.origin='watchdog' and j\.result='created'/);
assert.match(sql, /from public,anon,authenticated,service_role/);
assert.match(sql, /to service_role/);
assert.doesNotMatch(sql, /grant.*to (?:anon|authenticated)/);
assert.match(fs.readFileSync('scripts/test-watchdog-v2-isolation-development.sql','utf8'), /rollback;\s*$/);
assert.doesNotMatch(runner, /Deno\.serve|console\.|setInterval/);
assert.equal(fs.readFileSync('supabase/functions/_shared/safetyWatchdogWorker.ts','utf8').replace(/\r\n/g,'\n'),
  execFileSync('git',['show','HEAD:supabase/functions/_shared/safetyWatchdogWorker.ts'],{encoding:'utf8'}).replace(/\r\n/g,'\n'));
const owner='11111111-1111-4111-8111-111111111111';
function fixture({ disabled=false, conflict=false, uncertain=false, production=false }={}) {
  const calls=[]; let attempts=0;
  const db={supabaseUrl:`https://${production?'other-project':'lwkxufnbjrpsehdkfmgy'}.supabase.co`,from:()=>{throw Error('No token reads in mock');},rpc:async(name,args)=>{
    calls.push([name,args]);
    if (name==='process_next_safety_watchdog_v2') {
      attempts++;
      if (conflict && attempts<3) return {error:{code:'40001'}};
      if (uncertain) return {error:{code:'NETWORK'}};
      return {data:{outcome:disabled?'disabled':'idle'}};
    }
    return {data:null};
  }};
  const module={exports:{}};
  const fakeWorker=async(scoped,_key,transport)=>{
    // Exercise every mapping without accessing a real provider.
    for(const name of ['claim_safety_watchdog_outbox','finish_safety_watchdog_outbox','stage_safety_watchdog_deliveries',
      'claim_safety_watchdog_delivery','finish_safety_watchdog_delivery','reconcile_safety_watchdog_deliveries',
      'claim_sos_push_dispatch','release_sos_push_dispatch','prepare_sos_delivery']) {
      await scoped.rpc(name,{target_sos_id:'sos',p_claim_id:'claim'});
    }
    await assert.rejects(scoped.rpc('process_due_safety_watchdogs'),/Unscoped/);
    return {processed:0,accepted:0,uncertain:0};
  };
  vm.runInNewContext(ts.transpileModule(runner,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
    module,exports:module.exports,require:()=>({runSafetyWatchdogOutbox:fakeWorker}),URL,setTimeout,Promise,fetch:()=>{throw Error('Real transport forbidden');},
  });
  return {run:(enabled)=>module.exports.runIsolatedSafetyWatchdogV2(db,{enabled,pilotUserId:owner}),calls};
}
(async()=>{
  const off=fixture(); assert.equal((await off.run(false)).processorOutcome,'disabled'); assert.equal(off.calls.length,0);
  const normal=fixture(); await normal.run(true);
  for(const [name,args] of normal.calls) { assert.equal(args.p_user_id,owner); assert.ok(name.endsWith('_v2')||name==='safety_watchdog_v2_dispatch_action'); }
  const retry=fixture({conflict:true}); await retry.run(true); assert.equal(retry.calls.filter(([n])=>n==='process_next_safety_watchdog_v2').length,3);
  const unknown=fixture({uncertain:true}); await assert.rejects(unknown.run(true),/processor failed/); assert.equal(unknown.calls.length,1);
  const prod=fixture({production:true}); await assert.rejects(prod.run(true),/Development/); assert.equal(prod.calls.length,0);
  console.log('PASS runner: default OFF, fixed Development, scoped RPCs only, bounded PG retry, no uncertain HTTP retry, legacy consumer unchanged. PostgreSQL isolation requires authorized DDL test.');
})().catch(error=>{console.error(error);process.exitCode=1;});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const api={};
let stored=null, permitted=true, enabled=true, confirmed=true;
const requests=new Map();
const modules={
  '@react-native-async-storage/async-storage':{default:{
    async getItem(){return stored},async setItem(k,v){stored=v},async removeItem(){stored=null}
  }},
  '@/storage/SafetyNotificationPreferenceStorage':{SafetyNotificationPreferenceStorage:{get:async()=>enabled}},
  'expo-notifications':{
    SchedulableTriggerInputTypes:{DATE:'date'},getPermissionsAsync:async()=>({granted:permitted}),
    scheduleNotificationAsync:async req=>requests.set(req.identifier,req),
    cancelScheduledNotificationAsync:async id=>requests.delete(id),
    dismissNotificationAsync:async()=>{},getAllScheduledNotificationsAsync:async()=>confirmed?[...requests.values()]:[],
  }
};
const js=ts.transpileModule(fs.readFileSync('services/IOSLocalCheck.ts','utf8'),{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
}}).outputText;
new Function('exports','require',js)(api,name=>{assert.ok(modules[name],name);return modules[name]});
const checks=api.IOSLocalCheck;
const start=(valid=()=>true)=>checks.start('one','checkpoint',1,valid);
(async()=>{
  enabled=false;await assert.rejects(start());enabled=true;
  permitted=false;await assert.rejects(start());permitted=true;
  await assert.rejects(start(()=>false));
  confirmed=false;await assert.rejects(start());confirmed=true;
  assert.equal(requests.size,0);assert.equal(stored,null);
  const runs=await Promise.allSettled([start(),start()]);
  assert.equal(runs.filter(r=>r.status==='fulfilled').length,1);
  const item=await checks.inspect('one');
  assert.equal(item.scheduled,true);
  permitted=false;
  await assert.rejects(checks.start('two','goHome',9,()=>true));
  permitted=true;
  enabled=false;assert.equal((await checks.inspect('one')).scheduled,false);enabled=true;
  assert.equal((await checks.inspect('one')).id,item.id);
  assert.equal(await checks.inspect('two'),null);
  const req=requests.get(item.id);
  assert.deepEqual(req.content.data,{type:'safety_check',localReminder:true});
  assert.equal(req.trigger.date.getTime(),item.due);
  await checks.cancel('two');await checks.cancel('one','stale');
  assert.equal(requests.size,1);
  await checks.cancel('one',item.id);
  assert.equal(requests.size,0);
  await checks.start('one','goHome',9,()=>true);
  assert.equal((await checks.inspect('one')).kind,'goHome');
  const clock=Date.now;
  Date.now=()=>clock()+600000;
  assert.equal((await checks.inspect('one')).scheduled,false);
  requests.clear();
  assert.equal((await checks.inspect('one')).scheduled,false);
  Date.now=clock;
  assert.equal((await checks.inspect('one')).scheduled,false);
  await checks.cancel('one');
  assert.equal(stored,null);
  console.log('PASS iOS local reminders, permissions, isolation, duplicate, cancellation, recovery');
})().catch(e=>{console.error(e);process.exitCode=1});

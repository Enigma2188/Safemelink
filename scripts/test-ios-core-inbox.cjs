const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const id = '123e4567-e89b-42d3-a456-426614174000';
const other = '123e4567-e89b-42d3-a456-426614174001';
const flush = async () => { for (let i=0;i<15;i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(r=>{resolve=r;}); return {resolve,promise}; };
const response = (sosId, identifier='one', type='sos_alert') =>
  ({notification:{request:{identifier,content:{data:{type,sosId}}}}});
function load(file, modules, globals={}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{ compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
  }}).outputText,{ exports, require:name=>{assert.ok(modules[name],name);return modules[name];},
    console:{warn(){},info(){}},queueMicrotask,AbortController,...globals });
  return exports;
}
function fixture() {
  const slots=[], timers=new Map(), pushed=[], cold=deferred();
  let idx=0,effects=[],seq=0;
  const f={ user:'A',ready:true,cleared:0,reads:0,pushed,timers,cold,read:async()=>[] };
  const same=(a,b)=>a&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
  const hooks={
    useState(v){const i=idx++;if(!(i in slots)) slots[i]=v;
      return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x;}];},
    useRef(v){return slots[idx++]??={current:v};},
    useCallback(fn,deps){const i=idx++;if(!same(slots[i]?.deps,deps)) slots[i]={fn,deps};return slots[i].fn;},
    useEffect(fn,deps){const i=idx++;if(same(slots[i]?.deps,deps))return;
      effects.push(()=>{slots[i]?.cleanup?.();slots[i]={deps,cleanup:fn()};});},
  };
  const router={push:path=>{if(f.reject)throw Error('not ready');pushed.push(path);}};
  const jsx=(type,props)=>({type,props});
  const app={currentState:'active',addEventListener(_,fn){f.state=fn;return{remove(){}};}};
  const modules={
    react:hooks,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{AppState:app,StyleSheet:{create:x=>x}},
    'expo-router':{useRouter:()=>router,usePathname:()=> '/',useRootNavigationState:()=>f.ready?{key:'root'}:null},
    'react-native-safe-area-context':{useSafeAreaInsets:()=>({top:0})},
    '@/backend/auth/AuthProvider':{useAuth:()=>({session:f.user?{user:{id:f.user}}:null,isInitializing:!f.user})},
    '@/services/SOSLifecycleService':{},
    '@/services/SOSNotificationPayload':load('services/SOSNotificationPayload.ts',{}),
    '@/backend/repositories/ReceivedSOSRepository':{ReceivedSOSRepository:{listActive(){f.reads++;return f.read();}}},
    'expo-notifications':{
      addNotificationResponseReceivedListener(fn){f.tap=fn;return{remove(){}};},
      addNotificationReceivedListener(fn){f.receive=fn;return{remove(){}};},
      getLastNotificationResponseAsync:()=>cold.promise,clearLastNotificationResponseAsync:async()=>{f.cleared++;},
    },
  };
  const {SOSNotificationCenter}=load('components/SOSNotificationCenter.tsx',modules,{
    setTimeout(fn,ms){timers.set(++seq,{fn,ms});return seq;},clearTimeout(i){timers.delete(i);},
  });
  f.render=()=>{idx=0;effects=[];const tree=SOSNotificationCenter();effects.forEach(fn=>fn());return tree;};
  f.stop=()=>slots.forEach(s=>s?.cleanup?.());
  return f;
}
async function run(){
  const initial=fixture();initial.user=null; initial.render();initial.cold.resolve(response(id));await flush();
  assert.equal(initial.pushed.length,0);initial.user='A';initial.render();initial.render();
  assert.deepEqual(initial.pushed,['/sos/'+id]);initial.tap(response(id));assert.equal(initial.pushed.length,1);
  initial.tap(response(id,'different'));assert.equal(initial.pushed.length,2);initial.stop();
  const old=fixture();old.ready=false;old.render();old.tap(response(id));old.user='B';old.ready=true;old.render();
  assert.equal(old.pushed.length,0);old.stop();
  const live=fixture();live.render();live.tap(response(other));live.cold.resolve(response(id));await flush();
  assert.deepEqual(live.pushed,['/sos/'+other]);live.stop();
  const unrelated=fixture();unrelated.render();unrelated.cold.resolve(response(id,'other','watchdog'));await flush();
  assert.equal(unrelated.cleared,0);unrelated.tap(response('invalid'));assert.equal(unrelated.pushed.length,0);unrelated.stop();
  const failed=fixture();failed.render();await flush();failed.reject=true;failed.tap(response(id));
  assert.ok(failed.render());failed.reject=false;failed.tap(response(id));assert.equal(failed.pushed.length,1);failed.stop();
  const race=fixture(), slow=deferred();race.read=()=>slow.promise;race.render();await flush();
  race.receive(response(id).notification);slow.resolve([]);await flush();assert.ok(race.render());race.stop();
  const retry=fixture();retry.read=async()=>{throw Error('offline');};retry.render();await flush();
  for(const ms of [5000,10000,20000]){const task=[...retry.timers.values()][0];assert.equal(task.ms,ms);retry.timers.clear();task.fn();await flush();}
  assert.equal(retry.reads,4);assert.equal(retry.timers.size,0);retry.stop();
  const cancel=fixture();cancel.read=retry.read;cancel.render();await flush();cancel.stop();assert.equal(cancel.timers.size,0);
  console.log('PASS cold start, deduplication, new notification, account change, unrelated payload, route failure, inbox race, bounded retry and cleanup');
  for(const [name,method] of [['ReceivedSOSRepository','listActive'],['SOSNetworkPresenceRepository','getPreference']]){
    let expire,signal,hang=true;
    const modules={
      '@/backend/errors/BackendError':{},'@/backend/repositories/SOSLifecycleRepository':{SOSLifecycleRepository:{}},
      '@/backend/supabaseClient':{requireSupabaseClient:()=>({rpc:()=>({abortSignal(s){signal=s;return hang?new Promise(()=>{}):Promise.resolve({data:method==='listActive'?[]:true});}})})},
    };
    const api=load('backend/repositories/'+name+'.ts',modules,{setTimeout(fn,ms){assert.equal(ms,12000);expire=fn;return 1;},clearTimeout(){expire=null;}})[name];
    const pending=api[method]();expire();await assert.rejects(pending,/risponde/);assert.ok(signal.aborted);
    hang=false;assert.ok(await api[method]());assert.equal(expire,null);
  }
  console.log('PASS non-settling transports release inbox and network preference after 12 s');
}
run().catch(e=>{console.error(e);process.exitCode=1;});

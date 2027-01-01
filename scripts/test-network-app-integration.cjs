'use strict';
/* global __dirname */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const root=path.resolve(__dirname,'..');let passed=0;
function test(name,run){run();passed++;console.log('PASS '+name);}
function loader(context,file,deps={}){
  context.exports={};context.require=name=>{assert.ok(Object.hasOwn(deps,name),`Unexpected dependency ${name}`);return deps[name];};
  const code=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  vm.runInContext(`(function(exports,require){${code}\n})(exports,require);`,context);return context.exports;
}
test('release switch is explicit default OFF and secure IDs have no weak fallback',()=>{
  const context=vm.createContext({crypto:require('node:crypto').webcrypto});const gate=loader(context,'services/NetworkV2AppGate.ts');
  for(const value of [undefined,null,false,true,'TRUE','1','false',' true'])assert.equal(gate.networkV2Enabled(value),false);
  assert.equal(gate.networkV2Enabled('true'),true);
  const ids=new Set(Array.from({length:100},()=>gate.createNetworkV2OperationId()));assert.equal(ids.size,100);
  for(const id of ids)assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  context.crypto=undefined;assert.throws(()=>gate.createNetworkV2OperationId());
});
test('native route creates no SDK/composition with gate OFF and retains one owner across navigation',()=>{
  const context=vm.createContext({process:{env:{}}});const gate=loader(context,'services/NetworkV2AppGate.ts');
  let sdkCalls=0,created=0,configured=false;const client={};const owner={runtime:{},social:{}};
  let slots=[],cursor=0,focused=false,focusEffect=null,activeEffect=null,cleanup=null;
  const react={
    useState(initial){
      const index=cursor++;
      if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;
      return[slots[index],value=>{slots[index]=typeof value==='function'?value(slots[index]):value;}];
    },
    useCallback(callback,deps){
      const index=cursor++,previous=slots[index];
      if(!previous||deps.length!==previous.deps.length||deps.some((value,i)=>!Object.is(value,previous.deps[i])))
        slots[index]={callback,deps:[...deps]};
      return slots[index].callback;
    },
  };
  const element=(type,props)=>({type,props:props||{}});const flat=x=>!x||typeof x!=='object'?[]:Array.isArray(x)?x.flatMap(flat):[x,...flat(x.props?.children)];
  const module=loader(context,'screens/NetworkAppScreen.native.tsx',{
    react,'react/jsx-runtime':{jsx:element,jsxs:element},
    'react-native':{Platform:{OS:'android'},Pressable:'Pressable',Text:'Text',View:'View',StyleSheet:{create:x=>x}},
    'expo-crypto':{getRandomValues:bytes=>require('node:crypto').webcrypto.getRandomValues(bytes)},
    'expo-router':{useRouter:()=>({back(){}}),useFocusEffect:effect=>{focusEffect=effect;}},'expo-constants':{default:{get expoConfig(){return{extra:{androidMapsConfigured:configured}};}}},
    '@react-native-async-storage/async-storage':{default:{}},
    '@/backend/config':{supabaseConfig:{url:'https://lwkxufnbjrpsehdkfmgy.supabase.co'}},
    '@/backend/supabaseClient':{getSupabaseClient(){sdkCalls++;return client;}},
    '@/services/NetworkV2Composition':{createNetworkV2AppComposition(options){created++;assert.equal(options.client,client);assert.equal(options.enabled,true);assert.equal(options.initialRegion.latitudeDelta,0.06);assert.equal(options.initialRegion.latitude,44.69887);assert.match(options.createOperationId(),/^[0-9a-f-]{36}$/);return owner;}},
    '@/services/NetworkV2AppGate':gate,'./NetworkScreen':{NetworkScreen:'Legacy'},'./NetworkV2Entry.native':{NetworkV2Entry:'RealV2'}
  });
  const renderOnce=()=>{cursor=0;return module.NetworkAppScreen();};
  const render=()=>{
    let tree=renderOnce();
    if(focused&&focusEffect!==activeEffect){
      if(cleanup)cleanup();
      activeEffect=focusEffect;cleanup=focusEffect();tree=renderOnce();
    }
    return tree;
  };
  const focus=()=>{focused=true;return render();};
  const blur=()=>{focused=false;if(cleanup)cleanup();cleanup=null;activeEffect=null;return render();};
  const mount=()=>{slots=[];cursor=0;focused=false;focusEffect=null;activeEffect=null;cleanup=null;return render();};
  const v2=tree=>flat(tree).find(x=>x.type==='RealV2');
  assert.equal(mount().type,'Legacy');assert.equal(focus().type,'Legacy');assert.equal(blur().type,'Legacy');
  assert.equal(sdkCalls,0);assert.equal(created,0,'Focus must not bypass the OFF gate');
  context.process.env.EXPO_PUBLIC_NETWORK_V2_ENABLED='true';let tree=mount();let view=v2(tree);
  assert.equal(view.props.composition,owner);assert.equal(view.props.configuration,'MISSING');assert.equal(view.props.visible,false);
  tree=focus();assert.equal(v2(tree).props.visible,true);assert.ok(!flat(tree).some(x=>x.type==='Legacy'),'Focus must not toggle legacy');
  tree=blur();assert.equal(v2(tree).props.visible,false);assert.ok(!flat(tree).some(x=>x.type==='Legacy'));
  tree=focus();assert.equal(v2(tree).props.visible,true);
  configured=true;view=v2(render());assert.equal(view.props.configuration,'READY');
  assert.equal(created,1);assert.equal(sdkCalls,1);
  flat(tree).find(x=>x.type==='Pressable').props.onPress();tree=render();assert.ok(flat(tree).some(x=>x.type==='Legacy'));assert.equal(v2(tree),undefined);
  tree=blur();assert.ok(flat(tree).some(x=>x.type==='Legacy'),'Blur must not toggle legacy');
  flat(tree).find(x=>x.type==='Pressable').props.onPress();tree=render();assert.equal(v2(tree).props.visible,false);
  tree=focus();assert.equal(v2(tree).props.visible,true);
  blur();tree=mount();assert.equal(v2(tree).props.composition,owner);assert.equal(v2(tree).props.visible,false);
  assert.equal(v2(focus()).props.visible,true);blur();
  assert.equal(created,1);assert.equal(sdkCalls,1,'Navigation must reuse the app composition');
});
test('platform route preserves Web legacy and has no demo/emergency dependency or automatic feature activation',()=>{
  const read=p=>fs.readFileSync(path.join(root,p),'utf8');
  assert.match(read('app/network.tsx'),/NetworkAppScreen/);
  assert.match(read('screens/NetworkAppScreen.tsx'),/NetworkScreen/);assert.doesNotMatch(read('screens/NetworkAppScreen.tsx'),/native'|react-native-maps/);
  for(const p of ['screens/NetworkAppScreen.native.tsx','services/NetworkV2AppGate.ts'])assert.doesNotMatch(read(p),/NetworkPrototype|NETWORK_DEMO|SOSService|Checkpoint|sendSms|expo-location|Math\.random/);
  assert.match(read('services/NetworkCategoryRegistryV2.ts'),/label: 'Servizi pubblici'/);
});
test('history and lifecycle adapters match existing SQL signatures without changing migrations',()=>{
  const repo=fs.readFileSync(path.join(root,'backend/repositories/NetworkV2Repository.ts'),'utf8');
  const history=fs.readFileSync(path.join(root,'supabase/migrations/20261103120000_network_territorial_map_history.sql'),'utf8');
  const events=fs.readFileSync(path.join(root,'supabase/migrations/20261107120000_network_event_markers_v2.sql'),'utf8');
  for(const arg of ['target_territory','target_zone','page_size','cursor_month','cursor_entry']){assert.ok(repo.includes(arg));assert.ok(history.includes(arg));}
  assert.match(events,/where public_id=target_public_id and author_user_id=actor for update/);
  assert.match(repo,/nextCursor/);assert.match(repo,/Geometry, aggregate bands and periods are deliberately not copied/);
});
test('real entry blocks the write UI during recovery and keeps default OFF/fallback safe',()=>{
  const context=vm.createContext({});const element=(type,props)=>({type,props:props||{}});
  const state={phase:'BLOCKED',pending:{},notice:'Synthetic recovery',recoveredEvent:null};let starts=0;
  const api=loader(context,'screens/NetworkV2Entry.native.tsx',{
    react:{useEffect:fn=>{fn();},useSyncExternalStore:(_sub,get)=>get()},'react/jsx-runtime':{jsx:element,jsxs:element},'react-native':{Text:'Text',View:'View'},
    '@/components/network/NetworkSocialPanel.native':{NetworkSocialPanel:'Social'},'./NetworkV2Screen.native':{NetworkV2Screen:'Screen'},
    '@/services/NetworkWriteRecovery':{EMPTY_NETWORK_RECOVERY:{phase:'OFF'}},'@/components/network/NetworkRecoveryPanel.native':{NetworkRecoveryPanel:'Recovery'}
  });
  const composition={start(){starts++;},social:{suspend(){}},recovery:{subscribe(){return()=>{};},getState:()=>state}};
  assert.equal(api.NetworkV2Entry({composition,configuration:'MISSING'}).type,'Recovery');assert.equal(starts,1);
  state.phase='READY';state.notice=null;assert.equal(api.NetworkV2Entry({composition,configuration:'READY'}).type,'View');
});
test('late-attempt fencing requires the explicit confirmation button, never rendering or a first tap',()=>{
  const context=vm.createContext({});const element=(type,props)=>({type,props:props||{}});let dialog=null,resolved=false;
  const api=loader(context,'components/network/NetworkRecoveryPanel.native.tsx',{'react/jsx-runtime':{jsx:element,jsxs:element},
    'react-native':{Alert:{alert:(_t,_b,buttons)=>{dialog=buttons;}},Pressable:'Button',Text:'Text',View:'View',StyleSheet:{create:x=>x}}});
  const flat=x=>!x||typeof x!=='object'?[]:Array.isArray(x)?x.flatMap(flat):[x,...flat(x.props?.children)];
  const text=x=>typeof x==='string'?x:Array.isArray(x)?x.map(text).join(''):x?.props?text(x.props.children):'';
  const tree=api.NetworkRecoveryPanel({recovery:{resolve:value=>{resolved=value;},reload(){}},state:{phase:'BLOCKED',pending:{rpc:'create_network_event_v2'},notice:null}});
  assert.equal(resolved,false);flat(tree).find(n=>n.type==='Button'&&text(n)==='Impedisci un invio tardivo').props.onPress();assert.equal(resolved,false);
  dialog.find(b=>b.text==='Conferma').onPress();assert.equal(resolved,true);
});
console.log(`${passed} application wiring checks PASS. No SDK requests, native rendering, SQL or build executed.`);

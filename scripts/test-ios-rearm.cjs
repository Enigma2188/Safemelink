const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const api={};
new Function('exports',ts.transpileModule(fs.readFileSync('services/IOSRearm.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(api);
const consent={owner:'a',until:60000,local:'l',remote:'r'};
const event={id:'l',remoteSosId:'r'};
assert.equal(api.renewal(consent,'a',event,'r',100),60000);
for(const args of [[null,'a',event,'r',100],[consent,'b',event,'r',100],
 [consent,'a',event,null,100],[consent,'a',{id:'l'},null,100],
 [consent,'a',{...event,id:'other'},'r',100],[consent,'a',event,'wrong',100],
 [consent,'a',event,'r',58000],[consent,'a',event,'r',61000],
 [consent,'a',{...event,remoteSosId:'other'},'r',100]])
 assert.equal(api.renewal(...args),0);
const src=fs.readFileSync('app/(tabs)/index.tsx','utf8');
assert.ok(src.includes("remoteState.is_owner!==true"));
assert.ok(src.includes("startSOSCountdown('manual',undefined,true)"));
assert.ok(fs.readFileSync('backend/auth/AuthProvider.tsx','utf8').includes("cleanupResults[0]?.status==='rejected'"));
console.log('PASS renewal policy and static integration checks');

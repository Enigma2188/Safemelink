const assert = require('node:assert/strict');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const profile = require('../eas.json').build['ios-adhoc'];
assert.equal(profile.distribution, 'internal');
assert.equal(profile.ios.simulator, false);
assert.equal(profile.developmentClient,false);
const cli=path.join(path.dirname(require.resolve('expo/package.json')),'bin','cli');
const config=JSON.parse(execFileSync(process.execPath,[cli,'config','--type','introspect','--json'],{
  encoding:'utf8',env:{...process.env,EXPO_OFFLINE:'1',EXPO_NO_DOTENV:'1'},maxBuffer:10_000_000,
}));
assert.equal(config.ios.bundleIdentifier,'com.tiziano.safemelink');
assert.equal(config.extra.eas.projectId,'ca79d569-c44c-4220-a0fe-a5c8b5ca5d72');
const ios=config._internal.modResults.ios;
assert.ok(['development','production'].includes(ios.entitlements['aps-environment']));
assert.ok(ios.infoPlist.UIBackgroundModes.includes('location'));
for(const k of ['NSLocationWhenInUseUsageDescription','NSLocationAlwaysAndWhenInUseUsageDescription'])
  assert.ok(ios.infoPlist[k]?.trim());
const lock=require('../package-lock.json').packages;
const bundled=require('expo/bundledNativeModules.json');
assert.equal(lock['node_modules/react-native-maps'].version,bundled['react-native-maps']);
for(const arch of ['x64','arm64']){
  assert.ok(lock['node_modules/lightningcss-darwin-'+arch]);
  assert.ok(lock['node_modules/@unrs/resolver-binding-darwin-'+arch]);
}
for(const name of ['IOSWatchdogGate','IOSCanonicalSOSGate'])
  assert.match(fs.readFileSync('services/'+name+'.ts','utf8'),/_ENABLED = false;/);
console.log('PASS offline Expo config, physical Ad Hoc profile, Maps SDK, location and push declaration. Signing and APNs delivery untested.');

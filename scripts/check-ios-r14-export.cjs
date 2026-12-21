// Confirm Metro really included the screens. A zero exit code alone may hide an empty router.
const {Buffer}=require('node:buffer');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
if (!process.argv[2]) throw Error('Indica la cartella di export iOS da controllare.');
const dir=path.resolve(process.argv[2]);
const metadata=JSON.parse(fs.readFileSync(path.join(dir,'metadata.json'),'utf8'));
const file=path.resolve(dir,metadata.fileMetadata.ios.bundle);
assert.ok(file.startsWith(dir+path.sep));
const bundle=fs.readFileSync(file);
for (const marker of [
  'sml-local-', 'sml-ios-settings-test', 'SMLVoiceLab', 'SML_IOS_NEARBY_R10',
  'TQFPEy1y', 'Filtro musica', 'Diagnostica iPhone', 'Secondo avviso', 'Ricalcola tempo con GPS',
]) {
  assert.ok(bundle.includes(Buffer.from(marker)) || bundle.includes(Buffer.from(marker,'utf16le')),
    'Schermata o funzione assente dal bundle iOS: '+marker);
}
assert.ok(!bundle.includes(Buffer.from('SML_DEV_SERVICE_KEY')),'Strumenti server inclusi nel client');
console.log('PASS R14 iOS export includes screens, voice, GPS, local reminders, invite and diagnostics ('+bundle.length+' bytes)');

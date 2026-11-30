const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const screen = fs.readFileSync('app/voice-protection.tsx', 'utf8').replace(/\r\n/g, '\n');
const start = screen.indexOf('  const refreshState = useCallback(async (showLoading = true) => {');
const end = screen.indexOf('  useEffect(\n    () =>\n      VoiceProtectionRuntime.onSettingsChanged', start);
assert.ok(start !== -1 && end > start);
const code = ts.transpileModule(screen.slice(start, end) + '\nexports.refresh = refreshState;', {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

let resolveRead;
let draft = 'original';
const stored = { enabled: false, expiresAt: null, passphrase: 'previously saved' };
const context = {
  exports: {}, userId: 'account-A', useCallback: fn => fn,
  refreshInFlightRef: { current: null }, refreshRequestedRef: { current: false },
  refreshGenerationRef: { current: 0 }, passphraseEditRevisionRef: { current: 0 },
  passphraseDraftDirtyRef: { current: false }, saveInFlightRef: { current: false },
  screenActiveRef: { current: true }, DEFAULT_VOICE_PROTECTION_SETTINGS: stored,
  loadSettingsWithTimeout: () => new Promise(resolve => { resolveRead = resolve; }),
  VoiceProtectionService: { isRunning: () => false },
  VoiceProtectionRuntime: { isRecognitionStopped: () => true, getRecognitionState: () => 'off' },
  setPassphraseDraft: value => { draft = value; },
  setSettings() {}, setMicrophoneState() {}, setLoadError() {}, setIsLoading() {}, setMessage() {},
  Date,
};
vm.runInNewContext(code, context);

(async () => {
  const first = context.exports.refresh(false);
  draft = 'new phrase';
  context.passphraseEditRevisionRef.current++;
  context.passphraseDraftDirtyRef.current = true;
  resolveRead(stored);
  await first;
  assert.equal(draft, 'new phrase', 'a pending refresh must preserve a new draft');

  const second = context.exports.refresh(false);
  resolveRead(stored);
  await second;
  assert.equal(draft, 'new phrase', 'later refreshes must preserve an unsaved draft');

  context.passphraseDraftDirtyRef.current = false;
  const third = context.exports.refresh(false);
  resolveRead(stored);
  await third;
  assert.equal(draft, stored.passphrase, 'after a confirmed save, stored value can refresh the field');
  const writes = [];
  let rendered, mic;
  context.setSettings = value => { rendered = value; };
  context.setMicrophoneState = value => { mic = value; };
  context.VoiceProtectionRuntime.getRecognitionState = () => 'sos_active';
  context.VoiceProtectionRuntime.isRecognitionStopped = () => false;
  context.VoiceProtectionRuntime.notifySettingsChanged = () => {};
  context.VoiceProtectionStorage = { save: async (_user, value) => { writes.push(value); } };
  context.runWithTimeout = promise => promise;
  context.VOICE_SETTINGS_SAVE_TIMEOUT_MS = 5000;
  const enabled = { ...stored, enabled: true };
  const refreshWith = async value => {
    const pending = context.exports.refresh(false);
    resolveRead(value);
    await pending;
  };
  await refreshWith(enabled);
  assert.equal(rendered.enabled, true, 'a missing service during SOS must preserve the enabled setting');
  assert.equal(mic, 'off');
  assert.equal(writes.length, 0);
  await refreshWith({ ...enabled, expiresAt: '2020-01-01T00:00:00Z' });
  assert.equal(writes[0].enabled, false, 'expiry still wins');
  context.VoiceProtectionRuntime.isRecognitionStopped = () => true;
  await refreshWith(enabled);
  assert.equal(writes[1].enabled, false, 'explicit stop still wins');
  console.log('PASS screen refresh preserves authorized recovery and honors expiry and OFF');
  console.log('PASS voice passphrase draft survives concurrent and later refreshes');
})().catch(error => { console.error(error); process.exitCode = 1; });

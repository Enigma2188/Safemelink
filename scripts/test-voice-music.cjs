const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture } = require('./test-voice-lifecycle.cjs');

const partial = (f, text, generation) => f.events.result({ isFinal: false,
  results: [{ transcript: text }], ...(generation ? { safemelinkGeneration: generation } : {}) });
const final = (f, texts) => f.events.result({ isFinal: true,
  results: texts.map(transcript => ({ transcript })) });
async function listening(run) {
  const f = fixture();
  try { await f.advance(250); f.enable(); await f.advance(300); await run(f); }
  finally { f.unmount(); await f.advance(300); }
}
const tests = [
  ['an empty final segment cancels a previous partial confirmation', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(300);
    f.events.nomatch();
    partial(f, 'test phrase');
    assert.equal(f.requests, 0, 'a new segment needs its own confirmation');
    await f.advance(300); partial(f, 'test phrase'); assert.equal(f.requests, 1);
  })],
  ['late or untagged nomatch events cannot cancel the current confirmation', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(300);
    f.events.nomatch({ safemelinkGeneration: 'old-session' });
    f.events.nomatch({ safemelinkGeneration: undefined });
    partial(f, 'test phrase'); assert.equal(f.requests, 1);
  })],
  ['empty and reordered primary partials require a new confirmation', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(300);
    f.events.result({ isFinal: false, results: [] });
    partial(f, 'test phrase'); assert.equal(f.requests, 0);
    await f.advance(300);
    f.events.result({ isFinal: false, results: [{ transcript: '' }, { transcript: 'test phrase' }] });
    partial(f, 'test phrase'); assert.equal(f.requests, 0);
    await f.advance(300); partial(f, 'test phrase'); assert.equal(f.requests, 1);
  })],
  ['complete phrase in repeated partials triggers before any final result', () => listening(async f => {
    partial(f, 'ora test phrase'); assert.equal(f.requests, 0);
    await f.advance(300); partial(f, 'ora test phrase aiutami');
    assert.equal(f.requests, 1, 'music must not require silence/end of speech');
    final(f, ['test phrase']); partial(f, 'test phrase');
    assert.equal(f.requests, 1, 'one SOS per recognition session');
  })],
  ['a single partial never triggers by timer alone', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(2500); assert.equal(f.requests, 0);
  })],
  ['incomplete phrases and unrelated music do not trigger', () => listening(async f => {
    for (const text of ['test', 'phrase', 'test phrases', 'test phrasebook', 'canzone']) {
      partial(f, text); await f.advance(300); partial(f, text); final(f, [text]);
    }
    assert.equal(f.requests, 0);
  })],
  ['a conflicting partial resets confirmation', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(300); partial(f, 'musica');
    partial(f, 'test phrase'); assert.equal(f.requests, 0);
    await f.advance(300); partial(f, 'test phrase'); assert.equal(f.requests, 1);
  })],
  ['too-fast and expired confirmations do not trigger', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(100); partial(f, 'test phrase');
    assert.equal(f.requests, 0);
    await f.advance(2001); partial(f, 'test phrase'); assert.equal(f.requests, 0);
    await f.advance(300); partial(f, 'test phrase'); assert.equal(f.requests, 1);
  })],
  ['second and third final alternatives are accepted independently', async () => {
    for (const index of [1, 2]) await listening(async f => {
      const texts = Array(index).fill('musica'); texts.push('ora test phrase');
      final(f, texts); assert.equal(f.requests, 1);
    });
  }],
  ['lower partial alternatives and fourth final alternative cannot trigger', () => listening(async f => {
    for (let i = 0; i < 2; i++) {
      f.events.result({ isFinal: false, results: [{ transcript: 'musica' }, { transcript: 'test phrase' }] });
      await f.advance(300);
    }
    final(f, ['uno', 'due', 'tre', 'test phrase']); assert.equal(f.requests, 0);
  })],
  ['OFF and stale sessions cannot complete a previous partial', () => listening(async f => {
    const old = f.generation;
    partial(f, 'test phrase'); f.disable(); await f.advance(300);
    partial(f, 'test phrase', old); assert.equal(f.requests, 0);
    f.enable(); await f.advance(300);
    partial(f, 'test phrase', old); partial(f, 'test phrase'); assert.equal(f.requests, 0);
    await f.advance(300); partial(f, 'test phrase'); assert.equal(f.requests, 1);
  })],
  ['changed account and missing foreground service reject partial triggers', async () => {
    for (const invalidate of [f => f.changeAccountBeforeEffects(), f => f.loseService()]) {
      await listening(async f => {
        partial(f, 'test phrase'); await f.advance(300); invalidate(f);
        partial(f, 'test phrase'); assert.equal(f.requests, 0);
      });
    }
  }],
  ['a changed passphrase does not inherit the previous partial', () => listening(async f => {
    const old = f.generation;
    partial(f, 'test phrase'); f.changePassphrase('new phrase'); await f.advance(300);
    partial(f, 'new phrase', old); partial(f, 'test phrase');
    partial(f, 'new phrase'); assert.equal(f.requests, 0);
    await f.advance(300); partial(f, 'new phrase'); assert.equal(f.requests, 1);
  })],
  ['partial recognition rearms once after a completed SOS is really closed', () => listening(async f => {
    partial(f, 'test phrase'); await f.advance(300); partial(f, 'test phrase');
    assert.equal(f.requests, 1);
    await f.advance(10000); assert.equal(f.runtime.claimDueSOS('account-A'), true);
    f.runtime.notifySOSExecutionStarted('account-A'); await f.advance(300);
    f.runtime.notifySOSCompleted('account-A', {event:{id:'music-sos',remoteSosId:'remote-music'}},
      f.runtime.getSOSAttempt('account-A').attemptId);
    f.runtime.finishSOSExecution(); await f.advance(1700);
    assert.equal(f.starts, 1, 'completion alone cannot rearm');
    f.runtime.notifySOSClosed('account-A', 'music-sos');
    f.runtime.notifySOSClosed('account-A', 'music-sos'); await f.advance(2000);
    assert.equal(f.starts, 2);
    partial(f, 'test phrase'); assert.equal(f.requests, 1);
    await f.advance(300); partial(f, 'test phrase'); final(f, ['test phrase']);
    assert.equal(f.requests, 2, 'new emergency once, even before the old cooldown elapsed');
  })],
  ['actual config plugin updates both native files and is idempotent', async () => {
    await withPluginFixture(async ({ run, serviceFile, recorderFile, service, recorder }) => {
      await run();
      const changedService = fs.readFileSync(serviceFile, 'utf8');
      const changedRecorder = fs.readFileSync(recorderFile, 'utf8');
      assert.notEqual(changedService, service);
      assert.notEqual(changedRecorder, recorder, 'plugin must actually install the third constructor parameter');
      assert.ok(changedService.includes('ExpoAudioRecorder(reactContext, null, options.androidIntentOptions?.containsKey("safemelinkGeneration") == true)'));
      assert.ok(changedRecorder.includes('private val suppressNoise: Boolean = false'));
      assert.ok(changedRecorder.includes('NoiseSuppressor.create(audioSessionId)'));
      assert.ok(changedRecorder.includes('noiseSuppressor?.release()'));
      assert.ok(changedService.includes('"results" to partialResultsList, "isFinal" to false'),
        'protection sessions must receive empty partials and the original hypothesis order');
      await run();
      assert.equal(fs.readFileSync(serviceFile, 'utf8'), changedService);
      assert.equal(fs.readFileSync(recorderFile, 'utf8'), changedRecorder);
    });
  }],
  ['incompatible recorder stops the plugin before either native file is written', async () => {
    await withPluginFixture(async ({ run, serviceFile, recorderFile, service, recorder }) => {
      const incompatible = recorder.replace('this.startRecording()', '// incompatible upstream API');
      fs.writeFileSync(recorderFile, incompatible);
      await assert.rejects(run, /Review Android speech recorder/);
      assert.equal(fs.readFileSync(serviceFile, 'utf8'), service);
      assert.equal(fs.readFileSync(recorderFile, 'utf8'), incompatible);
    });
  }],
  ['plugin repairs the service-only native state left by R2', async () => {
    await withPluginFixture(async ({ run, serviceFile, recorderFile, service }) => {
      const { patchLocalRecognizer } = require('../plugins/withLocalSpeechRecognition.cjs');
      const serviceOnly = patchLocalRecognizer(service);
      fs.writeFileSync(serviceFile, serviceOnly);
      await run();
      assert.equal(fs.readFileSync(serviceFile, 'utf8'), serviceOnly);
      assert.ok(fs.readFileSync(recorderFile, 'utf8').includes('private val suppressNoise: Boolean = false'));
    });
  }],
];

async function withPluginFixture(runTest) {
  // Keep disposable fixtures on the project's drive unless explicitly redirected.
  const parent = process.env.SAFEMELINK_TEST_TMP || path.join(process.cwd(), '.test-tmp');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'sml-music-'));
  try {
    const sourceRoot = path.dirname(require.resolve('expo-speech-recognition/package.json'));
    const packageRoot = path.join(root, 'node_modules/expo-speech-recognition');
    const nativeRelative = 'android/src/main/java/expo/modules/speechrecognition';
    fs.mkdirSync(path.join(packageRoot, nativeRelative), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, 'package.json'), path.join(packageRoot, 'package.json'));
    const serviceFile = path.join(packageRoot, nativeRelative, 'ExpoSpeechService.kt');
    const recorderFile = path.join(packageRoot, nativeRelative, 'ExpoAudioRecorder.kt');
    const service = fs.readFileSync(path.join(sourceRoot, nativeRelative, 'ExpoSpeechService.kt'), 'utf8');
    const recorder = fs.readFileSync(path.join(sourceRoot, nativeRelative, 'ExpoAudioRecorder.kt'), 'utf8');
    fs.writeFileSync(serviceFile, service); fs.writeFileSync(recorderFile, recorder);
    let action;
    const module = { exports: {} };
    // Stub only Expo's registration API, execute the real plugin callback and filesystem writes.
    const pluginRequire = name => name === '@expo/config-plugins'
      ? { withDangerousMod(config, [, callback]) { action = callback; return config; } }
      : require(name);
    pluginRequire.resolve = require.resolve;
    vm.runInNewContext(fs.readFileSync('plugins/withLocalSpeechRecognition.cjs', 'utf8'),
      { module, exports: module.exports, require: pluginRequire });
    module.exports({}); assert.equal(typeof action, 'function');
    await runTest({ run: () => action({ modRequest: { projectRoot: root } }),
      serviceFile, recorderFile, service, recorder });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

(async () => {
  for (const [name, run] of tests) { await run(); console.log('PASS ' + name); }
  console.log('Synthetic recognition events and real native-source transformation only; no microphone, APK or SOS delivery.');
})().catch(error => { console.error(error); process.exitCode = 1; });

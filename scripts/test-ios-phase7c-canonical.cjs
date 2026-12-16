const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const { createHash } = require('node:crypto');
// Approved pre-client checkpoint; content comparisons must never use mobile HEAD.
const IOS_CLIENT_BASELINE = '0d9a9917bfecf176cd3252c41deb26a47fd87a28';
const APPROVED_IOS_FILES = new Set([
  ".easignore",
  "IOS_PHASE7C_CLIENT.md",
  "IOS_PREBUILD_CLIENT_WATCHDOG.md",
  "IOS_WATCHDOG_COMPLETION.md",
  "IOS_WATCHDOG_V2_PILOT.md",
  "app.json",
  "app/(tabs)/index.tsx",
  "app/_layout.tsx",
  "backend/auth/AuthProvider.tsx",
  "backend/database.types.ts",
  "backend/functions/SOSPushService.ts",
  "backend/repositories/IOSCanonicalSOSRepository.ts",
  "backend/repositories/IOSWatchdogRepository.ts",
  "components/IOSWatchdogLifecycle.tsx",
  "components/IOSWatchdogPanel.tsx",
  "eas.json",
  "scripts/activate-watchdog-v2-pilot.sql",
  "scripts/audit-static-checks.cjs",
  "scripts/inspect-safety-sos-v2-state.sql",
  "scripts/inspect-watchdog-v2-pilot.sql",
  "scripts/stop-watchdog-v2-pilot.sql",
  "scripts/test-ios-phase7c-canonical.cjs",
  "scripts/test-ios-phase7c-client.cjs",
  "scripts/test-ios-watchdog-client.cjs",
  "scripts/test-ios-watchdog-completion.cjs",
  "scripts/test-ios-watchdog-v2-runner.cjs",
  "scripts/test-safety-sos-recovery.cjs",
  "scripts/test-watchdog-dual-interval-development.sql",
  "scripts/test-watchdog-v2-isolation-development.sql",
  "scripts/test-watchdog-v2-reversible-development.sql",
  "scripts/test-watchdog-v2-reversible-package.cjs",
  "services/IOSAccountSafetyBarrier.ts",
  "services/IOSCanonicalSOSContract.ts",
  "services/IOSCanonicalSOSGate.ts",
  "services/IOSCanonicalSOSService.ts",
  "services/IOSLogoutSafety.ts",
  "services/IOSWatchdogContract.ts",
  "services/IOSWatchdogGate.ts",
  "services/IOSWatchdogNotifications.ts",
  "services/IOSWatchdogRuntime.ts",
  "services/SOSService.ts",
  "supabase/functions/_shared/safetyWatchdogV2Runner.ts",
  "supabase/migrations/20261009120000_watchdog_repeat_interval_and_recovery.sql",
  "supabase/migrations/20261009123000_watchdog_v2_isolated_runner.sql"
]);
// Exempt these UNTRACKED local tools only, never staged/committed changes.
const LOCAL_ONLY_UNTRACKED = new Set([
  'tools/run-supabase-dev-sql.ps1', 'tools/test-phase7c-dev-auth.ps1',
]);
// Reviewed LF-normalized iOS additions and shared patches. A filename allowlist
// alone must not permit arbitrary Android/shared changes inside an approved file.
// Future changes to these fingerprints require separate explicit review.
const APPROVED_CLIENT_SHA256 = {
  "backend/repositories/IOSCanonicalSOSRepository.ts": "46c0b2544a96b0d9386defa97c219092b1e3536a94b99e880d43ae11322822fb",
  "backend/repositories/IOSWatchdogRepository.ts": "8621339a9ca6b0851977e65476d24c276b55d6d22a3cda9474ab7a2ac0dbc481",
  "components/IOSWatchdogLifecycle.tsx": "02aa8a84fd3edd59dd657d4fc2605988f4f7446d6769beab111adb5a9ca0914a",
  "components/IOSWatchdogPanel.tsx": "2e072947a3c3f78cb310d554c8ec908b6bcb20555791c301513fb7de359aed9f",
  "services/IOSAccountSafetyBarrier.ts": "99317c4caec7c4f0bbdf44356909114288ba3fe8dc5d79a4160a1623e18ffd41",
  "services/IOSCanonicalSOSContract.ts": "1b8b9f700b4ed15fde4da994facc115952cc8c651b9f8e6451b0324360334abe",
  "services/IOSCanonicalSOSGate.ts": "d8a45b2df17a41d100d7d7abbe8d44dcd895cd2cd2b63e5bea4e71a16e7bf49f",
  "services/IOSCanonicalSOSService.ts": "510e3d3b83a0bbf95e596981ebdbbc2264f93137699485a99a19bed5be21888f",
  "services/IOSLogoutSafety.ts": "a56d350bfbbc9aaac0cad1a9310f3f4a64e436e809cfc7be403431e83edc961b",
  "services/IOSWatchdogContract.ts": "da4f9aeaf635a8df1b4c67fd3c2c6ccb2514dad3b56ac24a59b2694a29a4f8e8",
  "services/IOSWatchdogGate.ts": "5ef9550aa8ab35977ae2936efbe50cf8447a4177232fd24c5fa7e402c5ccf048",
  "services/IOSWatchdogNotifications.ts": "2b0e643f3b069fc2e45872552e03a1839238ddd522fa1f777614574a0d01d908",
  "services/IOSWatchdogRuntime.ts": "0b0686648566de3e008278e5b2276c5e39d67fd8d277e102978315d8af1a5c6b",
  "app/(tabs)/index.tsx": "b76dee0a62b367283cd8fc210ae44c1b8f8de438ba67f289e8e40c5040365f7f",
  "backend/database.types.ts": "569bf5f37294b8b72db0029f69ded17a8a6e401bba22b5b54804add81ecadd0e",
  "backend/functions/SOSPushService.ts": "08efd6ee23c97448b7a5c9b5e99f45335725a692625e3578844a950f752469f7"
};
const realGit = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const realRead = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

const path = 'supabase/migrations/20261003120000_safety_sos_canonical_v2.sql';
const sql = fs.readFileSync(path, 'utf8');
const body = (name) => {
  const found = sql.match(new RegExp(`create function public\\.${name}\\([\\s\\S]*?as \\$\\$([\\s\\S]*?)\\$\\$;`));
  assert.ok(found, name);
  return found[1];
};
let passed = 0;
const check = (name, test) => { test(); passed++; console.log(`STATIC PASS: ${name}`); };
check('incremental transaction, no legacy SOS guard / no scheduler / no replace', () => {
  assert.match(sql, /^begin;/);
  assert.match(sql, /commit;\s*$/);
  assert.doesNotMatch(sql, /create or replace|alter table public\.sos\b|on public\.sos\b|cron\.schedule|net\.http|Deno\.serve/i);
  assert.doesNotMatch(sql, /update public\.safety_sos_operations|insert into public\.safety_sos_operations/);
});
check('empty allowlist; no client can self-enable', () => {
  assert.match(sql, /enabled boolean not null default false/);
  assert.doesNotMatch(sql, /insert into public\.safety_sos_v2_accounts/);
  assert.match(body('safety_sos_v2_lock_account'), /a\.user_id = p_user_id and a\.enabled/);
  assert.equal((sql.match(/enable row level security/g) || []).length, 3);
  assert.match(sql, /public\.safety_watchdog_v2_resolutions from public, anon, authenticated, service_role/);
});
check('common account lock before session before operation before SOS/outbox', () => {
  const core = body('safety_sos_v2_create_or_reuse');
  const ordered = ['perform public.safety_sos_v2_lock_account', 'select w.* into v_session',
    'for v_operation_lock in', 'select j.* into v_operation', 'select s.* into v_sos',
    'insert into public.sos', 'update public.safety_watchdog_outbox'];
  ordered.forEach((text, i) => { assert.ok(core.includes(text)); if (i) assert.ok(core.indexOf(text) > core.indexOf(ordered[i - 1])); });
  for (const name of ['process_safety_watchdog_v2', 'finish_my_sos_v2']) {
    const b = body(name);
    assert.ok(b.indexOf('safety_sos_v2_lock_account') < b.indexOf('for update'));
  }
  assert.match(body('safety_sos_v2_lock_account'), /pg_try_advisory_xact_lock\(hashtextextended\('watchdog-owner:'/);
  assert.match(core, /pg_try_advisory_xact_lock/);
  assert.match(core, /errcode = '40001'/);
});
check('manual derives owner; worker bounded to one account; same core', () => {
  assert.match(body('create_or_reuse_my_sos_v2'), /safety_sos_v2_create_or_reuse\(auth\.uid\(\)/);
  assert.match(body('process_safety_watchdog_v2'), /safety_sos_v2_create_or_reuse\(v_owner/);
  assert.doesNotMatch(body('process_safety_watchdog_v2'), /\bloop\b/);
  assert.match(body('process_safety_watchdog_v2'), /for update skip locked/);
});
check('journal unique operation, multiple operations per SOS, immutable association', () => {
  assert.match(sql, /operation_id uuid primary key/);
  assert.match(sql, /canonical_sos_id uuid not null,/);
  assert.doesNotMatch(sql, /canonical_sos_id uuid not null unique/);
  assert.match(sql, /before update on public\.safety_sos_v2_operations/);
  assert.match(body('safety_sos_v2_create_or_reuse'), /j\.user_id <> p_user_id/);
});
check('replay terminal/missing never resurrects; reuse never updates SOS', () => {
  const b = body('safety_sos_v2_create_or_reuse');
  assert.ok(b.indexOf("'outcome','replayed'") < b.indexOf('insert into public.sos'));
  assert.match(b, /when not found then 'missing'/);
  assert.match(b, /when v_sos\.status in \('open','accepted'\) then 'active' else 'terminal'/);
  assert.match(b, /'status',v_sos\.status/);
  assert.doesNotMatch(b, /update public\.sos\b/);
});
check('ABSORBED not CANCELLED, stable resolution, no late T2', () => {
  const b = body('safety_sos_v2_create_or_reuse');
  assert.match(b, /then 'ESCALATED' else 'ABSORBED'/);
  assert.match(b, /v_session\.operation_id,p_user_id,v_sos\.id,'watchdog','reused_active'/);
  assert.match(body('process_safety_watchdog_v2'), /v_session\.state not in \('ACTIVE','AWAITING_CONFIRMATION'\)/);
  assert.match(body('finish_my_sos_v2'), /public\.close_my_sos\(p_sos_id\)/);
});
check('dispatch only for newly created watchdog SOS, original outbox reused', () => {
  assert.match(body('safety_sos_v2_create_or_reuse'), /p_origin = 'watchdog' and v_result = 'created'/);
  assert.match(body('safety_sos_v2_create_or_reuse'), /insert into public\.safety_watchdog_outbox/);
  assert.doesNotMatch(sql, /update public\.safety_watchdog_deliveries/);
});
check('six secure functions; grants are explicit', () => {
  assert.equal((sql.match(/security definer set search_path = pg_catalog, pg_temp/g) || []).length, 6);
  assert.match(sql, /public\.finish_my_sos_v2\(uuid,text\) to authenticated/);
  assert.match(sql, /public\.process_safety_watchdog_v2\(uuid\) to service_role/);
  assert.doesNotMatch(sql, /grant execute[^;]*safety_sos_v2_create_or_reuse/s);
});
check('development rollback and complete two-connection variants', () => {
  const runtime = fs.readFileSync('scripts/test-safety-sos-v2-development.sql', 'utf8');
  assert.match(runtime, /rollback;\s*$/);
  for (const label of ['Response-lost replay failed', 'Cross-account operation reused', 'Accepted reset', 'Resurrection', 'Late escalation', 'Dispatch dedupe']) assert.ok(runtime.includes(label));
  for (const ending of ['commit', 'rollback']) assert.match(fs.readFileSync(`scripts/safety-sos-v2-concurrency-a-${ending}.sql`, 'utf8'), new RegExp(`${ending};\\s*$`));
  for (const tab of ['a', 'b']) {
    const lockTest = fs.readFileSync(`scripts/safety-sos-v2-lock-order-${tab}.sql`, 'utf8');
    assert.match(lockTest, /when serialization_failure/);
    assert.match(lockTest, /rollback;\s*$/);
  }
  const b = fs.readFileSync('scripts/safety-sos-v2-concurrency-b.sql', 'utf8');
  assert.match(b, /when serialization_failure/);
  assert.match(b, /commit;\s*select pg_sleep\(18\);\s*begin;/);
  const setup = fs.readFileSync('scripts/safety-sos-v2-concurrency-setup.sql', 'utf8');
  for (const scenario of ['manual_first', 'watchdog_first', 'same_operation', 'different_operations', 'cross_account', 'closure_first']) assert.ok(setup.includes(scenario));
});
function verifyApprovedIOSChanges({ git = realGit, read = realRead } = {}) {
  try { git(['cat-file', '-e', IOS_CLIENT_BASELINE + '^{commit}']); }
  catch { throw new Error('Approved immutable baseline unavailable: ' + IOS_CLIENT_BASELINE); }
  try {
    // HEAD is used only for ancestry, not as a content baseline.
    git(['merge-base', '--is-ancestor', IOS_CLIENT_BASELINE, 'HEAD']);
  } catch { throw new Error('Approved immutable baseline is not an ancestor of the current checkout'); }
  assert.equal(APPROVED_IOS_FILES.size, 44, 'Reviewed commit allowlist must remain explicit');
  const changed = git(['-c', 'core.quotepath=false', 'diff', '--name-only', '-z', IOS_CLIENT_BASELINE, '--']);
  for (const file of changed.split('\0').filter(Boolean)) {
    assert.ok(APPROVED_IOS_FILES.has(file), 'Outside approved iOS allowlist: ' + file);
  }
  const untracked = git(['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard', '-z']);
  for (const file of untracked.split('\0').filter(Boolean)) {
    assert.ok(APPROVED_IOS_FILES.has(file) || LOCAL_ONLY_UNTRACKED.has(file),
      'Outside approved iOS allowlist: ' + file);
  }
  const before = (file) => git(['show', IOS_CLIENT_BASELINE + ':' + file]).replace(/\r\n/g, '\n');
  const appConfig = JSON.parse(read('app.json'));
  const originalConfig = JSON.parse(before('app.json'));
  assert.deepEqual(appConfig.expo.ios.infoPlist.LSApplicationQueriesSchemes, ['sms']);
  const withoutIOSComposerQuery = structuredClone(appConfig);
  delete withoutIOSComposerQuery.expo.ios.infoPlist.LSApplicationQueriesSchemes;
  assert.deepEqual(withoutIOSComposerQuery, originalConfig, 'only iOS composer query config may change');
  const rootWithoutIOSWatchdog = read('app/_layout.tsx')
    .replace(/import \{ (?:IOSWatchdogLifecycle|isIOSWatchdogEnabled) \} from[^\n]*\n/g, '')
    .replace('        {isIOSWatchdogEnabled() && <IOSWatchdogLifecycle />}\n', '');
  assert.equal(rootWithoutIOSWatchdog, before('app/_layout.tsx'), 'root Android tree exactly unchanged');
  assert.match(read('services/IOSWatchdogGate.ts'), /IOS_WATCHDOG_CLIENT_ENABLED = false/);
  for (const file of ['backend/repositories/SOSRepository.ts', 'services/SOSLiveLocationService.ts',
    'services/SafetyExpirationRuntime.ts', 'services/SOSAutomaticSmsService.ts',
    'services/VoiceProtectionRuntime.ts', 'services/SOSLaunchRuntime.ts']) assert.equal(read(file), before(file));
  const service = read('services/SOSService.ts')
    .replace(/import \{ (?:isIOSCanonicalSOSEnabled|IOSCanonicalSOSService) \} from[^\n]*\n/g, '')
    .replace('  canonicalV2?: true;\n', '')
    .replace('    if (isIOSCanonicalSOSEnabled()) {\n      return IOSCanonicalSOSService.complete(expectedUserId, options.escalationOperationId);\n    }\n', '');
  assert.equal(service, before('services/SOSService.ts'), 'legacy SOS body byte-for-byte');
  const auth = read('backend/auth/AuthProvider.tsx')
    .replace('useMemo, useRef, useState', 'useMemo, useState')
    .replace('import { Alert, AppState }', 'import { AppState }')
    .replace('  const iosLogoutInFlight = useRef(false);\n', '')
    .replace("          if (isIOSCanonicalSOSEnabled()) Alert.alert('Disconnessione sospesa', 'Sei offline: lo stato di protezione server non è confermato. Riconnettiti prima di disconnetterti.');\n", '')
    .replace('        if (isIOSCanonicalSOSEnabled()) {\n          if (iosLogoutInFlight.current) return;\n          iosLogoutInFlight.current = true;\n        }\n', '')
    .replace(/import \{ (?:isIOSCanonicalSOSEnabled|IOSLogoutSafety) \} from[^\n]*\n/g, '')
    .replace('            if (isIOSCanonicalSOSEnabled()) await IOSLogoutSafety.prepare(session.user.id);\n', '')
    .replace("          if (isIOSCanonicalSOSEnabled()) {\n            const notice = logoutError instanceof Error ? logoutError.message : 'Stato server non confermato. Disconnessione sospesa.';\n            setError(notice);\n            Alert.alert('Disconnessione sospesa', notice);\n          } else setError(getErrorMessage(logoutError));", '          setError(getErrorMessage(logoutError));')
    .replace('          if (isIOSCanonicalSOSEnabled() && session) IOSLogoutSafety.release(session.user.id);\n', '')
    .replace('          if (isIOSCanonicalSOSEnabled()) iosLogoutInFlight.current = false;\n', '');
  assert.equal(auth, before('backend/auth/AuthProvider.tsx'), 'Android auth/logout exactly unchanged after stripping gated iOS path');
  assert.match(read('services/IOSCanonicalSOSGate.ts'), /IOS_CANONICAL_SOS_V2_ENABLED = false/);
  assert.match(read('services/IOSCanonicalSOSGate.ts'), /Platform.OS === 'ios'/);
  for (const [file, expected] of Object.entries(APPROVED_CLIENT_SHA256)) {
    assert.equal(createHash('sha256').update(read(file)).digest('hex'), expected,
      'Unapproved client/shared content: ' + file);
  }
}

check('Android legacy paths and applied migrations unchanged; immutable iOS baseline', () => {
  verifyApprovedIOSChanges();
});
const postCommitGit = (args) => {
  if (args.includes('diff')) return [...APPROVED_IOS_FILES].join('\0') + '\0';
  if (args.includes('ls-files')) return [...LOCAL_ONLY_UNTRACKED].join('\0') + '\0';
  if (args[0] === 'show' && args[1]?.startsWith('HEAD:')) return realRead(args[1].slice(5));
  // All 44 feature files are now committed; baseline objects remain immutable.
  return realGit(args);
};
check('post-consolidation simulation: 44 committed files and two untracked local tools', () => {
  verifyApprovedIOSChanges({ git: postCommitGit });
});
const withReadMutation = (target) => (file) => realRead(file) + (file === target ? '\n// forbidden regression\n' : '');
const withExtraChange = (file) => (args) =>
  args.includes('diff') ? postCommitGit(args) + file + '\0' : postCommitGit(args);
check('negative: forbidden Android native change is rejected', () => {
  assert.throws(() => verifyApprovedIOSChanges({ git: withExtraChange(
    'modules/safemelink-safety/android/src/main/java/com/tiziano/safemelink/safety/SafetyDeadlineStore.kt',
  ) }), /Outside approved iOS allowlist/);
});
check('negative: changed legacy SOS repository is rejected', () => {
  assert.throws(() => verifyApprovedIOSChanges({
    read: withReadMutation('backend/repositories/SOSRepository.ts'),
  }), assert.AssertionError);
});
check('negative: changed legacy SOS body is rejected', () => {
  assert.throws(() => verifyApprovedIOSChanges({
    read: withReadMutation('services/SOSService.ts'),
  }), /legacy SOS body byte-for-byte/);
});
check('negative: Android/shared Home mutation within an allowed filename is rejected', () => {
  assert.throws(() => verifyApprovedIOSChanges({
    read: withReadMutation('app/(tabs)/index.tsx'),
  }), /Unapproved client\/shared content/);
});
check('negative: change outside the explicit allowlist is rejected', () => {
  assert.throws(() => verifyApprovedIOSChanges({ git: withExtraChange('unapproved-phase9-change.txt') }),
    /Outside approved iOS allowlist/);
});
check('negative: local tools cannot enter the commit', () => {
  assert.throws(() => verifyApprovedIOSChanges({ git: withExtraChange('tools/run-supabase-dev-sql.ps1') }),
    /Outside approved iOS allowlist/);
});
check('negative: unexpected untracked file is rejected', () => {
  assert.throws(() => verifyApprovedIOSChanges({
    git: (args) => args.includes('ls-files')
      ? postCommitGit(args) + 'unexpected-local-file.txt\0' : postCommitGit(args),
  }), /Outside approved iOS allowlist/);
});
check('negative: either enabled security gate is rejected', () => {
  for (const target of ['services/IOSCanonicalSOSGate.ts', 'services/IOSWatchdogGate.ts']) {
    assert.throws(() => verifyApprovedIOSChanges({
      read: (file) => file === target ? realRead(file).replace('_ENABLED = false', '_ENABLED = true') : realRead(file),
    }), assert.AssertionError);
  }
});
check('negative: missing immutable baseline fails closed', () => {
  assert.throws(() => verifyApprovedIOSChanges({
    git: (args) => { if (args[0] === 'cat-file') throw new Error('Simulated missing object'); return postCommitGit(args); },
  }), /Approved immutable baseline unavailable/);
});

console.log(`PASS: ${passed} Phase 7C static checks. NOT a PostgreSQL/concurrency runtime certification.`);

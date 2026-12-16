# Isolated iOS/V2 Development runner — 2026-10-09

Branch `ios/phase-1-shell`, HEAD `0d9a9917bfecf176cd3252c41deb26a47fd87a28`.
All 34 initial working-tree files preserved. No Android/main/Production changes.

## Status: LOCAL PACKAGE, REMOTE ISOLATION VALIDATION BLOCKED

New migration `20261009123000_watchdog_v2_isolated_runner.sql` is NOT applied.
The attempted DDL + fixture BEGIN/ROLLBACK execution was rejected BEFORE execution
by the tool safety reviewer: explicit permission for new remote schema/functions/
grants is required, even inside a reversible test. No workaround was attempted.
Existing dual-interval and canonical Phase 7C transactional regressions PASS on
Development, using only dedicated A/B accounts. No transport/delivery ran.

Required next authorization: execute the new migration DDL and the isolated test
in ONE Development transaction ending ROLLBACK, with no permanent installation,
cron, consumer or delivery. If PASS, separately decide permanent migration apply.
Do not label PostgreSQL allowlist isolation PASS until that test actually passes.

Final local checks PASS: TypeScript, full ESLint zero warnings, canonical/client,
watchdog client/completion/runner mocks, original worker mocks, SOS recovery/launch,
iOS Live Tracking/notifications/readiness/boundary, static audits, Android non-build
validation, Expo config and diff check. Candidate-file secret/artifact/merge-marker
scan PASS. Final read-only Development inspect: every test counter=0, fixture=false,
active test SOS=0, enabled accounts=0, active watchdog jobs=0; runner objects absent.

## Dedicated path

- Private unscheduled `safetyWatchdogV2Runner.ts`; no deployed endpoint/import from
  the app. Default `enabled !== true` makes no RPC or token/transport call.
- Fixed HTTPS Development hostname; explicit UUID pilot account.
- Dedicated server control singleton: processor/consumer false, pilot null.
  Only privileged operators can edit it. No client/service-role table grants.
- Session provenance table populated ONLY by V2 start. Existing sessions are NOT
  backfilled. A legacy session retry cannot be promoted to a V2 session.
- Every worker RPC requires the chosen pilot, enabled V2 allowlist and operational
  gate. Account advisory try-lock and shared control/account row locks serialize
  the operation against disable. Busy PG transactions receive bounded fresh-RPC
  retry; HTTP uncertainty is NOT retried.
- Processor chooses at most one due marked session for ONE owner per transaction,
  then calls the existing canonical processor. No cross-owner batch inversion.
- Outbox/delivery claims, stale-lease quarantine, stage, finish and reconciliation
  filter owner AND V2 provenance. SOS dispatch also requires the matching immutable
  resolution/operation, watchdog origin and original `created` result.
- Generic consumer source unchanged. A scoped adapter maps ALL mutating worker
  RPCs to dedicated V2 names, including recipient preparation and SOS reservations.
  No global legacy claim/reconcile may be called. Current token authorization and
  conservative UNKNOWN/send journal semantics remain those of the existing worker.
- Bounds: at most 5 stage candidates + 20 per-device sends per runner invocation;
  three DB attempts only for 40001/40P01. One send uses the existing 15s timeout.
  Provider acceptance is never described as handset delivery.

## SQL verification and activation — PREPARED, NOT EXECUTED

`test-watchdog-v2-isolation-development.sql` is a complete BEGIN/ROLLBACK fixture
test. Only `phase7c-test-a@example.com` and `phase7c-test-b@example.com` are selected.
It checks gate OFF, enabled/disabled/absent/other pilot, exclusion of same-account
legacy sessions, byte-identical foreign stale outbox/deliveries, T1 stage/UNKNOWN
without actual transport, T2/retry/canonical replay and ABSORBED. It never calls
prepare_sos_delivery and never sends push/SMS. New DDL can be included before the
fixture body inside the SAME outer transaction, without COMMIT/NOTIFY.

After separate installation + pilot approval:

1. Read-only clean preflight/catalog/ACL/provenance. Dedicated account only; no
   Android legacy client may use it. Both client binary gates currently stay OFF.
2. `activate-watchdog-v2-pilot.sql`: complete future processor activation, cadence
   `10 seconds`, SINGLE pilot. A literal false authorization guard prevents an
   accidental run. It installs no consumer and keeps consumer gate OFF.
3. A separately authorized secure host must invoke the private runner with explicit
   `enabled:true`, selected pilot UUID and service-role server client. Never expose
   its credentials to the iPhone. No host/endpoint/secret/deployment created here.
4. Only after host/security/transport review, authorize consumer control explicitly:

```sql
begin;
set local lock_timeout='3s';
do $$ declare authorized boolean:=false; begin
 if not authorized then raise exception 'Consumer activation requires separate approval'; end if;
 if not exists(select 1 from public.safety_watchdog_v2_runner_control c
   join public.safety_sos_v2_accounts a on a.user_id=c.pilot_user_id and a.enabled
   join auth.users u on u.id=a.user_id
   where c.singleton and c.processor_enabled and u.email='phase7c-test-a@example.com')
 then raise exception 'Dedicated pilot unavailable'; end if;
 update public.safety_watchdog_v2_runner_control c set consumer_enabled=true where c.singleton;
end $$;
commit;
```

5. `inspect-watchdog-v2-pilot.sql` is READ ONLY: control, enabled count, due age,
   aggregate journal states, cadence and last 20 job success/error statuses.
   Alert on consecutive cron failures, due age >2 cadences, stalled CLAIMED leases,
   FAILED/UNKNOWN events, or unexpected allowlist/provenance. Inspect secure host
   errors separately (no tokens/location/PII logs); cron covers processor only.
6. Emergency stop: `stop-watchdog-v2-pilot.sql` disables both DB gates and unschedules
   ONLY the named pilot job; separately stop the secure host. An already committed
   ATTEMPTED external send cannot be recalled. Stop waits for bounded DB work;
   retry a reported lock timeout, do not claim STOP before successful response.
7. Operational rollback keeps schema/journals and disables gates/job/host. Explicitly
   reconcile/close/cancel test emergencies before removing account eligibility.
   Never reset dispatch/generation or resend UNKNOWN. No destructive schema rollback.
8. Test cleanup is ROLLBACK, not arbitrary deletion. For future persistent pilot,
   identify exact fixture operation/session/SOS IDs and use reviewed cleanup;
   no general DELETE is provided. Final inspect must show no test residues, enabled
   accounts or watchdog jobs. Keep journals for real emergencies.

## Non-regression / remaining blockers

No original migration, generic processor/consumer, Android runtime or direct
SOS INSERT changed. New migration replaces ONLY dedicated V2 start to journal
provenance. Legacy start signature/body, confirmation intervals and T1/T2 unchanged.
Old V2 rows are deliberately not auto-adopted; reconcile them before installation
if any exist. Development preflight currently reports zero rows.

Global V2/watchdog rollout remains BLOCKED by legacy Android manual writer race.
Controlled iOS pilot is only preparable with dedicated accounts never used by a
legacy Android app. Backend cannot infer installed client type; operator isolation
is mandatory and is not a solution to the global race.

Before first iPhone pilot: explicit reversible SQL validation; installation/secure
runner approval; Apple team/signing/device registration/APNs; native permission,
background/locked/force-quit tests. A default-OFF binary can test ordinary iOS
functions, but NOT automatic watchdog escalation. No build/deploy was performed.

## Full working-tree classification (initial A = pre-existing; category B/C/D)

All entries below were present before this phase unless category E. Mixed files
are classified by their principal role; prior modifications are preserved.

| Category | Files |
| --- | --- |
| B — Phase 7C client | `app/(tabs)/index.tsx`, `backend/database.types.ts`, `backend/functions/SOSPushService.ts`, `services/SOSService.ts`, `IOS_PHASE7C_CLIENT.md`, `backend/repositories/IOSCanonicalSOSRepository.ts`, `services/IOSCanonicalSOSContract.ts`, `services/IOSCanonicalSOSGate.ts`, `services/IOSCanonicalSOSService.ts`, `scripts/test-ios-phase7c-canonical.cjs`, `scripts/test-ios-phase7c-client.cjs`, `scripts/test-safety-sos-recovery.cjs`, `scripts/inspect-safety-sos-v2-state.sql` |
| C — pre-build iOS | `app.json`, `app/_layout.tsx`, `backend/auth/AuthProvider.tsx`, `scripts/audit-static-checks.cjs`, `IOS_PREBUILD_CLIENT_WATCHDOG.md`, `IOS_WATCHDOG_COMPLETION.md`, `backend/repositories/IOSWatchdogRepository.ts`, `components/IOSWatchdogLifecycle.tsx`, `components/IOSWatchdogPanel.tsx`, `services/IOSAccountSafetyBarrier.ts`, `services/IOSLogoutSafety.ts`, `services/IOSWatchdogContract.ts`, `services/IOSWatchdogGate.ts`, `services/IOSWatchdogNotifications.ts`, `services/IOSWatchdogRuntime.ts`, `scripts/test-ios-watchdog-client.cjs`, `scripts/test-ios-watchdog-completion.cjs` |
| D — dual interval | `supabase/migrations/20261009120000_watchdog_repeat_interval_and_recovery.sql`, `scripts/test-watchdog-dual-interval-development.sql` |
| E — isolated V2 runner, NEW | `supabase/migrations/20261009123000_watchdog_v2_isolated_runner.sql`, `supabase/functions/_shared/safetyWatchdogV2Runner.ts`, `scripts/test-ios-watchdog-v2-runner.cjs`, `scripts/test-watchdog-v2-isolation-development.sql`, `scripts/activate-watchdog-v2-pilot.sql`, `scripts/stop-watchdog-v2-pilot.sql`, `scripts/inspect-watchdog-v2-pilot.sql`, `IOS_WATCHDOG_V2_PILOT.md` |
| F — local tools, DO NOT COMMIT | `tools/run-supabase-dev-sql.ps1`, `tools/test-phase7c-dev-auth.ps1` |

Candidate commit: B+C+D+E only, after review and explicit authorization. Exclude F,
all environment/credential files, .expo/cache/log/APK/provisioning/native generated
artifacts. No commit performed. Expected tree: 42 files (10 tracked +32 untracked).

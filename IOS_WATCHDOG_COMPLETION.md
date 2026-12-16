# iOS watchdog dual interval / pre-build completion — 2026-10-09

## Scope and actual status

Branch ios/phase-1-shell; base 0d9a9917bfecf176cd3252c41deb26a47fd87a28.
All prior work preserved. No Android runtime, legacy SOS insert, workflow,
native module, main or Android branch changed. Both literal client gates OFF;
Development allowlist empty, scheduler/consumer OFF. No build/commit/push/deploy.

This supersedes the interval, discovery and UI-binding TODOs in the earlier
IOS_PREBUILD_CLIENT_WATCHDOG.md. The earlier report remains historical evidence.

## Incremental backend

20261009120000_watchdog_repeat_interval_and_recovery.sql is transactional and
re-runnable with the same reviewed schema. Added repeat_interval_minutes, safe
backfill from duration_minutes, NOT NULL/bounds and HOME_RETURN single-cycle rule.
Existing start RPC retains signature, ownership/rate/locks and initialises both
intervals identically. Dedicated start_my_safety_watchdog_v2 accepts separate
intervals and requires the V2 account lock/allowlist before effects. Request replay
checks both intervals. Confirm retains its original signature/ownership/locking,
generation and terminal semantics, but future T1 uses repeat_interval_minutes.
T2 always equals T1 + 30 seconds. No SOS schema/trigger/legacy guard changed.

get_my_safety_watchdog_recovery_v2 is read-only, authenticated, allowlisted and
owner-only. It selects at most one owned session (active first, latest otherwise),
including COMPLETE/CANCELLED/ESCALATED/ABSORBED. Terminal SOS binding is checked
against the immutable journal before return. No enumeration, rearm or new SOS.
Normal clients cannot read/write watchdog tables. No anon EXECUTE granted.

Applied ONLY on Development with explicit user authorization. PostgreSQL test
uses ONLY phase7c-test-a@example.com and phase7c-test-b@example.com, BEGIN/ROLLBACK,
no prepare_sos_delivery/push/SMS/consumer. Actual tests: legacy interval preserved,
10 initial / 30 repeat, generation, exact T2, cancel, ABSORBED/closed recovery,
escalation, replay/config mismatch, ACL and cross-owner discovery. Original
Phase7C transactional regression rerun using only those two accounts in memory.
No full concurrency rerun: common lock primitives unchanged, previous evidence
retained; this test is not a new two-connection certification.

## Client/UI and logout

Home renders IOSWatchdogPanel only when the iOS watchdog gate is true. OFF keeps
the existing Home panels/handlers exactly as before. The isolated panel preserves
CONTROLLAMI TRA / RIPETI / OGNI / PER and A piedi / In bici / In auto / Casa /
estimated duration with explicit Avvia confirmation for HOME_RETURN. It uses the
existing distance/speed/margin helpers, no copied Android runtime. Scroll/safe
area remain the Home's. No text inputs or keyboard dependency added. Targets >=48.
Server generation and timestamps drive presentation/confirm/cancel. One local
timeout refreshes display only; it NEVER performs T2 or launches SOS. Foreground
recovery plus explicit refresh handles missed server transitions; no GPS polling.

Watchdog storage/recovery and V2 creation stay account-scoped. Lost local storage
uses discovery, not start. ABSORBED adopts only a journaled canonical operation;
watchdog-origin dispatch remains outbox-only. Terminal replay does not resurrect.
The real server worker safety_check_due/sessionId payload and local
safety_check/watchdogSessionId payload are both accepted as hints; authenticated
server reread remains authoritative. Notification denial/internal preference OFF
is shown as degraded, not a false protection claim.

iOS gated logout waits behind submitted canonical work, recovers the watchdog,
cancels active generation and requires confirmed non-active server state. Unknown
STOP/network failure blocks logout. Any owned open/accepted SOS blocks logout:
the user must explicitly close it in Home. No implicit emergency closure. An
in-memory per-account intent barrier blocks new local launches during logout;
it remains held through signOut and is released on completion/failure. Auth UI
shows a clear blocked-logout alert. OFF/Android auth sequence is unchanged.

## Test-day activation checklist — NOT EXECUTED

1. Keep both gates OFF and allowlist empty until Apple signing + isolated device
   plan explicitly authorized. Use only dedicated test accounts, never real users.
2. READ ONLY inspect: no fixture/residual SOS/watchdog/outbox/deliveries, no old
   process_due_safety_watchdogs cron, no consumer. Catalog/ACL checks must PASS.
3. Future signed test binary: enable gates only in a separately reviewed iOS test
   artifact, never an environment/UI toggle or Android change. Register test iPhone.
4. Explicitly enable only the dedicated test account server-side; verify no others.
   Do not use that account in any legacy Android client. Legacy mixed-writer race
   remains a rollout blocker, NOT solved by this extension.
5. T1/T2 runner must call process_safety_watchdog_v2 for one selected test-account
   session per transaction. Cadence ~10 seconds. Select only ACTIVE/
   AWAITING_CONFIRMATION sessions joined to enabled V2 accounts and the exact test
   owner. NEVER activate the old batch processor. Use bounded transaction timeout;
   40001/40P01 => bounded fresh-transaction retry, never blind delivery retry.
6. Consumer is runSafetyWatchdogOutbox, a private unscheduled library, NOT an
   already deployed endpoint. A secured runner/deployment needs separate approval.
   For isolated Development activation require proof EVERY pending/claimed event
   and delivery belongs to the enabled test account before and throughout runs.
   The existing generic claim RPCs are NOT allowlist-filtered: do not enable this
   consumer in mixed data/production. Stop immediately if ownership proof fails.
   No consumer activation/deploy is performed in this phase.
7. Health: consecutive scheduler successes; oldest due delay ~one cadence;
   session/generation/outbox linked to same owner; no duplicate canonical SOS;
   monitor PENDING/CLAIMED leases and UNKNOWN/FAILED deliveries. Expo acceptance
   is not delivery. UNKNOWN after attempt is not automatically repeated.
8. Test 10->30, confirm within 30s, no confirmation => canonical T2, manual SOS
   absorption, explicit close, restart, lost storage, offline STOP and logout;
   also background/locked/force quit and notification tap/cold start.
9. Emergency stop: prevent new starts; stop named scheduler and transport consumer;
   wait/reconcile in-flight requests; explicitly confirm cancel/close for active
   test sessions, then disable test allowlist. Never claim server protection while
   disabling its processor. Keep journals; do not undo schema or reset generations.
10. Cleanup only identified test operations/SOS/session/outbox/delivery records;
    run final read-only inspect and confirm allowlist=0, jobs/consumer OFF.

This is an activation checklist, NOT authorization to run it now. A global rollout
still requires legacy writer protection and an allowlist-safe production consumer.

## Apple/EAS static readiness

Bundle com.tiziano.safemelink, scheme safemelink; SMS query scheme, location
WhenInUse/Always privacy strings and expo-location iOS background plugin present.
expo-notifications plugin present; APNs credentials/entitlements require the signed
native artifact. No silent-push reliability workaround or remote-notification mode
added. Icon/splash assets present. EAS preview internal is the standalone first
device profile; developmentClient profile is not used (expo-dev-client absent).
Apple Developer team, device UDID/provisioning, APNs and real background/locked/
force-quit behavior: REQUIRES APPLE DEVELOPER / REAL IPHONE. EAS cloud can be
invoked from Windows after authorization; no build invoked here.

Continuous iOS Voice Protection is not implemented and not promised; requires
separate native/product review. Android Voice is unchanged. Small/large iPhone,
font scaling, safe area, notifications and Live Tracking require native tests.

Sources: https://docs.expo.dev/build/internal-distribution/
https://docs.expo.dev/versions/v54.0.0/sdk/location/
https://docs.expo.dev/versions/v54.0.0/sdk/notifications/

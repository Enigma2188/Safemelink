# iOS canonical SOS V2 client — DORMANT

Gate: `IOSCanonicalSOSGate.ts`, iOS only, literal false. No environment, UI,
storage or allowlist can activate the client. No scheduler/consumer/account enabled.
Checkpoint and Go Home iOS remain disabled. No backend migration changed.

Manual Home intent prepares an account-scoped durable UUID using the existing
Expo native UUID generator. Uncertain operations retain the same UUID. Recovery
never calls prepareNewEmergency. A new intentional emergency may replace the
identity only after a fresh server replay proves terminal/missing. An active
canonical emergency is reused. The original Android countdown/arm path is the
unchanged false branch; SOSLaunchRuntime itself is unchanged.

SOSService delegates only behind the gate. The adapter strictly validates RPC
JSON, owner, canonical ID, actual status/lifecycle and created_at. It never falls
back to a legacy INSERT. created/reused_active/replayed are distinct. Accepted
is not rewritten as open. Historical terminal/missing replay stops tracking,
clears active local payload and never resurrects an emergency.

Canonical dispatch bypasses creation but uses existing send-sos-push guards and
leases. Replayed originally-created operations can recover a lost pre-dispatch
response with the same canonical ID. Reused operations do not schedule dispatch.
This is NOT a proof of complete delivery: actual Edge/lease concurrency still
requires authenticated Development tests. No automatic SMS on iOS and no automatic
composer opening on recovery. The existing explicit Home sharing action delegates
iOS canonical events to openTrustedComposer: foreground only, current owner and
canonical active replay verified, capability checked, one SMS composer opened.
Opening/cancelling the composer is not SMS delivery or backend failure. No dispatch
or SOS creation is scheduled by that action. Device URL/body compatibility remains
to be validated on iOS hardware before enabling the gate.

Home recovery runs only behind the gate. Canonical events use the same storage
and existing Live Tracking lifecycle; an existing local event for the canonical
SOS is reused. Tracking service remains unchanged and deduplicates the canonical
owner/ID. Home closure invokes finish_my_sos_v2 only for iOS canonicalV2 events;
remote confirmation precedes existing storage cleanup, tracking stop and
notifySOSClosed. Closure failure leaves the local emergency active.

Storage is iOS-specific and account-scoped; no Android namespace change.
Prepared countdown and submitted execution are distinct: recovery ignores an
unsent prepared intent. Submission is persisted before the RPC, so a lost response
is recoverable. Prepare/execute/finish are ordered per account to prevent local
identity writes overtaking one another.
Session checks surround side effects. An in-flight HTTP request already accepted by the
server uses the original owner's explicitly pinned session JWT; a subsequent
account switch cannot rebind that request to the new user's token. No JWT is stored
in the operation journal or logged. An already submitted request cannot be undone
by logout; its identity remains recoverable only for the
original account. No automatic retry loop, no ID/coordinate/token logging.

Before rollout: legacy manual SOS vs watchdog guard; delivery lease/outbox
ownership; native UUID and iOS background tracking on device; trusted composer UX;
cold-start and logout race tests. The backend JWT and two-connection evidence below
does not certify native behavior or actual notification delivery. Gate stays OFF.

Local PowerShell tooling is unrelated and must not be staged with this feature.

## Development checks performed on 2026-10-07

Direct Management API runner, fixed Development ref, token from Windows User:
select 1 returned ok=1. READ ONLY preflight found no fixture, no accounts enabled,
and zero watchdog sessions/outbox/deliveries/V2 journals. Catalog verification and
the existing BEGIN/ROLLBACK transactional test passed. No fixture was created and
no persistent account was enabled.

## Completed validation and read-only recheck, 2026-10-08

The earlier account/JWT blockers are superseded by completed Development tests:

- Dedicated accounts phase7c-test-a@example.com and phase7c-test-b@example.com.
  Passwords were read from Windows User environment; JWTs stayed in memory.
  The existing gitignored app client configuration supplied the Development
  publishable key. No admin/service-role key was used for PostgREST calls.
- Real overlapping SQL connections: manual_first COMMIT/ROLLBACK,
  watchdog_first COMMIT/ROLLBACK, same_operation, different_operations,
  cross_account and closure_first COMMIT all passed verification and cleanup.
  Setup selected ONLY the two named accounts through in-memory substitutions;
  the committed generic setup file still selects arbitrary idle profiles and
  must NOT be run unmodified for these tests.
- Lock-order stress passed: BUSY_40001 / ACQUIRED_BOTH, no observed deadlock.
- Real authenticated PostgREST: canonical creation/owner/status, same-operation
  replay, account isolation, owner closure A/B, foreign closure rejected with
  42501, terminal replay without resurrection all passed.
- The earlier HTTP 404 was a local PowerShell test-wrapper defect: reserved
  $args produced an empty body. Using a typed $parameters hashtable with explicit
  JSON serialization fixed the caller. No schema refresh, grants or migration
  change was required; the iOS repository already used the correct p_* names.
- Today's READ ONLY catalog/ACL verification passed all nine checks. Preflight:
  no fixture, accounts, enabled accounts, operations, resolutions, sessions,
  outbox, deliveries or matching in-flight transactions; no matching cron jobs.

Today's local fixes are limited to the legacy recovery test harness (explicit
V2-OFF mocks, adapter invocation forbidden), this evidence update, and the iOS
Info.plist sms query scheme required by canOpenURL. A regression assertion proves
the rest of app.json, including all Android configuration, is unchanged.

Concurrency/JWT tests were NOT repeated during today's client review. No remote
mutation was needed. The previous temporary test allowlist entries were removed.

## First iPhone test preparation — not activation authorization

The current literal-OFF build can test the iOS shell/legacy foreground flow, but
cannot exercise the canonical V2 adapter. A V2 device test needs a separately
reviewed, isolated iOS test-gate plan and explicit authorization for temporary
Development test-account allowlisting. Do not enable users or change the gate as
part of this review; no scheduler/consumer or preventive iOS modes are needed.

Before a native test build, confirm Apple team/signing, the chosen development or
preview distribution profile, the target iPhone/provisioning, and that the build
environment uses the Development client URL/key. None was provisioned or built
by this review. eas.json's development profile sets developmentClient=true but
package.json does not declare expo-dev-client; choose the intended standalone
preview versus development-client test workflow before preparing a build. This
review does not add dependencies or change profiles.
Keep local PowerShell tooling out of the feature consolidation;
test-phase7c-dev-auth.ps1 still uses the previously unavailable/403 Management
api-keys route and is not the validated in-memory login method.

On hardware verify countdown/new intent, secure native UUID, lost-response retry
and cold-start recovery, terminal/missing handling, account switch/logout,
canonical live tracking foreground/background/lock screen and confirmed closure,
and explicit SMS composer capability/body/cancel behavior. Opening the composer
never means delivery. Actual push/lease recovery needs a separately authorized
isolated recipient/device test; no SMS/push was sent by backend validation.

Legacy Android direct INSERT vs watchdog remains an explicit global-rollout
blocker. Android must not be changed to clear it in this phase.

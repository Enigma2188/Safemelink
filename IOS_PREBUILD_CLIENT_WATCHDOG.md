# iOS pre-build client / watchdog preparation — 2026-10-09

## Boundary and provenance

Branch `ios/phase-1-shell`, HEAD `0d9a9917bfecf176cd3252c41deb26a47fd87a28`.
Initial dirty tree: seven tracked changes (app.json, Home, database.types,
SOSPushService, canonical test, recovery test, SOSService); seven untracked iOS
client/documentation/inspect files; two local PowerShell tools. These are the
previously reviewed Phase 7C client/config/test work, not discarded or rewritten.
The tools remain local and separate from the feature. No unknown changes found.

Android/main/Android branch remain frozen. No applied migration, Edge Function,
legacy repository, native module, Android workflow or Android runtime changed.
Both literal iOS gates remain OFF. No allowlist, scheduler, consumer or transport
activation. No native build, commit, push or remote mutation in this preparation.

## SOS and closure

The existing dormant canonical adapter keeps the server UUID, actual status and
created_at for created/reused_active/replayed. Manual countdown and Android paths
are unchanged. A submitted operation is durable and account-scoped; recovery never
manufactures a new emergency. Owner JWTs are pinned by the repository.

Closure now durably records the intent before finish_my_sos_v2. A failed/uncertain
response triggers ONE bounded replay of the SAME creation operation. Only a
confirmed terminal response for the SAME SOS permits finalization. Otherwise the
intent stays pending, the error is propagated and local active state is not cleared.
Recovery can retry the pending idempotent closure; no loop. On confirmed closure
Home retains storage -> tracking stop -> notifySOSClosed. Terminal recovery does
not re-dispatch or notify closure repeatedly for an already inactive local event.
Recovery reads submitted eligibility inside the account queue shared with new-intent
preparation, so concurrent recovery cannot execute a newly prepared unsent countdown.
Missing SOS during uncertain closure is reconciled as missing, not reported as a
successfully confirmed close; stale local tracking is stopped.

## Watchdog client adapter (dormant, NOT user-enabled)

IOSWatchdogRuntime uses the existing start/get/confirm/cancel RPCs. Request UUID is
saved BEFORE arming. Lost start response recovers the SAME request/configuration,
including a session that the server already made terminal. Account queues, owner
checks, pinned JWTs and bounded requests prevent cross-account adoption. No polling,
setInterval, local T2 worker, or mobile invocation of the server processor.

T1/T2 and generation are server fields. Date.now is only a presentation hint; it
cannot change ACTIVE into ESCALATED. After local T2 the presentation is
awaiting_server, not a claim that an SOS was sent. STOP/confirmation first reconcile
the current generation. A stale confirmation never consumes the next cycle.
Uncertain STOP remains actionUnconfirmed until CANCELLED is actually observed.
Recovery does not blindly repeat confirm/cancel. HOME_RETURN is single-cycle,
1–10080 minutes; CHECKPOINT is 1–779 minutes and at most ten cycles.

ABSORBED/ESCALATED uses the server's journal operation to adopt/replay the canonical
SOS. Watchdog-origin adoption NEVER dispatches from the mobile adapter: the outbox
owns delivery. Existing manual identity/closure intent is retained when already
bound to that same SOS. No new watcher/context is created for reuse. A consumed
generation is never rearmed; a new explicit start requires terminal canonical
reconciliation. The shared legacy Android race is NOT fixed by this adapter.

Home cold-start/foreground reload prepares watchdog recovery behind the literal
OFF gate. **The Home start/confirm/cancel preventive controls remain the Phase 6
disabled iOS entries.** They are not wired to the new adapter yet. Enabling the
existing Android UI timers would be unsafe: they invoke local expiration and use
different repeat semantics. A separate iOS-only UI binding/review is required
before any preventive device test or gate activation. The adapter alone is not
a completed user-facing safety mode.

### Concrete contract/UI blockers (do not silently work around)

1. Backend Checkpoint uses ONE duration for initial and repeated cycles. Android
   supports a different initial and repeat interval. The adapter rejects that
   configuration rather than silently changing product semantics. A backend
   extension/product decision needs separate authorization.
2. get_my_safety_watchdog(NULL) discovers only ACTIVE/AWAITING_CONFIRMATION. With
   lost/cleared app storage it cannot discover historical ABSORBED/ESCALATED
   sessions or their canonical SOS. Same-storage restart works; reinstall recovery
   requires an authorized server discovery contract. No new RPC/migration added.
3. Real scheduler/consumer and safe mixed-writer rollout remain OFF/unresolved.
   No client can promise protected T2 while those are disabled.
4. A logout cannot retract a request already accepted by the server. Account-scoped
   persistence prevents rebinding, but preventive logout UX must retain a server
   STOP confirmation or clearly warn of an unresolved session before activation.

## Notification preparation / remaining routing

The isolated iOS notification adapter checks the internal safety preference,
foreground state and OS permission at explicit start. It respects canAskAgain,
does not invent temporary/permanent permission choices, and reports a denied
permission before server arming. Recovery does not prompt. No Android channels.
Stable session/generation identifiers replace pending local notifications; old
generation prompts are cancelled. Scheduling failure returns a visible degraded
flag. This local notification is UX only, NOT execution of T2.

The existing app already handles authenticated SOS taps/cold starts. Its SOS
payload parser ignores safety_check. The new IOSWatchdogLifecycle is mounted ONLY
behind the OFF iOS gate and handles watchdog taps/cold starts, foreground receipts
and AppState active. Auth/navigation readiness precedes routing; every payload is
validated and reread through the owner-authorized RPC. Stale generation opens the
current server state, never auto-confirms. Listeners are removed on account change
and unmount, stale callbacks cannot navigate, and response is consumed once.
Failure preserves state and shows one nonsensitive warning rather than silently
declaring success. The root Android tree is compared byte-for-byte after stripping
this gated addition. The iOS-only preventive UI binding remains a separate blocker.

APNs: REQUIRES APPLE SIGNING / REAL DEVICE. No remote notification test or delivery.

## Structural UI audit (not visual certification)

Home/Voice/NETWORK/Neighborhood use safe-area-context with scrollable content.
NETWORK/Neighborhood/Voice/Emergency Profile/Trusted Contacts use existing iOS
KeyboardAvoidingView and/or automaticallyAdjustKeyboardInsets. Profile/Contacts
are under navigation headers/tabs. Text scaling is not globally disabled; layouts
use wrapping/flex/min-height in the main actions. Some small secondary controls
(Neighborhood minHeight 40/42) and confirmation modals deserve large-font/small
iPhone verification. No Android-visible restyling was made.

No dedicated QR/connect screen exists on this iOS branch; newer Android QR work
was not merged. Notch/Dynamic Island/home indicator, keyboard/inset interactions,
modal overflow and small/large screen appearance: REQUIRES REAL IPHONE TEST.

## Voice / native limitations

Voice service/lifecycle remain Android-only; the iOS control stays disabled.
Privacy strings and installed Speech library do not implement background voice
protection. A foreground Speech adapter would require authorization, availability,
locale/on-device capability, audio-session/interruption and restart handling.
Apple's Speech API is not an Android persistent-service equivalence. Continuous
background/locked-device promises require separate native/product review and
real-device tests; no native rewrite was attempted here.

Sources: https://developer.apple.com/documentation/speech/sfspeechrecognizer
https://docs.expo.dev/versions/v54.0.0/sdk/location/

## Live tracking / first build

Existing tracking is unchanged and deduplicates by owner/canonical SOS ID. Initial
GPS timeout, background task, adaptive publication and stop/recovery remain shared.
Foreground/background/lock-screen permission and suspension behavior:
REQUIRES REAL IPHONE TEST. Do not equate a Windows mock PASS with native delivery.

First standalone iPhone build can remain preview/ad-hoc and gates OFF. Apple
Developer team/signing, device UDID/provisioning and EAS Development client
URL/public key still need confirmation. No build was started. A V2/preventive
device test needs a separately reviewed isolated gate/allowlist/UI plan.

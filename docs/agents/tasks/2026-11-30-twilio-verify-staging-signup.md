# Task: Twilio Verify on isolated CampusPool staging

- **Task ID / file:** `2026-11-30-twilio-verify-staging-signup`
- **Status:** in review; isolated source only
- **Agent / owner:** S1; reviewer S2
- **Last updated:** 2026-11-30 UTC
- **Baseline:** `main@cc1602cd4673760dab7dd46a07e3089b752cdd5d`; ordinary PostgreSQL signup
- **Scope:** opt-in trial send and check, existing OTP store/routes, readiness check, tests. No resume migration, other registration candidate, production, deployment or real sends from code.
- **Dependencies:** authorized trial account, trial Verify service, approved Indian handset and separate staging approval. [Task record](https://app.notion.com/p/424ca5237af581fba927c8eb14c59351).

## Goal and acceptance criteria

Use the trial API for one approved handset without changing CampusPool's two-proof signup and session gate. Fail closed outside PostgreSQL staging, without configuration, for other numbers, or on ambiguous, stale or mismatched provider approval. Keep the existing MSG91 path and production gates unchanged.

## Current state (verified vs assumed)

The Console trial accepted a real test code on the approved Indian handset; that proves provider delivery only. Staging still runs the MSG91-capable baseline. This candidate starts and checks the same Twilio verification. The existing non-secret SID is stored in a tagged, HMAC-bound value in the challenge's existing `code_hmac` field; no schema change or plaintext recipient/code. The local row reserves one provider check before I/O and still must match before creating the normal single-use phone proof. A timeout or ambiguous 404 fails closed, with no automatic recheck. A resend can reuse the same provider code and cannot extend its original five-minute CampusPool window. Keep the browser's existing SMS resend wording; it does not promise a new code. The unrelated desktop and deployed environments were not touched.

## Plan

1. Keep a staging-only, one-handset provider gate and retain existing signup proofs.
2. Test synthetic provider outcomes locally and in disposable PostgreSQL CI.
3. Require S2 review and separate staging approval before live integrated signup.

## Progress log

- 2026-11-30 UTC: Console trial passed; published the isolated candidate and handed the exact code revision to S2.
- 2026-11-30 UTC: Opened draft PR #82 for disposable CI. Eighteen local fixture and runtime configuration checks passed. No environment or deployment change from testing.

## Verification

- `node --test test_twilio_verify_signup.js` using injected provider responses and an in-memory query fixture: six passed. Covered staged configuration, approved handset, exact service/verification binding, one proof, two-proof signup/session, resend expiry, maximum attempts and uncertain/repeated checks. No network used by tests.
- `node --check` on edited JavaScript and `git diff --check`: passed. [Stage 1 disposable PostgreSQL CI](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/46500410749) passed for application revision `41a84ddf66499f6d37f57359d8a42ef358ffe0a5`, including the named Twilio challenge-binding test. Do not use a live or staging DB URL for this test.
## Next steps

- S2: review the exact head of draft PR #82. The documentation follow-up does not change application code or tests. Before a staging deploy, require disposable PostgreSQL CI or equivalent reviewed evidence and separate approval. Then verify the protected Render environment can use the trial API credentials and service, add values privately, and complete one real integrated signup with the approved test contacts before broader testing. Secret values, OTPs, real phone numbers, and raw provider responses do not belong in Git, chat or task records.
- Private config names only: `SMS_PROVIDER=twilio_verify`, `TWILIO_VERIFY_ACCOUNT_SID`, `TWILIO_VERIFY_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`, `TWILIO_VERIFY_TRIAL_PHONE` (ten digits). The existing PostgreSQL and staging access gates still apply. Never upgrade or add paid services for this trial. If the gated staging check cannot proceed, return SMS provider mode to its prior independently verified setting only under approved staging rollback; no data rollback or migration is involved.

### Revision after independent review

S2 requested a correction on `ff134f7ad76049f148e8f7b98cff7f7263e18593`. An uncertain send now preserves the last confirmed binding, deadline and attempt count, including a lock. Verification is off until an exact provider response confirms the pending state. A same-SID response cannot refresh the deadline or reset attempts, and a locked result returns an error, not send success. A confirmed different SID resets the local challenge. Send/check finalization checks a database generation to prevent stale callbacks from replacing a newer operation. No schema or provider configuration change.

Added two synthetic route regressions and a disposable PostgreSQL regression. Twenty local fixture/config checks passed. Refreshed exact-head GitHub CI and S2 review are required before staging. No deployment, provider switch, real send or database outside disposable test scope.

Both Chromium viewport tests repeated successfully on the revised source using the pinned app page, disposable local PostgreSQL and synthetic delivery; partial verification and a wrong phone code created no account/session, and successful signup created one session that survived reload.

### Email and phone OTP limits

Owner requested a hard ceiling of six wrong codes and a timed restart. PostgreSQL signup email, sign-in email, and signup phone share a channel/contact-scoped verification budget across resends. Allow the sixth correct code, but lock for ten minutes after the sixth failed attempt and prevent new sends during the lock. For provider checks, uncertain outcomes conservatively consume a slot; the upstream provider may impose a stricter limit. Existing IP throttles remain. The request budget permits no more than four send requests per contact in ten minutes, including the initial request, with a 60-second gap between sends. Early rejected requests count against the abuse budget. No database migration: the existing rate-bucket table is the source of truth; the five-count row field remains a compatibility mirror. Login responses retain their account-enumeration protection. No changes to deployed environments or legacy SQLite.

The browser uses the server’s resend countdown and displays the timed lock in signup. Twenty-one local fixture/config tests passed. Chromium with disposable PostgreSQL passed ordinary signup at desktop and mobile sizes and verified the sixth-code lock in the email and phone screens separately. Refreshed exact-head CI and S2 review remain the staging gate.

### Contact cooldown correction after S2 review

S2 requested changes on `7112a804019d452482f8082d4b91622241865c98`. Reserve a 60-second bucket per normalized contact and channel, in the same transaction as the purpose-specific challenge and before delivery. Login (including a phone identifier mapped to the account email) and signup share the email bucket. Failed or uncertain delivery does not release the reservation. Keep challenge state fail-closed, the four-request budget and six-attempt lock independent, and the opaque login response unchanged. No migration or environment change.

Disposable local PostgreSQL OTP/identity schema and synthetic providers: 42/42 checks passed, including concurrent cross-purpose requests, explicit rejection, transient/uncertain email and SMS outcomes, expiry and retry, registration followed by masked login, and both existing limits. Full PostGIS-backed GitHub CI and exact-revision S2 review are still required; no staging or production traffic, SMS, deployment or migration was performed.

Four local Chromium runs also passed: desktop and mobile signup/session persistence, plus the email and SMS six-code lock screens. All used a disposable database and synthetic delivery.

Signup delivery errors return the remaining wait derived from the saved database deadline, and the existing screen displays it via the server message. Login keeps the same opaque response even when delivery was suppressed by the shared cooldown.

The earlier GitHub integration run exposed a stale session-test expectation: login immediately after signup does not send a second code during the shared wait. The disposable PostgreSQL identity fixture now asserts that response and advances only its own cooldown bucket before validating a fresh login and session revocation. The targeted identity suite passed locally. Full exact-head CI is required again.

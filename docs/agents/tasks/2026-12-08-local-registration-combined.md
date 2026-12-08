# Task: Isolated combined registration candidate

- **Task ID / file:** `2026-12-08-local-registration-combined`
- **Status:** local candidate in review, no release approval
- **Agent / owner:** S1 builds; S2 reviews the exact local candidate; recorded task reviewer unchanged
- **Last updated:** 2026-12-08 UTC
- **Baseline:** `main@f5ca368d5cf93c958b7edc79f6063ab54e1f4339`
- **Scope:** local-only app, auth, OTP, ordered SQL and synthetic tests; no remote writes, real providers, map #83, deployed database, migration operation or release
- **Dependencies:** the ordered integration plan and pinned source revisions recorded below.

## Goal and acceptance criteria

Keep ordinary signup and login unchanged with saved registration off. With the opt-in flag on only in a disposable HTTPS PostgreSQL test environment, save both contacts, accept either verification order, and resume without unlocking the app before both proofs and normal session creation. Separate ordinary, draft and recovery provider scopes. Preserve legacy records across the ordered SQL and show that a nonempty 014 preimage can be independently restored.

## Current state (verified vs assumed)

The known-good ordinary signup baseline is #82. The candidate uses the #81 registration implementation and accepted UI and Twilio deltas reconciled onto that main. No deployed state is inferred from this branch. The saved-registration UI uses generic resume copy in this candidate; reviewed personalized welcome-back design and retention/deletion policy are not claimed as delivered.

## Plan

Keep the change opt-in, verify the existing signup path and saved registration on local synthetic data, and keep operator work separate.

## Progress log

- 2026-12-08 UTC: started after owner approval of local-only work. Imported the needed app/test files from accepted local `50ce2328f141def9cc5edc90d78fb3ad49994322`, which contains UI delta `15da3e2422a4920ff1f3edded469e777d4b042d6` and the #81 registration work. The Twilio r2 delta is included once. The #70 exact commit `026c46a57adf8efffeb6ee3d94268f86cd5101cc` supplies byte-verified SQL 009–014 and synthetic fixtures only, not the rides runtime. 015 matches #81 byte for byte. Base 001–008 and the ordinary operator runner are unchanged.
- Browser fixture binds only to loopback, applies the ordered chain and substitutes synthetic email and SMS. The test-only 015 wrapper demonstrates atomic schema plus ledger behavior on disposable PostgreSQL, not an operator path. The historical #81 Docker rehearsal is referenced for provenance, not imported as a supported integration runner.

## Verification

| Test/check | Environment and command/evidence | Result / limitations |
|---|---|---|
| Contact UI, Twilio and config checks | Node 24, synthetic mocks; `node --test test_registration_contact_flow.js test_twilio_verify_signup.js test_runtime_config.js` | 37 passed; no live sends |
| PostgreSQL registration foundations and route recovery | Disposable PostgreSQL 17.12, `test_pg_registration_drafts.js` | 11 passed; synthetic providers only |
| Ordinary PostgreSQL identity and signup | Disposable PostgreSQL 17.12 and local HTTP, `test_pg_identity.js` | 8 passed; saved registration disabled by default |
| PostgreSQL OTP and cooldowns | Disposable PostgreSQL 17.12, `test_stage1_otp.js` | 21 passed; provider fixtures |
| Full saved-registration path | Playwright Chromium, real app on loopback HTTPS with synthetic email/SMS, `playwright.registration.config.cjs` | 2 passed; desktop browser, not physical devices |
| Ordered schema, atomic test ledger and independent restore | PostgreSQL 17.12/PostGIS 3.5.2 in two separately initialized local clusters, `test_pg_registration_combined_local.js` | 1 passed: 001–015 order, original active/cancelled booking rows, case/appeal records, independent 014 restore with row/permission/ledger parity, login on exact main and candidate, injected ledger insertion failure leaves no 015 schema or ledger |

## Risks and decisions

Migration 009 changes the legacy booking payment-status constraint; the fixture explicitly covers both active and cancelled Pending bookings and preserves original columns. Restoring a database is not proof of recreating global roles; the recovery target independently creates the required restricted roles, restores the archive and then verifies login and read access as the backend role. Rehearsal success neither authorizes nor implements a live operator migration. Backup scope, retention policy, real Verify service isolation, live QA and rollout remain separately gated. No hosting or remote pushes.

## Next steps — exact handoff

1. Apply the candidate patch to its exact baseline and compare the resulting tree with the submitted tree. Review the scoped source/test changes and the separate-cluster receipt once.
2. S2: accept or request concrete changes on this exact local revision. S1 keeps ownership of shared files until handoff. No further build activation, provider setup or migration without explicit approval.
3. Production impact: none. Feature stays off outside synthetic testing.

## Links and files changed

- Local branch `s1/registration-integration-dec8`; no remote or PR.
- Runtime: `index.html`, `registration-ui.js`, `server.js`, `stage1-otp` registration/auth/store/Verify files.
- SQL: exact 009–015; test-only orchestrator `test_pg_registration_combined_local.js`.
- Evidence packet accompanies the exact Git revision and source diff.

## r2 · S2 recovery-binding correction

S2 requested that email, the configured SMS adapter and Twilio recovery all require an eligible draft bound at issue time. Locally generated recovery codes now use a separate draft-scoped integrity value. Ambiguous or unavailable drafts still consume the shared request budget and get the same generic request response without delivery. Verification and rotation reject missing or invalid bindings; rejected finalization issues no proof or login session. The ordinary signup digest and cooldown behavior are unchanged. No schema, operator runner, retention or feature activation changes.

Focused tests cover digest scoping, mandatory binding, one unambiguous eligible draft, no proof write on rejection, and existing synthetic channel round trips. Review the r2 revision and its redacted per-suite receipts, not the r1 check counts.

## r3 · S2 recovery concurrency correction

Local recovery sends now acquire the challenge row before the draft lookup, matching verification and the remote adapter path. The pending challenge receives the draft-bound integrity value in that same transaction, before any provider callback. Existing contact cooldown, generic responses, draft revalidation and feature gating are retained. Added a synthetic disposable PostgreSQL test for overlapping legitimate send/verify work on two connections for email and configured SMS, with ordinary signup included in the exact-head regression. No SQL migration, retention, operator runner, staging or provider change.

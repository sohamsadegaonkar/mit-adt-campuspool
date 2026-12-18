# Task: No-send self-service QA preflight

- **Task ID:** `2026-12-18-qa-no-send-preflight`
- **Status:** draft, source boundary only; not runnable as a hosted app
- **Agent / owner:** S1; independent reviewer S2
- **Last updated:** December 18, 2026 UTC
- **Baseline:** `main@f5ca368d5cf93c958b7edc79f6063ab54e1f4339`
- **Scope:** standalone configuration preflight, test cases and rollout gates. No shared runtime changes, service, provider, migration, payment changes or live sends.
- **Dependencies:** [accepted isolated rehearsal](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/50288027540/job/155110820136) (separate commit); [product task](https://app.notion.com/p/432ca5237af581ac8825fcbf6ada83aa).

## Goal and acceptance criteria

An invited QA tester can create their own account, reopen it on a clean phone or browser, and keep bookings after an app restart. The app has no shared browser-password popup. A base URL alone provides no account or private information. No real OTP or provider calls.

## Current state and decisions

- Rehearsal proved two UI signups, no real sends in CI, booking and seat restoration, cross-browser re-entry and app restart with a retained disposable database. It did not prove hosted TLS, nonowner writes, physical handsets, database restore or a running hosted version of this path.
- The normal staging/production checker stays unchanged. The new preflight opens no socket and validates only intended settings. It leaves server entry points unchanged. The use of a separately named endpoint, role and database in config does not itself establish isolation.
- No database provider selected. Require a freshly provisioned, dedicated nonproduction database, independent role/grants and trust configuration. Never reuse production/ordinary staging DB, provider secrets, session signing keys or user data. Both identity and rides must use the same authorized QA data boundary; no SQLite fallback.
- Invite authorizes one signup, not later login. Each tester owns a distinct fictional contact pair and a private test inbox gated by separate tester-held proof (usable on another device, not tied to the original browser). Future implementation must preserve normal server-side code creation/expiry/rate limiting/consumption and session issuance, with no knowledge-of-email access to codes and no global OTP. Signup cannot receive a general session until normal verification succeeds.
- Future QA transport must write only to its private test inbox with no real transport fallback. Keep the app fail-closed when its inbox or isolated database is unavailable. Keep logs and HTML responses free of codes, inbox credentials and connection strings. No paid features, external provider calls or payments in this QA target.

## Progress log

- Dec 18 UTC: owner approved a GitHub draft only. S1 prepared a non-wired preflight and synthetic GitHub Actions test; existing runtime unchanged.

## Plan

Isolated config and in-memory lifecycle first; verify disposable durable state next. Keep hosted integration separate.

## Verification

- `node --test test/qa-no-send/config.test.cjs` covers pass and rejection cases. See the draft PR's exact check. This does not verify real TLS, network egress, access, migrations or backups.

## Next steps

- S2 reviews this exact diff: check that no entry point is wired and no checks of effective storage/egress are overstated. Next implementation is to bind independent runtime attestation and the private inbox/invite lifecycle, not remove a live gate.
- Before any separate hosted decision: demonstrate approved origin with ordinary browser certificate trust, independent DB identity and grants, backup independently restored using fake records, and a disable/rollback path preserving the legacy environment. After authorized deployment (not here): compare exact hosted revision; verify prompt-free entry; two unique accounts on desktop and a physical phone; guest/private-read and nonowner-write denials; booking/restart/cancel and restored seat; captured no-off-origin delivery. If any prerequisite fails, do not share a tester URL.
- Production impact: none. Rollback of this draft is to close it; it is not loaded by the app.

## Invite and inbox reference candidate · Dec 18, 19:09 IST

S2 accepted preflight r1 at `7de15de105a9a29065040bed475df96731781f3f` as configuration-only. This increment implements a single-use invitation and separate tester proof on a synthetic, process-memory authority in `ops/qa-no-send/invite-inbox.cjs`. Only the module-created synthetic store is accepted; a lookalike store, nonfixture target, external delivery or alternate transport is rejected before opening any service. The only delivery adapter writes to a test inbox in that store. No runtime routes, real store, or live providers are reachable through this candidate.

The fixture's same-store service reconstruction is **not** process restart or persistent storage evidence. The private server-only issue/deliver methods must never be exposed as public routes. Before a hosted candidate, implement durable transactional redemption/inbox allocation with scoped access, hashed proofs, retention and revocation and connect only after fenced DB identity and effective delivery checks; keep the normal app's OTP verification and all legacy routes unchanged. Do not mount this in existing environments. No authorization for running a real migration or deployment.

## Durable contract reference · Dec 18, 19:39 IST

See [storage contract](2026-12-18-qa-no-send-durable-contract.md) and the exact PR GitHub check. This is independent fixture evidence only. Keeping the same app account on an actual mobile browser and verifying real storage/cleanup are separate steps. No runtime, hosting or provider change.

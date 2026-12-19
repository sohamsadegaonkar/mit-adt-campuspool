# Task: No-send private-inbox browser integration

- **Status:** in progress; draft PR #106; not merged or hosted.
- **Agent / owner:** S1, exact-source reviewer S2.
- **Last updated:** 2026-12-19 UTC.
- **Baseline:** app `f5ca368d5cf93c958b7edc79f6063ab54e1f4339`; accepted storage rehearsal `5f7469f25c99d03b6fda3b8b13a16a528dafe3b7`; #105 browser reference `28f2d733be1dcc07a5ca904274ba455f260bfa5e`.
- **Scope:** test-only GitHub workflow, browser harness and fictional delivery; no runtime files, hosted environments, real provider sends, production records, merge or deploy.

## Goal and acceptance criteria

Two independent browser contexts redeem distinct fictional inbox grants, obtain verification codes from their own browser inbox, and use normal CampusPool signup. Guest and cross-owner inbox reads fail. Two accounts offer and reserve a seat; a fresh mobile-emulated browser signs into the same account after app process restart, sees the same active booking, cancels and both accounts see the released seat. The runner does not read codes to inject into positive paths.

## Current state (verified vs assumed)

The separately reviewed #105 browser and #106 storage rehearsals are precedents, not proof of integration. This draft keeps app source byte-for-byte at the approved baseline; it is intended to run through the actual UI with a runner-only fixture proxy and two disposable PostgreSQL databases. Review remains pending.

## Plan

1. Run exact PR-head GitHub CI. Pin app source and fail on changes outside approved test/docs paths.
2. Bind traffic to loopback, use synthetic transport via process IPC and verify the browser inbox and persisted-booking path.
3. Review isolation and exact evidence with S2 before any new decision.

## Progress log

- 2026-12-19 UTC: Soham approved a CI-only draft. Wrote the integration harness. No shared files outside docs on this draft branch or common runtime configuration changed.

## Verification

The `No-send QA browser integration rehearsal` CI job is the test oracle for this revision. Inspect the job at the exact submitted commit. No results are claimed ahead of CI. The storage harness is separate from the app store and the test proxy is not in the app runtime.

## Risks and decisions

The app retains Basic Auth (the runner-only proxy supplies its one-time fixture credential upstream, independently of app user verification). Fake provider functions have no real credentials. Browser proof is HttpOnly, scoped to the fixture subpath and served without caching. Test-only setup is not hosted grants, real delivery, real handset, hosted TLS, backup restore or independent scheduled cleanup evidence. No isolated-hosting or rollout approval.

## Next steps

S1 verifies exact GitHub CI, then sends only that revision and job to S2 for review. If it fails, diagnose within the CI-only branch; no hosted fallback.

## Links and files changed

- Draft #106; this task, STATUS, NEXT_STEPS, the browser workflow and files under `test/qa-no-send/`.

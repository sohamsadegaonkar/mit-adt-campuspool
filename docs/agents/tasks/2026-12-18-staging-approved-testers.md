# Task: Approved-tester staging sign-in

- **Task ID / file:** `2026-12-18-staging-approved-testers`
- **Status:** in review
- **Agent / owner:** S1; independent reviewer S2
- **Last updated:** 2026-12-18 UTC
- **Baseline:** `main@f5ca368d5cf93c958b7edc79f6063ab54e1f4339`
- **Scope:** default-off entry and verified-session checks for an isolated staging environment. No live configuration, credentials, provider sends, migration, rollout or production.
- **Dependencies / related tasks:** existing approved tester profiles, staging PostgreSQL sessions, HTTPS, email-code delivery after separate rollout approval.

## Goal and acceptance criteria

Only named verified testers can use staging, without a second shared password. A forwarded URL grants no access. Sign-in uses the existing email verification and limits; unsupported environments and invalid settings fail closed. Default remains Basic Auth.

## Current state (verified vs assumed)

Draft #103 contains the candidate only. Render metadata for protected staging shows its older Basic Auth revision remains live. No hosted verification was run and no environment was changed.

## Plan

1. Review the exact PR head, including the server route policy and synthetic tests.
2. Check the default flag, named and rejected sessions, sign-out and two isolated browsers on synthetic HTTPS with no real delivery.
3. Keep the real rollout separately approved. Restore the existing password gate by turning the flag off.

## Progress log

- 2026-12-18 UTC — Implemented the branch-only entry, backend policy, sign-out routing, and policy regression cases. Initial docs check required this uniquely named file and the shared status updates.

## Verification

| Test/check | Evidence | Result / limitations |
|---|---|---|
| Tester policy | `npm run test:staging` | Cases added; use exact-head CI evidence before acceptance |
| Hosted staging | Render deploy `dep-dc6tuogm7kps73appnu0` | Existing deployment observed; no rollout or real sign-in tested |

## Risks and decisions

A guessed or known approved address may receive a rate-limited code, but cannot establish a session without mailbox verification. Do not widen the list or load real tester data in CI. See [decision record](../DECISIONS.md).

## Next steps — exact handoff

1. S2 reviews the exact head listed on [draft #103](https://github.com/sohamsadegaonkar/mit-adt-campuspool/pull/103), including `server.js` and `stage1-otp/tester-access.js`.
2. Wait for exact-head CI and record the result. The expected isolated browser result is one authorized profile on both sessions, no app data for an unapproved session, and zero real provider traffic.
3. No production impact. Do not merge, change settings or deploy in this task.

## Links and files changed

- Branch: `s1/staging-approved-tester-sign-in`
- Operator: [staging approved-tester runbook](../../staging-approved-testers.md)
- Code: server, staging entry module, sign-out UI and staging isolation test.


### December 18 — response privacy correction after S2 review

S2 reviewed `e1d702d10587840a19aa2032d1ffdf4b86ace9cf` and requested eligibility-neutral responses for failed requests. The revised wrapper returns the same public request acknowledgement for approved and unapproved addresses regardless of provider outcome. An unsuccessful verification has one public error; only a successful existing OTP login returns success. The shared pre-auth/IP limits and existing PostgreSQL challenge controls remain in place. Internal operational events keep only the step and status, not identifiers, provider payloads or codes. Timing equivalence is not established by these policy tests.

No-send tests now compare approved/unapproved responses across internal limit, provider error and exception paths. Confirm the exact-head staging isolation job, then S2 reviews the new revision. No browser or protected-staging rollout happened in this correction.

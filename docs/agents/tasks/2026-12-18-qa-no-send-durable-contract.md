# Durable no-send QA invitation and inbox contract (draft)

## Current state

S2 accepted the in-memory reference at `ea4fad2cef6ddfda62646fb553c7825c475a767a`, not production or hosted behavior. This revision adds a standalone executable storage contract on a disposable SQLite file solely to test persistence and transaction outcomes; it does not select SQLite for app identity or rides, or add a deployable adapter or migration.

## Goal and acceptance criteria

Prove ownership, one-use behavior, recovery and deletion in a disposable synthetic process test without modifying the app.

## Plan

- **Ownership and re-entry.** A server-only admission operation atomically consumes an unexpired one-use ticket and allocates the tester’s inbox. Actual app signup and contact verification are separate. Hostel/campus users' real contacts are excluded. Until binding is complete, QA reserves both fictional contacts for the claim. Expired incomplete claims may release them only after all their tickets, proofs and deliveries are invalidated or removed transactionally. While an app account remains active, retain its contact binding independent of inbox proof expiry or revocation. Enforce uniqueness on both email and phone in later PostgreSQL integration; this storage contract exercises one contact column, not both.
- **Recovery.** Renew access for the same account and inbox using a distinct, short-lived, single-use operator-issued credential, issued only after separately authenticated tester ownership. The fixture abstracts that operator check and does not define an authenticated operator endpoint. Never renew for someone merely presenting the link, email, phone or expired proof. Consumption replaces the old inbox proof atomically; it never directly creates an app login or signup. Ordinary verification still issues and consumes a fresh code before opening the app session. New or recovered login must preserve the account and existing booking. The fixture verifies a retained synthetic booking after file reopen; a clean handset test remains open.
- **Deletion.** Use independent idempotent maintenance to remove expired deliveries, revoked/expired grants and unusable tickets, not only suppress reads. Test physical row absence after maintenance without a user read. Persist no raw tickets or proofs. Distinguish active account/booking retention from disposable message retention. For a hosted target, attest a bounded purge mechanism and alert if delayed; a sleeping app timer alone cannot establish that service level. Catch up before starting to serve after idle. This draft creates no schedule.
- **Boundaries.** Leave real app/checker/providers untouched. A future QA-only PostgreSQL adapter must verify actual dedicated database, least-privilege server role, verified TLS, startup proof against an independently approved target and exclusively private fake transport with no fallback. Test browser cross-tester reads and writes, durability after app process replacement, and DB restore separately. No secrets, tokens or real messages in Git, logs or receipts. Fixture redemption and inbox writing are harness-only.
## Progress log

- December 18 UTC: source contract and synthetic CI tests added on the existing GitHub draft. No hosted activity.

## Verification

- **S2 acceptance oracle.** Five executable contract scenarios: a synchronized race in two independent processes and confirm one winner after both exit; reopen the database and rotate proof for the same tester/account/booking; perform maintenance with no tester read then count expired rows and test active vs expired contact reissue. Additionally, renew at a fixed time while the superseded grant and delivery are still valid, and show old-proof denial and replacement-proof access at that same time. Revoke another live grant through owner-bound server authority and inspect both grant and delivery row absence before the first inbox read, while the booking and active contact binding remain. Review exact CI output; do not infer a working hosted link.

## Next steps

S2 checks the exact revision. A separately reviewed PostgreSQL adapter and actual app entry are still needed. Hosted configuration, rollout, migration and access are not authorized by this draft.

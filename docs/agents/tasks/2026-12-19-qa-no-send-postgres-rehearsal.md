# Task: No-send QA PostgreSQL rehearsal

- **Status:** in progress; dedicated GitHub CI job, draft PR #106
- **Owner / reviewer:** S1 / S2
- **Last updated:** 2026-12-19 UTC
- **Baseline:** `80773877b2ad662f5768944cd49bfa95a8cdcc93`, S2-accepted SQLite fixture
- **Scope:** test harness only; no existing application code, provider, or hosting changes.

## Goal and acceptance criteria

Run the signup invitation and private test inbox storage contract on a disposable PostgreSQL service in GitHub with fictional contacts and no message sending. Prove one winner across distinct connections, separate contact uniqueness, same account and booking on reconnect, same-clock proof rotation, owner-bound revocation, and physical row deletion without an inbox read.

## Current state

Draft-only. The accepted SQLite fixture is preserved. The PostgreSQL test adapter has no HTTP route, provider imports, runtime integration or configuration inputs from an external database. Connection is fixed to GitHub's disposable loopback service. Bootstrap creates a separate runtime role and a per-job marker; each runtime connection checks the database, role and marker. No cloud database or hosted runtime selected.

## Plan

Run the dedicated PR workflow. Verify its head and exact job; independently review the evidence with S2. No next authorization implied.

## Progress log

- 2026-12-19 UTC: Soham authorized disposable synthetic PostgreSQL in GitHub. Added the fixture adapter, negative and lifecycle checks, and PR-only workflow.

## Verification

The new job prints the tested commit and runs `node --test test/qa-no-send/postgres-contract.ci.cjs`. The first focused job passed all eight cases at `a5fe34618d6b49b33a0e2e8cc458ca4ccef002e3` ([job](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/50467088755/job/155719555557)), but naming the file `*.test.cjs` also pulled it into the no-database preflight. The dedicated runner suffix keeps the workflows separate; verify both on the final exact revision. Reconnect here is a fresh database connection, not app restart, database restart/restore or physical-device verification. No verified hosted TLS, transport instrumentation, operator authentication endpoint or scheduler.

## Next steps

S2 reviews the pinned commit and CI job. Accept only the isolated storage proof, or return specific corrections. Separately scope and authorize integrated browser enrollment and any hosted target before touching service configuration. Rollback is to close the draft; no deployed changes.

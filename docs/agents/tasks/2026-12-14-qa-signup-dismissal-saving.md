# Task: QA signup dismissal and saved account verification

- **Task ID / file:** `2026-12-14-qa-signup-dismissal-saving.md`
- **Status:** In review; draft only.
- **Agent / owner:** S1; exact-revision reviewer S2.
- **Last updated:** 2026-12-14 UTC.
- **Baseline:** `s1/qa-only-runtime-dec09@00506f420af826eae4cf951d87636a4a3f972288`, with the compact picker already present.
- **Scope:** Welcome/sign-in/signup backdrop behavior and QA-only copy. No auth storage, provider, limits, retention, map, backend, migration, deployment or release change.
- **Dependencies / related tasks:** existing disposable QA image and normal registration service.

## Goal and acceptance criteria

An outside tap does not dismiss welcome or a multi-step signup. Explicit controls, Escape, and existing focus behavior are retained. Test account status differentiates saved contacts from an activated account and makes clear the database is only for the isolated preview. A successful signup must keep the same saved account ID, assigned contacts, name and department through reload, logout and a fresh ordinary login. Two new browser cases must produce independent saved accounts.

## Current state (verified vs assumed)

The pinned global backdrop listener closes all modal overlays; hiding the auth modal that way skips its explicit close handler. The synthetic runner starts in a fresh isolated PostgreSQL cluster; a new preview session can have a different fictional identity, and a service restart recreates its temporary database. The verified signup API inserts an account transactionally after both contacts and activation. This does not confirm one reported attempt or write to a live database.

## Plan

1. Opt welcome and auth out of implicit backdrop dismissal. Keep existing intentional dismissal behavior; route auth Escape through the explicit close handler.
2. Add bounded QA copy for temporary account storage and use the no-send synthetic runner.
3. Check fresh account creation, identity readback across sign-out and return, and no off-origin requests. Submit exact evidence to S2.

## Progress log

- 2026-12-14 UTC: implemented opt-outs and QA-only copy in separate draft. Existing verification handlers and database were not changed.
- 2026-12-14 UTC: exact runtime/test source `4da55632ab2be4be95c22e4a5f8521c26094ba09` verified against generated comparison `605bd9242477578090c43c5ff3aacc8fa36e34db` in [passing GitHub browser job](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/49285325674/job/151638367960).

## Verification

| Test/check | Environment and evidence | Result / limitations |
|---|---|---|
| Narrow Chromium welcome/auth touch on backdrop; profile values and verification intact; explicit exits | Disposable GitHub Actions QA image | pass at 390px touch emulation; not a real handset |
| Two distinct active accounts; exact fields via PostgreSQL-backed authenticated read after reload and new sign-in | Same throwaway runner | pass: two IDs persist after reload, and re-login gets the first record and exact profile fields from PostgreSQL |
| Restart durability, real accounts, physical devices and production | Not in scope | not tested |

## Risks and decisions

Do not switch the QA fixture to a live database, store real test contact information, change rate limits or modify retention to conceal missing evidence. Reusing the same QA browser case does not create a new unique account. The public preview remains unchanged pending exact review and separate rollout authorization.

## Next steps — exact handoff

1. **Next action:** S2 reviews the exact source and the already passing isolated GitHub browser job. This docs-only follow-up does not change runtime/test bytes.
2. **Who may do it:** S1 and S2; no runtime writes or broad testing.
3. **Prerequisites and blockers:** Pass scoped disposable checks; obtain independent review; confirm a separate QA deploy before publication.
4. **Expected evidence:** Browser test pass including same stored user after login, no off-origin requests.
5. **Production impact:** None. Close this draft to abandon the candidate.

## Links and files changed

- Branch `s1/qa-signup-dismissal-saving-dec14`; synthetic base `s1/qa-only-runtime-dec09`.
- `index.html`, `ops/qa-preview/browser.js`, `e2e/synthetic-signup-saving.cjs`, `.github/workflows/synthetic-signup-saving.yml`, and these handoff notes.

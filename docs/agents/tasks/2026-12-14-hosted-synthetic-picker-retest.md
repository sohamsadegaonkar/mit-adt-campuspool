# Hosted synthetic picker retest

- **Status:** In progress; verification only, no runtime changes.
- **Owner:** S1; review partner S2.
- **UTC date:** 2026-12-14.
- **Baseline:** Published synthetic-only `00506f420af826eae4cf951d87636a4a3f972288`, three runtime blobs from S2-accepted draft #87. Exact served CSS blob gate `0c2b656ea717948e11ff39594e903bcf6a37fcae`.

## Goal and scope

Approve only the dedicated synthetic preview. Verify 360/390 and desktop layout, existing normal no-send signup, search, map selection, collapse, exact endpoints, fictional request persistence on reload and cleanup. Use one browser-generated case; no real contacts, credentials, arbitrary targets, traffic stress, production, Flutter or release.

## Current state and verification

The focused disposable browser pass at [job 151599634494](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/49274106294/job/151599634494) supports source equivalence but is not a hosted browser result. The retest only uses the canonical synthetic HTTPS target and waits for synthetic-only health plus the pinned CSS before making any write. Readiness polling is GET-only and bounded. Deny off-origin browser requests, verify automatic no-send signup, use public landmarks for a single fictional request, cancel and recheck absence. Upload only the picker crop without identity data.

First hosted run 49277973985 made zero writes because its verification request did not prove the served CSS. The follow-up observes the stylesheet loaded by Chromium, compares the Git blob to the signed checkout and logs safe response status and digest diagnostics. The gate stays mandatory.

The second read-only run 49279302459 recorded actual browser CSS from the previous build (34392 bytes, Git blob `b4011e1d6d4bb17a263900f0179d40c8a455557e`) despite Render reporting the new commit live. No writes. Next diagnostic compares canonical and cache-busted asset responses without accepting a cache-busted substitute for the canonical browser path.

## Next steps

1. S1 checks the exact hosted job and Render deploy status before delivering the URL.
2. If the run fails, verify cleanup and diagnose that one failure before rerunning; do not broaden QA.
3. S2 may review the exact hosted evidence without using a second identity or modifying the hosted environment. Browser width checks are not physical phone, soft keyboard, accessibility, broader ride verification or release sign-off.

## Production impact

None. This verification branch changes no runtime, database, deployment setting, or default branch. Leave it draft.

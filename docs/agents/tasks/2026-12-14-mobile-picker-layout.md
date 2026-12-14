# Task: Compact mobile pickup and drop-off picker

- **Task ID / file:** `2026-12-14-mobile-picker-layout.md`
- **Status:** in review, draft candidate only
- **Agent / owner:** S1; exact-revision reviewer S2
- **Last updated:** 2026-12-14 UTC
- **Baseline:** `s1/qa-only-runtime-dec09@1af5d67989b3d2d495b699a269033bff942e9893`; synthetic preview only
- **Scope:** Web picker markup, layout and focus. No changes to Leaflet selection or zoom, lookup, ride/request API, auth, data, Flutter, or live configuration.
- **Dependencies / related tasks:** Accepted synthetic signup build, existing Pune archive and disposable QA runner.

## Goal and acceptance criteria

Show a compact endpoint row, search above the map, and the selected address next to one Confirm action on narrow screens. Keep long labels readable, preserve both map sizes and the selected address when minimized, and match tab order to the workflow. Confirm each endpoint independently and retain exact coordinates and save/cancel behavior.

## Current state (verified vs assumed)

Pinned baseline source puts the map ahead of two large endpoint cards at narrow widths. The unchanged mobility job reports 27 failures, including references to removed arrow selectors. It has not qualified the new picker. The base synthetic signup is live; the layout changes in this branch are not.

## Plan

1. Keep endpoint, search, map and review in document order with existing picker callbacks.
2. Exercise the exact synthetic image in a disposable GitHub Actions browser; control lookup outcomes only inside the test browser.
3. Send S2 the exact PR head and run. No shared deployment from this PR without separate gates.

## Progress log

- 2026-12-14 UTC: separated search from the address panel, compacted endpoint actions and normal mobile map height, and made focus return visible. Added focused browser coverage that does not depend on obsolete direction controls.

- 2026-12-14 UTC: the first focused run 49273411972 reached the actual picker and failed the compact height assertion. The earlier ID-specific map rule overrode the new classes. The successor scopes the size rules to the existing atlas map ID, keeps the original compact height check and checks the expand/compact toggle.

## Verification

| Test/check | Environment and evidence | Result / limitations |
|---|---|---|
| Search order, compact 360/390 pixels and desktop layout; keyboard focus | [Synthetic Chromium job](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/49274106294/job/151599634494) | pass; width emulation only |
| Search, minimize, cancel, asynchronous labels, stale response, exact coordinates and synthetic save/readback/cleanup | Same job, loopback disposable instance | pass; lookup outcomes mocked for determinism; no off-origin calls |
| Physical phone, soft keyboard occlusion, broader mobility and release | Outside draft check | not run / not cleared |

Tested runtime source `a74ffe88bbfbeab306550bf27a2da010f239e542`; the job checked out GitHub comparison `9800f8c359a418280185de78ff40c77059e75a45`. Runtime and test blobs match. The [scoped screenshots](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/49274106294/artifacts/16744835040) show desktop, compact, and minimized picker states. This evidence update changes documentation only; it does not change the committed runtime or test files.

## Risks and decisions

The synthetic preview keeps fictional identities and no-send providers. The runner takes no service secrets and denies off-origin browser calls. Width checks are not real phone gestures.

## Next steps — exact handoff

1. **Next action:** S2 reviews the pinned draft and the passing focused browser job. No review of live behavior is implied. Carry forward the separate mobility suite gap without restoring obsolete arrows or removing meaningful assertions.
2. **Who may do it:** S1 for this draft; S2 for desk review only.
3. **Prerequisites and blockers:** scoped CI and exact review; separate approval before any preview update.
4. **Expected evidence:** exact commit, browser assertions and scoped screenshots.
5. **Production impact:** none. Close the draft to abandon it; no runtime rollback is needed.

## Links and files changed

- Branch: `s1/mobile-picker-layout-dec14`, based on `s1/qa-only-runtime-dec09`.
- `index.html`, `campuspool.css`, `mobility-ui.js`, `e2e/synthetic-picker-layout.cjs`, `.github/workflows/synthetic-picker-layout.yml`.
- Last verified synthetic deployment baseline: `1af5d67989b3d2d495b699a269033bff942e9893`.

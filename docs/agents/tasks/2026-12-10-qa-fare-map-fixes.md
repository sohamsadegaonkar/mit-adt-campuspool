# Task: Fix fare suggestions and Campus map shortcuts

- **Task ID / file:** CP-RIDE-QA-FIX r1
- **Status:** in review (local candidate)
- **Agent / owner:** S1; reviewer S2
- **Last updated:** 2026-12-10 UTC
- **Baseline:** hosted synthetic QA commit `acc61a7a7e53c33d874558dde3d4776cd8e35bec`; identical checked-out Git tree `f7a7177311f4469a8b3837ce9119a2d7164d66b0`
- **Scope:** Web offer estimate and Campus Overview map controls in `index.html`, scoped CSS, regression evidence. No provider, database, Flutter, deployment or release action.
- **Dependencies / related tasks:** existing synthetic QA gateway and local Pune base map; no new mapping provider.

## Goal and acceptance criteria

Invalid, zero or missing estimates never feed price suggestions or alter an independently valid seat price. Pune Station, Hadapsar and Swargate move the visible Leaflet map; Campus returns to the default view, and Gate 1–4 still focus.

## Current state (verified vs assumed)

Both defects were present in the hosted QA source. They fail on the identical local baseline tree and pass on this local patch. The deployed QA revision, ordinary staging, and production are unchanged.

## Plan

1. Share one optional estimate calculation throughout the UI and published ride payload.
2. Route all campus/city presets to Leaflet, preserve gate focus and test both layouts.
3. Record exact source and local evidence for S2 before any hosted QA decision.

## Progress log

- 2026-12-10 UTC — Owner approved start; claim recorded in project tracker and existing private thread.

## Verification

| Test/check | Environment and evidence | Result |
|---|---|---|
| Fare estimates, offer, second-account booking view and reservation, cancel dismiss/accept and reload | `node --test e2e/qa-fare-map.cjs` with Playwright/Chromium and a loopback fixture; no backend DB | Desktop coverage passed. The ride keeps its independent fare, posts zero only as an internal no-estimate marker, and never shows zero as a comparison. |
| Campus/city presets and Gate 1–4 | Same browser run, real Leaflet and checksum-pinned Pune PMTiles; desktop and 390px touch emulation | Passed in both profiles, including a second tab visit, keyboard activation, and reduced motion. No physical handset or gate-location verification. |
| Older unpatched build | Same four Chromium checks, with `CP_QA_SOURCE_DIR` pointing at the byte-equivalent pinned QA source | All four fail as expected on missing fare validation, persisted invented benchmark, or unchanging map center. |
| Gateway and draft reset | `node --test ops/qa-preview/gateway.test.cjs test_mobility_session_reset.js` | Eleven passes. Existing separate `test_mobility_ui.js` has one identical pre-existing markup-selector failure on both trees; not waived or represented as green. |

For the browser check, use an installed `playwright` and its Chromium (set `CP_QA_CHROMIUM` for a local binary). Supply `CP_QA_PUNE_ASSETS` with the verified `pune.pmtiles` and `protomaps-leaflet.js` used by the QA gateway. The harness binds loopback, uses two fictional fixture identities, and rejects off-origin browser requests.

## Risks and decisions

The persisted legacy comparison field is numeric. Use zero as its established absence sentinel, and omit absent comparisons from ride and booking displays. Leave independent seat price, split, and server rules intact.

## Next action

S2 reviews the submitted patch/tree and returns ACCEPT or specific REVISE in the private project thread. S1 owns any follow-up and the exact synthetic hosted retest only after a separate go. No paid services, real test accounts, deployment, broad accessibility suite, or physical-phone run.

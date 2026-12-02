# Task: map-only rider pickup and drop-off picker

- **Task ID / file:** 2026-12-02-rider-drop-pin-map
- **Status:** implemented and locally verified, branch-local only
- **Agent / owner:** S1; independent reviewer S2
- **Last updated:** 2026-12-02 UTC
- **Baseline:** main at f5ca368d5cf93c958b7edc79f6063ab54e1f4339
- **Scope:** rider Leaflet picker, isolated client styles and synthetic browser fixtures; original driver, booking, signup, API and database code unchanged.
- **Design inputs:** CampusPool Drop a Pin R05 and engineering handoff r3.

## Goal and acceptance criteria

Use the existing feature-gated rider form to confirm pickup and drop-off independently. A click, keyboard direction or tap on a direction button changes the preview only. Map viewport changes never change a point. Cancel retains the original point or leaves an unconfirmed end empty. When the map is unavailable, accept explicitly confirmed valid pickup coordinates only; block new drop-off confirmation until retry works. An open editor cannot create a request. Explicit Save, where already enabled, uses the same private travel-request endpoint and exact confirmed coordinates; no action creates a booking.

## Current state (verified vs assumed)

Verified source main before starting. Existing rider picker copied map clicks right into form fields and exposed manual entry on both ends. Existing authenticated mobility gate and save payload stay unchanged. The R05 visual reference for the picker was read directly in Figma. Its schematic basemap, notional landmarks and address-search UI are not runtime assets in this slice.

## Plan

1. Keep selection and confirmation separate in the client, using the same Leaflet rider container with scoped A/B styling.
2. Verify with real pinned Leaflet, synthetic tiles and synthetic request fixtures. Never use a live location provider or rider data for these checks.
3. Request exact draft-only S2 peer review. No staging, migration, merge, deploy or release action.

## Progress log

- 2026-12-02 UTC — Implemented confirmation, edit cancel, accessibility, loading/retry and pickup-only manual fallback on a separate branch. Updated local tests and the disposable browser suite, which previously filled a raw drop-off field that is intentionally removed.

## Verification

- Node mobility unit suite: 6/6 passing on the isolated source branch.
- Run the offline real-Chromium smoke: install the existing CI-pinned dev-only packages (`npm install --no-save --package-lock=false @playwright/test@1.56.1 leaflet@1.9.4`), run `npx playwright install --only-shell chromium`, then `TZ=UTC node e2e/mobility-picker-offline.cjs`.
- Offline smoke passed on 390 px and 1200 px viewports: independent pickup/drop-off, unchanged exact point across resize and zoom, keyboard and tap moves, Cancel retaining the original exact save payload, one mock intent save per viewport and no horizontal overflow. Tile-outage path passed: manual pickup validates bounds, no raw drop-off, map retry and session reset. No address or booking requests reached the loopback mock. Browser and source syntax checks passed.
- Existing PostGIS CI suite not run in the local fixture. Actual tile-provider availability, routes and physical mobile devices not verified.

## Risks and decisions

- Standard existing OSM tiles use the documented host with visible copyright attribution. The existing app Referrer-Policy sends the origin for cross-site requests. Tile traffic is separate from the confirmed-request flow. No new address provider, provider credentials, cached place data or hardcoded approved pickup points.
- Leaflet preview coordinates are not derived from resize or move events. Map center is a viewport until the rider deliberately places a point.
- No label persistence or route/booking logic added. Rollback is reverting the isolated client commit after any separately approved integration.

## Next steps

1. S2 independently reviews the immutable submitted revision, especially exact payload after edit/cancel and the no-drop-off-coordinate fallback.
2. Record the review before considering integration. Branch-only implementation is not authorization for live QA, staging changes, merge or release.

## Links and files changed

- Branch: feat/s1-drop-pin-map-2026-12-02
- Client: index.html, campuspool.css, mobility-ui.js
- Fixtures: test_mobility_ui.js and e2e/mobility*.cjs
- Deployed environments: untouched.

### 2026-12-02 UTC: Firefox fixture correction

- Draft PR #83 original revision 4c169aa74464fe9eb34547522146d91bcdb424f1: the [disposable browser job](https://github.com/sohamsadegaonkar/mit-adt-campuspool/actions/runs/46846102676/job/143338663257) reported 8 Firefox failures and 28 passes. The fixture served a 200 PNG whose IDAT chunk CRC was invalid. The original PNG reproduced the hidden placement controls in local pinned Firefox 142.0.1.
- Only the synthetic tile checksum was corrected; the picker and its outage handling are unchanged. The same offline smoke passed all cases at 390 px and 1200 px in Firefox 142.0.1 and Chromium 141.0.7390.37. The outage case still aborts all tile responses, validates pickup-only fallback and checks drop-off/Save are blocked until Retry restores valid tiles. Unit 6/6; full hosted PostGIS browser CI must pass at the new head before declaring that suite green.
- Reproduce the Firefox smoke after installing the pinned test libraries above and running `npx playwright install firefox`: `TZ=UTC MOBILITY_BROWSER=firefox node e2e/mobility-picker-offline.cjs`. No live app, booking, geocoding, provider, staging or production calls were made by the smoke.

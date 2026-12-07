# Task: fixed-centre rider map and keyboard focus recovery

- **Status:** local-only review candidate, not pushed or deployed.
- **Author/reviewer:** S1 / S2.
- **Baseline:** draft PR #83 exact head 50045fa79c0b8f8c8f3604a8bc5e40b3e4b9f9bf.
- **Contract:** CP-DROP-PIN-CONTRACT r1 (desk accepted; code awaits review).

## Goal and acceptance criteria

Align the fixed visual centre with the active end's deliberate drag, tap or nudge preview. Confirm commits the active end alone, with no request; Cancel restores the previous end or leaves it unset. Viewport initialization, resize, same-centre zoom and generic map events must not select or change coordinates. Preserve the existing request shape and pickup-only fallback. Keep a loading nudge focusable but inactive, send focus to Retry if the focused control disappears, and restore focus on successful recovery only if the user remained there.

## Current state

The pinned draft used detached pins and hid nudge controls during loading. The local candidate replaces the active preview with an anchored centre overlay, disables Leaflet drag inertia for explicit drag-end pairing, and reconciles camera-only events to the tracked candidate without changing it. Retry owns a stable heading during loading, repeated failures return to Retry, and Back restores the initiating control.

## Plan

1. Review the exact local patch against the pinned draft head.
2. Verify the synthetic state/event tests before any separately authorized browser exercise.
3. Keep this revision local only. No remote write, live service, staging, database, QA, deployment, merge or release action.

## Progress log

- 2026-12-07 UTC — Local map-only implementation and non-browser mocks completed; adapted existing synthetic browser fixture selectors to the fixed overlay and aria-disabled readiness without executing them.

## Verification

- node --test test_mobility_map_contract.js test_mobility_ui.js: 10/10 passed.
- Mocks cover deliberate drag and disabled inertia, exact A/B/window restoration after Cancel, no Confirm writes, stale callbacks, nudge focus through loading/failure/repeated Retry, focusing elsewhere, and Confirm focus recovery.
- Browser specification/fixture syntax and git whitespace checks passed. Real Leaflet event timing, browser focus behavior and at-breakpoint visual alignment remain unverified under the local-only approval.

## Next steps

S2 reviews the immutable local patch only. Keep the existing draft and QA/release holds intact unless separately authorized.

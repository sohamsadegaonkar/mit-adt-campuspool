# Synthetic-preview signup flow

- **Status:** draft, ready for source review.
- **Baseline (synthetic only):** `6d820b5fdf01a8c54b56b0c87219d67ad10e59c4`.
- Replace the special preview entry with normal Sign in and Create account. Keep a plain no-send notice.
- On opening or returning, refill only the fictional assignment on the ready registration form. Accept fictional codes only for the current active auth view; send exactly one ordinary Verify on success, only after its control is available. If unavailable, show a next action without auto-resending.
- Keep upstream rate limits, lockout, HTTP 429 and Retry-After. Only shorten the human-facing copy at the synthetic gateway.
- Run the no-network signup contract on the GitHub PR. Then run the exact reviewed revision in a disposable browser fixture: ordinary navigation, initial and resend, no-code success, server cooldown, and a late response after leaving the auth view.
- Do not merge or ship from this review. Production auth, messages, data, and map UI are out of scope.

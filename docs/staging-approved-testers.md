# Approved-tester staging access

This is an opt-in staging gate for existing verified tester accounts. The staging URL is not a credential. A signed-out visitor sees only the sign-in form and cannot reach the app, non-login APIs, signup, recovery, or SMS. Existing server-side email-code and rate-limit controls still apply. Only approved addresses are eligible for delivery; outsiders using an approved address can request a code subject to the existing limits, but cannot sign in without that mailbox. An authenticated session must also remain on the tester list on each request.

## Configuration and rollback

Default (flag unset or `off`): no behavior change. Keep the strong existing staging Basic Auth password configured for rollback; it is not accepted as a login path when approved-tester mode is active. Do not copy secrets or tester emails into Git. Configure only after S2 reviews the exact revision, the owner approves the staging rollout, and a separate staging environment, backup and rollback are verified.

- Use this only on the intended HTTPS staging origin, with `APP_ENV=staging`, `NODE_ENV=production`, and `AUTH_OTP_BACKEND=postgres`.
- Set `STAGING_TESTER_ORIGIN` to the exact HTTPS origin without a slash and `STAGING_TESTER_EMAILS` to the named, already verified staging emails. No wildcard, domain-wide access, new users, or provider changes.
- Keep the mode off until allowed and unapproved synthetic validation has passed without live sends. Then use `STAGING_TESTER_ACCESS=approved-email` on approved protected staging only.
- Rollback: set `STAGING_TESTER_ACCESS=off` and verify the previous access prompt returns. No migration or data rewrite is part of this change.
- Staging retest after separate approval: desktop first, then phone after the resend delay, one email per device, verified account match after reload, no SMS, no new accounts. Confirm sign-out returns to the tester entry, and a signed-out browser sees only that entry. Do not share credentials, codes or raw IDs.

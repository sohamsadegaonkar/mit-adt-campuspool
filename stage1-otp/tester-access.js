'use strict';

const crypto = require('node:crypto');

const REQUEST = '/api/auth/login-request';
const VERIFY = '/api/auth/verify-email-otp';
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const GENERIC = {
  success: true, expiresInSeconds: 300, resendAfterSeconds: 60,
  message: 'If you are an approved tester with a verified staging account, check your email for a sign-in code.'
};

function normalizeEmail(value) {
  if (typeof value !== 'string' || value.length > 254) return '';
  const email = value.trim().toLowerCase();
  return EMAIL.test(email) ? email : '';
}

function createTesterAccess(env) {
  if (!env.STAGING_TESTER_ACCESS || env.STAGING_TESTER_ACCESS === 'off') return null;
  if (env.STAGING_TESTER_ACCESS !== 'approved-email' || env.APP_ENV !== 'staging' ||
      env.NODE_ENV !== 'production' || env.AUTH_OTP_BACKEND !== 'postgres') {
    throw new Error('Approved-tester access requires staging, production transport settings and PostgreSQL auth');
  }
  let origin;
  try { origin = new URL(env.STAGING_TESTER_ORIGIN); }
  catch { throw new Error('Set STAGING_TESTER_ORIGIN to the exact staging HTTPS origin'); }
  if (origin.protocol !== 'https:' || origin.origin !== env.STAGING_TESTER_ORIGIN) {
    throw new Error('Set STAGING_TESTER_ORIGIN to the exact staging HTTPS origin');
  }
  const entries = (env.STAGING_TESTER_EMAILS || '').split(',').map(normalizeEmail);
  if (entries.length > 30 || entries.some(email => !email) || new Set(entries).size !== entries.length) {
    throw new Error('Set STAGING_TESTER_EMAILS to 1–30 distinct approved tester emails');
  }
  const allowed = new Set(entries);
  const approved = value => allowed.has(normalizeEmail(value));

  return {
    isApprovedSession: user => user?.isVerified === true && approved(user.email),
    isCanonicalHost: host => host === origin.host,
    isLogin: (method, pathname) => method === 'POST' && (pathname === REQUEST || pathname === VERIFY),
    isEntry: (method, pathname) => (method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html'),
    isSameOrigin: value => value === origin.origin,
    async dispatch({
      pathname, parseBody, sendJson, getProfile, forward,
      report = diagnostic => console.warn(JSON.stringify(diagnostic))
    }) {
      if (pathname !== REQUEST && pathname !== VERIFY) throw new Error('Unexpected tester access route');
      // JSON framing errors are handled uniformly by the router, before eligibility.
      const body = await parseBody();
      const requesting = pathname === REQUEST;
      const email = normalizeEmail(requesting ? body.identifier : body.email);
      const deny = () => requesting
        ? sendJson(200, { ...GENERIC })
        : sendJson(400, { success: false, error: 'INVALID_OR_EXPIRED_OTP', message: 'The code is invalid or expired.' });
      if (!approved(email) || (!requesting && body.isLoginFlow !== true)) return deny();

      let outcome;
      try {
        if (!requesting) {
          const user = await getProfile(email);
          if (user?.isVerified !== true || normalizeEmail(user.email) !== email) return deny();
        }
        // Preserve the upstream delivery and verification limits. Do not proxy any
        // account-specific HTTP status, body, cooldown detail or failure to the public form.
        await forward(
          requesting ? { identifier: email } : { email, otp: body.otp, isLoginFlow: true },
          (status, payload) => { outcome = { status, payload }; }
        );
      } catch {
        report({ event: 'staging_tester_auth_upstream_failure', step: requesting ? 'request' : 'verify', status: 500 });
        return deny();
      }
      if (!outcome || (requesting ? outcome.status !== 200 : outcome.status >= 500)) {
        report({ event: 'staging_tester_auth_upstream_failure', step: requesting ? 'request' : 'verify',
          status: Number.isInteger(outcome?.status) ? outcome.status : 500 });
      }
      if (!requesting && outcome?.status === 200 &&
          outcome.payload?.success === true && outcome.payload?.isLogin === true) {
        return sendJson(200, { success: true, isLogin: true });
      }
      return deny();
    }
  };
}

const script = String.raw`
'use strict';
const form = document.querySelector('form');
const email = document.querySelector('#email');
const code = document.querySelector('#code');
const status = document.querySelector('#status');
const send = document.querySelector('#send');
const verify = document.querySelector('#verify');
const edit = document.querySelector('#edit');
let requested = false;
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled || verify.disabled) return;
  send.disabled = verify.disabled = true;
  form.setAttribute('aria-busy', 'true');
  status.textContent = requested ? 'Checking your code…' : 'Requesting a sign-in code…';
  try {
    const response = await fetch(requested ? '/api/auth/verify-email-otp' : '/api/auth/login-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requested ? { email: email.value, otp: code.value, isLoginFlow: true } : { identifier: email.value })
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      status.textContent = response.status === 429 ? 'Too many attempts. Wait a minute and try again.' :
        requested ? 'That code didn’t work. Check it or request a new one.' : 'Sign-in is unavailable right now. Try again later.';
      return;
    }
    if (requested) {
      if (result.isLogin !== true) throw new Error('Session not confirmed');
      window.location.replace('/');
      return;
    }
    requested = true;
    email.readOnly = true;
    code.parentElement.hidden = false;
    code.disabled = false;
    code.required = true;
    verify.hidden = edit.hidden = false;
    send.hidden = true;
    status.textContent = 'If your email is approved, check your inbox for a code. If none arrives, ask your QA coordinator before retrying.';
    code.focus();
  } catch {
    status.textContent = 'Could not complete sign-in. Try again later.';
  } finally {
    send.disabled = verify.disabled = false;
    form.removeAttribute('aria-busy');
  }
});
edit.addEventListener('click', () => {
  if (form.hasAttribute('aria-busy')) return;
  requested = false;
  email.readOnly = false;
  code.value = '';
  code.disabled = true;
  code.required = false;
  code.parentElement.hidden = verify.hidden = edit.hidden = true;
  send.hidden = false;
  status.textContent = 'Use the email approved for CampusPool staging.';
  email.focus();
});
`;
const style = 'body{font:1rem system-ui,sans-serif;color:#132437;background:#eef2f5;margin:0}main{max-width:27rem;margin:9vh auto;padding:1.5rem;background:white;border:1px solid #ccd5df;border-radius:.9rem}form,label{display:grid;gap:.75rem}label,.actions{margin:.5rem 0}input,button{font:inherit;padding:.65rem;border:1px solid #54677a;border-radius:.4rem}button{background:#153653;color:white;margin-right:.4rem}button:disabled{opacity:.65}label[hidden]{display:none}#status{min-height:2.75rem;padding:.6rem;background:#e8f1f7;border-radius:.4rem}@media(max-width:34rem){main{margin:1rem}}';
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CampusPool staging sign-in</title><style>' + style +
  '</style><main><h1>CampusPool staging</h1><p>Sign in with the email approved for your staging account.</p>' +
  '<form method="post"><label>Approved email<input id="email" type="email" autocomplete="email" maxlength="254" required></label>' +
  '<label hidden>Sign-in code<input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" disabled></label>' +
  '<div class="actions"><button id="send" type="submit">Send sign-in code</button><button id="verify" type="submit" hidden>Sign in</button><button id="edit" type="button" hidden>Change email or request a new code</button></div></form>' +
  '<p id="status" role="status" aria-live="polite"></p><noscript>Enable JavaScript to sign in.</noscript></main><script>' + script + '</script></html>';
const hash = value => "'sha256-" + crypto.createHash('sha256').update(value).digest('base64') + "'";
function sendTesterEntry(res, method) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': "default-src 'none'; script-src " + hash(script) + "; style-src " + hash(style) +
      "; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  });
  res.end(method === 'HEAD' ? undefined : html);
}

module.exports = { createTesterAccess, sendTesterEntry };

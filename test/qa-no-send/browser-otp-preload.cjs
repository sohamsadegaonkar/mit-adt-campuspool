'use strict';
// This preload is never imported by the app or included in a hosted build.
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const db = 'postgresql://postgres:ci-disposable-only@127.0.0.1:5432/campuspool_browser_ci';
assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.env.QA_REHEARSAL === 'browser-no-send' &&
  process.env.APP_ENV === 'staging' && process.env.OTP_DATABASE_URL === db &&
  process.env.EMAIL_PROVIDER === 'disabled' && process.env.SMS_PROVIDER === 'disabled' &&
  typeof process.send === 'function' &&
  !Object.keys(process.env).some(k => /^(RESEND_|SMTP_|TWILIO_|MSG91_|BREVO_|STRIPE_)/.test(k)),
  'Disposable CI child required');
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function(port, hostname, ...rest) {
  assert.ok(port == 4188 && hostname === '0.0.0.0', 'Unexpected app bind');
  return listen.call(this, port, '127.0.0.1', ...rest);
};
globalThis.fetch = async () => { throw Error('Outbound app fetch disabled'); };

const pending = new Map();
let serial = 0;
process.on('message', reply => {
  if (reply?.kind !== 'otp-result' || !pending.has(reply.id)) return;
  pending.get(reply.id)(reply.ok === true);
});
function capture(channel, target, code) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('Fictional transport timed out'));
    }, 4000);
    pending.set(id, ok => {
      clearTimeout(timer);
      pending.delete(id);
      if (ok) resolve({accepted:true,provider:'fake'});
      else reject(Error('Fictional delivery rejected'));
    });
    process.send({kind:'fixture-otp',id,channel,target,code});
  });
}
const root = path.resolve(__dirname,'../..');
const mail = require(path.join(root,'stage1-otp/email-provider'));
const sms = require(path.join(root,'sms-provider'));
mail.configured = () => true;
mail.sendOtpEmail = async (target,code) => capture('email',target,code);
sms.isConfigured = () => true;
sms.sendOtpSms = async (target,code) => capture('sms',target,code);

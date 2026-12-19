'use strict';

// Isolated reference candidate. No HTTP mount, DB connection or provider imports.
// This module cannot attest a hosted database; only this module's own synthetic
// store is accepted by the fixture bootstrap.
const { randomBytes, createHash } = require('node:crypto');

const stores = new WeakMap();
const inviteTtlMs = 15 * 60_000;
const inboxTtlMs = 24 * 60 * 60_000;
const deliveryTtlMs = 5 * 60_000;
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

function createIsolatedFixtureStore() {
  const handle = Object.freeze({});
  stores.set(handle, {
    invites: new Map(), contacts: new Set(), inboxes: new Map(), credentials: new Map()
  });
  return handle;
}

function startQaInviteInbox({ store, effective, now = Date.now } = {}) {
  const data = stores.get(store);
  if (!data || effective?.target !== 'isolated-fixture' ||
      effective?.externalDelivery !== 'disabled' ||
      effective?.transport !== 'fixture-inbox' ||
      Object.hasOwn(effective, 'provider') || typeof now !== 'function') {
    throw new Error('QA_FIXTURE_BOUNDARY_UNVERIFIED');
  }

  // Issue and deliver are private server interfaces for a test harness only.
  // They must never become publicly callable routes.
  function issueInvite({ email, phone } = {}) {
    if (typeof email !== 'string' || !/^qa-[a-z0-9]{1,32}@campuspool\.test$/.test(email) ||
        typeof phone !== 'string' || !/^\+120255501[0-9]{2}$/.test(phone) ||
        data.contacts.has(email) || data.contacts.has(phone)) return null;
    const secret = token();
    data.contacts.add(email);
    data.contacts.add(phone);
    data.invites.set(digest(secret), { email, phone, expires: now() + inviteTtlMs });
    return secret;
  }

  // Reference implementation has no await between lookup and consumption.
  // A durable adapter must implement atomic redeem + inbox allocation in one DB transaction.
  function redeemInvite(secret) {
    if (!validToken(secret)) return null;
    const key = digest(secret);
    const invite = data.invites.get(key);
    if (!invite) return null;
    data.invites.delete(key);
    if (invite.expires <= now()) return null;
    const inboxId = token(), inboxProof = token();
    const { email, phone } = invite;
    data.inboxes.set(inboxId, { email, phone, messages: new Map() });
    data.credentials.set(digest(inboxProof), { inboxId, expires: now() + inboxTtlMs });
    return { inboxId, inboxProof, email, phone }; // Give only to the redeeming tester.
  }

  function deliver({ inboxId, channel, recipient, code } = {}) {
    const box = data.inboxes.get(inboxId);
    const address = channel === 'email' ? box?.email : channel === 'sms' ? box?.phone : undefined;
    if (!box || !address || recipient !== address ||
        typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return false;
    box.messages.set(channel, { code, expires: now() + deliveryTtlMs });
    return true;
  }

  // A contact address, inbox ID, invite token or browser cookie alone is not proof.
  // A valid proof can be supplied from an independent browser in a future adapter.
  function readInbox({ inboxId, inboxProof } = {}) {
    if (!validToken(inboxProof)) return null;
    const credential = data.credentials.get(digest(inboxProof));
    if (!credential || credential.inboxId !== inboxId || credential.expires <= now()) return null;
    const box = data.inboxes.get(inboxId);
    if (!box) return null;
    const ts = now();
    const messages = [];
    for (const [channel, entry] of box.messages) {
      if (entry.expires > ts) messages.push({ channel, code: entry.code });
      else box.messages.delete(channel);
    }
    return messages;
  }

  function revokeInbox(inboxProof) {
    if (!validToken(inboxProof)) return false;
    const key = digest(inboxProof);
    const credential = data.credentials.get(key);
    if (!credential) return false;
    data.credentials.delete(key);
    data.inboxes.delete(credential.inboxId);
    return true;
  }

  return Object.freeze({ issueInvite, redeemInvite, deliver, readInbox, revokeInbox });
}

module.exports = { createIsolatedFixtureStore, startQaInviteInbox };

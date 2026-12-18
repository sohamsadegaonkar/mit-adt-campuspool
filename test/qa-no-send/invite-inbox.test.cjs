'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createIsolatedFixtureStore, startQaInviteInbox } = require('../../ops/qa-no-send/invite-inbox.cjs');

const effective = Object.freeze({
  target: 'isolated-fixture', externalDelivery: 'disabled', transport: 'fixture-inbox'
});
const a = { email: 'qa-ada@campuspool.test', phone: '+12025550101' };
const b = { email: 'qa-ben@campuspool.test', phone: '+12025550102' };
function fixture() {
  const store = createIsolatedFixtureStore();
  let clock = 0;
  const now = () => clock;
  const restart = () => startQaInviteInbox({ store, effective, now });
  return { app: restart(), restart, tick: ms => { clock += ms; } };
}

test('boot rejects a claimed but unverified store and alternate delivery paths', () => {
  const store = createIsolatedFixtureStore();
  for (const variant of [
    { store: { ...store }, effective },
    { store, effective: {} },
    { store, effective: { ...effective, target: 'production' } },
    { store, effective: { ...effective, transport: 'smtp' } },
    { store, effective: { ...effective, externalDelivery: 'enabled' } },
    { store, effective: { ...effective, provider: () => assert.fail('provider called') } }
  ]) assert.throws(() => startQaInviteInbox(variant), /^Error: QA_FIXTURE_BOUNDARY_UNVERIFIED$/);
});

test('invites accept only distinct fictional contacts and redeem once', async () => {
  const { app } = fixture();
  assert.equal(app.issueInvite({ ...a, email: 'qa-user@example.com' }), null);
  assert.equal(app.issueInvite({ ...a, phone: '+12025550300' }), null);
  const invite = app.issueInvite(a);
  assert.equal(app.issueInvite(a), null);
  const results = await Promise.all([1, 2].map(async () => app.redeemInvite(invite)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results.find(Boolean).email, a.email);
});

test('expired invite cannot grant an inbox', () => {
  const { app, tick } = fixture();
  const invite = app.issueInvite(a);
  tick(15 * 60_000);
  assert.equal(app.redeemInvite(invite), null);
  assert.equal(app.redeemInvite(invite), null);
});

test('only own proof reads inbox, including after constructing another service instance', () => {
  const { app, restart } = fixture();
  const invite = app.issueInvite(a);
  const ada = app.redeemInvite(invite);
  const ben = app.redeemInvite(app.issueInvite(b));
  assert.equal(app.deliver({ inboxId: ada.inboxId, channel: 'email', recipient: b.email, code: '174291' }), false);
  assert.equal(app.deliver({ inboxId: ada.inboxId, channel: 'sms', recipient: a.phone, code: '170291' }), true);
  assert.equal(app.deliver({ inboxId: ada.inboxId, channel: 'email', recipient: a.email, code: '174291' }), true);
  const otherInstance = restart();
  for (const inboxProof of [undefined, a.email, invite, ada.inboxId, ben.inboxProof]) {
    assert.equal(otherInstance.readInbox({ inboxId: ada.inboxId, inboxProof }), null);
  }
  assert.deepEqual(otherInstance.readInbox(ada), [{channel: 'sms', code: '170291'}, {channel: 'email', code: '174291'}]);
  assert.deepEqual(otherInstance.readInbox(ben), []);
});

test('delivery expires automatically; proof expiry and revocation deny future reads', () => {
  const { app, tick } = fixture();
  const ada = app.redeemInvite(app.issueInvite(a));
  const ben = app.redeemInvite(app.issueInvite(b));
  app.deliver({ inboxId: ada.inboxId, channel: 'email', recipient: a.email, code: '194591' });
  tick(5 * 60_000);
  assert.deepEqual(app.readInbox(ada), []);
  assert.equal(app.revokeInbox(ben.inboxProof), true);
  assert.equal(app.readInbox(ben), null);
  tick(24 * 60 * 60_000);
  assert.equal(app.readInbox(ada), null);
});

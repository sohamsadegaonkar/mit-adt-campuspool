'use strict';
const assert = require('node:assert/strict');
const { before, afterEach, test } = require('node:test');
const f = require('./postgres-fixture.cjs');
const ada = { email: 'qa-ada@campuspool.test', phone: '+12025550101' };
const ben = { email: 'qa-ben@campuspool.test', phone: '+12025550102' };
const message = 'fictional-message';
let store;

before(async () => { store = await f.boot(); });
afterEach(async () => {
  if (store) await store.use(async db => { await db.query('DELETE FROM booking; DELETE FROM owner'); });
});
const enroll = async (db, contacts = ada) => f.consume(db, await f.reserve(db, contacts, 0), 'enroll', 0);
async function activate(db, {owner}) {
  await db.query("UPDATE owner SET state='active' WHERE id=$1", [owner]);
  await db.query("INSERT INTO booking VALUES ('test-ride',$1,'reserved')", [owner]);
}
const count = async (db, table) => Number((await db.query('SELECT count(*) AS n FROM ' + table)).rows[0].n);
const assertBooking = async (db, id) => {
  const {rows} = await db.query('SELECT id,status FROM booking WHERE owner_id=$1', [id]);
  assert.deepEqual(rows, [{id:'test-ride',status:'reserved'}]);
};

test('rejects wrong execution mode and supplied live connection or transport variables', async () => {
  const env = {GITHUB_ACTIONS:'true', CP_FIXTURE_MODE:'postgres-no-send'};
  for (const patch of [{GITHUB_ACTIONS:'false'}, {CP_FIXTURE_MODE:'live'}, {PGHOST:'invalid.example.test'},
    {DATABASE_URL:'rejected-before-connect'}, {OTP_DATABASE_URL:'rejected-before-connect'}, {TWILIO_ACCOUNT_SID:'dummy'}]) {
    await assert.rejects(f.boot({...env,...patch}), /DISPOSABLE_NO_SEND_FIXTURE_REQUIRED/);
  }
  await store.use(async db => {
    const {rows:[r]} = await db.query("SELECT has_schema_privilege(current_user,'cp_fixture','CREATE') AS ddl, " +
      "has_table_privilege(current_user,'fixture_marker','UPDATE') AS modify_marker, rolsuper, rolcreaterole, rolcreatedb " +
      "FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(r, {ddl:false,modify_marker:false,rolsuper:false,rolcreaterole:false,rolcreatedb:false});
  });
});

test('two distinct PostgreSQL backends admit exactly one claimant; replay leaves one inbox and proof', async () => {
  const invite = await store.use(db => f.reserve(db, ada, 0));
  const [one,two] = await Promise.all([store.connect(),store.connect()]);
  try {
    const backendIds = await Promise.all([one,two].map(db => db.query('SELECT pg_backend_pid() AS pid')));
    assert.notEqual(backendIds[0].rows[0].pid, backendIds[1].rows[0].pid);
    const results = await Promise.all([one,two].map(db => f.consume(db, invite, 'enroll', 1)));
    assert.equal(results.filter(Boolean).length, 1);
  } finally { await Promise.all([one.end(),two.end()]); }
  await store.use(async db => {
    assert.equal(await count(db,'proof'), 1);
    assert.equal(await count(db,'ticket'), 0);
    assert.equal((await db.query('SELECT count(inbox)::int AS n FROM owner')).rows[0].n, 1);
    assert.equal(await f.consume(db, invite, 'enroll', 2), null);
  });
});

test('accepts only fictional contact pairs, enforces both uniqueness constraints and expires unused invites', async () => {
  await store.use(async db => {
    assert.equal(await f.reserve(db,{...ada,email:'person@example.com'},0), null);
    assert.equal(await f.reserve(db,{...ada,phone:'+12025550300'},0), null);
    const invite = await f.reserve(db,ada,0);
    assert.ok(invite);
    assert.equal(await f.reserve(db,{...ben,email:ada.email},0), null);
    assert.equal(await f.reserve(db,{...ben,phone:ada.phone},0), null);
    assert.equal(await f.consume(db,invite,'enroll',15), null);
    assert.equal(await count(db,'proof'),0);
  });
});

test('separate connections preserve active booking and rotate an unexpired proof at the same clock', async () => {
  const { original, renewal } = await store.use(async db => {
    const original = await enroll(db);
    await activate(db,original);
    assert.equal(await f.deliver(db,original.inbox,'email',ada.email,message,7),true);
    return {original,renewal:await f.issueRenewal(db,original.owner,7)};
  });
  await store.use(async db => {
    assert.equal(await f.consume(db,renewal,'enroll',8),null);
    assert.deepEqual(await f.read(db,original.inbox,original.proof,8),[{channel:'email',payload:message}]);
    const current = await f.consume(db,renewal,'renew',8);
    assert.ok(current.owner === original.owner && current.inbox === original.inbox);
    assert.equal(await f.consume(db,renewal,'renew',8),null);
    assert.equal(await f.read(db,original.inbox,original.proof,8),null);
    assert.deepEqual(await f.read(db,current.inbox,current.proof,8),[{channel:'email',payload:message}]);
    await assertBooking(db,current.owner);
  });
});

test('inbox and proof are scoped; only matching fixture deliveries succeed', async () => {
  await store.use(async db => {
    const a = await enroll(db), b = await enroll(db,ben);
    assert.equal(await f.deliver(db,a.inbox,'email',ben.email,message,1),false);
    assert.equal(await f.deliver(db,a.inbox,'sms',ada.email,message,1),false);
    assert.equal(await f.deliver(db,a.inbox,'smtp',ada.email,message,1),false);
    assert.equal(await f.deliver(db,a.inbox,'sms',ada.phone,message,1),true);
    assert.equal(await f.deliver(db,b.inbox,'email',ben.email,message,1),true);
    assert.equal(await f.read(db,a.inbox,b.proof,1),null);
    assert.equal(await f.read(db,b.inbox,a.proof,1),null);
    assert.equal(await f.read(db,a.inbox,null,1),null);
    assert.deepEqual(await f.read(db,a.inbox,a.proof,1),[{channel:'sms',payload:message}]);
    assert.deepEqual(await f.read(db,b.inbox,b.proof,1),[{channel:'email',payload:message}]);
  });
});

test('owner-bound pre-expiry revocation removes grant and delivery before any inbox read', async () => {
  const original = await store.use(async db => {
    const a = await enroll(db), b = await enroll(db,ben);
    await activate(db,a);
    assert.equal(await f.deliver(db,a.inbox,'email',ada.email,message,7),true);
    assert.equal(await f.revoke(db,b.owner,a.proof),false);
    assert.equal(await count(db,'delivery'),1);
    assert.equal(await f.revoke(db,a.owner,a.proof),true);
    return a;
  });
  await store.use(async db => {
    assert.equal(await count(db,'delivery'),0);
    assert.equal((await db.query('SELECT 1 FROM proof WHERE owner_id=$1',[original.owner])).rowCount,0);
    assert.equal(await f.read(db,original.inbox,original.proof,8),null);
    assert.equal(await f.deliver(db,original.inbox,'email',ada.email,message,8),false);
    await assertBooking(db,original.owner);
    assert.equal(await f.reserve(db,{...ben,email:ada.email},8),null);
    assert.equal(await f.reserve(db,{...ben,phone:ada.phone},8),null);
  });
});

test('maintenance is idempotent and physically removes expired rows without a tester read', async () => {
  await store.use(async db => {
    const a = await enroll(db);
    await activate(db,a);
    await f.deliver(db,a.inbox,'email',ada.email,message,0);
    await f.reserve(db,ben,0);
    await f.issueRenewal(db,a.owner,0);
    assert.equal(await count(db,'delivery'),1);
    assert.equal(await count(db,'ticket'),2);
    await f.maintain(db,24);
    await f.maintain(db,24);
    for (const table of ['delivery','proof','ticket']) assert.equal(await count(db,table),0);
    assert.equal(await count(db,'owner'),1);
    await assertBooking(db,a.owner);
    assert.equal(await f.reserve(db,{...ben,email:ada.email},24),null);
    assert.equal(await f.reserve(db,{...ben,phone:ada.phone},24),null);
    assert.ok(await f.reserve(db,ben,24));
  });
});

test('expiry denies access even before physical cleanup', async () => {
  await store.use(async db => {
    const a = await enroll(db);
    assert.equal(await f.deliver(db,a.inbox,'email',ada.email,message,12),true);
    assert.equal(await f.read(db,a.inbox,a.proof,15),null);
    assert.equal(await count(db,'delivery'),1);
    await activate(db,a);
    assert.deepEqual(await f.read(db,a.inbox,a.proof,17),[]);
    assert.equal(await f.read(db,a.inbox,a.proof,24),null);
  });
});

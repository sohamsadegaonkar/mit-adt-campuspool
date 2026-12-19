'use strict';

// Private, synthetic CI harness. Deliberately not loaded by the CampusPool server.
const { Client } = require('pg');
const { randomBytes, createHash } = require('node:crypto');
const host = '127.0.0.1';
const port = 55432;
const database = 'cp_no_send_fixture_ci';
const role = 'cp_fixture_actor';
const fresh = () => randomBytes(32).toString('base64url');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const token = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
const contact = (email, phone) => typeof email === 'string' && typeof phone === 'string' &&
  /^qa-[a-z0-9]{1,32}@campuspool\.test$/.test(email) && /^\+120255501[0-9]{2}$/.test(phone);

function client(user, password) {
  return new Client({ host, port, database, user, password, ssl: false, connectionTimeoutMillis: 4000,
    statement_timeout: 4000, application_name: 'cp_synthetic_fixture_test',
    options: '-c search_path=cp_fixture,pg_catalog' });
}

async function transaction(db, run) {
  await db.query('BEGIN');
  try {
    const result = await run();
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
}

async function boot(env = process.env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.CP_FIXTURE_MODE !== 'postgres-no-send' ||
      Object.keys(env).some(k => /^(?:DATABASE_URL$|OTP_DATABASE_URL$|RIDES_DATABASE_URL$|PG(?:HOST|PORT|DATABASE|USER|PASSWORD|SERVICE|OPTIONS)|RESEND_|SMTP_|TWILIO_|MSG91_|BREVO_)/.test(k))) {
    throw new Error('DISPOSABLE_NO_SEND_FIXTURE_REQUIRED');
  }
  const password = fresh();
  const marker = fresh();
  const admin = client('cp_fixture_bootstrap', 'local-fixture-only');
  try {
    await admin.connect();
    const { rows: [id] } = await admin.query(
      'SELECT current_database() AS db, current_user AS actor, to_regnamespace($1) IS NULL AS empty', ['cp_fixture']);
    if (id.db !== database || id.actor !== 'cp_fixture_bootstrap' || !id.empty) {
      throw new Error('UNEXPECTED_FIXTURE_DATABASE');
    }
    await transaction(admin, async () => {
      const { rows: [{ ddl }] } = await admin.query(
        "SELECT format('CREATE ROLE cp_fixture_actor LOGIN PASSWORD %L', $1::text) AS ddl", [password]);
      await admin.query(ddl);
      await admin.query("CREATE SCHEMA cp_fixture; REVOKE ALL ON SCHEMA cp_fixture FROM PUBLIC; GRANT USAGE ON SCHEMA cp_fixture TO cp_fixture_actor");
      await admin.query(
        "CREATE TABLE fixture_marker (value text NOT NULL);" +
        "CREATE TABLE owner (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, email text UNIQUE NOT NULL, phone text UNIQUE NOT NULL, state text NOT NULL CHECK (state IN ('pending','enrolled','active')), expires bigint NOT NULL, inbox text UNIQUE);" +
        "CREATE TABLE ticket (digest text PRIMARY KEY, owner_id bigint NOT NULL REFERENCES owner(id) ON DELETE CASCADE, kind text NOT NULL CHECK (kind IN ('enroll','renew')), expires bigint NOT NULL);" +
        "CREATE TABLE proof (owner_id bigint PRIMARY KEY REFERENCES owner(id) ON DELETE CASCADE, digest text UNIQUE NOT NULL, expires bigint NOT NULL);" +
        "CREATE TABLE delivery (owner_id bigint NOT NULL REFERENCES owner(id) ON DELETE CASCADE, channel text NOT NULL CHECK (channel IN ('email','sms')), payload text NOT NULL, expires bigint NOT NULL, PRIMARY KEY (owner_id,channel));" +
        "CREATE TABLE booking (id text PRIMARY KEY, owner_id bigint NOT NULL REFERENCES owner(id), status text NOT NULL);" +
        "GRANT SELECT ON fixture_marker TO cp_fixture_actor;" +
        "GRANT SELECT, INSERT, UPDATE, DELETE ON owner,ticket,proof,delivery,booking TO cp_fixture_actor;" +
        "GRANT USAGE ON SEQUENCE owner_id_seq TO cp_fixture_actor");
      await admin.query('INSERT INTO fixture_marker VALUES ($1)', [marker]);
    });
  } finally {
    await admin.end();
  }
  async function connect() {
    const db = client(role, password);
    try {
      await db.connect();
      const { rows: [id] } = await db.query(
        'SELECT current_database() AS db, current_user AS actor, value FROM cp_fixture.fixture_marker');
      if (id?.db !== database || id.actor !== role || id.value !== marker) {
        throw new Error('FIXTURE_IDENTITY_MISMATCH');
      }
      return db;
    } catch (err) {
      await db.end();
      throw err;
    }
  }
  return Object.freeze({ connect, use: async (run) => {
    const db = await connect();
    try { return await run(db); } finally { await db.end(); }
  } });
}

// Issuance and delivery are trusted test-harness calls, never public routes.
async function reserve(db, { email, phone }, now) {
  if (!contact(email, phone)) return null;
  const value = fresh();
  return transaction(db, async () => {
    const { rows: [owner] } = await db.query(
      "INSERT INTO owner(email,phone,state,expires) VALUES ($1,$2,'pending',$3) ON CONFLICT DO NOTHING RETURNING id",
      [email, phone, now + 15]);
    if (!owner) return null;
    await db.query("INSERT INTO ticket VALUES ($1,$2,'enroll',$3)", [digest(value), owner.id, now + 15]);
    return value;
  });
}

async function consume(db, value, kind, now) {
  if (!token(value) || !['enroll','renew'].includes(kind)) return null;
  return transaction(db, async () => {
    const key = digest(value);
    const { rows: [owner] } = await db.query(
      'SELECT o.id,o.state,o.inbox,o.expires FROM owner o JOIN ticket t ON o.id=t.owner_id ' +
      'WHERE t.digest=$1 AND t.kind=$2 AND t.expires>$3 FOR UPDATE OF o', [key, kind, now]);
    if (!owner || (kind === 'enroll' ? owner.state !== 'pending' || BigInt(owner.expires) <= BigInt(now) :
        owner.state !== 'active' || !owner.inbox)) return null;
    const {rowCount} = await db.query(
      'DELETE FROM ticket WHERE digest=$1 AND owner_id=$2 AND kind=$3 AND expires>$4', [key, owner.id, kind, now]);
    if (!rowCount) return null;
    const inbox = owner.inbox ?? fresh();
    if (kind === 'enroll') {
      await db.query("UPDATE owner SET state='enrolled', inbox=$1 WHERE id=$2", [inbox, owner.id]);
    }
    const proof = fresh();
    await db.query('INSERT INTO proof VALUES ($1,$2,$3) ON CONFLICT(owner_id) DO UPDATE ' +
      'SET digest=excluded.digest, expires=excluded.expires', [owner.id, digest(proof), now + 24]);
    return { owner: owner.id, inbox, proof };
  });
}

async function issueRenewal(db, owner, now) {
  const value = fresh();
  const {rowCount} = await db.query(
    "INSERT INTO ticket SELECT $1,id,'renew',$2 FROM owner WHERE id=$3 AND state='active' AND inbox IS NOT NULL",
    [digest(value), now + 15, owner]);
  return rowCount ? value : null;
}

async function deliver(db, inbox, channel, recipient, payload, now) {
  if (payload !== 'fictional-message') return false;
  return storeDelivery(db, inbox, channel, recipient, payload, now);
}

// Used only by the isolated browser harness. The storage rehearsal keeps its fixed marker.
async function deliverBrowserOtp(db, inbox, channel, recipient, payload, now) {
  if (typeof payload !== 'string' || !/^\d{6}$/.test(payload)) return false;
  return storeDelivery(db, inbox, channel, recipient, payload, now);
}

async function storeDelivery(db, inbox, channel, recipient, payload, now) {
  if (!token(inbox) || !['email','sms'].includes(channel)) return false;
  return transaction(db, async () => {
    const { rows: [owner] } = await db.query(
      "SELECT id,email,phone FROM owner WHERE inbox=$1 AND (state='active' OR expires>$2) FOR UPDATE", [inbox, now]);
    if (!owner || recipient !== (channel === 'email' ? owner.email : owner.phone)) return false;
    // Holding the owner lock orders delivery against renewal, revocation and maintenance.
    const valid = await db.query('SELECT 1 FROM proof WHERE owner_id=$1 AND expires>$2', [owner.id, now]);
    if (!valid.rowCount) return false;
    await db.query(
      'INSERT INTO delivery VALUES ($1,$2,$3,$4) ON CONFLICT(owner_id,channel) DO UPDATE ' +
      'SET payload=excluded.payload,expires=excluded.expires', [owner.id, channel, payload, now + 5]);
    return true;
  });
}

async function read(db, inbox, value, now) {
  if (!token(inbox) || !token(value)) return null;
  const result = await db.query(
    'SELECT d.channel,d.payload FROM owner o JOIN proof p ON o.id=p.owner_id ' +
    'LEFT JOIN delivery d ON d.owner_id=o.id AND d.expires>$3 ' +
    "WHERE o.inbox=$1 AND p.digest=$2 AND p.expires>$3 AND (o.state='active' OR o.expires>$3) ORDER BY d.channel",
    [inbox, digest(value), now]);
  return result.rowCount ? result.rows.filter(row => row.channel !== null) : null;
}

async function revoke(db, owner, value) {
  if (!token(value)) return false;
  return transaction(db, async () => {
    await db.query('SELECT id FROM owner WHERE id=$1 FOR UPDATE', [owner]);
    const {rowCount} = await db.query('DELETE FROM proof WHERE owner_id=$1 AND digest=$2', [owner, digest(value)]);
    if (!rowCount) return false;
    await db.query('DELETE FROM delivery WHERE owner_id=$1', [owner]);
    return true;
  });
}

async function maintain(db, now) {
  return transaction(db, async () => {
    // Fixture has at most a few owners. No hosted sweep or scheduling contract.
    await db.query('SELECT id FROM owner ORDER BY id FOR UPDATE');
    for (const table of ['delivery','proof','ticket']) {
      await db.query('DELETE FROM ' + table + ' WHERE expires<=$1', [now]);
    }
    await db.query("DELETE FROM owner WHERE state IN ('pending','enrolled') AND expires<=$1", [now]);
  });
}
module.exports = { boot, reserve, consume, issueRenewal, deliver, deliverBrowserOtp, read, revoke, maintain };

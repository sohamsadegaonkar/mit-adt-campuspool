"""Executable storage contract only. Disposable SQLite, no network, app, or migration."""
import hashlib
import multiprocessing as mp
import secrets
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path


SCHEMA = """
CREATE TABLE owner(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, state TEXT NOT NULL,
                   expires INTEGER NOT NULL, inbox TEXT UNIQUE);
CREATE TABLE ticket(digest TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
                    kind TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE grant_access(owner_id TEXT PRIMARY KEY REFERENCES owner(id) ON DELETE CASCADE,
                          digest TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE delivery(owner_id TEXT PRIMARY KEY REFERENCES owner(id) ON DELETE CASCADE,
                      fixture_payload TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE booking(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owner(id), status TEXT NOT NULL);
"""


def connect(path):
    db = sqlite3.connect(path, timeout=5)
    db.execute("PRAGMA foreign_keys = ON")
    return db


def digest(data):
    return hashlib.sha256(data.encode()).hexdigest()


def issue_for_fixture(db, owner_id, kind, expiry):
    """Represents a trusted server operator, not an HTTP endpoint or auth claim."""
    value = secrets.token_urlsafe(32)
    db.execute("INSERT INTO ticket VALUES (?, ?, ?, ?)", (digest(value), owner_id, kind, expiry))
    return value


def consume(db, value, kind, now):
    proof = secrets.token_urlsafe(32)
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "DELETE FROM ticket WHERE digest=? AND kind=? AND expires>? RETURNING owner_id",
            (digest(value), kind, now),
        ).fetchone()
        if row is None:
            return None
        owner_id = row[0]
        state, expires, inbox = db.execute(
            "SELECT state, expires, inbox FROM owner WHERE id=?", (owner_id,)
        ).fetchone()
        if kind == "enroll" and state == "pending" and expires > now:
            inbox = secrets.token_hex(16)
            db.execute("UPDATE owner SET state='enrolled', inbox=? WHERE id=?", (inbox, owner_id))
        elif kind != "renew" or state != "active" or inbox is None:
            return None
        db.execute(
            "INSERT INTO grant_access VALUES (?, ?, ?) ON CONFLICT(owner_id) DO UPDATE "
            "SET digest=excluded.digest, expires=excluded.expires",
            (owner_id, digest(proof), now + 24),
        )
        return owner_id, inbox, proof


def read_fixture(db, inbox, proof, now):
    return db.execute(
        "SELECT d.fixture_payload FROM owner o JOIN grant_access g ON g.owner_id=o.id "
        "JOIN delivery d ON d.owner_id=o.id WHERE o.inbox=? AND g.digest=? AND g.expires>? AND d.expires>?",
        (inbox, digest(proof), now, now),
    ).fetchone()


def maintain(db, now):
    with db:
        for table in ("delivery", "grant_access", "ticket"):
            db.execute("DELETE FROM " + table + " WHERE expires<=?", (now,))
        db.execute("DELETE FROM owner WHERE state IN ('pending','enrolled') AND expires<=?", (now,))


def worker(path, value, ready, go, results):
    with closing(connect(path)) as db:
        ready.put(True)
        if not go.wait(5):
            raise TimeoutError("worker start")
        # Send a boolean only, not an invite or an inbox proof.
        results.put(consume(db, value, "enroll", 0) is not None)


class DurableContractTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = str(Path(self.tmp.name) / "fixture.sqlite")
        with closing(connect(self.path)) as db:
            db.executescript(SCHEMA)
            with db:
                db.execute("INSERT INTO owner VALUES ('tester-a','qa-a@campuspool.test','pending',15,NULL)")

    def issue(self):
        with closing(connect(self.path)) as db, db:
            return issue_for_fixture(db, "tester-a", "enroll", 15)

    def test_two_independent_workers_create_one_inbox(self):
        invite = self.issue()
        ctx = mp.get_context("spawn")
        ready, results, go = ctx.Queue(), ctx.Queue(), ctx.Event()
        workers = [ctx.Process(target=worker, args=(self.path, invite, ready, go, results)) for _ in range(2)]
        try:
            for p in workers:
                p.start()
            for _ in workers:
                self.assertTrue(ready.get(timeout=8))
            go.set()
            self.assertEqual(sorted(results.get(timeout=8) for _ in workers), [False, True])
            for p in workers:
                p.join(timeout=8)
                self.assertEqual(p.exitcode, 0)
        finally:
            for p in workers:
                if p.is_alive():
                    p.terminate()
                    p.join()
        with closing(connect(self.path)) as reopened:
            self.assertEqual(reopened.execute("SELECT count(*) FROM owner WHERE inbox IS NOT NULL").fetchone(), (1,))
            self.assertEqual(reopened.execute("SELECT count(*) FROM grant_access").fetchone(), (1,))
            self.assertIsNone(consume(reopened, invite, "enroll", 1))

    def test_renew_same_booking_after_reopen_and_deny_previous_proof(self):
        invite = self.issue()
        with closing(connect(self.path)) as db:
            owner, inbox, old_proof = consume(db, invite, "enroll", 0)
            with db:
                db.execute("UPDATE owner SET state='active' WHERE id=?", (owner,))
                db.execute("INSERT INTO booking VALUES ('ride-1',?,'reserved')", (owner,))
                renewal = issue_for_fixture(db, owner, "renew", 30)
        with closing(connect(self.path)) as reopened:
            with reopened:
                reopened.execute("INSERT INTO delivery VALUES (?, 'fictional-message', 29)", (owner,))
            self.assertIsNone(read_fixture(reopened, inbox, old_proof, 24))
            self.assertIsNone(consume(reopened, renewal, "enroll", 25))
            new_owner, same_inbox, new_proof = consume(reopened, renewal, "renew", 25)
            self.assertEqual((new_owner, same_inbox), (owner, inbox))
            self.assertIsNone(consume(reopened, renewal, "renew", 26))
            self.assertIsNone(read_fixture(reopened, inbox, old_proof, 26))
            self.assertIsNone(read_fixture(reopened, "other-inbox", new_proof, 26))
            self.assertEqual(read_fixture(reopened, inbox, new_proof, 26), ("fictional-message",))
            self.assertEqual(reopened.execute("SELECT id,status FROM booking WHERE owner_id=?", (new_owner,)).fetchone(),
                             ("ride-1", "reserved"))

    def test_maintenance_deletes_without_read_and_releases_only_unbound_contacts(self):
        invite = self.issue()
        with closing(connect(self.path)) as db:
            owner, _, _ = consume(db, invite, "enroll", 0)
            with db:
                db.execute("UPDATE owner SET state='active' WHERE id=?", (owner,))
                db.execute("INSERT INTO delivery VALUES (?, 'expired-fixture', 5)", (owner,))
                db.execute("INSERT INTO owner VALUES ('pending','qa-b@campuspool.test','pending',15,NULL)")
                issue_for_fixture(db, "pending", "enroll", 15)
        with closing(connect(self.path)) as reopened:
            maintain(reopened, 24)
            maintain(reopened, 24)
            for table in ("delivery", "ticket", "grant_access"):
                self.assertEqual(reopened.execute("SELECT count(*) FROM " + table).fetchone(), (0,))
            self.assertEqual(reopened.execute("SELECT id FROM owner").fetchall(), [("tester-a",)])
            with self.assertRaises(sqlite3.IntegrityError), reopened:
                reopened.execute("INSERT INTO owner VALUES ('other','qa-a@campuspool.test','pending',30,NULL)")
            with reopened:
                reopened.execute("INSERT INTO owner VALUES ('other','qa-b@campuspool.test','pending',30,NULL)")


if __name__ == "__main__":
    unittest.main(verbosity=2)

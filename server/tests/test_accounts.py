"""T1-07: local sign-in. Passwordless users appear in the picker; users with a password never do and must type it."""

from __future__ import annotations

from prodox import accounts, db


def _set_password(world, email: str, password: str) -> None:
    conn = db.connect(world.settings)
    try:
        user = db.one(conn, "SELECT id FROM users WHERE email = ?", (email,))
        accounts.set_password(conn, user["id"], password)
    finally:
        conn.close()


def test_t1_07_picker_login_password_logout(world):
    c = world.client
    listed = {a["email"] for a in c.get("/api/auth/accounts").json()}
    assert {"alice@acme.test", "rita@acme.test", "dave@acme.test", "victor@acme.test"} <= listed

    r = c.post("/api/auth/login", json={"email": "rita@acme.test"})
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    me = c.get("/api/me", headers={"Authorization": f"Bearer {token}"}).json()
    assert me["actor"] == "rita@acme.test" and me["actor_type"] == "human"

    _set_password(world, "dave@acme.test", "correct horse")
    listed = c.get("/api/auth/accounts").json()
    assert "dave@acme.test" not in {a["email"] for a in listed}
    assert all(a["has_password"] is False for a in listed)

    for body in ({"email": "dave@acme.test"}, {"email": "dave@acme.test", "password": "wrong pass"},
                 {"email": "nobody@acme.test"}):
        r = c.post("/api/auth/login", json=body)
        assert r.status_code == 401 and r.json()["error"]["message"] == "Wrong email or password", r.text
    r = c.post("/api/auth/login", json={"email": "dave@acme.test", "password": "correct horse"})
    assert r.status_code == 200, r.text

    h = {"Authorization": f"Bearer {token}"}
    assert c.post("/api/auth/password", json={"password": "short"}, headers=h).status_code == 422
    assert c.post("/api/auth/password", json={"password": "rita-secret"}, headers=h).status_code == 200
    assert "rita@acme.test" not in {a["email"] for a in c.get("/api/auth/accounts").json()}
    assert c.post("/api/auth/login", json={"email": "rita@acme.test"}).status_code == 401

    agent = c.post("/api/auth/password", json={"password": "agent-pass"}, headers=world.h("agent"))
    assert agent.status_code == 403

    assert c.post("/api/auth/logout", headers=h).status_code == 200
    assert c.get("/api/me", headers=h).status_code == 401


WRONG = {"email": "dave@acme.test", "password": "nope-nope"}
RIGHT = {"email": "DAVE@acme.test ", "password": "correct horse"}


def test_t1_07_five_wrong_passwords_lock_the_email_until_they_age_out(world):
    c = world.client
    _set_password(world, "dave@acme.test", "correct horse")
    for _ in range(5):
        assert c.post("/api/auth/login", json=WRONG).status_code == 401
        world.clock.advance(60)
    locked = c.post("/api/auth/login", json=RIGHT)
    assert locked.status_code == 429 and "Try again in" in locked.json()["error"]["message"], locked.text
    # Picker sign-ins from the same browser are never blocked.
    assert c.post("/api/auth/login", json={"email": "rita@acme.test"}).status_code == 200
    # The window slides: once the first failure is 15 minutes old the email unlocks (attempts while locked don't count).
    world.clock.advance(900 - 5 * 60 + 1)
    assert c.post("/api/auth/login", json=RIGHT).status_code == 200


def test_t1_07_one_guess_per_window_never_locks_and_success_clears_counts(world):
    c = world.client
    _set_password(world, "dave@acme.test", "correct horse")
    for _ in range(12):  # one wrong guess every 4 minutes: never 5 inside 15 minutes
        assert c.post("/api/auth/login", json=WRONG).status_code == 401
        world.clock.advance(240)
    world.clock.advance(901)
    for _ in range(4):
        assert c.post("/api/auth/login", json=WRONG).status_code == 401
    assert c.post("/api/auth/login", json=RIGHT).status_code == 200  # clears this email and address
    for _ in range(4):
        assert c.post("/api/auth/login", json=WRONG).status_code == 401
    assert c.post("/api/auth/login", json=RIGHT).status_code == 200


def test_t1_07_many_emails_from_one_address_hit_the_ip_limit(world):
    c = world.client
    _set_password(world, "dave@acme.test", "correct horse")
    for i in range(20):
        assert c.post("/api/auth/login", json={"email": f"nobody{i}@acme.test"}).status_code == 401
    assert c.post("/api/auth/login", json=RIGHT).status_code == 429
    assert c.post("/api/auth/login", json={"email": "rita@acme.test"}).status_code == 200  # picker still works
    world.clock.advance(901)
    assert c.post("/api/auth/login", json=RIGHT).status_code == 200


def test_t1_07_changing_a_password_needs_the_current_one_and_signs_out_elsewhere(world):
    c = world.client
    first = c.post("/api/auth/login", json={"email": "Rita@Acme.test"}).json()["token"]
    other = c.post("/api/auth/login", json={"email": "rita@acme.test"}).json()["token"]
    h = {"Authorization": f"Bearer {first}"}
    assert c.post("/api/auth/password", json={"password": "first-secret"}, headers=h).status_code == 200
    assert c.get("/api/me", headers={"Authorization": f"Bearer {other}"}).status_code == 401
    assert c.get("/api/me", headers=world.h("rita")).status_code == 401  # the demo token is revoked too
    assert c.post("/api/auth/password", json={"password": "second-secret"}, headers=h).status_code == 422
    assert c.post("/api/auth/password", json={"password": "second-secret", "current_password": "wrong-one"}, headers=h).status_code == 422
    r = c.post("/api/auth/password", json={"password": "second-secret", "current_password": "first-secret"}, headers=h)
    assert r.status_code == 200, r.text
    assert c.post("/api/auth/login", json={"email": "rita@acme.test", "password": "second-secret"}).status_code == 200


def test_dns_rebinding_host_is_refused(world):
    assert world.client.get("/api/health", headers={"Host": "evil.example"}).status_code == 400
    assert world.client.get("/api/auth/accounts", headers={"Host": "evil.example:8000"}).status_code == 400
    assert world.client.get("/api/health", headers={"Host": "localhost:8000"}).status_code == 200


def test_demo_seeds_one_pending_change_without_changing_the_policy(world):
    from prodox.demo import PENDING_DOC, seed_demo, seed_pending_change

    seeded = seed_demo(world.settings)
    seed_pending_change(world.settings, seeded)
    seed_pending_change(world.settings, seeded)  # idempotent
    queue = world.client.get(world.url("/review-queue"), headers=world.h("rita")).json()
    assert [q["doc_id"] for q in queue if q["kind"] == "proposal"] == [PENDING_DOC]
    assert world.client.get(world.url(""), headers=world.h("alice")).json()["require_human_approval"] is False
    pending = next(q for q in queue if q["kind"] == "proposal")
    assert pending["title"] == "Invoice API" and pending["trust"] == "in_review" and pending["actor_type"] == "human"

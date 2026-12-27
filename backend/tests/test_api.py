import asyncio
import json

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from app.core.config import get_settings
from app.db.firestore import get_db
from app.main import create_app
from app.services.predictions import score_over_predictions
from app.services.scoreboard import compute_scoreboard


@pytest.mark.asyncio
async def test_health_endpoint():
    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_auth_signup_ignores_role_and_rbac():
    app = create_app()
    settings = get_settings()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Unauthenticated protected route -> 401
        unauth = await client.post("/api/matches/demo/simulate")
        assert unauth.status_code == 401

        # Signup sending role="admin" must be ignored -> always "fan"
        signup = await client.post(
            "/api/auth/signup",
            json={
                "email": "fan@example.com",
                "password": "password123",
                "name": "Ravi",
                "role": "admin",
            },
        )
        assert signup.status_code == 201
        data = signup.json()
        assert data["user"]["role"] == "fan"
        fan_token = data["token"]

        # Fan calling simulate -> 403
        fan_sim = await client.post(
            "/api/matches/demo/simulate",
            headers={"Authorization": f"Bearer {fan_token}"},
        )
        assert fan_sim.status_code == 403

        # Admin login -> 200 & can simulate
        admin_login = await client.post(
            "/api/auth/login",
            json={"email": settings.ADMIN_EMAIL, "password": settings.ADMIN_PASSWORD},
        )
        assert admin_login.status_code == 200
        admin_token = admin_login.json()["token"]
        assert admin_login.json()["user"]["role"] == "admin"

        admin_sim = await client.post(
            "/api/matches/demo/simulate",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert admin_sim.status_code == 200
        assert admin_sim.json()["ball"]["seq"] == 1


@pytest.mark.asyncio
async def test_wides_and_noballs_scoreboard_recount():
    db = get_db()
    balls = [
        {"matchId": "demo", "seq": 1, "cycle": 1, "innings": 1, "over": 1, "ballInOver": 1, "batter": "A. Sharma", "bowler": "P. Cummins", "runs": 4, "extras": 0, "extraType": None, "wicket": None},
        {"matchId": "demo", "seq": 2, "cycle": 1, "innings": 1, "over": 1, "ballInOver": 2, "batter": "A. Sharma", "bowler": "P. Cummins", "runs": 0, "extras": 1, "extraType": "wide", "wicket": None},
        {"matchId": "demo", "seq": 3, "cycle": 1, "innings": 1, "over": 1, "ballInOver": 2, "batter": "A. Sharma", "bowler": "P. Cummins", "runs": 6, "extras": 1, "extraType": "no-ball", "wicket": None},
        {"matchId": "demo", "seq": 4, "cycle": 1, "innings": 1, "over": 1, "ballInOver": 2, "batter": "A. Sharma", "bowler": "P. Cummins", "runs": 0, "extras": 0, "extraType": None, "wicket": "caught"},
    ]
    for b in balls:
        await db.create_doc("balls", f"demo_{b['seq']}", b)

    board = compute_scoreboard(balls, current_innings=1)
    assert board["runs"] == 12  # 4 + 1 + 7 + 0
    assert board["wickets"] == 1
    assert board["legalBalls"] == 2  # wide and no-ball excluded
    assert board["overs"] == "0.2"
    assert board["runRate"] == 36.0


@pytest.mark.asyncio
async def test_predictions_uniqueness_lock_and_idempotent_scoring():
    app = create_app()
    db = get_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        signup = await client.post(
            "/api/auth/signup",
            json={"email": "pred@example.com", "password": "password123", "name": "Priya"},
        )
        token = signup.json()["token"]
        headers = {"Authorization": f"Bearer {token}"}

        # Predict over 2 before over 2 starts -> 201
        r1 = await client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 2, "bucket": "6-10"},
            headers=headers,
        )
        assert r1.status_code == 201

        # Duplicate prediction for same over -> 409
        r2 = await client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 2, "bucket": "11+"},
            headers=headers,
        )
        assert r2.status_code == 409

        # Bowl a ball in over 1, then try predicting over 1 -> 400 (locked)
        await db.create_doc(
            "balls",
            "demo_1",
            {"matchId": "demo", "seq": 1, "cycle": 1, "innings": 1, "over": 1, "ballInOver": 1, "runs": 2, "extras": 0, "extraType": None, "wicket": None},
        )
        late = await client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 1, "bucket": "0-5"},
            headers=headers,
        )
        assert late.status_code == 400

        # Add 6 legal balls for over 2 totaling 8 runs (bucket "6-10" -> 10 pts)
        for i in range(1, 7):
            await db.create_doc(
                "balls",
                f"demo_{i+1}",
                {"matchId": "demo", "seq": i + 1, "cycle": 1, "innings": 1, "over": 2, "ballInOver": i, "runs": 1 if i < 5 else 2, "extras": 0, "extraType": None, "wicket": None},
            )

        assert await score_over_predictions(db, "demo", 1, 1, 2) is True
        # Scoring a second time must be a no-op (idempotent)
        assert await score_over_predictions(db, "demo", 1, 1, 2) is False

        lb = await client.get("/api/matches/demo/leaderboard")
        assert lb.status_code == 200
        rows = lb.json()
        assert len(rows) == 1
        assert rows[0]["points"] == 10


@pytest.mark.asyncio
async def test_chat_rate_limit_and_moderation():
    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        signup = await client.post(
            "/api/auth/signup",
            json={"email": "chat@example.com", "password": "password123", "name": "Arjun"},
        )
        headers = {"Authorization": f"Bearer {signup.json()['token']}"}

        # Abusive message -> 422
        abuse = await client.post(
            "/api/matches/demo/chat",
            json={"text": "You are an idiot"},
            headers=headers,
        )
        assert abuse.status_code == 422

        # 5 valid messages succeed, 6th within 10s -> 429
        # Note: the 422 above also counted towards rate-limit window, so let's send 4 more valid + 1 over limit
        for i in range(4):
            ok = await client.post(
                "/api/matches/demo/chat",
                json={"text": f"Great shot #{i}!"},
                headers=headers,
            )
            assert ok.status_code == 201

        sixth = await client.post(
            "/api/matches/demo/chat",
            json={"text": "One too many"},
            headers=headers,
        )
        assert sixth.status_code == 429


@pytest.mark.asyncio
async def test_ask_match_grounded_and_refusal():
    app = create_app()
    db = get_db()
    await db.create_doc(
        "balls",
        "demo_1",
        {"matchId": "demo", "seq": 1, "cycle": 1, "innings": 1, "over": 1, "ballInOver": 1, "batter": "A. Sharma", "bowler": "P. Cummins", "runs": 6, "extras": 0, "extraType": None, "wicket": None},
    )

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        signup = await client.post(
            "/api/auth/signup",
            json={"email": "ask@example.com", "password": "password123", "name": "Meera"},
        )
        headers = {"Authorization": f"Bearer {signup.json()['token']}"}

        top = await client.post(
            "/api/matches/demo/ask",
            json={"question": "Who is the top scorer?"},
            headers=headers,
        )
        assert top.status_code == 200
        assert "A. Sharma" in top.json()["answer"]
        assert "6" in top.json()["answer"]

        refused = await client.post(
            "/api/matches/demo/ask",
            json={"question": "Will India win?"},
            headers=headers,
        )
        assert refused.status_code == 200
        assert refused.json()["answer"] == "I can't answer that from this match's data."


def test_websocket_reconnect_since_replay():
    app = create_app()
    with TestClient(app) as client:
        # Login as admin and simulate 3 balls
        settings = get_settings()
        login = client.post(
            "/api/auth/login",
            json={"email": settings.ADMIN_EMAIL, "password": settings.ADMIN_PASSWORD},
        )
        token = login.json()["token"]
        for _ in range(3):
            res = client.post(
                "/api/matches/demo/simulate",
                headers={"Authorization": f"Bearer {token}"},
            )
            assert res.status_code == 200

        # Connect with since=1 -> should receive seq 2 and seq 3 in order
        with client.websocket_connect("/ws?matchId=demo&since=1") as ws:
            m1 = json.loads(ws.receive_text())
            m2 = json.loads(ws.receive_text())
            assert m1["type"] == "ball" and m1["seq"] == 2
            assert m2["type"] == "ball" and m2["seq"] == 3

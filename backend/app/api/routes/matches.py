from __future__ import annotations

import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import get_current_user, require_admin
from app.db.firestore import get_db
from app.schemas.match import AskRequest, ChatRequest, PredictionRequest
from app.services.ai import answer_match_question, moderate_chat_message
from app.services.predictions import create_prediction, get_leaderboard
from app.services.scoreboard import compute_scoreboard
from app.services.simulator import bowl_next_ball
from app.services.ws_hub import ws_hub

router = APIRouter(prefix="/api/matches", tags=["matches"])

# Per-user sliding window for chat rate limiting: 5 messages per 10 seconds
_CHAT_WINDOW_SECONDS = 10.0
_CHAT_MAX_MESSAGES = 5
_chat_timestamps: dict[str, deque[float]] = defaultdict(deque)


def reset_chat_rate_limits() -> None:
    _chat_timestamps.clear()


@router.get("")
async def list_matches() -> list[dict[str, Any]]:
    db = get_db()
    matches = await db.query("matches")
    result: list[dict[str, Any]] = []
    for m in matches:
        cycle = int(m.get("currentCycle", 1))
        current_inn = int(m.get("currentInnings", 1))
        balls = await db.query(
            "balls",
            filters=[("matchId", "==", m["id"]), ("cycle", "==", cycle)],
            order_by="seq",
        )
        scoreboard = compute_scoreboard(balls, current_innings=current_inn)
        result.append({**m, "scoreboard": scoreboard})
    return result


@router.get("/{match_id}/balls")
async def get_match_balls(
    match_id: str,
    since: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    db = get_db()
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")

    balls = await db.query(
        "balls",
        filters=[("matchId", "==", match_id), ("seq", ">", since)],
        order_by="seq",
    )
    return {"balls": balls}


@router.post("/{match_id}/predictions", status_code=status.HTTP_201_CREATED)
async def submit_prediction(
    match_id: str,
    body: PredictionRequest,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    return await create_prediction(
        db=db,
        user=user,
        match_id=match_id,
        innings=body.innings,
        over=body.over,
        bucket=body.bucket,
    )


@router.get("/{match_id}/leaderboard")
async def match_leaderboard(match_id: str) -> list[dict[str, Any]]:
    db = get_db()
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")
    return await get_leaderboard(db, match_id, cycle=int(match.get("currentCycle", 1)))


@router.get("/{match_id}/chat")
async def get_chat_history(match_id: str) -> list[dict[str, Any]]:
    db = get_db()
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")
    return await db.query(
        "chat_messages",
        filters=[("matchId", "==", match_id)],
        order_by="createdAt",
        limit=50,
    )


@router.post("/{match_id}/chat", status_code=status.HTTP_201_CREATED)
async def post_chat_message(
    match_id: str,
    body: ChatRequest,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")

    # 1. Rate limit: 5 messages per 10 seconds per user -> 429
    now_mono = time.monotonic()
    q = _chat_timestamps[user["id"]]
    while q and (now_mono - q[0]) > _CHAT_WINDOW_SECONDS:
        q.popleft()
    if len(q) >= _CHAT_MAX_MESSAGES:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded: max 5 messages per 10 seconds",
        )
    q.append(now_mono)

    # 2. AI moderation -> 422 if abusive (never broadcast)
    clean_text = body.text.strip()
    allowed, reason = await moderate_chat_message(clean_text)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=reason or "Message blocked by moderation",
        )

    msg = await db.create_doc(
        "chat_messages",
        None,
        {
            "userId": user["id"],
            "userName": user.get("name", "Fan"),
            "matchId": match_id,
            "text": clean_text,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        },
    )

    await ws_hub.broadcast(
        match_id,
        {
            "type": "chat",
            "id": msg["id"],
            "matchId": match_id,
            "userId": msg["userId"],
            "userName": msg["userName"],
            "text": msg["text"],
            "createdAt": msg["createdAt"],
        },
    )
    return msg


@router.post("/{match_id}/ask")
async def ask_match(
    match_id: str,
    body: AskRequest,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")

    cycle = int(match.get("currentCycle", 1))
    current_innings = int(match.get("currentInnings", 1))
    balls = await db.query(
        "balls",
        filters=[("matchId", "==", match_id), ("cycle", "==", cycle)],
        order_by="seq",
    )
    answer = await answer_match_question(
        question=body.question,
        balls=balls,
        current_innings=current_innings,
    )
    return {"answer": answer}


@router.post("/{match_id}/simulate")
async def simulate_ball(
    match_id: str,
    admin: dict[str, Any] = Depends(require_admin),
) -> dict[str, Any]:
    db = get_db()
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")
    ball = await bowl_next_ball(db=db, match_id=match_id)
    return {"ball": ball}

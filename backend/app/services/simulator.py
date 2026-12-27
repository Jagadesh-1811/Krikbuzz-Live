from __future__ import annotations

import asyncio
import logging
import random
from datetime import datetime, timezone
from typing import Any

from app.core.config import get_settings
from app.db.firestore import DocumentAlreadyExistsError, FirestoreDB, get_db
from app.services.ai import generate_ball_commentary, generate_innings_summary
from app.services.predictions import score_over_predictions
from app.services.scoreboard import is_legal_ball
from app.services.ws_hub import ws_hub

logger = logging.getLogger(__name__)

TEAM_LINEUPS = {
    "IND": {
        "batters": ["A. Sharma", "S. Gill", "V. Kohli", "S. Yadav", "H. Pandya", "R. Jadeja"],
        "bowlers": ["J. Bumrah", "M. Siraj", "A. Patel", "K. Yadav"],
    },
    "AUS": {
        "batters": ["T. Head", "M. Marsh", "S. Smith", "G. Maxwell", "M. Stoinis", "T. David"],
        "bowlers": ["P. Cummins", "M. Starc", "A. Zampa", "J. Hazlewood"],
    },
}

_sim_lock = asyncio.Lock()
_simulator_task: asyncio.Task[Any] | None = None


def _pick_delivery_outcome() -> tuple[int, int, str | None, str | None]:
    roll = random.random()
    if roll < 0.28:
        return 0, 0, None, None
    if roll < 0.62:
        return 1, 0, None, None
    if roll < 0.74:
        return 2, 0, None, None
    if roll < 0.85:
        return 4, 0, None, None
    if roll < 0.91:
        return 6, 0, None, None
    if roll < 0.95:
        return 0, 1, "wide", None
    if roll < 0.97:
        return random.choice([0, 1, 4]), 1, "no-ball", None
    return 0, 0, None, random.choice(["caught", "bowled", "lbw"])


async def _attach_commentary(db: FirestoreDB, match_id: str, ball: dict[str, Any]) -> None:
    try:
        commentary = await generate_ball_commentary(ball)
        await db.update_doc("balls", ball["id"], {"commentary": commentary})
        await ws_hub.broadcast(
            match_id,
            {
                "type": "commentary",
                "matchId": match_id,
                "seq": ball["seq"],
                "commentary": commentary,
            },
        )
    except Exception as exc:
        logger.debug("Background commentary failed for seq %s: %s", ball.get("seq"), exc)


async def bowl_next_ball(
    db: FirestoreDB | None = None,
    match_id: str | None = None,
) -> dict[str, Any]:
    """Generate, persist (before broadcast), and broadcast the next delivery."""
    settings = get_settings()
    db = db or get_db()
    match_id = match_id or settings.DEMO_MATCH_ID

    async with _sim_lock:
        match = await db.get_doc("matches", match_id)
        if not match:
            raise ValueError(f"Match {match_id} not found")

        cycle = int(match.get("currentCycle", 1))
        innings = int(match.get("currentInnings", 1))
        overs_limit = int(match.get("oversPerInnings", settings.OVERS_PER_INNINGS))
        all_match_balls = await db.query(
            "balls",
            filters=[("matchId", "==", match_id)],
        )
        max_existing_seq = max((int(b.get("seq", 0)) for b in all_match_balls), default=0)
        next_seq = max(int(match.get("lastSeq", 0)), max_existing_seq) + 1

        cycle_balls = await db.query(
            "balls",
            filters=[
                ("matchId", "==", match_id),
                ("cycle", "==", cycle),
                ("innings", "==", innings),
            ],
            order_by="seq",
        )

        legal_count = sum(1 for b in cycle_balls if is_legal_ball(b))
        wickets_count = sum(1 for b in cycle_balls if b.get("wicket"))

        # Check if innings already finished (e.g. overs complete or all out)
        if legal_count >= overs_limit * 6 or wickets_count >= 5:
            # Score the final over if not yet scored
            last_over_num = max((int(b.get("over", 1)) for b in cycle_balls), default=1)
            await score_over_predictions(db, match_id, cycle, innings, last_over_num)

            summary = generate_innings_summary(cycle_balls, innings)
            await ws_hub.broadcast(
                match_id,
                {"type": "summary", "matchId": match_id, "cycle": cycle, **summary},
            )

            if innings == 1:
                innings = 2
            else:
                cycle += 1
                innings = 1
            legal_count = 0
            wickets_count = 0
            cycle_balls = []
            await db.update_doc(
                "matches",
                match_id,
                {"currentCycle": cycle, "currentInnings": innings},
            )

        current_over = (legal_count // 6) + 1
        ball_in_over = (legal_count % 6) + 1

        teams = match.get("teams", ["IND", "AUS"])
        batting_team = teams[0] if innings == 1 else teams[1]
        bowling_team = teams[1] if innings == 1 else teams[0]

        batters = TEAM_LINEUPS.get(batting_team, TEAM_LINEUPS["IND"])["batters"]
        bowlers = TEAM_LINEUPS.get(bowling_team, TEAM_LINEUPS["AUS"])["bowlers"]

        batter = batters[min(wickets_count, len(batters) - 1)]
        bowler = bowlers[(current_over - 1) % len(bowlers)]

        runs, extras, extra_type, wicket = _pick_delivery_outcome()
        now = datetime.now(timezone.utc).isoformat()

        ball_doc_id = f"{match_id}_{next_seq}"
        ball_data: dict[str, Any] = {
            "id": ball_doc_id,
            "matchId": match_id,
            "seq": next_seq,
            "cycle": cycle,
            "innings": innings,
            "over": current_over,
            "ballInOver": ball_in_over,
            "batter": batter,
            "bowler": bowler,
            "runs": runs,
            "extras": extras,
            "extraType": extra_type,
            "wicket": wicket,
            "commentary": None,
            "createdAt": now,
        }

        # 1. Save ball to DB BEFORE broadcasting (retry next seq if doc already exists)
        for _ in range(100):
            ball_doc_id = f"{match_id}_{next_seq}"
            ball_data["id"] = ball_doc_id
            ball_data["seq"] = next_seq
            try:
                await db.create_doc("balls", ball_doc_id, ball_data)
                break
            except DocumentAlreadyExistsError:
                next_seq += 1
        else:
            await db.set_doc("balls", f"{match_id}_{next_seq}", ball_data)

        await db.update_doc(
            "matches",
            match_id,
            {
                "lastSeq": next_seq,
                "currentCycle": cycle,
                "currentInnings": innings,
                "updatedAt": now,
            },
        )

        # 2. Broadcast ball immediately
        await ws_hub.broadcast(match_id, {"type": "ball", **ball_data})

        # 3. Kick off background AI commentary (never delays the ball)
        asyncio.create_task(_attach_commentary(db, match_id, ball_data))

        # 4. If over just completed (6th legal ball) or innings ended, score predictions
        new_legal_count = legal_count + (1 if is_legal_ball(ball_data) else 0)
        new_wickets = wickets_count + (1 if wicket else 0)
        over_completed = is_legal_ball(ball_data) and (new_legal_count % 6 == 0)
        innings_ended = new_legal_count >= overs_limit * 6 or new_wickets >= 5

        if over_completed or innings_ended:
            await score_over_predictions(db, match_id, cycle, innings, current_over)

        return ball_data


async def _simulator_loop() -> None:
    settings = get_settings()
    logger.info(
        "Ball simulator started (match=%s, interval=%.1fs)",
        settings.DEMO_MATCH_ID,
        settings.SIMULATOR_INTERVAL_SECONDS,
    )
    try:
        while True:
            await asyncio.sleep(settings.SIMULATOR_INTERVAL_SECONDS)
            try:
                await bowl_next_ball()
            except Exception as exc:
                logger.exception("Simulator tick error: %s", exc)
    except asyncio.CancelledError:
        logger.info("Ball simulator stopped")


def start_simulator() -> None:
    global _simulator_task
    settings = get_settings()
    if settings.SIMULATOR_ENABLED and (_simulator_task is None or _simulator_task.done()):
        _simulator_task = asyncio.create_task(_simulator_loop())


async def stop_simulator() -> None:
    global _simulator_task
    if _simulator_task and not _simulator_task.done():
        _simulator_task.cancel()
        try:
            await _simulator_task
        except asyncio.CancelledError:
            pass
    _simulator_task = None

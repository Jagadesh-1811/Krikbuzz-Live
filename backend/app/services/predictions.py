from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, status

from app.db.firestore import DocumentAlreadyExistsError, FirestoreDB
from app.services.scoreboard import runs_to_bucket, score_bucket_prediction
from app.services.ws_hub import ws_hub


async def create_prediction(
    db: FirestoreDB,
    user: dict[str, Any],
    match_id: str,
    innings: int,
    over: int,
    bucket: str,
) -> dict[str, Any]:
    match = await db.get_doc("matches", match_id)
    if not match:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Match not found")

    cycle = int(match.get("currentCycle", 1))
    current_innings = int(match.get("currentInnings", 1))

    if innings < current_innings:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot predict for a completed innings",
        )

    # Check if that over has already started (any ball bowled in this cycle, innings, over)
    existing_over_balls = await db.query(
        "balls",
        filters=[
            ("matchId", "==", match_id),
            ("cycle", "==", cycle),
            ("innings", "==", innings),
            ("over", "==", over),
        ],
        limit=1,
    )
    if existing_over_balls:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Predictions are locked once the over starts",
        )

    # Enforce unique (userId, matchId, cycle, innings, over) via deterministic doc ID
    doc_id = f"{user['id']}_{match_id}_{cycle}_{innings}_{over}"
    now = datetime.now(timezone.utc).isoformat()
    payload = {
        "id": doc_id,
        "userId": user["id"],
        "userName": user.get("name", "Fan"),
        "matchId": match_id,
        "cycle": cycle,
        "innings": innings,
        "over": over,
        "bucket": bucket,
        "points": 0,
        "scored": False,
        "createdAt": now,
    }
    try:
        return await db.create_doc("predictions", doc_id, payload)
    except DocumentAlreadyExistsError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="You have already predicted this over",
        )


async def score_over_predictions(
    db: FirestoreDB,
    match_id: str,
    cycle: int,
    innings: int,
    over: int,
) -> bool:
    """Idempotently score all unscored predictions for a completed over."""
    over_balls = await db.query(
        "balls",
        filters=[
            ("matchId", "==", match_id),
            ("cycle", "==", cycle),
            ("innings", "==", innings),
            ("over", "==", over),
        ],
    )
    if not over_balls:
        return False

    over_runs = sum(int(b.get("runs", 0)) + int(b.get("extras", 0)) for b in over_balls)
    actual_bucket = runs_to_bucket(over_runs)

    preds = await db.query(
        "predictions",
        filters=[
            ("matchId", "==", match_id),
            ("cycle", "==", cycle),
            ("innings", "==", innings),
            ("over", "==", over),
        ],
    )

    updated_any = False
    for pred in preds:
        if pred.get("scored"):
            continue
        pts = score_bucket_prediction(pred.get("bucket", ""), actual_bucket)
        await db.update_doc(
            "predictions",
            pred["id"],
            {
                "points": pts,
                "actualBucket": actual_bucket,
                "actualRuns": over_runs,
                "scored": True,
            },
        )
        updated_any = True

    if updated_any:
        leaderboard = await get_leaderboard(db, match_id, cycle=cycle)
        await ws_hub.broadcast(
            match_id,
            {
                "type": "leaderboard",
                "matchId": match_id,
                "cycle": cycle,
                "leaderboard": leaderboard,
            },
        )
    return updated_any


async def get_leaderboard(
    db: FirestoreDB,
    match_id: str,
    cycle: int | None = None,
) -> list[dict[str, Any]]:
    if cycle is None:
        match = await db.get_doc("matches", match_id)
        cycle = int(match.get("currentCycle", 1)) if match else 1

    preds = await db.query(
        "predictions",
        filters=[("matchId", "==", match_id), ("cycle", "==", cycle)],
    )
    totals: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"userId": "", "name": "Fan", "points": 0, "predictions": 0}
    )
    for p in preds:
        uid = p["userId"]
        totals[uid]["userId"] = uid
        totals[uid]["name"] = p.get("userName", "Fan")
        totals[uid]["points"] += int(p.get("points", 0))
        totals[uid]["predictions"] += 1

    ranked = sorted(
        totals.values(),
        key=lambda x: (-x["points"], x["predictions"], x["name"]),
    )
    for idx, row in enumerate(ranked, start=1):
        row["rank"] = idx
    return ranked

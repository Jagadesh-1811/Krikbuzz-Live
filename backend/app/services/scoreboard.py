from __future__ import annotations

from collections import defaultdict
from typing import Any


ILLEGAL_EXTRA_TYPES = {"wide", "no-ball", "noball", "nb", "wd"}


def is_legal_ball(ball: dict[str, Any]) -> bool:
    extra_type = (ball.get("extraType") or "").lower().strip()
    return extra_type not in ILLEGAL_EXTRA_TYPES


def format_overs(legal_balls: int) -> str:
    return f"{legal_balls // 6}.{legal_balls % 6}"


def compute_run_rate(total_runs: int, legal_balls: int) -> float:
    if legal_balls <= 0:
        return 0.0
    return round(total_runs / (legal_balls / 6.0), 2)


def runs_to_bucket(runs: int) -> str:
    if runs <= 5:
        return "0-5"
    if runs <= 10:
        return "6-10"
    return "11+"


def score_bucket_prediction(predicted: str, actual: str) -> int:
    order = ["0-5", "6-10", "11+"]
    if predicted not in order or actual not in order:
        return 0
    diff = abs(order.index(predicted) - order.index(actual))
    if diff == 0:
        return 10
    if diff == 1:
        return 3
    return 0


def compute_scoreboard(
    balls: list[dict[str, Any]],
    current_innings: int | None = None,
) -> dict[str, Any]:
    """Recount scoreboard from stored balls (never drifts from DB)."""
    innings_stats: dict[int, dict[str, Any]] = {}
    batter_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"runs": 0, "balls": 0, "fours": 0, "sixes": 0, "out": False}
    )
    bowler_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"runs": 0, "legalBalls": 0, "wickets": 0}
    )

    for b in balls:
        inn = int(b.get("innings", 1))
        if inn not in innings_stats:
            innings_stats[inn] = {
                "innings": inn,
                "runs": 0,
                "wickets": 0,
                "legalBalls": 0,
                "overs": "0.0",
                "runRate": 0.0,
            }
        st = innings_stats[inn]
        runs = int(b.get("runs", 0))
        extras = int(b.get("extras", 0))
        total_ball_runs = runs + extras
        legal = is_legal_ball(b)

        st["runs"] += total_ball_runs
        if b.get("wicket"):
            st["wickets"] += 1
        if legal:
            st["legalBalls"] += 1

        batter = b.get("batter")
        if batter:
            extra_type = (b.get("extraType") or "").lower().strip()
            batter_stats[batter]["runs"] += runs
            if extra_type not in {"wide", "wd"}:
                batter_stats[batter]["balls"] += 1
            if runs == 4:
                batter_stats[batter]["fours"] += 1
            elif runs == 6:
                batter_stats[batter]["sixes"] += 1
            if b.get("wicket"):
                batter_stats[batter]["out"] = True

        bowler = b.get("bowler")
        if bowler:
            bowler_stats[bowler]["runs"] += total_ball_runs
            if legal:
                bowler_stats[bowler]["legalBalls"] += 1
            if b.get("wicket"):
                bowler_stats[bowler]["wickets"] += 1

    for st in innings_stats.values():
        st["overs"] = format_overs(st["legalBalls"])
        st["runRate"] = compute_run_rate(st["runs"], st["legalBalls"])

    active_inn = current_innings or (max(innings_stats.keys()) if innings_stats else 1)
    active = innings_stats.get(
        active_inn,
        {
            "innings": active_inn,
            "runs": 0,
            "wickets": 0,
            "legalBalls": 0,
            "overs": "0.0",
            "runRate": 0.0,
        },
    )

    bowlers_out = {}
    for name, bst in bowler_stats.items():
        bowlers_out[name] = {
            **bst,
            "overs": format_overs(bst["legalBalls"]),
            "economy": compute_run_rate(bst["runs"], bst["legalBalls"]),
        }

    return {
        "runs": active["runs"],
        "wickets": active["wickets"],
        "legalBalls": active["legalBalls"],
        "overs": active["overs"],
        "runRate": active["runRate"],
        "currentInnings": active_inn,
        "innings": sorted(innings_stats.values(), key=lambda x: x["innings"]),
        "batters": dict(batter_stats),
        "bowlers": bowlers_out,
    }

from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from app.core.config import get_settings
from app.db.firestore import get_db
from app.services.ws_hub import ws_hub

router = APIRouter(tags=["ws"])


async def _fetch_missed_balls(match_id: str, since: int) -> list[dict[str, Any]]:
    db = get_db()
    return await db.query(
        "balls",
        filters=[("matchId", "==", match_id), ("seq", ">", since)],
        order_by="seq",
    )


@router.websocket("/ws")
async def websocket_endpoint(
    websocket: WebSocket,
    matchId: str | None = Query(default=None),
    since: int = Query(default=0, ge=0),
) -> None:
    settings = get_settings()
    target_match = matchId or settings.DEMO_MATCH_ID
    client = await ws_hub.register_and_replay(
        websocket=websocket,
        match_id=target_match,
        since=since,
        fetch_missed_fn=_fetch_missed_balls,
    )
    try:
        while True:
            # Keep connection open; ignore/ack client pings
            await websocket.receive_text()
    except WebSocketDisconnect:
        await ws_hub.unregister(client)
    except Exception:
        await ws_hub.unregister(client)

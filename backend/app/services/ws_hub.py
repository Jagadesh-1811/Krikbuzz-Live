from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

from app.core.config import get_settings

logger = logging.getLogger(__name__)

MAX_CLIENT_QUEUE = 200


@dataclass(eq=False)
class ClientConnection:
    websocket: WebSocket
    match_id: str
    holding: bool = True
    buffer: list[tuple[int | None, str]] = field(default_factory=list)
    send_queue: asyncio.Queue[str] = field(default_factory=lambda: asyncio.Queue(maxsize=MAX_CLIENT_QUEUE))
    writer_task: asyncio.Task[Any] | None = None


class WebSocketHub:
    """Manages per-match WebSocket rooms with gapless reconnect buffering & optional Redis pub/sub."""

    def __init__(self) -> None:
        self._rooms: dict[str, set[ClientConnection]] = {}
        self._lock = asyncio.Lock()
        self._redis_client: Any = None
        self._redis_pubsub_task: asyncio.Task[Any] | None = None

    async def start(self) -> None:
        settings = get_settings()
        if not settings.REDIS_URL:
            return
        try:
            import redis.asyncio as aioredis  # type: ignore

            self._redis_client = aioredis.from_url(settings.REDIS_URL, decode_responses=True)
            self._redis_pubsub_task = asyncio.create_task(self._redis_listener())
            logger.info("WebSocketHub connected to Redis pub/sub")
        except Exception as exc:
            logger.warning("Redis unavailable (%s); using local in-memory hub", exc)
            self._redis_client = None

    async def stop(self) -> None:
        if self._redis_pubsub_task:
            self._redis_pubsub_task.cancel()
        if self._redis_client:
            await self._redis_client.close()

    async def _redis_listener(self) -> None:
        assert self._redis_client is not None
        pubsub = self._redis_client.pubsub()
        await pubsub.psubscribe("krikbuzz:match:*")
        try:
            async for message in pubsub.listen():
                if message.get("type") != "pmessage":
                    continue
                channel = message.get("channel", "")
                match_id = channel.split("krikbuzz:match:")[-1]
                raw = message.get("data")
                if isinstance(raw, str):
                    try:
                        parsed = json.loads(raw)
                        seq = parsed.get("seq") if parsed.get("type") == "ball" else None
                    except Exception:
                        seq = None
                    await self._local_broadcast(match_id, raw, seq=seq)
        except asyncio.CancelledError:
            await pubsub.close()

    async def register_and_replay(
        self,
        websocket: WebSocket,
        match_id: str,
        since: int,
        fetch_missed_fn: Any,
    ) -> ClientConnection:
        await websocket.accept()
        client = ClientConnection(websocket=websocket, match_id=match_id, holding=True)
        async with self._lock:
            self._rooms.setdefault(match_id, set()).add(client)

        # 1. Fetch missed balls from DB (seq > since) and send directly before live writer starts
        missed_balls = await fetch_missed_fn(match_id, since)
        sent_seqs: set[int] = set()
        for ball in missed_balls:
            seq = int(ball["seq"])
            payload = json.dumps({"type": "ball", **ball})
            await client.websocket.send_text(payload)
            sent_seqs.add(seq)

        # 2. Start live writer & flush buffered live messages, skipping any seq already sent
        client.writer_task = asyncio.create_task(self._writer_loop(client))

        async with self._lock:
            buffered = list(client.buffer)
            client.buffer.clear()
            client.holding = False

        for seq, raw_json in buffered:
            if seq is not None and seq in sent_seqs:
                continue
            await self._enqueue_client(client, raw_json)

        return client

    async def unregister(self, client: ClientConnection) -> None:
        async with self._lock:
            room = self._rooms.get(client.match_id)
            if room:
                room.discard(client)
        if client.writer_task and not client.writer_task.done():
            client.writer_task.cancel()

    async def _writer_loop(self, client: ClientConnection) -> None:
        try:
            while True:
                msg = await client.send_queue.get()
                await client.websocket.send_text(msg)
        except asyncio.CancelledError:
            pass
        except Exception:
            await self.unregister(client)

    async def _enqueue_client(self, client: ClientConnection, raw_json: str) -> None:
        try:
            client.send_queue.put_nowait(raw_json)
        except asyncio.QueueFull:
            # Slow client: disconnect so it can reconnect and replay via since
            try:
                await client.websocket.close(code=1008)
            except Exception:
                pass
            await self.unregister(client)

    async def broadcast(self, match_id: str, message: dict[str, Any]) -> None:
        # Serialize once for all clients
        raw_json = json.dumps(message)
        seq = message.get("seq") if message.get("type") == "ball" else None

        if self._redis_client is not None:
            try:
                await self._redis_client.publish(f"krikbuzz:match:{match_id}", raw_json)
                return
            except Exception as exc:
                logger.warning("Redis publish failed (%s); falling back to local broadcast", exc)

        await self._local_broadcast(match_id, raw_json, seq=seq)

    async def _local_broadcast(
        self, match_id: str, raw_json: str, seq: int | None = None
    ) -> None:
        async with self._lock:
            clients = list(self._rooms.get(match_id, set()))

        for client in clients:
            if client.holding:
                client.buffer.append((seq, raw_json))
            else:
                await self._enqueue_client(client, raw_json)


ws_hub = WebSocketHub()

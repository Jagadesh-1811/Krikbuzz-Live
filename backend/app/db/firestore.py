from __future__ import annotations

import asyncio
import copy
import logging
import os
import uuid
from typing import Any

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class DocumentAlreadyExistsError(Exception):
    """Raised when creating a document that already exists."""


class InMemoryFirestore:
    """Async Firestore-compatible in-memory store for local dev & tests."""

    def __init__(self) -> None:
        self._collections: dict[str, dict[str, dict[str, Any]]] = {}
        self._lock = asyncio.Lock()

    def _col(self, name: str) -> dict[str, dict[str, Any]]:
        return self._collections.setdefault(name, {})

    async def get_doc(self, collection: str, doc_id: str) -> dict[str, Any] | None:
        async with self._lock:
            doc = self._col(collection).get(doc_id)
            return copy.deepcopy(doc) if doc is not None else None

    async def set_doc(
        self, collection: str, doc_id: str, data: dict[str, Any], merge: bool = False
    ) -> dict[str, Any]:
        async with self._lock:
            col = self._col(collection)
            if merge and doc_id in col:
                merged = copy.deepcopy(col[doc_id])
                merged.update(copy.deepcopy(data))
                col[doc_id] = merged
            else:
                col[doc_id] = copy.deepcopy(data)
            col[doc_id].setdefault("id", doc_id)
            return copy.deepcopy(col[doc_id])

    async def create_doc(
        self, collection: str, doc_id: str | None, data: dict[str, Any]
    ) -> dict[str, Any]:
        async with self._lock:
            col = self._col(collection)
            assigned_id = doc_id or str(uuid.uuid4())
            if assigned_id in col:
                raise DocumentAlreadyExistsError(
                    f"Document {collection}/{assigned_id} already exists"
                )
            record = copy.deepcopy(data)
            record.setdefault("id", assigned_id)
            col[assigned_id] = record
            return copy.deepcopy(record)

    async def update_doc(
        self, collection: str, doc_id: str, data: dict[str, Any]
    ) -> dict[str, Any] | None:
        async with self._lock:
            col = self._col(collection)
            if doc_id not in col:
                return None
            col[doc_id].update(copy.deepcopy(data))
            return copy.deepcopy(col[doc_id])

    async def increment_fields(
        self, collection: str, doc_id: str, increments: dict[str, int | float]
    ) -> dict[str, Any] | None:
        async with self._lock:
            col = self._col(collection)
            if doc_id not in col:
                return None
            for k, delta in increments.items():
                col[doc_id][k] = (col[doc_id].get(k) or 0) + delta
            return copy.deepcopy(col[doc_id])

    async def query(
        self,
        collection: str,
        filters: list[tuple[str, str, Any]] | None = None,
        order_by: str | None = None,
        descending: bool = False,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        async with self._lock:
            items = [copy.deepcopy(d) for d in self._col(collection).values()]

        if filters:
            for field, op, value in filters:
                if op == "==":
                    items = [d for d in items if d.get(field) == value]
                elif op == ">":
                    items = [d for d in items if (d.get(field) is not None and d.get(field) > value)]
                elif op == ">=":
                    items = [d for d in items if (d.get(field) is not None and d.get(field) >= value)]
                elif op == "<":
                    items = [d for d in items if (d.get(field) is not None and d.get(field) < value)]
                elif op == "<=":
                    items = [d for d in items if (d.get(field) is not None and d.get(field) <= value)]
                elif op == "in":
                    items = [d for d in items if d.get(field) in value]

        if order_by:
            items.sort(key=lambda d: (d.get(order_by) is None, d.get(order_by)), reverse=descending)

        if limit is not None:
            items = items[:limit]

        return items

    async def delete_doc(self, collection: str, doc_id: str) -> None:
        async with self._lock:
            self._col(collection).pop(doc_id, None)


class GoogleFirestoreAdapter:
    """Async wrapper around google.cloud.firestore.AsyncClient."""

    def __init__(self, project: str) -> None:
        from google.cloud import firestore  # type: ignore

        settings = get_settings()
        if settings.FIRESTORE_EMULATOR_HOST and not os.environ.get("FIRESTORE_EMULATOR_HOST"):
            os.environ["FIRESTORE_EMULATOR_HOST"] = settings.FIRESTORE_EMULATOR_HOST

        creds_path = settings.GOOGLE_APPLICATION_CREDENTIALS or os.environ.get(
            "GOOGLE_APPLICATION_CREDENTIALS"
        )
        credentials = None
        if creds_path:
            from pathlib import Path

            resolved = Path(creds_path)
            if not resolved.is_file():
                candidate = Path(__file__).resolve().parents[2] / creds_path
                if candidate.is_file():
                    resolved = candidate
            os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = str(resolved)
            if resolved.is_file():
                from google.oauth2 import service_account  # type: ignore

                credentials = service_account.Credentials.from_service_account_file(str(resolved))

        effective_project = getattr(credentials, "project_id", None) or project
        self._firestore = firestore
        self._client = firestore.AsyncClient(project=effective_project, credentials=credentials)
        self._cache = InMemoryFirestore()
        self._warmed_collections: set[str] = set()
        self._quota_cooldown_until: float = 0.0

    def _in_quota_cooldown(self) -> bool:
        import time
        return time.monotonic() < self._quota_cooldown_until

    def _trip_quota_cooldown(self) -> None:
        import time
        self._quota_cooldown_until = time.monotonic() + 60.0

    async def _ensure_warmed(self, collection: str) -> None:
        if collection in self._warmed_collections or self._in_quota_cooldown():
            return
        from google.api_core.exceptions import ResourceExhausted  # type: ignore

        try:
            async for snap in self._client.collection(collection).stream(timeout=3.0):
                data = snap.to_dict() or {}
                data.setdefault("id", snap.id)
                await self._cache.set_doc(collection, snap.id, data)
            self._warmed_collections.add(collection)
        except ResourceExhausted:
            logger.warning("Firestore quota exceeded while warming %s; using local cache", collection)
            self._trip_quota_cooldown()
            self._warmed_collections.add(collection)

    async def get_doc(self, collection: str, doc_id: str) -> dict[str, Any] | None:
        await self._ensure_warmed(collection)
        cached = await self._cache.get_doc(collection, doc_id)
        if cached is not None:
            return cached
        from google.api_core.exceptions import ResourceExhausted  # type: ignore

        try:
            snap = await self._client.collection(collection).document(doc_id).get()
            if not snap.exists:
                return None
            data = snap.to_dict() or {}
            data.setdefault("id", snap.id)
            await self._cache.set_doc(collection, doc_id, data)
            return data
        except ResourceExhausted:
            logger.warning("Firestore quota exceeded on get_doc(%s/%s)", collection, doc_id)
            return None

    async def set_doc(
        self, collection: str, doc_id: str, data: dict[str, Any], merge: bool = False
    ) -> dict[str, Any]:
        from google.api_core.exceptions import ResourceExhausted  # type: ignore

        payload = dict(data)
        payload.setdefault("id", doc_id)
        cached = await self._cache.set_doc(collection, doc_id, payload, merge=merge)
        if self._in_quota_cooldown():
            return cached
        try:
            await self._client.collection(collection).document(doc_id).set(payload, merge=merge, timeout=3.0)
        except ResourceExhausted:
            self._trip_quota_cooldown()
            logger.warning("Firestore quota exceeded on set_doc(%s/%s); saved to cache", collection, doc_id)
        return cached

    async def create_doc(
        self, collection: str, doc_id: str | None, data: dict[str, Any]
    ) -> dict[str, Any]:
        from google.api_core.exceptions import AlreadyExists, ResourceExhausted  # type: ignore

        assigned_id = doc_id or str(uuid.uuid4())
        payload = dict(data)
        payload.setdefault("id", assigned_id)
        # Enforce uniqueness in local cache first
        created = await self._cache.create_doc(collection, assigned_id, payload)
        if self._in_quota_cooldown():
            return created
        try:
            await self._client.collection(collection).document(assigned_id).create(payload, timeout=3.0)
        except AlreadyExists as exc:
            raise DocumentAlreadyExistsError(
                f"Document {collection}/{assigned_id} already exists"
            ) from exc
        except ResourceExhausted:
            self._trip_quota_cooldown()
            logger.warning("Firestore quota exceeded on create_doc(%s/%s); saved to cache", collection, assigned_id)
        return created

    async def update_doc(
        self, collection: str, doc_id: str, data: dict[str, Any]
    ) -> dict[str, Any] | None:
        from google.api_core.exceptions import ResourceExhausted  # type: ignore

        await self._ensure_warmed(collection)
        updated = await self._cache.update_doc(collection, doc_id, data)
        if updated is None or self._in_quota_cooldown():
            return updated
        try:
            await self._client.collection(collection).document(doc_id).update(dict(data), timeout=3.0)
        except ResourceExhausted:
            self._trip_quota_cooldown()
            logger.warning("Firestore quota exceeded on update_doc(%s/%s); updated cache", collection, doc_id)
        except Exception:
            pass
        return updated

    async def increment_fields(
        self, collection: str, doc_id: str, increments: dict[str, int | float]
    ) -> dict[str, Any] | None:
        from google.api_core.exceptions import ResourceExhausted  # type: ignore

        await self._ensure_warmed(collection)
        updated = await self._cache.increment_fields(collection, doc_id, increments)
        if updated is None:
            return None
        try:
            updates = {k: self._firestore.Increment(v) for k, v in increments.items()}
            await self._client.collection(collection).document(doc_id).update(updates)
        except ResourceExhausted:
            logger.warning("Firestore quota exceeded on increment_fields(%s/%s)", collection, doc_id)
        return updated

    async def query(
        self,
        collection: str,
        filters: list[tuple[str, str, Any]] | None = None,
        order_by: str | None = None,
        descending: bool = False,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        await self._ensure_warmed(collection)
        return await self._cache.query(
            collection,
            filters=filters,
            order_by=order_by,
            descending=descending,
            limit=limit,
        )

    async def delete_doc(self, collection: str, doc_id: str) -> None:
        from google.api_core.exceptions import ResourceExhausted  # type: ignore

        await self._cache.delete_doc(collection, doc_id)
        try:
            await self._client.collection(collection).document(doc_id).delete()
        except ResourceExhausted:
            logger.warning("Firestore quota exceeded on delete_doc(%s/%s)", collection, doc_id)


FirestoreDB = InMemoryFirestore | GoogleFirestoreAdapter
_db_instance: FirestoreDB | None = None


def _should_use_real_firestore() -> bool:
    settings = get_settings()
    mode = settings.FIRESTORE_BACKEND.lower()
    if mode == "memory":
        return False
    if mode == "firestore":
        return True
    # auto mode
    return bool(
        settings.GOOGLE_APPLICATION_CREDENTIALS
        or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
        or settings.FIRESTORE_EMULATOR_HOST
        or os.environ.get("FIRESTORE_EMULATOR_HOST")
    )


def get_db() -> FirestoreDB:
    global _db_instance
    if _db_instance is None:
        settings = get_settings()
        if _should_use_real_firestore():
            logger.info("Using Google Cloud Firestore (project=%s)", settings.GOOGLE_CLOUD_PROJECT)
            _db_instance = GoogleFirestoreAdapter(project=settings.GOOGLE_CLOUD_PROJECT)
        else:
            logger.warning(
                "No GOOGLE_APPLICATION_CREDENTIALS or FIRESTORE_EMULATOR_HOST found; "
                "using InMemoryFirestore fallback."
            )
            _db_instance = InMemoryFirestore()
    return _db_instance


def reset_db_for_tests() -> InMemoryFirestore:
    global _db_instance
    _db_instance = InMemoryFirestore()
    return _db_instance

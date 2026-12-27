from __future__ import annotations

import argparse
import asyncio
import importlib
import logging
import pkgutil
from datetime import datetime, timezone
from typing import Any

from app.db.firestore import get_db
from migrations import versions

logger = logging.getLogger(__name__)
MIGRATIONS_COLLECTION = "_migrations"


def _discover_migrations() -> list[tuple[str, Any]]:
    discovered: list[tuple[str, Any]] = []
    for mod_info in sorted(pkgutil.iter_modules(versions.__path__), key=lambda m: m.name):
        module = importlib.import_module(f"migrations.versions.{mod_info.name}")
        migration_id = getattr(module, "MIGRATION_ID", mod_info.name)
        discovered.append((migration_id, module))
    return discovered


async def run_migrations(db: Any | None = None) -> list[str]:
    db = db or get_db()
    applied_docs = await db.query(MIGRATIONS_COLLECTION)
    applied_ids = {doc["id"] for doc in applied_docs}

    newly_applied: list[str] = []
    for migration_id, module in _discover_migrations():
        if migration_id in applied_ids:
            continue
        logger.info("Applying Firestore migration: %s", migration_id)
        await module.upgrade(db)
        await db.set_doc(
            MIGRATIONS_COLLECTION,
            migration_id,
            {
                "id": migration_id,
                "description": getattr(module, "DESCRIPTION", ""),
                "appliedAt": datetime.now(timezone.utc).isoformat(),
            },
        )
        newly_applied.append(migration_id)
    return newly_applied


async def get_migration_status(db: Any | None = None) -> list[dict[str, Any]]:
    db = db or get_db()
    applied_docs = {doc["id"]: doc for doc in await db.query(MIGRATIONS_COLLECTION)}
    rows: list[dict[str, Any]] = []
    for migration_id, module in _discover_migrations():
        applied = applied_docs.get(migration_id)
        rows.append(
            {
                "id": migration_id,
                "description": getattr(module, "DESCRIPTION", ""),
                "applied": applied is not None,
                "appliedAt": applied.get("appliedAt") if applied else None,
            }
        )
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Firestore Python Migration Runner")
    parser.add_argument("command", choices=["upgrade", "status"], default="upgrade", nargs="?")
    args = parser.parse_args()

    if args.command == "upgrade":
        applied = asyncio.run(run_migrations())
        if applied:
            print(f"Applied migrations: {', '.join(applied)}")
        else:
            print("All migrations are already up to date.")
    elif args.command == "status":
        rows = asyncio.run(get_migration_status())
        for row in rows:
            mark = "APPLIED" if row["applied"] else "PENDING"
            print(f"[{mark}] {row['id']} - {row['description']}")


if __name__ == "__main__":
    main()

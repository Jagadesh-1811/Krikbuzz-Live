from datetime import datetime, timezone
from typing import Any


MIGRATION_ID = "0001_initial_collections"
DESCRIPTION = "Initialize Firestore collection schemas and composite index metadata"


async def upgrade(db: Any) -> None:
    now = datetime.now(timezone.utc).isoformat()
    await db.set_doc(
        "_schema_meta",
        "collections",
        {
            "version": 1,
            "updatedAt": now,
            "collections": {
                "users": {"unique": ["email"]},
                "matches": {"unique": ["id"]},
                "balls": {"unique": ["(matchId, seq)"]},
                "predictions": {"unique": ["(userId, matchId, cycle, innings, over)"]},
                "chat_messages": {"indexes": ["(matchId, createdAt)"]},
            },
        },
        merge=True,
    )

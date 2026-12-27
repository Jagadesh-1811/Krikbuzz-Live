from datetime import datetime, timezone
from typing import Any

from app.core.config import get_settings
from app.core.security import hash_password

MIGRATION_ID = "0002_seed_admin_and_demo_match"
DESCRIPTION = "Seed admin user from env vars and initialize demo match"


async def upgrade(db: Any) -> None:
    settings = get_settings()
    now = datetime.now(timezone.utc).isoformat()

    # Seed admin user if not already present
    existing_admins = await db.query(
        "users",
        filters=[("email", "==", settings.ADMIN_EMAIL.lower())],
        limit=1,
    )
    if not existing_admins:
        await db.create_doc(
            "users",
            None,
            {
                "email": settings.ADMIN_EMAIL.lower(),
                "passwordHash": hash_password(settings.ADMIN_PASSWORD),
                "name": settings.ADMIN_NAME,
                "role": "admin",
                "createdAt": now,
            },
        )

    # Seed demo match if not already present
    existing_match = await db.get_doc("matches", settings.DEMO_MATCH_ID)
    if not existing_match:
        await db.set_doc(
            "matches",
            settings.DEMO_MATCH_ID,
            {
                "id": settings.DEMO_MATCH_ID,
                "title": "IND vs AUS · T20 Live",
                "teams": ["IND", "AUS"],
                "teamNames": {"IND": "India", "AUS": "Australia"},
                "status": "live",
                "currentCycle": 1,
                "currentInnings": 1,
                "lastSeq": 0,
                "oversPerInnings": settings.OVERS_PER_INNINGS,
                "createdAt": now,
                "updatedAt": now,
            },
        )

import os
import pytest
import pytest_asyncio

os.environ["FIRESTORE_BACKEND"] = "memory"
os.environ["SIMULATOR_ENABLED"] = "false"
os.environ["GEMINI_API_KEY"] = ""

from app.api.routes.matches import reset_chat_rate_limits
from app.db.firestore import reset_db_for_tests
from migrations.runner import run_migrations


@pytest_asyncio.fixture(autouse=True)
async def fresh_db():
    db = reset_db_for_tests()
    reset_chat_rate_limits()
    await run_migrations(db)
    yield db

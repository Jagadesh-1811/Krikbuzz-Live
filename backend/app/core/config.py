from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BACKEND_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "Krikbuzz Live API"
    ENVIRONMENT: str = "development"
    CORS_ORIGINS: str = "http://localhost:3000,http://127.0.0.1:3000"

    # Auth / JWT
    JWT_SECRET_KEY: str = "dev-super-secret-change-in-production"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440

    # Admin seed
    ADMIN_EMAIL: str = "admin@krikbuzz.live"
    ADMIN_PASSWORD: str = "Admin@12345"
    ADMIN_NAME: str = "Match Admin"

    # Firestore
    FIRESTORE_BACKEND: str = "auto"  # "auto" | "firestore" | "memory"
    GOOGLE_CLOUD_PROJECT: str = "krikbuzz-live"
    GOOGLE_APPLICATION_CREDENTIALS: str | None = None
    FIRESTORE_EMULATOR_HOST: str | None = None

    # Simulator
    SIMULATOR_ENABLED: bool = True
    SIMULATOR_INTERVAL_SECONDS: float = 2.0
    DEMO_MATCH_ID: str = "demo"
    OVERS_PER_INNINGS: int = 5  # Demo match cycles every 2 innings x 5 overs

    # Optional Redis (G1)
    REDIS_URL: str | None = None

    # Optional LLM (Gemini / OpenAI-compatible)
    GEMINI_API_KEY: str | None = None
    GEMINI_MODEL: str = "gemini-2.0-flash"
    LLM_TIMEOUT_SECONDS: float = 4.0


@lru_cache
def get_settings() -> Settings:
    return Settings()

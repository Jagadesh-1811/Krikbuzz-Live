from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, status

from app.core.security import create_access_token, hash_password, verify_password
from app.db.firestore import get_db
from app.schemas.auth import AuthResponse, LoginRequest, SignupRequest, UserOut

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _to_user_out(user: dict[str, Any]) -> UserOut:
    return UserOut(
        id=user["id"],
        email=user["email"],
        name=user["name"],
        role=user["role"],
    )


@router.post("/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def signup(body: SignupRequest) -> AuthResponse:
    db = get_db()
    email = body.email.lower().strip()
    existing = await db.query("users", filters=[("email", "==", email)], limit=1)
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        )

    now = datetime.now(timezone.utc).isoformat()
    user = await db.create_doc(
        "users",
        None,
        {
            "email": email,
            "passwordHash": hash_password(body.password),
            "name": body.name.strip(),
            "role": "fan",  # Always fan; ignores any role sent by client
            "createdAt": now,
        },
    )
    token = create_access_token(subject=user["id"], role=user["role"], extra={"email": email})
    return AuthResponse(token=token, user=_to_user_out(user))


@router.post("/login", response_model=AuthResponse)
async def login(body: LoginRequest) -> AuthResponse:
    db = get_db()
    email = body.email.lower().strip()
    users = await db.query("users", filters=[("email", "==", email)], limit=1)
    if not users:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    user = users[0]
    if not verify_password(body.password, user.get("passwordHash", "")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    token = create_access_token(subject=user["id"], role=user["role"], extra={"email": email})
    return AuthResponse(token=token, user=_to_user_out(user))

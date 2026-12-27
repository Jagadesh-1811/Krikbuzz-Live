# Krikbuzz Live

**A real-time cricket match centre with AI** — built with **FastAPI (`uv`)**, **Cloud Firestore (with Python migrations)**, and a **Next.js (JSX-only) Blue & White PWA**.

---

## Architecture

```
Next.js JSX PWA (Blue & White · Mobile-first + Desktop Web + Offline Scorecard)
        │ REST (/api/*)               │ WebSocket (/ws?matchId=demo&since=seq)
        ▼                             ▼
 ┌──────────────────── FastAPI + WebSocket Hub ────────────────────┐
 │ auth · matches · predictions · chat · ask · simulate            │
 │ WebSocketHub (gapless hold-buffer replay + optional Redis G1)   │
 └───────┬──────────────────────────┬─────────────────────┬────────┘
         │                          │                     │
  Cloud Firestore             Redis (optional)      Gemini LLM (optional)
  (write-through cache +      (multi-instance       (commentary, moderation,
   Python migrations)          pub/sub G1)           grounded ask)
         ▲
  Ball Simulator (every 2s, endless cycle on match `demo`)
```

### Tech Stack
- **Backend**: Python 3.11+, FastAPI, Uvicorn, `uv`, `bcrypt`, `python-jose` (JWT), `google-cloud-firestore`, `httpx`, `redis`
- **Database & Migrations**: Cloud Firestore with versioned Python migrations (`backend/migrations/runner.py`) + write-through read cache & quota circuit breaker (`InMemoryFirestore` fallback when credentials are unset)
- **Frontend**: Next.js (App Router, **JSX-only**), Tailwind CSS, `lucide-react`, Service Worker PWA (`public/sw.js`, `public/manifest.json`)

---

## Features Implemented

- **M1 — Auth & Roles**: Signup/login with `bcrypt` password hashing and expiring JWTs. Server-enforced `fan` and `admin` roles (`signup` ignores client-supplied `role`; `simulate` returns `403` for non-admins; unauthenticated protected routes return `401`). Admin seeded via environment variables.
- **M2 — Live Feed & Deterministic Scoreboard**: 2-second looping ball simulator on match `demo` with strictly increasing `seq` and `cycle`. Scoreboard (runs, wickets, legal-ball overs `X.Y`, run rate) is always recounted from stored balls (wides and no-balls add runs without adding legal balls).
- **M3 — Realtime & Gapless Reconnect**: WebSocket fan-out with single-JSON serialization per broadcast. On `/ws?matchId=demo&since=<seq>`, the server buffers live balls, replays all missed balls (`seq > since`) in order from DB, flushes buffered balls without duplicates, and switches to live mode. The client also detects sequence gaps and backfills via `GET /api/matches/demo/balls?since=`.
- **M4 — Over Predictions & Leaderboard**: Fans predict `0-5`, `6-10`, or `11+` for an upcoming over. Predictions lock once the over's first ball is bowled (`400`), duplicates per `(userId, matchId, cycle, innings, over)` are rejected (`409`), scoring awards `10` / `3` / `0` idempotently, and the leaderboard updates live over WebSocket.
- **M5 — Moderated Fan Chat**: Realtime room per match with per-user rate limit (5 messages per 10 seconds → `429`) and AI + regex abuse moderation (`422`, never broadcast).
- **M6 — Grounded AI**:
  - **Commentary**: Runs in a background `asyncio` task (never delays balls), validates that no invented numbers appear, and falls back to crisp templates if Gemini is slow or unset.
  - **Ask the Match**: Routes questions to DB-computed functions (`top_scorer`, `bowler_figures`, `current_score`, `last_over`, `run_rate`, `wickets`), formats answers from real values, and refuses unanswerable questions (`"I can't answer that from this match's data."`).
- **M7, Good-to-Have & Bonus**:
  - Blue & White responsive UI with `aria-live="polite"` scoreboard, loading shimmer, `"RECONNECTING…"` banner, animated 22-yard pitch delivery visualizer, Hawk-Eye Shot Radar, and live momentum bar.
  - **G1**: Optional Redis pub/sub (`REDIS_URL`) for scaling across multiple WebSocket instances.
  - **G2**: 3-highlight innings summary broadcast (`type: "summary"`) when an innings ends.
  - **Bonus**: Installable PWA with offline scorecard caching, Voice "Ask the match" (`SpeechRecognition`), and browser wicket notifications.

---

## API Contract

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | None | Returns `{"status": "ok"}` |
| `POST` | `/api/auth/signup` | None | `{email, password, name}` → `{token, user}` |
| `POST` | `/api/auth/login` | None | `{email, password}` → `{token, user}` |
| `GET` | `/api/matches` | None | List matches with live recounted scoreboard |
| `GET` | `/api/matches/:id/balls?since=<seq>` | None | Returns `{"balls": [...]}` after `since` |
| `WS` | `/ws?matchId=<id>&since=<seq>` | None | Replays missed balls then streams live events |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | None | Ranked users with points for active cycle |
| `POST` | `/api/matches/:id/chat` | Bearer | `{text}` → chat message (`422` abuse / `429` rate limit) |
| `POST` | `/api/matches/:id/ask` | Bearer | `{question}` → `{"answer": "..."}` |
| `POST` | `/api/matches/:id/simulate` | Admin | Bowls next delivery immediately |

---

## Local Setup

### 1. Backend (`backend/`)
```powershell
cd backend
copy .env.example .env
# Edit .env with your JWT_SECRET_KEY, ADMIN_EMAIL/PASSWORD, Firebase credentials, and GEMINI_API_KEY

# Run Python Firestore migrations
uv run python -m migrations.runner upgrade
uv run python -m migrations.runner status

# Start FastAPI + WebSocket server + Ball Simulator
uv run uvicorn app.main:app --reload --port 8000
```

### 2. Frontend (`frontend/`)
```powershell
cd frontend
# Optional: set NEXT_PUBLIC_API_URL=http://127.0.0.1:8000 in .env.local
npm install
npm run dev
```
Open `http://localhost:3000`.

---

## Environment Variables (`backend/.env`)

| Variable | Description | Default |
|---|---|---|
| `JWT_SECRET_KEY` | Secret for signing JWTs | dev secret |
| `CORS_ORIGINS` | Comma-separated allowed frontend origins | `http://localhost:3000,http://127.0.0.1:3000` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | Seeded admin account | `admin@krikbuzz.live` / `Admin@12345` |
| `FIRESTORE_BACKEND` | `auto`, `firestore`, or `memory` | `auto` |
| `GOOGLE_CLOUD_PROJECT` | GCP / Firebase project ID | `krikbuzz-live` |
| `GOOGLE_APPLICATION_CREDENTIALS` | Path to service account JSON (e.g. `firebase-key.json`) | unset |
| `FIRESTORE_EMULATOR_HOST` | Optional local emulator host | unset |
| `SIMULATOR_ENABLED` | Enable background ball simulator | `true` |
| `SIMULATOR_INTERVAL_SECONDS` | Interval between simulated balls | `2.0` |
| `REDIS_URL` | Optional Redis URL for multi-instance WS (`G1`) | unset |
| `GEMINI_API_KEY` | Gemini API key for commentary, moderation, and `/ask` | unset (template/filter fallback) |

---

## Running Tests & Build

```powershell
# Backend unit & contract tests
cd backend
uv run pytest -v

# Frontend production build
cd frontend
npm run build
```

---

## Hard Problems & Scaling Notes

1. **Gapless Reconnect**: `WebSocketHub.register_and_replay()` places the client in a hold buffer on connect, fetches `seq > since` from storage and sends them in order, then flushes buffered live messages skipping any `seq` already sent before switching to live delivery.
2. **Zero AI Hallucinations**: `/ask` maps questions to deterministic DB aggregation functions and formats templates from stored values; commentary rejects any generated line containing numbers absent from the delivery payload.
3. **Scaling to 100,000 Fans**: Scale WebSocket nodes horizontally behind a load balancer using Redis pub/sub (`REDIS_URL`), serialize each ball JSON once per fan-out, cache recent balls in memory (avoiding DB thundering herds on reconnect), use jittered exponential backoff on clients, and disconnect slow consumers whose send queues overflow so they can cleanly replay via `since`.

## Known Limits
- Chat rate limiting (`5` messages / `10s`) uses an in-memory per-process sliding window; move rate-limit counters to Redis for multi-instance deployments.
- On Firebase Spark free tier (50k reads / 20k writes per day), `GoogleFirestoreAdapter` uses a write-through read cache and a 60s quota-cooldown circuit breaker to keep the live demo running smoothly if daily Firestore quota is reached.

---

## Test Logins

| Role | Email | Password | Notes |
|---|---|---|---|
| **Admin** | `admin@krikbuzz.live` | `Admin@12345` | Seeded by migration `0002` (from `ADMIN_*` env vars); can call `/api/matches/demo/simulate`. |
| **Fan** | Sign up via UI or `POST /api/auth/signup` | Any (`>= 6` chars) | Signup always assigns `fan` role regardless of client payload. |

---

## Feature Status

| Requirement | Status | Notes |
|---|---|---|
| **M1** Auth & roles (`fan` / `admin`) | Done | `bcrypt` + JWT + server-side role guards (`401` / `403`) |
| **M2** Live feed & recounted scoreboard | Done | 2s simulator on `demo`, legal-ball overs, wides/no-balls handled |
| **M3** Realtime & gapless `since` replay | Done | Hold-buffer replay in `WebSocketHub` + client REST gap backfill |
| **M4** Over predictions & leaderboard | Done | Over-start lock (`400`), unique index (`409`), idempotent `10`/`3`/`0` scoring |
| **M5** Fan chat, rate limit & moderation | Done | 5 msgs/10s (`429`), AI + regex moderation (`422`), never broadcast |
| **M6** Grounded AI commentary & `/ask` | Done | Non-blocking commentary + number-check guard + DB-grounded `/ask` |
| **M7** Mobile UI, a11y, loading/error states | Done | Blue & White responsive PWA, `aria-live="polite"`, reconnecting banner |
| **G1** Redis pub/sub scaling | Done | Supported via `REDIS_URL` in `ws_hub.py` |
| **G2** AI innings summary (3 highlights) | Done | Broadcast on innings end (`type: "summary"`) |
| **Bonus** PWA offline scorecard, Voice Ask, Wicket alerts | Done | `sw.js` + `localStorage` cache, `SpeechRecognition`, `Notification` API |

---

## AI Usage Log

- **Development Assistant**: Used Antigravity (Gemini) for scaffolding the FastAPI + `uv` backend, Firestore migration runner, `pytest` contract tests, Fly.io deployment config, and Next.js JSX PWA components, as well as debugging Fly.io Python 3.12 pinning and Vercel `NEXT_PUBLIC_API_URL` fallback.
- **UI/UX Design**: Used Stitch MCP (`Krikbuzz Live` project) to design the borderless broadcast layout, typography hierarchy (`Barlow Condensed` + `Inter`), and stadium telemetry components.
- **Runtime AI**: Integrated Google Gemini (`gemini-2.0-flash`) for ball commentary, chat moderation, and `/ask` intent routing with deterministic fallbacks and strict numeric grounding.

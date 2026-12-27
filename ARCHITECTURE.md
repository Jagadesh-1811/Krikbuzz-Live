# Krikbuzz Live — Architecture

## 1. System Overview

```
┌───────────────────────────────────────────────────────────────────┐
│                Next.js (JSX) Blue & White PWA                     │
│  • Live Scoreboard (aria-live) + Animated Pitch + Shot Radar     │
│  • WS client (?matchId=demo&since=seq) + REST gap backfill        │
│  • Service Worker (sw.js) + localStorage offline scorecard        │
└───────────────┬───────────────────────────────┬───────────────────┘
                │ REST (/api/*)                 │ WebSocket (/ws)
                ▼                               ▼
┌───────────────────────────────────────────────────────────────────┐
│                  FastAPI + Uvicorn (Python / uv)                  │
│  • Auth & RBAC (bcrypt + JWT)       • Predictions & Leaderboard   │
│  • Chat (rate limit + moderation)   • Grounded AI (/ask + comm.)  │
│  • WebSocketHub (hold-buffer replay + single-JSON broadcast)      │
└───────┬───────────────────────┬───────────────────────┬───────────┘
        │                       │                       │
        ▼                       ▼                       ▼
 Cloud Firestore          Redis Pub/Sub (G1)      Gemini LLM
 (write-through cache     (multi-instance WS      (commentary,
  + Python migrations)     fan-out)                moderation, ask)
        ▲
        │ every 2s (loops forever across `cycle`)
 Ball Simulator (`demo`)
```

---

## 2. Backend Modules (`backend/`)

- **`app/core/`**:
  - `config.py`: `pydantic-settings` configuration resolved from `backend/.env`.
  - `security.py`: `bcrypt` password hashing and expiring `HS256` JWT tokens.
- **`app/db/firestore.py`**:
  - `GoogleFirestoreAdapter` wraps `google.cloud.firestore.AsyncClient` with a write-through `InMemoryFirestore` read cache and a 60-second `ResourceExhausted` cooldown circuit breaker.
  - Falls back to `InMemoryFirestore` automatically when `GOOGLE_APPLICATION_CREDENTIALS` and `FIRESTORE_EMULATOR_HOST` are unset.
- **`migrations/`**:
  - `runner.py` tracks applied versions in `_migrations` and executes `0001_initial_collections.py` and `0002_seed_admin_and_demo_match.py` on startup or via `uv run python -m migrations.runner upgrade`.
- **`app/services/`**:
  - `simulator.py`: Async loop bowling every 2s on match `demo`, persisting each ball **before** broadcasting, incrementing `cycle` across innings, and retrying on `DocumentAlreadyExistsError`.
  - `scoreboard.py`: Deterministic recount from stored balls in the active `cycle` and `innings` (wides and no-balls add runs without counting as legal balls).
  - `ws_hub.py`: Per-match room manager with gapless `since` hold-buffer replay, per-client bounded send queue (`MAX_CLIENT_QUEUE`), single-JSON serialization per broadcast, and optional Redis pub/sub (`REDIS_URL`).
  - `predictions.py`: Enforces over-start lock (`400`), unique `(userId, matchId, cycle, innings, over)` via deterministic document IDs (`409`), idempotent `10` / `3` / `0` scoring, and live leaderboard broadcasts.
  - `ai.py`: Background non-blocking ball commentary with number-hallucination guard and template fallback, 60s `429` cooldown, regex + AI chat moderation (`422`), DB-grounded `/ask` intent router, and 3-highlight innings summary (`G2`).

---

## 3. Data Model (Firestore Collections)

| Collection | Key Fields | Uniqueness / Indexing |
|---|---|---|
| `users` | `id`, `email`, `passwordHash`, `name`, `role` (`fan` \| `admin`) | Unique by `email` |
| `matches` | `id`, `teams`, `status`, `currentCycle`, `currentInnings`, `lastSeq` | Document ID = `matchId` (`demo`) |
| `balls` | `matchId`, `seq`, `cycle`, `innings`, `over`, `ballInOver`, `batter`, `bowler`, `runs`, `extras`, `extraType`, `wicket`, `commentary` | Document ID = `{matchId}_{seq}` |
| `predictions` | `userId`, `matchId`, `cycle`, `innings`, `over`, `bucket`, `points`, `scored` | Document ID = `{userId}_{matchId}_{cycle}_{innings}_{over}` |
| `chat_messages` | `id`, `userId`, `userName`, `matchId`, `text`, `createdAt` | Filtered by `matchId`, ordered by `createdAt` |
| `_migrations` | `id`, `description`, `appliedAt` | Document ID = `MIGRATION_ID` |

---

## 4. The Three Hard Problems

### 4.1 Reconnect Without Gaps or Duplicates
1. On `/ws?matchId=demo&since=<seq>`, `WebSocketHub.register_and_replay()` adds the client to the room in `holding=True` mode so any live broadcasts during catch-up go into `client.buffer`.
2. It queries `balls` where `seq > since` and streams them in order directly to the socket, recording `sent_seqs`.
3. It flushes `client.buffer`, skipping any `seq` already in `sent_seqs`, then sets `holding=False` and starts `_writer_loop`.
4. On the client (`MatchCentre.jsx`), `seenSeqsRef` deduplicates incoming balls, and if `msg.seq > lastSeqRef.current + 1`, it backfills the gap from `GET /api/matches/demo/balls?since=...`. Reconnects use exponential backoff with random jitter.

### 4.2 Stopping the AI From Inventing Stats
- **Ask the Match (`/ask`)**: The LLM (or deterministic matcher) only selects an approved function (`top_scorer`, `bowler_figures`, `current_score`, `last_over`, `run_rate`, `wickets`, or `none`). Python executes that function against stored `balls` and formats a template from exact DB values. Unanswerable questions return `"I can't answer that from this match's data."`.
- **Commentary**: Only the single delivery's fields are sent to Gemini. Any generated line containing a number not present in the ball's input is rejected in favor of `template_commentary()`.

### 4.3 Scaling to 100,000 Fans
- **Horizontal WebSocket Fan-Out**: Run multiple FastAPI/Uvicorn instances behind a load balancer connected via Redis pub/sub (`REDIS_URL`).
- **Serialize Once**: `WebSocketHub.broadcast()` serializes each event to JSON once before fanning out.
- **Reconnect Storm Protection**: Write-through ball cache prevents 100k reconnecting clients from hammering Firestore simultaneously, paired with jittered client reconnect delays.
- **Slow Client Isolation**: Each client has a bounded `asyncio.Queue(maxsize=200)`; slow consumers are disconnected (`1008`) and catch up via `since` on reconnect.

---

## 5. Frontend PWA (`frontend/`)

- **JSX-Only Next.js App Router**: `app/layout.js`, `app/page.js`, `components/MatchCentre.jsx`, `components/AuthModal.jsx`, `components/PwaRegister.jsx`, `lib/api.js`.
- **Offline & Installable PWA**: `public/manifest.json` (icons + shortcuts) and `public/sw.js` (Network-First for `/` and `/api/*` with offline cache fallback; Cache-First for static SVG assets) plus `localStorage` scorecard caching.

---

## 6. Key Trade-offs

| Decision | Trade-off | Rationale |
|---|---|---|
| **Firestore + Write-Through Cache** | Single-instance cache assumes 1 writer for `demo` unless Redis is enabled; memory fallback does not persist across restarts when no GCP key is attached. | Avoids exhausting Firebase Spark's 50k/day read quota on 2s simulator ticks while keeping full Firestore compatibility and zero-config local/Fly.io startup. |
| **Native FastAPI WebSockets vs Socket.IO** | Requires implementing custom `since` replay and jittered backoff on the client. | Lighter wire protocol, exact control over hold-buffer gapless replay, and zero extra client/server Socket.IO overhead. |
| **Deterministic DB Functions for `/ask`** | Only answers questions matching supported intents (`top_scorer`, `bowler_figures`, `current_score`, `last_over`, `run_rate`, `wickets`). | Guarantees the LLM never invents or miscalculates match statistics. |
| **Non-Blocking Commentary + Template Fallback** | If Gemini hits `429` or times out, that ball receives a template line instead of waiting. | Preserves the `< 1s` ball delivery SLA regardless of external LLM latency or free-tier rate limits. |
| **Vercel (Frontend) + Fly.io (Backend)** | Two separate hosts requiring `CORS_ORIGINS` coordination. | Vercel Serverless cannot hold long-lived WebSockets or run a 2s background simulator, whereas Fly.io (`auto_stop_machines = "off"`) keeps the match alive continuously. |

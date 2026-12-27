const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://127.0.0.1:8000";

export function getApiBase() {
  return API_BASE;
}

export function getWsUrl(matchId = "demo", since = 0) {
  const base = API_BASE.replace(/^http/i, "ws");
  return `${base}/ws?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(since)}`;
}

export async function apiRequest(path, { method = "GET", body, token } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.detail || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const OFFLINE_CACHE_KEY = "krikbuzz_offline_scorecard_v1";

export function saveOfflineScorecard(payload) {
  try {
    if (typeof window !== "undefined") {
      localStorage.setItem(
        OFFLINE_CACHE_KEY,
        JSON.stringify({ ...payload, savedAt: new Date().toISOString() })
      );
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadOfflineScorecard() {
  try {
    if (typeof window !== "undefined") {
      const raw = localStorage.getItem(OFFLINE_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    }
  } catch {
    return null;
  }
  return null;
}

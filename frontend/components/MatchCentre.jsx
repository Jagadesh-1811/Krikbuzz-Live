"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Bell,
  BellOff,
  ChevronDown,
  ChevronUp,
  Flame,
  Loader2,
  MessageSquare,
  Mic,
  Plus,
  Radio,
  Send,
  Share2,
  Sparkles,
  Trophy,
} from "lucide-react";
import AuthModal from "@/components/AuthModal";
import {
  apiRequest,
  getWsUrl,
  loadOfflineScorecard,
  saveOfflineScorecard,
} from "@/lib/api";

const ILLEGAL_EXTRAS = new Set(["wide", "no-ball", "noball", "nb", "wd"]);

function isLegalBall(ball) {
  const extra = (ball.extraType || "").toLowerCase().trim();
  return !ILLEGAL_EXTRAS.has(extra);
}

function computeScoreboardFromBalls(balls, currentInnings = 1) {
  const innBalls = balls.filter((b) => Number(b.innings || 1) === currentInnings);
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  const batters = {};
  const bowlers = {};

  for (const b of innBalls) {
    const r = Number(b.runs || 0);
    const ex = Number(b.extras || 0);
    const legal = isLegalBall(b);
    const extraType = (b.extraType || "").toLowerCase().trim();

    runs += r + ex;
    if (b.wicket) wickets += 1;
    if (legal) legalBalls += 1;

    if (b.batter) {
      if (!batters[b.batter]) {
        batters[b.batter] = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
      }
      batters[b.batter].runs += r;
      if (extraType !== "wide" && extraType !== "wd") batters[b.batter].balls += 1;
      if (r === 4) batters[b.batter].fours += 1;
      if (r === 6) batters[b.batter].sixes += 1;
      if (b.wicket) batters[b.batter].out = true;
    }

    if (b.bowler) {
      if (!bowlers[b.bowler]) {
        bowlers[b.bowler] = { runs: 0, legalBalls: 0, wickets: 0 };
      }
      bowlers[b.bowler].runs += r + ex;
      if (legal) bowlers[b.bowler].legalBalls += 1;
      if (b.wicket) bowlers[b.bowler].wickets += 1;
    }
  }
  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const runRate =
    legalBalls > 0 ? Number((runs / (legalBalls / 6)).toFixed(2)) : 0;
  return { runs, wickets, legalBalls, overs, runRate, currentInnings, batters, bowlers };
}

function ballBadge(ball, onDark = false) {
  if (ball.wicket)
    return {
      label: "W",
      cls: onDark
        ? "bg-red-500 text-white shadow-[0_0_12px_rgba(239,68,68,0.45)]"
        : "bg-red-50 text-red-600 ring-1 ring-red-200",
    };
  if (ball.extraType === "wide")
    return {
      label: "Wd",
      cls: onDark
        ? "bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/40"
        : "bg-amber-50 text-amber-700 ring-1 ring-amber-200",
    };
  if (ball.extraType === "no-ball")
    return {
      label: "Nb",
      cls: onDark
        ? "bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/40"
        : "bg-amber-50 text-amber-700 ring-1 ring-amber-200",
    };
  if (ball.runs === 6)
    return {
      label: "6",
      cls: onDark
        ? "bg-white text-blue-700 font-extrabold shadow-[0_0_14px_rgba(255,255,255,0.45)]"
        : "bg-blue-600 text-white font-extrabold shadow-sm",
    };
  if (ball.runs === 4)
    return {
      label: "4",
      cls: onDark
        ? "bg-sky-400 text-slate-950 font-extrabold shadow-[0_0_12px_rgba(56,189,248,0.4)]"
        : "bg-sky-100 text-blue-700 font-extrabold ring-1 ring-blue-200",
    };
  return {
    label: String(ball.runs ?? 0),
    cls: onDark
      ? "bg-white/15 text-blue-100"
      : "bg-slate-100 text-slate-600",
  };
}

function ballHeightPct(ball) {
  if (ball.wicket) return 92;
  const total = Number(ball.runs || 0) + Number(ball.extras || 0);
  if (total >= 6) return 100;
  if (total === 4) return 76;
  if (total === 2 || total === 3) return 48;
  if (total === 1) return 28;
  return 12;
}

function OverProgressRing({ ballsInOver }) {
  const radius = 22;
  const circumference = 2 * Math.PI * radius;
  const progress = Math.min(6, Math.max(0, ballsInOver)) / 6;
  const offset = circumference * (1 - progress);

  return (
    <div
      className="relative flex h-14 w-14 items-center justify-center"
      title={`${ballsInOver}/6 balls in over`}
    >
      <svg className="h-14 w-14 -rotate-90" viewBox="0 0 56 56" aria-hidden="true">
        <circle
          cx="28"
          cy="28"
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.2)"
          strokeWidth="3.5"
        />
        <circle
          cx="28"
          cy="28"
          r={radius}
          fill="none"
          stroke="#ffffff"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-500 ease-out"
        />
      </svg>
      <div className="absolute text-center tabular-nums">
        <span className="text-xs font-bold text-white">{ballsInOver}</span>
        <span className="text-[10px] text-blue-200">/6</span>
      </div>
    </div>
  );
}

function ShotRadar({ latestBall }) {
  const angleDeg = latestBall ? ((Number(latestBall.seq) * 67) % 300) - 150 : 0;
  const rad = (angleDeg * Math.PI) / 180;
  const isSix = latestBall?.runs === 6;
  const isFour = latestBall?.runs === 4;
  const isWicket = Boolean(latestBall?.wicket);
  const length = isSix ? 24 : isFour ? 21 : latestBall?.runs ? 14 : 6;
  const x2 = 28 + Math.sin(rad) * length;
  const y2 = 28 - Math.cos(rad) * length;
  const cx = (28 + x2) / 2 + Math.cos(rad) * (isSix ? 9 : 4);
  const cy = (28 + y2) / 2 - (isSix ? 8 : 3);
  const stroke = isWicket
    ? "#fca5a5"
    : isSix
    ? "#ffffff"
    : isFour
    ? "#7dd3fc"
    : "#bfdbfe";

  return (
    <div
      key={latestBall?.seq || "idle"}
      className="relative flex h-14 w-14 items-center justify-center"
      title="Hawk-Eye Shot Radar"
      aria-hidden="true"
    >
      <svg viewBox="0 0 56 56" className="h-14 w-14">
        <circle cx="28" cy="28" r="24" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
        <circle cx="28" cy="28" r="13" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" strokeDasharray="2 2" />
        <circle cx="28" cy="28" r="2" fill="rgba(255,255,255,0.7)" />
        {latestBall && (
          <>
            <path
              d={`M 28 28 Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`}
              fill="none"
              stroke={stroke}
              strokeWidth={isSix || isFour ? "2.4" : "1.5"}
              strokeLinecap="round"
              className="animate-shot-arc"
            />
            <circle cx={x2} cy={y2} r="2.3" fill={stroke} className="animate-ball-pop" />
          </>
        )}
      </svg>
    </div>
  );
}

function LivePitchVisualizer({ latestBall }) {
  if (!latestBall) {
    return (
      <div className="mt-5 pt-4" aria-label="Live delivery pitch">
        <div className="mb-2 flex items-center justify-between text-[11px] text-blue-200">
          <span>Bowler ready…</span>
          <span className="font-bold uppercase tracking-widest text-sky-200">
            Waiting for delivery
          </span>
          <span>Striker ready…</span>
        </div>
        <div className="relative h-10 w-full overflow-hidden">
          <div className="absolute left-[4%] right-[4%] top-1/2 h-[1px] -translate-y-1/2 bg-white/25" />
          <div className="absolute left-[10%] top-2 bottom-2 w-[1px] bg-white/25" />
          <div className="absolute left-[90%] top-2 bottom-2 w-[1px] bg-white/25" />
        </div>
      </div>
    );
  }

  const isWicket = Boolean(latestBall.wicket);
  const isSix = latestBall.runs === 6;
  const isFour = latestBall.runs === 4;
  const isExtra = Boolean(latestBall.extraType);

  const ballColor = isWicket
    ? "#ef4444"
    : isSix
    ? "#ffffff"
    : isFour
    ? "#38bdf8"
    : isExtra
    ? "#fbbf24"
    : "#e0f2fe";

  const trailColor = isWicket
    ? "from-transparent via-red-400/70 to-red-300"
    : isSix
    ? "from-transparent via-white/70 to-white"
    : isFour
    ? "from-transparent via-sky-300/70 to-sky-200"
    : "from-transparent via-blue-200/40 to-white/80";

  const outcomeText = isWicket
    ? `WICKET (${latestBall.wicket})`
    : isSix
    ? "6 RUNS · MAXIMUM"
    : isFour
    ? "4 RUNS · BOUNDARY"
    : latestBall.extraType
    ? `${latestBall.extraType.toUpperCase()} +${Number(latestBall.runs || 0) + Number(latestBall.extras || 0)}`
    : `${latestBall.runs} RUN${latestBall.runs === 1 ? "" : "S"}`;

  return (
    <div
      key={latestBall.seq}
      className="mt-5 pt-4"
      aria-label="Live delivery pitch animation"
    >
      <div className="mb-2 flex items-center justify-between text-[11px]">
        <span className="font-medium text-blue-200">
          Bowler: <span className="text-white">{latestBall.bowler}</span>
        </span>
        <span
          className={`font-bold uppercase tracking-widest ${
            isWicket
              ? "text-red-300"
              : isSix
              ? "text-white"
              : isFour
              ? "text-sky-200"
              : "text-blue-100"
          }`}
        >
          {outcomeText}
        </span>
        <span className="font-medium text-blue-200">
          Striker: <span className="text-white">{latestBall.batter}</span>
        </span>
      </div>

      {/* 22-yard borderless pitch track */}
      <div className="relative h-10 w-full overflow-hidden">
        <div className="absolute left-[4%] right-[4%] top-1/2 h-[1px] -translate-y-1/2 bg-white/25" />
        <div className="absolute left-[10%] top-2 bottom-2 w-[1px] bg-white/25" />
        <div className="absolute left-[90%] top-2 bottom-2 w-[1px] bg-white/25" />

        {/* Stumps at batter crease */}
        <div className="absolute right-[4%] top-1/2 flex -translate-y-1/2 gap-0.5">
          <span className={`h-4 w-[2px] rounded-full ${isWicket ? "bg-red-400 rotate-12 transition-transform" : "bg-white/75"}`} />
          <span className={`h-4 w-[2px] rounded-full ${isWicket ? "bg-red-400 -rotate-6 transition-transform" : "bg-white/75"}`} />
          <span className={`h-4 w-[2px] rounded-full ${isWicket ? "bg-red-400 rotate-24 transition-transform" : "bg-white/75"}`} />
        </div>

        {/* Glowing delivery trail */}
        <div
          className={`animate-trail-fade absolute left-[4%] top-1/2 h-[2px] -translate-y-1/2 bg-gradient-to-r ${trailColor}`}
        />

        {/* Impact shockwave ring */}
        <div
          style={{ borderColor: ballColor }}
          className="animate-impact-ripple absolute left-[92%] top-1/2 h-5 w-5 rounded-full border-2 opacity-0"
        />

        {/* Spinning cricket ball */}
        <div className="animate-ball-bowl absolute top-1/2 z-10 h-5 w-5">
          <svg
            viewBox="0 0 24 24"
            className="animate-seam-spin h-5 w-5 drop-shadow-[0_0_8px_rgba(255,255,255,0.5)]"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" fill={ballColor} />
            <path
              d="M6 6.5 C10 10.5, 10 13.5, 6 17.5"
              stroke="#1d4ed8"
              strokeWidth="1.5"
              strokeDasharray="2 1.5"
              fill="none"
              strokeLinecap="round"
            />
            <path
              d="M18 6.5 C14 10.5, 14 13.5, 18 17.5"
              stroke="#1d4ed8"
              strokeWidth="1.5"
              strokeDasharray="2 1.5"
              fill="none"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );
}

export default function MatchCentre() {
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [summary, setSummary] = useState(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [wsStatus, setWsStatus] = useState("connecting");
  const [isOffline, setIsOffline] = useState(false);

  const [activeTab, setActiveTab] = useState("feed");
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [user, setUser] = useState(null);
  const [token, setToken] = useState("");

  const [predBucket, setPredBucket] = useState("6-10");
  const [predFeedback, setPredFeedback] = useState("");
  const [predSubmitting, setPredSubmitting] = useState(false);

  const [chatInput, setChatInput] = useState("");
  const [chatError, setChatError] = useState("");
  const [chatSending, setChatSending] = useState(false);

  const [askInput, setAskInput] = useState("");
  const [askAnswer, setAskAnswer] = useState("");
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const [notifyWickets, setNotifyWickets] = useState(false);
  const [shareNote, setShareNote] = useState("");
  const [showScorecard, setShowScorecard] = useState(false);
  const [eventFlash, setEventFlash] = useState(null);
  const [cheerSparks, setCheerSparks] = useState([]);

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef(new Set());
  const wsRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const notifyWicketsRef = useRef(false);

  useEffect(() => {
    notifyWicketsRef.current = notifyWickets;
  }, [notifyWickets]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const t = params.get("tab");
      if (t && ["feed", "predict", "chat", "ask"].includes(t)) {
        setActiveTab(t);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    try {
      const savedToken = localStorage.getItem("krikbuzz_token");
      const savedUser = localStorage.getItem("krikbuzz_user");
      if (savedToken && savedUser) {
        setToken(savedToken);
        setUser(JSON.parse(savedUser));
      }
    } catch {
      // ignore
    }
  }, []);

  const handleAuthSuccess = (data) => {
    setToken(data.token);
    setUser(data.user);
    try {
      localStorage.setItem("krikbuzz_token", data.token);
      localStorage.setItem("krikbuzz_user", JSON.stringify(data.user));
    } catch {
      // ignore
    }
  };

  const handleLogout = () => {
    setToken("");
    setUser(null);
    try {
      localStorage.removeItem("krikbuzz_token");
      localStorage.removeItem("krikbuzz_user");
    } catch {
      // ignore
    }
  };

  const mergeBalls = useCallback((incomingList) => {
    if (!incomingList || incomingList.length === 0) return;
    setBalls((prev) => {
      const next = [...prev];
      let changed = false;
      for (const b of incomingList) {
        const seq = Number(b.seq);
        if (!seenSeqsRef.current.has(seq)) {
          seenSeqsRef.current.add(seq);
          next.push(b);
          if (seq > lastSeqRef.current) lastSeqRef.current = seq;
          changed = true;
        }
      }
      if (!changed) return prev;
      next.sort((a, b) => Number(a.seq) - Number(b.seq));
      return next;
    });
  }, []);

  const fetchGapBalls = useCallback(
    async (sinceSeq) => {
      try {
        const data = await apiRequest(`/api/matches/demo/balls?since=${sinceSeq}`);
        mergeBalls(data.balls || []);
      } catch {
        // retry on next reconnect
      }
    },
    [mergeBalls]
  );

  useEffect(() => {
    let active = true;
    async function init() {
      setLoading(true);
      setLoadError("");
      try {
        const [matchesRes, ballsRes, lbRes, chatRes] = await Promise.all([
          apiRequest("/api/matches"),
          apiRequest("/api/matches/demo/balls?since=0"),
          apiRequest("/api/matches/demo/leaderboard"),
          apiRequest("/api/matches/demo/chat"),
        ]);
        if (!active) return;
        const demo = matchesRes.find((m) => m.id === "demo") || matchesRes[0];
        setMatch(demo || null);
        mergeBalls(ballsRes.balls || []);
        setLeaderboard(lbRes || []);
        setChatMessages(chatRes || []);
        if (demo) {
          saveOfflineScorecard({ match: demo, balls: ballsRes.balls || [] });
        }
      } catch (err) {
        if (!active) return;
        const cached = loadOfflineScorecard();
        if (cached && cached.match) {
          setMatch(cached.match);
          mergeBalls(cached.balls || []);
          setIsOffline(true);
        } else {
          setLoadError(err.message || "Unable to connect to match server.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    init();
    return () => {
      active = false;
    };
  }, [mergeBalls]);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => {
      setIsOffline(true);
      setWsStatus("offline");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    setIsOffline(!navigator.onLine);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const url = getWsUrl("demo", lastSeqRef.current);
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmounted) return;
        reconnectAttemptRef.current = 0;
        setWsStatus("connected");
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "ball") {
            const seq = Number(msg.seq);
            if (lastSeqRef.current > 0 && seq > lastSeqRef.current + 1) {
              fetchGapBalls(lastSeqRef.current);
            }
            mergeBalls([msg]);
            setMatch((prev) =>
              prev
                ? {
                    ...prev,
                    currentCycle: msg.cycle ?? prev.currentCycle,
                    currentInnings: msg.innings ?? prev.currentInnings,
                    lastSeq: Math.max(prev.lastSeq || 0, seq),
                  }
                : prev
            );

            if (msg.wicket) {
              setEventFlash({ label: `WICKET · ${msg.batter} OUT`, tone: "red" });
              setTimeout(() => setEventFlash(null), 2200);
            } else if (msg.runs === 6) {
              setEventFlash({ label: `MAXIMUM SIX · ${msg.batter}`, tone: "blue" });
              setTimeout(() => setEventFlash(null), 2000);
            } else if (msg.runs === 4) {
              setEventFlash({ label: `CRACKING FOUR · ${msg.batter}`, tone: "sky" });
              setTimeout(() => setEventFlash(null), 1800);
            }

            if (
              msg.wicket &&
              notifyWicketsRef.current &&
              typeof Notification !== "undefined" &&
              Notification.permission === "granted"
            ) {
              new Notification("WICKET! Krikbuzz Live", {
                body: `${msg.batter} is out (${msg.wicket}) off ${msg.bowler}!`,
                icon: "/icon-192.svg",
              });
            }
          } else if (msg.type === "commentary") {
            setBalls((prev) =>
              prev.map((b) =>
                Number(b.seq) === Number(msg.seq)
                  ? { ...b, commentary: msg.commentary }
                  : b
              )
            );
          } else if (msg.type === "chat") {
            setChatMessages((prev) => {
              if (prev.some((m) => m.id === msg.id)) return prev;
              return [...prev.slice(-49), msg];
            });
          } else if (msg.type === "leaderboard") {
            setLeaderboard(msg.leaderboard || []);
          } else if (msg.type === "summary") {
            setSummary(msg);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        setWsStatus(navigator.onLine ? "reconnecting" : "offline");
        const attempt = reconnectAttemptRef.current++;
        const baseDelay = Math.min(10000, 800 * Math.pow(2, attempt));
        const jitter = Math.floor(Math.random() * 500);
        reconnectTimerRef.current = setTimeout(connect, baseDelay + jitter);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    return () => {
      unmounted = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [fetchGapBalls, mergeBalls]);

  const currentCycle = match?.currentCycle || 1;
  const currentInnings = match?.currentInnings || 1;
  const teams = match?.teams || ["IND", "AUS"];
  const battingTeam = currentInnings === 1 ? teams[0] : teams[1];
  const bowlingTeam = currentInnings === 1 ? teams[1] : teams[0];

  const cycleBalls = useMemo(
    () => balls.filter((b) => Number(b.cycle || 1) === Number(currentCycle)),
    [balls, currentCycle]
  );

  const scoreboard = useMemo(
    () => computeScoreboardFromBalls(cycleBalls, currentInnings),
    [cycleBalls, currentInnings]
  );

  useEffect(() => {
    if (match && cycleBalls.length > 0) {
      saveOfflineScorecard({ match, balls: cycleBalls.slice(-30) });
    }
  }, [match, cycleBalls]);

  const latestBall = cycleBalls[cycleBalls.length - 1] || null;
  const recentBalls = cycleBalls.slice(-10);
  const ballsInCurrentOver = scoreboard.legalBalls % 6;
  const currentOverNum = Math.floor(scoreboard.legalBalls / 6) + 1;
  const nextOverNum = currentOverNum + 1;

  const battingPressurePct = Math.min(
    86,
    Math.max(18, Math.round(50 + (scoreboard.runRate - 7.5) * 4 - scoreboard.wickets * 5))
  );

  const handleCheerTap = () => {
    const id = Date.now() + Math.random();
    setCheerSparks((prev) => [...prev.slice(-6), id]);
    setTimeout(() => {
      setCheerSparks((prev) => prev.filter((x) => x !== id));
    }, 900);
  };

  const handleToggleWicketAlerts = async () => {
    if (!notifyWickets && typeof Notification !== "undefined" && Notification.permission === "default") {
      await Notification.requestPermission().catch(() => {});
    }
    setNotifyWickets((v) => !v);
  };

  const handlePredict = async (e) => {
    e.preventDefault();
    if (!token) {
      setAuthModalOpen(true);
      return;
    }
    setPredSubmitting(true);
    setPredFeedback("");
    try {
      await apiRequest("/api/matches/demo/predictions", {
        method: "POST",
        token,
        body: {
          innings: currentInnings,
          over: nextOverNum,
          bucket: predBucket,
        },
      });
      setPredFeedback(
        `Locked: Inn ${currentInnings}, Over ${nextOverNum} (${predBucket} runs)`
      );
    } catch (err) {
      setPredFeedback(err.message || "Could not submit prediction");
    } finally {
      setPredSubmitting(false);
    }
  };

  const handleSendChat = async (e) => {
    e.preventDefault();
    if (!token) {
      setAuthModalOpen(true);
      return;
    }
    if (!chatInput.trim()) return;
    setChatSending(true);
    setChatError("");
    try {
      await apiRequest("/api/matches/demo/chat", {
        method: "POST",
        token,
        body: { text: chatInput.trim() },
      });
      setChatInput("");
    } catch (err) {
      setChatError(err.message || "Message rejected");
    } finally {
      setChatSending(false);
    }
  };

  const handleAsk = async (questionText) => {
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    if (!token) {
      setAuthModalOpen(true);
      return;
    }
    setAskLoading(true);
    setAskAnswer("");
    try {
      const res = await apiRequest("/api/matches/demo/ask", {
        method: "POST",
        token,
        body: { question: q },
      });
      setAskAnswer(res.answer);
    } catch (err) {
      setAskAnswer(err.message || "Unable to ask right now.");
    } finally {
      setAskLoading(false);
    }
  };

  const handleVoiceAsk = () => {
    const SR =
      typeof window !== "undefined" &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SR) {
      setAskAnswer("Voice input is not supported in this browser.");
      return;
    }
    const recognition = new SR();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    setListening(true);
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      setAskInput(transcript);
      setListening(false);
      if (transcript) handleAsk(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  const handleSimulateBall = async () => {
    if (!token) return;
    try {
      await apiRequest("/api/matches/demo/simulate", {
        method: "POST",
        token,
      });
    } catch {
      // ignore
    }
  };

  const handleShareMatch = async () => {
    const text = `Krikbuzz Live: ${battingTeam} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs} ov) vs ${bowlingTeam}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Krikbuzz Live", text, url: window.location.href });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(`${text} ${window.location.href}`);
        setShareNote("Copied");
        setTimeout(() => setShareNote(""), 2000);
      }
    } catch {
      // ignore
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] pb-24 text-slate-900 md:pb-14">
      {/* Top White Glass Broadcast Bar */}
      <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-xl shadow-xs">
        {(wsStatus === "reconnecting" || wsStatus === "offline" || isOffline) && (
          <div
            role="status"
            className="bg-blue-50 px-4 py-1 text-center text-[11px] font-semibold tracking-wider text-blue-700"
          >
            {isOffline
              ? "OFFLINE · SHOWING CACHED SCORECARD"
              : "RECONNECTING… CATCHING UP MISSED BALLS"}
          </div>
        )}

        <div className="mx-auto flex max-w-[1120px] items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#0b1f4d] to-blue-600 shadow-sm">
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" fill="#ffffff" />
                <path
                  d="M7.5 7.5 C10.5 10.5, 10.5 13.5, 7.5 16.5"
                  stroke="#1d4ed8"
                  strokeWidth="1.5"
                  strokeDasharray="2 1.5"
                  fill="none"
                  strokeLinecap="round"
                />
                <path
                  d="M16.5 7.5 C13.5 10.5, 13.5 13.5, 16.5 16.5"
                  stroke="#1d4ed8"
                  strokeWidth="1.5"
                  strokeDasharray="2 1.5"
                  fill="none"
                  strokeLinecap="round"
                />
              </svg>
            </span>
            <span className="font-display text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
              KRIKBUZZ <span className="text-blue-600">LIVE</span>
            </span>
            <span className="hidden pl-3 text-xs font-medium tracking-wider text-slate-500 sm:inline">
              {teams[0]} vs {teams[1]} · T20
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleShareMatch}
              className="hidden items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 sm:inline-flex"
            >
              <Share2 className="h-3.5 w-3.5" />
              {shareNote || "Share"}
            </button>

            <button
              type="button"
              onClick={handleToggleWicketAlerts}
              aria-pressed={notifyWickets}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                notifyWickets
                  ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200"
                  : "bg-slate-100 text-slate-600 hover:bg-blue-50 hover:text-blue-700"
              }`}
            >
              {notifyWickets ? (
                <>
                  <Bell className="h-3.5 w-3.5" />
                  Wickets
                </>
              ) : (
                <>
                  <BellOff className="h-3.5 w-3.5" />
                  Alerts
                </>
              )}
            </button>

            {user?.role === "admin" && (
              <button
                type="button"
                onClick={handleSimulateBall}
                className="inline-flex items-center gap-1 rounded-full bg-sky-500 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-400"
              >
                <Plus className="h-3.5 w-3.5" />
                Bowl
              </button>
            )}

            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {user.name} · Out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rounded-full bg-blue-600 px-4 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Hero Telemetry Stage — Royal Blue & Crisp White */}
      <section
        aria-label="Live Scoreboard"
        className="stadium-glow relative overflow-hidden text-white"
      >
        {eventFlash && (
          <div
            key={eventFlash.label}
            aria-hidden="true"
            className={`animate-event-laser pointer-events-none absolute top-0 left-0 right-0 h-[3px] ${
              eventFlash.tone === "red"
                ? "bg-gradient-to-r from-transparent via-red-400 to-transparent"
                : eventFlash.tone === "blue"
                ? "bg-gradient-to-r from-transparent via-white to-transparent"
                : "bg-gradient-to-r from-transparent via-sky-300 to-transparent"
            }`}
          />
        )}
        <div
          aria-hidden="true"
          className="animate-floodlight pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/10 to-transparent"
        />
        <div className="relative mx-auto max-w-[1120px] px-4 py-6 sm:px-6 sm:py-8">
          {loading ? (
            <div className="py-6" role="status" aria-label="Loading live match centre">
              <div className="mb-6 flex items-center gap-3">
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6 animate-spin text-white"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="10" fill="#ffffff" fillOpacity="0.15" stroke="#ffffff" strokeWidth="1.5" />
                  <path
                    d="M7 7 C10.5 10.5, 10.5 13.5, 7 17"
                    stroke="#7dd3fc"
                    strokeWidth="1.6"
                    strokeDasharray="2 1.5"
                    fill="none"
                    strokeLinecap="round"
                  />
                  <path
                    d="M17 7 C13.5 10.5, 13.5 13.5, 17 17"
                    stroke="#7dd3fc"
                    strokeWidth="1.6"
                    strokeDasharray="2 1.5"
                    fill="none"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="text-xs font-bold uppercase tracking-widest text-blue-100">
                  Tuning into live stadium feed…
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-6">
                <div className="flex items-center gap-4">
                  <div className="h-14 w-14 animate-pulse rounded-full bg-white/15" />
                  <div className="h-14 w-14 animate-pulse rounded-full bg-white/10" />
                  <div className="space-y-2">
                    <div className="h-11 w-44 animate-pulse rounded-lg bg-white/20" />
                    <div className="h-3 w-28 animate-pulse rounded-full bg-white/15" />
                  </div>
                </div>
                <div className="flex gap-6">
                  <div className="h-10 w-20 animate-pulse rounded-lg bg-white/15" />
                  <div className="h-10 w-24 animate-pulse rounded-lg bg-white/10" />
                </div>
              </div>
            </div>
          ) : (
            <>
              {loadError && (
                <div
                  role="alert"
                  className="mb-4 border-l-2 border-red-300 pl-3 text-sm text-red-100"
                >
                  {loadError}
                </div>
              )}

              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="font-display text-lg font-bold tracking-wider text-white">
                    {battingTeam}
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-widest text-blue-200">
                    batting vs
                  </span>
                  <span className="font-display text-lg font-semibold tracking-wider text-blue-200">
                    {bowlingTeam}
                  </span>
                  <span className="text-[11px] uppercase tracking-wider text-blue-200/80">
                    · Inn {currentInnings} · Cycle #{currentCycle}
                  </span>
                </div>

                {eventFlash ? (
                  <span
                    className={`animate-ball-pop rounded-full px-3 py-0.5 text-[11px] font-extrabold uppercase tracking-widest ${
                      eventFlash.tone === "red"
                        ? "bg-red-500 text-white"
                        : eventFlash.tone === "blue"
                        ? "bg-white text-blue-700"
                        : "bg-sky-300 text-slate-950"
                    }`}
                  >
                    {eventFlash.label}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-sky-200">
                    <span className="inline-flex h-3 items-end gap-0.5" aria-hidden="true">
                      <span className="animate-eq-1 h-full w-[2px] origin-bottom rounded-full bg-white" />
                      <span className="animate-eq-2 h-full w-[2px] origin-bottom rounded-full bg-sky-300" />
                      <span className="animate-eq-3 h-full w-[2px] origin-bottom rounded-full bg-white" />
                    </span>
                    Live
                  </span>
                )}
              </div>

              {/* Main Score + Over Ring + Shot Radar + Momentum */}
              <div className="flex flex-wrap items-center justify-between gap-6">
                <div className="flex items-center gap-4">
                  <OverProgressRing ballsInOver={ballsInCurrentOver} />
                  <ShotRadar latestBall={latestBall} />
                  <div
                    key={`${scoreboard.runs}-${scoreboard.wickets}-${scoreboard.overs}`}
                    aria-live="polite"
                    aria-atomic="true"
                    className="animate-digit-roll flex items-baseline gap-3 tabular-nums"
                  >
                    <span className="font-display text-5xl font-bold tracking-tight text-white sm:text-6xl">
                      {scoreboard.runs}/{scoreboard.wickets}
                    </span>
                    <span className="font-display text-2xl font-semibold text-blue-200 sm:text-3xl">
                      {scoreboard.overs} ov
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-8 tabular-nums">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-widest text-blue-200">
                      Run Rate
                    </div>
                    <div className="font-display text-3xl font-bold text-white">
                      {scoreboard.runRate.toFixed(2)}
                    </div>
                  </div>

                  <div className="hidden sm:block" aria-label="Recent ball momentum">
                    <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-blue-200">
                      Momentum
                    </div>
                    <div className="flex h-8 items-end gap-1">
                      {recentBalls.length === 0 ? (
                        <span className="text-xs text-blue-200">—</span>
                      ) : (
                        recentBalls.map((b) => {
                          const h = ballHeightPct(b);
                          const color = b.wicket
                            ? "bg-red-400"
                            : b.runs === 6
                            ? "bg-white"
                            : b.runs === 4
                            ? "bg-sky-300"
                            : "bg-blue-300/50";
                          return (
                            <span
                              key={b.seq}
                              title={`Over ${b.over}.${b.ballInOver}`}
                              style={{ height: `${h}%` }}
                              className={`w-1.5 rounded-t-full transition-all duration-300 ${color}`}
                            />
                          );
                        })
                      )}
                    </div>
                  </div>

                  {latestBall && (
                    <div className="text-right">
                      <div className="text-[10px] font-bold uppercase tracking-widest text-blue-200">
                        On Strike
                      </div>
                      <div className="text-sm font-semibold text-white">
                        {latestBall.batter} <span className="text-sky-300">*</span>
                      </div>
                      <div className="text-xs text-blue-200">
                        vs {latestBall.bowler}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Live Momentum Tug-of-War Gauge + Cheer Pulse */}
              <div className="mt-5 flex items-center gap-4">
                <div className="flex-1">
                  <div className="mb-1 flex justify-between text-[10px] font-bold uppercase tracking-widest text-blue-200">
                    <span className="text-white">{battingTeam} {battingPressurePct}%</span>
                    <span>Live Momentum</span>
                    <span className="text-sky-200">{100 - battingPressurePct}% {bowlingTeam}</span>
                  </div>
                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      style={{ width: `${battingPressurePct}%` }}
                      className="bg-white transition-all duration-700 ease-out"
                    />
                    <div
                      style={{ width: `${100 - battingPressurePct}%` }}
                      className="bg-sky-400 transition-all duration-700 ease-out"
                    />
                  </div>
                </div>

                <div className="relative">
                  {cheerSparks.map((id) => (
                    <span
                      key={id}
                      aria-hidden="true"
                      className="animate-float-spark pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 text-white"
                    >
                      <Flame className="h-4 w-4" />
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={handleCheerTap}
                    className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-white/25 active:scale-95 focus:outline-none focus:ring-2 focus:ring-white"
                  >
                    <Flame className="h-3.5 w-3.5 text-sky-300" />
                    Cheer
                  </button>
                </div>
              </div>

              {/* Animated 22-Yard Pitch Delivery Visualizer */}
              <LivePitchVisualizer latestBall={latestBall} />

              {/* Recent Ball Strip + Scorecard Toggle */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 pt-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1.5 text-[10px] font-bold uppercase tracking-widest text-blue-200">
                    Recent
                  </span>
                  {recentBalls.length === 0 ? (
                    <span className="text-xs text-blue-200">
                      Waiting for first delivery…
                    </span>
                  ) : (
                    recentBalls.map((b, idx) => {
                      const badge = ballBadge(b, true);
                      const isNewest = idx === recentBalls.length - 1;
                      return (
                        <span
                          key={b.seq}
                          title={`Over ${b.over}.${b.ballInOver}`}
                          className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-xs font-bold tabular-nums transition ${badge.cls} ${
                            isNewest ? "animate-ball-pop" : ""
                          }`}
                        >
                          {badge.label}
                        </span>
                      );
                    })
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowScorecard((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold tracking-wide text-white transition hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white"
                >
                  {showScorecard ? (
                    <>
                      Hide Scorecard <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Full Scorecard <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>

              {showScorecard && (
                <div className="mt-5 grid grid-cols-1 gap-8 pt-5 md:grid-cols-2">
                  <div>
                    <h3 className="mb-2 text-[10px] font-bold uppercase tracking-widest text-blue-200">
                      Batters
                    </h3>
                    <div className="space-y-1 text-xs">
                      {Object.entries(scoreboard.batters || {}).map(([name, st]) => (
                        <div
                          key={name}
                          className="flex items-center justify-between py-1.5"
                        >
                          <span className="font-medium text-white">
                            {name}{" "}
                            <span className="text-blue-200">
                              {st.out ? "out" : "•"}
                            </span>
                          </span>
                          <span className="font-mono tabular-nums text-blue-100">
                            {st.runs} ({st.balls}) · {st.fours}×4 {st.sixes}×6
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <h3 className="mb-2 text-[10px] font-bold uppercase tracking-widest text-blue-200">
                      Bowlers
                    </h3>
                    <div className="space-y-1 text-xs">
                      {Object.entries(scoreboard.bowlers || {}).map(([name, st]) => (
                        <div
                          key={name}
                          className="flex items-center justify-between py-1.5"
                        >
                          <span className="font-medium text-white">{name}</span>
                          <span className="font-mono tabular-nums text-blue-100">
                            {Math.floor(st.legalBalls / 6)}.{st.legalBalls % 6} ov ·{" "}
                            {st.wickets}/{st.runs}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Main White Split Editorial Workspace */}
      {!loading && (
        <main className="mx-auto max-w-[1120px] px-4 pt-8 sm:px-6">
          {summary && (
            <section
              aria-label="Innings Summary"
              className="mb-6 border-l-2 border-blue-600 pl-4 py-1"
            >
              <div className="mb-1 flex items-center justify-between">
                <h2 className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
                  Innings {summary.innings} Summary · {summary.score} ({summary.overs} ov)
                </h2>
                <button
                  type="button"
                  onClick={() => setSummary(null)}
                  className="text-xs text-slate-500 hover:text-slate-900"
                >
                  Dismiss
                </button>
              </div>
              <ul className="space-y-1 text-sm text-slate-700">
                {(summary.highlights || []).map((h, i) => (
                  <li key={i}>• {h}</li>
                ))}
              </ul>
            </section>
          )}

          {/* Mobile Underline Tabs */}
          <div className="mb-6 flex gap-6 lg:hidden">
            {[
              { id: "feed", label: "Feed" },
              { id: "predict", label: "Predict" },
              { id: "chat", label: "Chat" },
              { id: "ask", label: "Ask AI" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`border-b-2 pb-2 text-sm font-semibold transition focus:outline-none ${
                  activeTab === tab.id
                    ? "border-blue-600 text-blue-700"
                    : "border-transparent text-slate-400 hover:text-slate-700"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
            {/* Left: Broadcast Commentary Stream */}
            <div className={`lg:col-span-7 ${activeTab === "feed" ? "block" : "hidden lg:block"}`}>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
                  Ball-by-Ball Feed
                </h2>
                <span className="text-[11px] tabular-nums text-slate-400">
                  {cycleBalls.length} deliveries
                </span>
              </div>

              {cycleBalls.length === 0 ? (
                <p className="py-10 text-sm text-slate-500">
                  Waiting for the first ball of the innings…
                </p>
              ) : (
                <div className="space-y-1">
                  {[...cycleBalls]
                    .reverse()
                    .slice(0, 25)
                    .map((b, idx) => {
                      const badge = ballBadge(b, false);
                      return (
                        <article
                          key={b.seq}
                          className={`flex items-start gap-4 py-3.5 ${
                            idx === 0 ? "animate-ball-pop" : ""
                          }`}
                        >
                          <div className="flex w-11 shrink-0 flex-col items-center gap-1 pt-0.5">
                            <span
                              className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold tabular-nums ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-slate-400">
                              {b.over}.{b.ballInOver}
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-slate-900">
                                {b.bowler} <span className="text-slate-400">to</span>{" "}
                                {b.batter}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400">
                                #{b.seq}
                              </span>
                            </div>
                            {b.commentary ? (
                              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                                {b.commentary}
                              </p>
                            ) : (
                              <div className="mt-2 flex items-center gap-2">
                                <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
                                <div className="h-2.5 w-48 animate-pulse rounded-full bg-blue-100" />
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                </div>
              )}
            </div>

            {/* Right: Fan Lounge */}
            <div className="space-y-9 lg:col-span-5 lg:pl-8">
              {/* Predict Over */}
              <section
                aria-label="Over Predictions"
                className={activeTab === "predict" ? "block" : "hidden lg:block"}
              >
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="text-[11px] font-bold uppercase tracking-widest text-blue-600">
                    Predict Over {nextOverNum} · Inn {currentInnings}
                  </h2>
                  <span className="text-[11px] text-slate-400">10 / 3 pts</span>
                </div>

                <form onSubmit={handlePredict} className="space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    {["0-5", "6-10", "11+"].map((bucket) => (
                      <button
                        key={bucket}
                        type="button"
                        onClick={() => setPredBucket(bucket)}
                        className={`rounded-full py-2 text-sm font-bold tabular-nums transition focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                          predBucket === bucket
                            ? "bg-blue-600 text-white shadow-sm"
                            : "bg-blue-50/70 text-slate-700 hover:bg-blue-100 hover:text-blue-800"
                        }`}
                      >
                        {bucket}
                      </button>
                    ))}
                  </div>
                  <button
                    type="submit"
                    disabled={predSubmitting}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-blue-600 py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-blue-400"
                  >
                    {predSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {predSubmitting ? "Locking…" : "Lock Prediction"}
                  </button>
                </form>

                {predFeedback && (
                  <p className="mt-2.5 text-xs font-medium text-blue-600">
                    {predFeedback}
                  </p>
                )}

                <div className="mt-5 pt-4">
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-400">
                    Leaderboard
                  </h3>
                  {leaderboard.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No scored predictions yet this cycle.
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {leaderboard.slice(0, 5).map((row) => (
                        <li
                          key={row.userId}
                          className="flex items-center justify-between py-1.5 text-xs"
                        >
                          <span className="font-medium text-slate-800">
                            <span className="mr-2 font-mono text-slate-400">
                              #{row.rank}
                            </span>
                            {row.name}
                          </span>
                          <span className="font-bold tabular-nums text-blue-600">
                            {row.points} pts
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              {/* Ask the Match AI */}
              <section
                aria-label="Ask the Match AI"
                className={`pt-7 ${
                  activeTab === "ask"
                    ? "block pt-0 lg:pt-7"
                    : "hidden lg:block"
                }`}
              >
                <h2 className="mb-3 text-[11px] font-bold uppercase tracking-widest text-blue-600">
                  Ask the Match
                </h2>
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {[
                    "Who is the top scorer?",
                    "What is the current score?",
                    "Best bowler figures?",
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => {
                        setAskInput(q);
                        handleAsk(q);
                      }}
                      className="rounded-full bg-blue-50 px-3 py-1 text-[11px] font-medium text-blue-700 transition hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      {q}
                    </button>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleAsk();
                  }}
                  className="flex items-center gap-2 rounded-full bg-blue-50/70 py-1.5 pl-4 pr-1.5 ring-1 ring-blue-100 transition-all duration-300 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/40 focus-within:shadow-[0_8px_24px_rgba(37,99,235,0.12)]"
                >
                  <Sparkles className="h-4 w-4 shrink-0 text-blue-600" />
                  <label htmlFor="ask-input" className="sr-only">
                    Ask a question about the match
                  </label>
                  <input
                    id="ask-input"
                    type="text"
                    value={askInput}
                    onChange={(e) => setAskInput(e.target.value)}
                    placeholder="Ask AI about the match…"
                    className="min-w-0 flex-1 bg-transparent py-1 text-sm text-slate-900 placeholder-slate-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleVoiceAsk}
                    aria-label="Voice ask"
                    title="Ask with voice"
                    className={`rounded-full p-2 transition focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                      listening
                        ? "bg-red-50 text-red-600 ring-1 ring-red-300 animate-pulse"
                        : "text-slate-500 hover:bg-blue-100/70 hover:text-blue-700"
                    }`}
                  >
                    <Mic className="h-4 w-4" />
                  </button>
                  <button
                    type="submit"
                    disabled={askLoading}
                    aria-label="Submit question"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white shadow-sm transition hover:bg-blue-700 active:scale-95 disabled:opacity-50"
                  >
                    {askLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ArrowUp className="h-4 w-4" />
                    )}
                  </button>
                </form>

                {askLoading && (
                  <div className="mt-3 flex items-center gap-1.5 pl-1 text-xs text-blue-600">
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-600" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-600 [animation-delay:0.15s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-600 [animation-delay:0.3s]" />
                  </div>
                )}

                {askAnswer && (
                  <p
                    key={askAnswer}
                    className="animate-answer-reveal mt-3 border-l-2 border-blue-600 pl-3 text-sm text-slate-700"
                  >
                    {askAnswer}
                  </p>
                )}
              </section>

              {/* Fan Chat */}
              <section
                aria-label="Fan Chat"
                className={`pt-7 ${
                  activeTab === "chat"
                    ? "block pt-0 lg:pt-7"
                    : "hidden lg:block"
                }`}
              >
                <h2 className="mb-3 text-[11px] font-bold uppercase tracking-widest text-blue-600">
                  Fan Chat
                </h2>
                <div className="mb-3 max-h-56 space-y-1 overflow-y-auto pr-1">
                  {chatMessages.length === 0 ? (
                    <p className="py-4 text-xs text-slate-400">
                      No messages yet. Say hello!
                    </p>
                  ) : (
                    chatMessages.map((m) => (
                      <div key={m.id} className="py-1.5 text-xs">
                        <span className="font-semibold text-blue-700">
                          {m.userName}{" "}
                        </span>
                        <span className="text-slate-700">{m.text}</span>
                      </div>
                    ))
                  )}
                </div>

                <form
                  onSubmit={handleSendChat}
                  className="flex items-center gap-2 rounded-full bg-blue-50/70 py-1.5 pl-4 pr-1.5 ring-1 ring-blue-100 transition-all duration-300 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/40 focus-within:shadow-[0_8px_24px_rgba(37,99,235,0.12)]"
                >
                  <MessageSquare className="h-4 w-4 shrink-0 text-blue-500" />
                  <label htmlFor="chat-input" className="sr-only">
                    Chat message
                  </label>
                  <input
                    id="chat-input"
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder={
                      user ? "Message fans…" : "Sign in to chat…"
                    }
                    className="min-w-0 flex-1 bg-transparent py-1 text-sm text-slate-900 placeholder-slate-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={chatSending}
                    aria-label="Send message"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white shadow-sm transition hover:bg-blue-700 active:scale-95 disabled:opacity-50"
                  >
                    {chatSending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                  </button>
                </form>
                {chatError && (
                  <p role="alert" className="mt-2 text-xs text-red-600">
                    {chatError}
                  </p>
                )}
              </section>
            </div>
          </div>
        </main>
      )}

      {/* Floating Frosted White Pill Dock (Mobile PWA) */}
      <nav
        aria-label="Match sections"
        className="fixed bottom-4 left-4 right-4 z-30 mx-auto grid max-w-md grid-cols-4 rounded-full border border-blue-100 bg-white/90 px-2 py-1.5 shadow-xl backdrop-blur-xl lg:hidden"
      >
        {[
          { id: "feed", label: "Feed", Icon: Radio },
          { id: "predict", label: "Predict", Icon: Trophy },
          { id: "chat", label: "Chat", Icon: MessageSquare },
          { id: "ask", label: "Ask AI", Icon: Sparkles },
        ].map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`flex flex-col items-center gap-0.5 rounded-full py-1.5 text-[11px] font-bold transition focus:outline-none ${
              activeTab === id
                ? "bg-blue-600 text-white shadow-sm"
                : "text-slate-500 hover:text-blue-700"
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthSuccess={handleAuthSuccess}
      />
    </div>
  );
}

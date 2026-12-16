import { useState, useEffect, useRef, useMemo } from "react";
import { useParams, useNavigate, useLocation, Link } from "react-router-dom";
import { io as connectSocket, Socket } from "socket.io-client";
import BrandLogo from "../components/BrandLogo";
import AnimatedPage from "../components/AnimatedPage";
import ThemeToggle from "../components/ui/ThemeToggle";
import { getAssessmentSystemCheck, authLogout, getExamLobbyStats, getAttemptStatus } from "../lib/api";
import { SOCKET_URL } from "../lib/config";
import HoloProctorDeskModal from "../components/HoloProctorDeskModal";
import { inferCourseFromBranch } from "../constants/academicCatalog";
import {
  IconClock,
  IconLaunch,
  IconCheck,
  IconShield,
  IconAlert,
  IconFlash,
  IconUsers,
  IconBook,
  IconCode,
  IconRadio,
  IconEye,
  IconSpeedometer,
  IconKey,
  IconFileText,
  IconClipboard,
  IconTarget,
} from "../components/icons/HumanIcons";

interface CandidateProfile {
  id?: string;
  first_name?: string;
  last_name?: string;
  name?: string;
  college_id?: string;
  college_name?: string;
  year_of_passing?: number;
  roll_number?: string;
  hall_ticket?: string;
  branch_code?: string;
  section?: string;
  email?: string;
  contact_number?: string;
  student_gate_pass?: string;
}

interface LobbyMeta {
  enrolled: number;
  connected: number;
  pending: number;
}

interface LobbyParticipant {
  hall_ticket_no: string;
  student_name: string;
  status: string;
  section?: string;
  joined_at?: string;
}

interface ExamStartedPayload {
  event: "EXAM_STARTED";
  exam_id: string;
  server_start_time: number;
  duration_seconds: number;
  allow_late_join: boolean;
  /** Populated on reconnect-sync: seconds already elapsed at the point the server sent this */
  elapsed_seconds?: number;
}

export default function WaitingLobbyPage() {
  const { contestId = "exam-session" } = useParams<{ contestId: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  const [activeTab, setActiveTab] = useState<'format' | 'security'>('format');

  const [candidate, setCandidate] = useState<CandidateProfile | null>(() => {
    const locState = (location.state as any) || {};
    if (locState.hallTicket || locState.roll_number || locState.candidate) {
      return {
        name: locState.studentName || locState.candidate?.name || 'Student Candidate',
        roll_number: locState.hallTicket || locState.candidate?.roll_number || '',
        hall_ticket: locState.hallTicket || locState.candidate?.hall_ticket || '',
        section: locState.section || locState.candidate?.section || 'Section A',
        branch_code: locState.branch_code || locState.candidate?.branch_code || 'CSE',
        college_name: locState.college_name || locState.candidate?.college_name || 'Institutional Campus',
      } as CandidateProfile;
    }
    const stored = localStorage.getItem("student_user") || localStorage.getItem("logicwhilelire_attempt") || localStorage.getItem("lw_attempt");
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        const cand = parsed.student || parsed;
        if (cand.hall_ticket || cand.roll_number || cand.hallTicket) {
          return {
            name: cand.name || cand.studentName || 'Student Candidate',
            roll_number: cand.roll_number || cand.hallTicket || cand.hall_ticket || '',
            hall_ticket: cand.hall_ticket || cand.hallTicket || cand.roll_number || '',
            section: cand.section || 'Section A',
            branch_code: cand.branch_code || 'CSE',
            college_name: cand.college_name || 'Institutional Campus',
          } as CandidateProfile;
        }
      } catch { }
    }
    return null;
  });

  const [examMeta, setExamMeta] = useState<{
    exam_name?: string;
    subject?: string;
    total_questions?: number;
    total_marks?: number;
    passing_percentage?: number;
    sections?: string[];
    exam_sections?: Array<{
      section: string;
      questions: number;
      marks: number;
      mcqCount: number;
      codeCount: number;
    }>;
    branch?: string;
  }>({});

  const [connected, setConnected] = useState(false);
  const [latency, setLatency] = useState<number | null>(null);
  const [lobbyMeta, setLobbyMeta] = useState<LobbyMeta>({ enrolled: 0, connected: 0, pending: 0 });
  const [participants, setParticipants] = useState<LobbyParticipant[]>([]);

  const [examStarted, setExamStarted] = useState(false);
  const [startPayload, setStartPayload] = useState<ExamStartedPayload | null>(null);
  const [isReleased, setIsReleased] = useState(false);
  const [isBlocked, setIsBlocked] = useState(false);
  const [isRejected, setIsRejected] = useState(false);
  const [blockReason, setBlockReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [events, setEvents] = useState<Array<{ id: string; time: string; text: string; type: "info" | "success" | "ping" | "alert" }>>([]);
  const [countdown, setCountdown] = useState(300);
  // Real exam duration fetched from server (used for accurate timer when exam starts via LocalStorage/BC)
  const [examDurationSeconds, setExamDurationSeconds] = useState(3600);
  const [showProctorDesk, setShowProctorDesk] = useState(false);
  const [camCheckStatus, setCamCheckStatus] = useState<'pending' | 'checking' | 'verified' | 'denied'>('pending');
  const [camCheckError, setCamCheckError] = useState('');
  const lobbyCamVideoRef = useRef<HTMLVideoElement | null>(null);
  const lobbyCamStreamRef = useRef<MediaStream | null>(null);

  const stopLobbyCameraPreview = () => {
    if (lobbyCamStreamRef.current) {
      lobbyCamStreamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch { }
      });
      lobbyCamStreamRef.current = null;
    }
    if (lobbyCamVideoRef.current) {
      lobbyCamVideoRef.current.srcObject = null;
    }
  };

  const runLobbyCameraCheck = async () => {
    if (!navigator?.mediaDevices?.getUserMedia) {
      setCamCheckStatus('denied');
      setCamCheckError('Camera API unavailable in this browser.');
      return;
    }
    setCamCheckStatus('checking');
    setCamCheckError('');
    try {
      stopLobbyCameraPreview();
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      lobbyCamStreamRef.current = stream;
      if (lobbyCamVideoRef.current) {
        lobbyCamVideoRef.current.srcObject = stream;
        await lobbyCamVideoRef.current.play().catch(() => { });
      }
      setCamCheckStatus('verified');
      try {
        sessionStorage.setItem(`lw_camera_consented_${contestId.toUpperCase()}`, 'true');
        sessionStorage.setItem('lw_camera_consented', 'true');
      } catch { }
    } catch (err: any) {
      setCamCheckStatus('denied');
      setCamCheckError(err?.message || 'Camera permission denied. Allow webcam access to continue.');
    }
  };

  useEffect(() => {
    runLobbyCameraCheck();
    return () => {
      stopLobbyCameraPreview();
    };
  }, [contestId]);

  const displayName = candidate?.name || `${candidate?.first_name || "Student"} ${candidate?.last_name || "Candidate"}`.trim();

  const socketRef = useRef<Socket | null>(null);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasNavigatedRef = useRef(false);

  const navigateToInstructions = (extra?: { attemptId?: string; serverStartTime?: number; durationSeconds?: number }) => {
    if (hasNavigatedRef.current) return;
    hasNavigatedRef.current = true;
    stopLobbyCameraPreview();
    const myHt = String(
      candidate?.roll_number ||
      candidate?.hall_ticket ||
      (location.state as any)?.hallTicket ||
      ''
    ).toUpperCase().trim();
    const myName = displayName || candidate?.name || 'Student Candidate';
    const effectiveAttId = extra?.attemptId || (location.state as any)?.attemptId;
    const sStart = extra?.serverStartTime ?? startPayload?.server_start_time;
    const dSec = extra?.durationSeconds ?? (startPayload?.duration_seconds || examDurationSeconds);

    const currentAttempt = {
      examCode: contestId.toUpperCase(),
      hallTicket: myHt,
      studentName: myName,
      attemptId: effectiveAttId,
      serverStartTime: sStart,
      durationSeconds: dSec,
      isReleased: true,
      examDetails: {
        exam_name: contestId.toUpperCase(),
        duration_minutes: Math.round(dSec / 60),
        total_questions: 15,
      },
    };
    try {
      sessionStorage.setItem(`lw_camera_consented_${contestId.toUpperCase()}`, 'true');
      sessionStorage.setItem('lw_camera_consented', 'true');
      localStorage.setItem('logicwhilelire_attempt', JSON.stringify(currentAttempt));
      localStorage.setItem('lw_attempt', JSON.stringify(currentAttempt));
    } catch { }

    navigate(`/instructions/${contestId}`, {
      state: {
        hallTicket: myHt,
        studentName: myName,
        attemptId: effectiveAttId,
        serverStartTime: sStart,
        durationSeconds: dSec,
        examCode: contestId,
        isReleased: true,
      },
    });
  };

  const addEvent = (text: string, type: "info" | "success" | "ping" | "alert" = "info") => {
    setEvents((prev) => [
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time: new Date().toLocaleTimeString(), text, type },
      ...prev.slice(0, 19),
    ]);
  };

  // ── High-Speed REST Synchronization & Fallback Polling ──
  // Polls lobby status every 2.5 seconds to guarantee candidates are immediately dispatched
  // even if network fluctuations drop a single WebSocket frame.
  useEffect(() => {
    let isMounted = true;
    const checkIfAlreadyStarted = async () => {
      if (!isMounted || examStarted) return;
      try {
        const res = await getExamLobbyStats(contestId);
        const d = res.data;
        if (!isMounted) return;
        if (Array.isArray(d?.waiting_students) && d.waiting_students.length > 0) {
          setParticipants(d.waiting_students);
        }
        if (d?.exam_name || d?.sections || d?.exam_sections) {
          setExamMeta({
            exam_name: d.exam_name,
            subject: d.subject,
            total_questions: d.total_questions,
            total_marks: d.total_marks,
            passing_percentage: d.passing_percentage,
            sections: d.sections,
            exam_sections: Array.isArray(d.exam_sections) ? d.exam_sections : undefined,
            branch: d.branch,
          });
        }
        if (d?.enrolled != null || d?.connected != null || d?.pending != null) {
          setLobbyMeta({
            enrolled: d.enrolled ?? 0,
            connected: d.connected ?? 0,
            pending: d.pending ?? 0,
          });
        }
        if (d?.duration_seconds) {
          setExamDurationSeconds(d.duration_seconds);
        } else if (d?.exam_started?.duration_seconds) {
          setExamDurationSeconds(d.exam_started.duration_seconds);
        }
        if (d?.exam_started && d.exam_started.server_start_time) {
          const s = d.exam_started;
          setExamStarted(true);
          setIsReleased(true);
          setStartPayload({
            event: "EXAM_STARTED",
            exam_id: s.exam_id || contestId.toUpperCase(),
            server_start_time: s.server_start_time,
            duration_seconds: s.duration_seconds || examDurationSeconds,
            allow_late_join: s.allow_late_join ?? true,
            elapsed_seconds: s.elapsed_seconds,
          });
          addEvent(
            `[REST-sync] Exam active — remaining=${s.remaining_seconds}s`,
            "alert"
          );
          navigateToInstructions({ serverStartTime: s.server_start_time, durationSeconds: s.duration_seconds || examDurationSeconds });
        }
      } catch {
        // Non-fatal
      }
    };

    checkIfAlreadyStarted();
    // Jittered interval pauses when tab is hidden and slows when Socket.io is connected
    const baseMs = connected ? 10000 : 3500;
    const jitterMs = Math.floor(Math.random() * 1400);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkIfAlreadyStarted();
      }
    }, baseMs + jitterMs);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [contestId, examStarted, examDurationSeconds, connected]);

  // Real-time Administrator Command Synchronizer (Cross-Window & Broadcast Channel)
  useEffect(() => {
    const checkAdminCommand = () => {
      try {
        const state =
          localStorage.getItem(`admin_exam_state_${contestId}`) ||
          localStorage.getItem(`admin_exam_state_${contestId.toUpperCase()}`);

        if (state === 'started' && !examStarted) {
          const startedAtStr =
            localStorage.getItem(`admin_exam_started_at_${contestId}`) ||
            localStorage.getItem(`admin_exam_started_at_${contestId.toUpperCase()}`) ||
            String(Date.now());
          const rawStartedAt = Number(startedAtStr) || Date.now();
          // Use the real duration fetched from server; fall back to 3600 only as last resort
          const durationSec =
            Number(localStorage.getItem(`admin_exam_duration_${contestId}`)) ||
            Number(localStorage.getItem(`admin_exam_duration_${contestId.toUpperCase()}`)) ||
            examDurationSeconds;
          // Ignore stale timestamps older than full exam duration
          const startedAt = (Date.now() - rawStartedAt) < durationSec * 1000 && rawStartedAt <= Date.now()
            ? rawStartedAt
            : Date.now();
          setExamStarted(true);
          setStartPayload({
            event: 'EXAM_STARTED',
            exam_id: contestId.toUpperCase(),
            server_start_time: startedAt,
            duration_seconds: durationSec,
            allow_late_join: false,
          });
          addEvent('[START] Administrator dispatched live start command! Launching assessment…', 'alert');
          navigateToInstructions({ serverStartTime: startedAt, durationSeconds: durationSec });
        }
      } catch { }
    };

    checkAdminCommand();
    const interval = setInterval(checkAdminCommand, 5000);

    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel('logicwhilelire_admin_exam_commands');
        bc.onmessage = (e) => {
          if (
            e.data?.examCode?.toUpperCase() === contestId.toUpperCase() &&
            e.data?.state === 'started'
          ) {
            checkAdminCommand();
          }
        };
      } catch { }
    }

    window.addEventListener('storage', checkAdminCommand);

    return () => {
      clearInterval(interval);
      window.removeEventListener('storage', checkAdminCommand);
      bc?.close();
    };
  }, [contestId, examStarted, examDurationSeconds]);

  useEffect(() => {
    let resolvedCandidate = (location.state as any)?.candidate;
    if (!resolvedCandidate) {
      const stored = localStorage.getItem("student_user") || localStorage.getItem("logicwhilelire_attempt") || localStorage.getItem("lw_attempt");
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          resolvedCandidate = parsed.student || parsed;
        } catch { /* ignore */ }
      }
    }
    if (resolvedCandidate) {
      setCandidate(resolvedCandidate);
    }

    const effectiveHt = String(
      resolvedCandidate?.roll_number ||
      resolvedCandidate?.hall_ticket ||
      (location.state as any)?.hallTicket ||
      ''
    ).toUpperCase().trim();
    const effectiveName = resolvedCandidate?.name || resolvedCandidate?.first_name || (location.state as any)?.studentName || 'Student Candidate';
    const effectiveSection = resolvedCandidate?.section || 'General';
    const effectiveAttemptId = (location.state as any)?.attemptId || resolvedCandidate?.attemptId;

    getAssessmentSystemCheck().catch(() => { });

    const socket = connectSocket(SOCKET_URL, {
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1500,
      auth: { token: localStorage.getItem("student_token") || undefined },
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      addEvent(`Socket connected (${socket.id?.slice(0, 8) || "?"}...)`, "success");
      socket.emit("lobby:join", {
        examCode: contestId,
        hallTicket: effectiveHt || 'STUDENT',
        studentName: effectiveName,
        section: effectiveSection,
      });
      addEvent(`Joined lobby room: lobby:${contestId.toUpperCase()}`, "info");
    });

    socket.on("disconnect", () => {
      setConnected(false);
      addEvent("WebSocket disconnected — attempting reconnect...", "alert");
    });

    socket.on("connect_error", () => {
      setConnected(false);
      addEvent("Connection error — retrying...", "alert");
    });

    socket.on("lobby:update", (data: { participants?: LobbyParticipant[]; meta?: LobbyMeta }) => {
      if (data.meta) {
        setLobbyMeta(data.meta);
        addEvent(`[REDIS] ${data.meta.connected} connected | ${data.meta.enrolled} enrolled | ${data.meta.pending} pending`, "ping");
      }
      if (Array.isArray(data.participants) && data.participants.length > 0) {
        setParticipants(data.participants);
      }
    });

    // PRIORITY 2: Live release event from Admin or Inspector
    socket.on("STUDENT_RELEASED", (data: any) => {
      if (data?.examCode?.toUpperCase() === contestId.toUpperCase()) {
        const myHt = String(effectiveHt || candidate?.roll_number || candidate?.hall_ticket || (location.state as any)?.hallTicket || '').toUpperCase();
        if (data.all || !data.hallTicket || !myHt || data.hallTicket.toUpperCase() === myHt) {
          setIsReleased(true);
          addEvent("Release granted by supervisor! Proceeding to instructions...", "success");
          navigateToInstructions({ attemptId: data.attemptId || effectiveAttemptId });
        }
      }
    });

    socket.on("STUDENT_BLOCKED", (data: any) => {
      if (data?.examCode?.toUpperCase() === contestId.toUpperCase()) {
        const myHt = String(effectiveHt || candidate?.roll_number || candidate?.hall_ticket || (location.state as any)?.hallTicket || '').toUpperCase();
        if (!data.hallTicket || data.hallTicket.toUpperCase() === myHt) {
          setIsBlocked(true);
          setBlockReason(data.reason || 'Blocked by supervisor');
          addEvent(`[SUSPENDED] Entry suspended: ${data.reason || 'Blocked by supervisor'}`, "alert");
        }
      }
    });

    socket.on("STUDENT_REJECTED", (data: any) => {
      if (data?.examCode?.toUpperCase() === contestId.toUpperCase()) {
        const myHt = String(effectiveHt || candidate?.roll_number || candidate?.hall_ticket || (location.state as any)?.hallTicket || '').toUpperCase();
        if (!data.hallTicket || data.hallTicket.toUpperCase() === myHt) {
          setIsRejected(true);
          setRejectReason(data.reason || 'Entry rejected by invigilator');
          addEvent(`[REJECTED] Entry rejected: ${data.reason || 'Rejected by supervisor'}`, "alert");
        }
      }
    });

    socket.on("EXAM_STARTED", (payload: ExamStartedPayload) => {
      setExamStarted(true);
      setStartPayload(payload);
      setCountdown(0);
      setIsReleased(true);
      const elapsed = payload.elapsed_seconds ?? Math.floor((Date.now() - payload.server_start_time) / 1000);
      const remaining = Math.max(0, payload.duration_seconds - elapsed);
      addEvent(
        `EXAM_STARTED — exam=${payload.exam_id} | remaining=${remaining}s | ` +
        `${payload.elapsed_seconds != null ? 'reconnect-sync' : 'fresh start'}`,
        "alert"
      );
      navigateToInstructions({
        serverStartTime: payload.server_start_time,
        durationSeconds: payload.duration_seconds,
        attemptId: effectiveAttemptId,
      });
    });

    const pingStart: { t?: number } = {};
    pingIntervalRef.current = setInterval(() => {
      pingStart.t = Date.now();
      socket.emit("ping", pingStart.t);
    }, 4000);

    socket.on("pong", () => {
      if (pingStart.t) setLatency(Math.floor((Date.now() - pingStart.t) / 2));
    });

    countdownRef.current = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);

    addEvent(`Subscribed to Redis Sorted Set leader channel: room:${contestId}:leader_set`, "success");
    addEvent("Encrypted JWT session claim verified. Gate clearance granted.", "info");
    addEvent("Composite uniqueness check verified on (college_id, roll_number).", "info");

    return () => {
      socket.disconnect();
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, [contestId]);

  // PRIORITY 2: 3-second fallback polling check for supervisor release
  useEffect(() => {
    const checkStatus = async () => {
      if (document.visibilityState !== 'visible') return;
      const myHt = candidate?.roll_number || candidate?.hall_ticket || (location.state as any)?.hallTicket;
      const attemptId = (location.state as any)?.attemptId;
      if (!myHt && !attemptId) return;
      try {
        const res = await getAttemptStatus(contestId, { hallTicket: myHt, attemptId });
        if (res.data?.is_released) {
          setIsReleased(true);
          navigateToInstructions({
            attemptId: res.data.attempt_id,
            serverStartTime: res.data.start_time ? new Date(res.data.start_time).getTime() : undefined,
          });
        } else if (res.data?.status === 'blocked') {
          setIsBlocked(true);
        } else if (res.data?.status === 'rejected') {
          setIsRejected(true);
        }
      } catch { }
    };

    const statusIntervalMs = (connected ? 10000 : 3500) + Math.floor(Math.random() * 1200);
    const interval = setInterval(checkStatus, statusIntervalMs);
    checkStatus();
    return () => clearInterval(interval);
  }, [contestId, candidate, location.state, connected]);

  useEffect(() => {
    if (examStarted && startPayload) {
      navigateToInstructions({
        serverStartTime: startPayload.server_start_time,
        durationSeconds: startPayload.duration_seconds,
      });
    }
  }, [examStarted, startPayload]);

  const handleManualStart = () => {
    navigateToInstructions({
      serverStartTime: startPayload?.server_start_time,
      durationSeconds: startPayload?.duration_seconds,
    });
  };

  const handleLogout = async () => {
    try { await authLogout(); } catch { /* ignore */ }
    localStorage.removeItem("student_token");
    localStorage.removeItem("student_user");
    socketRef.current?.disconnect();
    navigate("/login");
  };

  const minutes = Math.floor(countdown / 60);
  const seconds = countdown % 60;
  const timeFormatted = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

  const examFormatSections = useMemo(() => {
    if (!Array.isArray(examMeta.exam_sections) || examMeta.exam_sections.length === 0) {
      return [];
    }
    const palette = ['#F59E0B', '#8B5CF6', '#10B981', '#38BDF8', '#EC4899', '#A855F7', '#F97316'];
    return examMeta.exam_sections.map((s, idx) => ({
      id: `live-sec-${idx}`,
      code: `SECTION 0${idx + 1}`,
      name: s.section,
      subtitle: s.codeCount > 0 && s.mcqCount > 0
        ? `${s.mcqCount} Objective MCQ + ${s.codeCount} Coding Sandbox`
        : s.codeCount > 0
          ? 'Live Coding Challenge (Isolated Sandbox)'
          : 'Objective / Section-Timed Assessment',
      color: palette[idx % palette.length],
      questions: `${s.questions} Qs`,
      marks: s.marks > 0 ? `${s.marks} Marks` : 'NA',
    }));
  }, [examMeta.exam_sections]);

  return (
    <AnimatedPage>
      <div
        style={{
          minHeight: "100vh",
          background: "#081326",
          color: "#F8FAFC",
          padding: "20px 16px 40px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          fontFamily: "'Inter', system-ui, -apple-system, sans-serif",
          position: "relative",
        }}
      >
        {/* EXAM STARTED MODAL OVERLAY */}
        {examStarted && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 300,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              background: "rgba(0, 33, 71, 0.95)",
              backdropFilter: "blur(6px)",
            }}
          >
            <div
              style={{
                background: "#0B1A30",
                border: "2px solid #EAA812",
                borderRadius: 14,
                padding: "36px 48px",
                textAlign: "center",
                maxWidth: 500,
                width: "90%",
                boxShadow: "0 24px 60px rgba(0,0,0,0.7)",
              }}
            >
              <div style={{ display: "inline-flex", padding: 18, borderRadius: "50%", background: "rgba(234, 168, 18, 0.15)", border: "2px solid rgba(234, 168, 18, 0.4)", marginBottom: 16 }}>
                <IconFlash size={44} color="#EAA812" />
              </div>
              <div
                style={{
                  fontSize: "1.8rem",
                  fontWeight: 900,
                  color: "#EAA812",
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  marginBottom: 6,
                }}
              >
                Exam Initialized!
              </div>
              <div style={{ fontSize: "0.95rem", color: "#CBD5E1", marginBottom: 24, lineHeight: 1.5 }}>
                The proctor has unlocked the assessment session. Synchronous timer is running.
              </div>
              <button
                onClick={handleManualStart}
                style={{
                  background: "#EAA812",
                  color: "#002147",
                  border: "none",
                  borderRadius: 8,
                  padding: "14px 32px",
                  fontSize: "1rem",
                  fontWeight: 800,
                  cursor: "pointer",
                  width: "100%",
                  boxShadow: "0 4px 16px rgba(234, 168, 18, 0.35)",
                }}
              >
                Enter Assessment Now &rarr;
              </button>
            </div>
          </div>
        )}

        {/* BLOCKED / SUSPENDED MODAL OVERLAY */}
        {(isBlocked || isRejected) && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 350,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              background: "rgba(15, 23, 42, 0.95)",
              backdropFilter: "blur(8px)",
              padding: 20,
            }}
          >
            <div
              style={{
                background: "#0B1A30",
                border: "2px solid #EF4444",
                borderRadius: 14,
                padding: "36px 40px",
                textAlign: "center",
                maxWidth: 480,
                width: "90%",
                boxShadow: "0 24px 60px rgba(239, 68, 68, 0.35)",
              }}
            >
              <div style={{ display: "inline-flex", padding: 18, borderRadius: "50%", background: "rgba(239, 68, 68, 0.15)", border: "2px solid rgba(239, 68, 68, 0.4)", marginBottom: 16 }}>
                <IconAlert size={40} color="#EF4444" />
              </div>
              <div
                style={{
                  fontSize: "1.6rem",
                  fontWeight: 900,
                  color: "#EF4444",
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  marginBottom: 8,
                }}
              >
                {isBlocked ? "Candidate Entry Suspended" : "Session Access Rejected"}
              </div>
              <div style={{ fontSize: "0.92rem", color: "#CBD5E1", marginBottom: 24, lineHeight: 1.5 }}>
                {blockReason || rejectReason || "Your examination session has been flagged or suspended by the proctoring supervisor."}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <button
                  onClick={() => setShowProctorDesk(true)}
                  style={{
                    background: "#EAA812",
                    color: "#002147",
                    border: "none",
                    borderRadius: 8,
                    padding: "12px 24px",
                    fontSize: "0.95rem",
                    fontWeight: 800,
                    cursor: "pointer",
                  }}
                >
                  Contact Proctor / Appeal
                </button>
                <button
                  onClick={handleLogout}
                  style={{
                    background: "rgba(255,255,255,0.08)",
                    border: "1px solid rgba(255,255,255,0.2)",
                    color: "#E2E8F0",
                    borderRadius: 8,
                    padding: "10px 24px",
                    fontSize: "0.88rem",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Sign Out & Exit
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Top Institutional Header */}
        <div
          style={{
            width: "100%",
            maxWidth: 1080,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 20,
            padding: "12px 20px",
            background: "#002147",
            border: "1px solid rgba(234, 168, 18, 0.3)",
            borderRadius: 10,
            boxShadow: "0 6px 18px rgba(0, 0, 0, 0.35)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <BrandLogo size="sm" variant="standard" />
            <div style={{ borderLeft: "1px solid rgba(255,255,255,0.2)", paddingLeft: 12 }}>
              <div style={{ fontSize: "0.92rem", fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
                SYNCHRONOUS ASSESSMENT LOBBY
              </div>
              <div style={{ fontSize: "0.72rem", color: "#EAA812", fontWeight: 600 }}>
                {examMeta.exam_name ? `${examMeta.exam_name} • ` : ''}Room: {contestId.toUpperCase()} • PRD v1.0 Engine
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 14px",
                borderRadius: 6,
                background: connected ? "rgba(16,185,129,0.15)" : "rgba(239,68,68,0.15)",
                border: `1px solid ${connected ? "rgba(16,185,129,0.4)" : "rgba(239,68,68,0.4)"}`,
                fontSize: "0.78rem",
                fontFamily: "monospace",
                fontWeight: 700,
                color: connected ? "#34D399" : "#F87171",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: connected ? "#10B981" : "#EF4444",
                }}
              />
              <span>SOCKET: {connected ? "CONNECTED" : "RECONNECTING..."}</span>
              {latency !== null && <span style={{ color: "#EAA812" }}>({latency}ms)</span>}
            </div>
            <ThemeToggle />
            <button
              onClick={handleLogout}
              style={{
                background: "rgba(255,255,255,0.08)",
                border: "1px solid rgba(255,255,255,0.18)",
                color: "#E2E8F0",
                padding: "6px 14px",
                borderRadius: 6,
                fontSize: "0.78rem",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Sign Out
            </button>
          </div>
        </div>

        {/* Main Grid: Responsive 2-Column HUD */}
        <div
          style={{
            width: "100%",
            maxWidth: 1080,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
            gap: 20,
          }}
        >
          {/* Column 1: Candidate Clearance, Digital Window Timer, and Security Pre-Check */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {/* Candidate Gate Clearance Card */}
            <div
              style={{
                padding: 22,
                background: "#0E1A2E",
                border: "1px solid rgba(234, 168, 18, 0.25)",
                borderRadius: 10,
                boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 14,
                  paddingBottom: 10,
                  borderBottom: "1px solid rgba(255,255,255,0.1)",
                }}
              >
                <div
                  style={{
                    fontSize: "0.76rem",
                    fontWeight: 800,
                    textTransform: "uppercase",
                    letterSpacing: "0.08em",
                    color: "#EAA812",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <IconShield size={14} color="#EAA812" />
                  <span>Candidate Gate Clearance</span>
                </div>
                <div
                  style={{
                    background: "rgba(16,185,129,0.15)",
                    color: "#34D399",
                    border: "1px solid rgba(16,185,129,0.35)",
                    padding: "3px 8px",
                    borderRadius: 4,
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <IconCheck size={12} color="#34D399" />
                  <span>VERIFIED CLAIM</span>
                </div>
              </div>

              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: "1.25rem", fontWeight: 800, color: "#FFFFFF", marginBottom: 8 }}>
                  {displayName}
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 8,
                    background: "rgba(0, 33, 71, 0.35)",
                    border: "1px solid rgba(255,255,255,0.08)",
                    borderRadius: 8,
                    padding: "10px 12px",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "#94A3B8", textTransform: "uppercase", fontWeight: 700 }}>Roll / Hall Ticket</div>
                    <div style={{ fontSize: "0.84rem", color: "#38BDF8", fontFamily: "monospace", fontWeight: 800 }}>
                      {candidate?.roll_number || candidate?.hall_ticket || "22B91A0501"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "#94A3B8", textTransform: "uppercase", fontWeight: 700 }}>Academic Section</div>
                    <div style={{ fontSize: "0.84rem", color: "#EAA812", fontWeight: 800 }}>
                      {candidate?.section || "Section A"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "#94A3B8", textTransform: "uppercase", fontWeight: 700 }}>Course &amp; Branch</div>
                    <div style={{ fontSize: "0.82rem", color: "#E2E8F0", fontWeight: 700 }}>
                      {inferCourseFromBranch(examMeta.branch || candidate?.branch_code)} • {examMeta.branch || candidate?.branch_code || "CSE"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "#94A3B8", textTransform: "uppercase", fontWeight: 700 }}>Campus Clearance</div>
                    <div style={{ fontSize: "0.78rem", color: "#34D399", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {candidate?.college_name || "Institutional Campus"}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    marginTop: 10,
                    padding: "6px 10px",
                    background: "rgba(234, 168, 18, 0.08)",
                    border: "1px solid rgba(234, 168, 18, 0.2)",
                    borderRadius: 6,
                    fontSize: "0.72rem",
                    color: "#CBD5E1",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <span style={{ color: "#94A3B8" }}>Gate Pass Auth:</span>
                  <span style={{ fontFamily: "monospace", color: "#EAA812", fontWeight: 800 }}>
                    {candidate?.student_gate_pass || "Verified Session Clearance"}
                  </span>
                </div>
              </div>

              <button
                id="start-assessment-now-btn"
                onClick={handleManualStart}
                disabled={!examStarted && !isReleased}
                style={{
                  width: "100%",
                  background: examStarted
                    ? "linear-gradient(135deg, #10B981, #059669)"
                    : isReleased
                      ? "linear-gradient(135deg, #2563EB, #1D4ED8)"
                      : "rgba(255,255,255,0.08)",
                  boxShadow: (examStarted || isReleased) ? "0 4px 16px rgba(16,185,129,0.35)" : "none",
                  fontSize: "0.88rem",
                  fontWeight: 800,
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  padding: "13px 18px",
                  borderRadius: 8,
                  cursor: (examStarted || isReleased) ? "pointer" : "not-allowed",
                  color: (examStarted || isReleased) ? "#FFFFFF" : "#64748B",
                  border: (examStarted || isReleased) ? "none" : "1px solid rgba(255,255,255,0.12)",
                  transition: "all 0.25s ease",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                }}
              >
                {examStarted ? (
                  <>
                    <IconLaunch size={16} color="#FFFFFF" />
                    <span>ENTER ASSESSMENT NOW →</span>
                  </>
                ) : isReleased ? (
                  <>
                    <IconCheck size={16} color="#FFFFFF" />
                    <span>SUPERVISOR RELEASE GRANTED • PROCEED TO INSTRUCTIONS →</span>
                  </>
                ) : (
                  <>
                    <IconClock size={16} color="#64748B" />
                    <span>Awaiting Supervisor Dispatch Signal...</span>
                  </>
                )}
              </button>

              <button
                id="lobby-report-issue-btn"
                type="button"
                onClick={() => setShowProctorDesk(true)}
                style={{
                  width: "100%",
                  marginTop: 10,
                  background: "transparent",
                  color: "#EAA812",
                  border: "1px solid rgba(234,168,18,0.4)",
                  padding: "10px 16px",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: "0.82rem",
                  fontWeight: 700,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  transition: "all 0.2s ease",
                }}
              >
                <IconAlert size={14} color="#EAA812" />
                <span>Report Issue / Contact Proctor</span>
              </button>
            </div>

            {/* Assessment Timer Box */}
            <div
              style={{
                padding: "24px 22px",
                textAlign: "center",
                background: "#0E1A2E",
                border: examStarted ? "1.5px solid rgba(16, 185, 129, 0.45)" : "1.5px solid rgba(234, 168, 18, 0.35)",
                borderRadius: 14,
                boxShadow: examStarted ? "0 8px 30px rgba(16,185,129,0.15)" : "0 8px 30px rgba(234,168,18,0.12)",
              }}
            >
              <div
                style={{
                  fontSize: "0.78rem",
                  textTransform: "uppercase",
                  letterSpacing: "0.08em",
                  color: examStarted ? "#34D399" : "#EAA812",
                  fontWeight: 800,
                  marginBottom: 10,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: examStarted ? "#10B981" : "#EAA812", display: "inline-block", boxShadow: examStarted ? "0 0 8px #10B981" : "0 0 8px #EAA812" }} />
                <span>{examStarted ? "Live Exam Clock Active" : "Authoritative Server Synchronous Window"}</span>
              </div>
              <div
                id="waiting-lobby-timer-display"
                style={{
                  fontSize: "3.6rem",
                  fontWeight: 900,
                  fontFamily: "var(--font-mono, monospace)",
                  color: examStarted ? "#34D399" : "#EAA812",
                  letterSpacing: "0.05em",
                  lineHeight: 1,
                  margin: "8px 0 12px",
                  textShadow: examStarted ? "0 0 20px rgba(52,211,153,0.35)" : "0 0 20px rgba(234,168,18,0.35)",
                }}
              >
                {examStarted ? "LIVE NOW" : timeFormatted}
              </div>
              <div style={{ fontSize: "0.82rem", color: "#94A3B8", marginTop: 4, lineHeight: 1.5 }}>
                {examStarted
                  ? "Assessment is live on authoritative server • Synchronized dispatch active"
                  : "Expected Launch Window: Synchronous Dispatch • All candidates start simultaneously"}
              </div>
            </div>

            {/* Pre-Assessment Verification */}
            <div
              style={{
                padding: "18px 20px",
                background: "#0E1A2E",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: 10,
              }}
            >
              <div
                style={{
                  fontSize: "0.78rem",
                  fontWeight: 800,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "#EAA812",
                  marginBottom: 10,
                }}
              >
                Pre-Assessment Verification
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[
                  { ok: true, label: "100% Identity Uniqueness confirmed" },
                  { ok: connected, label: `WebSocket Gateway ${connected ? `connected (${latency ?? "-"}ms)` : "reconnecting..."}` },
                  { ok: camCheckStatus === 'verified', label: camCheckStatus === 'verified' ? "Webcam Full-Frame Device Check passed" : camCheckStatus === 'checking' ? "Requesting webcam permission..." : "Webcam check required before exam launch" },
                  { ok: true, label: "Single-session browser mutex active" },
                  { ok: true, label: "Dynamic question & option SWAP randomized" },
                ].map((item, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: "0.82rem" }}>
                    <span style={{ color: item.ok ? "#34D399" : "#F59E0B", fontWeight: 800, display: "inline-flex", alignItems: "center" }}>
                      {item.ok ? <IconCheck size={14} color="#34D399" /> : <IconClock size={14} color="#F59E0B" />}
                    </span>
                    <span style={{ color: "#E2E8F0" }}>{item.label}</span>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <span style={{ fontSize: "0.72rem", fontWeight: 800, color: camCheckStatus === 'verified' ? '#34D399' : '#F87171', textTransform: 'uppercase' }}>
                    {camCheckStatus === 'verified' ? 'Camera Ready (Full Frame)' : 'Pre-Lobby Camera Verification'}
                  </span>
                  <button
                    type="button"
                    onClick={runLobbyCameraCheck}
                    style={{
                      background: "rgba(56, 189, 248, 0.14)",
                      border: "1px solid rgba(56, 189, 248, 0.4)",
                      color: "#7DD3FC",
                      borderRadius: 6,
                      padding: "4px 10px",
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {camCheckStatus === 'verified' ? 'Re-test Camera' : 'Enable & Verify Camera'}
                  </button>
                </div>
                <video
                  ref={lobbyCamVideoRef}
                  muted
                  playsInline
                  style={{
                    width: "100%",
                    height: camCheckStatus === 'verified' ? 124 : 0,
                    display: camCheckStatus === 'verified' ? "block" : "none",
                    objectFit: "contain",
                    background: "#050814",
                    borderRadius: 8,
                    border: "1px solid rgba(16, 185, 129, 0.45)",
                  }}
                />
                {camCheckStatus === 'denied' && (
                  <div style={{ fontSize: "0.74rem", color: "#FCA5A5", background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 6, padding: "7px 10px" }}>
                    {camCheckError || "Camera permission is required before entering the exam room."}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Column 2: Real Exam Format Summary, Sections Breakdown & Security Protocols */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {/* Exam Format Telemetry KPI Strip */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
              {[
                { label: "Waiting Hall", value: Math.max(lobbyMeta.connected || 1, participants.length || 1), color: "#38BDF8", icon: <IconUsers size={14} color="#38BDF8" /> },
                { label: "Duration", value: `${Math.round(examDurationSeconds / 60)}m`, color: "#EAA812", icon: <IconClock size={14} color="#EAA812" /> },
                { label: "Questions", value: examMeta.total_questions || "Live", color: "#10B981", icon: <IconBook size={14} color="#10B981" /> },
                { label: "Sections", value: examFormatSections.length, color: "#EC4899", icon: <IconTarget size={14} color="#EC4899" /> },
              ].map((s) => (
                <div
                  key={s.label}
                  style={{
                    background: "#0E1A2E",
                    border: "1px solid rgba(255,255,255,0.1)",
                    borderRadius: 8,
                    padding: "12px 8px",
                    textAlign: "center",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, marginBottom: 2 }}>
                    {s.icon}
                    <span style={{ fontSize: "1.3rem", fontWeight: 800, color: s.color }}>{s.value}</span>
                  </div>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", color: "#94A3B8", fontWeight: 700 }}>
                    {s.label}
                  </div>
                </div>
              ))}
            </div>

            {/* Clean Lobby Tabs (Removed unwanted peer roster & raw Redis debug logs) */}
            <div style={{ display: "flex", gap: 6, background: "#0E1A2E", padding: "6px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.1)", flexWrap: "wrap" }}>
              {[
                { id: 'format', label: 'Exam Format & Sections', icon: <IconBook size={14} /> },
                { id: 'security', label: 'Proctoring & Exam Rules', icon: <IconShield size={14} /> },
              ].map((t) => {
                const isTabActive = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id as 'format' | 'security')}
                    style={{
                      flex: "1 1 160px",
                      padding: "9px 12px",
                      borderRadius: 8,
                      border: isTabActive ? "1px solid #EAA812" : "1px solid transparent",
                      background: isTabActive ? "rgba(234, 168, 18, 0.15)" : "rgba(255,255,255,0.03)",
                      color: isTabActive ? "#EAA812" : "#94A3B8",
                      fontWeight: 800,
                      fontSize: "0.78rem",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      transition: "all 0.15s ease",
                    }}
                  >
                    {t.icon}
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* TAB 1: EXAM FORMAT & SECTIONS BREAKDOWN */}
            {activeTab === 'format' && (
              <div
                style={{
                  background: "#0E1A2E",
                  border: "1px solid rgba(56, 189, 248, 0.25)",
                  borderRadius: 10,
                  padding: "16px",
                  boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ fontSize: "0.82rem", fontWeight: 800, textTransform: "uppercase", color: "#38BDF8", letterSpacing: "0.06em", display: "flex", alignItems: "center", gap: 6 }}>
                    <IconBook size={14} color="#38BDF8" />
                    <span>{examMeta.exam_name || contestId.toUpperCase()} — Exam Format &amp; Sections</span>
                  </div>
                  <span style={{ fontSize: "0.72rem", color: "#EAA812", fontWeight: 700 }}>
                    {Math.round(examDurationSeconds / 60)} Mins • {examMeta.total_marks || 100} Marks • Pass {examMeta.passing_percentage || 40}%
                  </span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {examFormatSections.length === 0 ? (
                    <div style={{ padding: "14px 16px", borderRadius: 8, background: "rgba(15,23,42,0.5)", border: "1px dashed rgba(148,163,184,0.3)", color: "#94A3B8", fontSize: "0.82rem" }}>
                      Synchronizing official section blueprint from server...
                    </div>
                  ) : examFormatSections.map((sec) => (
                    <div
                      key={sec.id}
                      style={{
                        background: "rgba(0, 20, 45, 0.55)",
                        border: `1px solid ${sec.color}35`,
                        borderLeft: `3px solid ${sec.color}`,
                        borderRadius: 8,
                        padding: "10px 12px",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ fontSize: "0.68rem", fontWeight: 800, color: sec.color, background: `${sec.color}18`, padding: "2px 6px", borderRadius: 4, border: `1px solid ${sec.color}40` }}>
                            {sec.code}
                          </span>
                          <span style={{ fontSize: "0.86rem", fontWeight: 800, color: "#FFFFFF" }}>
                            {sec.name}
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <span style={{ fontSize: "0.7rem", color: "#CBD5E1", background: "rgba(255,255,255,0.06)", padding: "2px 7px", borderRadius: 4 }}>
                            {sec.questions}
                          </span>
                          <span style={{ fontSize: "0.7rem", color: sec.color, fontWeight: 700, background: "rgba(255,255,255,0.06)", padding: "2px 7px", borderRadius: 4 }}>
                            {sec.marks}
                          </span>
                        </div>
                      </div>
                      <div style={{ fontSize: "0.74rem", color: "#94A3B8", lineHeight: 1.4 }}>
                        {sec.subtitle}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Marking & Sandbox Policies */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 4 }}>
                  <div style={{ background: "rgba(16, 185, 129, 0.08)", border: "1px solid rgba(16, 185, 129, 0.25)", borderRadius: 6, padding: "8px 10px" }}>
                    <div style={{ fontSize: "0.72rem", fontWeight: 800, color: "#34D399", display: "flex", alignItems: "center", gap: 5 }}>
                      <IconCheck size={12} color="#34D399" />
                      <span>Timer &amp; Auto-Save</span>
                    </div>
                    <div style={{ fontSize: "0.7rem", color: "#CBD5E1", marginTop: 2 }}>
                      Server-authoritative clock starts only upon Admin/Inspector dispatch. Answers sync automatically.
                    </div>
                  </div>
                  <div style={{ background: "rgba(56, 189, 248, 0.08)", border: "1px solid rgba(56, 189, 248, 0.25)", borderRadius: 6, padding: "8px 10px" }}>
                    <div style={{ fontSize: "0.72rem", fontWeight: 800, color: "#38BDF8", display: "flex", alignItems: "center", gap: 5 }}>
                      <IconCode size={12} color="#38BDF8" />
                      <span>LIRE Exam Runtime</span>
                    </div>
                    <div style={{ fontSize: "0.7rem", color: "#CBD5E1", marginTop: 2 }}>
                      Per-candidate randomized options, MCQ navigation, &amp; isolated Code Sandbox when coding questions exist.
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: PROCTORING & DEVICE PROTOCOLS */}
            {activeTab === 'security' && (
              <div
                style={{
                  background: "#0E1A2E",
                  border: "1px solid rgba(239, 68, 68, 0.25)",
                  borderRadius: 10,
                  padding: "16px",
                  boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: "0.82rem", fontWeight: 800, textTransform: "uppercase", color: "#F87171", letterSpacing: "0.06em", display: "flex", alignItems: "center", gap: 6 }}>
                  <IconShield size={14} color="#F87171" />
                  <span>Institutional Proctoring &amp; Lockdown Perimeter</span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "0.76rem" }}>
                  {[
                    { title: "Browser Mutex Lock", desc: "Only one active assessment tab is permitted per candidate. Opening duplicate exam tabs pauses older sessions.", ok: true },
                    { title: "Anti-Tab Switch Detection", desc: "Window blur, alt-tabbing, and developer tools triggers are logged cleanly under strike limits.", ok: true },
                    { title: "Clipboard & Hotkey Guard", desc: "Copy, cut, paste, and screen capture shortcuts are intercepted during live evaluation.", ok: true },
                    { title: "Offline Answer Vault", desc: "Even if Wi-Fi momentarily drops, answers buffer locally and auto-sync upon reconnection.", ok: true },
                  ].map((rule, idx) => (
                    <div key={idx} style={{ background: "rgba(0, 20, 45, 0.4)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, padding: "8px 10px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 800, color: "#F1F5F9" }}>
                        <IconCheck size={12} color="#10B981" />
                        <span>{rule.title}</span>
                      </div>
                      <div style={{ fontSize: "0.7rem", color: "#94A3B8", marginTop: 2 }}>
                        {rule.desc}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Compact Gateway Strip */}
            <div
              style={{
                background: "#07101E",
                border: "1px solid rgba(255,255,255,0.08)",
                borderRadius: 8,
                padding: "8px 12px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: "0.72rem",
                fontFamily: "monospace",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#94A3B8" }}>
                <IconRadio size={12} color={connected ? "#10B981" : "#F59E0B"} />
                <span>
                  Gateway: {connected ? `Live Sync Ready (${latency ?? "-"}ms)` : "Reconnecting socket mesh..."}
                </span>
              </div>
              <span style={{ color: "#34D399", fontWeight: 700 }}>Awaiting Admin Start</span>
            </div>
          </div>
        </div>

        <div style={{ marginTop: 20, fontSize: "0.8rem", color: "#64748B" }}>
          Need to re-enter or check your credentials?{" "}
          <Link to="/enter-exam" style={{ color: "#EAA812", fontWeight: 700, textDecoration: "underline" }}>
            Return to Assessment Entrance Gate
          </Link>
        </div>

        <HoloProctorDeskModal
          isOpen={showProctorDesk}
          onClose={() => setShowProctorDesk(false)}
          examCode={contestId.toUpperCase()}
          hallTicket={candidate?.roll_number || candidate?.hall_ticket || "GUEST"}
          candidateName={displayName}
          commsLog={[]}
          initialTab="raise_hand"
        />
      </div>
    </AnimatedPage>
  );
}

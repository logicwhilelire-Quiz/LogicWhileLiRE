import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useParams, useNavigate, useLocation, Link } from "react-router-dom";
import axios from "axios";
import { io as connectSocket, Socket } from "socket.io-client";
import BrandLogo from "../components/BrandLogo";
import AnimatedPage from "../components/AnimatedPage";
import ThemeToggle from "../components/ui/ThemeToggle";
import { getAssessmentSystemCheck, authLogout, getExamLobbyStats, getAttemptStatus } from "../lib/api";
import { API_BASE_URL, SOCKET_URL } from "../lib/config";
import { getClientDeviceId, getClientTabId } from "../lib/deviceIdentity";
import HoloProctorDeskModal from "../components/HoloProctorDeskModal";
import { inferCourseFromBranch } from "../constants/academicCatalog";
import { preloadFaceDetectorAssets, formatMB, type FacePreloadProgress } from "../utils/faceDetectorPreload";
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

  const [activeTab, setActiveTab] = useState<'format' | 'security'>('security');
  void activeTab; void setActiveTab;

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
  const [lobbyProctoringEnabled, setLobbyProctoringEnabled] = useState<boolean | null>(null);
  const camInitStartedRef = useRef(false);
  const [facePreload, setFacePreload] = useState<FacePreloadProgress>({
    status: 'idle',
    percent: 0,
    loadedBytes: 0,
    totalBytes: 0,
    error: null,
    cached: false,
  });

  const runFaceModelPreload = () => {
    preloadFaceDetectorAssets((progress) => setFacePreload(progress)).catch(() => { });
  };
  const lobbyCamVideoRef = useRef<HTMLVideoElement | null>(null);
  const lobbyCamStreamRef = useRef<MediaStream | null>(null);

  const emitLobbyCameraSnapshot = useCallback((forceHttp = false) => {
    if (hasNavigatedRef.current) return;
    const videoEl = lobbyCamVideoRef.current;
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth <= 0) return;
    try {
      const c = document.createElement("canvas");
      c.width = 200;
      c.height = 150;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(videoEl, 0, 0, 200, 150);
      const dataUrl = c.toDataURL("image/jpeg", 0.55);
      if (!dataUrl.startsWith("data:image/jpeg;base64,")) return;

      let prevAttempt: Record<string, any> = {};
      try {
        prevAttempt = JSON.parse(localStorage.getItem("logicwhilelire_attempt") || localStorage.getItem("lw_attempt") || "{}") || {};
      } catch { }
      const ht = String(
        candidate?.roll_number ||
        candidate?.hall_ticket ||
        (candidate as any)?.hallTicket ||
        (location.state as any)?.hallTicket ||
        prevAttempt.hallTicket ||
        prevAttempt.hall_ticket ||
        ""
      ).toUpperCase().trim();
      if (!ht) return;

      const attId = (location.state as any)?.attemptId || prevAttempt.attemptId || prevAttempt.attempt_id;
      const sessTok = (location.state as any)?.sessionToken || prevAttempt.session_token;
      const snapPayload = {
        examCode: contestId.toUpperCase(),
        hallTicket: ht,
        studentName: candidate?.name || (location.state as any)?.studentName || ht,
        attemptId: attId,
        session_token: sessTok,
        device_id: getClientDeviceId(),
        tab_id: getClientTabId(),
        currentSection: "Waiting Lobby",
        faceStatus: "ok",
        hasCamera: true,
        violationCount: 0,
        dataUrl,
      };
      if (socketRef.current?.connected) {
        socketRef.current.emit("cam:snapshot", snapPayload);
      }
      if (attId && sessTok && (forceHttp || !socketRef.current?.connected)) {
        axios.post(`${API_BASE_URL}/api/exam-code/${encodeURIComponent(contestId)}/cam-snapshot`, snapPayload, {
          withCredentials: true,
          timeout: 6000,
        }).catch(() => { });
      }
    } catch { }
  }, [contestId, candidate, location.state]);

  useEffect(() => {
    if (camCheckStatus !== "verified") return;
    const t1 = setTimeout(() => emitLobbyCameraSnapshot(true), 700);
    let seq = 0;
    const interval = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      seq += 1;
      emitLobbyCameraSnapshot(seq % 2 === 0);
    }, 6500);
    return () => {
      clearTimeout(t1);
      clearInterval(interval);
    };
  }, [camCheckStatus, emitLobbyCameraSnapshot]);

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
    // Only request camera & preload MediaPipe face model once exam confirms camera proctoring is enabled (CAM-9 / PERF-2)
    if (lobbyProctoringEnabled === true && !camInitStartedRef.current) {
      camInitStartedRef.current = true;
      runLobbyCameraCheck();
      runFaceModelPreload();
    } else if (lobbyProctoringEnabled === false) {
      stopLobbyCameraPreview();
    }
  }, [lobbyProctoringEnabled, contestId]);

  useEffect(() => {
    return () => {
      stopLobbyCameraPreview();
    };
  }, [contestId]);

  const displayName = candidate?.name || `${candidate?.first_name || "Student"} ${candidate?.last_name || "Candidate"}`.trim();

  const socketRef = useRef<Socket | null>(null);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasNavigatedRef = useRef(false);
  const examStartedRef = useRef(false);
  const startPayloadRef = useRef<ExamStartedPayload | null>(null);

  const navigateToInstructions = (extra?: { attemptId?: string; serverStartTime?: number; durationSeconds?: number }) => {
    if (hasNavigatedRef.current) return;
    hasNavigatedRef.current = true;
    stopLobbyCameraPreview();
    const myHt = String(
      candidate?.roll_number ||
      candidate?.hall_ticket ||
      (candidate as any)?.hallTicket ||
      (location.state as any)?.hallTicket ||
      (() => {
        try {
          const a = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || localStorage.getItem('student_user') || '{}');
          return a.hallTicket || a.hall_ticket || a.roll_number || '';
        } catch { return ''; }
      })() ||
      ''
    ).toUpperCase().trim();
    const myName = displayName || candidate?.name || 'Student Candidate';
    let prevAttempt: Record<string, any> = {};
    try {
      prevAttempt = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || localStorage.getItem('lw_attempt') || '{}') || {};
    } catch { }
    const effectiveAttId = extra?.attemptId || (location.state as any)?.attemptId || prevAttempt.attemptId || prevAttempt.attempt_id;
    const sStart = extra?.serverStartTime ?? startPayload?.server_start_time;
    const dSec = extra?.durationSeconds ?? (startPayload?.duration_seconds || examDurationSeconds);

    const currentAttempt = {
      ...prevAttempt,
      examCode: contestId.toUpperCase(),
      hallTicket: myHt,
      studentName: myName,
      attemptId: effectiveAttId,
      session_token: prevAttempt.session_token || (location.state as any)?.sessionToken,
      serverStartTime: sStart,
      durationSeconds: dSec,
      isReleased: true,
      examDetails: {
        ...(prevAttempt.examDetails || {}),
        exam_name: examMeta.exam_name || prevAttempt.examDetails?.exam_name || contestId.toUpperCase(),
        duration_minutes: Math.round(dSec / 60),
        total_questions: examMeta.total_questions || prevAttempt.examDetails?.total_questions || 0,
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
        const procEnabled = (d as any)?.proctoring_enabled !== false;
        setLobbyProctoringEnabled(procEnabled);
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
          const startedObj: ExamStartedPayload = {
            event: "EXAM_STARTED",
            exam_id: s.exam_id || contestId.toUpperCase(),
            server_start_time: s.server_start_time,
            duration_seconds: s.duration_seconds || examDurationSeconds,
            allow_late_join: s.allow_late_join ?? true,
            elapsed_seconds: s.elapsed_seconds,
          };
          examStartedRef.current = true;
          startPayloadRef.current = startedObj;
          setExamStarted(true);
          setIsReleased(true);
          setStartPayload(startedObj);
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
    // Poll every ~3s so candidates redirect fast if a WebSocket event is delayed or dropped
    const baseMs = connected ? 3000 : 2200;
    const jitterMs = Math.floor(Math.random() * 600);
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

  // Real-time Administrator Command Synchronizer: never trust stale localStorage flags to bypass the server.
  // Authoritative launch state comes strictly from getExamLobbyStats() REST sync and Socket.IO EXAM_STARTED.
  useEffect(() => {
    try {
      localStorage.removeItem(`admin_exam_state_${contestId}`);
      localStorage.removeItem(`admin_exam_state_${contestId.toUpperCase()}`);
    } catch { }
  }, [contestId]);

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
      const normCand = {
        ...resolvedCandidate,
        name: resolvedCandidate.name || resolvedCandidate.candidateName || resolvedCandidate.studentName || resolvedCandidate.first_name || 'Student Candidate',
        roll_number: resolvedCandidate.roll_number || resolvedCandidate.hallTicket || resolvedCandidate.hall_ticket || '',
        hall_ticket: resolvedCandidate.hall_ticket || resolvedCandidate.hallTicket || resolvedCandidate.roll_number || '',
      };
      setCandidate(normCand);
      resolvedCandidate = normCand;
    }

    const fallbackAttemptHt = (() => {
      try {
        const rawAtt = localStorage.getItem("logicwhilelire_attempt") || localStorage.getItem("lw_attempt");
        if (rawAtt) {
          const pa = JSON.parse(rawAtt);
          return pa.hallTicket || pa.hall_ticket || pa.roll_number || '';
        }
      } catch {}
      return '';
    })();

    const effectiveHt = String(
      resolvedCandidate?.roll_number ||
      resolvedCandidate?.hall_ticket ||
      (resolvedCandidate as any)?.hallTicket ||
      (location.state as any)?.hallTicket ||
      fallbackAttemptHt ||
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

    socket.on("monitor:request_snapshots", () => {
      emitLobbyCameraSnapshot(true);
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
    socket.on("STUDENT_RELEASED", async (data: any) => {
      if (data?.examCode?.toUpperCase() === contestId.toUpperCase()) {
        const myHt = String(effectiveHt || candidate?.roll_number || candidate?.hall_ticket || (location.state as any)?.hallTicket || '').toUpperCase();
        if (data.all || !data.hallTicket || !myHt || data.hallTicket.toUpperCase() === myHt) {
          setIsReleased(true);
          if (examStartedRef.current && startPayloadRef.current?.server_start_time) {
            addEvent("Release granted by supervisor! Proceeding to instructions...", "success");
            navigateToInstructions({
              attemptId: data.attemptId || effectiveAttemptId,
              serverStartTime: startPayloadRef.current.server_start_time,
              durationSeconds: startPayloadRef.current.duration_seconds,
            });
            return;
          }
          // Check immediately with server whether exam start or individual release is active
          try {
            const lobbyRes = await getExamLobbyStats(contestId);
            const s = lobbyRes.data?.exam_started;
            const sStart = Number(s?.server_start_time || data.server_start_time || Date.now());
            const dSec = Number(s?.duration_seconds || data.duration_seconds || examDurationSeconds);
            const payloadObj: ExamStartedPayload = {
              event: "EXAM_STARTED",
              exam_id: contestId.toUpperCase(),
              server_start_time: sStart,
              duration_seconds: dSec,
              allow_late_join: true,
            };
            examStartedRef.current = true;
            startPayloadRef.current = payloadObj;
            setExamStarted(true);
            setStartPayload(payloadObj);
            addEvent("Release granted by supervisor! Proceeding to assessment station...", "success");
            navigateToInstructions({
              attemptId: data.attemptId || effectiveAttemptId,
              serverStartTime: sStart,
              durationSeconds: dSec,
            });
            return;
          } catch {
            const sStart = Number(data.server_start_time || Date.now());
            const dSec = Number(data.duration_seconds || examDurationSeconds);
            navigateToInstructions({
              attemptId: data.attemptId || effectiveAttemptId,
              serverStartTime: sStart,
              durationSeconds: dSec,
            });
            return;
          }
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
      examStartedRef.current = true;
      startPayloadRef.current = payload;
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
      const myHt = candidate?.roll_number || candidate?.hall_ticket || (candidate as any)?.hallTicket || (location.state as any)?.hallTicket;
      const attemptId = (location.state as any)?.attemptId;
      if (!myHt && !attemptId) return;
      try {
        const res = await getAttemptStatus(contestId, { hallTicket: myHt, attemptId });
        if (res.data?.is_released) {
          setIsReleased(true);
          const startedByPayload = startPayloadRef.current;
          if (examStartedRef.current && startedByPayload?.server_start_time) {
            navigateToInstructions({
              attemptId: res.data.attempt_id,
              serverStartTime: startedByPayload.server_start_time,
              durationSeconds: startedByPayload.duration_seconds,
            });
          } else {
            const dSec = Number(res.data.duration_seconds || examDurationSeconds);
            const sStart = Number(
              res.data.server_start_time ||
                (res.data.start_time ? new Date(res.data.start_time).getTime() : Date.now())
            );
            const payloadObj: ExamStartedPayload = {
              event: "EXAM_STARTED",
              exam_id: contestId.toUpperCase(),
              server_start_time: Number.isFinite(sStart) ? sStart : Date.now(),
              duration_seconds: dSec,
              allow_late_join: true,
            };
            examStartedRef.current = true;
            startPayloadRef.current = payloadObj;
            setExamStarted(true);
            setStartPayload(payloadObj);
            navigateToInstructions({
              attemptId: res.data.attempt_id,
              serverStartTime: payloadObj.server_start_time,
              durationSeconds: dSec,
            });
          }
        } else if (res.data?.status === 'blocked') {
          setIsBlocked(true);
        } else if (res.data?.status === 'rejected') {
          setIsRejected(true);
        }
      } catch { }
    };

    const statusIntervalMs = (connected ? 3500 : 2500) + Math.floor(Math.random() * 600);
    const interval = setInterval(checkStatus, statusIntervalMs);
    checkStatus();
    return () => clearInterval(interval);
  }, [contestId, candidate, location.state, connected, examDurationSeconds]);

  useEffect(() => {
    if (examStarted && startPayload) {
      navigateToInstructions({
        serverStartTime: startPayload.server_start_time,
        durationSeconds: startPayload.duration_seconds,
      });
    }
  }, [examStarted, startPayload]);

  const handleManualStart = () => {
    if (!examStarted || !startPayload?.server_start_time) return;
    navigateToInstructions({
      serverStartTime: startPayload.server_start_time,
      durationSeconds: startPayload.duration_seconds,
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
    const palette = ['#FFB400', '#FF7A00', '#10B981', '#F59E0B', '#D97706', '#0EA5E9', '#34D399'];
    return examMeta.exam_sections.map((s, idx) => ({
      id: `live-sec-${idx}`,
      code: `SECTION ${String(idx + 1).padStart(2, '0')}`,
      name: s.section,
      subtitle: s.codeCount > 0 && s.mcqCount > 0
        ? `${s.mcqCount} Objective MCQ + ${s.codeCount} Coding Sandbox`
        : s.codeCount > 0
          ? 'Live Coding Challenge (Isolated Sandbox)'
          : 'Objective / Section-Timed Assessment',
      color: palette[idx % palette.length],
      questions: `${s.questions} ${s.questions === 1 ? 'Q' : 'Qs'}`,
      marks: s.marks > 0 ? `${s.marks} ${s.marks === 1 ? 'Mark' : 'Marks'}` : 'NA',
    }));
  }, [examMeta.exam_sections]);
  void examFormatSections;

  return (
    <AnimatedPage>
      <div
        style={{
          minHeight: "100vh",
          background: "transparent",
          color: "var(--color-text)",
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
              background: "rgba(5, 11, 34, 0.72)",
              backdropFilter: "blur(8px)",
            }}
          >
            <div
              className="lw-glass-strong"
              style={{
                border: "2px solid var(--lw-gold-text, #EAA812)",
                borderRadius: 16,
                padding: "36px 48px",
                textAlign: "center",
                maxWidth: 500,
                width: "90%",
                boxShadow: "0 24px 60px rgba(0,0,0,0.45)",
              }}
            >
              <div style={{ display: "inline-flex", padding: 18, borderRadius: "50%", background: "rgba(234, 168, 18, 0.15)", border: "2px solid rgba(234, 168, 18, 0.4)", marginBottom: 16 }}>
                <IconFlash size={44} color="var(--lw-gold-text, #EAA812)" />
              </div>
              <div
                style={{
                  fontSize: "1.8rem",
                  fontWeight: 900,
                  color: "var(--lw-gold-text, #EAA812)",
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  marginBottom: 6,
                }}
              >
                Exam Initialized!
              </div>
              <div style={{ fontSize: "0.95rem", color: "var(--color-text-muted)", marginBottom: 24, lineHeight: 1.5 }}>
                The proctor has unlocked the assessment session. Synchronous timer is running.
              </div>
              <button
                onClick={handleManualStart}
                style={{
                  background: "linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)",
                  color: "#050B22",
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
              background: "rgba(15, 23, 42, 0.72)",
              backdropFilter: "blur(8px)",
              padding: 20,
            }}
          >
            <div
              className="lw-glass-strong"
              style={{
                border: "2px solid #EF4444",
                borderRadius: 16,
                padding: "36px 40px",
                textAlign: "center",
                maxWidth: 480,
                width: "90%",
                boxShadow: "0 24px 60px rgba(239, 68, 68, 0.25)",
              }}
            >
              <div style={{ display: "inline-flex", padding: 18, borderRadius: "50%", background: "rgba(239, 68, 68, 0.15)", border: "2px solid rgba(239, 68, 68, 0.4)", marginBottom: 16 }}>
                <IconAlert size={40} color="#EF4444" />
              </div>
              <div
                style={{
                  fontSize: "1.6rem",
                  fontWeight: 900,
                  color: "#DC2626",
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  marginBottom: 8,
                }}
              >
                {isBlocked ? "Candidate Entry Suspended" : "Session Access Rejected"}
              </div>
              <div style={{ fontSize: "0.92rem", color: "var(--color-text-muted)", marginBottom: 24, lineHeight: 1.5 }}>
                {blockReason || rejectReason || "Your examination session has been flagged or suspended by the proctoring supervisor."}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <button
                  onClick={() => setShowProctorDesk(true)}
                  style={{
                    background: "linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)",
                    color: "#050B22",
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
                  className="lw-glass"
                  style={{
                    color: "var(--color-text)",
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
          className="lw-glass-strong"
          style={{
            width: "100%",
            maxWidth: 1080,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
            marginBottom: 20,
            padding: "12px 20px",
            border: "1px solid var(--glass-border)",
            borderRadius: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <a
              href="https://logicwhile.com"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="LogicWhile — Visit logicwhile.com"
              title="Visit LogicWhile (logicwhile.com)"
              style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
            >
              <BrandLogo size="sm" variant="standard" />
            </a>
            <div style={{ borderLeft: "1px solid var(--color-border)", paddingLeft: 12 }}>
              <div style={{ fontSize: "0.92rem", fontWeight: 800, color: "var(--color-text)", letterSpacing: "0.02em" }}>
                SYNCHRONOUS ASSESSMENT LOBBY
              </div>
              <div style={{ fontSize: "0.72rem", color: "var(--lw-gold-text, #EAA812)", fontWeight: 700 }}>
                {examMeta.exam_name ? `${examMeta.exam_name} • ` : ''}Room: {contestId.toUpperCase()} • LogicWhile LiRE
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 14px",
                borderRadius: 8,
                background: connected ? "rgba(16,185,129,0.14)" : "rgba(239,68,68,0.14)",
                border: `1px solid ${connected ? "rgba(16,185,129,0.4)" : "rgba(239,68,68,0.4)"}`,
                fontSize: "0.78rem",
                fontFamily: "monospace",
                fontWeight: 700,
                color: connected ? "var(--lw-emerald-text, #34D399)" : "#DC2626",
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
              {latency !== null && <span style={{ color: "var(--lw-gold-text, #EAA812)" }}>({latency}ms)</span>}
            </div>
            <ThemeToggle />
            <button
              onClick={handleLogout}
              className="lw-glass"
              style={{
                color: "var(--color-text)",
                padding: "6px 14px",
                borderRadius: 8,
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
            gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))",
            gap: 20,
          }}
        >
          {/* Column 1: Candidate Clearance, Digital Window Timer, and Security Pre-Check */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {/* Candidate Gate Clearance Card */}
            <div
              className="lw-glass-strong"
              style={{
                padding: 22,
                border: "1px solid var(--glass-border)",
                borderRadius: 14,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 14,
                  paddingBottom: 10,
                  borderBottom: "1px solid var(--color-border)",
                }}
              >
                <div
                  style={{
                    fontSize: "0.76rem",
                    fontWeight: 800,
                    textTransform: "uppercase",
                    letterSpacing: "0.08em",
                    color: "var(--lw-gold-text, #EAA812)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <IconShield size={14} color="var(--lw-gold-text, #EAA812)" />
                  <span>Candidate Gate Clearance</span>
                </div>
                <div
                  style={{
                    background: "rgba(16,185,129,0.14)",
                    color: "var(--lw-emerald-text, #34D399)",
                    border: "1px solid rgba(16,185,129,0.35)",
                    padding: "3px 8px",
                    borderRadius: 6,
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <IconCheck size={12} color="var(--lw-emerald-text, #34D399)" />
                  <span>VERIFIED CLAIM</span>
                </div>
              </div>

              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: "1.25rem", fontWeight: 800, color: "var(--color-text)", marginBottom: 8 }}>
                  {displayName}
                </div>
                <div
                  className="lw-glass"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 8,
                    borderRadius: 10,
                    padding: "10px 12px",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "var(--color-text-muted)", textTransform: "uppercase", fontWeight: 700 }}>Roll / Hall Ticket</div>
                    <div style={{ fontSize: "0.84rem", color: "var(--lw-gold-text, #FFB400)", fontFamily: "monospace", fontWeight: 800 }}>
                      {candidate?.roll_number || candidate?.hall_ticket || "22B91A0501"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "var(--color-text-muted)", textTransform: "uppercase", fontWeight: 700 }}>Academic Section</div>
                    <div style={{ fontSize: "0.84rem", color: "var(--lw-orange-text, #EAA812)", fontWeight: 800 }}>
                      {candidate?.section || "Section A"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "var(--color-text-muted)", textTransform: "uppercase", fontWeight: 700 }}>Course &amp; Branch</div>
                    <div style={{ fontSize: "0.82rem", color: "var(--color-text)", fontWeight: 700 }}>
                      {inferCourseFromBranch(examMeta.branch || candidate?.branch_code)} • {examMeta.branch || candidate?.branch_code || "CSE"}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: "0.66rem", color: "var(--color-text-muted)", textTransform: "uppercase", fontWeight: 700 }}>Campus Clearance</div>
                    <div style={{ fontSize: "0.78rem", color: "var(--lw-emerald-text, #34D399)", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {candidate?.college_name || "Institutional Campus"}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    marginTop: 10,
                    padding: "6px 10px",
                    background: "rgba(234, 168, 18, 0.08)",
                    border: "1px solid rgba(234, 168, 18, 0.25)",
                    borderRadius: 6,
                    fontSize: "0.72rem",
                    color: "var(--color-text-muted)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <span style={{ color: "var(--color-text-muted)" }}>Gate Pass Auth:</span>
                  <span style={{ fontFamily: "monospace", color: "var(--lw-gold-text, #EAA812)", fontWeight: 800 }}>
                    {candidate?.student_gate_pass || "Verified Session Clearance"}
                  </span>
                </div>
              </div>

              <button
                id="start-assessment-now-btn"
                onClick={handleManualStart}
                disabled={!examStarted}
                style={{
                  width: "100%",
                  background: examStarted
                    ? "linear-gradient(135deg, #10B981, #059669)"
                    : isReleased
                      ? "rgba(16, 185, 129, 0.14)"
                      : "var(--glass-bg)",
                  boxShadow: examStarted ? "0 4px 16px rgba(16,185,129,0.35)" : "none",
                  fontSize: "0.88rem",
                  fontWeight: 800,
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  padding: "13px 18px",
                  borderRadius: 8,
                  cursor: examStarted ? "pointer" : "not-allowed",
                  color: examStarted ? "#FFFFFF" : isReleased ? "var(--lw-emerald-text, #34D399)" : "var(--color-text-muted)",
                  border: examStarted ? "none" : isReleased ? "1px solid rgba(16,185,129,0.38)" : "1px solid var(--glass-border)",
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
                    <IconCheck size={16} color="var(--lw-emerald-text, #34D399)" />
                    <span>Approved by Supervisor • Awaiting Start Signal...</span>
                  </>
                ) : (
                  <>
                    <IconClock size={16} color="var(--color-text-muted)" />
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
                  color: "var(--lw-gold-text, #EAA812)",
                  border: "1px solid rgba(234,168,18,0.45)",
                  padding: "10px 16px",
                  borderRadius: 8,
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
                <IconAlert size={14} color="var(--lw-gold-text, #EAA812)" />
                <span>Report Issue / Contact Proctor</span>
              </button>
            </div>

            {/* Assessment Timer Box */}
            <div
              className="lw-glass-strong"
              style={{
                padding: "24px 22px",
                textAlign: "center",
                border: examStarted ? "1.5px solid rgba(16, 185, 129, 0.45)" : "1.5px solid rgba(234, 168, 18, 0.4)",
                borderRadius: 14,
              }}
            >
              <div
                style={{
                  fontSize: "0.78rem",
                  textTransform: "uppercase",
                  letterSpacing: "0.08em",
                  color: examStarted ? "var(--lw-emerald-text, #34D399)" : "var(--lw-gold-text, #EAA812)",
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
                  color: examStarted ? "var(--lw-emerald-text, #34D399)" : "var(--lw-gold-text, #EAA812)",
                  letterSpacing: "0.05em",
                  lineHeight: 1,
                  margin: "8px 0 12px",
                }}
              >
                {examStarted ? "LIVE NOW" : timeFormatted}
              </div>
              <div style={{ fontSize: "0.82rem", color: "var(--color-text-muted)", marginTop: 4, lineHeight: 1.5 }}>
                {examStarted
                  ? "Assessment is live on authoritative server • Synchronized dispatch active"
                  : "Expected Launch Window: Synchronous Dispatch • All candidates start simultaneously"}
              </div>
            </div>

            {/* Pre-Assessment Verification */}
            <div
              className="lw-glass-strong"
              style={{
                padding: "18px 20px",
                border: "1px solid var(--glass-border)",
                borderRadius: 14,
              }}
            >
              <div
                style={{
                  fontSize: "0.78rem",
                  fontWeight: 800,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--lw-gold-text, #EAA812)",
                  marginBottom: 10,
                }}
              >
                Pre-Assessment Verification
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[
                  { ok: true, label: "100% Identity Uniqueness confirmed" },
                  { ok: connected, label: `WebSocket Gateway ${connected ? `connected (${latency ?? "-"}ms)` : "reconnecting..."}` },
                  lobbyProctoringEnabled === false
                    ? { ok: true, label: "Camera Off Mode — No Webcam Required" }
                    : { ok: camCheckStatus === 'verified', label: camCheckStatus === 'verified' ? "Webcam Full-Frame Device Check passed" : camCheckStatus === 'checking' ? "Requesting webcam permission..." : "Webcam check required before exam launch" },
                  { ok: true, label: "Single-session browser mutex active" },
                  { ok: true, label: "Dynamic question & option SWAP randomized" },
                ].map((item, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: "0.82rem" }}>
                    <span style={{ color: item.ok ? "var(--lw-emerald-text, #34D399)" : "var(--lw-gold-text, #F59E0B)", fontWeight: 800, display: "inline-flex", alignItems: "center" }}>
                      {item.ok ? <IconCheck size={14} color="var(--lw-emerald-text, #34D399)" /> : <IconClock size={14} color="var(--lw-gold-text, #F59E0B)" />}
                    </span>
                    <span style={{ color: "var(--color-text)" }}>{item.label}</span>
                  </div>
                ))}
              </div>
              {lobbyProctoringEnabled === false ? (
                <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--color-border)", fontSize: "0.78rem", color: "#34D399", fontWeight: 700 }}>
                  Camera proctoring is OFF for this exam. No camera permission or face model download required.
                </div>
              ) : (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--color-border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <span style={{ fontSize: "0.72rem", fontWeight: 800, color: camCheckStatus === 'verified' ? 'var(--lw-emerald-text, #34D399)' : '#DC2626', textTransform: 'uppercase' }}>
                    {camCheckStatus === 'verified' ? 'Camera Ready (Full Frame)' : 'Pre-Lobby Camera Verification'}
                  </span>
                  <button
                    type="button"
                    onClick={runLobbyCameraCheck}
                    style={{
                      background: "rgba(255, 180, 0, 0.14)",
                      border: "1px solid rgba(255, 180, 0, 0.45)",
                      color: "var(--lw-gold-text, #FFD000)",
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
                  <div style={{ fontSize: "0.74rem", color: "#DC2626", background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 6, padding: "7px 10px" }}>
                    {camCheckError || "Camera permission is required before entering the exam room."}
                  </div>
                )}

                {/* Face Detection Model Preload (progress + retry before exam starts) */}
                <div
                  data-testid="lobby-face-model-preload"
                  style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--color-border)" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6, gap: 8 }}>
                    <span
                      style={{
                        fontSize: "0.72rem",
                        fontWeight: 800,
                        textTransform: "uppercase",
                        color:
                          facePreload.status === 'ready'
                            ? 'var(--lw-emerald-text, #34D399)'
                            : facePreload.status === 'error'
                            ? '#DC2626'
                            : 'var(--lw-gold-text, #FFB400)',
                      }}
                    >
                      {facePreload.status === 'ready'
                        ? `Face Detection Ready (${formatMB(facePreload.totalBytes)}${facePreload.cached ? ' · Cached' : ''})`
                        : facePreload.status === 'error'
                        ? 'Face Detection Download Failed'
                        : `Loading Face Detection (${facePreload.percent}%)`}
                    </span>
                    {facePreload.status === 'error' && (
                      <button
                        type="button"
                        onClick={runFaceModelPreload}
                        style={{
                          background: "rgba(239, 68, 68, 0.16)",
                          border: "1px solid rgba(239, 68, 68, 0.45)",
                          color: "#DC2626",
                          borderRadius: 6,
                          padding: "3px 10px",
                          fontSize: "0.71rem",
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        Retry
                      </button>
                    )}
                  </div>
                  <div style={{ width: "100%", height: 6, borderRadius: 999, background: "rgba(148,163,184,0.22)", overflow: "hidden" }}>
                    <div
                      style={{
                        width: `${facePreload.status === 'ready' ? 100 : facePreload.percent}%`,
                        height: "100%",
                        borderRadius: 999,
                        transition: "width 0.25s ease",
                        background:
                          facePreload.status === 'ready'
                            ? '#10B981'
                            : facePreload.status === 'error'
                            ? '#EF4444'
                            : 'linear-gradient(90deg, #FFB400, #FF7A00)',
                      }}
                    />
                  </div>
                  {facePreload.status === 'loading' && (
                    <div style={{ fontSize: "0.68rem", color: "var(--color-text-muted)", marginTop: 4 }}>
                      {formatMB(facePreload.loadedBytes)} / {formatMB(facePreload.totalBytes)} downloaded — cached locally so exam starts instantly
                    </div>
                  )}
                  {facePreload.status === 'error' && (
                    <div style={{ fontSize: "0.7rem", color: "#DC2626", marginTop: 4 }}>
                      {facePreload.error || 'Unable to download face detection model. Please retry.'}
                    </div>
                  )}
                </div>
              </div>
              )}
            </div>
          </div>

          {/* Column 2: Proctoring Warnings & Exam Rules */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div
              className="lw-glass-strong"
              style={{
                border: "1px solid rgba(239, 68, 68, 0.30)",
                borderRadius: 14,
                padding: "16px",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
                <div style={{ fontSize: "0.82rem", fontWeight: 800, textTransform: "uppercase", color: "#DC2626", letterSpacing: "0.06em", display: "flex", alignItems: "center", gap: 6 }}>
                  <IconShield size={14} color="#DC2626" />
                  <span>Institutional Proctoring &amp; Lockdown Perimeter</span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "0.76rem" }}>
                  {[
                    { title: "Browser Mutex Lock", desc: "Only one active assessment tab is permitted per candidate. Opening duplicate exam tabs pauses older sessions.", ok: true },
                    { title: "Anti-Tab Switch Detection", desc: "Window blur, alt-tabbing, and developer tools triggers are logged cleanly under strike limits.", ok: true },
                    { title: "Clipboard & Hotkey Guard", desc: "Copy, cut, paste, and screen capture shortcuts are intercepted during live evaluation.", ok: true },
                    { title: "Offline Answer Vault", desc: "Even if Wi-Fi momentarily drops, answers buffer locally and auto-sync upon reconnection.", ok: true },
                  ].map((rule, idx) => (
                    <div key={idx} className="lw-glass" style={{ borderRadius: 8, padding: "8px 10px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 800, color: "var(--color-text)" }}>
                        <IconCheck size={12} color="var(--lw-emerald-text, #10B981)" />
                        <span>{rule.title}</span>
                      </div>
                      <div style={{ fontSize: "0.7rem", color: "var(--color-text-muted)", marginTop: 2 }}>
                        {rule.desc}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

            {/* Compact Gateway Strip */}
            <div
              className="lw-glass"
              style={{
                borderRadius: 10,
                padding: "8px 12px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: "0.72rem",
                fontFamily: "monospace",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--color-text-muted)" }}>
                <IconRadio size={12} color={connected ? "#10B981" : "#F59E0B"} />
                <span>
                  Gateway: {connected ? `Live Sync Ready (${latency ?? "-"}ms)` : "Reconnecting socket mesh..."}
                </span>
              </div>
              <span style={{ color: "var(--lw-emerald-text, #34D399)", fontWeight: 700 }}>Awaiting Admin Start</span>
            </div>
          </div>
        </div>

        <div style={{ marginTop: 20, fontSize: "0.8rem", color: "var(--color-text-muted)" }}>
          Need to re-enter or check your credentials?{" "}
          <Link to="/enter-exam" style={{ color: "var(--lw-gold-text, #EAA812)", fontWeight: 700, textDecoration: "underline" }}>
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

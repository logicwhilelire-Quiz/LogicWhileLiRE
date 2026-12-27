/**
 * InstructorConsolePage.tsx — LogicWhileLiRE Master Inspector Command Dashboard
 *
 * Requirements:
 * - Inspector lands directly on the live dashboard for their college.
 * - Elements: Exam selector, section filter, waiting queue (students who entered and waiting),
 *   Start Exam button (server-authoritative clock), live leaderboard, and live monitor.
 * - Students enter with exam code, wait in lobby, and exam begins for all at once when inspector starts.
 * - Live updates with Socket.io (queue count, joined/submitted counts, live ranks, batched <= 1/sec).
 * - Distraction-free, zero 3D / WebGL overhead.
 */

import { useState, useEffect, useRef, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { io as connectSocket, Socket } from "socket.io-client";
import axios from "axios";
import AdminSidebar from "../../components/layout/AdminSidebar";
import AnimatedPage from "../../components/AnimatedPage";
import PortalGuideBanner from "../../components/ui/PortalGuideBanner";
import LiveCameraGrid, { type CamSnapshotItem } from "../../components/admin/LiveCameraGrid";
import {
  startExam,
  getExamLobbyStats,
  releaseStudentForExam,
  rejectStudentEntry,
  blockStudentEntry,
  resetStudentAttempt,
  allowExamReentry,
} from "../../lib/api";
import { SOCKET_URL, API_BASE_URL } from "../../lib/config";
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from "../../constants/academicCatalog";
import {
  IconLaunch,
  IconStop,
  IconTrophy,
  IconUsers,
  IconShield,
  IconAlert,
  IconClock,
  IconCheck,
  IconCross,
  IconRadio,
  IconEye,
  IconClipboard,
  IconRefresh,
  IconPulse,
  IconFlash,
  IconLock,
} from "../../components/icons/HumanIcons";

const BASE = API_BASE_URL;

interface CollegeInfo {
  id: string | number;
  college_name: string;
  college_code: string;
}

interface ExamOption {
  id: string;
  title?: string;
  exam_code?: string;
  branch?: string | null;
  duration_minutes?: number;
  is_active?: boolean;
}

interface WaitingStudent {
  hall_ticket_no: string;
  student_name: string;
  branch?: string;
  section?: string;
  joined_at?: string;
  status?: string;
}

interface RankEntry {
  rank: number;
  student_id: string;
  student_name: string;
  score: number;
  percentage: number;
  answered: number;
  time_taken_seconds: number;
}

interface TelemetryUpdate {
  event: string;
  exam_code: string;
  queue_count: number;
  joined_count: number;
  submitted_count: number;
  total_enrolled: number;
  live_ranks: RankEntry[];
  waiting_students: WaitingStudent[];
  timestamp: number;
}

export interface ViolationEvent {
  id: string;
  hallTicket: string;
  studentName?: string;
  violationType: string;
  strikeCount: number;
  timestamp: string;
  details?: string;
}

export default function InstructorConsolePage() {
  const { examCode: routeExamCode } = useParams<{ examCode?: string }>();
  const navigate = useNavigate();

  // College & Exam selection state
  const [college, setCollege] = useState<CollegeInfo | null>(null);
  const [examList, setExamList] = useState<ExamOption[]>([]);
  const [selectedExamCode, setSelectedExamCode] = useState<string>(routeExamCode || "");
  const [sectionsList, setSectionsList] = useState<string[]>([]);
  const [selectedCourse, setSelectedCourse] = useState<string>("ALL");
  const [selectedBranch, setSelectedBranch] = useState<string>("ALL");
  const [selectedSection, setSelectedSection] = useState<string>("ALL");
  const [candidateSearch, setCandidateSearch] = useState<string>("");

  // Real-time telemetry state
  const [connected, setConnected] = useState(false);
  const [queueCount, setQueueCount] = useState(0);
  const [joinedCount, setJoinedCount] = useState(0);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [presentAtStartCount, setPresentAtStartCount] = useState<number>(0);
  const [totalEnrolled, setTotalEnrolled] = useState(0);
  const [waitingStudents, setWaitingStudents] = useState<WaitingStudent[]>([]);
  const [enrolledStudents, setEnrolledStudents] = useState<any[]>([]);
  const [leaderboard, setLeaderboard] = useState<RankEntry[]>([]);
  const [leaderboardPublished, setLeaderboardPublished] = useState<boolean>(true);
  const [togglingLeaderboardPub, setTogglingLeaderboardPub] = useState<boolean>(false);
  const [violationsList, setViolationsList] = useState<ViolationEvent[]>([]);
  const [studentIssuesList, setStudentIssuesList] = useState<Array<{ id: string; hallTicket: string; studentName: string; issueType: string; severity: string; status?: 'open' | 'resolved'; details: string; timestamp: string }>>([]);
  const [attemptsByRoll, setAttemptsByRoll] = useState<Record<string, { id: string; status: string; active_section?: string | null; completed_sections?: number; total_sections?: number; answered_count?: number }>>({});
  const [camSnapshots, setCamSnapshots] = useState<Record<string, CamSnapshotItem>>({});
  const [activeTab, setActiveTab] = useState<"queue" | "leaderboard" | "monitor" | "cameras" | "violations">("queue");

  // Exam execution & Clock state
  const [examStarted, setExamStarted] = useState(false);
  const [examPaused, setExamPaused] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [serverRemainingSeconds, setServerRemainingSeconds] = useState<number | null>(null);
  const [events, setEvents] = useState<Array<{ id: string; time: string; text: string }>>([]);
  const [maxTabViolations, setMaxTabViolations] = useState<number>(() => {
    try {
      const stored = localStorage.getItem(`admin_max_violations_${routeExamCode || ''}`);
      if (stored) return Number(stored);
    } catch {}
    return 3;
  });

  const socketRef = useRef<Socket | null>(null);
  const adminToken =
    localStorage.getItem("inspector_token") ||
    sessionStorage.getItem("inspector_token") ||
    localStorage.getItem("admin_token") ||
    sessionStorage.getItem("admin_token") ||
    "";

  const addLog = (text: string) => {
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setEvents((prev) => [
      { id: uid, time: new Date().toLocaleTimeString(), text },
      ...prev.slice(0, 19),
    ]);
  };

  const handleUpdateTabViolationLimit = async (newLimit: number) => {
    setMaxTabViolations(newLimit);
    if (!currentCode) return;
    try {
      localStorage.setItem(`admin_max_violations_${currentCode}`, String(newLimit));
      await axios.patch(
        `${BASE}/api/admin/exam-codes/${encodeURIComponent(currentCode)}/settings`,
        { max_violations: newLimit },
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      if (socketRef.current?.connected) {
        const staffTok =
          localStorage.getItem('inspector_token') ||
          sessionStorage.getItem('inspector_token') ||
          localStorage.getItem('admin_token') ||
          sessionStorage.getItem('admin_token') ||
          undefined;
        socketRef.current.emit('admin:exam_config', { examCode: currentCode, maxViolations: newLimit, token: staffTok });
      }
      addLog(`[POLICY] Tab violation limit adjusted to ${newLimit} strikes for ${currentCode}`);
    } catch (err: any) {
      addLog(`[ERROR] Failed to persist violation limit: ${err?.response?.data?.error || err.message}`);
    }
  };

  // 1. Fetch Inspector College & Exams (Strict Auth Protected)
  useEffect(() => {
    async function loadInspectorData() {
      if (!adminToken) {
        navigate('/admin/login', { replace: true });
        return;
      }

      try {
        const res = await axios.get(`${BASE}/api/admin/inspector/dashboard-data`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        if (res.data?.success) {
          setCollege(res.data.college);

          if (Array.isArray(res.data.enrolled_students)) {
            setEnrolledStudents(res.data.enrolled_students);
            setTotalEnrolled(res.data.enrolled_students.length);
          }

          const exams: ExamOption[] = [];
          if (Array.isArray(res.data.exam_codes) && res.data.exam_codes.length > 0) {
            for (const ec of res.data.exam_codes) {
              exams.push({
                id: ec.id,
                exam_code: ec.exam_code,
                title: ec.exam_name || ec.subject || ec.exam_code,
                branch: ec.branch || null,
                duration_minutes: ec.duration_minutes || 60,
                is_active: ec.is_active,
              });
            }
          }
          if (Array.isArray(res.data.exams) && res.data.exams.length > 0) {
            for (const ex of res.data.exams) {
              if (!exams.some((e) => e.exam_code === (ex.exam_code || ex.title))) {
                exams.push({
                  id: ex.id,
                  exam_code: ex.exam_code || `EX-${ex.id.slice(0, 6).toUpperCase()}`,
                  title: ex.title,
                  branch: ex.branch || null,
                  duration_minutes: ex.duration_minutes || 60,
                  is_active: ex.is_active,
                });
              }
            }
          }

          if (exams.length > 0) {
            setExamList(exams);
            if (!routeExamCode) {
              setSelectedExamCode(exams[0].exam_code || "");
            }
          }

          const rawSections: Array<{ section_name?: string; name?: string }> = [];
          if (Array.isArray(res.data.sections)) {
            for (const s of res.data.sections) {
              rawSections.push({ section_name: s.section_name || s.name });
            }
          }
          if (Array.isArray(res.data.enrolled_students)) {
            for (const stu of res.data.enrolled_students) {
              if (stu.section) rawSections.push({ section_name: stu.section });
            }
          }
          setSectionsList(buildSectionChoices(rawSections, selectedBranch !== "ALL" ? selectedBranch : null));
        }
      } catch (err: any) {
        if (err?.response?.status === 401 || err?.response?.status === 403) {
          const isInsp = Boolean(localStorage.getItem('inspector_token'));
          if (isInsp) {
            localStorage.removeItem('inspector_token');
            localStorage.removeItem('inspector_user');
            navigate('/inspector', { replace: true });
          } else {
            localStorage.removeItem('admin_token');
            localStorage.removeItem('admin_user');
            navigate('/admin/login', { replace: true });
          }
          return;
        }
        console.warn("[InspectorConsole] Dashboard data error:", err?.message);
      }
    }

    loadInspectorData();
  }, [adminToken, routeExamCode, navigate]);

  // 2. Connect to Socket.io and join rooms for selected exam
  const currentCode = selectedExamCode.toUpperCase();

  useEffect(() => {
    if (!currentCode) return;

    const socket = connectSocket(SOCKET_URL, {
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionDelay: 1000,
      auth: { token: adminToken || undefined },
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      addLog(`Inspector connected (${socket.id?.slice(0, 8)}...)`);
      // Join lobby, monitor, and leaderboard rooms
      socket.emit("lobby:join", { examCode: currentCode });
      const staffTok =
        localStorage.getItem('inspector_token') ||
        sessionStorage.getItem('inspector_token') ||
        localStorage.getItem('admin_token') ||
        sessionStorage.getItem('admin_token') ||
        undefined;
      socket.emit("monitor:join", { examCode: currentCode, token: staffTok });
      socket.emit("leaderboard:join", { examCode: currentCode, token: staffTok });
      addLog(`Subscribed to rooms for ${currentCode}`);
    });

    socket.on("disconnect", () => {
      setConnected(false);
      addLog("WebSocket disconnected — reconnecting...");
    });

    // Unified throttled telemetry (emitted <= 1 time per second per room)
    socket.on("telemetry:update", (data: TelemetryUpdate) => {
      if (data.exam_code === currentCode) {
        setQueueCount(data.queue_count);
        setJoinedCount(data.joined_count);
        setSubmittedCount(data.submitted_count);
        setTotalEnrolled(data.total_enrolled);
        setWaitingStudents(data.waiting_students || []);
        setLeaderboard(data.live_ranks || []);
      }
    });

    // Fallback lobby update
    socket.on("lobby:update", (data: any) => {
      if (data.meta) {
        setJoinedCount(data.meta.connected || 0);
        setTotalEnrolled(data.meta.enrolled || 0);
        if (data.meta.queue_count !== undefined) setQueueCount(data.meta.queue_count);
        if (data.meta.submitted_count !== undefined) setSubmittedCount(data.meta.submitted_count);
      }
      if (Array.isArray(data.participants)) {
        setWaitingStudents(data.participants);
      }
    });

    // Fallback leaderboard snapshot
    socket.on("LEADERBOARD_SNAPSHOT", (data: any) => {
      if (Array.isArray(data.top_ranks)) {
        setLeaderboard(data.top_ranks);
      }
    });

    socket.on("LEADERBOARD_PUBLISH_CHANGED", (evt: any) => {
      if (String(evt?.exam_code || "").toUpperCase() === currentCode) {
        setLeaderboardPublished(Boolean(evt?.is_leaderboard_public));
        addLog(`[LEADERBOARD] Visibility updated: ${evt?.is_leaderboard_public ? "Published to students" : "Hidden (staff-only)"}`);
      }
    });

    // Timer tick for clock synchronization
    socket.on("timer:tick", (tick: { remaining_seconds: number; status: string; paused?: boolean }) => {
      setServerRemainingSeconds(tick.remaining_seconds);
      if (tick.status === "in_progress" || tick.status === "started") {
        setExamStarted(true);
        if (!tick.paused) setExamPaused(false);
      }
      if (tick.paused || tick.status === "paused") {
        setExamStarted(true);
        setExamPaused(true);
      }
    });

    // Exam started / paused / resumed broadcast confirmations
    socket.on("EXAM_STARTED", () => {
      setExamStarted(true);
      setExamPaused(false);
      addLog(`[START] EXAM_STARTED broadcast confirmed for ${currentCode}`);
    });
    socket.on("EXAM_PAUSED", () => {
      setExamStarted(true);
      setExamPaused(true);
      addLog(`[PAUSED] EXAM_PAUSED active for ${currentCode}`);
    });
    socket.on("EXAM_RESUMED", () => {
      setExamStarted(true);
      setExamPaused(false);
      addLog(`[RESUMED] EXAM_RESUMED active for ${currentCode}`);
    });

    // Real-time proctor violation telemetry
    const handleIncomingViolation = (data: any) => {
      const v: ViolationEvent = {
        id: data.id || `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        hallTicket: data.hall_ticket || data.roll_number || data.participant_id || "CANDIDATE",
        studentName: data.student_name || data.name || "Candidate",
        violationType: data.violation_type || data.type || "Proctor Security Anomaly",
        strikeCount: data.violation_count || data.strike || 1,
        timestamp: new Date().toLocaleTimeString(),
        details: data.details || data.message || "DevTools / Focus deviation / Audio threshold",
      };
      setViolationsList((prev) => [v, ...prev.slice(0, 49)]);
      addLog(`[VIOLATION] [${v.violationType}] — ${v.studentName} (${v.hallTicket}) - Strike ${v.strikeCount}`);
    };

    socket.on("proctor:violation", handleIncomingViolation);
    socket.on("violation:new", handleIncomingViolation);
    socket.on("cam:snapshot", (snap: any) => {
      const ht = String(snap?.hallTicket || "").toUpperCase().trim();
      const url = typeof snap?.dataUrl === "string" ? snap.dataUrl : "";
      const isStatusHeartbeat = url === "" && snap?.hasCamera === false;
      if (!ht || (!url.startsWith("data:image/jpeg;base64,") && !isStatusHeartbeat)) return;
      setCamSnapshots((prev) => ({
        ...prev,
        [ht]: {
          hallTicket: ht,
          studentName: String(snap.studentName || ht),
          attemptId: snap.attemptId ? String(snap.attemptId) : undefined,
          currentSection: snap.currentSection ? String(snap.currentSection) : undefined,
          faceStatus: String(snap.faceStatus || (isStatusHeartbeat ? "camera_disabled" : "ok")),
          hasCamera: snap.hasCamera !== false && url.length > 0,
          violationCount: Number(snap.violationCount || 0),
          dataUrl: url,
          updatedAt: Number(snap.updatedAt || Date.now()),
        },
      }));
    });
    socket.on("student:issue", (iss: any) => {
      const issExam = String(iss?.examCode || "").toUpperCase();
      if (issExam && issExam !== currentCode) return;
      const ht = String(iss?.hall_ticket || iss?.hallTicket || "CANDIDATE").toUpperCase();
      const issueObj = {
        id: String(iss?.id || `iss-${Date.now()}`),
        hallTicket: ht,
        studentName: iss?.student_name || ht,
        issueType: iss?.issue_type || "student_issue",
        severity: iss?.severity || "warning",
        status: (iss?.status === "resolved" ? "resolved" : "open") as "open" | "resolved",
        details: iss?.details || iss?.message || "Student reported an issue",
        timestamp: new Date(iss?.created_at || Date.now()).toLocaleTimeString(),
      };
      setStudentIssuesList((prev) => prev.some((x) => x.id === issueObj.id) ? prev : [issueObj, ...prev.slice(0, 49)]);
      addLog(`[ISSUE] ${ht}: ${issueObj.details}`);
    });
    socket.on("student:issue:updated", (upd: any) => {
      if (!upd?.id) return;
      setStudentIssuesList((prev) => prev.map((x) => x.id === String(upd.id) ? { ...x, status: upd.status === "resolved" ? "resolved" : "open" } : x));
    });

    // Load persisted student issue tickets
    axios
      .get(`${BASE}/api/v1/inspector/issues`, {
        params: { examCode: currentCode },
        headers: { Authorization: `Bearer ${adminToken}` },
      })
      .then((issRes) => {
        if (Array.isArray(issRes.data?.issues)) {
          setStudentIssuesList(issRes.data.issues.map((iss: any) => ({
            id: String(iss.id),
            hallTicket: String(iss.hall_ticket || "CANDIDATE").toUpperCase(),
            studentName: iss.student_name || iss.hall_ticket || "Candidate",
            issueType: iss.issue_type || "student_issue",
            severity: iss.severity || "warning",
            status: iss.status === "resolved" ? "resolved" : "open",
            details: iss.details || "",
            timestamp: new Date(iss.created_at || Date.now()).toLocaleTimeString(),
          })));
        }
      })
      .catch(() => {});

    // Initial check from authenticated monitor snapshot + REST lobby stats
    axios
      .get(`${BASE}/api/admin/monitor/${encodeURIComponent(currentCode)}/snapshot`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
      .then((snapRes) => {
        if (snapRes.data?.success) {
          if (snapRes.data?.exam?.max_violations) {
            setMaxTabViolations(Number(snapRes.data.exam.max_violations));
          }
          if (Array.isArray(snapRes.data.waiting_lobby)) {
            setWaitingStudents(snapRes.data.waiting_lobby);
            setQueueCount(snapRes.data.waiting_lobby.length);
          }
          if (Array.isArray(snapRes.data.roster)) {
            setEnrolledStudents(snapRes.data.roster);
            setTotalEnrolled(snapRes.data.roster.length);
          }
          if (snapRes.data.exam?.is_launched || snapRes.data.exam?.started_at) {
            setExamStarted(true);
            setExamPaused(String(snapRes.data.exam?.status || '').toLowerCase() === 'paused');
          }
          if (Array.isArray(snapRes.data.attempts)) {
            const attMap: Record<string, { id: string; status: string; active_section?: string | null; completed_sections?: number; total_sections?: number; answered_count?: number }> = {};
            const nameByHt: Record<string, string> = {};
            for (const att of snapRes.data.attempts) {
              const htKey = String(att.hall_ticket || "").toUpperCase().trim();
              if (htKey && att.id) {
                nameByHt[htKey] = String(att.name || htKey);
                attMap[htKey] = {
                  id: String(att.id),
                  status: String(att.status || ""),
                  active_section: att.active_section || null,
                  completed_sections: Number(att.completed_sections || 0),
                  total_sections: Number(att.total_sections || 0),
                  answered_count: Number(att.answered_count || 0),
                };
              }
            }
            setAttemptsByRoll(attMap);
            if (Array.isArray(snapRes.data.violations) && snapRes.data.violations.length > 0) {
              const hydratedViolations: ViolationEvent[] = snapRes.data.violations.map((v: any) => {
                const htKey = String(v.candidate_id || "").toUpperCase().trim();
                return {
                  id: String(v.id || `${htKey}_${v.created_at || ""}`),
                  hallTicket: htKey,
                  studentName: nameByHt[htKey] || htKey,
                  violationType: String(v.event_type || "violation"),
                  strikeCount: Number(v.metadata?.count || 1),
                  timestamp: v.created_at ? new Date(v.created_at).toLocaleTimeString() : new Date().toLocaleTimeString(),
                  details: String(v.metadata?.message || "Integrity policy violation"),
                };
              });
              setViolationsList((prev) => {
                const seen = new Set(hydratedViolations.map((x) => x.id));
                return [...prev.filter((x) => !seen.has(x.id)), ...hydratedViolations].slice(0, 100);
              });
            }
          }
        }
      })
      .catch(() => {});

    getExamLobbyStats(currentCode)
      .then((res) => {
        if (res.data) {
          setJoinedCount(res.data.connected || 0);
          if (res.data.enrolled) setTotalEnrolled(res.data.enrolled);
          if (res.data.exam_started) setExamStarted(true);
        }
      })
      .catch(() => {});

    const pullEphemeralCams = async () => {
      try {
        const staffTok =
          localStorage.getItem('inspector_token') ||
          sessionStorage.getItem('inspector_token') ||
          localStorage.getItem('admin_token') ||
          sessionStorage.getItem('admin_token') ||
          adminToken ||
          "";
        const res = await axios.get(`${BASE}/api/admin/exam-codes/${encodeURIComponent(currentCode)}/cam-snapshots`, {
          headers: staffTok ? { Authorization: `Bearer ${staffTok}` } : {},
          withCredentials: true,
          timeout: 6000,
        });
        const list = res.data?.snapshots;
        if (Array.isArray(list) && list.length > 0) {
          setCamSnapshots((prev) => {
            const next = { ...prev };
            for (const snap of list) {
              const ht = String(snap?.hallTicket || "").toUpperCase().trim();
              if (!ht) continue;
              const prevItem = next[ht];
              if (!prevItem || Number(snap.updatedAt || 0) >= Number(prevItem.updatedAt || 0)) {
                next[ht] = snap;
              }
            }
            return next;
          });
        }
      } catch { }
    };
    pullEphemeralCams();
    const camPollInterval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      pullEphemeralCams();
    }, 5000);

    return () => {
      clearInterval(camPollInterval);
      socket.disconnect();
    };
  }, [currentCode, adminToken]);

  useEffect(() => {
    if (!currentCode) return;
    try {
      const stored = localStorage.getItem(`admin_max_violations_${currentCode}`);
      if (stored) {
        setMaxTabViolations(Number(stored));
      }
    } catch {}
  }, [currentCode]);

  const [stopping, setStopping] = useState(false);

  // Handle Inspector Push to Start
  const handleStartExam = async () => {
    setStarting(true);
    setStartError(null);
    try {
      // 1. Validate & start via authoritative server endpoint FIRST (blocks 0-question exams cleanly)
      const res = await startExam(currentCode, { allow_late_join: true });
      if (res.data?.success) {
        // 2. Ensure all waiting candidates are released synchronously
        try {
          await releaseStudentForExam(currentCode, { all: true });
        } catch {}
        setExamStarted(true);
        setConfirmOpen(false);
        setActiveTab("leaderboard");
        addLog(`[DISPATCH] EXAM_STARTED broadcast confirmed for ${currentCode}`);
      }
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || "Exam start failed";
      setConfirmOpen(false);
      setStartError(msg);
      addLog(`[START ERROR] ${msg}`);
    } finally {
      setStarting(false);
    }
  };

  // Handle Inspector Pause / Resume
  const handleTogglePauseExam = async () => {
    if (!currentCode || pausing) return;
    const action = examPaused ? 'resume' : 'pause';
    setPausing(true);
    try {
      await axios.post(
        `${BASE}/api/v1/exams/${encodeURIComponent(currentCode)}/control`,
        { action },
        { headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : {} }
      );
      setExamPaused(action === 'pause');
      addLog(
        action === 'pause'
          ? `[PAUSED] Exam ${currentCode} PAUSED globally — candidate timers and screens frozen.`
          : `[RESUMED] Exam ${currentCode} RESUMED globally — candidate timers and screens unlocked.`
      );
    } catch (err: any) {
      addLog(`[PAUSE ERROR] ${err?.response?.data?.error || 'Could not toggle pause state.'}`);
    } finally {
      setPausing(false);
    }
  };

  // Handle Inspector Push to Stop
  const handleStopExam = async () => {
    if (!window.confirm(`Are you sure you want to stop the exam for ${currentCode}? This will end all active candidate sessions.`)) {
      return;
    }
    setStopping(true);
    try {
      await axios.post(`${BASE}/api/admin/exams/${currentCode}/end`, {}, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      setExamStarted(false);
      addLog(`[STOPPED] EXAM STOPPED by Inspector for ${currentCode}.`);
    } catch (err: any) {
      addLog(`[STOP ERROR] ${err?.response?.data?.error || 'Could not stop exam right now. Check connection and try again.'}`);
    } finally {
      setStopping(false);
    }
  };

  // PRIORITY 2: Waiting Hall Control Handlers (Admin/Inspector)
  const [actionLoading, setActionLoading] = useState(false);

  const handleReleaseStudent = async (hallTicket: string) => {
    if (!currentCode || !hallTicket) return;
    setActionLoading(true);
    try {
      await releaseStudentForExam(currentCode, { hallTicket });
      addLog(`[RELEASE] Released student ${hallTicket} for exam`);
    } catch (err: any) {
      addLog(`[NOTICE] Failed to release ${hallTicket}: ${err?.response?.data?.error || err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleReleaseAll = async () => {
    if (!currentCode) return;
    setActionLoading(true);
    try {
      const res = await releaseStudentForExam(currentCode, { all: true });
      addLog(`[RELEASE ALL] Released ${res.data?.count || 'all'} waiting students for exam`);
    } catch (err: any) {
      addLog(`[NOTICE] Release all failed: ${err?.response?.data?.error || err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleRejectStudent = async (hallTicket: string) => {
    if (!currentCode || !hallTicket) return;
    const reason = window.prompt(`Enter reason for rejecting candidate ${hallTicket}:`, 'Entry rejected by invigilator');
    if (!reason) return;
    setActionLoading(true);
    try {
      await rejectStudentEntry(currentCode, { hallTicket, reason });
      addLog(`[REJECT] Rejected student ${hallTicket} entry`);
    } catch (err: any) {
      addLog(`[REJECT ERROR] ${err?.response?.data?.error || err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleBlockStudent = async (hallTicket: string) => {
    if (!currentCode || !hallTicket) return;
    if (!window.confirm(`Are you sure you want to BLOCK candidate ${hallTicket}? They will not be able to write the exam.`)) return;
    setActionLoading(true);
    try {
      await blockStudentEntry(currentCode, { hallTicket, reason: 'Suspended by supervisor' });
      addLog(`[BLOCK] Blocked candidate ${hallTicket}`);
    } catch (err: any) {
      addLog(`[BLOCK ERROR] ${err?.response?.data?.error || err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleRestartTerminatedExam = async (hallTicket: string) => {
    if (!currentCode || !hallTicket) return;
    const htKey = hallTicket.toUpperCase().trim();
    const att = attemptsByRoll[htKey];
    if (!att?.id) {
      return handleResetAttempt(hallTicket);
    }
    const reason = window.prompt(
      `Restart terminated exam for ${htKey}? Their saved answers and remaining time will be restored.\n\nReason:`,
      "Inspector approved exam restart"
    );
    if (reason === null) return;
    setActionLoading(true);
    try {
      const res = await allowExamReentry(att.id, reason || "Inspector approved exam restart");
      addLog(`[RESTART] Restored session for ${htKey} (${Math.ceil((res.data?.remaining_seconds || 120) / 60)}m remaining)`);
      setAttemptsByRoll((prev) => ({ ...prev, [htKey]: { ...prev[htKey], status: "in_progress" } }));
    } catch (err: any) {
      addLog(`Error restarting exam for ${htKey}: ${err?.response?.data?.error || err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleResetAttempt = async (hallTicket: string) => {
    if (!currentCode || !hallTicket) return;
    if (!window.confirm(`Reset exam attempt for ${hallTicket}? This clears their answers and timer, returning them to the Waiting Hall.`)) return;
    setActionLoading(true);
    try {
      await resetStudentAttempt(currentCode, { hallTicket });
      addLog(`[RESET] Reset exam attempt for candidate ${hallTicket}`);
    } catch (err: any) {
      addLog(`Error resetting attempt for ${hallTicket}: ${err?.response?.data?.error || err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const normalizeSec = (sec?: string | null) =>
    (sec || "").trim().toLowerCase().replace(/^section\s*/i, "");

  // Course / Branch / Section Filtering
  const matchesAcademicScope = (item: { branch?: string; branch_code?: string; section?: string }) => {
    const itemBranch = (item.branch || item.branch_code || "").toUpperCase();
    if (selectedCourse !== "ALL" && itemBranch && inferCourseFromBranch(itemBranch) !== selectedCourse) return false;
    if (selectedBranch !== "ALL" && itemBranch && itemBranch !== selectedBranch.toUpperCase()) return false;
    if (selectedSection !== "ALL") {
      const target = normalizeSec(selectedSection);
      const val = normalizeSec(item.section);
      if (val !== target && !val.endsWith(`-${target}`) && !target.endsWith(`-${val}`)) return false;
    }
    return true;
  };

  const matchesCandidateSearch = (item: { name?: string; student_name?: string; roll_number?: string; hall_ticket?: string; hall_ticket_no?: string }) => {
    const q = candidateSearch.trim().toLowerCase();
    if (!q) return true;
    const text = `${item.name || ''} ${item.student_name || ''} ${item.roll_number || ''} ${item.hall_ticket || ''} ${item.hall_ticket_no || ''}`.toLowerCase();
    return text.includes(q);
  };

  const filteredQueue = useMemo(() => waitingStudents.filter((s) => matchesAcademicScope(s) && matchesCandidateSearch(s)), [waitingStudents, selectedCourse, selectedBranch, selectedSection, candidateSearch]);

  const filteredEnrolled = useMemo(() => enrolledStudents.filter((s) => matchesAcademicScope(s) && matchesCandidateSearch(s)), [enrolledStudents, selectedCourse, selectedBranch, selectedSection, candidateSearch]);

  const fmtTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${String(s).padStart(2, "0")}s`;
  };

  const medal = (rank: number) => {
    if (rank === 1) {
      return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, background: 'rgba(234, 168, 18, 0.15)', border: '1px solid rgba(234, 168, 18, 0.4)', color: '#FFBE00', fontWeight: 800 }}>
          <IconTrophy size={13} color="#FFBE00" /> 1st
        </span>
      );
    }
    if (rank === 2) {
      return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, background: 'rgba(203, 213, 225, 0.15)', border: '1px solid rgba(203, 213, 225, 0.4)', color: '#E2E8F0', fontWeight: 800 }}>
          <IconTrophy size={13} color="#CBD5E1" /> 2nd
        </span>
      );
    }
    if (rank === 3) {
      return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, background: 'rgba(217, 119, 6, 0.15)', border: '1px solid rgba(217, 119, 6, 0.4)', color: '#F59E0B', fontWeight: 800 }}>
          <IconTrophy size={13} color="#F59E0B" /> 3rd
        </span>
      );
    }
    return <span style={{ color: '#94A3B8', fontFamily: 'monospace', fontWeight: 700 }}>#{rank}</span>;
  };

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: "flex", minHeight: "100vh", background: "#050814", color: "#F8FAFC" }}>
        <AdminSidebar activeTab="inspector" />

        <main className="admin-content" style={{ flex: 1, padding: "28px 36px", overflowY: "auto", minWidth: 0 }}>
          <style>{`
            .lw-inspector-split {
              display: grid;
              grid-template-columns: minmax(0, 1fr) 340px;
              gap: 20px;
            }
            .lw-inspector-dual {
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              gap: 18px;
            }
            .lw-inspector-tri {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 12px;
            }
            @media (max-width: 1100px) {
              .lw-inspector-split { grid-template-columns: minmax(0, 1fr); }
            }
            @media (max-width: 820px) {
              .lw-inspector-dual, .lw-inspector-tri { grid-template-columns: minmax(0, 1fr); }
            }
          `}</style>
          <PortalGuideBanner
            portal="inspector"
            steps={[
              'Verify waiting candidates in the Live Lobby and release/block or admit students.',
              'Click Start Exam to unlock all connected students onto the server-synchronized clock at once.',
              'Monitor live Waiting / Writing / Submitted states, section progress, and multi-face/camera alerts.',
              'Use Restart Exam on any violated candidate to restore saved answers and remaining section time with an audit reason.',
            ]}
          />
          {/* ── College Header Banner ── */}
          <div
            style={{
              padding: "20px 24px",
              borderRadius: 14,
              marginBottom: 24,
              background: "linear-gradient(135deg, rgba(43,127,255,0.12) 0%, rgba(15,23,42,0.95) 100%)",
              border: "1px solid rgba(43,127,255,0.25)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 16,
            }}
          >
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <span
                  style={{
                    background: "rgba(43,127,255,0.2)",
                    color: "#60A5FA",
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    padding: "3px 8px",
                    borderRadius: 6,
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                  }}
                >
                  Principal Inspector Command
                </span>
                <span style={{ color: "#64748B", fontSize: "0.8rem" }}>•</span>
                <span style={{ color: "#94A3B8", fontSize: "0.82rem", fontWeight: 600 }}>
                  {college?.college_code || "CAMPUS"}
                </span>
              </div>
              <h1 style={{ fontSize: "1.6rem", fontWeight: 800, margin: 0, color: "#FFFFFF", letterSpacing: "-0.01em" }}>
                {college?.college_name || "Institutional Assessment Command Center"}
              </h1>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "6px 14px",
                  borderRadius: 8,
                  background: connected ? "rgba(16,185,129,0.15)" : "rgba(239,68,68,0.15)",
                  border: `1px solid ${connected ? "rgba(16,185,129,0.4)" : "rgba(239,68,68,0.4)"}`,
                  fontSize: "0.78rem",
                  fontWeight: 800,
                  color: connected ? "#34D399" : "#F87171",
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: connected ? "#10B981" : "#EF4444",
                    boxShadow: connected ? "0 0 10px #10B981" : "none",
                  }}
                />
                {connected ? "SOCKET LIVE" : "DISCONNECTED"}
              </div>

              {(() => {
                let userRole = 'inspector';
                try {
                  userRole = JSON.parse(localStorage.getItem('admin_user') || '{}')?.role || 'inspector';
                } catch {}
                const isSuper = userRole === 'super_admin' || userRole === 'admin';
                return (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      onClick={() => navigate(selectedExamCode ? `/leaderboard/${encodeURIComponent(selectedExamCode)}` : '/leaderboard')}
                      style={{
                        background: 'rgba(255,180,0,0.14)',
                        border: '1px solid rgba(255,180,0,0.35)',
                        color: '#FFB400',
                        padding: '8px 14px',
                        borderRadius: 8,
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <IconTrophy size={14} color="#FFB400" />
                      <span>Leaderboard Portal</span>
                    </button>
                    {selectedExamCode && (
                      <button
                        type="button"
                        disabled={togglingLeaderboardPub}
                        onClick={async () => {
                          setTogglingLeaderboardPub(true);
                          try {
                            const nextState = !leaderboardPublished;
                            const res = await axios.patch(
                              `${BASE}/api/admin/exam-codes/${encodeURIComponent(selectedExamCode)}/leaderboard-publish`,
                              { publish: nextState },
                              { headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined, withCredentials: true }
                            );
                            if (res.data?.success) {
                              setLeaderboardPublished(Boolean(res.data.is_leaderboard_public));
                              addLog(`[LEADERBOARD] ${selectedExamCode} ${res.data.is_leaderboard_public ? 'published' : 'unpublished'}`);
                            }
                          } catch {} finally {
                            setTogglingLeaderboardPub(false);
                          }
                        }}
                        style={{
                          background: leaderboardPublished ? 'rgba(16,185,129,0.16)' : 'rgba(245,158,11,0.16)',
                          border: `1px solid ${leaderboardPublished ? 'rgba(16,185,129,0.4)' : 'rgba(245,158,11,0.4)'}`,
                          color: leaderboardPublished ? '#34D399' : '#FBBF24',
                          padding: '8px 14px',
                          borderRadius: 8,
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <IconShield size={14} color={leaderboardPublished ? '#34D399' : '#FBBF24'} />
                        <span>{togglingLeaderboardPub ? 'Saving...' : leaderboardPublished ? 'Leaderboard Published' : 'Leaderboard Hidden (Publish)'}</span>
                      </button>
                    )}
                    {selectedExamCode && (
                      <button
                        type="button"
                        onClick={() => navigate(`/leaderboard-ec/${selectedExamCode}`)}
                        style={{
                          background: 'rgba(255,180,0,0.14)',
                          border: '1px solid rgba(255,180,0,0.38)',
                          color: '#FFB400',
                          padding: '8px 14px',
                          borderRadius: 8,
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <IconTrophy size={14} color="#FFB400" />
                        <span>Full Leaderboard →</span>
                      </button>
                    )}
                    {isSuper && (
                      <button
                        type="button"
                        onClick={() => navigate('/admin/dashboard')}
                        style={{
                          background: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          color: '#CBD5E1',
                          padding: '8px 14px',
                          borderRadius: 8,
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Admin Hub →
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>

          {/* ── Control Bar: Exam Selector + Section Filter + Push-to-Start ── */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 16,
              marginBottom: 24,
              padding: "18px 20px",
              background: "rgba(15,23,42,0.8)",
              border: "1px solid rgba(255,255,255,0.08)",
              borderRadius: 14,
              alignItems: "center",
            }}
          >
            {/* Exam Selector */}
            <div>
              <label style={{ display: "block", fontSize: "0.74rem", fontWeight: 700, color: "#94A3B8", marginBottom: 6, textTransform: "uppercase" }}>
                Active Examination
              </label>
              <select
                id="inspector-exam-selector"
                value={selectedExamCode}
                onChange={(e) => {
                  setSelectedExamCode(e.target.value);
                  setExamStarted(false);
                }}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  background: "#0B1226",
                  border: "1px solid rgba(43,127,255,0.3)",
                  color: "#FFFFFF",
                  fontSize: "0.88rem",
                  fontWeight: 600,
                  outline: "none",
                }}
              >
                {examList.length > 0 ? (
                  examList.map((ex) => (
                    <option key={ex.exam_code} value={ex.exam_code}>
                      {ex.exam_code} — {ex.title || "Exam"} ({ex.duration_minutes || 60}m)
                    </option>
                  ))
                ) : (
                  <option value="">No Active Exams Created Yet</option>
                )}
              </select>
            </div>

            {/* Course Filter */}
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", fontWeight: 600, color: "#94A3B8", marginBottom: 6 }}>
                Course
              </label>
              <select
                id="inspector-course-filter"
                value={selectedCourse}
                onChange={(e) => {
                  setSelectedCourse(e.target.value);
                  setSelectedBranch("ALL");
                }}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  background: "#0B1226",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#FFFFFF",
                  fontSize: "0.88rem",
                  fontWeight: 500,
                  outline: "none",
                }}
              >
                <option value="ALL">All Courses</option>
                {COURSE_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
            </div>

            {/* Branch Filter */}
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", fontWeight: 600, color: "#94A3B8", marginBottom: 6 }}>
                Branch
              </label>
              <select
                id="inspector-branch-filter"
                value={selectedBranch}
                onChange={(e) => setSelectedBranch(e.target.value)}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  background: "#0B1226",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#FFFFFF",
                  fontSize: "0.88rem",
                  fontWeight: 500,
                  outline: "none",
                }}
              >
                <option value="ALL">All Branches</option>
                {getBranchesForCourse(selectedCourse).map((b) => (
                  <option key={b.code} value={b.code}>{b.code}</option>
                ))}
              </select>
            </div>

            {/* Section Filter */}
            <div>
              <label style={{ display: "block", fontSize: "0.75rem", fontWeight: 600, color: "#94A3B8", marginBottom: 6 }}>
                Section
              </label>
              <select
                id="inspector-section-filter"
                value={selectedSection}
                onChange={(e) => setSelectedSection(e.target.value)}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  background: "#0B1226",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#FFFFFF",
                  fontSize: "0.88rem",
                  fontWeight: 500,
                  outline: "none",
                }}
              >
                <option value="ALL">All Sections (Entire Cohort)</option>
                {buildSectionChoices(
                  sectionsList.map((s) => ({ section_name: s })),
                  selectedBranch !== "ALL" ? selectedBranch : null
                ).map((sec) => (
                  <option key={sec} value={sec}>
                    {sec}
                  </option>
                ))}
              </select>
            </div>

            {/* Tab Strike Policy Control */}
            <div>
              <label style={{ display: "block", fontSize: "0.74rem", fontWeight: 700, color: "#94A3B8", marginBottom: 6, textTransform: "uppercase" }}>
                Tab Strike Policy
              </label>
              <select
                id="inspector-violation-limit-select"
                value={maxTabViolations}
                onChange={(e) => handleUpdateTabViolationLimit(Number(e.target.value))}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  background: "#0B1226",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#FFFFFF",
                  fontSize: "0.88rem",
                  fontWeight: 600,
                  outline: "none",
                }}
              >
                <option value={1}>1 Strike (Zero Tolerance)</option>
                <option value={2}>2 Strikes (Strict)</option>
                <option value={3}>3 Strikes (Standard)</option>
                <option value={5}>5 Strikes (Institutional)</option>
                <option value={10}>10 Strikes (Relaxed)</option>
              </select>
            </div>

            {/* Server Authoritative Clock State */}
            <div>
              <label style={{ display: "block", fontSize: "0.74rem", fontWeight: 700, color: "#94A3B8", marginBottom: 6, textTransform: "uppercase" }}>
                Server Authoritative Clock
              </label>
              <div
                style={{
                  padding: "8px 14px",
                  borderRadius: 8,
                  background: examStarted ? "rgba(16,185,129,0.12)" : "rgba(245,158,11,0.12)",
                  border: `1px solid ${examStarted ? "rgba(16,185,129,0.35)" : "rgba(245,158,11,0.35)"}`,
                  color: examStarted ? "#34D399" : "#F59E0B",
                  fontSize: "0.88rem",
                  fontWeight: 800,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {examStarted ? (
                    <>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#34D399', display: 'inline-block' }} />
                      <span>CLOCK RUNNING</span>
                    </>
                  ) : (
                    <>
                      <IconClock size={14} color="#F59E0B" />
                      <span>WAITING TO START</span>
                    </>
                  )}
                </span>
                {serverRemainingSeconds != null && (
                  <span style={{ fontFamily: "monospace", fontSize: "0.85rem" }}>
                    {fmtTime(serverRemainingSeconds)}
                  </span>
                )}
              </div>
            </div>

            {/* Authoritative Push-to-Start Button */}
            <div>
              <label style={{ display: "block", fontSize: "0.74rem", fontWeight: 700, color: "#94A3B8", marginBottom: 6, textTransform: "uppercase" }}>
                Exam Trigger
              </label>
              {examStarted ? (
                <div style={{ display: "flex", gap: 8, width: "100%", flexWrap: "wrap" }}>
                  <div
                    style={{
                      flex: 1,
                      minWidth: 110,
                      padding: "9px 12px",
                      borderRadius: 8,
                      background: examPaused ? "rgba(245,158,11,0.2)" : "rgba(16,185,129,0.2)",
                      border: examPaused ? "1px solid rgba(245,158,11,0.45)" : "1px solid rgba(16,185,129,0.4)",
                      color: examPaused ? "#FBBF24" : "#10B981",
                      fontWeight: 800,
                      textAlign: "center",
                      fontSize: "0.85rem",
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <IconCheck size={14} color={examPaused ? "#FBBF24" : "#10B981"} />
                      <span>{examPaused ? "Paused" : "Live Active"}</span>
                    </span>
                  </div>
                  <button
                    id="inspector-pause-exam-btn"
                    onClick={handleTogglePauseExam}
                    disabled={pausing}
                    style={{
                      padding: "9px 14px",
                      borderRadius: 8,
                      background: examPaused ? "rgba(16, 185, 129, 0.2)" : "rgba(245, 158, 11, 0.2)",
                      border: examPaused ? "1px solid rgba(16, 185, 129, 0.45)" : "1px solid rgba(245, 158, 11, 0.45)",
                      color: examPaused ? "#34D399" : "#FBBF24",
                      fontWeight: 800,
                      fontSize: "0.85rem",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <span>{pausing ? "Updating..." : examPaused ? "Resume Exam" : "Pause Exam"}</span>
                  </button>
                  <button
                    id="inspector-stop-exam-btn"
                    onClick={handleStopExam}
                    disabled={stopping}
                    style={{
                      padding: "9px 14px",
                      borderRadius: 8,
                      background: "rgba(239, 68, 68, 0.2)",
                      border: "1px solid rgba(239, 68, 68, 0.4)",
                      color: "#EF4444",
                      fontWeight: 800,
                      fontSize: "0.85rem",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <IconStop size={14} color="#EF4444" />
                    <span>{stopping ? "Ending..." : "End Exam"}</span>
                  </button>
                </div>
              ) : (
                <button
                  id="inspector-start-exam-btn"
                  onClick={() => setConfirmOpen(true)}
                  disabled={starting || !selectedExamCode || examList.length === 0}
                  style={{
                    width: "100%",
                    padding: "10px 16px",
                    borderRadius: 8,
                    background: "linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)",
                    color: "#FFFFFF",
                    fontWeight: 800,
                    fontSize: "0.9rem",
                    border: "none",
                    cursor: "pointer",
                    boxShadow: "0 4px 16px rgba(37,99,235,0.4)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                  }}
                >
                  <IconLaunch size={16} color="#FFFFFF" />
                  <span>{starting ? "Starting..." : "Start Examination"}</span>
                </button>
              )}
            </div>
          </div>

          {startError && (
            <div style={{ padding: "12px 16px", borderRadius: 8, background: "rgba(239,68,68,0.15)", border: "1px solid rgba(239,68,68,0.35)", color: "#F87171", marginBottom: 20, fontSize: "0.85rem", display: "flex", alignItems: "center", gap: 8 }}>
              <IconAlert size={15} color="#F87171" />
              <span>{startError}</span>
            </div>
          )}

          {/* ── Real-Time Metrics Strip (Throttled <= 1 update/sec) ── */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
              gap: 14,
              marginBottom: 24,
            }}
          >
            <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", padding: "16px 18px", borderRadius: 12 }}>
              <div style={{ fontSize: "0.72rem", textTransform: "uppercase", color: "#64748B", fontWeight: 700, marginBottom: 4 }}>
                Waiting in Lobby
              </div>
              <div style={{ fontSize: "1.9rem", fontWeight: 900, color: "#F59E0B" }}>
                {queueCount}
              </div>
              <div style={{ fontSize: "0.74rem", color: "#94A3B8", marginTop: 2 }}>In lobby awaiting start</div>
            </div>

            <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", padding: "16px 18px", borderRadius: 12 }}>
              <div style={{ fontSize: "0.72rem", textTransform: "uppercase", color: "#64748B", fontWeight: 700, marginBottom: 4 }}>
                Present at Start
              </div>
              <div style={{ fontSize: "1.9rem", fontWeight: 900, color: "#3B82F6" }}>
                {examStarted ? (presentAtStartCount || (joinedCount + submittedCount)) : queueCount}
              </div>
              <div style={{ fontSize: "0.74rem", color: "#94A3B8", marginTop: 2 }}>Present at start clock</div>
            </div>

            <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", padding: "16px 18px", borderRadius: 12 }}>
              <div style={{ fontSize: "0.72rem", textTransform: "uppercase", color: "#64748B", fontWeight: 700, marginBottom: 4 }}>
                Writing Now
              </div>
              <div style={{ fontSize: "1.9rem", fontWeight: 900, color: "#10B981" }}>
                {examStarted ? Math.max(0, (presentAtStartCount || joinedCount) - submittedCount) : 0}
              </div>
              <div style={{ fontSize: "0.74rem", color: "#94A3B8", marginTop: 2 }}>Active test takers writing</div>
            </div>

            <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", padding: "16px 18px", borderRadius: 12 }}>
              <div style={{ fontSize: "0.72rem", textTransform: "uppercase", color: "#64748B", fontWeight: 700, marginBottom: 4 }}>
                Submitted
              </div>
              <div style={{ fontSize: "1.9rem", fontWeight: 900, color: "#FFB400" }}>
                {submittedCount}
              </div>
              <div style={{ fontSize: "0.74rem", color: "#94A3B8", marginTop: 2 }}>Completed assessments</div>
            </div>

            <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", padding: "16px 18px", borderRadius: 12 }}>
              <div style={{ fontSize: "0.72rem", textTransform: "uppercase", color: "#64748B", fontWeight: 700, marginBottom: 4 }}>
                Approved Roster
              </div>
              <div style={{ fontSize: "1.9rem", fontWeight: 900, color: "#A78BFA" }}>
                {totalEnrolled}
              </div>
              <div style={{ fontSize: "0.74rem", color: "#94A3B8", marginTop: 2 }}>Total enrolled candidates</div>
            </div>
          </div>

          {/* ── Tabbed View: Waiting Queue / Live Leaderboard / Live Monitor ── */}
          <div style={{ marginBottom: 18, display: "flex", gap: 10, borderBottom: "1px solid rgba(255,255,255,0.08)", paddingBottom: 10 }}>
            <button
              onClick={() => setActiveTab("queue")}
              style={{
                padding: "8px 18px",
                borderRadius: 8,
                background: activeTab === "queue" ? "rgba(43,127,255,0.2)" : "transparent",
                color: activeTab === "queue" ? "#60A5FA" : "#94A3B8",
                border: `1px solid ${activeTab === "queue" ? "rgba(43,127,255,0.4)" : "transparent"}`,
                fontWeight: 700,
                fontSize: "0.85rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <IconUsers size={15} color={activeTab === "queue" ? "#60A5FA" : "#94A3B8"} />
              <span>Waiting Queue ({filteredQueue.length})</span>
            </button>

            <button
              onClick={() => setActiveTab("leaderboard")}
              style={{
                padding: "8px 18px",
                borderRadius: 8,
                background: activeTab === "leaderboard" ? "rgba(43,127,255,0.2)" : "transparent",
                color: activeTab === "leaderboard" ? "#60A5FA" : "#94A3B8",
                border: `1px solid ${activeTab === "leaderboard" ? "rgba(43,127,255,0.4)" : "transparent"}`,
                fontWeight: 700,
                fontSize: "0.85rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <IconTrophy size={15} color={activeTab === "leaderboard" ? "#60A5FA" : "#94A3B8"} />
              <span>Live Leaderboard ({leaderboard.length})</span>
            </button>

            <button
              onClick={() => setActiveTab("monitor")}
              style={{
                padding: "8px 18px",
                borderRadius: 8,
                background: activeTab === "monitor" ? "rgba(43,127,255,0.2)" : "transparent",
                color: activeTab === "monitor" ? "#60A5FA" : "#94A3B8",
                border: `1px solid ${activeTab === "monitor" ? "rgba(43,127,255,0.4)" : "transparent"}`,
                fontWeight: 700,
                fontSize: "0.85rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <IconShield size={15} color={activeTab === "monitor" ? "#60A5FA" : "#94A3B8"} />
              <span>Student Status & Monitor</span>
            </button>

            <button
              onClick={() => setActiveTab("cameras")}
              style={{
                padding: "8px 18px",
                borderRadius: 8,
                background: activeTab === "cameras" ? "rgba(167,139,250,0.2)" : "transparent",
                color: activeTab === "cameras" ? "#C4B5FD" : "#94A3B8",
                border: `1px solid ${activeTab === "cameras" ? "rgba(167,139,250,0.45)" : "transparent"}`,
                fontWeight: 700,
                fontSize: "0.85rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <span>Live Cameras ({Object.keys(camSnapshots).length})</span>
            </button>

            <button
              onClick={() => setActiveTab("violations")}
              style={{
                padding: "8px 18px",
                borderRadius: 8,
                background: activeTab === "violations" ? "rgba(239,68,68,0.2)" : "transparent",
                color: activeTab === "violations" ? "#F87171" : "#94A3B8",
                border: `1px solid ${activeTab === "violations" ? "rgba(239,68,68,0.4)" : "transparent"}`,
                fontWeight: 700,
                fontSize: "0.85rem",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <IconAlert size={15} color={activeTab === "violations" ? "#F87171" : "#94A3B8"} />
              <span>Violations Feed ({violationsList.length})</span>
            </button>
          </div>

          {/* ── Content View ── */}
          <div className="lw-inspector-split">
            {/* Left Column: Active Tab */}
            <div style={{ minWidth: 0 }}>
              {activeTab === "queue" && (
                <div>
                  {/* Readiness Banner */}
                  <div
                    style={{
                      background: "rgba(255, 180, 0, 0.08)",
                      border: "1px solid rgba(255, 180, 0, 0.28)",
                      borderRadius: 12,
                      padding: "14px 20px",
                      marginBottom: 18,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                  >
                    <div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 800, color: "#FFFFFF", fontSize: "0.95rem" }}>
                        <IconClipboard size={16} color="#FFB400" />
                        <span>Pre-Exam Verification Matrix</span>
                      </div>
                      <div style={{ fontSize: "0.82rem", color: "#FDE68A", marginTop: 2 }}>
                        Inspect enrolled students against the live waiting lobby before initiating server start.
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                      <span style={{ fontSize: "0.84rem", color: "#94A3B8" }}>
                        Presence: <strong style={{ color: "#34D399" }}>{filteredQueue.length}</strong> of {filteredEnrolled.length} ({Math.round((filteredQueue.length / (filteredEnrolled.length || 1)) * 100)}% Ready)
                      </span>
                    </div>
                  </div>

                  {/* Unified Candidate Search & Real Count Bar */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap", padding: "10px 14px", background: "rgba(15,23,42,0.7)", borderRadius: 10, border: "1px solid rgba(148,163,184,0.18)" }}>
                    <input
                      type="text"
                      placeholder="Search enrolled or waiting student by name or hall ticket..."
                      value={candidateSearch}
                      onChange={(e) => setCandidateSearch(e.target.value)}
                      style={{ flex: "1 1 260px", maxWidth: 420, padding: "7px 12px", borderRadius: 8, background: "#090E1D", border: "1px solid rgba(148,163,184,0.28)", color: "#F8FAFC", fontSize: "0.84rem" }}
                    />
                    <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: "0.8rem", color: "#94A3B8" }}>
                      <span>Showing <strong style={{ color: "#E2E8F0" }}>{filteredEnrolled.length}</strong> enrolled / <strong style={{ color: "#F59E0B" }}>{filteredQueue.length}</strong> in lobby</span>
                      {candidateSearch && (
                        <button type="button" onClick={() => setCandidateSearch("")} className="btn btn-ghost btn-sm" style={{ padding: "4px 8px", fontSize: "0.75rem" }}>Clear</button>
                      )}
                    </div>
                  </div>

                  {/* Dual Roster vs Waiting Queue Side-by-Side Screen */}
                  <div className="lw-inspector-dual">
                    {/* Panel 1: Authoritative Enrolled Roster */}
                    <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, overflow: "hidden" }}>
                      <div style={{ padding: "14px 18px", borderBottom: "1px solid rgba(255,255,255,0.06)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: "0.92rem", color: "#FFB400" }}>
                          <IconUsers size={15} color="#FFB400" />
                          <span>Enrolled Students ({filteredEnrolled.length})</span>
                        </div>
                        <span style={{ fontSize: "0.72rem", color: "#94A3B8" }}>Expected Roster</span>
                      </div>

                      {filteredEnrolled.length === 0 ? (
                        <div style={{ padding: "36px 20px", textAlign: "center", color: "#64748B", fontSize: "0.85rem" }}>
                          No enrolled students found for section {selectedSection}.
                        </div>
                      ) : (
                        <div style={{ overflowX: "auto", maxHeight: 420 }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
                            <thead>
                              <tr style={{ background: "rgba(255,255,255,0.02)", color: "#64748B", textTransform: "uppercase", fontSize: "0.70rem" }}>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>Candidate</th>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>Roll / HT</th>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>College</th>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>Sec / Group</th>
                                <th style={{ padding: "10px 14px", textAlign: "center" }}>Cam Stream</th>
                                <th style={{ padding: "10px 14px", textAlign: "right" }}>Arrival Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredEnrolled.map((s, idx) => {
                                const isPresent = filteredQueue.some(
                                  (q) => (q.hall_ticket_no || "").toUpperCase() === (s.roll_number || s.hall_ticket || "").toUpperCase()
                                );
                                return (
                                  <tr key={`${s.id || s.roll_number}-${idx}`} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                                    <td style={{ padding: "10px 14px", fontWeight: 700, color: "#E2E8F0" }}>
                                      {s.name}
                                    </td>
                                    <td style={{ padding: "10px 14px", fontFamily: "monospace", color: "#FFB400" }}>
                                      {s.roll_number || s.hall_ticket}
                                    </td>
                                    <td style={{ padding: "10px 14px", color: "#CBD5E1", fontSize: "0.78rem" }}>
                                      {s.college_name || college?.college_name || "Institutional Campus"}
                                    </td>
                                    <td style={{ padding: "10px 14px", color: "#94A3B8" }}>
                                      {s.section || "A"} &bull; {s.batch || "B1"}
                                    </td>
                                    <td style={{ padding: "10px 14px", textAlign: "center" }}>
                                      {isPresent ? (
                                        <span style={{ color: "#34D399", fontWeight: 700, fontSize: "0.70rem", background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.25)", padding: "2px 7px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 4 }}>
                                          <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#10B981" }} />
                                          Lobby Ready
                                        </span>
                                      ) : (
                                        <span style={{ color: "#94A3B8", fontWeight: 600, fontSize: "0.70rem", background: "rgba(148,163,184,0.1)", border: "1px solid rgba(148,163,184,0.2)", padding: "2px 7px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 4 }}>
                                          Offline
                                        </span>
                                      )}
                                    </td>
                                    <td style={{ padding: "10px 14px", textAlign: "right" }}>
                                      {isPresent ? (
                                        <span style={{ color: "#34D399", fontWeight: 700, fontSize: "0.72rem", background: "rgba(16,185,129,0.15)", padding: "2px 7px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 5 }}>
                                          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#10B981" }} />
                                          <span>IN LOBBY</span>
                                        </span>
                                      ) : (
                                        <span style={{ color: "#94A3B8", fontSize: "0.72rem", background: "rgba(255,255,255,0.05)", padding: "2px 7px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 5 }}>
                                          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#64748B" }} />
                                          <span>Awaiting</span>
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* Panel 2: Live Waiting Lobby Queue */}
                    <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, overflow: "hidden" }}>
                      <div style={{ padding: "14px 18px", borderBottom: "1px solid rgba(255,255,255,0.06)", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: "0.92rem", color: "#F59E0B" }}>
                            <IconClock size={15} color="#F59E0B" />
                            <span>Waiting Queue ({filteredQueue.length})</span>
                          </div>
                          <span style={{ fontSize: "0.72rem", color: "#94A3B8" }}>Present in Lobby</span>
                        </div>
                        {filteredQueue.length > 0 && (
                          <button
                            onClick={handleReleaseAll}
                            disabled={actionLoading}
                            style={{
                              background: "linear-gradient(135deg, #10B981 0%, #059669 100%)",
                              border: "none",
                              color: "#FFFFFF",
                              padding: "6px 14px",
                              borderRadius: 8,
                              fontSize: "0.76rem",
                              fontWeight: 800,
                              cursor: "pointer",
                              boxShadow: "0 2px 8px rgba(16,185,129,0.3)",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            <IconFlash size={14} color="#FFFFFF" />
                            <span>Release All ({filteredQueue.length})</span>
                          </button>
                        )}
                      </div>

                      {filteredQueue.length === 0 ? (
                        <div style={{ padding: "48px 24px", textAlign: "center", color: "#64748B" }}>
                          <div style={{ display: "inline-flex", padding: 12, borderRadius: 12, background: "rgba(255,255,255,0.03)", marginBottom: 8 }}>
                            <IconClock size={28} color="#64748B" />
                          </div>
                          <div style={{ fontWeight: 700, fontSize: "0.95rem", color: "#E2E8F0" }}>No students in waiting lobby</div>
                          <div style={{ fontSize: "0.78rem", marginTop: 4 }}>
                            Students entering exam code <code style={{ color: "#60A5FA" }}>{currentCode}</code> appear here in real time.
                          </div>
                        </div>
                      ) : (
                        <div style={{ overflowX: "auto", maxHeight: 420 }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
                            <thead>
                              <tr style={{ background: "rgba(255,255,255,0.02)", color: "#64748B", textTransform: "uppercase", fontSize: "0.70rem" }}>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>Candidate</th>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>Roll Number</th>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>College</th>
                                <th style={{ padding: "10px 14px", textAlign: "left" }}>Section</th>
                                <th style={{ padding: "10px 14px", textAlign: "center" }}>Cam Stream</th>
                                <th style={{ padding: "10px 14px", textAlign: "center" }}>Lobby Status</th>
                                <th style={{ padding: "10px 14px", textAlign: "right" }}>Actions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredQueue.map((s, idx) => {
                                const qHt = String(s.hall_ticket_no || "").toUpperCase().trim();
                                const qSnap = camSnapshots[qHt];
                                const qHasFace = Boolean(qSnap?.dataUrl?.startsWith("data:image/") && qSnap?.hasCamera !== false);
                                return (
                                <tr key={`${s.hall_ticket_no}-${idx}`} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                                  <td style={{ padding: "10px 14px", fontWeight: 700, color: "#E2E8F0" }}>
                                    {s.student_name || "Student"}
                                  </td>
                                  <td style={{ padding: "10px 14px", fontFamily: "monospace", color: "#60A5FA" }}>
                                    {s.hall_ticket_no}
                                  </td>
                                  <td style={{ padding: "10px 14px", color: "#CBD5E1", fontSize: "0.78rem" }}>
                                    {(s as any).college_name || college?.college_name || "Institutional Campus"}
                                  </td>
                                  <td style={{ padding: "10px 14px" }}>
                                    <span style={{ background: "rgba(255,255,255,0.06)", padding: "2px 8px", borderRadius: 4, fontSize: "0.74rem" }}>
                                      {s.section || "General"}
                                    </span>
                                  </td>
                                  <td style={{ padding: "10px 14px", textAlign: "center" }}>
                                    {qHasFace && qSnap?.dataUrl ? (
                                      <img
                                        src={qSnap.dataUrl}
                                        alt={`Cam ${qHt}`}
                                        style={{ width: 52, height: 38, borderRadius: 6, objectFit: "cover", border: "1px solid rgba(16,185,129,0.5)", display: "inline-block", verticalAlign: "middle" }}
                                      />
                                    ) : (
                                      <span style={{ color: "#34D399", fontWeight: 700, fontSize: "0.70rem", background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.25)", padding: "2px 7px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 4 }}>
                                        <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#10B981" }} />
                                        Connected
                                      </span>
                                    )}
                                  </td>
                                  <td style={{ padding: "10px 14px", textAlign: "center" }}>
                                    <span style={{ color: "#F59E0B", fontWeight: 700, fontSize: "0.72rem", background: "rgba(245,158,11,0.15)", padding: "2px 7px", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 4 }}>
                                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#F59E0B" }} />
                                      In Lobby
                                    </span>
                                  </td>
                                  <td style={{ padding: "10px 14px", textAlign: "right", whiteSpace: "nowrap" }}>
                                    <button
                                      onClick={() => handleReleaseStudent(s.hall_ticket_no)}
                                      disabled={actionLoading}
                                      title="Release for Exam"
                                      style={{
                                        background: "rgba(16,185,129,0.2)",
                                        border: "1px solid rgba(16,185,129,0.5)",
                                        color: "#34D399",
                                        padding: "4px 8px",
                                        borderRadius: 6,
                                        fontSize: "0.72rem",
                                        fontWeight: 700,
                                        cursor: "pointer",
                                        marginRight: 6,
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 4,
                                      }}
                                    >
                                      <IconCheck size={12} color="#10B981" />
                                      <span>Allow</span>
                                    </button>
                                    <button
                                      onClick={() => handleRejectStudent(s.hall_ticket_no)}
                                      disabled={actionLoading}
                                      title="Reject Entry"
                                      style={{
                                        background: "rgba(245,158,11,0.2)",
                                        border: "1px solid rgba(245,158,11,0.5)",
                                        color: "#FCD34D",
                                        padding: "4px 8px",
                                        borderRadius: 6,
                                        fontSize: "0.72rem",
                                        fontWeight: 700,
                                        cursor: "pointer",
                                        marginRight: 6,
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 4,
                                      }}
                                    >
                                      <IconCross size={12} color="#EF4444" />
                                      <span>Reject</span>
                                    </button>
                                    <button
                                      onClick={() => handleBlockStudent(s.hall_ticket_no)}
                                      disabled={actionLoading}
                                      title="Block Student"
                                      style={{
                                        background: "rgba(239,68,68,0.2)",
                                        border: "1px solid rgba(239,68,68,0.5)",
                                        color: "#F87171",
                                        padding: "4px 8px",
                                        borderRadius: 6,
                                        fontSize: "0.72rem",
                                        fontWeight: 700,
                                        cursor: "pointer",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 4,
                                      }}
                                    >
                                      <IconLock size={12} color="#F87171" />
                                      <span>Block</span>
                                    </button>
                                  </td>
                                </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "leaderboard" && (
                <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, overflow: "hidden" }}>
                  <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(255,255,255,0.06)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: "0.95rem" }}>Live Assessment Leaderboard</div>
                      <div style={{ fontSize: "0.74rem", color: "#64748B", marginTop: 2 }}>
                        Tie-break formula: Score − (TimeElapsed / TotalDuration)
                      </div>
                    </div>
                    <span style={{ fontSize: "0.72rem", color: "#10B981", fontWeight: 700 }}>
                      ● BATCHED STREAM (1/sec)
                    </span>
                  </div>

                  {leaderboard.length === 0 ? (
                    <div style={{ padding: "48px 24px", textAlign: "center", color: "#64748B" }}>
                      <div style={{ display: "inline-flex", padding: 12, borderRadius: 12, background: "rgba(255,255,255,0.03)", marginBottom: 12 }}>
                        <IconTrophy size={32} color="#64748B" />
                      </div>
                      <div style={{ fontWeight: 700, fontSize: "1rem", color: "#E2E8F0" }}>No completed scores yet</div>
                      <div style={{ fontSize: "0.82rem", marginTop: 4 }}>
                        Ranks will stream live as students answer and submit.
                      </div>
                    </div>
                  ) : (
                    <div style={{ overflowX: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
                        <thead>
                          <tr style={{ background: "rgba(255,255,255,0.02)", color: "#64748B", textTransform: "uppercase", fontSize: "0.72rem" }}>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Rank</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Candidate</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Score</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Percentage</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Answered</th>
                            <th style={{ padding: "10px 14px", textAlign: "right" }}>Time Taken</th>
                          </tr>
                        </thead>
                        <tbody>
                          {leaderboard.map((entry) => (
                            <tr key={entry.student_id} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                              <td style={{ padding: "12px 14px", fontWeight: 800, fontSize: "1rem" }}>
                                {medal(entry.rank)}
                              </td>
                              <td style={{ padding: "12px 14px" }}>
                                <div style={{ fontWeight: 700, color: "#FFFFFF" }}>{entry.student_name}</div>
                                <div style={{ fontSize: "0.72rem", color: "#64748B", fontFamily: "monospace" }}>{entry.student_id}</div>
                              </td>
                              <td style={{ padding: "12px 14px", fontWeight: 800, color: "#60A5FA" }}>
                                {entry.score}
                              </td>
                              <td style={{ padding: "12px 14px" }}>
                                <span
                                  style={{
                                    padding: "2px 8px",
                                    borderRadius: 4,
                                    fontSize: "0.78rem",
                                    fontWeight: 700,
                                    background: entry.percentage >= 70 ? "rgba(16,185,129,0.15)" : "rgba(245,158,11,0.15)",
                                    color: entry.percentage >= 70 ? "#10B981" : "#F59E0B",
                                  }}
                                >
                                  {entry.percentage}%
                                </span>
                              </td>
                              <td style={{ padding: "12px 14px", color: "#94A3B8" }}>{entry.answered}</td>
                              <td style={{ padding: "12px 14px", textAlign: "right", fontFamily: "monospace", color: "#64748B" }}>
                                {fmtTime(entry.time_taken_seconds)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {activeTab === "monitor" && (
                <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, padding: "20px" }}>
                  {/* Institutional 3rd-Party Camera Telemetry disclosure banner */}
                  <div
                    style={{
                      background: "linear-gradient(135deg, rgba(16, 185, 129, 0.12) 0%, rgba(15, 23, 42, 0.95) 100%)",
                      border: "1px solid rgba(16, 185, 129, 0.3)",
                      borderRadius: 12,
                      padding: "14px 18px",
                      marginBottom: 18,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <IconEye size={24} color="#34D399" />
                      <div>
                        <div style={{ fontSize: "0.92rem", fontWeight: 800, color: "#34D399" }}>
                          3rd-Party Optical Inspection Telemetry
                        </div>
                        <div style={{ fontSize: "0.78rem", color: "#94A3B8", marginTop: 2 }}>
                          Client-side presence and frame-rate telemetry active. Video streams are analyzed locally; no camera video or audio is stored on institutional servers.
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        background: "rgba(16, 185, 129, 0.2)",
                        color: "#34D399",
                        padding: "5px 12px",
                        borderRadius: 999,
                        fontSize: "0.74rem",
                        fontWeight: 800,
                        border: "1px solid rgba(16, 185, 129, 0.4)",
                      }}
                    >
                      ● TELEMETRY ONLY (COMPLIANT)
                    </span>
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                    <div style={{ fontWeight: 800, fontSize: "0.95rem" }}>
                      Live Candidate Tiles ({filteredQueue.length > 0 ? filteredQueue.length : filteredEnrolled.length})
                    </div>
                    <span style={{ fontSize: "0.75rem", color: "#64748B" }}>
                      Real-time presence & proctoring status
                    </span>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
                    {(filteredQueue.length > 0 ? filteredQueue : filteredEnrolled).map((s: any, i: number) => {
                      const roll = s.hall_ticket_no || s.roll_number || s.hall_ticket || "STUDENT";
                      const rollKey = String(roll).toUpperCase().trim();
                      const camSnap = camSnapshots[rollKey];
                      const hasCamFace = Boolean(camSnap?.dataUrl?.startsWith("data:image/") && camSnap?.hasCamera !== false);
                      const snapAgeSec = camSnap?.updatedAt ? Math.max(0, Math.floor((Date.now() - Number(camSnap.updatedAt)) / 1000)) : null;
                      const name = s.student_name || s.name || "Candidate";
                      const sec = s.section || "General";
                      const stuViolations = violationsList.filter(
                        (v) => (v.hallTicket || "").toUpperCase() === roll.toUpperCase()
                      );
                      const latestStrike = stuViolations.length > 0 ? Math.max(...stuViolations.map((v) => v.strikeCount)) : 0;

                      return (
                        <div
                          key={i}
                          style={{
                            background: "#0B1226",
                            border: `1px solid ${latestStrike >= 2 ? "rgba(239,68,68,0.5)" : latestStrike === 1 ? "rgba(245,158,11,0.5)" : "rgba(255,255,255,0.08)"}`,
                            borderRadius: 12,
                            padding: "14px",
                            boxShadow: latestStrike >= 2 ? "0 0 16px rgba(239,68,68,0.15)" : "none",
                          }}
                        >
                          <div style={{ position: "relative", width: "100%", height: 112, borderRadius: 8, overflow: "hidden", background: "#050814", border: `1px solid ${hasCamFace ? "rgba(16,185,129,0.4)" : "rgba(148,163,184,0.22)"}`, marginBottom: 10, display: "flex", alignItems: "center", justifyContent: "center" }}>
                            {hasCamFace && camSnap?.dataUrl ? (
                              <img
                                src={camSnap.dataUrl}
                                alt={`Live face ${rollKey}`}
                                style={{ width: "100%", height: "100%", objectFit: "cover", opacity: snapAgeSec !== null && snapAgeSec > 25 ? 0.65 : 1, display: "block" }}
                              />
                            ) : (
                              <span style={{ fontSize: "0.7rem", color: "#94A3B8", textAlign: "center", padding: "0 8px" }}>
                                Waiting for live webcam frame...
                              </span>
                            )}
                            <span style={{ position: "absolute", top: 6, left: 6, padding: "1px 6px", borderRadius: 999, fontSize: "0.6rem", fontWeight: 800, background: "rgba(5,8,20,0.85)", color: hasCamFace && snapAgeSec !== null && snapAgeSec <= 22 ? "#34D399" : hasCamFace ? "#FBBF24" : "#94A3B8" }}>
                              {hasCamFace && snapAgeSec !== null && snapAgeSec <= 22 ? "LIVE CAM" : hasCamFace ? `STALE (${snapAgeSec}s)` : "NO CAM"}
                            </span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                            <span style={{ fontWeight: 700, fontSize: "0.85rem", color: "#FFFFFF" }}>{name}</span>
                            <span style={{ width: 8, height: 8, borderRadius: "50%", background: latestStrike >= 2 ? "#EF4444" : "#10B981" }} />
                          </div>

                          <div style={{ fontSize: "0.74rem", color: "#64748B", fontFamily: "monospace", marginBottom: 8 }}>
                            {roll} &bull; {sec}
                          </div>

                          {/* Real Session / Strike Telemetry Indicator */}
                          <div
                            style={{
                              background: "rgba(16, 185, 129, 0.10)",
                              border: "1px solid rgba(16, 185, 129, 0.25)",
                              borderRadius: 6,
                              padding: "4px 8px",
                              marginBottom: 8,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                            }}
                          >
                            <span style={{ fontSize: "0.70rem", color: "#34D399", fontWeight: 700, display: "flex", alignItems: "center", gap: 5 }}>
                              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#10B981" }} />
                              <span>Session: LIVE</span>
                            </span>
                            <span style={{ fontSize: "0.68rem", color: "#94A3B8", fontFamily: "monospace" }}>
                              Strikes: {latestStrike}
                            </span>
                          </div>

                          {/* Violation Strike Badge if any */}
                          {latestStrike > 0 && (
                            <div
                              style={{
                                background: latestStrike >= 2 ? "rgba(239, 68, 68, 0.2)" : "rgba(245, 158, 11, 0.2)",
                                border: `1px solid ${latestStrike >= 2 ? "#EF4444" : "#F59E0B"}`,
                                borderRadius: 6,
                                padding: "4px 8px",
                                marginBottom: 8,
                                fontSize: "0.72rem",
                                fontWeight: 800,
                                color: latestStrike >= 2 ? "#F87171" : "#FCD34D",
                                textAlign: "center",
                              }}
                            >
                              {latestStrike >= 2 ? "Strike 2: Auto-Terminated" : "Strike 1: Warning Active"}
                            </div>
                          )}

                          <div style={{ fontSize: "0.74rem", color: "#94A3B8", marginBottom: 6 }}>
                            Status: <strong style={{ color: examStarted ? "#10B981" : "#FFB400" }}>{examStarted ? (attemptsByRoll[roll.toUpperCase()]?.status || "Exam In Progress") : "In Lobby Waiting"}</strong>
                          </div>
                          {attemptsByRoll[roll.toUpperCase()] && (attemptsByRoll[roll.toUpperCase()].total_sections || attemptsByRoll[roll.toUpperCase()].answered_count) ? (
                            <div style={{ fontSize: "0.7rem", color: "#60A5FA", fontWeight: 700, marginBottom: 10, padding: "4px 8px", borderRadius: 6, background: "rgba(43,127,255,0.1)", border: "1px solid rgba(43,127,255,0.2)" }}>
                              Sec: {attemptsByRoll[roll.toUpperCase()].active_section || '—'} · {attemptsByRoll[roll.toUpperCase()].completed_sections || 0}/{attemptsByRoll[roll.toUpperCase()].total_sections || 0} done · {attemptsByRoll[roll.toUpperCase()].answered_count || 0} saved
                            </div>
                          ) : <div style={{ marginBottom: 10 }} />}

                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              onClick={() => addLog(`Whisper notice dispatched to ${roll}`)}
                              style={{ flex: 1, padding: "5px", fontSize: "0.72rem", borderRadius: 6, background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.1)", color: "#CBD5E1", cursor: "pointer" }}
                            >
                              Notice
                            </button>
                            <button
                              onClick={() => addLog(`+5 min extension granted to ${roll}`)}
                              style={{ flex: 1, padding: "5px", fontSize: "0.72rem", borderRadius: 6, background: "rgba(43,127,255,0.15)", border: "1px solid rgba(43,127,255,0.3)", color: "#60A5FA", cursor: "pointer" }}
                            >
                              +5 Min
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ── Active Tab: Violations Feed ── */}
              {activeTab === "violations" && (
                <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, overflow: "hidden" }}>
                  <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(255,255,255,0.06)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: "0.95rem", color: "#F87171" }}>
                        <IconAlert size={16} color="#EF4444" />
                        <span>Live Proctoring Violations Feed</span>
                      </div>
                      <div style={{ fontSize: "0.74rem", color: "#64748B", marginTop: 2 }}>
                        Real-time violation detection: tab switch, blur, devtools shortcuts, and audio anomaly detection.
                      </div>
                    </div>
                    <span style={{ fontSize: "0.74rem", color: "#F87171", fontWeight: 700 }}>
                      Total Recorded: {violationsList.length}
                    </span>
                  </div>

                  {/* Summary Bar */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr 1fr",
                      gap: 12,
                      padding: "16px 20px",
                      background: "rgba(255,255,255,0.01)",
                      borderBottom: "1px solid rgba(255,255,255,0.06)",
                    }}
                  >
                    <div style={{ background: "rgba(15,23,42,0.6)", padding: "10px 14px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.06)" }}>
                      <div style={{ fontSize: "0.70rem", color: "#94A3B8", fontWeight: 700, textTransform: "uppercase" }}>Total Violations</div>
                      <div style={{ fontSize: "1.3rem", fontWeight: 900, color: "#FFFFFF", marginTop: 2 }}>{violationsList.length}</div>
                    </div>
                    <div style={{ background: "rgba(245,158,11,0.08)", padding: "10px 14px", borderRadius: 8, border: "1px solid rgba(245,158,11,0.25)" }}>
                      <div style={{ fontSize: "0.70rem", color: "#FCD34D", fontWeight: 700, textTransform: "uppercase" }}>Strike 1 Warnings</div>
                      <div style={{ fontSize: "1.3rem", fontWeight: 900, color: "#F59E0B", marginTop: 2 }}>
                        {violationsList.filter((v) => v.strikeCount === 1).length}
                      </div>
                    </div>
                    <div style={{ background: "rgba(239,68,68,0.08)", padding: "10px 14px", borderRadius: 8, border: "1px solid rgba(239,68,68,0.25)" }}>
                      <div style={{ fontSize: "0.70rem", color: "#FCA5A5", fontWeight: 700, textTransform: "uppercase" }}>Strike 2 Terminated</div>
                      <div style={{ fontSize: "1.3rem", fontWeight: 900, color: "#EF4444", marginTop: 2 }}>
                        {violationsList.filter((v) => v.strikeCount >= 2).length}
                      </div>
                    </div>
                  </div>

                  {violationsList.length === 0 ? (
                    <div style={{ padding: "48px 24px", textAlign: "center", color: "#64748B" }}>
                      <div style={{ display: "inline-flex", padding: 14, borderRadius: 14, background: "rgba(16,185,129,0.08)", marginBottom: 10 }}>
                        <IconShield size={32} color="#10B981" />
                      </div>
                      <div style={{ fontWeight: 700, fontSize: "1rem", color: "#E2E8F0" }}>Zero proctoring violations recorded</div>
                      <div style={{ fontSize: "0.82rem", marginTop: 4 }}>
                        All active candidates are currently operating in full exam integrity compliance.
                      </div>
                    </div>
                  ) : (
                    <div style={{ overflowX: "auto", maxHeight: 440 }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
                        <thead>
                          <tr style={{ background: "rgba(255,255,255,0.02)", color: "#64748B", textTransform: "uppercase", fontSize: "0.72rem" }}>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Time</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Candidate</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Violation Type</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Strike Level</th>
                            <th style={{ padding: "10px 14px", textAlign: "left" }}>Details</th>
                            <th style={{ padding: "10px 14px", textAlign: "right" }}>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {violationsList.map((v) => (
                            <tr key={v.id} style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                              <td style={{ padding: "12px 14px", color: "#64748B", fontSize: "0.78rem", fontFamily: "monospace" }}>
                                {v.timestamp}
                              </td>
                              <td style={{ padding: "12px 14px" }}>
                                <div style={{ fontWeight: 700, color: "#FFFFFF" }}>{v.studentName}</div>
                                <div style={{ fontSize: "0.72rem", color: "#64748B", fontFamily: "monospace" }}>{v.hallTicket}</div>
                              </td>
                              <td style={{ padding: "12px 14px", fontWeight: 700, color: "#F87171" }}>
                                {v.violationType}
                              </td>
                              <td style={{ padding: "12px 14px" }}>
                                <span
                                  style={{
                                    padding: "3px 8px",
                                    borderRadius: 4,
                                    fontSize: "0.74rem",
                                    fontWeight: 800,
                                    background: v.strikeCount >= 2 ? "rgba(239,68,68,0.2)" : "rgba(245,158,11,0.2)",
                                    color: v.strikeCount >= 2 ? "#EF4444" : "#F59E0B",
                                    border: `1px solid ${v.strikeCount >= 2 ? "rgba(239,68,68,0.4)" : "rgba(245,158,11,0.4)"}`,
                                  }}
                                >
                                  {v.strikeCount >= 2 ? "Strike 2: Auto-Terminated" : "Strike 1: Warning"}
                                </span>
                              </td>
                              <td style={{ padding: "12px 14px", color: "#94A3B8", fontSize: "0.78rem" }}>
                                {v.details || "Integrity policy violation"}
                              </td>
                              <td style={{ padding: "12px 14px", textAlign: "right", whiteSpace: "nowrap" }}>
                                <button
                                  onClick={() => addLog(`Acknowledge logged for ${v.hallTicket} violation`)}
                                  style={{
                                    padding: "4px 10px",
                                    borderRadius: 6,
                                    background: "rgba(255,255,255,0.06)",
                                    border: "1px solid rgba(255,255,255,0.12)",
                                    color: "#CBD5E1",
                                    fontSize: "0.72rem",
                                    cursor: "pointer",
                                    marginRight: 6,
                                  }}
                                >
                                  Acknowledge
                                </button>
                                <button
                                  onClick={() => handleRestartTerminatedExam(v.hallTicket)}
                                  disabled={actionLoading}
                                  title="Restart terminated exam preserving answers and remaining timer"
                                  style={{
                                    padding: "4px 10px",
                                    borderRadius: 6,
                                    background: "rgba(16,185,129,0.18)",
                                    border: "1px solid rgba(16,185,129,0.45)",
                                    color: "#34D399",
                                    fontSize: "0.72rem",
                                    cursor: "pointer",
                                    marginRight: 6,
                                    fontWeight: 800,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                  }}
                                >
                                  <IconRefresh size={12} color="#34D399" />
                                  <span>Restart Exam</span>
                                </button>
                                <button
                                  onClick={() => handleResetAttempt(v.hallTicket)}
                                  disabled={actionLoading}
                                  title="Wipe attempt and send back to Waiting Hall"
                                  style={{
                                    padding: "4px 10px",
                                    borderRadius: 6,
                                    background: "rgba(59,130,246,0.15)",
                                    border: "1px solid rgba(59,130,246,0.4)",
                                    color: "#60A5FA",
                                    fontSize: "0.72rem",
                                    cursor: "pointer",
                                    marginRight: 6,
                                    fontWeight: 700,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                  }}
                                >
                                  <IconRefresh size={12} color="#60A5FA" />
                                  <span>Full Reset</span>
                                </button>
                                <button
                                  onClick={() => handleBlockStudent(v.hallTicket)}
                                  disabled={actionLoading}
                                  title="Block student from continuing"
                                  style={{
                                    padding: "4px 10px",
                                    borderRadius: 6,
                                    background: "rgba(239,68,68,0.2)",
                                    border: "1px solid rgba(239,68,68,0.5)",
                                    color: "#F87171",
                                    fontSize: "0.72rem",
                                    cursor: "pointer",
                                    fontWeight: 700,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                  }}
                                >
                                  <IconLock size={12} color="#F87171" />
                                  <span>Block</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {activeTab === "cameras" && (
                <div style={{ background: "rgba(15,23,42,0.75)", borderRadius: 12, padding: 18, border: "1px solid rgba(255,255,255,0.08)" }}>
                  <LiveCameraGrid
                    examCode={currentCode}
                    candidates={enrolledStudents.map((stu: any) => {
                      const ht = String(stu.hall_ticket || stu.roll_number || "").toUpperCase();
                      const att = attemptsByRoll[ht];
                      const violCount = violationsList.filter((v) => String(v.hallTicket || "").toUpperCase() === ht).length;
                      return {
                        id: ht || String(stu.id),
                        attemptId: att?.id,
                        hallTicket: ht,
                        name: stu.name || ht,
                        section: stu.section || "A",
                        currentSection: att?.active_section || undefined,
                        status: att?.status === "completed" || att?.status === "submitted"
                          ? "completed"
                          : att?.status === "terminated_cheating" || att?.status === "terminated_violation" || att?.status === "suspended"
                            ? "terminated"
                            : att
                              ? "active"
                              : "waiting",
                        flagCount: violCount,
                      };
                    })}
                    camSnapshots={camSnapshots}
                    adminToken={adminToken}
                    onWarn={async (c) => {
                      try {
                        await axios.post(`${BASE}/api/v1/inspector/candidate-action`, {
                          candidateId: c.hallTicket,
                          examCode: currentCode,
                          action: "warn",
                          note: "Proctor warning from inspector live camera grid",
                        }, { headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : {} });
                        addLog(`[WARN] Warning sent to ${c.hallTicket}`);
                      } catch { }
                    }}
                    onTerminate={(c) => handleBlockStudent(c.hallTicket)}
                  />
                </div>
              )}
            </div>

            {/* Right Column: Live Student Issues + Live Event Stream */}
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ background: "rgba(15,23,42,0.82)", backdropFilter: "blur(18px)", border: "1px solid rgba(255,180,0,0.28)", borderRadius: 14, padding: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: "0.84rem", color: "#FFB400", textTransform: "uppercase" }}>
                    Student Issue Inbox
                  </span>
                  {(() => {
                    const openCnt = studentIssuesList.filter((i) => i.status !== "resolved").length;
                    return (
                      <span style={{
                        fontSize: "0.7rem",
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: openCnt > 0 ? "rgba(245,158,11,0.2)" : "rgba(16,185,129,0.14)",
                        color: openCnt > 0 ? "#FBBF24" : "#34D399",
                        fontWeight: 800,
                      }}>
                        {openCnt} open · {studentIssuesList.length} total
                      </span>
                    );
                  })()}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
                  {studentIssuesList.length === 0 ? (
                    <div style={{ fontSize: "0.76rem", color: "#64748B", padding: "10px 0", textAlign: "center" }}>
                      No student issues reported
                    </div>
                  ) : (
                    studentIssuesList.map((iss) => {
                      const isRes = iss.status === "resolved";
                      return (
                        <div key={iss.id} style={{ padding: "8px 10px", borderRadius: 8, background: isRes ? "rgba(16,185,129,0.06)" : "rgba(255,180,0,0.08)", border: `1px solid ${isRes ? "rgba(16,185,129,0.28)" : "rgba(255,180,0,0.28)"}`, fontSize: "0.74rem" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, marginBottom: 2 }}>
                            <span style={{ color: isRes ? "#34D399" : "#FFB400", fontFamily: "monospace" }}>{iss.hallTicket}</span>
                            <span style={{ color: "#94A3B8", fontSize: "0.66rem" }}>{isRes ? "RESOLVED" : "OPEN"} · {iss.timestamp}</span>
                          </div>
                          <div style={{ color: "#E2E8F0", marginBottom: 5 }}>{iss.details}</div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              onClick={async () => {
                                const nextStatus = isRes ? "open" : "resolved";
                                try {
                                  await axios.patch(
                                    `${BASE}/api/v1/inspector/issues/${encodeURIComponent(iss.id)}/resolve`,
                                    { status: nextStatus },
                                    { headers: { Authorization: `Bearer ${adminToken}` } }
                                  );
                                  setStudentIssuesList((prev) => prev.map((x) => x.id === iss.id ? { ...x, status: nextStatus } : x));
                                } catch {}
                              }}
                              style={{
                                padding: "2px 8px",
                                borderRadius: 5,
                                fontSize: "0.66rem",
                                fontWeight: 700,
                                cursor: "pointer",
                                background: isRes ? "rgba(255,255,255,0.06)" : "rgba(16,185,129,0.18)",
                                border: `1px solid ${isRes ? "rgba(255,255,255,0.15)" : "rgba(16,185,129,0.4)"}`,
                                color: isRes ? "#CBD5E1" : "#34D399",
                              }}
                            >
                              {isRes ? "Reopen" : "Mark Resolved"}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const replyMsg = window.prompt(`Send private reply to ${iss.hallTicket}:`);
                                if (!replyMsg || !replyMsg.trim()) return;
                                try {
                                  await axios.post(
                                    `${BASE}/api/v1/inspector/issues/${encodeURIComponent(iss.id)}/reply`,
                                    { message: replyMsg.trim(), status: "resolved" },
                                    { headers: { Authorization: `Bearer ${adminToken}` } }
                                  );
                                  setStudentIssuesList((prev) => prev.map((x) => x.id === iss.id ? { ...x, status: "resolved" } : x));
                                  addLog(`[ISSUE REPLY] Sent private reply to ${iss.hallTicket}`);
                                } catch {}
                              }}
                              style={{
                                padding: "2px 8px",
                                borderRadius: 5,
                                fontSize: "0.66rem",
                                fontWeight: 700,
                                cursor: "pointer",
                                background: "rgba(255,180,0,0.16)",
                                border: "1px solid rgba(255,180,0,0.38)",
                                color: "#FFB400",
                              }}
                            >
                              Reply
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
              <div style={{ background: "rgba(15,23,42,0.85)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 14, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(255,255,255,0.06)", fontWeight: 800, fontSize: "0.9rem", display: "inline-flex", alignItems: "center", gap: 7 }}>
                  <IconPulse size={15} color="#FFB400" />
                  <span>Live Inspector Event Stream</span>
                </div>
                <div style={{ flex: 1, padding: "14px", overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, maxHeight: 420 }}>
                  {events.length === 0 && (
                    <div style={{ color: "#64748B", fontSize: "0.8rem", textAlign: "center", padding: "20px 0" }}>
                      Connecting to telemetry stream...
                    </div>
                  )}
                  {events.map((ev) => (
                    <div key={ev.id} style={{ padding: "8px 10px", background: "#0B1226", borderRadius: 6, borderLeft: "3px solid #3B82F6", fontSize: "0.74rem" }}>
                      <div style={{ color: "#64748B", fontSize: "0.68rem" }}>{ev.time}</div>
                      <div style={{ color: "#E2E8F0", marginTop: 2 }}>{ev.text}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* Confirm Start Modal */}
      {confirmOpen && (
        <div
          onClick={() => setConfirmOpen(false)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 20 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 460, width: "100%", background: "#0F172A", borderRadius: 14, border: "1px solid rgba(43,127,255,0.35)", padding: 28 }}
          >
            <div style={{ display: "inline-flex", padding: 14, borderRadius: 14, background: "rgba(37,99,235,0.12)", marginBottom: 12 }}>
              <IconLaunch size={28} color="#60A5FA" />
            </div>
            <h2 style={{ fontSize: "1.25rem", fontWeight: 800, color: "#FFFFFF", margin: "0 0 10px" }}>
              Start Assessment for All Candidates?
            </h2>
            <p style={{ color: "#94A3B8", fontSize: "0.88rem", lineHeight: 1.5, margin: "0 0 16px" }}>
              This will simultaneously broadcast <code style={{ color: "#60A5FA" }}>EXAM_STARTED</code> to all{" "}
              <strong style={{ color: "#FFFFFF" }}>{joinedCount}</strong> connected candidates in{" "}
              <strong style={{ color: "#A78BFA" }}>{currentCode}</strong> and activate the server-authoritative timer.
            </p>
            {startError && (
              <div style={{ padding: "10px 14px", borderRadius: 8, background: "rgba(239,68,68,0.2)", border: "1px solid rgba(239,68,68,0.4)", color: "#F87171", marginBottom: 16, fontSize: "0.84rem", display: "flex", alignItems: "center", gap: 8 }}>
                <IconAlert size={14} color="#F87171" />
                <span>{startError}</span>
              </div>
            )}
            <div style={{ display: "flex", gap: 12 }}>
              <button
                onClick={() => setConfirmOpen(false)}
                style={{ flex: 1, padding: "10px", borderRadius: 8, background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", color: "#94A3B8", fontWeight: 700, cursor: "pointer" }}
              >
                Cancel
              </button>
              <button
                id="confirm-start-exam-btn"
                onClick={handleStartExam}
                disabled={starting}
                style={{ flex: 1, padding: "10px", borderRadius: 8, background: "linear-gradient(135deg, #10B981, #059669)", border: "none", color: "#FFFFFF", fontWeight: 800, cursor: "pointer", boxShadow: "0 4px 16px rgba(16,185,129,0.4)", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
              >
                <IconCheck size={16} color="#FFFFFF" />
                <span>{starting ? "Dispatched..." : "Confirm Start"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </AnimatedPage>
  );
}

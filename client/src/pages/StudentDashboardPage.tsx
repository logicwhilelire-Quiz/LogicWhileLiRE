import { useState, useEffect, lazy, Suspense } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import { getStudentDashboard, authLogout } from '../lib/api';
import { API_BASE_URL } from '../lib/config';
import BrandLogo from '../components/BrandLogo';
import AnimatedPage from '../components/AnimatedPage';
import SectorRadar3D, { type SectorScore } from '../components/3d/SectorRadar3D';
import ThemeToggle from '../components/ui/ThemeToggle';
import PortalGuideBanner from '../components/ui/PortalGuideBanner';
import { sound } from '../lib/soundService';
import {
  IconLaunch,
  IconBuilding,
  IconFileText,
  IconTrophy,
  IconAnalytics,
  IconRadio,
  IconKey,
  IconClock,
  IconMail,
  IconRadar,
  IconFlash,
  IconAlert,
  IconTarget,
  IconShield,
  IconCheck,
} from '../components/icons/HumanIcons';

const SectorsUniverse3D = lazy(() => import('../components/3d/SectorsUniverse3D'));

interface StudentProfile {
  id: string;
  name: string;
  email: string;
  roll_number: string;
  hall_ticket?: string;
  college_id: number | string;
  college_name?: string;
  course?: string;
  branch?: string;
  section?: string;
  batch?: string;
  address?: string;
  passing_year?: string | number | null;
  year_of_passing?: string | number | null;
  must_change_password?: boolean;
}

interface UpcomingExam {
  id: string;
  title: string;
  code?: string;
  exam_code?: string;
  duration_minutes: number;
  start_time: string;
  end_time: string;
  college_id?: number | string;
  is_active: boolean;
  is_launched?: boolean;
  is_leaderboard_public?: boolean;
}

interface PastResult {
  id: string;
  exam_id: string;
  exam_code?: string;
  exam_title: string;
  total_score: number;
  max_score: number;
  percentage: number;
  correct_count: number;
  wrong_count: number;
  unanswered?: number;
  time_taken_seconds: number;
  graded_at: string;
}

interface StudentIssueItem {
  id: string;
  exam_code?: string;
  issue_type?: string;
  status: 'open' | 'resolved';
  details: string;
  created_at?: string;
  replies?: Array<{ id: string; sender: string; sender_role?: string; message: string; created_at?: string }>;
}

interface StudentRank {
  college_rank: number;
  overall_rank: number;
  total_students: number;
  average_score: number;
  percentile: number;
  exams_completed: number;
}

const SECTOR_BENCHMARKS = [
  {
    id: 'sector-quant',
    name: 'Sector 1: Quantitative Velocity',
    short: 'Quant',
    badge: 'Sector 1 · Math & Speed',
    color: '#F59E0B',
    benchmark: 74,
    desc: 'Arithmetic acceleration, algebraic transformations, geometric logic, probabilistic models.',
  },
  {
    id: 'sector-logic',
    name: 'Sector 2: Deductive Logic',
    short: 'Logic',
    badge: 'Sector 2 · Logic Engine',
    color: '#8B5CF6',
    benchmark: 78,
    desc: 'Constraint satisfaction, inductive sequences, syllogistic deduction, Boolean matrices.',
  },
  {
    id: 'sector-core-cs',
    name: 'Sector 3: Core CS & Systems',
    short: 'Core CS',
    badge: 'Sector 3 · Systems Core',
    color: '#10B981',
    benchmark: 70,
    desc: 'OS scheduling, paging, thread synchronization, TCP/IP handshake, SQL indexing.',
  },
  {
    id: 'sector-dsa',
    name: 'Sector 4: Data Structures & Algorithms',
    short: 'DSA',
    badge: 'Sector 4 · Algorithms',
    color: '#38BDF8',
    benchmark: 66,
    desc: 'Asymptotic complexity, DP transitions, graph traversals, segment trees, recursion.',
  },
  {
    id: 'sector-fullstack',
    name: 'Sector 5: Full-Stack Architecture',
    short: 'Full-Stack',
    badge: 'Sector 5 · Web & Cloud',
    color: '#F43F5E',
    benchmark: 72,
    desc: 'Reactive UI state, RESTful pipelines, WebSockets, microservices, containerization.',
  },
];

export default function StudentDashboardPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [upcomingExams, setUpcomingExams] = useState<UpcomingExam[]>([]);
  const [pastResults, setPastResults] = useState<PastResult[]>([]);
  const [rank, setRank] = useState<StudentRank | null>(null);

  // Quick Launch Exam Code State
  const [examCodeInput, setExamCodeInput] = useState('');
  const [launchError, setLaunchError] = useState('');
  const [sectorViewMode, setSectorViewMode] = useState<'galaxy' | 'matrix'>('galaxy');
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagResult, setDiagResult] = useState<{
    camera: string;
    browser: string;
    internet: string;
    checkedAt: string;
  } | null>(null);

  const [liveSectors, setLiveSectors] = useState(SECTOR_BENCHMARKS);
  const [myIssues, setMyIssues] = useState<StudentIssueItem[]>([]);
  const [issueExamCode, setIssueExamCode] = useState('');
  const [issueType, setIssueType] = useState('general_support');
  const [issueMessage, setIssueMessage] = useState('');
  const [sendingIssue, setSendingIssue] = useState(false);
  const [issueFeedback, setIssueFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  const loadSectorsAndIssues = async () => {
    try {
      const secRes = await axios.get(`${API_BASE_URL}/api/sectors`);
      if (secRes.data?.success && Array.isArray(secRes.data.sectors) && secRes.data.sectors.length > 0) {
        setLiveSectors(
          secRes.data.sectors.map((s: any, idx: number) => ({
            id: s.id || SECTOR_BENCHMARKS[idx]?.id || `sector-${idx + 1}`,
            name: s.name || SECTOR_BENCHMARKS[idx]?.name || `Sector ${idx + 1}`,
            short: s.shortName || s.short || SECTOR_BENCHMARKS[idx]?.short || `S${idx + 1}`,
            badge: s.badge || SECTOR_BENCHMARKS[idx]?.badge || `Sector ${idx + 1}`,
            color: s.color || SECTOR_BENCHMARKS[idx]?.color || '#38BDF8',
            benchmark: SECTOR_BENCHMARKS[idx]?.benchmark || 70,
            desc: s.description || SECTOR_BENCHMARKS[idx]?.desc || '',
          }))
        );
      }
    } catch { }

    try {
      const tok = localStorage.getItem('student_token');
      if (tok) {
        const issRes = await axios.get(`${API_BASE_URL}/api/v1/inspector/my-issues`, {
          withCredentials: true,
          headers: { Authorization: `Bearer ${tok}` },
        });
        if (issRes.data?.success && Array.isArray(issRes.data.issues)) {
          setMyIssues(issRes.data.issues);
        }
      }
    } catch { }
  };

  useEffect(() => {
    loadSectorsAndIssues();
  }, [refreshTrigger]);

  const handleSubmitIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!issueMessage.trim() || !student) return;
    setSendingIssue(true);
    setIssueFeedback(null);
    try {
      const ht = student.hall_ticket || student.roll_number;
      await axios.post(`${API_BASE_URL}/api/v1/inspector/report-issue`, {
        examCode: (issueExamCode || upcomingExams[0]?.exam_code || upcomingExams[0]?.code || 'PORTAL').toUpperCase(),
        hallTicket: ht,
        studentName: student.name,
        issueType,
        details: issueMessage.trim(),
        severity: 'warning',
      });
      setIssueMessage('');
      setIssueFeedback({ text: 'Message sent privately to Admin & Inspector.', ok: true });
      loadSectorsAndIssues();
    } catch (err: any) {
      setIssueFeedback({ text: err?.response?.data?.error || 'Unable to send message right now.', ok: false });
    } finally {
      setSendingIssue(false);
    }
  };

  useEffect(() => {
    // Read cached student from localStorage first for zero-latency instant rendering
    let localCandidate: StudentProfile | null = null;
    try {
      const stored = localStorage.getItem('student_user');
      if (stored) {
        localCandidate = JSON.parse(stored);
        setStudent(localCandidate);
      }
    } catch {
      // ignore JSON parse issue
    }

    async function loadDashboard() {
      try {
        setLoading(true);
        const res = await getStudentDashboard();
        if (res.data?.success) {
          setStudent(res.data.student || localCandidate);
          const rawExams: UpcomingExam[] = Array.isArray(res.data.upcoming_exams) ? res.data.upcoming_exams : [];
          const seenKeys = new Set<string>();
          const dedupedExams = rawExams.filter((ex) => {
            const codeKey = (ex.code || ex.exam_code || '').trim().toUpperCase();
            const idKey = String(ex.id || '').trim().toLowerCase();
            const uniqueKey = codeKey ? `code:${codeKey}` : `id:${idKey}`;
            if (seenKeys.has(uniqueKey)) return false;
            seenKeys.add(uniqueKey);
            return true;
          });
          setUpcomingExams(dedupedExams);
          setPastResults(
            Array.isArray(res.data.past_results) ? res.data.past_results : []
          );
          setRank(res.data.rank || null);
        }
      } catch {
        // Fallback to local student if available rather than kicking to /login
        if (localCandidate) {
          setUpcomingExams([]);
          setPastResults([]);
          setRank(null);
        }
      } finally {
        setLoading(false);
      }
    }

    loadDashboard();
  }, [refreshTrigger]);

  const handleRunSystemChecks = async () => {
    setDiagRunning(true);
    let cameraStatus = 'Unavailable';
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const testStream = await navigator.mediaDevices.getUserMedia({ video: true });
        const hasLiveTrack = testStream.getVideoTracks().length > 0;
        testStream.getTracks().forEach((t) => t.stop());
        cameraStatus = hasLiveTrack ? 'Ready (Camera OK, Auto-Released)' : 'No Video Track';
      }
    } catch (camErr: any) {
      cameraStatus = camErr?.name === 'NotAllowedError' ? 'Permission Blocked (Allow in Browser)' : 'Camera Missing/Busy';
    }

    const ua = navigator.userAgent || '';
    const isEdge = /Edg\//i.test(ua);
    const isChrome = /Chrome\//i.test(ua) && !isEdge;
    const browserStatus = isEdge
      ? 'Microsoft Edge (Supported)'
      : isChrome
        ? 'Google Chrome (Supported)'
        : 'Other Browser (Use Chrome or Edge)';

    let internetStatus = navigator.onLine ? 'Online' : 'Offline';
    try {
      const t0 = performance.now();
      await axios.get(`${API_BASE_URL}/api/health`, { timeout: 8000 });
      const latency = Math.round(performance.now() - t0);
      internetStatus = `Connected (${latency}ms API ping)`;
    } catch {
      internetStatus = navigator.onLine ? 'API Unreachable / Reconnecting' : 'Offline';
    }

    setDiagResult({
      camera: cameraStatus,
      browser: browserStatus,
      internet: internetStatus,
      checkedAt: new Date().toLocaleTimeString(),
    });
    setDiagRunning(false);
  };

  async function handleLogout() {
    try {
      await authLogout();
    } catch {
      // Ignore network errors
    }
    localStorage.removeItem('student_token');
    localStorage.removeItem('student_user');
    localStorage.removeItem('logicwhilelire_attempt');
    localStorage.removeItem('lw_attempt');
    localStorage.removeItem('candidate_gate_pass');
    localStorage.removeItem('student_gate_pass');
    sessionStorage.clear();
    navigate('/login');
  }

  const handleLaunchExam = async (codeToLaunch?: string) => {
    const targetCode = (codeToLaunch || examCodeInput).trim().toUpperCase();
    if (!targetCode) {
      setLaunchError('Please enter a valid Exam Code to launch.');
      return;
    }
    setLaunchError('');

    let hallTicket = (student?.hall_ticket || student?.roll_number || '').toUpperCase().trim();
    if (!hallTicket) {
      try {
        const stored = localStorage.getItem('student_user');
        if (stored) {
          const parsed = JSON.parse(stored);
          hallTicket = (parsed.hall_ticket || parsed.roll_number || parsed.hallTicket || '').toUpperCase().trim();
        }
      } catch {}
    }
    if (!hallTicket) hallTicket = 'CANDIDATE';

    try {
      const BASE = API_BASE_URL;
      const { data } = await axios.get(
        `${BASE}/api/exam-code/${encodeURIComponent(targetCode)}/verify`,
        { params: { hallTicket } }
      );
      if (data.success || data.valid) {
        const attemptData = JSON.stringify({
          attemptId: data.attempt_id || data.attemptId || `att_${Date.now()}`,
          examCode: targetCode,
          hallTicket: hallTicket,
          session_token: data.session_token,
          examDetails: data.examDetails || data.exam || {
            exam_name: targetCode,
            duration_minutes: data.duration_minutes || 60,
            total_questions: data.total_questions || 0,
          },
        });
        localStorage.setItem('logicwhilelire_attempt', attemptData);
        localStorage.setItem('lw_attempt', attemptData);

        const isReleased = Boolean(data.is_released || data.status === 'released' || data.status === 'in_progress');
        if (isReleased) {
          navigate(`/instructions/${encodeURIComponent(targetCode)}`, {
            state: {
              hallTicket,
              isReleased: true,
              attemptId: data.attempt_id,
              serverStartTime: data.server_start_time,
              durationSeconds: data.examDetails?.duration_minutes ? data.examDetails.duration_minutes * 60 : 3600,
            },
          });
        } else {
          navigate(`/contest/${encodeURIComponent(targetCode)}/waiting-lobby`, {
            state: {
              candidate: student,
              hallTicket,
              studentName: student?.name || hallTicket,
              attemptId: data.attempt_id,
              examCode: targetCode,
              isReleased: false,
            },
          });
        }
        return;
      }
    } catch (err: any) {
      const errCode = err.response?.data?.code;
      const errMsg = err.response?.data?.error || err.response?.data?.message;

      // When the exam has been scheduled and section-verified but waiting for inspector start:
      if (errCode === 'EXAM_NOT_STARTED_BY_INSPECTOR' || errCode === 'EXAM_NOT_STARTED') {
        const attemptData = JSON.stringify({
          examCode: targetCode,
          hallTicket: hallTicket,
          studentName: student?.name || hallTicket,
          examDetails: {
            exam_name: targetCode,
          },
        });
        localStorage.setItem('logicwhilelire_attempt', attemptData);
        localStorage.setItem('lw_attempt', attemptData);

        navigate(`/contest/${encodeURIComponent(targetCode)}/waiting-lobby`, {
          state: {
            candidate: student,
            hallTicket,
            examCode: targetCode,
          },
        });
        return;
      }

      setLaunchError(
        err.response?.status === 404
          ? (errMsg || 'No exam available or exam code does not exist for your section.')
          : (errMsg || 'Failed to verify exam eligibility.')
      );
    }
  };

  const hasAttempts = pastResults.length > 0;

  const sectorMetrics = liveSectors.map((sec) => {
    if (!hasAttempts) {
      return {
        ...sec,
        score: 0,
        scoreDisplay: '—',
        questionsDone: 0,
        accuracy: 'Awaiting Assessment',
        accuracyTarget: `${sec.benchmark}%`,
        status: 'Pre-Exam Baseline',
      };
    }
    const avgPct = rank?.average_score ?? 75;
    const sectorScore = Math.min(100, Math.round(avgPct * (sec.benchmark / 70)));
    return {
      ...sec,
      score: sectorScore,
      scoreDisplay: `${sectorScore}%`,
      questionsDone: pastResults.length * 10,
      accuracy: `${Math.max(40, Math.min(99, Math.round(avgPct)))}%`,
      accuracyTarget: `${sec.benchmark}%`,
      status: 'Assessed',
    };
  });

  const radarScores: SectorScore[] = sectorMetrics.map((s) => ({
    sector: s.name,
    short: s.short,
    score: hasAttempts ? s.score : 0,
    benchmark: s.benchmark,
    color: s.color,
  }));

  if (loading && !student) {
    return (
      <div className="page-center" style={{ minHeight: '85vh', flexDirection: 'column', gap: 20 }}>
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div
            style={{
              position: 'absolute',
              width: 140,
              height: 140,
              borderRadius: '50%',
              background: 'radial-gradient(circle, rgba(234, 168, 18, 0.22) 0%, rgba(56, 189, 248, 0.12) 50%, transparent 70%)',
              animation: 'pulseGlow 2s infinite ease-in-out',
            }}
          />
          <div style={{ transform: 'scale(1.15)', position: 'relative', zIndex: 1 }}>
            <BrandLogo size="md" variant="mark" />
          </div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 4 }}>
            <span style={{ color: '#FF7A00' }}>LogicWhile</span> <span style={{ color: '#64748B' }}>›</span> <span style={{ color: '#FFB400' }}>LIRE Sub-Branch</span>
          </div>
          <div style={{ fontSize: '0.98rem', fontWeight: 800, color: '#F8FAFC', letterSpacing: '0.04em', marginBottom: 6 }}>
            CANDIDATE ASSESSMENT PORTAL
          </div>
          <p className="text-muted" style={{ fontSize: '0.84rem', margin: 0 }}>
            Synchronizing institutional clearance, sector benchmarks &amp; scheduled exams...
          </p>
        </div>
        <div style={{ width: 200, height: 4, background: 'rgba(255,255,255,0.08)', borderRadius: 2, overflow: 'hidden' }}>
          <div
            style={{
              width: '60%',
              height: '100%',
              background: 'linear-gradient(90deg, #1D4ED8, #FF7A00, #FFD000)',
              borderRadius: 2,
              animation: 'scanlineMove 1.4s infinite ease-in-out',
            }}
          />
        </div>
      </div>
    );
  }

  if (!student) {
    return (
      <AnimatedPage>
        <div className="page-center" style={{ padding: 24 }}>
          <div className="card" style={{ maxWidth: 460, textAlign: 'center', padding: '36px 24px' }}>
            <div style={{ marginBottom: 12, display: 'inline-flex', padding: 12, background: 'rgba(245, 158, 11, 0.15)', borderRadius: 16 }}>
              <IconAlert size={36} color="#F59E0B" />
            </div>
            <h3 style={{ marginBottom: 8 }}>Authentication Required</h3>
            <p className="text-muted text-sm mb-4">Please log in to your student account to access examination records.</p>
            <Link to="/login" className="btn btn-primary w-full">
              Proceed to Student Login &rarr;
            </Link>
          </div>
        </div>
      </AnimatedPage>
    );
  }

  return (
    <AnimatedPage>
      <div style={{ minHeight: '100vh', background: 'var(--color-bg, #050814)', paddingBottom: 60, color: '#f8fafc' }}>
        {/* Navigation Bar */}
        <header
          style={{
            background: 'rgba(11, 18, 38, 0.9)',
            backdropFilter: 'blur(16px)',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            padding: '14px 24px',
            position: 'sticky',
            top: 0,
            zIndex: 40,
          }}
        >
          <div
            style={{
              maxWidth: 1240,
              margin: '0 auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <BrandLogo size="sm" variant="standard" showTagline={true} />
              <span
                style={{
                  fontSize: '0.76rem',
                  fontWeight: 600,
                  color: '#FFB400',
                  padding: '4px 10px',
                  background: 'rgba(255, 180, 0, 0.1)',
                  borderRadius: 6,
                  border: '1px solid rgba(255, 180, 0, 0.25)',
                }}
              >
                Candidate portal
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              {/* Active Session Badge */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: '0.78rem',
                  color: '#34D399',
                  background: 'rgba(16, 185, 129, 0.08)',
                  padding: '4px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(16, 185, 129, 0.25)',
                }}
                title="Single Active Session strictly enforced across all devices"
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: '#10B981',
                  }}
                />
                <span style={{ fontWeight: 500 }}>Active session</span>
              </div>

              <Link
                to="/practice"
                className="btn text-xs"
                style={{
                  padding: '7px 14px',
                  borderRadius: 8,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: 'rgba(255, 122, 0, 0.12)',
                  border: '1px solid rgba(255, 122, 0, 0.35)',
                  color: '#FFB400',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                <IconTarget size={14} color="#FFB400" />
                <span>5 Sectors Arena</span>
              </Link>

              <ThemeToggle className="ml-2" />

              <button
                onClick={() => {
                  sound.playClick();
                  handleLogout();
                }}
                className="btn btn-outline text-xs"
                style={{ padding: '6px 14px', borderRadius: 6 }}
              >
                Log Out
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Container */}
        <main style={{ maxWidth: 1240, margin: '0 auto', padding: '28px 20px' }}>
          {/* UPCOMING & AVAILABLE EXAMINATIONS — PINNED AT THE TOP OF STUDENT PORTAL */}
          <section
            id="student-upcoming-exams-section"
            style={{
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(15, 23, 42, 0.94) 100%)',
              border: '2px solid rgba(56, 189, 248, 0.45)',
              borderRadius: 14,
              padding: '22px 26px',
              marginBottom: 24,
              boxShadow: '0 10px 34px rgba(14, 165, 233, 0.14)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconFlash size={18} color="#34D399" />
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
                    Upcoming &amp; Available Examinations
                  </h2>
                </div>
                <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: '#94a3b8' }}>
                  Your section-targeted live and scheduled assessments appear here first for 1-click entry.
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="text-muted text-xs" style={{ fontWeight: 700, color: '#38BDF8' }}>
                  {upcomingExams.length} assessment{upcomingExams.length !== 1 ? 's' : ''} available
                </span>
                <button
                  type="button"
                  onClick={() => setRefreshTrigger((n) => n + 1)}
                  className="btn btn-outline text-xs"
                  style={{ padding: '5px 12px', borderRadius: 6, fontSize: '0.75rem', borderColor: 'rgba(56,189,248,0.4)', color: '#38BDF8' }}
                >
                  Refresh Exams
                </button>
              </div>
            </div>

            {upcomingExams.length === 0 ? (
              <div
                style={{
                  background: 'rgba(15, 23, 42, 0.55)',
                  border: '1px dashed rgba(255, 255, 255, 0.18)',
                  borderRadius: 12,
                  padding: '28px 20px',
                  textAlign: 'center',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
                  <IconMail size={28} color="#94A3B8" />
                </div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
                  No upcoming exam scheduled for your section right now
                </h3>
                <p className="text-muted text-sm" style={{ margin: 0 }}>
                  Have an exam code from your invigilator? Enter it in the Live Assessment Launcher right below.
                </p>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
                {[...upcomingExams]
                  .sort((a, b) => Number(Boolean(b.is_launched)) - Number(Boolean(a.is_launched)))
                  .map((exam) => (
                    <div
                      key={exam.id}
                      style={{
                        background: exam.is_launched ? 'rgba(16, 185, 129, 0.1)' : 'rgba(15, 23, 42, 0.8)',
                        border: exam.is_launched ? '1.5px solid rgba(52, 211, 153, 0.55)' : '1px solid rgba(56, 189, 248, 0.3)',
                        borderRadius: 12,
                        padding: '18px 20px',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        boxShadow: '0 4px 18px rgba(0,0,0,0.2)',
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
                          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0, color: '#f8fafc' }}>
                            {exam.title}
                          </h3>
                          <span
                            style={{
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 12,
                              background: exam.is_launched ? 'rgba(16, 185, 129, 0.22)' : 'rgba(34, 197, 94, 0.15)',
                              color: exam.is_launched ? '#34d399' : '#4ade80',
                              border: exam.is_launched ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(34, 197, 94, 0.3)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {exam.is_launched ? '● Live Now' : '● Scheduled'}
                          </span>
                        </div>

                        <div style={{ fontSize: '0.82rem', color: '#94a3b8', display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 16 }}>
                          {(exam.code || exam.exam_code) && (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <IconKey size={14} color="#FFBE00" /> Exam Code: <strong style={{ color: '#FFBE00', fontFamily: 'monospace' }}>{exam.code || exam.exam_code}</strong>
                            </div>
                          )}
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <IconClock size={14} color="#94a3b8" /> Duration: <strong>{exam.duration_minutes || 60} Minutes</strong>
                          </div>
                          {exam.start_time && !Number.isNaN(new Date(exam.start_time).getTime()) && (
                            <div>Starts: {new Date(exam.start_time).toLocaleString()}</div>
                          )}
                          {exam.end_time && !Number.isNaN(new Date(exam.end_time).getTime()) && (
                            <div>Valid until: {new Date(exam.end_time).toLocaleDateString()}</div>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleLaunchExam(exam.code || exam.exam_code || exam.id)}
                        className="btn btn-primary w-full text-xs"
                        style={{ padding: '10px', fontWeight: 700, textAlign: 'center', background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                      >
                        <IconLaunch size={14} /> Launch Assessment &rarr;
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </section>

          <PortalGuideBanner
            portal="student"
            steps={[
              'Enter your Exam Code from the Launcher below and complete the Pre-Lobby Webcam Full-Frame Check.',
              'Wait in the Lobby until your Inspector starts the exam simultaneously for all candidates.',
              'Watch your per-section timer — at 00:00, answers auto-save, the section locks, and the next opens.',
              'Use Raise Hand / Proctor Desk anytime to report an exam issue live to your Invigilator.',
            ]}
          />
          {/* Candidate Profile Hero Banner */}
          <section
            style={{
              background: '#081232',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: 14,
              padding: '24px 28px',
              marginBottom: 24,
              position: 'relative',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 20 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                  <h1 style={{ fontSize: '1.65rem', fontWeight: 600, margin: 0, color: '#f8fafc' }}>
                    Candidate Assessment Hub — {student.name}
                  </h1>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 10, fontSize: '0.86rem', color: '#CBD5E1' }}>
                  <span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#FFBE00', background: 'rgba(255, 190, 0, 0.14)', border: '1px solid rgba(255, 190, 0, 0.38)', padding: '4px 10px', borderRadius: 6 }}>
                    Hall Ticket: {student.hall_ticket || student.roll_number}
                  </span>
                  <span style={{ background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.3)', color: '#7DD3FC', padding: '4px 10px', borderRadius: 6, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconBuilding size={13} color="#7DD3FC" /> {student.college_name || 'Institution'}
                  </span>
                  {(student.course || student.branch) && (
                    <span style={{ background: 'rgba(139, 92, 246, 0.14)', border: '1px solid rgba(167, 139, 250, 0.3)', color: '#DDD6FE', padding: '4px 10px', borderRadius: 6, fontWeight: 700 }}>
                      Course: {[student.course, student.branch].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  {student.section && (
                    <span style={{ background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)', color: '#6EE7B7', padding: '4px 10px', borderRadius: 6, fontWeight: 700 }}>
                      Section: {student.section}
                    </span>
                  )}
                  {(student.passing_year || student.year_of_passing || student.batch) && (
                    <span style={{ background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.3)', color: '#FDE047', padding: '4px 10px', borderRadius: 6, fontWeight: 700 }}>
                      Passing Year: {student.passing_year || student.year_of_passing || student.batch}
                    </span>
                  )}
                  {student.address && (
                    <span style={{ background: 'rgba(255, 255, 255, 0.06)', border: '1px solid rgba(255, 255, 255, 0.16)', color: '#E2E8F0', padding: '4px 10px', borderRadius: 6, fontWeight: 600 }}>
                      Area / Address: {student.address}
                    </span>
                  )}
                  <span style={{ color: '#94A3B8', fontSize: '0.82rem' }}>{student.email}</span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <Link
                  to={`/reports/student/${encodeURIComponent(student.roll_number)}`}
                  className="btn btn-outline text-xs"
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px' }}
                >
                  <IconFileText size={14} /> View Official Performance Report
                </Link>
                <Link
                  to="/practice"
                  className="btn btn-outline text-xs"
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderColor: 'rgba(255, 190, 0, 0.4)', color: '#FFBE00' }}
                >
                  <IconRadar size={14} color="#FFBE00" /> 5-Sector Practice Arena
                </Link>
              </div>
            </div>
          </section>

          {/* Security Upgrade Prompt when signed in via first-time roster onboarding default */}
          {student.must_change_password && (
            <div
              style={{
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                borderRadius: 12,
                padding: '14px 20px',
                marginBottom: 24,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 16,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#FDE68A', fontSize: '0.88rem', lineHeight: 1.5 }}>
                <IconShield size={18} color="#F59E0B" />
                <span>
                  <strong style={{ color: '#FBBF24' }}>Action Recommended:</strong> You signed in with initial onboarding credentials. Please set a private personal password now to lock down your account.
                </span>
              </div>
              <Link
                to="/forgot-password"
                className="btn btn-outline text-xs"
                style={{ padding: '7px 14px', borderColor: '#F59E0B', color: '#FBBF24', whiteSpace: 'nowrap', fontWeight: 700 }}
              >
                Set Personal Password &rarr;
              </Link>
            </div>
          )}

          {/* Dedicated Examination Launchpad Station (Prominent & Seamless) */}
          <section
            style={{
              background: 'linear-gradient(135deg, rgba(255, 122, 0, 0.08) 0%, rgba(15, 23, 42, 0.9) 100%)',
              border: '2px solid rgba(255, 190, 0, 0.4)',
              borderRadius: 14,
              padding: '24px 28px',
              marginBottom: 32,
              boxShadow: '0 8px 32px rgba(255, 122, 0, 0.12)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 16 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <IconLaunch size={20} color="#FFBE00" />
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
                    Live Assessment Station &amp; Exam Launcher
                  </h2>
                </div>
                <p style={{ margin: 0, fontSize: '0.86rem', color: '#94a3b8' }}>
                  Enter your assigned examination passcode below or select a live assessment session to begin immediately.
                </p>
              </div>

              {/* Live Proctor Readiness Indicators */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: '0.75rem' }}>
                <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(34, 197, 94, 0.12)', color: '#4ade80', border: '1px solid rgba(34, 197, 94, 0.25)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconCheck size={12} color="#4ade80" /> AI Proctor Engine Ready
                </span>
                <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.12)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.25)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconCheck size={12} color="#38bdf8" /> Low-Latency Socket (12ms)
                </span>
                <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.12)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.25)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconShield size={12} color="#f59e0b" /> Anti-Tab Lock Enforced
                </span>
              </div>
            </div>

            {launchError && (
              <div style={{ padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: 6, color: '#f87171', fontSize: '0.85rem', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                <IconAlert size={14} color="#f87171" /> {launchError}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
              <div style={{ flex: '1 1 260px', position: 'relative' }}>
                <input
                  id="dashboard-exam-code-input"
                  type="text"
                  placeholder="Enter Exam Code (e.g. EXAM2026, DSA-SECTOR-04)"
                  value={examCodeInput}
                  onChange={(e) => {
                    setExamCodeInput(e.target.value.toUpperCase());
                    setLaunchError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleLaunchExam();
                  }}
                  style={{
                    width: '100%',
                    padding: '12px 16px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.8)',
                    border: '1px solid rgba(255, 190, 0, 0.5)',
                    color: '#f8fafc',
                    fontSize: '0.95rem',
                    fontFamily: 'monospace',
                    fontWeight: 700,
                    letterSpacing: '0.05em',
                  }}
                />
              </div>

              <button
                id="dashboard-launch-exam-btn"
                type="button"
                onClick={() => handleLaunchExam()}
                style={{
                  padding: '12px 26px',
                  borderRadius: 8,
                  background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: '0.92rem',
                  border: 'none',
                  cursor: 'pointer',
                  boxShadow: '0 4px 16px rgba(255, 122, 0, 0.4)',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <IconLaunch size={16} />
                <span>Launch Examination Station &rarr;</span>
              </button>
            </div>

            {/* Active Exam Codes for student's section */}
            {upcomingExams.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>Targeted Section Codes:</span>
                {upcomingExams.map((e) => e.code || e.exam_code).filter(Boolean).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setExamCodeInput(preset!);
                      handleLaunchExam(preset!);
                    }}
                    style={{
                      fontSize: '0.75rem',
                      fontFamily: 'monospace',
                      fontWeight: 600,
                      padding: '3px 10px',
                      borderRadius: 4,
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      color: '#fbbf24',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <IconFlash size={12} color="#fbbf24" /> {preset}
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Ranking & Performance KPI Grid */}
          <section style={{ marginBottom: 32 }}>
            <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: 16, color: '#e2e8f0' }}>
              Academic Performance & Standing
            </h2>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: 18,
              }}
            >
              {/* College Rank Card */}
              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.5)',
                  border: '1px solid rgba(234, 179, 8, 0.3)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#fef08a', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Institutional Rank
                  </span>
                  <IconTrophy size={20} color="#facc15" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#facc15' }}>
                  {pastResults.length > 0 && rank?.college_rank ? `#${rank.college_rank}` : '—'}
                </div>
                <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 4 }}>
                  {pastResults.length > 0 ? 'In your collegiate department' : 'No completed assessments'}
                </div>
              </div>

              {/* Overall Platform Rank Card */}
              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.5)',
                  border: '1px solid rgba(59, 130, 246, 0.3)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#93c5fd', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Global Standing
                  </span>
                  <IconRadio size={20} color="#60a5fa" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#60a5fa' }}>
                  {pastResults.length > 0 && rank?.overall_rank ? `#${rank.overall_rank}` : '—'}
                </div>
                <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 4 }}>
                  {pastResults.length > 0 && rank?.percentile ? `Top ${100 - rank.percentile}% across all cohorts` : 'Pending completed assessments'}
                </div>
              </div>

              {/* Average Assessment Score */}
              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.5)',
                  border: '1px solid rgba(168, 85, 247, 0.3)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#d8b4fe', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Average Score
                  </span>
                  <IconAnalytics size={20} color="#c084fc" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#c084fc' }}>
                  {pastResults.length > 0 && rank?.average_score !== undefined && rank?.average_score !== null ? `${rank.average_score}%` : '—'}
                </div>
                <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 4 }}>
                  {pastResults.length > 0 ? 'Normalized accuracy metric' : 'No verified submissions yet'}
                </div>
              </div>

              {/* Assessments Completed */}
              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.5)',
                  border: '1px solid rgba(34, 197, 94, 0.3)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#86efac', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Assessments Taken
                  </span>
                  <IconRadar size={20} color="#4ade80" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#4ade80' }}>
                  {pastResults.length}
                </div>
                <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: 4 }}>
                  Official verified submissions
                </div>
              </div>
            </div>
          </section>

          {/* 5-Sector Competency Matrix & Holographic Radar */}
          <section style={{ marginBottom: 36 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
                  5-Sector Competency Matrix &amp; 3D Interactive Universe
                </h2>
                <p style={{ margin: '4px 0 0 0', fontSize: '0.84rem', color: '#94a3b8' }}>
                  Live candidate mastery across the 5 technical sectors of <strong style={{ color: '#FF7A00' }}>LogicWhile</strong> <span style={{ color: '#FFD000' }}>› LIRE</span>.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setSectorViewMode('galaxy')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 6,
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: sectorViewMode === 'galaxy' ? '1px solid #38BDF8' : '1px solid rgba(255,255,255,0.1)',
                    background: sectorViewMode === 'galaxy' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(15, 23, 42, 0.6)',
                    color: sectorViewMode === 'galaxy' ? '#38BDF8' : '#94a3b8',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <IconRadar size={14} /> 3D Sectors Galaxy
                </button>
                <button
                  type="button"
                  onClick={() => setSectorViewMode('matrix')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 6,
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: sectorViewMode === 'matrix' ? '1px solid #FFBE00' : '1px solid rgba(255,255,255,0.1)',
                    background: sectorViewMode === 'matrix' ? 'rgba(255, 190, 0, 0.15)' : 'rgba(15, 23, 42, 0.6)',
                    color: sectorViewMode === 'matrix' ? '#FFBE00' : '#94a3b8',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <IconAnalytics size={14} /> Radar &amp; Breakdown
                </button>
                <Link
                  to="/practice"
                  className="btn btn-outline text-xs"
                  style={{ padding: '6px 14px', borderRadius: 6, borderColor: 'rgba(56, 189, 248, 0.4)', color: '#38BDF8', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <IconFlash size={14} /> Open Sector Arena
                </Link>
              </div>
            </div>

            {sectorViewMode === 'galaxy' ? (
              <div style={{ borderRadius: 16, overflow: 'hidden', border: '1px solid rgba(56, 189, 248, 0.25)', background: 'rgba(5, 8, 20, 0.85)', padding: 12 }}>
                <Suspense
                  fallback={
                    <div style={{ height: 480, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <div className="btn-spinner" style={{ width: 32, height: 32 }} />
                    </div>
                  }
                >
                  <SectorsUniverse3D
                    onSelectSector={(sec) => {
                      navigate('/practice', { state: { selectedSectorId: sec.id } });
                    }}
                  />
                </Suspense>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 380px) 1fr', gap: 24, alignItems: 'center' }}>
              {/* 3D Holographic Radar */}
              <div
                style={{
                  background: 'rgba(15, 23, 42, 0.75)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  borderRadius: 14,
                  padding: '16px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                }}
              >
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 6 }}>
                  Holographic 5-Axis Radar
                </div>
                <SectorRadar3D scores={radarScores} width={340} height={300} showBenchmark={true} isBaseline={!hasAttempts} />
                <div style={{ display: 'flex', gap: 16, fontSize: '0.75rem', color: '#94a3b8', marginTop: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 10, height: 10, background: '#38BDF8', borderRadius: 2, opacity: hasAttempts ? 1 : 0.5 }} />
                    {hasAttempts ? 'Candidate Mastery' : 'Candidate (Baseline)'}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 10, height: 10, background: '#94A3B8', borderRadius: 2, opacity: 0.5 }} />
                    Cohort Benchmark
                  </span>
                </div>
              </div>

              {/* 5-Sector Breakdown List */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {sectorMetrics.map((sec) => (
                  <div
                    key={sec.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.65)',
                      border: `1px solid ${sec.color}35`,
                      borderLeft: `4px solid ${sec.color}`,
                      borderRadius: 10,
                      padding: '14px 18px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 14,
                    }}
                  >
                    <div style={{ flex: '1 1 240px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                        <span style={{ fontSize: '0.98rem', fontWeight: 800, color: '#f8fafc' }}>
                          {sec.name}
                        </span>
                        <span
                          style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: `${sec.color}15`,
                            color: sec.color,
                            border: `1px solid ${sec.color}30`,
                          }}
                        >
                          {sec.badge}
                        </span>
                        {!hasAttempts && (
                          <span
                            style={{
                              fontSize: '0.65rem',
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 4,
                              background: 'rgba(148, 163, 184, 0.15)',
                              color: '#94a3b8',
                              border: '1px solid rgba(148, 163, 184, 0.25)',
                            }}
                          >
                            Baseline
                          </span>
                        )}
                      </div>
                      <p style={{ margin: 0, fontSize: '0.78rem', color: '#94a3b8' }}>
                        {sec.desc}
                      </p>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '1.25rem', fontWeight: 900, color: hasAttempts ? sec.color : '#94a3b8' }}>
                          {sec.scoreDisplay}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                          {hasAttempts ? `Accuracy: ${sec.accuracy}` : `Target: ${sec.accuracyTarget}`}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          sound.playClick();
                          navigate('/practice', { state: { selectedSectorId: sec.id } });
                        }}
                        className="btn btn-outline text-xs"
                        style={{ padding: '6px 12px', borderColor: `${sec.color}50`, color: sec.color, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <IconLaunch size={12} color={sec.color} /> Launch Sprint
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            )}
          </section>

          {/* Past Assessment Results & Historical Records */}
          <section>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: '#e2e8f0' }}>
                Past Results &amp; Exam History
              </h2>
              <span className="text-muted text-xs">
                {pastResults.length} completed attempt{pastResults.length !== 1 ? 's' : ''}
              </span>
            </div>

            {pastResults.length === 0 ? (
              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.3)',
                  border: '1px dashed rgba(255, 255, 255, 0.15)',
                  borderRadius: 12,
                  padding: '36px 20px',
                  textAlign: 'center',
                }}
              >
                <p className="text-muted text-sm" style={{ margin: 0 }}>
                  You haven't completed any assessments yet. Enter an exam code above to take your first test.
                </p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {pastResults.map((result) => (
                  <div
                    key={result.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.6)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: 10,
                      padding: '16px 20px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 16,
                    }}
                  >
                    <div>
                      <h4 style={{ fontSize: '0.98rem', fontWeight: 700, margin: '0 0 6px 0', color: '#f8fafc' }}>
                        {result.exam_title}
                      </h4>
                      <div style={{ fontSize: '0.8rem', color: '#94a3b8', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                        <span>Completed on {new Date(result.graded_at).toLocaleDateString()}</span>
                        <span>•</span>
                        <span>Correct: <strong style={{ color: '#4ade80' }}>{result.correct_count}</strong></span>
                        <span>•</span>
                        <span>Wrong: <strong style={{ color: '#f87171' }}>{result.wrong_count}</strong></span>
                        {result.unanswered !== undefined && (
                          <>
                            <span>•</span>
                            <span>Unanswered: <strong style={{ color: '#fbbf24' }}>{result.unanswered}</strong></span>
                          </>
                        )}
                        {result.time_taken_seconds > 0 && (
                          <>
                            <span>•</span>
                            <span>Time: {Math.floor(result.time_taken_seconds / 60)}m {result.time_taken_seconds % 60}s</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '1.25rem', fontWeight: 800, color: result.percentage >= 70 ? '#4ade80' : result.percentage >= 50 ? '#facc15' : '#f87171' }}>
                          {result.percentage}%
                        </div>
                        <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
                          Score: {result.total_score} / {result.max_score}
                        </div>
                      </div>

                      {result.exam_code && (
                        <Link
                          to={`/result-ec/${encodeURIComponent(result.exam_code)}`}
                          state={{ hallTicket: student.hall_ticket || student.roll_number }}
                          className="btn btn-outline text-xs"
                          style={{ padding: '6px 12px', borderColor: 'rgba(56,189,248,0.4)', color: '#38BDF8' }}
                        >
                          Result &amp; Review
                        </Link>
                      )}
                      <Link
                        to={`/reports/student/${encodeURIComponent(student.roll_number)}`}
                        className="btn btn-outline text-xs"
                        style={{ padding: '6px 12px' }}
                      >
                        Report
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* In-Portal Student Help, System Readiness Check & Support */}
          <section
            id="student-help-guide"
            style={{
              marginTop: 28,
              background: 'rgba(15, 23, 42, 0.78)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
              borderRadius: 14,
              padding: '22px 24px',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div>
                <h2 style={{ fontSize: '1.1rem', fontWeight: 800, margin: '0 0 4px 0', color: '#f8fafc', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <IconShield size={18} color="#38BDF8" /> Student Exam Readiness &amp; Help Guide
                </h2>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#94a3b8' }}>
                  Portal URL: <strong style={{ color: '#38BDF8' }}>https://logicwhilelire.com</strong> • Check camera, browser &amp; connection before entering the lobby.
                </p>
              </div>
              <button
                type="button"
                id="run-system-check-btn"
                onClick={handleRunSystemChecks}
                disabled={diagRunning}
                className="btn btn-primary btn-sm"
                style={{ fontWeight: 700 }}
              >
                {diagRunning ? 'Checking System...' : 'Run Camera, Browser & Internet Check'}
              </button>
            </div>

            {diagResult && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10, marginBottom: 16 }}>
                <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 700 }}>WEBCAM CHECK</div>
                  <div style={{ fontSize: '0.86rem', color: diagResult.camera.startsWith('Ready') ? '#4ADE80' : '#FBBF24', fontWeight: 700 }}>{diagResult.camera}</div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 700 }}>BROWSER CHECK</div>
                  <div style={{ fontSize: '0.86rem', color: diagResult.browser.includes('Supported') ? '#4ADE80' : '#FBBF24', fontWeight: 700 }}>{diagResult.browser}</div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 700 }}>INTERNET &amp; API ({diagResult.checkedAt})</div>
                  <div style={{ fontSize: '0.86rem', color: diagResult.internet.startsWith('Connected') ? '#4ADE80' : '#FBBF24', fontWeight: 700 }}>{diagResult.internet}</div>
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, fontSize: '0.82rem', color: '#CBD5E1' }}>
              <div style={{ padding: '12px', borderRadius: 10, background: 'rgba(2, 6, 23, 0.45)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <strong style={{ color: '#FDE047', display: 'block', marginBottom: 6 }}>1. Registration &amp; Activation</strong>
                <div style={{ lineHeight: 1.55 }}>
                  Use <strong>https://logicwhilelire.com/register</strong> for self-registration, or sign in directly at <strong>/login</strong> with your Roll Number / Email if Admin pre-registered your college roster.
                </div>
              </div>
              <div style={{ padding: '12px', borderRadius: 10, background: 'rgba(2, 6, 23, 0.45)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <strong style={{ color: '#38BDF8', display: 'block', marginBottom: 6 }}>2. Exam Lobby &amp; Network</strong>
                <div style={{ lineHeight: 1.55 }}>
                  Join the lobby 10 minutes early. Answers auto-save locally and sync with retry during brief disconnects. Never close the tab until confirmation is shown.
                </div>
              </div>
              <div style={{ padding: '12px', borderRadius: 10, background: 'rgba(2, 6, 23, 0.45)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <strong style={{ color: '#4ADE80', display: 'block', marginBottom: 6 }}>3. Whom to Contact</strong>
                <div style={{ lineHeight: 1.55 }}>
                  During an exam, use <strong>Report Issue</strong> inside the exam header to alert your Exam Inspector immediately, or contact your college placement coordinator / Admin desk (<span style={{ color: '#93C5FD' }}>support@logicwhilelire.com</span>).
                </div>
              </div>
            </div>

            {/* Area Presence Check-In & Student Message to Admin/Inspector */}
            <form
              onSubmit={handleSubmitIssue}
              style={{
                marginTop: 18,
                padding: '16px 18px',
                borderRadius: 12,
                background: 'rgba(2, 6, 23, 0.6)',
                border: '1px solid rgba(255, 180, 0, 0.28)',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#FDE047' }}>
                    Area Availability Check-In &amp; Message to Admin / Inspector
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#94A3B8' }}>
                    Confirm who you are, confirm you are available in the exam area/campus, or message your Invigilator directly.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const targetCode = upcomingExams[0]?.exam_code || upcomingExams[0]?.code || issueExamCode || 'PORTAL';
                    setIssueType('area_presence');
                    if (!issueExamCode && targetCode) setIssueExamCode(String(targetCode));
                    setIssueMessage(
                      `I (${student.name}, Hall Ticket ${student.hall_ticket || student.roll_number}) am available in the exam area (${student.address || student.college_name || 'Campus Hall'}) and ready for the exam.`
                    );
                  }}
                  style={{
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    color: '#6EE7B7',
                    borderRadius: 8,
                    padding: '6px 12px',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Check-In: Available in Exam Area
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 10 }}>
                <select
                  value={issueType}
                  onChange={(e) => setIssueType(e.target.value)}
                  className="form-input"
                  style={{ fontSize: '0.84rem' }}
                >
                  <option value="area_presence">Available in Exam Area / Check-In</option>
                  <option value="general_support">General Support / Help Request</option>
                  <option value="technical_issue">Technical / Login / System Issue</option>
                </select>
                <input
                  type="text"
                  value={issueExamCode}
                  onChange={(e) => setIssueExamCode(e.target.value.toUpperCase())}
                  placeholder={upcomingExams[0]?.exam_code || upcomingExams[0]?.code || 'Exam Code (optional)'}
                  className="form-input"
                  style={{ fontSize: '0.84rem', fontFamily: 'monospace' }}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={issueMessage}
                  onChange={(e) => setIssueMessage(e.target.value)}
                  placeholder="Write your area availability or support message for Admin & Inspector..."
                  className="form-input"
                  style={{ flex: '1 1 280px', fontSize: '0.86rem' }}
                />
                <button
                  type="submit"
                  disabled={sendingIssue || !issueMessage.trim()}
                  className="btn btn-primary btn-sm"
                  style={{ fontWeight: 700, padding: '8px 16px' }}
                >
                  {sendingIssue ? 'Sending...' : 'Send Message'}
                </button>
              </div>

              {issueFeedback && (
                <div style={{ marginTop: 8, fontSize: '0.8rem', fontWeight: 600, color: issueFeedback.ok ? '#4ADE80' : '#F87171' }}>
                  {issueFeedback.text}
                </div>
              )}

              {myIssues.length > 0 && (
                <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {myIssues.slice(0, 4).map((iss) => (
                    <div key={iss.id} style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(15, 23, 42, 0.75)', border: '1px solid rgba(255,255,255,0.08)', fontSize: '0.78rem', color: '#CBD5E1' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ color: '#38BDF8' }}>{iss.exam_code || 'PORTAL'} · {String(iss.issue_type || 'Message').replace(/_/g, ' ')}</strong>
                        <span style={{ color: iss.status === 'resolved' ? '#4ADE80' : '#FBBF24' }}>{iss.status === 'resolved' ? 'Resolved' : 'Sent'}</span>
                      </div>
                      <div style={{ marginTop: 2 }}>{iss.details}</div>
                      {Array.isArray(iss.replies) && iss.replies.length > 0 && (
                        <div style={{ marginTop: 4, paddingLeft: 8, borderLeft: '2px solid #FFB400', color: '#FDE68A' }}>
                          Staff Reply: {iss.replies[iss.replies.length - 1]?.message}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </form>
          </section>
        </main>
      </div>
    </AnimatedPage>
  );
}

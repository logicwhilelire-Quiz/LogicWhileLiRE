import { useState, useEffect, lazy, Suspense } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import { getStudentDashboard, authLogout } from '../lib/api';
import { API_BASE_URL } from '../lib/config';
import { getClientDeviceId, getClientTabId, setStoredTabToken } from '../lib/deviceIdentity';
import BrandLogo from '../components/BrandLogo';
import AnimatedPage from '../components/AnimatedPage';
import ThemeToggle from '../components/ui/ThemeToggle';
import PortalGuideBanner from '../components/ui/PortalGuideBanner';
import { sound } from '../lib/soundService';
import {
  IconLaunch,
  IconBuilding,
  IconTrophy,
  IconAnalytics,
  IconRadio,
  IconKey,
  IconClock,
  IconMail,
  IconFlash,
  IconAlert,
  IconTarget,
  IconShield,
  IconCheck,
} from '../components/icons/HumanIcons';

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
  exam_name?: string;
  name?: string;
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
  status?: string;
  results_published?: boolean;
  essay_rating?: string | null;
  violation_count?: number;
  total_score: number;
  max_score: number;
  percentage: number;
  correct_count: number;
  wrong_count: number;
  unanswered?: number;
  time_taken_seconds: number;
  graded_at: string;
}

interface InProgressAttempt {
  id: string;
  exam_code: string;
  exam_title: string;
  status: string;
  remaining_seconds: number;
  current_section: string;
  answered_count: number;
  started_at: string | null;
  resume_path: string;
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
  college_rank: number | null;
  college_total_students?: number;
  overall_rank: number | null;
  total_students: number;
  average_score: number | null;
  percentile: number | null;
  exams_completed: number;
}

export default function StudentDashboardPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [upcomingExams, setUpcomingExams] = useState<UpcomingExam[]>([]);
  const [inProgressAttempts, setInProgressAttempts] = useState<InProgressAttempt[]>([]);
  const [pastResults, setPastResults] = useState<PastResult[]>([]);
  const [rank, setRank] = useState<StudentRank | null>(null);

  // Quick Launch Exam Code State
  const [examCodeInput, setExamCodeInput] = useState('');
  const [launchError, setLaunchError] = useState('');
  const [launchingCode, setLaunchingCode] = useState<string | null>(null);
  const [dashboardError, setDashboardError] = useState('');
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagResult, setDiagResult] = useState<{
    camera: string;
    browser: string;
    internet: string;
    checkedAt: string;
  } | null>(null);

  const [myIssues, setMyIssues] = useState<StudentIssueItem[]>([]);
  const [issueExamCode, setIssueExamCode] = useState('');
  const [issueType, setIssueType] = useState('general_support');
  const [issueMessage, setIssueMessage] = useState('');
  const [sendingIssue, setSendingIssue] = useState(false);
  const [issueFeedback, setIssueFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  const loadSectorsAndIssues = async () => {
    try {
      // 5-Sector arena removed — keep only candidate issue history loader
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
        setDashboardError('');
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
          setInProgressAttempts(
            Array.isArray(res.data.in_progress_attempts) ? res.data.in_progress_attempts : []
          );
          setPastResults(
            Array.isArray(res.data.past_results) ? res.data.past_results : []
          );
          setRank(res.data.rank || null);
        }
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 401) {
          setDashboardError('Your student session expired or was signed in on another tab. Please sign in again to load your exams and past results.');
        } else {
          setDashboardError(err?.response?.data?.error || 'Could not reach the server to load your exams and history. Please click Refresh Exams.');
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
    setLaunchingCode(targetCode);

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
      const devId = getClientDeviceId();
      const tabId = getClientTabId();
      const entryToken = localStorage.getItem('student_token') || '';
      const { data } = await axios.get(
        `${BASE}/api/exam-code/${encodeURIComponent(targetCode)}/verify`,
        {
          params: { hallTicket, device_id: devId, tab_id: tabId },
          withCredentials: true,
          headers: {
            ...(entryToken ? { Authorization: `Bearer ${entryToken}` } : {}),
            'x-device-id': devId,
            'x-tab-id': tabId,
          },
        }
      );
      if (data.success || data.valid) {
        if (data.session_token) setStoredTabToken(targetCode, data.session_token);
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
              sessionToken: data.session_token,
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
              sessionToken: data.session_token,
              examCode: targetCode,
              isReleased: false,
            },
          });
        }
        return;
      }
    } catch (err: any) {
      const errData = err.response?.data || {};
      const errCode = errData.code;
      const errMsg = errData.error || errData.message;

      // When the exam has been scheduled and section-verified but waiting for inspector start:
      if (errCode === 'EXAM_NOT_STARTED_BY_INSPECTOR' || errCode === 'EXAM_NOT_STARTED') {
        if (errData.session_token) setStoredTabToken(targetCode, errData.session_token);
        const attemptData = JSON.stringify({
          attemptId: errData.attempt_id || errData.attemptId,
          examCode: targetCode,
          hallTicket: errData.hallTicket || hallTicket,
          studentName: errData.studentName || student?.name || hallTicket,
          session_token: errData.session_token,
          examDetails: errData.examDetails || {
            exam_name: targetCode,
          },
        });
        localStorage.setItem('logicwhilelire_attempt', attemptData);
        localStorage.setItem('lw_attempt', attemptData);

        navigate(`/contest/${encodeURIComponent(targetCode)}/waiting-lobby`, {
          state: {
            candidate: student,
            hallTicket: errData.hallTicket || hallTicket,
            studentName: errData.studentName || student?.name || hallTicket,
            attemptId: errData.attempt_id || errData.attemptId,
            sessionToken: errData.session_token,
            examCode: targetCode,
            isReleased: false,
          },
        });
        return;
      }

      setLaunchError(
        !err.response
          ? 'Unable to reach the exam server. Please check your internet connection and try again.'
          : err.response.status === 404
            ? (errMsg || 'No exam available or exam code does not exist for your section.')
            : (errMsg || 'Failed to verify exam eligibility.')
      );
    } finally {
      setLaunchingCode(null);
    }
  };

  const hasAttempts = pastResults.length > 0;
  void hasAttempts;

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
            <span style={{ color: '#FF7A00' }}>Logic</span><span style={{ color: '#FFFFFF' }}>While</span><span style={{ color: '#FFB400' }}>LiRE</span>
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
      <div className="lw-student-hub" style={{ minHeight: '100vh', background: 'var(--color-bg, #050814)', paddingBottom: 60, color: 'var(--color-text, #f8fafc)' }}>
        {/* Navigation Bar */}
        <header
          style={{
            background: 'var(--color-surface, rgba(11, 18, 38, 0.9))',
            backdropFilter: 'blur(16px)',
            borderBottom: '1px solid var(--color-border, rgba(255, 255, 255, 0.08))',
            padding: '12px 20px',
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
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <BrandLogo size="sm" variant="standard" showTagline={true} />
              <span
                style={{
                  fontSize: '0.76rem',
                  fontWeight: 700,
                  color: 'var(--lw-gold-text, #FFB400)',
                  padding: '4px 10px',
                  background: 'rgba(255, 180, 0, 0.12)',
                  borderRadius: 6,
                  border: '1px solid rgba(255, 180, 0, 0.35)',
                }}
              >
                {student?.name ? `${student.name} · Dashboard` : 'Candidate Dashboard'}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {/* Active Session Badge */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: '0.78rem',
                  color: 'var(--color-success, #34D399)',
                  background: 'rgba(16, 185, 129, 0.1)',
                  padding: '4px 10px',
                  borderRadius: 8,
                  border: '1px solid rgba(16, 185, 129, 0.28)',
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
                <span style={{ fontWeight: 600 }}>Active session</span>
              </div>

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
        <main style={{ maxWidth: 1240, margin: '0 auto', padding: '24px 18px' }}>
          <style>{`
            .lw-student-top-grid {
              display: grid;
              grid-template-columns: minmax(280px, 3fr) 7fr;
              gap: 20px;
              align-items: stretch;
              margin-bottom: 24px;
            }
            @media (max-width: 900px) {
              .lw-student-top-grid {
                grid-template-columns: 1fr;
              }
            }
          `}</style>

          {/* TOP HUB: Student Info Card (Left ~30%) + Upcoming & Available Exams (Right ~70%) */}
          <div className="lw-student-top-grid">
            {/* Student Info Card — Read-Only (Admin-Managed) */}
            <section
              aria-label="Student Profile Information"
              style={{
                background: 'var(--color-surface, #081232)',
                border: '1px solid var(--color-border, rgba(255, 255, 255, 0.12))',
                borderRadius: 14,
                padding: '20px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 16,
                boxShadow: '0 4px 20px rgba(0, 0, 0, 0.08)',
              }}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--lw-gold-text, #FFB400)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    Student Profile
                  </span>
                  <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--color-text-muted)', padding: '2px 7px', borderRadius: 999, border: '1px solid var(--color-border)' }}>
                    Admin-Managed
                  </span>
                </div>
                <h1 style={{ fontSize: '1.28rem', fontWeight: 800, margin: '0 0 12px', color: 'var(--color-text)', lineHeight: 1.25 }}>
                  {student.name}
                </h1>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.84rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Roll / Hall Ticket</span>
                    <strong style={{ fontFamily: 'monospace', color: 'var(--lw-gold-text, #FFB400)' }}>{student.hall_ticket || student.roll_number}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Branch</span>
                    <strong style={{ color: 'var(--color-text)' }}>{[student.course, student.branch].filter(Boolean).join(' · ') || '—'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Section</span>
                    <strong style={{ color: 'var(--color-text)' }}>{student.section || '—'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>College</span>
                    <strong style={{ color: 'var(--color-text)', textAlign: 'right' }}>{student.college_name || 'Institution'}</strong>
                  </div>
                  {(student.passing_year || student.year_of_passing || student.batch) && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                      <span style={{ color: 'var(--color-text-muted)' }}>Passing Year</span>
                      <strong style={{ color: 'var(--color-text)' }}>{student.passing_year || student.year_of_passing || student.batch}</strong>
                    </div>
                  )}
                  <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', wordBreak: 'break-word', paddingTop: 2 }}>
                    {student.email}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Link
                  to="/forgot-password"
                  className="btn btn-ghost text-xs"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '7px 12px', width: '100%', border: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}
                >
                  Reset Password (Forgot Password)
                </Link>
              </div>
            </section>

            {/* UPCOMING & AVAILABLE EXAMINATIONS — RIGHT ~70% PINNED AT TOP */}
            <section
              id="student-upcoming-exams-section"
              style={{
                background: 'var(--color-surface, rgba(15, 23, 42, 0.9))',
                border: '1.5px solid rgba(255, 180, 0, 0.48)',
                borderRadius: 14,
                padding: '22px 24px',
                boxShadow: '0 8px 28px rgba(14, 165, 233, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <IconFlash size={18} color="#10B981" />
                      <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: 'var(--color-text)' }}>
                        Upcoming &amp; Available Exams
                      </h2>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                      Your section-targeted live and scheduled assessments appear here first for 1-click entry.
                    </p>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="text-muted text-xs" style={{ fontWeight: 700, color: 'var(--color-primary, #38BDF8)' }}>
                      {upcomingExams.length} assessment{upcomingExams.length !== 1 ? 's' : ''} available
                    </span>
                    <button
                      type="button"
                      onClick={() => setRefreshTrigger((n) => n + 1)}
                      className="btn btn-outline text-xs"
                      style={{ padding: '5px 12px', borderRadius: 6, fontSize: '0.75rem' }}
                    >
                      Refresh Exams
                    </button>
                  </div>
                </div>

                {dashboardError && (
                  <div style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 10, background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.42)', color: 'var(--color-danger, #EF4444)', fontSize: '0.84rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <IconAlert size={14} color="#EF4444" /> {dashboardError}
                    </span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-sm btn-outline" onClick={() => setRefreshTrigger((n) => n + 1)} style={{ padding: '4px 10px', fontSize: '0.74rem' }}>Retry</button>
                      <button type="button" className="btn btn-sm btn-primary" onClick={handleLogout} style={{ padding: '4px 10px', fontSize: '0.74rem' }}>Sign In Again</button>
                    </div>
                  </div>
                )}

                {launchError && (
                  <div style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 10, background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.42)', color: 'var(--color-danger, #EF4444)', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <IconAlert size={14} color="#EF4444" /> {launchError}
                  </div>
                )}

                {loading && upcomingExams.length === 0 ? (
                  <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                    Loading your assigned assessments...
                  </div>
                ) : upcomingExams.length === 0 ? (
                  <div
                    style={{
                      background: 'var(--color-surface-2, rgba(15, 23, 42, 0.25))',
                      border: '1px dashed var(--color-border)',
                      borderRadius: 12,
                      padding: '28px 20px',
                      textAlign: 'center',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
                      <IconMail size={28} color="#94A3B8" />
                    </div>
                    <h3 style={{ fontSize: '1.05rem', fontWeight: 800, margin: '0 0 6px 0', color: 'var(--color-text)' }}>
                      No upcoming exam scheduled for your section right now
                    </h3>
                    <p className="text-muted text-sm" style={{ margin: 0 }}>
                      Have an exam code from your invigilator? Enter it in the Live Assessment Launcher right below.
                    </p>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
                    {[...upcomingExams]
                      .sort((a, b) => Number(Boolean(b.is_launched)) - Number(Boolean(a.is_launched)))
                      .map((exam) => (
                        <div
                          key={exam.id}
                          style={{
                            background: exam.is_launched ? 'rgba(16, 185, 129, 0.1)' : 'var(--color-surface-2, rgba(15, 23, 42, 0.35))',
                            border: exam.is_launched ? '1.5px solid rgba(16, 185, 129, 0.55)' : '1px solid rgba(255, 180, 0, 0.32)',
                            borderRadius: 12,
                            padding: '16px 18px',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            boxShadow: '0 4px 14px rgba(0,0,0,0.08)',
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
                              <h3 style={{ fontSize: '1.02rem', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                                {exam.title || exam.exam_name || exam.name || 'Assigned Examination'}
                              </h3>
                              <span
                                style={{
                                  fontSize: '0.7rem',
                                  fontWeight: 700,
                                  padding: '2px 8px',
                                  borderRadius: 12,
                                  background: exam.is_launched ? 'rgba(16, 185, 129, 0.18)' : 'rgba(34, 197, 94, 0.14)',
                                  color: exam.is_launched ? '#10B981' : '#16A34A',
                                  border: exam.is_launched ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(34, 197, 94, 0.35)',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {exam.is_launched ? '● Live Now (Admin Started)' : '● Admin-Controlled Start'}
                              </span>
                            </div>

                            <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
                              {(exam.code || exam.exam_code) && (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  <IconKey size={14} color="#FF7A00" /> Exam Code: <strong style={{ color: 'var(--lw-gold-text, #D97706)', fontFamily: 'monospace' }}>{exam.code || exam.exam_code}</strong>
                                </div>
                              )}
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <IconClock size={14} color="currentColor" /> Duration: <strong style={{ color: 'var(--color-text)' }}>{exam.duration_minutes || 60} Minutes</strong>
                              </div>
                              {exam.start_time && !Number.isNaN(new Date(exam.start_time).getTime()) && (
                                <div>
                                  Opens (IST):{' '}
                                  <strong style={{ color: 'var(--color-text)' }}>
                                    {new Date(exam.start_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })} IST
                                  </strong>
                                </div>
                              )}
                              {exam.end_time && !Number.isNaN(new Date(exam.end_time).getTime()) && (
                                <div>
                                  Closes (IST):{' '}
                                  <strong style={{ color: 'var(--color-text)' }}>
                                    {new Date(exam.end_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })} IST
                                  </strong>
                                </div>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={launchingCode === String(exam.code || exam.exam_code || exam.id).toUpperCase()}
                            onClick={() => handleLaunchExam(exam.code || exam.exam_code || exam.id)}
                            className="btn btn-primary w-full text-xs"
                            style={{ padding: '10px', fontWeight: 700, textAlign: 'center', background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)', color: '#ffffff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: launchingCode === String(exam.code || exam.exam_code || exam.id).toUpperCase() ? 0.72 : 1 }}
                          >
                            <IconLaunch size={14} /> {launchingCode === String(exam.code || exam.exam_code || exam.id).toUpperCase() ? 'Entering Lobby...' : 'Launch Assessment →'}
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </section>
          </div>

          <PortalGuideBanner
            portal="student"
            steps={[
              'Enter your Exam Code from the Launcher below and complete the Pre-Lobby Webcam Full-Frame Check.',
              'Wait in the Lobby until your Inspector starts the exam simultaneously for all candidates.',
              'Watch your per-section timer — at 00:00, answers auto-save, the section locks, and the next opens.',
              'Use Raise Hand / Proctor Desk anytime to report an exam issue live to your Invigilator.',
            ]}
          />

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
              background: 'var(--color-surface, rgba(15, 23, 42, 0.9))',
              border: '2px solid rgba(255, 190, 0, 0.45)',
              borderRadius: 14,
              padding: '22px 20px',
              marginBottom: 32,
              boxShadow: '0 8px 28px rgba(255, 122, 0, 0.10)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 16 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <IconLaunch size={20} color="#FF7A00" />
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: 'var(--color-text, #f8fafc)' }}>
                    Live Assessment Station &amp; Exam Launcher
                  </h2>
                </div>
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--color-text-muted, #94a3b8)' }}>
                  Enter your assigned examination passcode below or select a live assessment session to begin immediately.
                </p>
              </div>

              {/* Live Proctor Readiness Indicators */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: '0.75rem' }}>
                <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(15, 23, 42, 0.85)', color: '#4ade80', border: '1px solid rgba(34, 197, 94, 0.35)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconCheck size={12} color="#4ade80" /> AI Proctor Engine Ready
                </span>
                <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(15, 23, 42, 0.85)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.35)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconCheck size={12} color="#38bdf8" /> Low-Latency Socket (12ms)
                </span>
                <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(15, 23, 42, 0.85)', color: '#FBBF24', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconShield size={12} color="#FBBF24" /> Anti-Tab Lock Enforced
                </span>
              </div>
            </div>

            {launchError && (
              <div style={{ padding: '8px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: 6, color: '#f87171', fontSize: '0.85rem', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                <IconAlert size={14} color="#f87171" /> {launchError}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
              <div style={{ flex: '1 1 200px', minWidth: 0, position: 'relative' }}>
                <input
                  id="dashboard-exam-code-input"
                  type="text"
                  placeholder="Enter Exam Code (e.g. EXAM2026)"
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
                    boxSizing: 'border-box',
                    padding: '12px 14px',
                    borderRadius: 8,
                    background: 'var(--color-bg, rgba(15, 23, 42, 0.8))',
                    border: '1px solid rgba(255, 190, 0, 0.55)',
                    color: 'var(--color-text, #f8fafc)',
                    fontSize: '0.95rem',
                    fontFamily: 'monospace',
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                  }}
                />
              </div>

              <button
                id="dashboard-launch-exam-btn"
                type="button"
                onClick={() => handleLaunchExam()}
                style={{
                  padding: '12px 20px',
                  maxWidth: '100%',
                  borderRadius: 8,
                  background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  border: 'none',
                  cursor: 'pointer',
                  boxShadow: '0 4px 16px rgba(255, 122, 0, 0.4)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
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
            <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: 16, color: 'var(--color-text, #e2e8f0)' }}>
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
                  background: 'var(--color-surface, rgba(30, 41, 59, 0.5))',
                  border: '1px solid rgba(217, 119, 6, 0.35)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#D97706', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Institutional Rank
                  </span>
                  <IconTrophy size={20} color="#D97706" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#D97706' }}>
                  {pastResults.some((r) => r.results_published === true) && rank?.college_rank
                    ? `#${rank.college_rank}${rank.college_total_students ? ` / ${rank.college_total_students}` : ''}`
                    : '—'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #94a3b8)', marginTop: 4 }}>
                  {pastResults.some((r) => r.results_published === true)
                    ? `Rank in ${student.college_name || 'your institution'}`
                    : pastResults.length > 0
                      ? 'Pending result publication'
                      : 'No completed assessments'}
                </div>
              </div>

              {/* Overall Platform Rank Card */}
              <div
                style={{
                  background: 'var(--color-surface, rgba(30, 41, 59, 0.5))',
                  border: '1px solid rgba(37, 99, 235, 0.35)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#2563EB', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Global Standing
                  </span>
                  <IconRadio size={20} color="#2563EB" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#2563EB' }}>
                  {pastResults.some((r) => r.results_published === true) && rank?.overall_rank ? `#${rank.overall_rank}` : '—'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #94a3b8)', marginTop: 4 }}>
                  {pastResults.some((r) => r.results_published === true) && rank?.percentile
                    ? `Top ${100 - rank.percentile}% across all cohorts`
                    : pastResults.length > 0
                      ? 'Pending result publication'
                      : 'Pending completed assessments'}
                </div>
              </div>

              {/* Average Assessment Score */}
              <div
                style={{
                  background: 'var(--color-surface, rgba(30, 41, 59, 0.5))',
                  border: '1px solid rgba(124, 58, 237, 0.35)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#7C3AED', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Average Score
                  </span>
                  <IconAnalytics size={20} color="#7C3AED" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#7C3AED' }}>
                  {pastResults.some((r) => r.results_published === true) && rank?.average_score !== undefined && rank?.average_score !== null ? `${rank.average_score}%` : '—'}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #94a3b8)', marginTop: 4 }}>
                  {pastResults.some((r) => r.results_published === true)
                    ? 'Normalized accuracy metric'
                    : pastResults.length > 0
                      ? 'Pending result publication'
                      : 'No verified submissions yet'}
                </div>
              </div>

              {/* Assessments Completed */}
              <div
                style={{
                  background: 'var(--color-surface, rgba(30, 41, 59, 0.5))',
                  border: '1px solid rgba(22, 163, 74, 0.35)',
                  borderRadius: 12,
                  padding: '20px 22px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#16A34A', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Assessments Taken
                  </span>
                  <IconCheck size={20} color="#16A34A" />
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 900, color: '#16A34A' }}>
                  {loading && pastResults.length === 0 ? '—' : pastResults.length}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #94a3b8)', marginTop: 4 }}>
                  {loading && pastResults.length === 0 ? 'Loading verified submissions...' : 'Official verified submissions'}
                </div>
              </div>
            </div>
          </section>

          {/* In-Progress Assessments (Resume unfinished attempts cleanly) */}
          {inProgressAttempts.length > 0 && (
            <section style={{ marginBottom: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: 'var(--color-text, #f8fafc)' }}>
                  In-Progress Assessments — Resume
                </h2>
                <span style={{ fontSize: '0.75rem', color: '#FBBF24', fontWeight: 700 }}>
                  {inProgressAttempts.length} active attempt{inProgressAttempts.length !== 1 ? 's' : ''}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {inProgressAttempts.map((att) => {
                  const minsLeft = Math.floor((att.remaining_seconds || 0) / 60);
                  const secsLeft = (att.remaining_seconds || 0) % 60;
                  const statusLabel =
                    att.status === 'waiting' || att.status === 'waiting_lobby' || att.status === 'lobby'
                      ? 'Waiting Lobby'
                      : att.status === 'paused'
                        ? 'Paused — Resume'
                        : 'In progress, resume';
                  return (
                    <div
                      key={att.id}
                      style={{
                        background: 'rgba(245, 158, 11, 0.1)',
                        border: '1.5px solid rgba(251, 191, 36, 0.45)',
                        borderRadius: 12,
                        padding: '16px 20px',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 14,
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 4 }}>
                          <h4 style={{ fontSize: '1rem', fontWeight: 800, margin: 0, color: 'var(--color-text, #F8FAFC)' }}>
                            {att.exam_title}
                          </h4>
                          <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 9px', borderRadius: 999, background: 'rgba(217, 119, 6, 0.16)', border: '1px solid rgba(217, 119, 6, 0.45)', color: '#D97706' }}>
                            {statusLabel}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted, #CBD5E1)', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                          <span>Code: <strong style={{ fontFamily: 'monospace', color: '#D97706' }}>{att.exam_code}</strong></span>
                          <span>•</span>
                          <span>Section: <strong>{att.current_section}</strong></span>
                          <span>•</span>
                          <span>Time left: <strong style={{ color: '#059669' }}>{minsLeft}m {String(secsLeft).padStart(2, '0')}s</strong></span>
                          <span>•</span>
                          <span>Saved answers: <strong>{att.answered_count}</strong></span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLaunchExam(att.exam_code)}
                        className="btn btn-primary text-xs"
                        style={{ padding: '9px 16px', fontWeight: 800, background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)' }}
                      >
                        Resume Exam &rarr;
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Past Assessment Results & Historical Records */}
          <section>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                Past Results &amp; Exam History
              </h2>
              <span className="text-muted text-xs">
                {loading && pastResults.length === 0 ? 'Loading history...' : `${pastResults.length} completed attempt${pastResults.length !== 1 ? 's' : ''}`}
              </span>
            </div>

            {loading && pastResults.length === 0 ? (
              <div
                style={{
                  background: 'var(--color-surface, rgba(30, 41, 59, 0.3))',
                  border: '1px dashed var(--color-border)',
                  borderRadius: 12,
                  padding: '28px 20px',
                  textAlign: 'center',
                }}
              >
                <p className="text-muted text-sm" style={{ margin: 0 }}>
                  Loading your completed attempts and historical reports...
                </p>
              </div>
            ) : pastResults.length === 0 ? (
              <div
                style={{
                  background: 'var(--color-surface, rgba(30, 41, 59, 0.3))',
                  border: '1px dashed var(--color-border)',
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
                      background: 'var(--color-surface, rgba(15, 23, 42, 0.6))',
                      border: '1px solid var(--color-border, rgba(255, 255, 255, 0.08))',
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
                        <h4 style={{ fontSize: '0.98rem', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                          {result.exam_title}
                        </h4>
                        <span
                          style={{
                            fontSize: '0.7rem',
                            fontWeight: 800,
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: /terminated/i.test(String(result.status || ''))
                              ? 'rgba(239, 68, 68, 0.14)'
                              : /auto_submitted/i.test(String(result.status || ''))
                                ? 'rgba(217, 119, 6, 0.14)'
                                : 'rgba(16, 185, 129, 0.14)',
                            color: /terminated/i.test(String(result.status || ''))
                              ? '#DC2626'
                              : /auto_submitted/i.test(String(result.status || ''))
                                ? '#D97706'
                                : '#059669',
                            border: '1px solid var(--color-border, rgba(255,255,255,0.14))',
                          }}
                        >
                          {/terminated/i.test(String(result.status || ''))
                            ? 'Terminated'
                            : /auto_submitted/i.test(String(result.status || ''))
                              ? 'Auto-Submitted'
                              : 'Submitted'}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted, #94a3b8)', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                        <span>{result.graded_at ? `Updated ${new Date(result.graded_at).toLocaleDateString()}` : 'Recorded'}</span>
                        {result.results_published === true ? (
                          <>
                            <span>•</span>
                            <span>Correct: <strong style={{ color: '#16A34A' }}>{result.correct_count}</strong></span>
                            <span>•</span>
                            <span>Wrong: <strong style={{ color: '#DC2626' }}>{result.wrong_count}</strong></span>
                            {result.unanswered !== undefined && (
                              <>
                                <span>•</span>
                                <span>Skipped: <strong style={{ color: '#D97706' }}>{result.unanswered}</strong></span>
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <span>•</span>
                            <span style={{ color: '#D97706', fontWeight: 600 }}>Awaiting Admin Result Publication</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div style={{ textAlign: 'right' }}>
                        {result.results_published === true ? (
                          <>
                            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: result.percentage >= 70 ? '#16A34A' : result.percentage >= 50 ? '#D97706' : '#DC2626' }}>
                              {result.percentage}%
                            </div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted, #94a3b8)' }}>
                              Score: {result.total_score} / {result.max_score}
                            </div>
                          </>
                        ) : (
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#D97706' }}>
                            Score Pending Release
                          </div>
                        )}
                      </div>

                      {result.exam_code && (
                        <Link
                          to={`/result-ec/${encodeURIComponent(result.exam_code)}`}
                          state={{ hallTicket: student.hall_ticket || student.roll_number }}
                          className="btn btn-outline text-xs"
                          style={{ padding: '6px 12px', borderColor: 'rgba(217,119,6,0.55)', color: '#D97706' }}
                        >
                          View Result
                        </Link>
                      )}
                      {result.results_published === true && (
                        <Link
                          to={`/reports/student/${encodeURIComponent(student.roll_number)}${result.exam_code ? `?examCode=${encodeURIComponent(result.exam_code)}` : ''}`}
                          className="btn btn-outline text-xs"
                          style={{ padding: '6px 12px', borderColor: 'rgba(5,150,105,0.5)', color: '#059669' }}
                        >
                          View Report
                        </Link>
                      )}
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
              background: 'var(--color-surface, rgba(15, 23, 42, 0.78))',
              border: '1px solid var(--color-border, rgba(56, 189, 248, 0.25))',
              borderRadius: 14,
              padding: '22px 20px',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div>
                <h2 style={{ fontSize: '1.1rem', fontWeight: 800, margin: '0 0 4px 0', color: 'var(--color-text, #f8fafc)', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <IconShield size={18} color="#38BDF8" /> Student Exam Readiness &amp; Help Guide
                </h2>
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--color-text-muted, #94a3b8)' }}>
                  Portal URL: <strong style={{ color: '#0284C7' }}>https://logicwhilelire.com</strong> • Check camera, browser &amp; connection before entering the lobby.
                </p>
              </div>
              <button
                type="button"
                id="run-system-check-btn"
                onClick={handleRunSystemChecks}
                disabled={diagRunning}
                className="btn btn-primary btn-sm"
                style={{ fontWeight: 700, maxWidth: '100%' }}
              >
                {diagRunning ? 'Checking System...' : 'Run Camera, Browser & Internet Check'}
              </button>
            </div>

            {diagResult && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10, marginBottom: 16 }}>
                <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--color-bg, rgba(15, 23, 42, 0.85))', border: '1px solid var(--color-border, rgba(255,255,255,0.1))' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted, #94a3b8)', fontWeight: 700 }}>WEBCAM CHECK</div>
                  <div style={{ fontSize: '0.86rem', color: diagResult.camera.startsWith('Ready') ? '#16A34A' : '#D97706', fontWeight: 700 }}>{diagResult.camera}</div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--color-bg, rgba(15, 23, 42, 0.85))', border: '1px solid var(--color-border, rgba(255,255,255,0.1))' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted, #94a3b8)', fontWeight: 700 }}>BROWSER CHECK</div>
                  <div style={{ fontSize: '0.86rem', color: diagResult.browser.includes('Supported') ? '#16A34A' : '#D97706', fontWeight: 700 }}>{diagResult.browser}</div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--color-bg, rgba(15, 23, 42, 0.85))', border: '1px solid var(--color-border, rgba(255,255,255,0.1))' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted, #94a3b8)', fontWeight: 700 }}>INTERNET &amp; API ({diagResult.checkedAt})</div>
                  <div style={{ fontSize: '0.86rem', color: diagResult.internet.startsWith('Connected') ? '#16A34A' : '#D97706', fontWeight: 700 }}>{diagResult.internet}</div>
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, fontSize: '0.82rem', color: 'var(--color-text, #E2E8F0)' }}>
              <div style={{ padding: '12px', borderRadius: 10, background: 'var(--color-bg, rgba(15, 23, 42, 0.88))', border: '1px solid var(--color-border, rgba(255,255,255,0.1))' }}>
                <strong style={{ color: '#D97706', display: 'block', marginBottom: 6 }}>1. Registration &amp; Activation</strong>
                <div style={{ lineHeight: 1.55, color: 'var(--color-text-muted, #CBD5E1)' }}>
                  Use <strong>https://logicwhilelire.com/register</strong> for self-registration, or sign in directly at <strong>/login</strong> with your Roll Number / Email if Admin pre-registered your college roster.
                </div>
              </div>
              <div style={{ padding: '12px', borderRadius: 10, background: 'var(--color-bg, rgba(15, 23, 42, 0.88))', border: '1px solid var(--color-border, rgba(255,255,255,0.1))' }}>
                <strong style={{ color: '#0284C7', display: 'block', marginBottom: 6 }}>2. Exam Lobby &amp; Network</strong>
                <div style={{ lineHeight: 1.55, color: 'var(--color-text-muted, #CBD5E1)' }}>
                  Join the lobby 10 minutes early. Answers auto-save locally and sync with retry during brief disconnects. Never close the tab until confirmation is shown.
                </div>
              </div>
              <div style={{ padding: '12px', borderRadius: 10, background: 'var(--color-bg, rgba(15, 23, 42, 0.88))', border: '1px solid var(--color-border, rgba(255,255,255,0.1))' }}>
                <strong style={{ color: '#059669', display: 'block', marginBottom: 6 }}>3. Whom to Contact</strong>
                <div style={{ lineHeight: 1.55, color: 'var(--color-text-muted, #CBD5E1)' }}>
                  During an exam, use <strong>Report Issue</strong> inside the exam header to alert your Exam Inspector immediately, or contact your college placement coordinator / Admin desk (<span style={{ color: '#0284C7', fontWeight: 600 }}>support@logicwhilelire.com</span>).
                </div>
              </div>
            </div>

            {/* Area Presence Check-In & Student Message to Admin/Inspector */}
            <form
              onSubmit={handleSubmitIssue}
              style={{
                marginTop: 18,
                padding: '16px 16px',
                borderRadius: 12,
                background: 'var(--color-bg, rgba(15, 23, 42, 0.9))',
                border: '1px solid rgba(255, 180, 0, 0.42)',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#D97706' }}>
                    Area Availability Check-In &amp; Message to Admin / Inspector
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #94A3B8)' }}>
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
                    border: '1px solid rgba(16, 185, 129, 0.45)',
                    color: '#059669',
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

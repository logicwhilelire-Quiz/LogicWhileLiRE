import { useState, useEffect, lazy, Suspense } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import { getStudentDashboard, authLogout } from '../lib/api';
import { API_BASE_URL } from '../lib/config';
import { getClientDeviceId, getClientTabId, setStoredTabToken } from '../lib/deviceIdentity';
import { detectMobileOrTabletDevice } from '../lib/deviceTelemetry';
import { inferCourseFromBranch } from '../constants/academicCatalog';
import BrandLogo from '../components/BrandLogo';
import AnimatedPage from '../components/AnimatedPage';
import ThemeToggle from '../components/ui/ThemeToggle';
import {
  IconLaunch,
  IconTrophy,
  IconKey,
  IconFlash,
  IconAlert,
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
  section_report?: Array<{
    section: string;
    score: number;
    max_marks: number;
    correct: number;
    wrong: number;
    skipped: number;
  }>;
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
  const [dashboardSessionExpired, setDashboardSessionExpired] = useState(false);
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
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);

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
        setDashboardSessionExpired(false);
        const res = await getStudentDashboard();
        if (res.data?.success) {
          setStudent(res.data.student || localCandidate);
          if (res.data.student) {
            try { localStorage.setItem('student_user', JSON.stringify(res.data.student)); } catch { }
          }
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
          setDashboardSessionExpired(true);
          setDashboardError('Your student session expired or was signed in on another tab. Please sign in again to load your exams and past results.');
        } else {
          setDashboardSessionExpired(false);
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
    const mobileCheck = detectMobileOrTabletDevice(true);
    if (mobileCheck.isRestricted) {
      setLaunchError(mobileCheck.reason);
      return;
    }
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
          timeout: 20000,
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

        const isReleased = Boolean(data.is_released || data.status === 'released') && !data.paused;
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

      // When the exam has been scheduled/paused and waiting for administrator/inspector start or resume:
      if (errCode === 'EXAM_NOT_STARTED_BY_INSPECTOR' || errCode === 'EXAM_NOT_STARTED' || errCode === 'EXAM_PAUSED') {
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
        <style>{`
          .lw-student-70-shell {
            width: 70%;
            max-width: 1280px;
            margin: 0 auto;
          }
          @media (max-width: 1024px) {
            .lw-student-70-shell {
              width: 92%;
            }
          }
          @media (max-width: 768px) {
            .lw-student-70-shell {
              width: 100%;
            }
          }
          .lw-student-top-grid {
            display: grid;
            grid-template-columns: minmax(260px, 4fr) 6fr;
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

        {/* 1. Header: Logo top left + utility controls */}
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
            className="lw-student-70-shell"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <a
              href="https://logicwhile.com"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="LogicWhile — Visit logicwhile.com"
              style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
            >
              <BrandLogo size="sm" variant="standard" showTagline={true} />
            </a>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                id="open-support-modal-btn"
                onClick={() => setShowSupportModal(true)}
                className="btn btn-outline text-xs"
                style={{ padding: '6px 12px', borderRadius: 6 }}
              >
                Report Problem / Check
              </button>

              <ThemeToggle className="ml-1" />

              <button
                onClick={() => handleLogout()}
                className="btn btn-outline text-xs"
                style={{ padding: '6px 14px', borderRadius: 6 }}
              >
                Log Out
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Container (Centred, ~70% wide on desktop, stacked on mobile) */}
        <main className="lw-student-70-shell" style={{ padding: '24px 16px' }}>
          {/* Security Upgrade Prompt when signed in via first-time roster onboarding default */}
          {student.must_change_password && (
            <div
              style={{
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                borderRadius: 12,
                padding: '12px 16px',
                marginBottom: 18,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#FDE68A', fontSize: '0.84rem' }}>
                <IconShield size={16} color="#F59E0B" />
                <span>You signed in with onboarding credentials. Set a personal password now.</span>
              </div>
              <Link
                to="/forgot-password"
                className="btn btn-outline text-xs"
                style={{ padding: '6px 12px', borderColor: '#F59E0B', color: '#FBBF24', whiteSpace: 'nowrap', fontWeight: 700 }}
              >
                Set Personal Password &rarr;
              </Link>
            </div>
          )}

          {/* 2. Two Columns: Left = Student Info; Right = Upcoming & Available Exams */}
          <div className="lw-student-top-grid">
            {/* Left Column: Read-Only Student Information */}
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
                gap: 14,
                boxShadow: '0 4px 20px rgba(0, 0, 0, 0.08)',
              }}
            >
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--lw-gold-text, #FFB400)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 10 }}>
                  Student Profile
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.84rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Hall Ticket</span>
                    <strong style={{ fontFamily: 'monospace', color: 'var(--lw-gold-text, #FFB400)' }}>{student.hall_ticket || student.roll_number}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Name</span>
                    <strong style={{ color: 'var(--color-text)', textAlign: 'right' }}>{student.name}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>College</span>
                    <strong style={{ color: 'var(--color-text)', textAlign: 'right' }}>{student.college_name || 'Institution'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Course</span>
                    <strong style={{ color: 'var(--color-text)' }}>
                      {student.course || ((student.branch || (student as any).branch_code) ? inferCourseFromBranch(String(student.branch || (student as any).branch_code)) : '') || '—'}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Branch</span>
                    <strong style={{ color: 'var(--color-text)' }}>{student.branch || (student as any).branch_code || '—'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Section</span>
                    <strong style={{ color: 'var(--color-text)' }}>{student.section || '—'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderRadius: 8, background: 'var(--color-surface-2, rgba(15, 23, 42, 0.35))', border: '1px solid var(--color-border)' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>Passing Year</span>
                    <strong style={{ color: 'var(--color-text)' }}>{student.passing_year || student.year_of_passing || student.batch || '—'}</strong>
                  </div>
                </div>
              </div>

              <Link
                to="/forgot-password"
                className="btn btn-ghost text-xs"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '7px 12px', width: '100%', border: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}
              >
                Reset Password (Forgot Password)
              </Link>
            </section>

            {/* Right Column: Upcoming & Available Exams */}
            <section
              id="student-upcoming-exams-section"
              style={{
                background: 'var(--color-surface, rgba(15, 23, 42, 0.9))',
                border: '1.5px solid rgba(255, 180, 0, 0.48)',
                borderRadius: 14,
                padding: '20px 22px',
                boxShadow: '0 8px 28px rgba(14, 165, 233, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 14,
              }}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <IconFlash size={18} color="#10B981" />
                    <h1 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0, color: 'var(--color-text)' }}>
                      Upcoming &amp; Available Exams
                    </h1>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="text-muted text-xs" style={{ fontWeight: 700, color: 'var(--color-primary, #38BDF8)' }}>
                      {upcomingExams.length} available
                    </span>
                    <button
                      type="button"
                      onClick={() => setRefreshTrigger((n) => n + 1)}
                      className="btn btn-outline text-xs"
                      style={{ padding: '5px 10px', borderRadius: 6, fontSize: '0.74rem' }}
                    >
                      Refresh
                    </button>
                  </div>
                </div>

                {dashboardError && (
                  <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10, background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.42)', color: 'var(--color-danger, #EF4444)', fontSize: '0.84rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <IconAlert size={14} color="#EF4444" /> {dashboardError}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {dashboardSessionExpired && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={async () => {
                            try { await authLogout(); } catch { }
                            localStorage.removeItem('student_token');
                            localStorage.removeItem('student_user');
                            sessionStorage.removeItem('student_token');
                            navigate('/student/login');
                          }}
                          style={{ padding: '4px 12px', fontSize: '0.74rem', fontWeight: 700 }}
                        >
                          Sign In Again &rarr;
                        </button>
                      )}
                      <button type="button" className="btn btn-sm btn-outline" onClick={() => setRefreshTrigger((n) => n + 1)} style={{ padding: '4px 10px', fontSize: '0.74rem' }}>Retry</button>
                    </div>
                  </div>
                )}

                {launchError && (
                  <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10, background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.42)', color: 'var(--color-danger, #EF4444)', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <IconAlert size={14} color="#EF4444" /> {launchError}
                  </div>
                )}

                {/* Active Unfinished Attempts inside Exams Panel */}
                {inProgressAttempts.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                    {inProgressAttempts.map((att) => {
                      const minsLeft = Math.floor((att.remaining_seconds || 0) / 60);
                      const secsLeft = (att.remaining_seconds || 0) % 60;
                      return (
                        <div
                          key={att.id}
                          style={{
                            background: 'rgba(245, 158, 11, 0.1)',
                            border: '1.5px solid rgba(251, 191, 36, 0.45)',
                            borderRadius: 10,
                            padding: '12px 14px',
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <div>
                            <div style={{ fontSize: '0.92rem', fontWeight: 800, color: 'var(--color-text)' }}>
                              {att.exam_title} <span style={{ fontSize: '0.74rem', color: '#FBBF24' }}>(In progress, resume)</span>
                            </div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                              Section: <strong>{att.current_section}</strong> · Left: <strong style={{ color: '#10B981' }}>{minsLeft}m {String(secsLeft).padStart(2, '0')}s</strong>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleLaunchExam(att.exam_code)}
                            className="btn btn-primary text-xs"
                            style={{ padding: '7px 14px', fontWeight: 800, background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)' }}
                          >
                            Resume &rarr;
                          </button>
                        </div>
                      );
                    })}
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
                      padding: '22px 18px',
                      textAlign: 'center',
                    }}
                  >
                    <h3 style={{ fontSize: '0.98rem', fontWeight: 800, margin: '0 0 6px 0', color: 'var(--color-text)' }}>
                      No upcoming exam scheduled for your section right now
                    </h3>
                    <p className="text-muted text-xs" style={{ margin: 0 }}>
                      Have an exam code from your invigilator? Enter it below to launch.
                    </p>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
                    {[...upcomingExams]
                      .sort((a, b) => Number(Boolean(b.is_launched)) - Number(Boolean(a.is_launched)))
                      .map((exam) => (
                        <div
                          key={exam.id}
                          style={{
                            background: exam.is_launched ? 'rgba(16, 185, 129, 0.1)' : 'var(--color-surface-2, rgba(15, 23, 42, 0.35))',
                            border: exam.is_launched ? '1.5px solid rgba(16, 185, 129, 0.55)' : '1px solid rgba(255, 180, 0, 0.32)',
                            borderRadius: 12,
                            padding: '14px 16px',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
                              <h3 style={{ fontSize: '0.98rem', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
                                {exam.title || exam.exam_name || exam.name || 'Assigned Examination'}
                              </h3>
                              <span
                                style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                  padding: '2px 7px',
                                  borderRadius: 10,
                                  background: exam.is_launched ? 'rgba(16, 185, 129, 0.18)' : 'rgba(34, 197, 94, 0.14)',
                                  color: exam.is_launched ? '#10B981' : '#16A34A',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {exam.is_launched ? 'Live Now' : 'Scheduled'}
                              </span>
                            </div>
                            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {(exam.code || exam.exam_code) && (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                  <IconKey size={13} color="#FF7A00" /> Code: <strong style={{ color: 'var(--lw-gold-text, #D97706)', fontFamily: 'monospace' }}>{exam.code || exam.exam_code}</strong>
                                </div>
                              )}
                              <div>Duration: <strong style={{ color: 'var(--color-text)' }}>{exam.duration_minutes || 60} min</strong></div>
                              {exam.start_time && !Number.isNaN(new Date(exam.start_time).getTime()) && (
                                <div>
                                  Starts: <strong style={{ color: 'var(--color-text)' }}>{new Date(exam.start_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })} IST</strong>
                                </div>
                              )}
                              {exam.end_time && !Number.isNaN(new Date(exam.end_time).getTime()) && (
                                <div>
                                  Ends: <strong style={{ color: 'var(--color-text)' }}>{new Date(exam.end_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })} IST</strong>
                                </div>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={launchingCode === String(exam.code || exam.exam_code || exam.id).toUpperCase()}
                            onClick={() => handleLaunchExam(exam.code || exam.exam_code || exam.id)}
                            className="btn btn-primary w-full text-xs"
                            style={{ padding: '9px', fontWeight: 700, textAlign: 'center', background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)', color: '#ffffff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                          >
                            <IconLaunch size={14} /> {launchingCode === String(exam.code || exam.exam_code || exam.id).toUpperCase() ? 'Entering Lobby...' : 'Launch Assessment →'}
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* Compact direct code entry inside Right Column */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 10, borderTop: '1px solid var(--color-border)' }}>
                <input
                  id="dashboard-exam-code-input"
                  type="text"
                  placeholder="Or enter Exam Code (e.g. EXAM2026)"
                  value={examCodeInput}
                  onChange={(e) => {
                    setExamCodeInput(e.target.value.toUpperCase());
                    setLaunchError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleLaunchExam();
                  }}
                  style={{
                    flex: '1 1 180px',
                    minWidth: 0,
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: 'var(--color-bg, rgba(15, 23, 42, 0.8))',
                    border: '1px solid rgba(255, 190, 0, 0.4)',
                    color: 'var(--color-text, #f8fafc)',
                    fontSize: '0.86rem',
                    fontFamily: 'monospace',
                    fontWeight: 700,
                  }}
                />
                <button
                  id="dashboard-launch-exam-btn"
                  type="button"
                  onClick={() => handleLaunchExam()}
                  className="btn btn-primary text-xs"
                  style={{ padding: '9px 16px', fontWeight: 800, background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)', color: '#ffffff' }}
                >
                  Launch Exam &rarr;
                </button>
              </div>
            </section>
          </div>

          {/* 3. College Ranking (Own Rank & Total Participants Only — No Peer Names or Scores) */}
          <section
            aria-label="College Ranking"
            style={{
              background: 'var(--color-surface, rgba(30, 41, 59, 0.5))',
              border: '1px solid rgba(217, 119, 6, 0.35)',
              borderRadius: 12,
              padding: '18px 22px',
              marginBottom: 24,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <IconTrophy size={24} color="#D97706" />
              <div>
                <h2 style={{ fontSize: '1.05rem', fontWeight: 800, margin: 0, color: 'var(--color-text)' }}>
                  College Ranking
                </h2>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  {student.college_name || 'Your Institution'} · Private view (own rank &amp; total participants only)
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: 22, flexWrap: 'wrap' }}>
              <div>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#D97706', textTransform: 'uppercase', display: 'block' }}>
                  Your Rank
                </span>
                <strong style={{ fontSize: '1.75rem', fontWeight: 900, color: '#D97706' }}>
                  {pastResults.some((r) => r.results_published === true) && rank?.college_rank
                    ? `#${rank.college_rank}`
                    : '—'}
                </strong>
              </div>
              <div>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#10B981', textTransform: 'uppercase', display: 'block' }}>
                  Average Score
                </span>
                <strong style={{ fontSize: '1.35rem', fontWeight: 800, color: '#10B981' }}>
                  {(() => {
                    const pub = pastResults.filter((r) => r.results_published === true);
                    if (pub.length === 0) return '—';
                    const avg = Math.round(pub.reduce((s, r) => s + Number(r.percentage || 0), 0) / pub.length);
                    return `${avg}%`;
                  })()}
                </strong>
              </div>
              <div>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', display: 'block' }}>
                  Assessments Taken
                </span>
                <strong style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  {pastResults.length}
                </strong>
              </div>
              <div>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', display: 'block' }}>
                  Total Participants
                </span>
                <strong style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  {rank?.college_total_students || 0}
                </strong>
              </div>
            </div>
          </section>

          {/* 4. Past Exams & Results (Exam Name, Total Score, Correct Answers, Percentage & Section Report) */}
          <section aria-label="Past Exams and Results">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 800, margin: 0, color: 'var(--color-text)' }}>
                Past Exams &amp; Results
              </h2>
              <span className="text-muted text-xs">
                {loading && pastResults.length === 0 ? 'Loading...' : `${pastResults.length} attempt${pastResults.length !== 1 ? 's' : ''}`}
              </span>
            </div>

            {loading && pastResults.length === 0 ? (
              <div style={{ background: 'var(--color-surface)', border: '1px dashed var(--color-border)', borderRadius: 12, padding: '24px', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                Loading your completed attempts...
              </div>
            ) : pastResults.length === 0 ? (
              <div style={{ background: 'var(--color-surface)', border: '1px dashed var(--color-border)', borderRadius: 12, padding: '28px 20px', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.88rem' }}>
                You haven&apos;t completed any assessments yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {pastResults.map((result) => {
                  const isPublished = result.results_published === true;
                  const secRows = Array.isArray(result.section_report) ? result.section_report : [];
                  const isOpen = expandedReportId === String(result.id);
                  return (
                    <div
                      key={result.id}
                      style={{
                        background: 'var(--color-surface, rgba(15, 23, 42, 0.6))',
                        border: '1px solid var(--color-border, rgba(255, 255, 255, 0.08))',
                        borderRadius: 10,
                        padding: '16px 20px',
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
                        <div>
                          <h3 style={{ fontSize: '1rem', fontWeight: 800, margin: '0 0 6px', color: 'var(--color-text)' }}>
                            {result.exam_title}
                          </h3>
                          {isPublished ? (
                            <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                              <span>Total Score: <strong style={{ color: 'var(--color-text)' }}>{result.total_score} / {result.max_score}</strong></span>
                              <span>Correct Answers: <strong style={{ color: '#16A34A' }}>{result.correct_count}</strong></span>
                              <span>Percentage: <strong style={{ color: result.percentage >= 70 ? '#16A34A' : result.percentage >= 50 ? '#D97706' : '#DC2626' }}>{result.percentage}%</strong></span>
                            </div>
                          ) : (
                            <div style={{ fontSize: '0.82rem', color: '#D97706', fontWeight: 600 }}>
                              Awaiting Admin Result Publication
                            </div>
                          )}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {isPublished && secRows.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandedReportId(isOpen ? null : String(result.id))}
                              className="btn btn-outline text-xs"
                              style={{ padding: '6px 12px' }}
                            >
                              {isOpen ? 'Hide Section Report' : 'Section Report'}
                            </button>
                          )}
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
                        </div>
                      </div>

                      {isPublished && isOpen && secRows.length > 0 && (
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--color-border)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                          {secRows.map((sr) => (
                            <div
                              key={sr.section}
                              style={{
                                padding: '8px 10px',
                                borderRadius: 8,
                                background: 'var(--color-surface-2, rgba(15, 23, 42, 0.45))',
                                border: '1px solid var(--color-border)',
                                fontSize: '0.8rem',
                              }}
                            >
                              <div style={{ fontWeight: 700, color: 'var(--color-text)' }}>{sr.section}</div>
                              <div style={{ color: 'var(--color-text-muted)', marginTop: 2 }}>
                                Marks: <strong style={{ color: '#10B981' }}>{sr.score} / {sr.max_marks}</strong> · Correct: <strong>{sr.correct}</strong>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </main>

        {/* Report Problem & Readiness Check Modal (kept out of 4 main dashboard sections per STU-1) */}
        {showSupportModal && (
          <div
            onClick={() => setShowSupportModal(false)}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9990,
              background: 'rgba(3, 7, 18, 0.78)',
              backdropFilter: 'blur(6px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: 580,
                width: '100%',
                maxHeight: '90vh',
                overflowY: 'auto',
                background: 'var(--color-surface, #0F172A)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                borderRadius: 14,
                padding: '20px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h2 style={{ fontSize: '1.05rem', fontWeight: 800, margin: 0, color: 'var(--color-text)' }}>
                  System Check &amp; Report a Problem
                </h2>
                <button
                  type="button"
                  onClick={() => setShowSupportModal(false)}
                  className="btn btn-outline text-xs"
                  style={{ padding: '4px 10px' }}
                >
                  Close
                </button>
              </div>

              <div style={{ marginBottom: 16 }}>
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
                {diagResult && (
                  <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, fontSize: '0.8rem' }}>
                    <div style={{ padding: 8, borderRadius: 8, border: '1px solid var(--color-border)' }}>
                      <div style={{ color: 'var(--color-text-muted)', fontSize: '0.7rem' }}>WEBCAM</div>
                      <strong style={{ color: diagResult.camera.startsWith('Ready') ? '#16A34A' : '#D97706' }}>{diagResult.camera}</strong>
                    </div>
                    <div style={{ padding: 8, borderRadius: 8, border: '1px solid var(--color-border)' }}>
                      <div style={{ color: 'var(--color-text-muted)', fontSize: '0.7rem' }}>BROWSER</div>
                      <strong style={{ color: '#16A34A' }}>{diagResult.browser}</strong>
                    </div>
                    <div style={{ padding: 8, borderRadius: 8, border: '1px solid var(--color-border)' }}>
                      <div style={{ color: 'var(--color-text-muted)', fontSize: '0.7rem' }}>INTERNET ({diagResult.checkedAt})</div>
                      <strong style={{ color: diagResult.internet.startsWith('Connected') ? '#16A34A' : '#D97706' }}>{diagResult.internet}</strong>
                    </div>
                  </div>
                )}
              </div>

              <form onSubmit={handleSubmitIssue} style={{ borderTop: '1px solid var(--color-border)', paddingTop: 14 }}>
                <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#D97706', marginBottom: 8 }}>
                  Message Admin / Inspector
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, marginBottom: 8 }}>
                  <select value={issueType} onChange={(e) => setIssueType(e.target.value)} className="form-input" style={{ fontSize: '0.84rem' }}>
                    <option value="general_support">General Support / Problem</option>
                    <option value="technical_issue">Technical / Login Issue</option>
                    <option value="area_presence">Exam Area Check-In</option>
                  </select>
                  <input
                    type="text"
                    value={issueExamCode}
                    onChange={(e) => setIssueExamCode(e.target.value.toUpperCase())}
                    placeholder="Exam Code (optional)"
                    className="form-input"
                    style={{ fontSize: '0.84rem', fontFamily: 'monospace' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={issueMessage}
                    onChange={(e) => setIssueMessage(e.target.value)}
                    placeholder="Describe issue for Admin & Inspector..."
                    className="form-input"
                    style={{ flex: '1 1 240px', fontSize: '0.86rem' }}
                  />
                  <button type="submit" disabled={sendingIssue || !issueMessage.trim()} className="btn btn-primary btn-sm" style={{ fontWeight: 700 }}>
                    {sendingIssue ? 'Sending...' : 'Send Message'}
                  </button>
                </div>
                {issueFeedback && (
                  <div style={{ marginTop: 8, fontSize: '0.8rem', fontWeight: 600, color: issueFeedback.ok ? '#4ADE80' : '#F87171' }}>
                    {issueFeedback.text}
                  </div>
                )}
                {myIssues.length > 0 && (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {myIssues.slice(0, 3).map((iss) => (
                      <div key={iss.id} style={{ padding: 8, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)', border: '1px solid var(--color-border)', fontSize: '0.78rem' }}>
                        <strong style={{ color: '#38BDF8' }}>{iss.exam_code || 'PORTAL'} · {iss.status}</strong> — {iss.details}
                      </div>
                    ))}
                  </div>
                )}
              </form>
            </div>
          </div>
        )}
      </div>
    </AnimatedPage>
  );
}

import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import ErrorBoundary from './components/ErrorBoundary';
import PageLoader from './components/PageLoader';
import RequireStaffRoute from './components/RequireStaffRoute';
import RequireStudentRoute from './components/RequireStudentRoute';
import RequireDesktopExamDevice from './components/exam/RequireDesktopExamDevice';

const ADMIN_INSPECTOR_ROLES = ['super_admin', 'admin', 'inspector', 'college_admin'];
const MASTER_GOVERNANCE_ROLES = ['super_admin', 'admin'];
const FACULTY_WORKSPACE_ROLES = ['super_admin', 'admin', 'inspector', 'college_admin', 'faculty'];

// Resilient lazy loader: automatically purges stale cache and reloads on deployment chunk hash changes
function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (error: any) {
      console.warn('[ChunkLoader] Module import failed, auto-recovering:', error);
      const msg = error?.message || '';
      const isChunkError =
        msg.includes('dynamically imported module') ||
        msg.includes('Importing a module script failed') ||
        error?.name === 'ChunkLoadError';

      if (isChunkError && typeof window !== 'undefined') {
        const key = 'chunk_retry_' + window.location.pathname;
        const last = sessionStorage.getItem(key);
        const now = Date.now();
        if (!last || now - Number(last) > 10000) {
          sessionStorage.setItem(key, String(now));
          if ('caches' in window) {
            try {
              const keys = await caches.keys();
              await Promise.all(keys.map((k) => caches.delete(k)));
            } catch {}
          }
          window.location.href = window.location.pathname + '?_t=' + now;
          return new Promise(() => {}) as any;
        }
      }
      throw error;
    }
  });
}

// Code-split routes for optimal performance and smaller initial bundles
const StudentLoginPage = lazyWithRetry(() => import('./pages/StudentLoginPage'));
const StudentDashboardPage = lazyWithRetry(() => import('./pages/StudentDashboardPage'));
const VerifyEmailPage = lazyWithRetry(() => import('./pages/VerifyEmailPage'));
const CandidateRegisterGatePage = lazyWithRetry(() => import('./pages/CandidateRegisterGatePage'));
const WaitingLobbyPage = lazyWithRetry(() => import('./pages/WaitingLobbyPage'));
const ForgotPasswordPage = lazyWithRetry(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazyWithRetry(() => import('./pages/ResetPasswordPage'));
const EnrollPage = lazyWithRetry(() => import('./pages/EnrollPage'));
const OTPVerifyPage = lazyWithRetry(() => import('./pages/OTPVerifyPage'));
const ExamPage = lazyWithRetry(() => import('./pages/ExamPage'));
const LeaderboardPage = lazyWithRetry(() => import('./pages/LeaderboardPage'));
const AdminLoginPage = lazyWithRetry(() => import('./pages/admin/AdminLoginPage'));
const CreateExamPage = lazyWithRetry(() => import('./pages/admin/CreateExamPage'));
const ImportQuestionsPage = lazyWithRetry(() => import('./pages/admin/ImportQuestionsPage'));
const SessionsPage = lazyWithRetry(() => import('./pages/admin/SessionsPage'));
const ReportsPage = lazyWithRetry(() => import('./pages/admin/ReportsPage'));
const AnalyticsPage = lazyWithRetry(() => import('./pages/admin/AnalyticsPage'));
const StaffManagementPage = lazyWithRetry(() => import('./pages/admin/StaffManagementPage'));

// ── NEW: Exam Code System (No OTP) ──────────────────────────────
const InspectorLoginPage = lazyWithRetry(() => import('./pages/InspectorLoginPage'));
const FacultyLoginPage = lazyWithRetry(() => import('./pages/FacultyLoginPage'));
const StaffLoginPage = lazyWithRetry(() => import('./pages/StaffLoginPage'));
const LandingPage = lazyWithRetry(() => import('./pages/LandingPage'));
const EnterExamPage = lazyWithRetry(() => import('./pages/EnterExamPage'));
const InstructionsPage = lazyWithRetry(() => import('./pages/InstructionsPage'));
const ExamCodeQuizPage = lazyWithRetry(() => import('./pages/ExamCodeQuizPage'));
const ResultECPage = lazyWithRetry(() => import('./pages/ResultECPage'));
const LeaderboardECPage = lazyWithRetry(() => import('./pages/LeaderboardECPage'));
const ApplicationLeaderboardPage = lazyWithRetry(() => import('./pages/ApplicationLeaderboardPage'));
const InstitutionalStudentReportPage = lazyWithRetry(() => import('./pages/InstitutionalStudentReportPage'));
const AboutPage = lazyWithRetry(() => import('./pages/AboutPage'));
const NotFoundPage = lazyWithRetry(() => import('./pages/NotFoundPage'));

// ── NEW: Admin pages ─────────────────────────────────────────────
const CollegesPage = lazyWithRetry(() => import('./pages/admin/CollegesPage'));
const ExamCodesPage = lazyWithRetry(() => import('./pages/admin/ExamCodesPage'));

// ── LogicWhileLiRE Clean Admin Control Center ───────────────────────
const Dashboard = lazyWithRetry(() => import('./pages/admin/Dashboard'));
const ExamControl = lazyWithRetry(() => import('./pages/admin/ExamControl'));
const QuestionControl = lazyWithRetry(() => import('./pages/admin/QuestionControl'));
const StudentControl = lazyWithRetry(() => import('./pages/admin/StudentControl'));
const MonitorControl = lazyWithRetry(() => import('./pages/admin/MonitorControl'));
const ResultControl = lazyWithRetry(() => import('./pages/admin/ResultControl'));
const SettingsControl = lazyWithRetry(() => import('./pages/admin/SettingsControl'));
const InstructorConsolePage = lazyWithRetry(() => import('./pages/admin/InstructorConsolePage'));
const HierarchyManagementPage = lazyWithRetry(() => import('./pages/admin/HierarchyManagementPage'));
const ActivityLogPage = lazyWithRetry(() => import('./pages/admin/ActivityLogPage'));
const MailLogsPage = lazyWithRetry(() => import('./pages/admin/MailLogsPage'));
const SystemHealthPage = lazyWithRetry(() => import('./pages/admin/SystemHealthPage'));

function AppRoutes() {
  return (
    <div style={{ width: '100%', minHeight: '100%', display: 'flex', flexDirection: 'column', flex: 1 }}>
      <Routes>
        {/* ── PUBLIC LANDING & UNIFIED STAFF PORTAL ── */}
        <Route path="/" element={<LandingPage />} />
        <Route path="/staff" element={<StaffLoginPage />} />
        <Route path="/staff/login" element={<StaffLoginPage />} />
        <Route path="/faculty" element={<FacultyLoginPage />} />
        <Route path="/faculty/login" element={<FacultyLoginPage />} />
        <Route path="/faculty-login" element={<FacultyLoginPage />} />
        <Route path="/inspector" element={<InspectorLoginPage />} />
        <Route path="/inspector/login" element={<InspectorLoginPage />} />
        <Route path="/instructor" element={<Navigate to="/inspector" replace />} />
        <Route path="/instructor/login" element={<Navigate to="/inspector" replace />} />
        <Route path="/inspector/console" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><InstructorConsolePage /></RequireStaffRoute>} />
        <Route path="/inspector/console/:examCode" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><InstructorConsolePage /></RequireStaffRoute>} />
        <Route path="/inspector/monitor" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/inspector/monitor/:examId" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/inspector/results" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><ResultControl /></RequireStaffRoute>} />

        {/* ── EXAM CODE SYSTEM (No OTP — Hall Ticket + Code) ── */}
        <Route path="/enter-exam" element={<EnterExamPage />} />
        <Route path="/application-lab" element={<EnterExamPage />} />
        <Route path="/lab" element={<Navigate to="/enter-exam" replace />} />
        <Route path="/exam/enter" element={<EnterExamPage />} />
        <Route path="/exam-enter" element={<EnterExamPage />} />
        <Route path="/instructions/:examCode" element={<RequireDesktopExamDevice><InstructionsPage /></RequireDesktopExamDevice>} />
        <Route path="/quiz/:examCode" element={<RequireDesktopExamDevice><ExamCodeQuizPage /></RequireDesktopExamDevice>} />
        <Route path="/result-ec/:examCode" element={<RequireStudentRoute allowStaff allowActiveAttempt><ResultECPage /></RequireStudentRoute>} />
        <Route path="/leaderboard-ec/:examCode" element={<RequireStaffRoute allowedRoles={['super_admin', 'admin', 'inspector']}><LeaderboardECPage /></RequireStaffRoute>} />
        <Route path="/leaderboard" element={<RequireStaffRoute allowedRoles={['super_admin', 'admin', 'inspector']}><ApplicationLeaderboardPage /></RequireStaffRoute>} />
        <Route path="/leaderboard/:examCode" element={<RequireStaffRoute allowedRoles={['super_admin', 'admin', 'inspector']}><ApplicationLeaderboardPage /></RequireStaffRoute>} />
        <Route path="/admin/leaderboard" element={<RequireStaffRoute allowedRoles={['super_admin', 'admin', 'inspector']}><ApplicationLeaderboardPage /></RequireStaffRoute>} />
        <Route path="/inspector/leaderboard" element={<RequireStaffRoute allowedRoles={['super_admin', 'admin', 'inspector']}><ApplicationLeaderboardPage /></RequireStaffRoute>} />
        <Route path="/practice" element={<Navigate to="/student/dashboard" replace />} />
        <Route path="/arena" element={<Navigate to="/student/dashboard" replace />} />
        <Route path="/sectors" element={<Navigate to="/student/dashboard" replace />} />

        {/* ── INSTITUTIONAL PERFORMANCE REPORTS (PDF Pages 11-14) ── */}
        <Route path="/reports/student/:hallTicket" element={<RequireStudentRoute allowStaff><InstitutionalStudentReportPage /></RequireStudentRoute>} />
        <Route path="/reports/student" element={<RequireStudentRoute allowStaff><InstitutionalStudentReportPage /></RequireStudentRoute>} />
        <Route path="/student/report/:hallTicket" element={<RequireStudentRoute allowStaff><InstitutionalStudentReportPage /></RequireStudentRoute>} />
        <Route path="/student/report" element={<RequireStudentRoute allowStaff><InstitutionalStudentReportPage /></RequireStudentRoute>} />
        <Route path="/report" element={<RequireStudentRoute allowStaff><InstitutionalStudentReportPage /></RequireStudentRoute>} />

        {/* ── CANDIDATE / STUDENT REGISTRATION PORTAL ── */}
        <Route path="/register" element={<CandidateRegisterGatePage />} />
        <Route path="/student/register" element={<CandidateRegisterGatePage />} />
        <Route path="/student-register" element={<CandidateRegisterGatePage />} />
        <Route path="/register-candidate" element={<CandidateRegisterGatePage />} />
        <Route path="/gate" element={<CandidateRegisterGatePage />} />
        <Route path="/student/dashboard" element={<RequireStudentRoute><StudentDashboardPage /></RequireStudentRoute>} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />

        {/* Contest Waiting Lobby (Section 4 Handoff) */}
        <Route path="/contest/:contestId/waiting-lobby" element={<RequireDesktopExamDevice><WaitingLobbyPage /></RequireDesktopExamDevice>} />
        <Route path="/waiting-lobby/:contestId" element={<RequireDesktopExamDevice><WaitingLobbyPage /></RequireDesktopExamDevice>} />
        <Route path="/lobby/:contestId" element={<RequireDesktopExamDevice><WaitingLobbyPage /></RequireDesktopExamDevice>} />
        <Route path="/contest/waiting-lobby" element={<Navigate to="/enter-exam" replace />} />
        <Route path="/waiting-lobby" element={<Navigate to="/enter-exam" replace />} />
        <Route path="/enter-quiz" element={<Navigate to="/enter-exam" replace />} />

        {/* Student Auth & Recovery */}
        <Route path="/login" element={<StudentLoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/student/login" element={<Navigate to="/login" replace />} />

        {/* Public & Student Exam Routes (legacy) */}
        <Route path="/enroll/:examId" element={<EnrollPage />} />
        <Route path="/enroll/:examId/verify" element={<OTPVerifyPage />} />
        <Route path="/exam" element={<RequireDesktopExamDevice><ExamPage /></RequireDesktopExamDevice>} />
        <Route path="/legacy-leaderboard/:examId" element={<RequireStaffRoute allowedRoles={['super_admin', 'admin', 'inspector']}><LeaderboardPage /></RequireStaffRoute>} />

        {/* Admin Authentication & Control Center */}
        <Route path="/admin" element={<AdminLoginPage />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin/dashboard" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><Dashboard /></RequireStaffRoute>} />
        <Route path="/admin/exams" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><ExamControl /></RequireStaffRoute>} />
        <Route path="/admin/exam-control" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><ExamControl /></RequireStaffRoute>} />
        <Route path="/admin/activity" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><ActivityLogPage /></RequireStaffRoute>} />
        <Route path="/admin/audit-logs" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><ActivityLogPage /></RequireStaffRoute>} />
        <Route path="/admin/mail-logs" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><MailLogsPage /></RequireStaffRoute>} />
        <Route path="/admin/email-logs" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><MailLogsPage /></RequireStaffRoute>} />
        <Route path="/admin/questions" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><QuestionControl /></RequireStaffRoute>} />
        <Route path="/admin/question-control" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><QuestionControl /></RequireStaffRoute>} />
        <Route path="/admin/exam-papers" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><QuestionControl defaultShowPapers={true} /></RequireStaffRoute>} />
        <Route path="/admin/students" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><StudentControl /></RequireStaffRoute>} />
        <Route path="/admin/monitor" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/admin/monitor/:examId" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/admin/monitor-control" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/admin/live-monitor" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/admin/live-monitor/:examId" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><MonitorControl /></RequireStaffRoute>} />
        <Route path="/admin/results" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><ResultControl /></RequireStaffRoute>} />
        <Route path="/admin/result-control" element={<RequireStaffRoute allowedRoles={FACULTY_WORKSPACE_ROLES}><ResultControl /></RequireStaffRoute>} />
        <Route path="/admin/settings" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><SettingsControl /></RequireStaffRoute>} />
        <Route path="/admin/settings-control" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><SettingsControl /></RequireStaffRoute>} />
        <Route path="/admin/health" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><SystemHealthPage /></RequireStaffRoute>} />
        <Route path="/inspector/health" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><SystemHealthPage /></RequireStaffRoute>} />

        {/* Supporting Admin Management Pages */}
        <Route path="/admin/staff" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><StaffManagementPage /></RequireStaffRoute>} />
        <Route path="/admin/create-exam" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><CreateExamPage /></RequireStaffRoute>} />
        <Route path="/admin/import" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><ImportQuestionsPage /></RequireStaffRoute>} />
        <Route path="/admin/questions/import" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><ImportQuestionsPage /></RequireStaffRoute>} />
        <Route path="/admin/sessions" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><SessionsPage /></RequireStaffRoute>} />
        <Route path="/admin/reports" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><ReportsPage /></RequireStaffRoute>} />
        <Route path="/admin/analytics" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><AnalyticsPage /></RequireStaffRoute>} />
        <Route path="/admin/analytics/:examId" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><AnalyticsPage /></RequireStaffRoute>} />
        <Route path="/admin/colleges" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><CollegesPage /></RequireStaffRoute>} />
        <Route path="/admin/hierarchy" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><HierarchyManagementPage /></RequireStaffRoute>} />
        <Route path="/admin/structure" element={<RequireStaffRoute allowedRoles={MASTER_GOVERNANCE_ROLES}><HierarchyManagementPage /></RequireStaffRoute>} />
        <Route path="/admin/exam-codes" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><ExamCodesPage /></RequireStaffRoute>} />
        <Route path="/admin/live-console/:examCode" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><InstructorConsolePage /></RequireStaffRoute>} />
        <Route path="/admin/live-console" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><InstructorConsolePage /></RequireStaffRoute>} />
        <Route path="/admin/inspector" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><InstructorConsolePage /></RequireStaffRoute>} />
        <Route path="/admin/inspector/:examCode" element={<RequireStaffRoute allowedRoles={ADMIN_INSPECTOR_ROLES}><InstructorConsolePage /></RequireStaffRoute>} />

        {/* ── About & Philosophy ── */}
        <Route path="/about" element={<AboutPage />} />

        {/* 404 Fallback */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </div>
  );
}

// Clean, fast institutional assessment app root
export default function App() {
  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <BrowserRouter>
          <Suspense fallback={<PageLoader />}>
            <AppRoutes />
          </Suspense>
        </BrowserRouter>
      </MotionConfig>
    </ErrorBoundary>
  );
}


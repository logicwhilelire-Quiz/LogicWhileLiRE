import axios from 'axios';
import { API_BASE_URL } from './config';

const BASE_URL = API_BASE_URL;

// Set global axios defaults to match api instance resilience
axios.defaults.baseURL = BASE_URL;
axios.defaults.timeout = 60000;
axios.defaults.withCredentials = true;
axios.defaults.xsrfCookieName = 'XSRF-TOKEN';
axios.defaults.xsrfHeaderName = 'x-xsrf-token';

const api = axios.create({
  baseURL: BASE_URL,
  withCredentials: true, // send HttpOnly cookies
  timeout: 60000, // 60s timeout accommodates Render cold starts smoothly
  headers: { 'Content-Type': 'application/json' },
});

// Helper to extract CSRF token cookie when present
const getCookie = (name: string): string | null => {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp('(^|;\\s*)' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[2]) : null;
};

// Request interceptor to attach Bearer token fallback & CSRF token
const requestHandler = (config: any) => {
  const url = config.url || '';
  const isAdminPath = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
  const isAdminEndpoint =
    url.startsWith('/api/admin') ||
    url.startsWith('/api/v1/exams') ||
    url.startsWith('/api/v1/inspector') ||
    url.startsWith('/api/exam-codes');

  const adminToken =
    localStorage.getItem('admin_token') ||
    sessionStorage.getItem('admin_token') ||
    localStorage.getItem('inspector_token') ||
    localStorage.getItem('faculty_token');
  const studentToken = localStorage.getItem('student_token') || sessionStorage.getItem('student_token');
  const sessionToken = localStorage.getItem('session_token') || sessionStorage.getItem('session_token');

  if ((isAdminPath || isAdminEndpoint) && adminToken) {
    config.headers.Authorization = `Bearer ${adminToken}`;
  } else if (studentToken) {
    config.headers.Authorization = `Bearer ${studentToken}`;
  } else if (sessionToken) {
    config.headers.Authorization = `Bearer ${sessionToken}`;
  } else if (adminToken) {
    config.headers.Authorization = `Bearer ${adminToken}`;
  }

  // Cross-domain CSRF cookie attachment
  const xsrfToken = getCookie('XSRF-TOKEN');
  if (xsrfToken && !config.headers['x-xsrf-token']) {
    config.headers['x-xsrf-token'] = xsrfToken;
  }

  return config;
};

api.interceptors.request.use(requestHandler);
axios.interceptors.request.use(requestHandler);

// Resilient retry handler for cold-starts (Render sleep), network errors & 502/503/504
const attachResilientRetry = (instance: any) => {
  instance.interceptors.response.use(
    (response: any) => response,
    async (error: any) => {
      const config = error?.config;
      if (!config) return Promise.reject(error);

      // Clean up invalidated auth tokens on 401
      if (error?.response?.status === 401) {
        const url = config.url || '';
        if (url.startsWith('/api/admin')) {
          const token = localStorage.getItem('admin_token');
          if (token && (token.startsWith('demo-') || error.response?.data?.code === 'DEMO_BYPASS_REJECTED')) {
            localStorage.removeItem('admin_token');
            sessionStorage.removeItem('admin_token');
          }
        }
        return Promise.reject(error);
      }

      // Check if candidate for silent auto-retry (cold start / transient gateway / rate burst)
      config.__retryCount = config.__retryCount || 0;
      const isNetworkOrTimeout =
        error.code === 'ECONNABORTED' ||
        error.message?.includes('timeout') ||
        error.message?.includes('Network Error') ||
        !error.response;
      const status = error.response?.status;
      const isTransientGateway = Boolean(status && [429, 502, 503, 504].includes(status));

      const maxRetries = config.method?.toLowerCase() === 'get' ? 3 : 2;

      if ((isNetworkOrTimeout || isTransientGateway) && config.__retryCount < maxRetries) {
        config.__retryCount += 1;
        const jitter = Math.floor(Math.random() * 600);
        const retryAfterHdr = Number(error.response?.headers?.['retry-after'] || 0);
        const delayMs = retryAfterHdr > 0
          ? Math.min(8000, retryAfterHdr * 1000 + jitter)
          : config.__retryCount * 1200 + jitter;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return instance(config);
      }

      return Promise.reject(error);
    }
  );
};

attachResilientRetry(api);
attachResilientRetry(axios);

// Proactive background keep-alive ping (keeps Render container hot every 4 minutes while browser is open)
if (typeof window !== 'undefined') {
  const warmUpEngine = () => {
    fetch(`${BASE_URL}/api/health`, { method: 'GET', keepalive: true })
      .catch(() => {});
  };
  warmUpEngine();
  setInterval(warmUpEngine, 4 * 60 * 1000);
}

// ——— Auth (Students & Recovery) ———
export const studentLogin = (data: { login?: string; roll_number?: string; email?: string; password: string }) =>
  api.post('/api/auth/login', data);

export const studentRegister = (data: {
  name?: string;
  full_name?: string;
  email: string;
  roll_number?: string;
  hall_ticket?: string;
  college_id?: string | number;
  cohort_id?: string;
  section?: string;
  section_id?: string;
  phone?: string;
  mobile?: string;
  password: string;
}) => api.post('/api/auth/register', data);

export const verifyRegistrationOtp = (data: { email: string; otp?: string; token?: string }) =>
  api.post('/api/auth/verify-registration-otp', data);

export const resendRegistrationOtp = (data: { email: string }) =>
  api.post('/api/auth/resend-registration-otp', data);

export const getStudentDashboard = () => api.get('/api/student/dashboard');

export interface CandidateRegisterPayload {
  first_name: string;
  last_name: string;
  college_id: string;
  college_name?: string;
  year_of_passing: number;
  roll_number: string;
  branch_code: string;
  section: string;
  email: string;
  contact_number: string;
  password: string;
  confirm_password: string;
  timestamp?: string;
}

// ——— Gate Module: Candidate Assessment Registration (AL-SPEC-2026-REG) ———
export const registerCandidate = (data: CandidateRegisterPayload) =>
  api.post('/api/v1/assessment/register-candidate', data);

export const getAssessmentSystemCheck = () =>
  api.get('/api/v1/assessment/system-check');

export const getAssessmentLobbyStatus = (contestId?: string) =>
  api.get(`/api/v1/assessment/lobby-status${contestId ? `?contest_id=${encodeURIComponent(contestId)}` : ''}`);


export const getStudentMe = () => api.get('/api/auth/me');

export const forgotPassword = (data: { email?: string; identifier?: string; username?: string; portal?: string }) =>
  api.post('/api/auth/forgot-password', data);

export const forgotUserId = (data: { email: string; portal?: string }) =>
  api.post('/api/auth/forgot-user-id', data);

export const resetPassword = (data: { token: string; email: string; new_password: string }) =>
  api.post('/api/auth/reset-password', data);

export const authLogout = () => api.post('/api/auth/logout');

// ——— Enrollment (Legacy / Direct) ———
export const enrollParticipant = (examId: string, data: {
  name: string; hall_ticket: string; mobile: string; email: string;
}) => api.post(`/api/enroll/${examId}`, data);

export const verifyOtp = (examId: string, data: {
  participant_id: string; otp: string;
}) => api.post(`/api/enroll/${examId}/verify-otp`, data);

// ——— Session ———
export const startSession = (fingerprint?: string) => api.post('/api/session/start', { fingerprint });
export const getTimeRemaining = (sessionId: string) => api.get(`/api/session/${sessionId}/time-remaining`);
export const getQuestions = (sessionId: string, page: number) =>
  api.get(`/api/session/${sessionId}/questions?page=${page}`);
export const saveAnswer = (sessionId: string, data: {
  question_id: string; chosen_option: string; answer_latency_ms?: number;
}) => api.post(`/api/session/${sessionId}/answer`, data);
export const submitSession = (sessionId: string) => api.post(`/api/session/${sessionId}/submit`);

// ——— Violations (also via sendBeacon for tab-close safety) ———
export const logViolation = (sessionId: string, type: string, notes?: string) =>
  api.post(`/api/session/${sessionId}/violation`, { type, notes });

// ——— Leaderboard ———
export const getLeaderboard = (examId: string) =>
  api.get(`/api/exam/${examId}/leaderboard`).catch(() =>
    api.get(`/api/exam-code/${examId}/leaderboard`).catch(() =>
      api.get(`/api/leaderboard/${examId}`)
    )
  );

// ——— Admin ———
export const adminLogin = (data: { username: string; password: string; totp_code?: string }) =>
  api.post('/api/admin/login', data);
export const enrollInit2FA = (enrollment_token: string) =>
  api.post('/api/admin/2fa/enroll-init', { enrollment_token }, {
    headers: { Authorization: `Bearer ${enrollment_token}` },
  });
export const enrollConfirm2FA = (enrollment_token: string, code: string) =>
  api.post('/api/admin/2fa/enroll-confirm', { enrollment_token, code }, {
    headers: { Authorization: `Bearer ${enrollment_token}` },
  });
export const adminLogout = () => api.post('/api/admin/logout');
export const listExams = (page?: number, limit?: number) =>
  api.get('/api/admin/exams', { params: page !== undefined ? { page, limit } : undefined });
export const createExam = (data: {
  title: string;
  duration_minutes: number;
  start_time?: string;
  end_time?: string;
  admin_email?: string;
  is_leaderboard_public?: boolean;
}) => api.post('/api/admin/exams', data);
export const activateExam = (id: string, is_active: boolean, extra?: { confirm_live_exam?: boolean }) =>
  api.patch(`/api/admin/exams/${id}/activate`, { is_active, ...(extra || {}) });
export const updateExamSettings = (id: string, data: Record<string, any>) =>
  api.patch(`/api/admin/exams/${encodeURIComponent(id)}/settings`, data);
function buildDeleteQuery(force = false, confirmLiveExam = false): string {
  const qs = new URLSearchParams();
  if (force) qs.set('force', 'true');
  if (confirmLiveExam) qs.set('confirm_live_exam', 'true');
  const q = qs.toString();
  return q ? `?${q}` : '';
}

export const deleteExamById = (id: string, force = false, confirmLiveExam = false) =>
  api.delete<{ success: boolean; deleted_id?: string; message?: string }>(
    `/api/admin/exams/${encodeURIComponent(id)}${buildDeleteQuery(force, confirmLiveExam)}`
  );
export const deleteExamCodeById = (id: string | number, force = false, confirmLiveExam = false) =>
  api.delete<{ success: boolean; deleted_id?: string; message?: string }>(
    `/api/admin/exam-codes/${encodeURIComponent(String(id))}${buildDeleteQuery(force, confirmLiveExam)}`
  );
export const archiveExamById = (id: string, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post(`/api/admin/exams/${encodeURIComponent(id)}/archive`, { archived, ...(extra || {}) });
export const getLiveExamImpact = (params: Record<string, string | number | undefined>) =>
  api.get<{
    success: boolean;
    affects_live_exam: boolean;
    affected_live_exams: Array<{ exam_code: string; title: string; active_attempts: number; reason?: string }>;
  }>('/api/admin/live-exam-impact', { params });
export const getQRUrl = (examId: string) => `${BASE_URL}/api/admin/exams/${examId}/qr`;
export const importQuestions = (examId: string, file: File) => {
  const form = new FormData();
  form.append('file', file);
  return api.post(`/api/admin/exams/${examId}/import-questions`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const validateAndPreviewQuestions = (file: File, examCode?: string) => {
  const form = new FormData();
  form.append('file', file);
  if (examCode && examCode.trim()) {
    form.append('examCode', examCode.trim().toUpperCase());
  }
  return api.post('/api/admin/questions/validate-preview', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const confirmImportQuestions = (data: { examCode: string; examId?: string; questions: any[] }) =>
  api.post('/api/admin/questions/confirm-import', data);

export const getAdminStudentPreview = (examCode: string) =>
  api.get(`/api/admin/exam-codes/${encodeURIComponent(examCode)}/student-preview`);

export const downloadQuestionTemplateUrl = `${BASE_URL}/api/admin/questions/sample-template`;

export const listColleges = () => api.get('/api/colleges');

export const listQuestionBank = (params?: {
  college_id?: string;
  exam_id?: string;
  topic?: string;
  difficulty?: string;
  question_type?: string;
  search?: string;
  sector?: string;
  section?: string;
}) => api.get('/api/admin/questions', { params });

export const createQuestionBankItem = (data: any) =>
  api.post('/api/admin/questions', data);

export const updateQuestionBankItem = (id: string, data: any) =>
  api.patch(`/api/admin/questions/${id}`, data);

export const archiveQuestionBankItem = (id: string, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post(`/api/admin/questions/${id}/archive`, { archived, ...(extra || {}) });

export const deleteQuestionBankItem = (id: string) =>
  api.delete(`/api/admin/questions/${id}`);

export const listSessions = (examId: string, page: number = 1, limit: number = 20) =>
  api.get(`/api/admin/exams/${examId}/sessions?page=${page}&limit=${limit}`);
export const terminateSession = (sessionId: string, reason: string) =>
  api.post(`/api/admin/sessions/${sessionId}/terminate`, { reason });
export const allowExamReentry = (attemptId: string, reason?: string) =>
  api.post(`/api/admin/attempts/${attemptId}/allow-reentry`, { reason });
export const getExcelReportUrl = (examId: string) => `${BASE_URL}/api/admin/exams/${examId}/report/excel`;
export const getPdfReportUrl = (examId: string) => `${BASE_URL}/api/admin/exams/${examId}/report/pdf`;

// ——— Analytics ———
export const getQuestionAnalytics = (examId: string) =>
  api.get(`/api/admin/exams/${examId}/analytics/questions`);
export const getTopicAnalytics = (examId: string) =>
  api.get(`/api/admin/exams/${examId}/analytics/topics`);
export const getParticipantHistory = (hallTicket: string) =>
  api.get(`/api/admin/participant-history/${encodeURIComponent(hallTicket)}`);

// ——— Suspicious Activity & Proctoring Flags ———
export const listSuspiciousActivity = (examId: string) =>
  api.get(`/api/admin/exams/${examId}/suspicious-activity`);
export const resolveSuspiciousActivity = (id: string, action: 'clear' | 'confirm', notes?: string) =>
  api.patch(`/api/admin/suspicious-activity/${id}/resolve`, { action, notes });

export interface StaffMember {
  id: string;
  name: string;
  email: string;
  role: 'super_admin' | 'faculty' | 'inspector' | 'college_admin' | 'admin';
  is_active: boolean;
  permissions?: string[];
  college_id?: number | null;
  two_factor_enabled?: boolean;
  failed_login_attempts?: number;
  created_by?: string;
  created_at: string;
}

export const listStaff = () =>
  api.get<{ success: boolean; staff: StaffMember[] }>('/api/admin/staff');

export const createStaff = (data: {
  name: string;
  email: string;
  password?: string;
  role: 'super_admin' | 'faculty' | 'inspector';
  college_id?: number;
}) => api.post<{ success: boolean; message: string; staff: StaffMember; temporaryPassword?: string }>('/api/admin/staff', data);

export const toggleStaffActive = (id: string, is_active: boolean) =>
  api.patch<{ success: boolean; message: string; staff: StaffMember }>(`/api/admin/staff/${id}/deactivate`, { is_active });

export const resetStaffPassword = (id: string) =>
  api.post<{ success: boolean; message: string; temporaryPassword?: string }>(`/api/admin/staff/${id}/reset-password`);

export const updateStaffPermissions = (id: string, permissions: string[]) =>
  api.patch<{ success: boolean; message: string; staff: StaffMember }>(`/api/admin/staff/${id}/permissions`, { permissions });

export const deleteStaff = (id: string) =>
  api.delete<{ success: boolean; message: string }>(`/api/admin/staff/${id}`);

// ——— Hierarchy Management ———
export interface AcademicYear {
  id: string | number;
  college_id: string | number;
  year_name: string;
  start_date?: string;
  end_date?: string;
  is_current: boolean;
  is_archived?: boolean;
  archived_at?: string | null;
}

export interface Cohort {
  id: string | number;
  college_id: string | number;
  academic_year_id: string | number;
  cohort_name: string;
  name?: string;
  yop: number;
  year_of_passing?: number;
  degree?: string;
  branch?: string;
  is_archived?: boolean;
  archived_at?: string | null;
}

export interface Section {
  id: string | number;
  cohort_id: string | number;
  section_name: string;
  name?: string;
  capacity?: number;
  is_archived?: boolean;
  archived_at?: string | null;
}

export interface Batch {
  id: string | number;
  section_id: string | number;
  batch_name: string;
  name?: string;
  max_students?: number;
  capacity?: number;
  is_archived?: boolean;
  archived_at?: string | null;
}

export interface HierarchyStudent {
  id: string;
  roll_number?: string;
  hall_ticket?: string;
  name: string;
  email: string;
  phone?: string;
  college_id?: string | number;
  academic_year_id?: string | number;
  cohort_id?: string | number;
  section_id: string | number;
  batch_id: string | number;
  is_archived?: boolean;
  archived_at?: string | null;
  must_change_password?: boolean;
  created_at?: string;
}

export const getHierarchyOverview = () =>
  api.get<{
    success: boolean;
    colleges: any[];
    academic_years?: AcademicYear[];
    cohorts?: Cohort[];
    sections?: Section[];
    batches?: Batch[];
  }>('/api/admin/hierarchy/overview');

export const listAcademicYears = (collegeId?: string | number) =>
  api.get<{ success: boolean; academic_years: AcademicYear[] }>('/api/admin/academic-years', { params: { college_id: collegeId } });

export const createAcademicYear = (data: Partial<AcademicYear>) =>
  api.post<{ success: boolean; academic_year: AcademicYear }>('/api/admin/academic-years', data);

export const updateAcademicYear = (id: string | number, data: Partial<AcademicYear> & { confirm_live_exam?: boolean }) =>
  api.put<{ success: boolean; academic_year: AcademicYear }>(`/api/admin/academic-years/${id}`, data);

export const archiveAcademicYear = (id: string | number, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post<{ success: boolean; archived: boolean; academic_year: AcademicYear; message: string }>(`/api/admin/academic-years/${id}/archive`, { archived, ...(extra || {}) });

export const deleteAcademicYear = (id: string | number, force = false, confirmLiveExam = false) =>
  api.delete<{ success: boolean; deleted_id?: string; message?: string }>(
    `/api/admin/academic-years/${id}${buildDeleteQuery(force, confirmLiveExam)}`
  );

export const listCohorts = (params?: { college_id?: string | number; academic_year_id?: string | number }) =>
  api.get<{ success: boolean; cohorts: Cohort[] }>('/api/admin/cohorts', { params });

export const createCohort = (data: Partial<Cohort>) =>
  api.post<{ success: boolean; cohort: Cohort }>('/api/admin/cohorts', data);

export const updateCohort = (id: string | number, data: Partial<Cohort> & { confirm_live_exam?: boolean }) =>
  api.put<{ success: boolean; cohort: Cohort }>(`/api/admin/cohorts/${id}`, data);

export const archiveCohort = (id: string | number, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post<{ success: boolean; archived: boolean; cohort: Cohort; message: string }>(`/api/admin/cohorts/${id}/archive`, { archived, ...(extra || {}) });

export const deleteCohort = (id: string | number, force = false, confirmLiveExam = false) =>
  api.delete<{ success: boolean; deleted_id?: string; message?: string }>(
    `/api/admin/cohorts/${id}${buildDeleteQuery(force, confirmLiveExam)}`
  );

export const listSections = (cohortId?: string | number) =>
  api.get<{ success: boolean; sections: Section[] }>('/api/admin/sections', { params: { cohort_id: cohortId } });

export const createSection = (data: Partial<Section>) =>
  api.post<{ success: boolean; section: Section }>('/api/admin/sections', data);

export const updateSection = (id: string | number, data: Partial<Section> & { confirm_live_exam?: boolean }) =>
  api.put<{ success: boolean; section: Section }>(`/api/admin/sections/${id}`, data);

export const archiveSection = (id: string | number, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post<{ success: boolean; archived: boolean; section: Section; message: string }>(`/api/admin/sections/${id}/archive`, { archived, ...(extra || {}) });

export const deleteSection = (id: string | number, force = false, confirmLiveExam = false) =>
  api.delete<{ success: boolean; deleted_id?: string; message?: string }>(
    `/api/admin/sections/${id}${buildDeleteQuery(force, confirmLiveExam)}`
  );

export const listBatches = (sectionId?: string | number) =>
  api.get<{ success: boolean; batches: Batch[] }>('/api/admin/batches', { params: { section_id: sectionId } });

export const createBatch = (data: Partial<Batch>) =>
  api.post<{ success: boolean; batch: Batch }>('/api/admin/batches', data);

export const updateBatch = (id: string | number, data: Partial<Batch> & { confirm_live_exam?: boolean }) =>
  api.put<{ success: boolean; batch: Batch }>(`/api/admin/batches/${id}`, data);

export const archiveBatch = (id: string | number, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post<{ success: boolean; archived: boolean; batch: Batch; message: string }>(`/api/admin/batches/${id}/archive`, { archived, ...(extra || {}) });

export const deleteBatch = (id: string | number, force = false, confirmLiveExam = false) =>
  api.delete<{ success: boolean; deleted_id?: string; message?: string }>(
    `/api/admin/batches/${id}${buildDeleteQuery(force, confirmLiveExam)}`
  );

export const updateAdminStudent = (id: string, data: Record<string, any>) =>
  api.patch<{ success: boolean; student: any; message: string }>(`/api/admin/students/${id}`, data);

export const archiveAdminStudent = (id: string, archived = true, extra?: { confirm_live_exam?: boolean }) =>
  api.post<{ success: boolean; archived: boolean; student: any; message: string }>(`/api/admin/students/${id}/archive`, { archived, ...(extra || {}) });

export const deleteAdminStudent = (id: string, force = false, confirmLiveExam = false) => {
  const qs = new URLSearchParams();
  if (force) qs.set('force', 'true');
  if (confirmLiveExam) qs.set('confirm_live_exam', 'true');
  const q = qs.toString();
  return api.delete<{ success: boolean; deleted_id?: string; message?: string }>(`/api/admin/students/${encodeURIComponent(id)}${q ? `?${q}` : ''}`);
};

export const deleteAdminCollege = (id: string | number) =>
  api.delete<{ success: boolean; deleted_id?: string | number; message?: string }>(`/api/admin/colleges/${encodeURIComponent(String(id))}`);

export interface AcademicCatalogPayload {
  courses: string[];
  branches: Array<{ code: string; label: string; course: string }>;
  sections: string[];
  passing_years: number[];
}

export const getAdminCatalog = () =>
  api.get<{ success: boolean; catalog: AcademicCatalogPayload }>('/api/admin/catalog');

export const saveAdminCatalog = (catalog: Partial<AcademicCatalogPayload>) =>
  api.put<{ success: boolean; catalog: AcademicCatalogPayload; message: string }>('/api/admin/catalog', catalog);

export const clearBatchStudents = (data: {
  confirm: boolean;
  college_id?: string | number;
  batch?: string;
  year_of_passing?: string | number;
  branch?: string;
  section?: string;
  reason?: string;
}) =>
  api.post<{
    success: boolean;
    archived_count: number;
    backup_taken: boolean;
    backup_file: string;
    backup_snapshot: any;
    message: string;
  }>('/api/admin/students/clear-batch', data);

export const listHierarchyStudents = (params?: { section_id?: string | number; batch_id?: string | number; college_id?: string | number; search?: string }) =>
  api.get<{ success: boolean; students: HierarchyStudent[] }>('/api/admin/students', { params });

export const createHierarchyStudent = (data: {
  roll_number: string;
  name: string;
  email: string;
  phone?: string;
  college_id?: string | number;
  academic_year_id?: string | number;
  cohort_id?: string | number;
  section_id: string | number;
  batch_id: string | number;
  branch_code?: string;
  year_of_passing?: number;
  section?: string;
  batch?: string;
}) => api.post<{ success: boolean; message: string; student: HierarchyStudent; temporaryPassword?: string }>('/api/admin/students', data);

export const bulkImportStudents = (file: File, options?: { college_id?: string | number; section_id?: string | number; batch_id?: string | number }) => {
  const form = new FormData();
  form.append('file', file);
  if (options?.college_id) form.append('college_id', String(options.college_id));
  if (options?.section_id) form.append('section_id', String(options.section_id));
  if (options?.batch_id) form.append('batch_id', String(options.batch_id));
  return api.post<{
    success: boolean;
    summary: { total: number; inserted: number; errors: number; emailsSent: number };
    errors: Array<{ row: number; reason: string }>;
  }>('/api/admin/students/bulk-import', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const previewHierarchyImport = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return api.post<{
    success: boolean;
    total: number;
    valid_count: number;
    duplicate_count: number;
    error_count: number;
    preview: Array<{ row: number; roll_number: string; name: string; email: string; section?: string; branch?: string }>;
    duplicates: Array<{ row: number; roll_number?: string; email?: string; reason: string }>;
    errors: Array<{ row: number; reason: string }>;
  }>('/api/admin/hierarchy/import-preview', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const bulkImportHierarchy = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return api.post<{
    success: boolean;
    summary: { total: number; inserted: number; errors: number; emailsSent: number };
    errors: Array<{ row: number; reason: string }>;
  }>('/api/admin/hierarchy/bulk-import', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

export const exportBatchStudentsUrl = (batchId: string | number, format: 'xlsx' | 'csv' = 'xlsx') =>
  `${BASE_URL}/api/admin/students/export?batch_id=${encodeURIComponent(String(batchId))}&format=${format}`;

export const resetStudentPassword = (id: string) =>
  api.post<{ success: boolean; message: string; temporaryPassword?: string }>(`/api/admin/students/${id}/reset-password`);

// ——— 2FA & Security ———
export const setup2FA = () =>
  api.post<{ success: boolean; secret: string; otpauth_url: string; qr_code_url: string }>('/api/admin/2fa/setup');

export const verifyAndEnable2FA = (code: string) =>
  api.post<{ success: boolean; message: string }>('/api/admin/2fa/verify', { code });

export const disable2FA = (code: string) =>
  api.post<{ success: boolean; message: string }>('/api/admin/2fa/disable', { code });

export const runSystemBackup = () =>
  api.get('/api/admin/backup');

export const triggerBackupNow = () =>
  api.post('/api/admin/backup');

export const getBackupHistory = () =>
  api.get('/api/admin/backup/history');

export const testBackupRestore = () =>
  api.post('/api/admin/backup/restore-test');

export const getGoogleDriveStatus = () =>
  api.get('/api/admin/backup/drive-status');

export const getGoogleDriveAuthUrl = (returnOrigin?: string) =>
  api.get<{ success: boolean; auth_url: string; redirect_uri: string }>(
    `/api/admin/backup/google/auth-url${returnOrigin ? `?return_origin=${encodeURIComponent(returnOrigin)}` : ''}`
  );

export const disconnectGoogleDrive = () =>
  api.post<{ success: boolean; message: string }>('/api/admin/backup/google/disconnect');

export const downloadSystemBackupZip = (id?: string) =>
  api.get(`/api/admin/backup/download${id ? `?id=${encodeURIComponent(id)}` : ''}`, { responseType: 'blob' });

// ——— Bulk Enrollment ———
export interface BulkEnrollResult {
  success: boolean;
  message: string;
  total_uploaded: number;
  inserted_count: number;
  skipped_count: number;
  inserted: Array<{ id: string; name: string; hall_ticket: string; email: string }>;
  skipped: Array<{ hall_ticket: string; reason: string }>;
  validation_warnings?: Array<{ row: number; hall_ticket?: string; error: string }>;
}

export const getBulkEnrollTemplateUrl = () => `${BASE_URL}/api/admin/bulk-enroll/template`;

export const bulkEnrollParticipants = (examId: string, file: File) => {
  const form = new FormData();
  form.append('file', file);
  return api.post<BulkEnrollResult>(`/api/admin/exams/${examId}/bulk-enroll`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
};

// ——— Live Exam Dispatch (Sprint 2) ———
export const startExam = (examCode: string, opts?: { allow_late_join?: boolean }) =>
  api.post(`/api/v1/exams/${examCode}/start`, opts ?? {});

export const getExamLobbyStats = (examCode: string) =>
  api.get(`/api/v1/exams/${examCode}/lobby-stats`);

export const submitContactForm = (data: {
  name: string;
  email: string;
  subject?: string;
  message: string;
  institution?: string;
  candidateCount?: string;
}) => api.post('/api/contact', data);

/**
 * Sanitizes technical fragments (raw status codes, SQL error prefixes, stack lines, undefined)
 * into plain, actionable guidance for end users.
 */
function sanitizeUserFacingError(rawMsg: string, defaultMessage: string): string {
  const clean = String(rawMsg || '')
    .replace(/^\[ERROR\]\s*/i, '')
    .replace(/\[code=[^\]]+\]\s*\|?\s*/gi, '')
    .replace(/\s*\|\s*(details|hint):.*$/i, '')
    .split(/\r?\n/)[0]
    .trim();
  if (!clean || /^undefined$/i.test(clean) || /^null$/i.test(clean)) {
    return defaultMessage;
  }
  if (/^Request failed with status code 401/i.test(clean)) {
    return 'Your session has expired. Sign in again and retry.';
  }
  if (/^Request failed with status code 403/i.test(clean)) {
    return 'You do not have permission for this action. Contact an administrator if access is needed.';
  }
  if (/^Request failed with status code 404/i.test(clean)) {
    return 'The requested record was not found. Refresh the page and try again.';
  }
  if (/^Request failed with status code 5\d\d/i.test(clean)) {
    return 'The server encountered a temporary error. Wait a moment and try again.';
  }
  if (/^Network Error$/i.test(clean) || /ERR_NETWORK/i.test(clean)) {
    return 'Could not reach the server. Check your internet connection and try again.';
  }
  if (/invalid input syntax|duplicate key value|violates foreign key|PGRST\d{3}/i.test(clean)) {
    return defaultMessage;
  }
  return clean;
}

/**
 * Robust helper to extract user-friendly error strings from Axios errors or standard Error objects.
 */
export function extractErrorMessage(err: unknown, defaultMessage = 'Something went wrong. Please refresh and try again.'): string {
  if (!err) return defaultMessage;
  if (typeof err === 'string') return sanitizeUserFacingError(err, defaultMessage);
  if (axios.isAxiosError(err)) {
    const data = err.response?.data;
    if (data) {
      if (typeof data === 'string') return sanitizeUserFacingError(data, defaultMessage);
      if (typeof data.error === 'string') return sanitizeUserFacingError(data.error, defaultMessage);
      if (typeof data.message === 'string') return sanitizeUserFacingError(data.message, defaultMessage);
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        const joined = data.errors.map((e: any) => e?.message || String(e || '')).filter(Boolean).join(', ');
        if (joined) return sanitizeUserFacingError(joined, defaultMessage);
      }
    }
    if (err.message) return sanitizeUserFacingError(err.message, defaultMessage);
  }
  if (err instanceof Error) return sanitizeUserFacingError(err.message, defaultMessage);
  return defaultMessage;
}

export interface MailLog {
  id: string;
  to_email: string;
  template: string;
  subject: string;
  status: 'sent' | 'delivered' | 'failed' | 'resending';
  resend_id: string | null;
  error_message: string | null;
  metadata?: Record<string, any>;
  html_content?: string;
  sent_by: string;
  created_at: string;
  updated_at: string;
}

export const listMailLogs = (params?: {
  page?: number;
  limit?: number;
  status?: string;
  template?: string;
  search?: string;
}) => api.get<{
  success: boolean;
  logs: MailLog[];
  total: number;
  page: number;
  limit: number;
  stats: { total: number; sent: number; failed: number };
}>('/api/admin/mail-logs', { params });

export const resendMailLog = (id: string) =>
  api.post<{ success: boolean; message: string; result: any }>(`/api/admin/mail-logs/${id}/resend`);

export const forwardMailLog = (id: string, data: { forwardTo: string; note?: string }) =>
  api.post<{ success: boolean; message: string; result: any }>(`/api/admin/mail-logs/${id}/forward`, data);

export interface MailForwarderRule {
  id: string;
  name: string;
  template: string;
  forwardTo: string;
  mode: 'bcc' | 'forward_copy';
  enabled: boolean;
  forwardCount: number;
  lastForwardedAt?: string | null;
  createdAt: string;
}

export const listMailForwarders = () =>
  api.get<{ success: boolean; forwarders: MailForwarderRule[] }>('/api/admin/mail-forwarders');

export const saveMailForwarder = (data: {
  id?: string;
  name: string;
  template: string;
  forwardTo: string;
  mode?: 'bcc' | 'forward_copy';
  enabled?: boolean;
}) => api.post<{ success: boolean; forwarder: MailForwarderRule }>('/api/admin/mail-forwarders', data);

export const deleteMailForwarder = (id: string) =>
  api.delete<{ success: boolean; message: string }>(`/api/admin/mail-forwarders/${id}`);

export interface MailTemplateVariableSpec {
  key: string;
  label: string;
  defaultValue: string;
}

export interface MailTemplateDefinition {
  key: string;
  name: string;
  category: 'auth_recovery' | 'exam_lifecycle' | 'proctoring_security' | 'support_ops';
  categoryLabel: string;
  audience: string;
  triggerEvent: string;
  description: string;
  variables: MailTemplateVariableSpec[];
}

export const listMailTemplates = () =>
  api.get<{ success: boolean; templates: MailTemplateDefinition[] }>('/api/admin/mail-templates');

export const previewMailTemplate = (data: { templateKey: string; variables?: Record<string, any> }) =>
  api.post<{ success: boolean; templateKey: string; subject: string; html: string; text: string }>('/api/admin/mail-templates/preview', data);

export const dispatchAdminEmail = (data: {
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  html?: string;
  template?: string;
  templateKey?: string;
  variables?: Record<string, any>;
  metadata?: Record<string, any>;
}) => api.post<{ success: boolean; message: string; result: any }>('/api/admin/mail-logs/dispatch', data);

export interface MailDraftRecord {
  id: string;
  title: string;
  templateKey: string;
  to: string;
  cc?: string;
  subject: string;
  html?: string;
  variables: Record<string, any>;
  status: 'draft' | 'dispatched';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastSentAt?: string | null;
}

export interface RecentMailRecipient {
  email: string;
  name: string;
  role: 'student' | 'faculty' | 'inspector' | 'admin' | 'contact';
  hallTicket?: string;
  section?: string;
  recentTestsSummary: string;
  completedTestsCount: number;
  lastTemplate?: string;
  lastActivityAt?: string;
}

export const listRecentMailRecipients = (limit = 40) =>
  api.get<{ success: boolean; recipients: RecentMailRecipient[] }>('/api/admin/mail-recipients/recent', { params: { limit } });

export const listMailDrafts = () =>
  api.get<{ success: boolean; drafts: MailDraftRecord[] }>('/api/admin/mail-drafts');

export const saveMailDraft = (data: {
  id?: string;
  title: string;
  templateKey: string;
  to: string;
  cc?: string;
  subject?: string;
  html?: string;
  variables?: Record<string, any>;
}) => api.post<{ success: boolean; draft: MailDraftRecord }>('/api/admin/mail-drafts', data);

export const sendMailDraft = (id: string) =>
  api.post<{ success: boolean; message: string; draft: MailDraftRecord; result: any }>(`/api/admin/mail-drafts/${id}/send`);

export const deleteMailDraft = (id: string) =>
  api.delete<{ success: boolean; message: string }>(`/api/admin/mail-drafts/${id}`);

export const getMailStats = () =>
  api.get<{
    success: boolean;
    quota: {
      dateKey: string;
      sentCount: number;
      dailyCap: number;
      remaining: number;
      warningThreshold: number;
      isWarning: boolean;
      isExceeded: boolean;
    };
    queue: {
      pending: number;
      processing: number;
      completed: number;
      failed: number;
      totalActiveQueue: number;
    };
  }>('/api/contact/mail-stats');

// ─── WAITING HALL & STUDENT EXAM LIFECYCLE (Priority 2) ────────
export const getAttemptStatus = (code: string, params: { attemptId?: string; hallTicket?: string }) =>
  api.get<{
    success: boolean;
    attempt_id: string;
    status: string;
    is_released: boolean;
    exam_started?: boolean;
    server_start_time?: number | null;
    duration_seconds?: number;
    start_time?: string | null;
    hall_ticket: string;
    student_name?: string;
  }>(`/api/exam-code/${code}/attempt-status`, { params });

export const startStudentAttempt = (code: string, data: { attemptId: string; session_token?: string; hallTicket?: string }) =>
  api.post<{
    success: boolean;
    authorized: boolean;
    resumed: boolean;
    server_start_time: number;
    duration_seconds?: number;
    attempt_id?: string;
    session_token?: string;
    status: string;
  }>(`/api/exam-code/${code}/start-attempt`, data);

export const releaseStudentForExam = (code: string, data: { hallTicket?: string; attemptId?: string; all?: boolean }) =>
  api.post<{ success: boolean; message: string; count?: number }>(`/api/admin/exam-codes/${code}/release-student`, data);

export const rejectStudentEntry = (code: string, data: { hallTicket?: string; attemptId?: string; reason?: string }) =>
  api.post<{ success: boolean; message: string }>(`/api/admin/exam-codes/${code}/reject-student`, data);

export const blockStudentEntry = (code: string, data: { hallTicket?: string; attemptId?: string; reason?: string }) =>
  api.post<{ success: boolean; message: string }>(`/api/admin/exam-codes/${code}/block-student`, data);

export const resetStudentAttempt = (code: string, data: { hallTicket?: string; attemptId?: string }) =>
  api.post<{ success: boolean; message: string }>(`/api/admin/exam-codes/${code}/reset-attempt`, data);

export { api };
export default api;






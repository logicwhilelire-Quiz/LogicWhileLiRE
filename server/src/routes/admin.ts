import { Router } from 'express';
import jwt from 'jsonwebtoken';
import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
import { supabase, verifyDatabaseConnectivity } from '../db/supabase';
import {
  getAllCollegeAccessOptions,
  getCollegeAccessOptions,
  saveCollegeAccessOptions,
} from '../services/collegeAccessService';
import {
  invalidateExamCaches,
  recomputeAttemptCountsFromSavedAnswers,
  hasResolvableOptionOrdersForReadRecompute,
  resolveMasterLetterForStudentAnswer,
} from '../controllers/examCodeController';
import { formatUserDbError } from '../utils/questionNormalize';
import {
  adminAuth,
  requireRole,
  requireExamOwnership,
  requireFacultyPermission,
  getAdminJwtSecret,
  StaffRole,
} from '../middleware/adminAuth';
import { adminLoginRateLimit, mailDispatchRateLimit } from '../middleware/rateLimiter';
import { auditLog } from '../middleware/auditLog';
import {
  validateBody,
  validateParams,
  validateQuery,
  adminLoginSchema,
  createExamSchema,
  createStaffSchema,
  updateStaffStatusSchema,
  ExamIdParam,
  UUIDParam,
  SessionIdParam,
  HallTicketParam,
  HallTicketQuery,
} from '../middleware/validate';
import {
  adminLogin,
  requestLoginOtp,
  verifyLoginOtp,
  adminLogout,
  listExams,
  createExam,
  activateExam,
  archiveExam,
  deleteExam,
  getEnrollmentQR,
  importQuestions,
  uploadMiddleware,
  exportExcelReport,
  exportPdfReport,
  listSessions,
  terminateSession,
  getQuestionAnalytics,
  getTopicAnalytics,
  getParticipantHistoryHandler,
  listSuspiciousActivity,
  resolveSuspiciousActivity,
  listStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  toggleStaffStatus,
  updateStaffPermissions,
  getBulkEnrollTemplate,
  bulkEnrollParticipantsHandler,
  listAuditLogs,
  toggleStudentBlock,
  overrideScore,
  updateExamSettings,
  getPlatformSettings,
  updatePlatformSettings,
  listQuestions,
  createQuestion,
  updateQuestion,
  archiveQuestion,
  deleteQuestion,
  listCurriculum,
  createCurriculum,
  updateCurriculum,
  deleteCurriculum,
  getAdminDashboardWidgets,
  listMailLogsController,
  getMailQueueStatusController,
  retryMailQueueJobController,
  exportStudentsFilteredController,
  resendMailLogController,
  dispatchAdminEmailController,
  bulkExamMailDispatchController,
  getMailTemplateOverridesController,
  saveMailTemplateOverrideController,
  forwardMailLogController,
  listMailForwardersController,
  saveMailForwarderController,
  deleteMailForwarderController,
  listMailTemplatesController,
  previewMailTemplateController,
  listMailDraftsController,
  saveMailDraftController,
  sendMailDraftController,
  deleteMailDraftController,
  listRecentMailRecipientsController,
} from '../controllers/adminController';
import {
  listQuestionPapers,
  getQuestionPaperDetail,
  createQuestionPaper,
  updateQuestionPaper,
  duplicateQuestionPaper,
  archiveQuestionPaper,
  applyQuestionPaperToExam,
} from '../controllers/questionPaperController';
import { exportSavedQuestionPaper } from '../controllers/examPaperExportController';
import { getStudentDataQualityReport } from '../controllers/candidateController';
import { getLeaderboard } from '../controllers/adminController';
import {
  listAcademicYears,
  createAcademicYear,
  updateAcademicYear,
  archiveAcademicYear,
  deleteAcademicYear,
  listCohorts,
  createCohort,
  updateCohort,
  archiveCohort,
  deleteCohort,
  listSections,
  createSection,
  updateSection,
  archiveSection,
  deleteSection,
  listBatches,
  createBatch,
  updateBatch,
  archiveBatch,
  deleteBatch,
  getHierarchyOverview,
  listStudents,
  createStudent,
  updateStudent,
  archiveStudent,
  deleteStudent,
  regenerateStudentGatePass,
  bulkImportStudents,
  previewHierarchyImport,
  exportBatchStudents,
  resetStudentPassword,
  resetStaffPassword,
  changePassword,
  setup2fa,
  verifyAndEnable2fa,
  disable2fa,
  runSystemBackup,
  downloadSystemBackup,
  getBackupHistory,
  testBackupRestoreHandler,
  getGoogleDriveStatusHandler,
  getGoogleDriveAuthUrl,
  googleDriveOAuthCallback,
  disconnectGoogleDriveHandler,
  inspectorStartExam,
  inspectorEndExam,
  getInspectorDashboardData,
  bulkVerifyStudents,
  allowExamReentry,
  clearAllStudents,
  clearBatchStudents,
  bulkIssueStudentPasswords,
  clearExamAttempts,
} from '../controllers/hierarchyController';
import { fetchAllRows } from '../utils/supabasePaginate';
import { isStudentEligibleForExam } from '../utils/academicYear';
import { getAcademicDropdownCatalog, saveAcademicDropdownCatalog } from '../utils/academicCatalogStore';
import {
  listColleges,
  getCollegesBreakdown,
  createCollege,
  updateCollege,
  archiveCollege,
  deleteCollege,
} from '../controllers/examCodeController';
import { systemAlertAgent } from '../services/systemAlertService';
import { getLiveExamImpactHandler } from '../utils/liveExamGuard';
import { getSamplePackStatus, loadSampleDataPack, removeSampleDataPack } from '../services/samplePackService';

const router = Router();

// ——— Auth (public) ———
router.post('/login', adminLoginRateLimit, validateBody(adminLoginSchema), adminLogin);
router.post('/request-login-otp', adminLoginRateLimit, requestLoginOtp);
router.post('/verify-login-otp', adminLoginRateLimit, verifyLoginOtp);
router.post('/logout', adminLogout);

// ——— 2FA enrollment (pre-auth — accessible via enrollment_token issued at login) ———
router.post('/2fa/enroll-init', setup2fa);
router.post('/2fa/enroll-confirm', verifyAndEnable2fa);

// ——— Google OAuth2 callback (authenticated via signed state JWT, triggered by Google redirect) ———
router.get('/backup/google/callback', googleDriveOAuthCallback);

// ——— All routes below require staff authentication (super_admin, faculty, or inspector) ———
router.use(adminAuth);

// Live exam impact preflight check for edit/archive confirmation modals
router.get('/live-exam-impact', requireRole('super_admin', 'inspector', 'paper_setter'), getLiveExamImpactHandler);

// ——— Staff Management (super_admin has full CRUD & permission matrix control) ———
router.get('/staff', requireRole('super_admin'), listStaff);
router.post(
  '/staff',
  requireRole('super_admin'),
  auditLog('CREATE_STAFF', 'staff'),
  validateBody(createStaffSchema),
  createStaff
);
router.patch(
  '/staff/:id/permissions',
  requireRole('super_admin'),
  auditLog('UPDATE_STAFF_PERMISSIONS', 'staff'),
  updateStaffPermissions
);
router.patch('/staff/:id', requireRole('super_admin'), auditLog('UPDATE_STAFF', 'staff'), updateStaff);
router.delete('/staff/:id', requireRole('super_admin'), auditLog('DELETE_STAFF', 'staff'), deleteStaff);
router.patch(
  '/staff/:id/deactivate',
  requireRole('super_admin'),
  auditLog('DEACTIVATE_STAFF', 'staff'),
  validateParams(UUIDParam),
  validateBody(updateStaffStatusSchema),
  toggleStaffStatus
);

// ——— Colleges Management (super_admin full CRUD; student reg toggle) ———
router.get('/colleges/breakdown', getCollegesBreakdown);
router.get('/colleges', listColleges);
router.post('/colleges', requireRole('super_admin'), auditLog('CREATE_COLLEGE', 'colleges'), createCollege);
router.patch('/colleges/:id', requireRole('super_admin'), auditLog('UPDATE_COLLEGE', 'colleges'), updateCollege);
router.put('/colleges/:id', requireRole('super_admin'), auditLog('UPDATE_COLLEGE', 'colleges'), updateCollege);
router.post('/colleges/:id/archive', requireRole('super_admin'), auditLog('ARCHIVE_COLLEGE', 'colleges'), archiveCollege);
router.delete('/colleges/:id', requireRole('super_admin'), auditLog('DELETE_COLLEGE', 'colleges'), deleteCollege);

// ——— Exams (super_admin only creates & modifies) ———
router.get('/exams', listExams);
router.post(
  '/exams',
  requireRole('super_admin', 'inspector'),
  auditLog('CREATE_EXAM', 'exams'),
  validateBody(createExamSchema),
  createExam
);
router.patch(
  '/exams/:id/activate',
  requireRole('super_admin', 'inspector'),
  auditLog('TOGGLE_EXAM_ACTIVE', 'exams'),
  activateExam
);
router.post('/exams/:id/archive', requireRole('super_admin', 'inspector'), auditLog('ARCHIVE_EXAM', 'exams'), archiveExam);
router.delete('/exams/:id', requireRole('super_admin', 'inspector'), auditLog('DELETE_EXAM', 'exams'), deleteExam);
router.get('/exams/:examId/qr', validateParams(ExamIdParam), getEnrollmentQR);
router.patch('/exams/:id/settings', requireRole('super_admin', 'inspector'), auditLog('UPDATE_EXAM_SETTINGS', 'exams'), updateExamSettings);

// ——— Questions & Question Papers CRUD (super_admin, inspector, paper_setter) ———
router.get('/questions', listQuestions);
router.post('/questions', requireRole('super_admin', 'inspector', 'paper_setter'), auditLog('CREATE_QUESTION', 'questions'), createQuestion);
router.patch('/questions/:id', requireRole('super_admin', 'inspector', 'paper_setter'), auditLog('UPDATE_QUESTION', 'questions'), updateQuestion);
router.put('/questions/:id', requireRole('super_admin', 'inspector', 'paper_setter'), auditLog('UPDATE_QUESTION', 'questions'), updateQuestion);
router.post('/questions/:id/archive', requireRole('super_admin', 'inspector', 'paper_setter'), auditLog('ARCHIVE_QUESTION', 'questions'), archiveQuestion);
router.delete('/questions/:id', requireRole('super_admin', 'inspector', 'paper_setter'), auditLog('DELETE_QUESTION', 'questions'), deleteQuestion);

// ——— Reusable Saved Question Papers (Immutable Snapshots, Organize by Org/Dept/Topic) ———
router.get('/question-papers', requireRole('super_admin', 'inspector', 'paper_setter', 'faculty'), listQuestionPapers);
router.get('/question-papers/:id/export', requireRole('super_admin', 'inspector', 'paper_setter', 'faculty'), exportSavedQuestionPaper);
router.get('/question-papers/:id', requireRole('super_admin', 'inspector', 'paper_setter', 'faculty'), getQuestionPaperDetail);
router.post('/question-papers', requireRole('super_admin', 'inspector', 'paper_setter', 'faculty'), auditLog('CREATE_QUESTION_PAPER', 'question_papers'), createQuestionPaper);
router.patch('/question-papers/:id', requireRole('super_admin', 'inspector', 'paper_setter', 'faculty'), auditLog('UPDATE_QUESTION_PAPER', 'question_papers'), updateQuestionPaper);
router.post('/question-papers/:id/duplicate', requireRole('super_admin', 'inspector', 'paper_setter', 'faculty'), auditLog('DUPLICATE_QUESTION_PAPER', 'question_papers'), duplicateQuestionPaper);
router.patch('/question-papers/:id/archive', requireRole('super_admin', 'inspector', 'paper_setter'), auditLog('ARCHIVE_QUESTION_PAPER', 'question_papers'), archiveQuestionPaper);
router.post('/question-papers/:id/apply-to-exam', requireRole('super_admin', 'inspector'), auditLog('APPLY_QUESTION_PAPER', 'exam_codes'), applyQuestionPaperToExam);
router.post(
  '/exams/:examId/import-questions',
  requireRole('super_admin', 'inspector', 'paper_setter'),
  auditLog('IMPORT_QUESTIONS', 'questions'),
  validateParams(ExamIdParam),
  (req, res, next) => {
    uploadMiddleware(req, res, (err) => {
      if (err) {
        res.status(400).json({ success: false, error: err.message });
        return;
      }
      next();
    });
  },
  importQuestions
);

// ——— Curriculum / Sectors / Categories CRUD ———
router.get('/curriculum', listCurriculum);
router.post('/curriculum', requireRole('super_admin'), auditLog('CREATE_CURRICULUM', 'curriculum'), createCurriculum);
router.patch('/curriculum/:id', requireRole('super_admin'), auditLog('UPDATE_CURRICULUM', 'curriculum'), updateCurriculum);
router.put('/curriculum/:id', requireRole('super_admin'), auditLog('UPDATE_CURRICULUM', 'curriculum'), updateCurriculum);
router.delete('/curriculum/:id', requireRole('super_admin'), auditLog('DELETE_CURRICULUM', 'curriculum'), deleteCurriculum);

// ——— Bulk Enrollment (super_admin only) ———
router.get('/bulk-enroll/template', getBulkEnrollTemplate);
router.post(
  '/exams/:examId/bulk-enroll',
  requireRole('super_admin'),
  auditLog('BULK_ENROLL', 'participants'),
  validateParams(ExamIdParam),
  (req, res, next) => {
    uploadMiddleware(req, res, (err) => {
      if (err) {
        res.status(400).json({ success: false, error: err.message });
        return;
      }
      next();
    });
  },
  bulkEnrollParticipantsHandler
);

// ——— Sessions ———
router.get('/exams/:examId/sessions', requireFacultyPermission('view_results'), requireExamOwnership('examId'), validateParams(ExamIdParam), listSessions);
router.post(
  '/sessions/:sessionId/terminate',
  requireExamOwnership('sessionId'),
  auditLog('TERMINATE_SESSION', 'exam_sessions'),
  validateParams(SessionIdParam),
  terminateSession
);

// ——— Reports ———
router.get('/exams/:examId/report/excel', requireFacultyPermission('export_data'), requireExamOwnership('examId'), validateParams(ExamIdParam), exportExcelReport);
router.get('/exams/:examId/report/pdf', requireFacultyPermission('export_data'), requireExamOwnership('examId'), validateParams(ExamIdParam), exportPdfReport);

// ——— Analytics ———
router.get('/exams/:examId/analytics/questions', requireFacultyPermission('view_results'), requireExamOwnership('examId'), validateParams(ExamIdParam), getQuestionAnalytics);
router.get('/exams/:examId/analytics/topics', requireFacultyPermission('view_results'), requireExamOwnership('examId'), validateParams(ExamIdParam), getTopicAnalytics);
router.get('/participant-history/:hallTicket', requireFacultyPermission('view_results'), validateParams(HallTicketParam), getParticipantHistoryHandler);
router.get('/participants/history', requireFacultyPermission('view_results'), validateQuery(HallTicketQuery), getParticipantHistoryHandler);

// ——— Suspicious Activity & Fingerprint Proctoring ———
router.get('/exams/:examId/suspicious-activity', requireFacultyPermission('view_results'), requireExamOwnership('examId'), validateParams(ExamIdParam), listSuspiciousActivity);
router.patch(
  '/suspicious-activity/:id/resolve',
  auditLog('RESOLVE_SUSPICIOUS_ACTIVITY', 'suspicious_activity'),
  validateParams(UUIDParam),
  resolveSuspiciousActivity
);

// ——— Student & Candidate Master Controls ———
router.get('/students/data-quality-report', requireRole('super_admin', 'admin', 'inspector'), getStudentDataQualityReport);
router.patch('/students/:id/block', requireRole('super_admin'), auditLog('BLOCK_STUDENT', 'students'), toggleStudentBlock);
router.post('/students/:id/regenerate-gate-pass', requireRole('super_admin'), auditLog('REGENERATE_GATE_PASS', 'students'), regenerateStudentGatePass);

// ——— Score Override & Grace Marks ———
router.post('/results/:sessionId/override', requireRole('super_admin'), auditLog('OVERRIDE_SCORE', 'results'), overrideScore);

// ——— Staff Password Reset (super_admin only) ———
router.post('/staff/:id/reset-password', requireRole('super_admin'), auditLog('RESET_STAFF_PASSWORD', 'staff'), resetStaffPassword);

// ——— Force Password Change (for authenticated staff) ———
router.post('/change-password', auditLog('CHANGE_STAFF_PASSWORD', 'staff'), changePassword);

// ——— 2FA (TOTP) Management (Admin & Inspector) ———
router.post('/2fa/setup', setup2fa);
router.post('/2fa/verify', auditLog('ENABLE_2FA', 'staff'), verifyAndEnable2fa);
router.post('/2fa/disable', auditLog('DISABLE_2FA', 'staff'), disable2fa);

// ——— Academic Structure (super_admin full CRUD) ———
// Academic Years
router.get('/academic-years', requireRole('super_admin', 'inspector', 'faculty'), listAcademicYears);
router.post('/academic-years', requireRole('super_admin'), auditLog('CREATE_ACADEMIC_YEAR', 'academic_years'), createAcademicYear);
router.patch('/academic-years/:id', requireRole('super_admin'), auditLog('UPDATE_ACADEMIC_YEAR', 'academic_years'), updateAcademicYear);
router.put('/academic-years/:id', requireRole('super_admin'), auditLog('UPDATE_ACADEMIC_YEAR', 'academic_years'), updateAcademicYear);
router.post('/academic-years/:id/archive', requireRole('super_admin'), auditLog('ARCHIVE_ACADEMIC_YEAR', 'academic_years'), archiveAcademicYear);
router.delete('/academic-years/:id', requireRole('super_admin'), auditLog('DELETE_ACADEMIC_YEAR', 'academic_years'), deleteAcademicYear);

// Cohorts (YOP Cohorts / Departments)
router.get('/cohorts', requireRole('super_admin', 'inspector', 'faculty'), listCohorts);
router.post('/cohorts', requireRole('super_admin'), auditLog('CREATE_COHORT', 'cohorts'), createCohort);
router.patch('/cohorts/:id', requireRole('super_admin'), auditLog('UPDATE_COHORT', 'cohorts'), updateCohort);
router.put('/cohorts/:id', requireRole('super_admin'), auditLog('UPDATE_COHORT', 'cohorts'), updateCohort);
router.post('/cohorts/:id/archive', requireRole('super_admin'), auditLog('ARCHIVE_COHORT', 'cohorts'), archiveCohort);
router.delete('/cohorts/:id', requireRole('super_admin'), auditLog('DELETE_COHORT', 'cohorts'), deleteCohort);

// Sections
router.get('/sections', requireRole('super_admin', 'inspector', 'faculty'), listSections);
router.post('/sections', requireRole('super_admin'), auditLog('CREATE_SECTION', 'sections'), createSection);
router.patch('/sections/:id', requireRole('super_admin'), auditLog('UPDATE_SECTION', 'sections'), updateSection);
router.put('/sections/:id', requireRole('super_admin'), auditLog('UPDATE_SECTION', 'sections'), updateSection);
router.post('/sections/:id/archive', requireRole('super_admin'), auditLog('ARCHIVE_SECTION', 'sections'), archiveSection);
router.delete('/sections/:id', requireRole('super_admin'), auditLog('DELETE_SECTION', 'sections'), deleteSection);

// Batches
router.get('/batches', requireRole('super_admin', 'inspector', 'faculty'), listBatches);
router.post('/batches', requireRole('super_admin'), auditLog('CREATE_BATCH', 'batches'), createBatch);
router.patch('/batches/:id', requireRole('super_admin'), auditLog('UPDATE_BATCH', 'batches'), updateBatch);
router.put('/batches/:id', requireRole('super_admin'), auditLog('UPDATE_BATCH', 'batches'), updateBatch);
router.post('/batches/:id/archive', requireRole('super_admin'), auditLog('ARCHIVE_BATCH', 'batches'), archiveBatch);
router.delete('/batches/:id', requireRole('super_admin'), auditLog('DELETE_BATCH', 'batches'), deleteBatch);

// Full Hierarchy Tree
router.get('/hierarchy', requireRole('super_admin', 'inspector', 'faculty'), getHierarchyOverview);
router.get('/hierarchy/overview', requireRole('super_admin', 'inspector', 'faculty'), getHierarchyOverview);

// ——— Student Management (super_admin full CRUD; faculty read-only roster) ———
router.get('/students', requireRole('super_admin', 'inspector', 'faculty'), listStudents);
router.get('/students/export', requireRole('super_admin', 'admin', 'inspector', 'faculty'), exportStudentsFilteredController);
router.post('/students', requireRole('super_admin'), auditLog('CREATE_STUDENT', 'students'), createStudent);
router.patch('/students/:id', requireRole('super_admin'), auditLog('UPDATE_STUDENT', 'students'), updateStudent);
router.put('/students/:id', requireRole('super_admin'), auditLog('UPDATE_STUDENT', 'students'), updateStudent);
router.post('/students/:id/archive', requireRole('super_admin'), auditLog('ARCHIVE_STUDENT', 'students'), archiveStudent);
router.delete('/students/:id', requireRole('super_admin'), auditLog('DELETE_STUDENT', 'students'), deleteStudent);
router.post('/students/clear-all', requireRole('super_admin'), auditLog('CLEAR_STUDENT_ROSTER', 'students'), clearAllStudents);
router.post('/students/clear-batch', requireRole('super_admin'), auditLog('CLEAR_BATCH_ARCHIVE_STUDENTS', 'students'), clearBatchStudents);
router.post('/students/issue-passwords', requireRole('super_admin', 'inspector'), mailDispatchRateLimit, bulkIssueStudentPasswords);
router.post('/attempts/clear-all', requireRole('super_admin'), auditLog('CLEAR_EXAM_ATTEMPTS', 'exam_code_attempts'), clearExamAttempts);
router.post(
  '/students/import-preview',
  requireRole('super_admin'),
  (req, res, next) => {
    if (req.headers['content-type']?.includes('multipart')) {
      uploadMiddleware(req, res, (err) => {
        if (err) {
          res.status(400).json({ success: false, error: err.message });
          return;
        }
        next();
      });
    } else {
      next();
    }
  },
  previewHierarchyImport
);
router.post(
  '/hierarchy/import-preview',
  requireRole('super_admin'),
  (req, res, next) => {
    if (req.headers['content-type']?.includes('multipart')) {
      uploadMiddleware(req, res, (err) => {
        if (err) {
          res.status(400).json({ success: false, error: err.message });
          return;
        }
        next();
      });
    } else {
      next();
    }
  },
  previewHierarchyImport
);
router.post(
  '/students/bulk-import',
  requireRole('super_admin'),
  auditLog('BULK_IMPORT_STUDENTS', 'students'),
  (req, res, next) => {
    if (req.headers['content-type']?.includes('multipart')) {
      uploadMiddleware(req, res, (err) => {
        if (err) {
          res.status(400).json({ success: false, error: err.message });
          return;
        }
        next();
      });
    } else {
      next();
    }
  },
  bulkImportStudents
);
router.post(
  '/hierarchy/bulk-import',
  requireRole('super_admin'),
  auditLog('BULK_IMPORT_STUDENTS', 'students'),
  (req, res, next) => {
    if (req.headers['content-type']?.includes('multipart')) {
      uploadMiddleware(req, res, (err) => {
        if (err) {
          res.status(400).json({ success: false, error: err.message });
          return;
        }
        next();
      });
    } else {
      next();
    }
  },
  bulkImportStudents
);
router.get('/students/export-batch', requireRole('super_admin', 'admin', 'inspector'), exportBatchStudents);
router.post('/students/:id/reset-password', requireRole('super_admin'), auditLog('RESET_STUDENT_PASSWORD', 'students'), resetStudentPassword);

router.get('/students/:id/device-history', requireRole('super_admin', 'admin', 'inspector'), async (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const { data: stu } = await supabase
      .from('students')
      .select('id, roll_number, hall_ticket, email, name')
      .eq('id', rawId)
      .maybeSingle();
    const searchKeys = new Set<string>(
      [rawId, stu?.roll_number, stu?.hall_ticket, stu?.email].filter(Boolean).map((v) => String(v).toLowerCase())
    );
    const { data: logs } = await supabase
      .from('audit_log')
      .select('id, action, user_id, target_id, ip, ip_address, user_agent, payload, timestamp, created_at')
      .order('created_at', { ascending: false })
      .limit(200);

    const matched = (logs || []).filter((l: any) => {
      const uid = String(l.user_id || '').toLowerCase();
      const tid = String(l.target_id || '').toLowerCase();
      const pem = String(l.payload?.email || '').toLowerCase();
      const proll = String(l.payload?.roll_number || l.payload?.hall_ticket || '').toLowerCase();
      return (
        String(l.action || '').toUpperCase().includes('LOGIN') &&
        (searchKeys.has(uid) || searchKeys.has(tid) || searchKeys.has(pem) || searchKeys.has(proll))
      );
    });

    const history = matched.map((l: any) => {
      const t = (l.payload && typeof l.payload === 'object' ? l.payload.telemetry : null) || {};
      return {
        id: l.id,
        action: l.action,
        device_name: t.device_name || 'Unknown Device',
        device_type: t.device_type || 'desktop',
        browser: t.browser || 'Unknown',
        os: t.os || 'Unknown',
        ip_address: t.ip_address || l.ip_address || l.ip || '127.0.0.1',
        isp: t.isp || 'Unknown ISP',
        location: t.location || 'Not shared',
        location_consent: Boolean(t.location_consent),
        second_device_login: Boolean(l.payload?.second_device_login || String(l.action || '').includes('SECOND_DEVICE')),
        timestamp: l.timestamp || l.created_at,
      };
    });

    const uniqueDevices = new Set(history.map((h) => `${h.device_name}|${h.os}|${h.browser}`));
    res.json({
      success: true,
      student: stu || { id: rawId },
      multi_device_flagged: uniqueDevices.size > 1 || history.some((h) => h.second_device_login),
      unique_device_count: uniqueDevices.size,
      history,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch device history' });
  }
});

// ——— Per-College Direct Student Login & Zero-Disturbance Access Options ———
router.get('/colleges/access-options', requireRole('super_admin', 'admin', 'inspector'), async (_req, res) => {
  try {
    const optionsMap = await getAllCollegeAccessOptions();
    res.json({ success: true, optionsMap });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load college access options' });
  }
});

router.get('/colleges/:id/access-options', requireRole('super_admin', 'admin', 'inspector'), async (req, res) => {
  try {
    const options = await getCollegeAccessOptions(String(req.params.id || ''));
    res.json({ success: true, options });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load college access options' });
  }
});

router.put(
  '/colleges/:id/access-options',
  requireRole('super_admin', 'admin', 'inspector'),
  auditLog('UPDATE_COLLEGE_ACCESS_OPTIONS', 'colleges'),
  async (req, res) => {
    try {
      const saved = await saveCollegeAccessOptions(String(req.params.id || ''), req.body || {});
      res.json({ success: true, options: saved, message: 'College direct-login options saved.' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed to update college access options' });
    }
  }
);

router.post(
  '/colleges/:id/verify-all-students',
  requireRole('super_admin', 'admin', 'inspector'),
  auditLog('VERIFY_ALL_COLLEGE_STUDENTS', 'students'),
  async (req, res) => {
    try {
      const collegeId = String(req.params.id || '').trim();
      const { data: updated, error } = await supabase
        .from('students')
        .update({ is_verified: true, is_active: true, updated_at: new Date().toISOString() })
        .eq('college_id', collegeId)
        .eq('is_verified', false)
        .select('id');
      if (error) {
        res.status(500).json({ success: false, error: error.message });
        return;
      }
      res.json({
        success: true,
        verified_count: (updated || []).length,
        message: `Verified ${(updated || []).length} pending student(s) for college #${collegeId}.`,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed to verify college students' });
    }
  }
);

// ——— Bulk Email Verification (super_admin only) ———
router.post('/students/bulk-verify', requireRole('super_admin'), auditLog('BULK_VERIFY_STUDENTS', 'students'), bulkVerifyStudents);

// ——— Admin & Inspector Allow Exam Re-Entry ———
router.post('/attempts/:id/allow-reentry', requireRole('super_admin', 'inspector'), auditLog('ALLOW_EXAM_REENTRY', 'exam_code_attempts'), allowExamReentry);

// ——— System Backups & Google Drive Cloud Sync (super_admin only) ———
router.get('/backup', requireRole('super_admin'), auditLog('RUN_SYSTEM_BACKUP', 'system'), runSystemBackup);
router.post('/backup', requireRole('super_admin'), auditLog('RUN_SYSTEM_BACKUP', 'system'), runSystemBackup);
router.get('/backup/download', requireRole('super_admin'), auditLog('DOWNLOAD_SYSTEM_BACKUP', 'system'), downloadSystemBackup);
router.get('/backup/history', requireRole('super_admin'), getBackupHistory);
router.post('/backup/restore-test', requireRole('super_admin'), auditLog('BACKUP_RESTORE_TEST', 'system'), testBackupRestoreHandler);
router.get('/backup/drive-status', requireRole('super_admin'), getGoogleDriveStatusHandler);
router.get('/backup/google/auth-url', requireRole('super_admin'), getGoogleDriveAuthUrl);
router.post('/backup/google/disconnect', requireRole('super_admin'), auditLog('DISCONNECT_GOOGLE_DRIVE_OAUTH', 'system'), disconnectGoogleDriveHandler);

// ——— Inspector Exam Controls & Dashboard (inspector only lands on live leaderboard & waiting queue; starts/ends exams) ———
router.get('/inspector/dashboard-data', requireRole('super_admin', 'inspector', 'college_admin'), getInspectorDashboardData);
router.post('/exams/:id/start', requireRole('super_admin', 'inspector'), auditLog('START_EXAM', 'exams'), inspectorStartExam);
router.post('/exams/:id/end', requireRole('super_admin', 'inspector'), auditLog('END_EXAM', 'exams'), inspectorEndExam);

// ——— Platform & Engine Settings + Editable Registration Dropdown Catalog ———
router.get('/catalog', requireRole('super_admin', 'admin', 'inspector'), async (_req, res) => {
  try {
    const catalog = await getAcademicDropdownCatalog();
    res.json({ success: true, catalog });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load academic catalog' });
  }
});
router.put('/catalog', requireRole('super_admin', 'admin', 'inspector'), auditLog('UPDATE_ACADEMIC_CATALOG', 'platform_settings'), async (req, res) => {
  try {
    const actor = (req as any).admin?.email || (req as any).admin?.username || 'admin';
    const catalog = await saveAcademicDropdownCatalog(req.body || {}, actor);
    res.json({ success: true, catalog, message: 'Academic dropdown lists saved and synced.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to save academic catalog' });
  }
});
router.get('/settings', requireRole('super_admin'), getPlatformSettings);
router.post('/settings', requireRole('super_admin'), auditLog('UPDATE_PLATFORM_SETTINGS', 'platform_settings'), updatePlatformSettings);

// ——— Audit Logs & Monitoring (super_admin only) ———
router.get('/audit-logs', requireRole('super_admin'), listAuditLogs);
router.get('/activity', requireRole('super_admin'), listAuditLogs);
router.get('/dashboard-widgets', requireRole('super_admin'), getAdminDashboardWidgets);
router.get('/system-alerts', requireRole('super_admin'), (req, res) => {
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '50'), 10) || 50));
  const alerts = systemAlertAgent.getRecentAlerts(limit);
  res.json({
    success: true,
    alerts,
    count: alerts.length,
  });
});

// ——— Outbound Email Logs, Forwarding & Automated Forwarder Rules (super_admin, admin, inspector) ———
router.get('/mail-logs', requireRole('super_admin', 'admin', 'inspector'), listMailLogsController);
router.get('/mail-logs/queue-status', requireRole('super_admin', 'admin', 'inspector'), getMailQueueStatusController);
router.post('/mail-logs/queue/:jobId/retry', requireRole('super_admin', 'admin', 'inspector'), retryMailQueueJobController);
router.get('/mail-templates', requireRole('super_admin', 'admin', 'inspector'), listMailTemplatesController);
router.get('/mail-templates/overrides', requireRole('super_admin', 'admin', 'inspector'), getMailTemplateOverridesController);
router.put('/mail-templates/:key', requireRole('super_admin', 'admin', 'inspector'), auditLog('UPDATE_MAIL_TEMPLATE', 'platform_settings'), saveMailTemplateOverrideController);
router.post('/mail-templates/preview', requireRole('super_admin', 'admin', 'inspector'), previewMailTemplateController);
router.post('/mail-logs/:id/resend', requireRole('super_admin', 'admin', 'inspector'), mailDispatchRateLimit, auditLog('RESEND_EMAIL', 'mail_logs'), resendMailLogController);
router.post('/mail-logs/:id/forward', requireRole('super_admin', 'admin', 'inspector'), mailDispatchRateLimit, auditLog('FORWARD_EMAIL', 'mail_logs'), forwardMailLogController);
router.post('/mail-logs/dispatch', requireRole('super_admin', 'admin', 'inspector'), mailDispatchRateLimit, auditLog('ADMIN_DIRECT_DISPATCH_EMAIL', 'mail_logs'), dispatchAdminEmailController);
router.post('/mail-logs/bulk-exam-dispatch', requireRole('super_admin', 'admin', 'inspector'), mailDispatchRateLimit, auditLog('BULK_EXAM_MAIL_DISPATCH', 'mail_logs'), bulkExamMailDispatchController);
router.get('/mail-forwarders', requireRole('super_admin', 'admin', 'inspector'), listMailForwardersController);
router.post('/mail-forwarders', requireRole('super_admin', 'admin', 'inspector'), auditLog('SAVE_MAIL_FORWARDER', 'platform_settings'), saveMailForwarderController);
router.patch('/mail-forwarders/:id', requireRole('super_admin', 'admin', 'inspector'), auditLog('UPDATE_MAIL_FORWARDER', 'platform_settings'), saveMailForwarderController);
router.delete('/mail-forwarders/:id', requireRole('super_admin', 'admin', 'inspector'), auditLog('DELETE_MAIL_FORWARDER', 'platform_settings'), deleteMailForwarderController);
router.get('/mail-recipients/recent', requireRole('super_admin', 'admin', 'inspector'), listRecentMailRecipientsController);
router.get('/mail-drafts', requireRole('super_admin', 'admin', 'inspector'), listMailDraftsController);
router.post('/mail-drafts', requireRole('super_admin', 'admin', 'inspector'), auditLog('SAVE_MAIL_DRAFT', 'platform_settings'), saveMailDraftController);
router.post('/mail-drafts/:id/send', requireRole('super_admin', 'admin', 'inspector'), mailDispatchRateLimit, auditLog('SEND_MAIL_DRAFT', 'mail_logs'), sendMailDraftController);
router.delete('/mail-drafts/:id', requireRole('super_admin', 'admin', 'inspector'), auditLog('DELETE_MAIL_DRAFT', 'platform_settings'), deleteMailDraftController);

router.get('/results', requireRole('super_admin', 'admin', 'inspector', 'faculty'), async (req, res) => {
  try {
    const rawExamCode = ((req.query.examCode as string) || '').trim().toUpperCase();
    const filterCollegeId = ((req.query.college_id as string) || '').trim();
    const filterBranch = ((req.query.branch as string) || '').trim().toUpperCase();
    const filterSection = ((req.query.section as string) || '').trim().toLowerCase().replace(/^section\s*/i, '');

    const callerRole = (req as any).admin?.role;
    const callerStaffId = (req as any).admin?.staff_id || (req as any).admin?.id;
    let facultyCollegeId: any = (req as any).admin?.college_id || null;
    let facultySectionIds: string[] = Array.isArray((req as any).admin?.section_ids) ? (req as any).admin.section_ids : [];

    if (callerRole === 'faculty' && callerStaffId) {
      const { data: facStaff } = await supabase
        .from('staff')
        .select('college_id, section_ids')
        .eq('id', callerStaffId)
        .maybeSingle();
      if (facStaff) {
        facultyCollegeId = facStaff.college_id ?? facultyCollegeId;
        if (Array.isArray(facStaff.section_ids)) facultySectionIds = facStaff.section_ids;
      }
    }

    // 1. Fetch available exams for selector (scoped for inspector/faculty)
    let examsQuery = supabase
      .from('exam_codes')
      .select('id, college_id, exam_code, exam_name, branch, passout_year, section_id, section_ids, assigned_faculty_id, created_by_staff_id, duration_minutes, total_questions, total_marks, is_active, results_published, is_leaderboard_public, show_answers_in_review, created_at, college:college_id ( college_name, college_code )')
      .order('created_at', { ascending: false });

    if (callerRole === 'faculty' && facultyCollegeId) {
      examsQuery = examsQuery.eq('college_id', facultyCollegeId);
    } else if (filterCollegeId && filterCollegeId !== 'ALL' && /^\d+$/.test(filterCollegeId)) {
      examsQuery = examsQuery.eq('college_id', filterCollegeId);
    }

    const { data: examList, error: examsErr } = await examsQuery;
    if (examsErr) {
      console.error('[AdminResults] Failed to fetch exams:', examsErr);
      res.status(500).json({ success: false, error: examsErr.message });
      return;
    }

    const normalizeSec = (s: unknown) => String(s || '').trim().toLowerCase().replace(/^section\s*/i, '');
    const normFacSections = new Set(facultySectionIds.map(normalizeSec).filter(Boolean));

    const exams = (examList || []).filter((e: any) => {
      if (callerRole !== 'faculty') return true;
      const isOwner =
        (e.assigned_faculty_id && String(e.assigned_faculty_id) === String(callerStaffId)) ||
        (e.created_by_staff_id && String(e.created_by_staff_id) === String(callerStaffId));
      const examSecs = [
        ...(Array.isArray(e.section_ids) ? e.section_ids : []),
        ...(e.section_id ? [e.section_id] : []),
      ].map(normalizeSec).filter(Boolean);
      const secMatch = normFacSections.size > 0 && examSecs.some((sec) => normFacSections.has(sec));
      return isOwner || secMatch;
    });

    if (callerRole === 'faculty' && exams.length === 0) {
      res.json({
        success: true,
        selectedExam: rawExamCode || '',
        exams: [],
        results: [],
        count: 0,
        stats: { average_score: 0, max_score: 10, pass_rate: 0, total_violations: 0, results_published: false, total_candidates: 0 },
      });
      return;
    }

    // Determine target exam code
    let targetCode = rawExamCode;
    let selectedExamData = exams.find((e) => e.exam_code === targetCode);

    if (!targetCode && exams.length > 0) {
      targetCode = exams[0].exam_code;
      selectedExamData = exams[0];
    }

    const examByCode = new Map<string, any>();
    for (const ex of exams) {
      if (ex.exam_code) examByCode.set(String(ex.exam_code).toUpperCase(), ex);
    }

    const searchCodes: string[] = [];
    if (targetCode && targetCode !== 'ALL') {
      searchCodes.push(targetCode);
      const alt = [
        targetCode.replace(/5/g, 'S'),
        targetCode.replace(/S/g, '5'),
        targetCode.replace(/0/g, 'O'),
        targetCode.replace(/O/g, '0'),
      ].filter((c) => c !== targetCode);
      searchCodes.push(...alt);
    }

    // 2. Fetch attempts (strictly scoped to allowed exams for inspector/faculty)
    let query = supabase
      .from('exam_code_attempts')
      .select('*')
      .order('created_at', { ascending: false });

    if (searchCodes.length > 0) {
      if (callerRole === 'faculty' || (callerRole === 'inspector' && (req as any).admin?.college_id)) {
        const allowedSet = new Set(exams.map((e: any) => String(e.exam_code || '').toUpperCase()));
        const scopedCodes = searchCodes.filter((c) => allowedSet.has(String(c).toUpperCase()));
        if (scopedCodes.length === 0) {
          res.json({
            success: true,
            selectedExam: targetCode,
            exams: [],
            results: [],
            count: 0,
            stats: { average_score: 0, max_score: 10, pass_rate: 0, total_violations: 0, results_published: false, total_candidates: 0 },
          });
          return;
        }
        query = query.in('exam_code', scopedCodes);
      } else {
        query = query.in('exam_code', searchCodes);
      }
    } else if (callerRole === 'faculty' || (callerRole === 'inspector' && (req as any).admin?.college_id)) {
      const allowedCodes = exams.map((e: any) => String(e.exam_code || '').toUpperCase()).filter(Boolean);
      if (allowedCodes.length > 0) {
        query = query.in('exam_code', allowedCodes);
      }
    }

    const { data: attempts, error: attemptsErr } = await fetchAllRows(() => query);
    if (attemptsErr) {
      console.error('[AdminResults] Failed to fetch attempts:', attemptsErr);
      res.status(500).json({ success: false, error: attemptsErr.message });
      return;
    }
    const rows = attempts || [];

    // 3. Enrich student names & academic metadata from students table (chunked for 300+ candidates)
    const hallTickets = Array.from(new Set(rows.map((r) => r.hall_ticket_no || r.hall_ticket).filter(Boolean)));
    const studentMap: Record<string, any> = {};

    if (hallTickets.length > 0) {
      try {
        for (let i = 0; i < hallTickets.length; i += 100) {
          const batch = hallTickets.slice(i, i + 100);
          const { data: students } = await supabase
            .from('students')
            .select('name, roll_number, hall_ticket, college_id, college_name, branch_code, section, batch, year_of_passing')
            .or(batch.map((ht) => `hall_ticket.eq.${ht},roll_number.eq.${ht}`).join(','));

          if (students) {
            for (const st of students) {
              if (st.hall_ticket) studentMap[String(st.hall_ticket).toUpperCase()] = st;
              if (st.roll_number) studentMap[String(st.roll_number).toUpperCase()] = st;
            }
          }
        }
      } catch (stuErr) {
        console.warn('[AdminResults] Student enrichment notice:', stuErr);
      }
    }

    const maxExamScore = selectedExamData?.total_marks || (rows[0]?.max_score > 0 ? rows[0]?.max_score : 10);

    const formattedResults = rows.map((r: any) => {
      const ht = String(r.hall_ticket_no || r.hall_ticket || 'UNKNOWN').toUpperCase();
      const stu = studentMap[ht];
      const examMeta = examByCode.get(String(r.exam_code || '').toUpperCase());
      const rawName = r.student_name && r.student_name !== ht ? r.student_name : (stu?.name || ht);
      const rawScore = Number(r.score || 0);
      const graceMarks = Number(r.grace_marks || 0);
      const overrideScore = r.score_override !== null && r.score_override !== undefined ? Number(r.score_override) : undefined;
      const finalScore = (overrideScore ?? rawScore) + graceMarks;
      const mScore = Number(r.max_score || maxExamScore || 10);
      const pct = mScore > 0 ? Math.round((finalScore / mScore) * 100) : 0;
      const isPassed = finalScore >= mScore * 0.4;
      const tbObj = r.topic_breakdown && typeof r.topic_breakdown === 'object' ? r.topic_breakdown : {};
      const secSource = (tbObj.__section_breakdown && typeof tbObj.__section_breakdown === 'object')
        ? tbObj.__section_breakdown
        : tbObj;
      const sectionBreakdown = Object.entries(secSource)
        .filter(([k]) => !k.startsWith('__'))
        .map(([secName, v]: [string, any]) => ({
          section: secName,
          marks: Number(v?.score ?? v?.marks ?? 0),
          max_marks: Number(v?.maxScore ?? v?.max_score ?? v?.max_marks ?? 0),
          correct: Number(v?.correct || 0),
          wrong: Number(v?.wrong || 0),
          skipped: Number(v?.skipped ?? v?.unanswered ?? 0),
          total: Number(v?.total || 0),
        }))
        .sort((a, b) => a.section.localeCompare(b.section, undefined, { numeric: true, sensitivity: 'base' }));

      const fallbackCorrect = sectionBreakdown.reduce((acc, s) => acc + s.correct, 0);
      const fallbackWrong = sectionBreakdown.reduce((acc, s) => acc + s.wrong, 0);
      const correctCount = r.correct_count !== null && r.correct_count !== undefined
        ? Number(r.correct_count)
        : Number(tbObj?.__counts?.correct ?? fallbackCorrect);
      const wrongCount = r.wrong_count !== null && r.wrong_count !== undefined
        ? Number(r.wrong_count)
        : Number(tbObj?.__counts?.wrong ?? fallbackWrong);
      const totalExamQs = Number(examMeta?.total_questions || (correctCount + wrongCount));
      const hasPersistedSkip = r.unanswered_count !== null && r.unanswered_count !== undefined && Number.isFinite(Number(r.unanswered_count));
      const skippedCount = hasPersistedSkip
        ? Math.max(0, Number(r.unanswered_count))
        : Number.isFinite(Number(tbObj?.__counts?.unanswered))
          ? Math.max(0, Number(tbObj.__counts.unanswered))
          : Math.max(0, totalExamQs - correctCount - wrongCount);

      return {
        id: r.id,
        attempt_id: r.id,
        exam_code: r.exam_code,
        hall_ticket: ht,
        name: rawName,
        college_id: stu?.college_id || examMeta?.college_id || null,
        college_name: stu?.college_name || examMeta?.college?.college_name || 'Unassigned',
        branch: stu?.branch_code || examMeta?.branch || 'CSE',
        section: stu?.section || 'A',
        batch: stu?.batch || (stu?.year_of_passing ? `Batch ${stu.year_of_passing}` : 'Batch 1'),
        passout_year: stu?.year_of_passing || examMeta?.passout_year || null,
        raw_score: rawScore,
        grace_marks: graceMarks,
        score_override: overrideScore,
        override_reason: r.override_reason || null,
        final_score: finalScore,
        max_score: mScore,
        percentage: pct,
        correct_count: correctCount,
        wrong_count: wrongCount,
        skipped_count: skippedCount,
        section_breakdown: sectionBreakdown,
        essay_rating: r.essay_rating || tbObj?.__essay_ai?.rating || (r.essay_eval_status === 'pending' ? 'Pending evaluation' : null),
        attendance: 'Attended',
        status: r.status === 'completed' || r.status === 'submitted'
          ? (isPassed ? 'passed' : 'failed')
          : r.status || 'in_progress',
        time_seconds: Number(r.time_taken_seconds || 0),
        violations: Number(r.violation_count || 0),
        created_at: r.created_at,
        end_time: r.end_time || r.submitted_at,
      };
    });

    // Include eligible non-attended students for targeted specific exam view (ADM-4 live roster parity)
    if (selectedExamData && targetCode && targetCode !== 'ALL') {
      try {
        const attendedHtSet = new Set(formattedResults.map((fr) => fr.hall_ticket));
        const { data: rosterRows } = await fetchAllRows(() => {
          let sq: any = (supabase as any)
            .from('students')
            .select('name, roll_number, hall_ticket, college_id, college_name, course, branch_code, section, batch, year_of_passing, is_archived');
          if (selectedExamData.college_id) sq = sq.eq('college_id', selectedExamData.college_id);
          return sq;
        });
        for (const st of rosterRows || []) {
          if (st.is_archived === true) continue;
          const ht = String(st.hall_ticket || st.roll_number || '').trim().toUpperCase();
          if (!ht || attendedHtSet.has(ht)) continue;
          if (!isStudentEligibleForExam(st, selectedExamData)) continue;
          formattedResults.push({
            id: `absent-${selectedExamData.exam_code}-${ht}`,
            attempt_id: undefined,
            exam_code: selectedExamData.exam_code,
            hall_ticket: ht,
            name: st.name || ht,
            college_id: st.college_id || selectedExamData.college_id || null,
            college_name:
              st.college_name ||
              (Array.isArray(selectedExamData.college)
                ? selectedExamData.college[0]?.college_name
                : (selectedExamData.college as any)?.college_name) ||
              'Unassigned',
            branch: st.branch_code || selectedExamData.branch || 'CSE',
            section: st.section || 'A',
            batch: st.batch || (st.year_of_passing ? `Batch ${st.year_of_passing}` : 'Batch 1'),
            passout_year: st.year_of_passing || selectedExamData.passout_year || null,
            raw_score: 0,
            grace_marks: 0,
            score_override: undefined,
            override_reason: null,
            final_score: 0,
            max_score: maxExamScore,
            percentage: 0,
            correct_count: 0,
            wrong_count: 0,
            skipped_count: Number(selectedExamData.total_questions || 0),
            section_breakdown: [],
            essay_rating: null,
            attendance: 'Not Attended',
            status: 'not_attended',
            time_seconds: 0,
            violations: 0,
            created_at: null,
            end_time: null,
          });
        }
      } catch { /* non-blocking absent lookup */ }
    }

    const filteredFormattedResults = formattedResults.filter((item) => {
      if (filterCollegeId && filterCollegeId !== 'ALL') {
        if (/^\d+$/.test(filterCollegeId)) {
          if (String(item.college_id || '') !== filterCollegeId) return false;
        } else {
          if (String(item.college_name || '').toLowerCase() !== filterCollegeId.toLowerCase()) return false;
        }
      }
      if (callerRole === 'faculty' && normFacSections.size > 0) {
        const itemSecNorm = normalizeSec(item.section);
        const matchesAssignedPaper = examByCode.get(String(item.exam_code || '').toUpperCase())?.assigned_faculty_id === callerStaffId;
        if (!matchesAssignedPaper && (!itemSecNorm || !normFacSections.has(itemSecNorm))) {
          return false;
        }
      }
      if (filterBranch && filterBranch !== 'ALL') {
        const itemBranch = String(item.branch || '').toUpperCase();
        if (itemBranch !== filterBranch) return false;
      }
      if (filterSection && filterSection !== 'all') {
        const itemSec = String(item.section || '').toLowerCase().replace(/^section\s*/i, '');
        if (itemSec !== filterSection && !itemSec.endsWith(`-${filterSection}`)) return false;
      }
      return true;
    });

    // 4. Calculate Aggregate Stats across Attended candidates + Attendance totals
    const attendedRows = filteredFormattedResults.filter((r) => r.status !== 'not_attended');
    const attendedCount = attendedRows.length;
    const absentCount = filteredFormattedResults.length - attendedCount;
    const totalCount = filteredFormattedResults.length;
    const avgScore = attendedCount > 0
      ? (attendedRows.reduce((acc, r) => acc + r.final_score, 0) / attendedCount).toFixed(1)
      : '0.0';

    const passCount = attendedRows.filter((r) => r.status === 'passed').length;
    const passRate = attendedCount > 0 ? Math.round((passCount / attendedCount) * 100) : 0;
    const totalViolations = attendedRows.reduce((acc, r) => acc + r.violations, 0);

    res.json({
      success: true,
      selectedExam: targetCode,
      exams: exams.map((e: any) => ({
        exam_code: e.exam_code,
        exam_name: e.exam_name,
        college_id: e.college_id,
        college_name: e.college?.college_name || null,
        branch: e.branch || null,
        passout_year: e.passout_year || null,
        sections: Array.isArray(e.section_ids) && e.section_ids.length > 0 ? e.section_ids : e.section_id ? [e.section_id] : [],
        total_questions: e.total_questions,
        total_marks: e.total_marks,
        results_published: e.results_published !== false,
        is_leaderboard_public: e.is_leaderboard_public !== false,
      })),
      results: filteredFormattedResults,
      count: totalCount,
      stats: {
        average_score: Number(avgScore),
        max_score: maxExamScore,
        pass_rate: passRate,
        total_violations: totalViolations,
        results_published: selectedExamData ? selectedExamData.results_published !== false : true,
        is_leaderboard_public: selectedExamData ? selectedExamData.is_leaderboard_public !== false : true,
        show_answers_in_review: false,
        total_candidates: totalCount,
        attended_count: attendedCount,
        absent_count: absentCount,
      },
    });
  } catch (err: any) {
    console.error('[AdminResults] Error:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch results' });
  }
});

// Override candidate score or grant grace marks on exam_code_attempts
router.post('/results/:attemptId/override', requireRole('super_admin', 'admin', 'inspector'), async (req, res) => {
  const { attemptId } = req.params;
  const { score_override, grace_marks, reason } = req.body;

  try {
    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (score_override !== undefined && score_override !== null && !isNaN(Number(score_override))) {
      updatePayload.score_override = Number(score_override);
    }
    if (grace_marks !== undefined && grace_marks !== null && !isNaN(Number(grace_marks))) {
      updatePayload.grace_marks = Number(grace_marks);
    }
    if (reason) {
      updatePayload.override_reason = String(reason);
    }

    const { data: updated, error } = await supabase
      .from('exam_code_attempts')
      .update(updatePayload)
      .eq('id', attemptId)
      .select('*')
      .maybeSingle();

    if (error || !updated) {
      return overrideScore(req, res);
    }

    res.json({
      success: true,
      message: 'Score override and adjustments applied successfully.',
      result: updated,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message });
  }
});

// Toggle publish results for an exam code
router.post('/results/toggle-publish', requireRole('super_admin', 'admin', 'inspector'), async (req, res) => {
  const { examCode, publish } = req.body;
  if (!examCode) {
    res.status(400).json({ success: false, error: 'examCode is required' });
    return;
  }

  const code = String(examCode).trim().toUpperCase();
  const searchCodes = [
    code,
    code.replace(/5/g, 'S'),
    code.replace(/S/g, '5'),
    code.replace(/0/g, 'O'),
    code.replace(/O/g, '0'),
  ];

  try {
    const { data: existingEc } = await supabase
      .from('exam_codes')
      .select('id, exam_code, results_published')
      .in('exam_code', searchCodes)
      .limit(1);

    const { data: existingExams } = await supabase
      .from('exams')
      .select('id, exam_code, results_published')
      .in('exam_code', searchCodes)
      .limit(1);

    const matchedEc = existingEc?.[0];
    const matchedEx = existingExams?.[0];
    if (!matchedEc && !matchedEx) {
      res.status(404).json({
        success: false,
        error: `Exam "${code}" could not be found. Refresh the results list and select a valid exam.`,
      });
      return;
    }

    const currentPublished = Boolean(matchedEc?.results_published ?? matchedEx?.results_published);
    const newPublished = publish !== undefined ? Boolean(publish) : !currentPublished;
    const nowIso = new Date().toISOString();

    if (matchedEc) {
      const { error: ecUpdErr } = await supabase
        .from('exam_codes')
        .update({ results_published: newPublished, updated_at: nowIso })
        .eq('id', matchedEc.id);
      if (ecUpdErr) {
        res.status(500).json({ success: false, error: formatUserDbError(ecUpdErr, 'Could not update result publication status.') });
        return;
      }
    }
    if (matchedEx) {
      await supabase
        .from('exams')
        .update({ results_published: newPublished, updated_at: nowIso })
        .eq('id', matchedEx.id);
    }

    invalidateExamCaches(String(matchedEc?.exam_code || matchedEx?.exam_code || code).toUpperCase());

    res.json({
      success: true,
      exam_code: String(matchedEc?.exam_code || matchedEx?.exam_code || code).toUpperCase(),
      results_published: newPublished,
      message: newPublished ? 'Results are now live to candidates.' : 'Results are now hidden from candidates.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: formatUserDbError(err, 'Could not update result publication status.') });
  }
});

// Authoritative recalculation of all scores for an exam
router.post('/results/recalculate', requireRole('super_admin', 'admin', 'inspector'), async (req, res) => {
  const { examCode } = req.body;
  if (!examCode) {
    res.status(400).json({ success: false, error: 'Please select an exam code before recalculating results.' });
    return;
  }

  const code = String(examCode).trim().toUpperCase();
  const searchCodes = [
    code,
    code.replace(/5/g, 'S'),
    code.replace(/S/g, '5'),
    code.replace(/0/g, 'O'),
    code.replace(/O/g, '0'),
  ];

  try {
    const { data: questions } = await supabase
      .from('questions_ec')
      .select('id, exam_code, question, question_text, question_type, topic, section, option_a, option_b, option_c, option_d, correct_answer, marks, penalty, negative_marks')
      .in('exam_code', searchCodes);

    if (!questions || questions.length === 0) {
      res.status(404).json({ success: false, error: 'No questions are assigned to this exam yet.' });
      return;
    }

    const { data: attempts } = await supabase
      .from('exam_code_attempts')
      .select('id, exam_code, hall_ticket_no, hall_ticket, answers, partial_answers, code_answers, option_orders, section_timers, max_score')
      .in('exam_code', searchCodes);

    let recalculatedCount = 0;
    if (attempts && attempts.length > 0) {
      for (const att of attempts) {
        if (!hasResolvableOptionOrdersForReadRecompute(att)) {
          continue;
        }
        const evalSummary = await recomputeAttemptCountsFromSavedAnswers(
          { ...att, exam_code: String(att.exam_code || code).toUpperCase() },
          questions
        );

        const existingTb = (att as any).topic_breakdown && typeof (att as any).topic_breakdown === 'object' ? (att as any).topic_breakdown : {};
        const mergedTb: Record<string, any> = { ...evalSummary.topicBreakdown };
        for (const [k, v] of Object.entries(existingTb)) {
          if (k.startsWith('__') && !(k in mergedTb)) mergedTb[k] = v;
        }
        await supabase
          .from('exam_code_attempts')
          .update({
            score: evalSummary.score,
            max_score: evalSummary.maxScore,
            correct_count: evalSummary.correctCount,
            wrong_count: evalSummary.wrongCount,
            unanswered_count: evalSummary.unansweredCount,
            topic_breakdown: mergedTb,
            updated_at: new Date().toISOString(),
          })
          .eq('id', att.id);

        recalculatedCount++;
      }
    }

    res.json({
      success: true,
      message: `Successfully recalculated ${recalculatedCount} candidate attempt(s).`,
      recalculated_count: recalculatedCount,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: formatUserDbError(err, 'Could not recalculate results right now. Try again shortly.') });
  }
});

// Filtered Excel / CSV Results Export (College, Course, Branch/Sub-course, Section, Batch)
router.get('/results/export', requireRole('super_admin', 'admin', 'inspector', 'faculty'), async (req, res) => {
  try {
    const rawExamCode = String(req.query.examCode || '').trim().toUpperCase();
    const filterCollegeId = String(req.query.college_id || 'ALL').trim();
    const filterCourse = String(req.query.course || 'ALL').trim().toUpperCase();
    const filterBranch = String(req.query.branch || 'ALL').trim().toUpperCase();
    const filterSection = String(req.query.section || 'ALL').trim().toLowerCase().replace(/^section\s*/i, '');
    const filterBatch = String(req.query.batch || 'ALL').trim().toLowerCase();
    const filterYear = String(req.query.year || req.query.passout_year || 'ALL').trim();
    const rawFormat = String(req.query.format || 'xlsx').toLowerCase();
    const format = rawFormat === 'csv' ? 'csv' : rawFormat === 'pdf' ? 'pdf' : 'xlsx';
    const rawMode = String(req.query.mode || req.query.groupBy || 'complete_exam').toLowerCase();
    const exportMode: 'complete_exam' | 'college_wise' | 'section_wise' | 'all_structured' =
      rawMode === 'college_wise' || rawMode === 'college'
        ? 'college_wise'
        : rawMode === 'section_wise' || rawMode === 'section'
        ? 'section_wise'
        : rawMode === 'all_structured' || rawMode === 'structured'
        ? 'all_structured'
        : 'complete_exam';
    const callerRole = req.admin?.role;
    const callerSections: string[] = Array.isArray((req.admin as any)?.section_ids)
      ? (req.admin as any).section_ids.map((s: any) => String(s).toUpperCase().trim())
      : [];

    let examsQ = supabase.from('exam_codes').select('exam_code, exam_name, college_id, branch, passout_year, section_id, section_ids, total_questions, college:college_id(college_name)');
    if (filterCollegeId !== 'ALL' && /^\d+$/.test(filterCollegeId)) examsQ = examsQ.eq('college_id', filterCollegeId);
    const { data: examRows } = await examsQ;
    const examByCode = new Map((examRows || []).map((e: any) => [String(e.exam_code || '').toUpperCase(), e]));

    const { data: attempts } = await fetchAllRows(() => {
      let aq = supabase.from('exam_code_attempts').select('*').order('score', { ascending: false });
      if (rawExamCode && rawExamCode !== 'ALL') aq = aq.eq('exam_code', rawExamCode);
      return aq;
    });

    const hts = Array.from(new Set((attempts || []).map((a: any) => a.hall_ticket_no || a.hall_ticket).filter(Boolean)));
    const stuMap = new Map<string, any>();
    for (let i = 0; i < hts.length; i += 100) {
      const batchHts = hts.slice(i, i + 100);
      let stuRes: any = await supabase
        .from('students')
        .select('name, roll_number, hall_ticket, email, contact_number, college_id, college_name, course, branch_code, section, batch, year_of_passing, is_archived')
        .in('roll_number', batchHts);
      if (stuRes.error && String(stuRes.error.message || '').includes('course')) {
        stuRes = await supabase
          .from('students')
          .select('name, roll_number, hall_ticket, email, contact_number, college_id, college_name, branch_code, section, batch, year_of_passing, is_archived')
          .in('roll_number', batchHts);
      }
      for (const s of stuRes.data || []) {
        if (s.roll_number) stuMap.set(String(s.roll_number).toUpperCase(), s);
        if (s.hall_ticket) stuMap.set(String(s.hall_ticket).toUpperCase(), s);
      }
    }

    const inferCourse = (b: string) => {
      const up = b.toUpperCase();
      if (['M.TECH', 'MTECH', 'VLSI', 'EMBEDDED', 'STRUCTURAL', 'POWER', 'SE'].includes(up)) return 'M.TECH';
      if (['MBA', 'FINANCE', 'HR', 'MARKETING'].includes(up)) return 'MBA';
      return 'B.TECH';
    };

    const attemptRowsEnriched = (attempts || []).map((r: any) => {
      const ht = String(r.hall_ticket_no || r.hall_ticket || '').toUpperCase();
      const stu = stuMap.get(ht);
      const ex = examByCode.get(String(r.exam_code || '').toUpperCase());
      const branchCode = String(stu?.branch_code || ex?.branch || 'CSE').toUpperCase();
      const course = String(stu?.course || '').trim().toUpperCase() || inferCourse(branchCode);
      const sec = String(stu?.section || 'A');
      const batchVal = String(stu?.batch || (stu?.year_of_passing ? `Batch ${stu.year_of_passing}` : ''));
      const totalQ = Number(ex?.total_questions || (Number(r.correct_count || 0) + Number(r.wrong_count || 0)));
      const correct = Number(r.correct_count || 0);
      const wrong = Number(r.wrong_count || 0);
      const hasPersistedSkipped = r.unanswered_count !== null && r.unanswered_count !== undefined && Number.isFinite(Number(r.unanswered_count));
      const hasTbCountsSkipped = r.topic_breakdown?.__counts?.unanswered !== null && r.topic_breakdown?.__counts?.unanswered !== undefined && Number.isFinite(Number(r.topic_breakdown.__counts.unanswered));
      const skipped = hasPersistedSkipped
        ? Math.max(0, Number(r.unanswered_count))
        : hasTbCountsSkipped
          ? Math.max(0, Number(r.topic_breakdown.__counts.unanswered))
          : Math.max(0, totalQ - correct - wrong);
      const score = (r.score_override !== null && r.score_override !== undefined ? Number(r.score_override) : Number(r.score || 0)) + Number(r.grace_marks || 0);
      const maxScore = Number(r.max_score || 100);
      const secSource = (r.topic_breakdown?.__section_breakdown && typeof r.topic_breakdown.__section_breakdown === 'object')
        ? r.topic_breakdown.__section_breakdown
        : r.topic_breakdown;
      const tb = secSource && typeof secSource === 'object'
        ? Object.entries(secSource)
            .filter(([k]) => !k.startsWith('__'))
            .map(([k, v]: [string, any]) => `${k}:${v?.score ?? 0}/${v?.maxScore ?? 0}`)
            .join('; ')
        : '';
      return {
        exam_code: r.exam_code,
        exam_name: ex?.exam_name || r.exam_code,
        college_id: String(stu?.college_id || ex?.college_id || ''),
        college_name: stu?.college_name || ex?.college?.college_name || '',
        hall_ticket: ht,
        name: r.student_name || stu?.name || ht,
        course,
        branch: branchCode,
        section: sec,
        batch: batchVal,
        email: stu?.email || '',
        phone: stu?.contact_number || '',
        attendance: 'Attended',
        correct,
        wrong,
        skipped,
        score,
        max_score: maxScore,
        pct: maxScore > 0 ? Math.round((score / maxScore) * 100) : 0,
        time_seconds: Number(r.time_taken_seconds || 0),
        violations: Number(r.violation_count || 0),
        section_scores: tb,
        essay_rating: r.essay_rating || r.topic_breakdown?.__essay_ai?.rating || (r.essay_eval_status === 'pending' ? 'Pending evaluation' : 'N/A'),
        passout_year: String(stu?.year_of_passing || ex?.passout_year || ''),
        status: r.status || 'completed',
      };
    });

    // ADM-4: When exporting a specific exam, include targeted eligible students who did NOT attend as "Not Attended"
    if (rawExamCode && rawExamCode !== 'ALL') {
      const targetExam = examByCode.get(rawExamCode);
      if (targetExam) {
        const attendedHtSet = new Set(attemptRowsEnriched.map((row) => row.hall_ticket));
        const { data: rosterRows } = await fetchAllRows(() => {
          let sq: any = (supabase as any)
            .from('students')
            .select('name, roll_number, hall_ticket, email, contact_number, college_id, college_name, course, branch_code, section, batch, year_of_passing, is_archived');
          if (targetExam.college_id) sq = sq.eq('college_id', targetExam.college_id);
          return sq;
        });
        for (const st of rosterRows || []) {
          if (st.is_archived === true) continue;
          const ht = String(st.hall_ticket || st.roll_number || '').trim().toUpperCase();
          if (!ht || attendedHtSet.has(ht)) continue;
          if (!isStudentEligibleForExam(st, targetExam)) continue;
          const branchCode = String(st.branch_code || targetExam.branch || 'CSE').toUpperCase();
          const course = String(st.course || '').trim().toUpperCase() || inferCourse(branchCode);
          attemptRowsEnriched.push({
            exam_code: rawExamCode,
            exam_name: targetExam.exam_name || rawExamCode,
            college_id: String(st.college_id || targetExam.college_id || ''),
            college_name: st.college_name || targetExam.college?.college_name || '',
            hall_ticket: ht,
            name: st.name || ht,
            course,
            branch: branchCode,
            section: String(st.section || 'A'),
            batch: String(st.batch || (st.year_of_passing ? `Batch ${st.year_of_passing}` : '')),
            email: st.email || '',
            phone: st.contact_number || '',
            attendance: 'Not Attended',
            correct: 0,
            wrong: 0,
            skipped: Number(targetExam.total_questions || 0),
            score: 0,
            max_score: 0,
            pct: 0,
            time_seconds: 0,
            violations: 0,
            section_scores: '',
            essay_rating: 'N/A',
            passout_year: String(st.year_of_passing || targetExam.passout_year || ''),
            status: 'not_attended',
          });
        }
      }
    }

    const enriched = attemptRowsEnriched
      .filter((row) => {
        if (callerRole === 'faculty' && callerSections.length > 0) {
          const rSec = row.section.toUpperCase().trim();
          if (!callerSections.some((cs) => cs === rSec || rSec.endsWith(`-${cs}`) || cs.endsWith(`-${rSec}`))) return false;
        }
        if (filterCollegeId !== 'ALL') {
          if (/^\d+$/.test(filterCollegeId)) {
            if (row.college_id !== filterCollegeId) return false;
          } else if (row.college_name.toLowerCase() !== filterCollegeId.toLowerCase()) {
            return false;
          }
        }
        if (filterCourse !== 'ALL' && row.course !== filterCourse) return false;
        if (filterBranch !== 'ALL' && row.branch !== filterBranch) return false;
        if (filterSection !== 'all' && row.section.toLowerCase().replace(/^section\s*/i, '') !== filterSection) return false;
        if (filterBatch !== 'all' && !row.batch.toLowerCase().includes(filterBatch)) return false;
        if (filterYear !== 'ALL' && row.passout_year !== filterYear && !row.batch.includes(filterYear)) return false;
        return true;
      })
      .sort((a, b) => {
        const attDiff = (a.attendance === 'Not Attended' ? 1 : 0) - (b.attendance === 'Not Attended' ? 1 : 0);
        if (attDiff !== 0) return attDiff;
        return b.score - a.score || a.time_seconds - b.time_seconds;
      });

    if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="LogicWhileLiRE_Results_${rawExamCode || 'ALL'}.pdf"`);
      const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
      doc.pipe(res);
      doc.fontSize(16).fillColor('#0B1120').text(`LogicWhile LiRE — Official Assessment Results (${rawExamCode || 'ALL EXAMS'})`, { align: 'left' });
      doc.moveDown(0.3);
      doc.fontSize(9).fillColor('#475569').text(
        `Filters: College=${filterCollegeId} | Course=${filterCourse} | Year=${filterYear} | Section=${filterSection.toUpperCase()} | Candidates=${enriched.length} | Generated=${new Date().toISOString()}`
      );
      doc.moveDown(0.8);
      doc.fontSize(9).fillColor('#0F172A').text('Rank | Roll No | Name | Course/Branch/Sec | Attendance | Score / Max | Essay Rating (NA) | Violations | Time(s) | Status');
      doc.moveTo(36, doc.y + 2).lineTo(800, doc.y + 2).stroke('#CBD5E1');
      doc.moveDown(0.4);
      for (let i = 0; i < enriched.length; i++) {
        const row = enriched[i];
        if (doc.y > 530) doc.addPage();
        doc.fontSize(8.5).fillColor('#1E293B').text(
          `${i + 1} | ${row.hall_ticket} | ${row.name.slice(0, 22)} | ${row.course}/${row.branch}/${row.section} | ${row.attendance} | ${row.score}/${row.max_score} (${row.pct}%) | ${row.essay_rating} | ${row.violations} | ${row.time_seconds}s | ${row.status}`
        );
      }
      doc.end();
      return;
    }

    const toExportRow = (row: any, rankNum: number) => ({
      Rank: row.attendance === 'Not Attended' ? '-' : rankNum,
      'Exam Code': row.exam_code,
      'Exam Name': row.exam_name,
      College: row.college_name || 'Unassigned College',
      Course: row.course,
      'Branch / Sub-Course': row.branch,
      Section: row.section,
      'Roll Number': row.hall_ticket,
      Name: row.name,
      Attendance: row.attendance,
      Year: row.passout_year,
      Batch: row.batch,
      Email: row.email,
      Phone: row.phone,
      Correct: row.correct,
      Wrong: row.wrong,
      Skipped: row.skipped,
      Score: row.score,
      'Max Score': row.max_score,
      'Percentage (%)': row.pct,
      'Essay Rating (Marks NA)': row.essay_rating,
      'Section-Wise Breakdown': row.section_scores,
      'Time Taken (s)': row.time_seconds,
      Violations: row.violations,
      Status: row.status,
      Platform: 'LogicWhile LiRE',
    });

    const examSorted = [...enriched].sort(
      (a, b) =>
        String(a.exam_code || '').localeCompare(String(b.exam_code || '')) ||
        b.score - a.score ||
        a.time_seconds - b.time_seconds
    );
    const collegeSorted = [...enriched].sort(
      (a, b) =>
        String(a.college_name || 'Unassigned').localeCompare(String(b.college_name || 'Unassigned')) ||
        b.score - a.score ||
        a.time_seconds - b.time_seconds
    );
    const sectionSorted = [...enriched].sort(
      (a, b) =>
        String(a.college_name || 'Unassigned').localeCompare(String(b.college_name || 'Unassigned')) ||
        String(a.branch || '').localeCompare(String(b.branch || '')) ||
        String(a.section || '').localeCompare(String(b.section || '')) ||
        b.score - a.score ||
        String(a.hall_ticket || '').localeCompare(String(b.hall_ticket || ''), undefined, { numeric: true })
    );

    const examRowsOut = examSorted.map((row, i) => toExportRow(row, i + 1));
    const collegeRowsOut = collegeSorted.map((row, i) => toExportRow(row, i + 1));
    const sectionRowsOut = sectionSorted.map((row, i) => toExportRow(row, i + 1));

    const wb = XLSX.utils.book_new();
    let primaryRows = examRowsOut;
    if (exportMode === 'all_structured') {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(examRowsOut), '1_Complete_Exam_Wise');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(collegeRowsOut), '2_College_Wise');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sectionRowsOut), '3_Section_Wise');
    } else if (exportMode === 'college_wise') {
      primaryRows = collegeRowsOut;
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(collegeRowsOut), 'College_Wise_Results');
    } else if (exportMode === 'section_wise') {
      primaryRows = sectionRowsOut;
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sectionRowsOut), 'Section_Wise_Results');
    } else {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(examRowsOut), 'Complete_Exam_Results');
    }

    const modeSuffix = exportMode === 'complete_exam' ? 'ExamWise' : exportMode === 'college_wise' ? 'CollegeWise' : exportMode === 'section_wise' ? 'SectionWise' : 'Structured_All';

    if (format === 'csv') {
      const wsCsv = XLSX.utils.json_to_sheet(primaryRows);
      const csv = XLSX.utils.sheet_to_csv(wsCsv);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="LogicWhileLiRE_Results_${rawExamCode || 'ALL'}_${modeSuffix}.csv"`);
      res.send(csv);
      return;
    }

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="LogicWhileLiRE_Results_${rawExamCode || 'ALL'}_${modeSuffix}.xlsx"`);
    res.send(buf);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Results export failed' });
  }
});

// Per-Student Question-by-Question Answer Sheet (Correct vs Wrong vs Skipped)
router.get('/results/:attemptId/answer-sheet', requireRole('super_admin', 'admin', 'inspector', 'faculty'), async (req, res) => {
  try {
    const attemptId = String(req.params.attemptId || '').trim();
    const { data: attempt } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('id', attemptId)
      .maybeSingle();

    if (!attempt) {
      res.status(404).json({ success: false, error: 'Attempt not found' });
      return;
    }

    const examCode = String(attempt.exam_code || '').toUpperCase();
    const candKey = String(attempt.hall_ticket_no || attempt.hall_ticket || attempt.id || '').toUpperCase().trim();
    const { data: questions } = await supabase
      .from('questions_ec')
      .select('id, question_text, question_type, topic, section, option_a, option_b, option_c, option_d, correct_answer, marks, explanation')
      .eq('exam_code', examCode)
      .order('created_at', { ascending: true });

    const ansMap = ((attempt.answers || attempt.partial_answers || {}) as Record<string, any>);
    const codeMap = ((attempt.code_answers || {}) as Record<string, any>);

    const items = (questions || []).map((q: any, idx: number) => {
      const qt = String(q.question_type || 'mcq').toLowerCase();
      const isManual = qt === 'code' || qt === 'coding' || qt === 'essay' || qt === 'writing' || qt === 'subjective';
      const rawAns = isManual ? (codeMap[q.id] ?? ansMap[q.id]) : ansMap[q.id];
      const hasAns = rawAns !== undefined && rawAns !== null && String(rawAns).trim() !== '';

      if (isManual) {
        const isEssayQ = qt === 'essay' || qt === 'writing' || qt === 'subjective';
        return {
          index: idx + 1,
          question_id: q.id,
          question_text: q.question_text,
          question_type: qt,
          section: q.section || q.topic || 'General',
          student_answer: hasAns ? String(rawAns) : null,
          correct_answer: isEssayQ ? '5-Level Rubric Rating (Marks NA)' : 'Manual Review',
          status: hasAns ? 'manual_review' : 'skipped',
          marks_awarded: isEssayQ ? 0 : Number(attempt.subjective_grades?.[q.id]?.marks ?? 0),
          max_marks: isEssayQ ? 0 : Number(q.marks || 1),
          marks_display: isEssayQ ? 'NA' : undefined,
        };
      }

      const resolvedLetter = hasAns
        ? (resolveMasterLetterForStudentAnswer(q, rawAns, examCode, candKey) || String(rawAns).trim().toUpperCase())
        : null;
      const expectedLetter = String(q.correct_answer || 'A').trim().toUpperCase();
      const optText = (letter: string | null) => {
        if (!letter) return null;
        const map: Record<string, any> = { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d };
        return map[letter] ? `${letter}) ${map[letter]}` : letter;
      };
      const isCorrect = Boolean(resolvedLetter && resolvedLetter === expectedLetter);
      return {
        index: idx + 1,
        question_id: q.id,
        question_text: q.question_text,
        question_type: qt,
        section: q.section || q.topic || 'General',
        student_answer: hasAns ? optText(resolvedLetter) : 'Skipped',
        correct_answer: optText(expectedLetter),
        status: !hasAns ? 'skipped' : isCorrect ? 'correct' : 'wrong',
        marks_awarded: isCorrect ? Number(q.marks || 1) : 0,
        max_marks: Number(q.marks || 1),
      };
    });

    res.json({
      success: true,
      attempt: {
        id: attempt.id,
        exam_code: examCode,
        hall_ticket: candKey,
        student_name: attempt.student_name || candKey,
        score: attempt.score ?? 0,
        max_score: attempt.max_score ?? 100,
        correct_count: attempt.correct_count ?? 0,
        wrong_count: attempt.wrong_count ?? 0,
        time_taken_seconds: attempt.time_taken_seconds ?? 0,
        violation_count: attempt.violation_count ?? 0,
      },
      items,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to build answer sheet' });
  }
});

// Admin Sample Testing Data Pack (Admin-triggered only; never auto-seeded in production)
router.get('/sample-pack/status', requireRole('super_admin', 'inspector'), async (_req, res) => {
  try {
    const status = await getSamplePackStatus();
    res.json({ success: true, ...status });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to inspect sample pack status' });
  }
});

router.post('/sample-pack/load', requireRole('super_admin'), auditLog('LOAD_SAMPLE_PACK', 'sample_pack'), async (req, res) => {
  try {
    const actor = String((req.admin as any)?.name || (req.admin as any)?.email || req.admin?.role || 'super_admin');
    const result = await loadSampleDataPack(actor);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load sample data pack' });
  }
});

router.post('/sample-pack/remove', requireRole('super_admin'), auditLog('REMOVE_SAMPLE_PACK', 'sample_pack'), async (_req, res) => {
  try {
    const result = await removeSampleDataPack();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to remove sample data pack' });
  }
});

// Admin System Health-Check & Error Telemetry Endpoint
router.get('/health-telemetry', requireRole('super_admin', 'admin', 'inspector'), async (_req, res) => {
  try {
    const dbCheck = await verifyDatabaseConnectivity(6000, true);
    const recentAlerts = systemAlertAgent.getRecentAlerts(60);
    const { data: failedMails } = await supabase
      .from('email_queue')
      .select('id, recipient_email, template, error_message, status, created_at')
      .in('status', ['failed', 'bounced'])
      .order('created_at', { ascending: false })
      .limit(20);
    const mem = process.memoryUsage();
    const { emailQueue } = await import('../services/emailQueue');
    const { getAllCronStatuses } = await import('../utils/cronTelemetry');
    const { MAIL_TEMPLATE_CATALOG } = await import('../services/mailService');
    const qStats = typeof emailQueue.getStats === 'function' ? emailQueue.getStats() : null;
    const mailProviderConfigured = Boolean(
      process.env.RESEND_API_KEY || process.env.BREVO_API_KEY || process.env.SMTP_HOST
    );
    const mailProviderName = process.env.RESEND_API_KEY
      ? 'Resend API'
      : process.env.BREVO_API_KEY
      ? 'Brevo API'
      : process.env.SMTP_HOST
      ? 'SMTP'
      : 'Unconfigured';
    const driveConfigured = Boolean(
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI
    );
    const isHealthy = Boolean(dbCheck?.connected);
    res.json({
      success: true,
      status: isHealthy ? 'ok' : 'degraded',
      demo_mode: process.env.DEMO_MODE === 'true',
      template_count: Array.isArray(MAIL_TEMPLATE_CATALOG) ? MAIL_TEMPLATE_CATALOG.length : 0,
      service: 'LogicWhile LiRE Assessment Engine',
      uptime_seconds: Math.round(process.uptime()),
      memory_rss_mb: Math.round(mem.rss / (1024 * 1024)),
      heap_used_mb: Math.round(mem.heapUsed / (1024 * 1024)),
      database: dbCheck,
      mail_provider: {
        configured: mailProviderConfigured,
        provider: mailProviderName,
        from: process.env.EMAIL_FROM || `noreply@${process.env.MAIL_DOMAIN || 'logicwhilelire.com'}`,
        queue: qStats,
      },
      google_drive: {
        configured: driveConfigured,
        mode: driveConfigured ? 'OAuth Ready' : 'Local Mode',
      },
      cron_jobs: getAllCronStatuses(),
      automations: {
        lobby_cleanup_cron: 'active (every 5m)',
        auto_submit_cron: 'active (every 30s)',
        nightly_drive_backup_cron: process.env.BACKUP_CRON_SCHEDULE || '0 2 * * *',
        mail_retry_worker: 'active (exponential backoff)',
        stale_session_cleanup_cron: 'active (every 5m)',
        alert_agent: 'active',
      },
      recent_errors: recentAlerts,
      failed_emails: failedMails || [],
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, status: 'degraded', error: err?.message || 'Health telemetry failed' });
  }
});

export default router;

// ——— Public leaderboard (separate export, mounted outside /admin) ———
export { getLeaderboard };

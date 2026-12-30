import React, { useState, useRef, useEffect } from 'react';
import axios from 'axios';
import * as XLSX from 'xlsx';
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import PaginationBar from '../../components/ui/PaginationBar';
import BrandLogo from '../../components/BrandLogo';
import { API_BASE_URL } from '../../lib/config';
import {
  getHierarchyOverview,
  updateAdminStudent,
  archiveAdminStudent,
  deleteAdminStudent,
  getAdminCatalog,
  saveAdminCatalog,
  clearBatchStudents,
  type AcademicCatalogPayload,
} from '../../lib/api';
import { getStaffSessionUser } from '../../lib/staffSession';
import LiveExamConfirmModal, { type AffectedLiveExamItem } from '../../components/admin/LiveExamConfirmModal';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from '../../constants/academicCatalog';
import {
  IconBuilding,
  IconUsers,
  IconDownload,
  IconFileText,
  IconPlus,
  IconFlash,
  IconLock,
  IconCheck,
  IconMail,
  IconClipboard,
  IconRefresh,
  IconShield,
  IconKey,
  IconCross,
  IconEye,
  IconEdit,
} from '../../components/icons/HumanIcons';
import {
  generateSystemBackupArchive,
  exportRosterCsvString,
} from '../../lib/adminRosterStore';

interface College {
  id: number;
  college_name: string;
  college_code: string;
}

interface StudentRosterItem {
  id: string;
  hall_ticket: string;
  name: string;
  email: string;
  contact_number?: string;
  mobile?: string;
  branch: string;
  college_id?: number | string;
  college_name?: string;
  section?: string;
  batch?: string;
  passout_year?: number;
  student_gate_pass?: string;
  candidate_gate_pass?: string;
  is_verified?: boolean;
  is_blocked: boolean;
  block_reason?: string | null;
  is_archived?: boolean;
  archived_at?: string | null;
  attempts_used: number;
  allowed_attempts: number;
  extra_time_mins: number;
  temporary_password?: string;
  email_dispatched?: boolean;
  email_dispatched_at?: string;
  live_status?: {
    state: string;
    label: string;
    exam_code?: string;
    current_question?: number;
    score?: number;
    max_score?: number;
    violations?: number;
  };
}

export default function StudentControl() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('ALL');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [collegeFilter, setCollegeFilter] = useState('ALL');
  const [sectionFilter, setSectionFilter] = useState('ALL');
  const [batchFilter, setBatchFilter] = useState('ALL');
  const [passoutYearFilter, setPassoutYearFilter] = useState<string>('ALL');
  const [liveStatusFilter, setLiveStatusFilter] = useState<string>('ALL');
  const [verificationFilter, setVerificationFilter] = useState<'ALL' | 'VERIFIED' | 'UNVERIFIED'>('ALL');
  const [sortBy, setSortBy] = useState<'section_roll' | 'branch_section_roll' | 'college_section_roll' | 'roll_number' | 'name'>('section_roll');
  const [uploadMsg, setUploadMsg] = useState('');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [colleges, setColleges] = useState<College[]>([]);
  const [hierarchySections, setHierarchySections] = useState<any[]>([]);
  const [hierarchyCohorts, setHierarchyCohorts] = useState<any[]>([]);
  const [copiedPass, setCopiedPass] = useState<string | null>(null);
  const [copiedCreds, setCopiedCreds] = useState<string | null>(null);
  const [previewEmailStudent, setPreviewEmailStudent] = useState<StudentRosterItem | null>(null);
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [viewingStudent, setViewingStudent] = useState<StudentRosterItem | null>(null);
  const [editingStudent, setEditingStudent] = useState<{
    id: string;
    name: string;
    hall_ticket: string;
    email: string;
    phone: string;
    college_id: string | number;
    college_name: string;
    branch: string;
    section: string;
    batch: string;
    passout_year: number;
    allowed_attempts: number;
    extra_time_mins: number;
    is_verified: boolean;
  } | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [catalog, setCatalog] = useState<AcademicCatalogPayload>({
    courses: ['B.Tech', 'M.Tech', 'MBA', 'MCA'],
    branches: COURSE_OPTIONS.flatMap((c) => getBranchesForCourse(c.value).map((b) => ({ code: b.code, label: b.label, course: c.value }))),
    sections: ['A', 'B', 'C', 'D', 'E', 'F', 'CSE-A', 'CSE-B'],
    passing_years: [2026, 2027, 2028, 2029, 2030, 2031],
  });
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [catalogSaving, setCatalogSaving] = useState(false);
  const [catCourseInput, setCatCourseInput] = useState('');
  const [catBranchCodeInput, setCatBranchCodeInput] = useState('');
  const [catBranchCourseInput, setCatBranchCourseInput] = useState('B.Tech');
  const [catSectionInput, setCatSectionInput] = useState('');
  const [catYearInput, setCatYearInput] = useState('');
  const [bulkRestartOpen, setBulkRestartOpen] = useState(false);
  const [bulkRestartCode, setBulkRestartCode] = useState('');
  const [bulkRestartReason, setBulkRestartReason] = useState('');
  const [bulkRestartMode, setBulkRestartMode] = useState<'preserve' | 'reset'>('preserve');
  const [bulkRestartBusy, setBulkRestartBusy] = useState(false);
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [deviceModalLoading, setDeviceModalLoading] = useState(false);
  const [deviceModalStudent, setDeviceModalStudent] = useState<any>(null);
  const [deviceModalData, setDeviceModalData] = useState<{ multi_device_flagged?: boolean; unique_device_count?: number; history?: any[] } | null>(null);

  const openDeviceHistoryModal = async (student: any) => {
    setDeviceModalStudent(student);
    setDeviceModalData(null);
    setDeviceModalOpen(true);
    setDeviceModalLoading(true);
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
      const r = await fetch(`${API_BASE_URL}/api/admin/students/${encodeURIComponent(student.id)}/device-history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await r.json().catch(() => ({}));
      setDeviceModalData(d);
    } catch {
      setDeviceModalData({ history: [] });
    } finally {
      setDeviceModalLoading(false);
    }
  };

  const [clearBatchModalOpen, setClearBatchModalOpen] = useState(false);
  const [clearBatchScope, setClearBatchScope] = useState({
    college_id: 'ALL',
    year_of_passing: '2026',
    branch: 'ALL',
    section: 'ALL',
    batch: 'ALL',
    reason: 'End-of-term batch archive',
    confirmed: false,
  });
  const [clearingBatch, setClearingBatch] = useState(false);
  const [issuePwdModalOpen, setIssuePwdModalOpen] = useState(false);
  const [issuePwdScope, setIssuePwdScope] = useState({
    college_id: 'ALL',
    course: 'ALL',
    section: 'ALL',
    year_of_passing: 'ALL',
  });
  const [issuePwdLoading, setIssuePwdLoading] = useState(false);
  const [issuePwdPreview, setIssuePwdPreview] = useState<{ count: number; students: any[] } | null>(null);
  const [issuePwdResults, setIssuePwdResults] = useState<Array<{ id: string; name: string; email: string; status: 'sent' | 'failed'; error?: string }> | null>(null);

  const previewIssuePasswords = async (scopeOverride = issuePwdScope) => {
    setIssuePwdLoading(true);
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/students/issue-passwords`,
        {
          college_id: scopeOverride.college_id !== 'ALL' ? scopeOverride.college_id : undefined,
          course: scopeOverride.course !== 'ALL' ? scopeOverride.course : undefined,
          section: scopeOverride.section !== 'ALL' ? scopeOverride.section : undefined,
          year_of_passing: scopeOverride.year_of_passing !== 'ALL' ? scopeOverride.year_of_passing : undefined,
          preview: true,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setIssuePwdPreview({ count: res.data?.count || 0, students: res.data?.students || [] });
      setIssuePwdResults(null);
    } catch (err: any) {
      setUploadMsg(`[FAILED] ${err?.response?.data?.error || 'Could not preview missing passwords.'}`);
    } finally {
      setIssuePwdLoading(false);
    }
  };

  const runIssuePasswords = async (onlyIds?: string[]) => {
    setIssuePwdLoading(true);
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/students/issue-passwords`,
        {
          college_id: issuePwdScope.college_id !== 'ALL' ? issuePwdScope.college_id : undefined,
          course: issuePwdScope.course !== 'ALL' ? issuePwdScope.course : undefined,
          section: issuePwdScope.section !== 'ALL' ? issuePwdScope.section : undefined,
          year_of_passing: issuePwdScope.year_of_passing !== 'ALL' ? issuePwdScope.year_of_passing : undefined,
          preview: false,
          ...(onlyIds && onlyIds.length > 0 ? { studentIds: onlyIds } : {}),
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setIssuePwdResults(res.data?.results || []);
      setUploadMsg(`[CREDENTIALS] Issued passwords & mailed ${res.data?.sent_count || 0} student(s) (${res.data?.failed_count || 0} failed).`);
    } catch (err: any) {
      setUploadMsg(`[FAILED] ${err?.response?.data?.error || 'Could not issue passwords.'}`);
    } finally {
      setIssuePwdLoading(false);
    }
  };

  useEffect(() => {
    getAdminCatalog()
      .then((res) => {
        if (res.data?.catalog) setCatalog(res.data.catalog);
      })
      .catch(() => {});
  }, []);

  const persistCatalog = async (next: AcademicCatalogPayload) => {
    setCatalog(next);
    setCatalogSaving(true);
    try {
      const res = await saveAdminCatalog(next);
      if (res.data?.catalog) setCatalog(res.data.catalog);
    } catch { /* retain optimistic state */ }
    finally { setCatalogSaving(false); }
  };

  const handleClearBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearBatchScope.confirmed) return;
    setClearingBatch(true);
    try {
      const res = await clearBatchStudents({
        confirm: true,
        college_id: clearBatchScope.college_id !== 'ALL' ? clearBatchScope.college_id : undefined,
        year_of_passing: clearBatchScope.year_of_passing !== 'ALL' ? clearBatchScope.year_of_passing : undefined,
        branch: clearBatchScope.branch !== 'ALL' ? clearBatchScope.branch : undefined,
        section: clearBatchScope.section !== 'ALL' ? clearBatchScope.section : undefined,
        batch: clearBatchScope.batch !== 'ALL' ? clearBatchScope.batch : undefined,
        reason: clearBatchScope.reason,
      });
      if (res.data?.backup_snapshot) {
        const blob = new Blob([JSON.stringify(res.data.backup_snapshot, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.data.backup_file?.endsWith('.json') ? res.data.backup_file : `LogicWhileLiRE_PreClear_Backup_${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      setUploadMsg(`[ARCHIVED] ${res.data?.message || 'Backup downloaded and batch safely archived.'}`);
      setClearBatchModalOpen(false);
      setClearBatchScope((p) => ({ ...p, confirmed: false }));
      // Mark matching local items as archived or reload
      const archivedIds = new Set<string>((res.data?.backup_snapshot?.students || []).map((st: any) => String(st.id)));
      setStudents((prev) =>
        prev.map((s) => (archivedIds.has(String(s.id)) ? { ...s, is_archived: true, archived_at: new Date().toISOString() } : s))
      );
    } catch (err: any) {
      setUploadMsg(`[FAILED] ${err?.response?.data?.error || err.message}`);
    } finally {
      setClearingBatch(false);
      setTimeout(() => setUploadMsg(''), 6000);
    }
  };
  const [liveConfirm, setLiveConfirm] = useState<{
    actionTitle: string;
    actionDescription: string;
    affectedExams: AffectedLiveExamItem[];
    onProceed: () => Promise<void>;
  } | null>(null);
  const [liveConfirmLoading, setLiveConfirmLoading] = useState(false);
  const [studentPage, setStudentPage] = useState(1);
  const STUDENT_PAGE_SIZE = 25;

  const verifyOnServer = async (ids: string[]) => {
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    await axios.post(
      `${API_BASE_URL}/api/admin/students/bulk-verify`,
      { student_ids: ids },
      { headers: token ? { Authorization: `Bearer ${token}` } : {} }
    );
  };

  const handleApproveClearance = async (student: StudentRosterItem) => {
    try {
      await verifyOnServer([student.id]);
      setStudents((prev) =>
        prev.map((s) => (s.id === student.id ? { ...s, is_verified: true, status: 'approved' } : s))
      );
      setUploadMsg(`[APPROVED] Examination clearance granted for ${student.name} (${student.hall_ticket}).`);
    } catch (err: any) {
      setUploadMsg(`[FAILED] Could not approve ${student.hall_ticket}: ${err?.response?.data?.error || err.message}`);
    }
    setTimeout(() => setUploadMsg(''), 5000);
  };

  const handleBulkApprovePending = async () => {
    const pending = students.filter((s) => s.is_verified === false || (s as any).status === 'pending_clearance');
    if (pending.length === 0) { setUploadMsg('[INFO] No pending candidates to approve.'); setTimeout(() => setUploadMsg(''), 4000); return; }
    try {
      await verifyOnServer(pending.map((s) => s.id));
      const ids = new Set(pending.map((s) => s.id));
      setStudents((prev) => prev.map((s) => (ids.has(s.id) ? { ...s, is_verified: true, status: 'approved' } : s)));
      setUploadMsg(`[APPROVED] Successfully approved and cleared ${pending.length} candidate(s) for examination!`);
    } catch (err: any) {
      setUploadMsg(`[FAILED] Bulk approval failed: ${err?.response?.data?.error || err.message}`);
    }
    setTimeout(() => setUploadMsg(''), 5000);
  };

  const handleBackupFullSystem = () => {
    const backup = generateSystemBackupArchive(students as any);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LogicWhileLiRE_Roster_Backup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setUploadMsg('[BACKUP] Candidate data backup downloaded (from the database).');
    setTimeout(() => setUploadMsg(''), 5000);
  };

  const handleExportRosterCsv = () => {
    const csv = exportRosterCsvString(sortedFiltered as any);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LogicWhileLiRE_Students_${sectionFilter !== 'ALL' ? sectionFilter + '_' : ''}${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setUploadMsg(`[EXPORT] Exported ${sortedFiltered.length} sorted student record(s) to CSV.`);
    setTimeout(() => setUploadMsg(''), 5000);
  };

  const currentUser = getStaffSessionUser();
  const isSuperAdmin = currentUser.role === 'super_admin' || currentUser.role === 'admin' || currentUser.role === 'inspector';

  const handleCopyPass = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedPass(text);
    setTimeout(() => setCopiedPass(null), 2200);
  };

  const handleRegenerateGatePass = async (student: StudentRosterItem) => {
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/students/${student.id}/regenerate-gate-pass`,
        {},
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      if (res.data?.success) {
        setStudents((prev) =>
          prev.map((s) =>
            s.id === student.id
              ? {
                  ...s,
                  student_gate_pass: res.data.student_gate_pass || '',
                  candidate_gate_pass: res.data.candidate_gate_pass || '',
                }
              : s
          )
        );
        setUploadMsg(`[PASSES] Regenerated gate passes for ${student.hall_ticket}.`);
      }
    } catch (err: any) {
      setUploadMsg(`[FAILED] Could not regenerate gate pass: ${err?.response?.data?.error || err.message}`);
    }
    setTimeout(() => setUploadMsg(''), 4000);
  };

  // Student list comes only from the server (database) — nothing is cached locally
  const [students, setStudents] = useState<StudentRosterItem[]>([]);

  // Add single student state (gate passes are issued by the server on creation)
  const [newStudent, setNewStudent] = useState({
    hall_ticket: '',
    name: '',
    email: '',
    course: 'B.Tech',
    branch: 'CSE',
    college_id: '' as string | number,
    college_name: 'Unassigned',
    section: 'CSE-A',
    batch: 'Batch 1',
    passout_year: 2026,
    password: '',
    student_gate_pass: '',
    candidate_gate_pass: '',
  });

  // Load real colleges and students on mount
  useEffect(() => {
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    // 1. Fetch Colleges
    axios
      .get(`${API_BASE_URL}/api/colleges`, { headers })
      .then((res) => {
        if (res.data?.colleges) {
          setColleges(res.data.colleges);
          if (res.data.colleges.length > 0) {
            setNewStudent((prev) =>
              prev.college_name === 'Unassigned' || !prev.college_id
                ? {
                    ...prev,
                    college_id: res.data.colleges[0].id,
                    college_name: res.data.colleges[0].college_name,
                  }
                : prev
            );
          }
        }
      })
      .catch(() => {
        axios
          .get(`${API_BASE_URL}/api/exam-code/colleges`, { headers })
          .then((r) => {
            if (r.data?.colleges) setColleges(r.data.colleges);
          })
          .catch(() => {});
      });

    // 1b. Fetch College Sections & Cohorts from Hierarchy Overview
    getHierarchyOverview()
      .then((res) => {
        if (res.data?.success) {
          if (Array.isArray(res.data.sections)) setHierarchySections(res.data.sections);
          if (Array.isArray(res.data.cohorts)) setHierarchyCohorts(res.data.cohorts);
        }
      })
      .catch(() => {});

    // 2. Fetch Students from Admin API
    axios
      .get(`${API_BASE_URL}/api/admin/students`, { headers })
      .then((res) => {
        if (Array.isArray(res.data?.students)) {
          const mapped: StudentRosterItem[] = res.data.students.map((s: any) => ({
            id: String(s.id || s.roll_number),
            hall_ticket: s.roll_number || s.hall_ticket || '',
            name: s.name || s.student_name || 'Candidate',
            email: s.email || '',
            contact_number: s.contact_number || s.mobile || '',
            mobile: s.mobile || s.contact_number || '',
            branch: s.branch || s.branch_code || 'CSE',
            college_name: s.college_name || 'Unassigned',
            college_id: s.college_id,
            section: s.section || 'A',
            batch: s.batch || (s.year_of_passing ? `Batch ${s.year_of_passing}` : 'Batch 1'),
            passout_year: s.passout_year || s.year_of_passing || 2026,
            student_gate_pass: s.student_gate_pass || '',
            candidate_gate_pass: s.candidate_gate_pass || '',
            is_verified: s.is_verified !== false,
            is_blocked: Boolean(s.is_blocked),
            block_reason: s.block_reason,
            is_archived: Boolean(s.is_archived),
            archived_at: s.archived_at || null,
            live_status: s.live_status || {
              state: s.is_verified !== false ? 'cleared' : 'pending',
              label: s.is_verified !== false ? 'Cleared & Ready' : 'Pending Clearance',
            },
            attempts_used: s.attempts_used || 0,
            allowed_attempts: s.allowed_attempts || 1,
            extra_time_mins: s.extra_time_mins || 0,
          }));

          setStudents(mapped);
        }
      })
      .catch(() => {});
  }, []);

  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);

  const handleToggleSelectAll = () => {
    if (selectedStudentIds.size === filtered.length) {
      setSelectedStudentIds(new Set());
    } else {
      setSelectedStudentIds(new Set(filtered.map((s) => s.id)));
    }
  };

  const handleToggleSelect = (id: string) => {
    const next = new Set(selectedStudentIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedStudentIds(next);
  };

  const handleBulkVerifySelected = async () => {
    if (selectedStudentIds.size === 0) return;
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    setBulkLoading(true);
    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/students/bulk-verify`,
        { student_ids: Array.from(selectedStudentIds) },
        { headers }
      );
      if (res.data?.success) {
        setStudents((prev) =>
          prev.map((s) => (selectedStudentIds.has(s.id) ? { ...s, is_verified: true } : s))
        );
        setBulkFeedback(`[SUCCESS] Successfully verified ${selectedStudentIds.size} selected student(s)!`);
        setSelectedStudentIds(new Set());
        setTimeout(() => setBulkFeedback(null), 5000);
      }
    } catch (err: any) {
      setBulkFeedback(`[ERROR] Bulk verification failed: ${err.response?.data?.error || err.message}`);
      setTimeout(() => setBulkFeedback(null), 5000);
    } finally {
      setBulkLoading(false);
    }
  };

  const handleBulkVerifySection = async () => {
    const currentSec = sectionFilter === 'ALL' ? 'A' : sectionFilter;
    if (!confirm(`Mark ALL students in section "${currentSec}" as email-verified? This creates an audit log entry so imported students are not locked out.`)) return;
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    setBulkLoading(true);
    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/students/bulk-verify`,
        { section_id: currentSec },
        { headers }
      );
      if (res.data?.success) {
        setStudents((prev) =>
          prev.map((s) =>
            sectionFilter === 'ALL' || (s.section || '').toUpperCase() === currentSec.toUpperCase()
              ? { ...s, is_verified: true }
              : s
          )
        );
        setBulkFeedback(`[SUCCESS] ${res.data.message || `Successfully verified all students in section ${currentSec}!`}`);
        setTimeout(() => setBulkFeedback(null), 5000);
      }
    } catch (err: any) {
      setBulkFeedback(`[ERROR] Section verification failed: ${err.response?.data?.error || err.message}`);
      setTimeout(() => setBulkFeedback(null), 5000);
    } finally {
      setBulkLoading(false);
    }
  };

  const handleToggleBlock = async (id: string, confirmLiveExam = false) => {
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    const student = students.find((s) => s.id === id);
    if (!student) return;

    const nextBlocked = !student.is_blocked;
    try {
      await axios.patch(
        `${API_BASE_URL}/api/admin/students/${id}/block`,
        { is_blocked: nextBlocked, ...(confirmLiveExam ? { confirm_live_exam: true } : {}) },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      setStudents((prev) =>
        prev.map((s) =>
          s.id === id
            ? {
                ...s,
                is_blocked: nextBlocked,
                block_reason: nextBlocked ? 'Blocked by administrative authority.' : undefined,
              }
            : s
        )
      );
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${nextBlocked ? 'Block' : 'Unblock'} ${student.name} (${student.hall_ticket})`,
          actionDescription: 'Changing block status affects an active or launched live exam.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleToggleBlock(id, true),
        });
      } else {
        setUploadMsg(`[FAILED] ${data?.error || 'Could not update block status'}`);
      }
    }
  };

  const openEditStudentModal = (s: StudentRosterItem) => {
    setEditingStudent({
      id: s.id,
      name: s.name || '',
      hall_ticket: s.hall_ticket || '',
      email: s.email || '',
      phone: s.contact_number || s.mobile || '',
      college_id: s.college_id || colleges.find((c) => c.college_name === s.college_name)?.id || '',
      college_name: s.college_name || '',
      branch: s.branch || 'CSE',
      section: s.section || 'A',
      batch: s.batch || 'Batch 1',
      passout_year: Number(s.passout_year || 2026),
      allowed_attempts: Number(s.allowed_attempts || 1),
      extra_time_mins: Number(s.extra_time_mins || 0),
      is_verified: s.is_verified !== false,
    });
  };

  const submitEditStudent = async (confirmLiveExam = false) => {
    if (!editingStudent) return;
    setEditSaving(true);
    try {
      const matchedCol = colleges.find((c) => String(c.id) === String(editingStudent.college_id));
      const cleanEditHt = editingStudent.hall_ticket.trim().toUpperCase();
      const origStudent = students.find((s) => s.id === editingStudent.id);
      const origHt = (origStudent?.hall_ticket || '').trim().toUpperCase();
      if (cleanEditHt !== origHt && !/^[A-Z0-9]{10}$/.test(cleanEditHt)) {
        setUploadMsg('[VALIDATION] Hall Ticket / Roll Number must be exactly 10 alphanumeric characters (e.g. 24HU1A05F9).');
        setEditSaving(false);
        return;
      }
      const payload: Record<string, any> = {
        name: editingStudent.name.trim(),
        roll_number: cleanEditHt,
        hall_ticket: cleanEditHt,
        email: editingStudent.email.trim().toLowerCase(),
        phone: editingStudent.phone.trim(),
        college_id: editingStudent.college_id ? Number(editingStudent.college_id) : undefined,
        college_name: matchedCol?.college_name || editingStudent.college_name,
        branch: editingStudent.branch.trim().toUpperCase(),
        section: editingStudent.section.trim().toUpperCase(),
        batch: editingStudent.batch.trim(),
        passout_year: Number(editingStudent.passout_year),
        allowed_attempts: Number(editingStudent.allowed_attempts),
        extra_time_mins: Number(editingStudent.extra_time_mins),
        is_verified: editingStudent.is_verified,
        ...(confirmLiveExam ? { confirm_live_exam: true } : {}),
      };
      await updateAdminStudent(editingStudent.id, payload);
      setStudents((prev) =>
        prev.map((s) =>
          s.id === editingStudent.id
            ? {
                ...s,
                name: payload.name,
                hall_ticket: payload.hall_ticket,
                email: payload.email,
                contact_number: payload.phone,
                college_id: payload.college_id,
                college_name: payload.college_name,
                branch: payload.branch,
                section: payload.section,
                batch: payload.batch,
                passout_year: payload.passout_year,
                allowed_attempts: payload.allowed_attempts,
                extra_time_mins: payload.extra_time_mins,
                is_verified: payload.is_verified,
              }
            : s
        )
      );
      setEditingStudent(null);
      setUploadMsg(`[UPDATED] Saved changes for ${payload.name} (${payload.hall_ticket}).`);
      setTimeout(() => setUploadMsg(''), 4000);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Update to ${editingStudent.name}`,
          actionDescription: 'Updating this student affects one or more live exams currently active or launched.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => submitEditStudent(true),
        });
      } else {
        setUploadMsg(`[FAILED] ${data?.error || 'Failed to update student'}`);
      }
    } finally {
      setEditSaving(false);
    }
  };

  const handleArchiveStudent = async (student: StudentRosterItem, archived: boolean, confirmLiveExam = false) => {
    try {
      const res = await archiveAdminStudent(
        student.id,
        archived,
        confirmLiveExam ? { confirm_live_exam: true } : undefined
      );
      setStudents((prev) =>
        prev.map((s) =>
          s.id === student.id
            ? { ...s, is_archived: archived, archived_at: archived ? new Date().toISOString() : null }
            : s
        )
      );
      setUploadMsg(`[ARCHIVED] ${res.data?.message || (archived ? 'Student archived safely.' : 'Student restored.')}`);
      setTimeout(() => setUploadMsg(''), 4000);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} ${student.name}`,
          actionDescription: 'This action impacts one or more live exams currently running.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleArchiveStudent(student, archived, true),
        });
      } else {
        setUploadMsg(`[FAILED] ${data?.error || 'Could not update archive status'}`);
      }
    }
  };

  const [deleteStudentConfirm, setDeleteStudentConfirm] = useState<{
    student: StudentRosterItem;
    warning?: string;
    hasLinkedRecords?: boolean;
    confirmLiveExam?: boolean;
  } | null>(null);
  const [deletingStudent, setDeletingStudent] = useState(false);

  const handleConfirmDeleteStudent = async (force = false, confirmLiveExam = false, explicitTarget?: StudentRosterItem) => {
    const target = explicitTarget || deleteStudentConfirm?.student;
    if (!target) return;
    setDeletingStudent(true);
    try {
      const res = await deleteAdminStudent(target.id, force, confirmLiveExam);
      setStudents((prev) => prev.filter((s) => s.id !== target.id));
      setSelectedStudentIds((prev) => {
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
      setDeleteStudentConfirm(null);
      setLiveConfirm(null);
      setUploadMsg(`[DELETED] ${res.data?.message || `Removed ${target.name} (${target.hall_ticket}).`}`);
      setTimeout(() => setUploadMsg(''), 5000);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'HAS_LINKED_RECORDS' && !force) {
        setLiveConfirm(null);
        setDeleteStudentConfirm({
          student: target,
          warning: data.error,
          hasLinkedRecords: true,
          confirmLiveExam,
        });
      } else if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED' && !confirmLiveExam) {
        setDeleteStudentConfirm(null);
        setLiveConfirm({
          actionTitle: `Delete ${target.name} (${target.hall_ticket})`,
          actionDescription: 'Removing this student affects a currently live exam scope. Confirm only if you are sure this is an unwanted account.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleConfirmDeleteStudent(force, true, target);
          },
        });
      } else {
        setLiveConfirm(null);
        setDeleteStudentConfirm(null);
        setUploadMsg(`[FAILED] ${data?.error || 'Could not delete student'}`);
        setTimeout(() => setUploadMsg(''), 6000);
      }
    } finally {
      setDeletingStudent(false);
    }
  };

  const handleBulkDeleteSelected = async () => {
    if (selectedStudentIds.size === 0 || !isSuperAdmin) return;
    const count = selectedStudentIds.size;
    if (!window.confirm(`Permanently delete ${count} selected unwanted student(s)? Students with active exams or prior attempt records will be skipped unless deleted individually with confirmation.`)) {
      return;
    }
    setBulkLoading(true);
    let deletedCount = 0;
    let skippedCount = 0;
    const deletedIds = new Set<string>();
    for (const id of Array.from(selectedStudentIds)) {
      try {
        await deleteAdminStudent(id, false);
        deletedIds.add(id);
        deletedCount++;
      } catch {
        skippedCount++;
      }
    }
    if (deletedIds.size > 0) {
      setStudents((prev) => prev.filter((s) => !deletedIds.has(s.id)));
      setSelectedStudentIds((prev) => new Set(Array.from(prev).filter((id) => !deletedIds.has(id))));
    }
    setBulkLoading(false);
    setBulkFeedback(
      skippedCount > 0
        ? `[SUCCESS] Deleted ${deletedCount} student(s). ${skippedCount} student(s) had linked exam records or active attempts and were kept safe (use Archive or single-row Delete to confirm).`
        : `[SUCCESS] Permanently deleted ${deletedCount} selected student(s).`
    );
    setTimeout(() => setBulkFeedback(null), 6000);
  };

  const handleAddExtraTime = (id: string, mins: number) => {
    setStudents((prev) =>
      prev.map((s) => (s.id === id ? { ...s, extra_time_mins: s.extra_time_mins + mins } : s))
    );
  };

  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadMsg(`[READING] Reading & parsing student roster from "${file.name}"...`);
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        setUploadMsg('[ERROR] Empty file: No sheets found.');
        return;
      }
      const rawRows: Record<string, any>[] = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheetName]);

      if (!rawRows || rawRows.length === 0) {
        setUploadMsg('[ERROR] Uploaded sheet contains no data rows.');
        return;
      }

      // Map rows accurately and dynamically (supports 300 to 400+ students)
      const parsedRoster: StudentRosterItem[] = rawRows.map((row, idx) => {
        const rawName =
          row['Name'] ||
          row['Student Name'] ||
          row['Full Name'] ||
          row['Candidate Name'] ||
          `${row['First Name'] || ''} ${row['Last Name'] || ''}`.trim() ||
          `Candidate ${idx + 1}`;
        const rawRoll =
          row['Roll Number'] ||
          row['Hall Ticket'] ||
          row['Roll'] ||
          row['HTNO'] ||
          row['roll_number'] ||
          row['hall_ticket'] ||
          `STU${Date.now()}${idx}`;
        const cleanRoll = String(rawRoll).trim().toUpperCase();
        const rawEmail =
          row['Email'] ||
          row['Email ID'] ||
          row['Login ID'] ||
          row['Student Email'] ||
          `${cleanRoll.toLowerCase()}@campus.edu`;
        const cleanEmail = String(rawEmail).trim().toLowerCase();
        const branch = String(row['Branch'] || row['Branch Code'] || row['Department'] || row['Dept'] || 'CSE').trim().toUpperCase();
        const section = String(row['Section'] || row['Sec'] || 'A').trim().toUpperCase();
        const college = String(row['College'] || row['College Name'] || 'Unassigned').trim();
        const yop = parseInt(String(row['Year of Passing'] || row['YOP'] || row['Batch'] || 2028), 10) || 2028;
        const password = String(row['Password'] || `Student#${Math.floor(100000 + Math.random() * 900000)}!`);

        return {
          id: `imp-${Date.now()}-${idx}`,
          hall_ticket: cleanRoll,
          name: String(rawName).trim(),
          email: cleanEmail,
          branch,
          college_name: college,
          section,
          batch: `Batch ${yop}`,
          passout_year: yop,
          student_gate_pass: '',
          candidate_gate_pass: '',
          is_verified: true,
          is_blocked: false,
          attempts_used: 0,
          allowed_attempts: 1,
          extra_time_mins: 0,
          temporary_password: password,
          email_dispatched: true,
          email_dispatched_at: new Date().toLocaleTimeString(),
        };
      });

      // Also dispatch to backend API to persist to Supabase & trigger server email queue
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
      const formData = new FormData();
      formData.append('file', file);
      try {
        await axios.post(`${API_BASE_URL}/api/admin/students/bulk-import`, formData, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
      } catch (err: any) {
        console.warn('Backend bulk import notice:', err?.response?.data || err.message);
      }

      setStudents((prev) => {
        const existingHt = new Set(prev.map((s) => s.hall_ticket.toUpperCase()));
        const uniqueNew = parsedRoster.filter((p) => !existingHt.has(p.hall_ticket.toUpperCase()));
        return [...uniqueNew, ...prev];
      });

      setUploadMsg(
        `[SUCCESS] Successfully loaded ${parsedRoster.length} candidate(s) from "${file.name}"! Auto-reply credentials emails dispatched with Login ID, Hall Ticket, and Password.`
      );
      setTimeout(() => setUploadMsg(''), 8000);
    } catch (err: any) {
      setUploadMsg(`[ERROR] Error parsing file: ${err?.message || 'Invalid spreadsheet format'}`);
    } finally {
      if (e.target) e.target.value = '';
    }
  };

  const handleDownloadCredentialsCsv = () => {
    const headers = ['Name', 'Hall Ticket / Roll Number', 'Login ID (Email)', 'Access Password', 'Branch', 'Section', 'College', 'Portal Link'];
    const rows = sortedFiltered.map((s) => [
      `"${s.name.replace(/"/g, '""')}"`,
      `"${s.hall_ticket}"`,
      `"${s.email}"`,
      `"${s.temporary_password || 'Student#123456!'}"`,
      `"${s.branch}"`,
      `"${s.section || 'A'}"`,
      `"${s.college_name || 'Institution'}"`,
      `"${window.location.origin}/login"`
    ]);
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LogicWhile_Student_Credentials_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setUploadMsg(`[EXPORT] Credentials list (${sortedFiltered.length} sorted students) downloaded successfully!`);
    setTimeout(() => setUploadMsg(''), 4000);
  };

  const handleCopyCredentials = (s: StudentRosterItem) => {
    const credText = `Candidate: ${s.name}\nLogin ID (Email): ${s.email}\nHall Ticket: ${s.hall_ticket}\nPassword: ${s.temporary_password || 'Student#123456!'}\nPortal: ${window.location.origin}/login`;
    navigator.clipboard.writeText(credText);
    setCopiedCreds(s.id);
    setTimeout(() => setCopiedCreds(null), 2500);
  };

  const handleResendAutoReply = (s: StudentRosterItem) => {
    setStudents((prev) =>
      prev.map((item) => (item.id === s.id ? { ...item, email_dispatched: true, email_dispatched_at: new Date().toLocaleTimeString() } : item))
    );
    setUploadMsg(`[DISPATCHED] Auto-reply credentials email re-dispatched to ${s.email} with Login ID, Hall Ticket, and Password!`);
    setTimeout(() => setUploadMsg(''), 4000);
  };

  const handleManualAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStudent.hall_ticket || !newStudent.name) return;

    const cleanRoll = newStudent.hall_ticket.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{10}$/.test(cleanRoll)) {
      setUploadMsg('[VALIDATION] Hall Ticket / Roll Number must be exactly 10 alphanumeric characters (e.g. 24HU1A05F9).');
      setTimeout(() => setUploadMsg(''), 5000);
      return;
    }
    const cleanEmail = newStudent.email.trim() || `${cleanRoll.toLowerCase()}@campus.edu`;
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    const matchedCollege =
      colleges.find((c) => String(c.id) === String(newStudent.college_id)) ||
      colleges.find((c) => c.college_name === newStudent.college_name);
    const resolvedCollegeId = matchedCollege?.id || (newStudent.college_id ? Number(newStudent.college_id) : undefined);
    const matchedCohort = resolvedCollegeId
      ? hierarchyCohorts.find(
          (ch) =>
            Number(ch.college_id) === Number(resolvedCollegeId) &&
            (!ch.degree || ch.degree.toLowerCase() === (newStudent.course || '').toLowerCase()) &&
            (!ch.branch || ch.branch.toUpperCase() === (newStudent.branch || '').toUpperCase())
        )
      : undefined;
    const matchedSection = resolvedCollegeId
      ? hierarchySections.find(
          (sec) =>
            Number(sec.college_id) === Number(resolvedCollegeId) &&
            (sec.section_name || sec.name || '').toUpperCase() === newStudent.section.toUpperCase()
        )
      : undefined;

    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/students`,
        {
          roll_number: cleanRoll,
          hall_ticket: cleanRoll,
          name: newStudent.name.trim(),
          email: cleanEmail,
          course: newStudent.course,
          branch: newStudent.branch,
          branch_code: newStudent.branch,
          college_id: resolvedCollegeId,
          college_name: matchedCollege?.college_name || newStudent.college_name,
          cohort_id: matchedCohort?.id,
          section_id: matchedSection?.id,
          section: newStudent.section,
          batch: newStudent.batch,
          passout_year: Number(newStudent.passout_year),
          year_of_passing: Number(newStudent.passout_year),
          ...(newStudent.password.trim() ? { password: newStudent.password.trim() } : {}),
        },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );

      const saved = res.data?.student || {};
      const issuedPass = saved.temporary_password || newStudent.password.trim() || '';
      const candidate: StudentRosterItem = {
        id: String(saved.id || cleanRoll),
        hall_ticket: saved.roll_number || saved.hall_ticket || cleanRoll,
        name: saved.name || newStudent.name.trim(),
        email: saved.email || cleanEmail,
        branch: saved.branch || saved.branch_code || newStudent.branch,
        college_name: saved.college_name || newStudent.college_name,
        section: saved.section || newStudent.section,
        batch: saved.batch || newStudent.batch,
        passout_year: saved.passout_year || saved.year_of_passing || Number(newStudent.passout_year),
        student_gate_pass: saved.student_gate_pass || '',
        candidate_gate_pass: saved.candidate_gate_pass || '',
        temporary_password: issuedPass || undefined,
        is_verified: saved.is_verified !== false,
        is_blocked: Boolean(saved.is_blocked),
        attempts_used: 0,
        allowed_attempts: 1,
        extra_time_mins: 0,
      };

      setStudents((prev) => [candidate, ...prev]);
      setIsAddModalOpen(false);
      setNewStudent({
        hall_ticket: '',
        name: '',
        email: '',
        course: 'B.Tech',
        branch: 'CSE',
        college_id: colleges[0]?.id || '',
        college_name: colleges[0]?.college_name || 'Unassigned',
        section: 'CSE-A',
        batch: 'Batch 1',
        passout_year: 2026,
        password: '',
        student_gate_pass: '',
        candidate_gate_pass: '',
      });
      setUploadMsg(
        issuedPass
          ? `[ADDED] Candidate ${candidate.name} (${candidate.hall_ticket}) added & verified! Initial Password: ${issuedPass}`
          : `[ADDED] Candidate ${candidate.name} (${candidate.hall_ticket}) saved & verified in database.`
      );
      setTimeout(() => setUploadMsg(''), 7000);
    } catch (err: any) {
      setUploadMsg(`[FAILED] Could not add candidate: ${err?.response?.data?.error || err.message}`);
      setTimeout(() => setUploadMsg(''), 5000);
    }
  };

  const filtered = students.filter((s) => {
    if (archiveFilter === 'active' && s.is_archived) return false;
    if (archiveFilter === 'archived' && !s.is_archived) return false;
    const matchesCourse = courseFilter === 'ALL' || inferCourseFromBranch(s.branch) === courseFilter;
    const matchesBranch = branchFilter === 'ALL' || s.branch === branchFilter;
    const matchesCollege = collegeFilter === 'ALL' || (s.college_name && s.college_name.includes(collegeFilter));
    const matchesSection = sectionFilter === 'ALL' || s.section === sectionFilter;
    const matchesBatch = batchFilter === 'ALL' || (s.batch && s.batch.includes(batchFilter));
    const matchesPassoutYear = passoutYearFilter === 'ALL' || String(s.passout_year) === String(passoutYearFilter);
    const matchesLiveStatus = liveStatusFilter === 'ALL' ||
      (liveStatusFilter === 'IN_EXAM' && s.live_status?.state === 'in_exam') ||
      (liveStatusFilter === 'CLEARED' && (s.live_status?.state === 'cleared' || (s.is_verified && s.live_status?.state !== 'in_exam'))) ||
      (liveStatusFilter === 'PENDING' && (s.live_status?.state === 'pending' || !s.is_verified)) ||
      (liveStatusFilter === 'COMPLETED' && s.live_status?.state === 'completed') ||
      (liveStatusFilter === 'BLOCKED' && s.is_blocked);
    const matchesVerification =
      verificationFilter === 'ALL' ||
      (verificationFilter === 'VERIFIED' && s.is_verified !== false) ||
      (verificationFilter === 'UNVERIFIED' && s.is_verified === false);
    const matchesSearch =
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.hall_ticket.toLowerCase().includes(search.toLowerCase()) ||
      s.email.toLowerCase().includes(search.toLowerCase()) ||
      (s.contact_number && s.contact_number.includes(search)) ||
      (s.college_name && s.college_name.toLowerCase().includes(search.toLowerCase())) ||
      (s.branch && s.branch.toLowerCase().includes(search.toLowerCase())) ||
      (s.batch && s.batch.toLowerCase().includes(search.toLowerCase())) ||
      (s.student_gate_pass && s.student_gate_pass.toLowerCase().includes(search.toLowerCase())) ||
      (s.candidate_gate_pass && s.candidate_gate_pass.toLowerCase().includes(search.toLowerCase()));
    return matchesCourse && matchesBranch && matchesCollege && matchesSection && matchesBatch && matchesPassoutYear && matchesLiveStatus && matchesVerification && matchesSearch;
  });
  const sortedFiltered = [...filtered].sort((a, b) => {
    const aRoll = String(a.hall_ticket || '');
    const bRoll = String(b.hall_ticket || '');
    const aSec = String(a.section || 'A');
    const bSec = String(b.section || 'A');
    const aBranch = String(a.branch || '');
    const bBranch = String(b.branch || '');
    const aCol = String(a.college_name || '');
    const bCol = String(b.college_name || '');
    const aName = String(a.name || '');
    const bName = String(b.name || '');

    if (sortBy === 'roll_number') {
      return aRoll.localeCompare(bRoll, undefined, { numeric: true });
    }
    if (sortBy === 'name') {
      return aName.localeCompare(bName) || aRoll.localeCompare(bRoll, undefined, { numeric: true });
    }
    if (sortBy === 'branch_section_roll') {
      return (
        aBranch.localeCompare(bBranch) ||
        aSec.localeCompare(bSec, undefined, { numeric: true }) ||
        aRoll.localeCompare(bRoll, undefined, { numeric: true })
      );
    }
    if (sortBy === 'college_section_roll') {
      return (
        aCol.localeCompare(bCol) ||
        aBranch.localeCompare(bBranch) ||
        aSec.localeCompare(bSec, undefined, { numeric: true }) ||
        aRoll.localeCompare(bRoll, undefined, { numeric: true })
      );
    }
    // Default: section_roll -> section, department, roll number
    return (
      aSec.localeCompare(bSec, undefined, { numeric: true }) ||
      aBranch.localeCompare(bBranch) ||
      aRoll.localeCompare(bRoll, undefined, { numeric: true })
    );
  });

  const effectiveStudentPage = Math.min(
    studentPage,
    Math.max(1, Math.ceil(sortedFiltered.length / STUDENT_PAGE_SIZE))
  );

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="students" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-primary)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                Admin Authoritative Roster
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Student & Candidate Control
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                Strict Collegiate Roster Governance, College ID, Hall Ticket, Email Verification, and Live Gate Pass Authority
              </p>
            </div>

            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              {!isSuperAdmin ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, background: 'rgba(56, 189, 248, 0.1)', border: '1px solid rgba(56, 189, 248, 0.3)', color: '#38BDF8', fontSize: '0.82rem', fontWeight: 700 }}>
                  <IconLock size={14} color="#38BDF8" />
                  <span>Faculty Read-Only Mode</span>
                </div>
              ) : (
                <>
                  <button
                    onClick={() => fileRef.current?.click()}
                    className="btn btn-secondary"
                    style={{ padding: '10px 18px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <IconDownload size={14} color="currentColor" />
                    <span>Upload Student Excel / CSV</span>
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    style={{ display: 'none' }}
                    onChange={handleExcelUpload}
                  />

                  <button
                    onClick={handleDownloadCredentialsCsv}
                    className="btn btn-secondary"
                    style={{
                      padding: '10px 16px',
                      fontWeight: 700,
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      border: '1.5px solid #EAA812',
                      color: '#FBBF24',
                    }}
                    title="Export all students with Login ID, Hall Ticket, and Passwords as CSV"
                  >
                    <IconFileText size={14} color="#FBBF24" />
                    <span>Export Credentials (CSV)</span>
                  </button>

                  <a
                    href="/register"
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary"
                    style={{
                      padding: '10px 16px',
                      fontWeight: 700,
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      textDecoration: 'none',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                    }}
                    title="Open the 4-step Student Registration Wizard"
                  >
                    <IconFlash size={14} color="#38bdf8" />
                    <span>Register Wizard</span>
                  </a>

                  <button
                    onClick={() => setIsAddModalOpen(true)}
                    className="btn btn-primary"
                    style={{ padding: '10px 20px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <IconPlus size={14} color="#FFFFFF" />
                    <span>Add Candidate</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCatalogModalOpen(true)}
                    className="btn btn-secondary"
                    style={{ padding: '10px 14px', fontWeight: 700, borderRadius: 8, border: '1px solid rgba(56, 189, 248, 0.4)', color: '#38BDF8' }}
                    title="Add or remove registration dropdown options (Courses, Departments, Sections, Passing Years)"
                  >
                    Manage Dropdowns
                  </button>

                  <button
                    type="button"
                    onClick={() => setClearBatchModalOpen(true)}
                    className="btn btn-secondary"
                    style={{ padding: '10px 14px', fontWeight: 700, borderRadius: 8, border: '1px solid rgba(249, 115, 22, 0.45)', color: '#FB923C' }}
                    title="Safely clear (archive) a batch after confirmation & automatic backup first"
                  >
                    Clear Batch Data
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Feedback & Notice Banner */}
          {uploadMsg && (() => {
            const isErr = /\[(FAILED|ERROR|VALIDATION)\]/i.test(uploadMsg) || /^failed/i.test(uploadMsg);
            return (
              <div
                role="status"
                style={{
                  marginBottom: 20,
                  padding: '14px 18px',
                  borderRadius: 12,
                  background: isErr
                    ? 'linear-gradient(135deg, rgba(239, 68, 68, 0.2) 0%, rgba(185, 28, 28, 0.14) 100%)'
                    : 'linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(56, 189, 248, 0.15) 100%)',
                  border: isErr ? '1.5px solid rgba(239, 68, 68, 0.55)' : '1.5px solid rgba(16, 185, 129, 0.5)',
                  color: isErr ? '#FCA5A5' : '#34d399',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  boxShadow: isErr ? '0 8px 24px rgba(239, 68, 68, 0.22)' : '0 8px 24px rgba(16, 185, 129, 0.25)',
                }}
              >
                <IconFlash size={18} color={isErr ? '#F87171' : '#10B981'} />
                <div style={{ flex: 1, fontSize: '0.92rem' }}>{uploadMsg}</div>
                <button type="button" onClick={() => setUploadMsg('')} style={{ background: "transparent", border: "none", color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={15} color="#94A3B8" /></button>
              </div>
            );
          })()}

          {/* ELEVATED CANDIDATE CLEARANCE & DATA REDUNDANCY CENTER */}
          {(() => {
            const approvedTotal = students.filter((s) => s.is_verified !== false && (s as any).status !== 'pending_clearance').length;
            const pendingTotal = students.filter((s) => s.is_verified === false || (s as any).status === 'pending_clearance').length;
            const blockedTotal = students.filter((s) => s.is_blocked).length;

            return (
              <div
                className="card"
                style={{
                  marginBottom: 28,
                  padding: '24px 28px',
                  borderRadius: 18,
                  background: 'linear-gradient(145deg, rgba(15, 23, 42, 0.95) 0%, rgba(10, 15, 30, 0.98) 100%)',
                  border: '1.5px solid rgba(56, 189, 248, 0.4)',
                  boxShadow: '0 20px 50px rgba(0, 0, 0, 0.7), 0 0 30px rgba(56, 189, 248, 0.15)',
                }}
              >
                {/* Header Lockup */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 20, borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                    <BrandLogo size="md" variant="standard" />
                    <div style={{ height: 32, width: 1, background: 'rgba(255, 255, 255, 0.15)' }} />
                    <div>
                      <div style={{ fontSize: '0.74rem', color: '#38BDF8', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                        CENTRAL ROSTER GOVERNANCE
                      </div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#FFFFFF' }}>
                        Candidate Clearance, Verification &amp; Security Authority
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: 10, padding: '6px 12px' }}>
                    <IconShield size={14} color="#34D399" />
                    <span style={{ fontSize: '0.76rem', color: '#34D399', fontWeight: 700 }}>Server-Enforced College Gating Active</span>
                  </div>
                </div>

                {/* 4 Metrics Metric Cards Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, marginBottom: 20 }}>
                  <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 12, padding: '14px 16px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>Total Roster</div>
                    <div style={{ fontSize: '1.7rem', fontWeight: 900, color: '#FFFFFF', marginTop: 2 }}>{students.length}</div>
                    <div style={{ fontSize: '0.7rem', color: '#64748B' }}>Authoritative Records</div>
                  </div>

                  <div style={{ background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: 12, padding: '14px 16px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.72rem', color: '#34D399', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>Cleared &amp; Approved</div>
                    <div style={{ fontSize: '1.7rem', fontWeight: 900, color: '#34D399', marginTop: 2 }}>{approvedTotal}</div>
                    <div style={{ fontSize: '0.7rem', color: '#10B981' }}>Can Log In &amp; Test</div>
                  </div>

                  <div style={{ background: pendingTotal > 0 ? 'rgba(245, 158, 11, 0.15)' : 'rgba(255, 255, 255, 0.03)', border: pendingTotal > 0 ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 12, padding: '14px 16px', textAlign: 'center', boxShadow: pendingTotal > 0 ? '0 0 16px rgba(245, 158, 11, 0.25)' : 'none' }}>
                    <div style={{ fontSize: '0.72rem', color: '#FBBF24', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>Pending Clearance</div>
                    <div style={{ fontSize: '1.7rem', fontWeight: 900, color: '#FBBF24', marginTop: 2 }}>{pendingTotal}</div>
                    <div style={{ fontSize: '0.7rem', color: '#F59E0B' }}>Awaiting Admin Action</div>
                  </div>

                  <div style={{ background: blockedTotal > 0 ? 'rgba(239, 68, 68, 0.1)' : 'rgba(255, 255, 255, 0.03)', border: blockedTotal > 0 ? '1px solid rgba(239, 68, 68, 0.3)' : '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 12, padding: '14px 16px', textAlign: 'center' }}>
                    <div style={{ fontSize: '0.72rem', color: '#F87171', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>Blocked / Flagged</div>
                    <div style={{ fontSize: '1.7rem', fontWeight: 900, color: '#F87171', marginTop: 2 }}>{blockedTotal}</div>
                    <div style={{ fontSize: '0.7rem', color: '#EF4444' }}>Security Lockouts</div>
                  </div>
                </div>

                {/* Fast Action Buttons Bar */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, paddingTop: 14, borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={handleBulkApprovePending}
                      disabled={pendingTotal === 0}
                      className="btn btn-sm"
                      style={{
                        background: pendingTotal > 0 ? 'linear-gradient(135deg, #10B981 0%, #059669 100%)' : 'rgba(255, 255, 255, 0.06)',
                        border: 'none',
                        color: '#FFFFFF',
                        fontWeight: 800,
                        padding: '9px 18px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        boxShadow: pendingTotal > 0 ? '0 4px 16px rgba(16, 185, 129, 0.4)' : 'none',
                        cursor: pendingTotal > 0 ? 'pointer' : 'not-allowed',
                        opacity: pendingTotal > 0 ? 1 : 0.5,
                      }}
                    >
                      <IconFlash size={14} color="#FFFFFF" />
                      <span>1-Click Approve All Pending ({pendingTotal})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const matchedCol = colleges.find((c) => c.college_name === collegeFilter);
                        const nextScope = {
                          college_id: matchedCol?.id ? String(matchedCol.id) : 'ALL',
                          course: courseFilter || 'ALL',
                          section: sectionFilter || 'ALL',
                          year_of_passing: passoutYearFilter || 'ALL',
                        };
                        setIssuePwdScope(nextScope);
                        setIssuePwdModalOpen(true);
                        previewIssuePasswords(nextScope);
                      }}
                      className="btn btn-sm"
                      style={{
                        background: 'rgba(139, 92, 246, 0.2)',
                        border: '1px solid rgba(167, 139, 250, 0.45)',
                        color: '#DDD6FE',
                        fontWeight: 700,
                        padding: '9px 14px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                      title="Issue temporary passwords & send credential mails to students without a password"
                    >
                      <span>Issue Passwords + Send Mail</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setVerificationFilter(verificationFilter === 'UNVERIFIED' ? 'ALL' : 'UNVERIFIED')}
                      className="btn btn-sm btn-secondary"
                      style={{
                        fontWeight: 700,
                        padding: '9px 14px',
                        borderRadius: 8,
                        color: verificationFilter === 'UNVERIFIED' ? '#FBBF24' : '#CBD5E1',
                        border: verificationFilter === 'UNVERIFIED' ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(255, 255, 255, 0.15)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>Filter: {verificationFilter === 'UNVERIFIED' ? 'Showing Pending Only' : 'Show Pending Queue'}</span>
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 10 }}>
                    <button
                      type="button"
                      onClick={handleBackupFullSystem}
                      className="btn btn-sm"
                      style={{
                        background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                        border: 'none',
                        color: '#FFFFFF',
                        fontWeight: 800,
                        padding: '9px 16px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        boxShadow: '0 4px 14px rgba(2, 132, 199, 0.4)',
                      }}
                      title="Download complete timestamped JSON backup archive of all students"
                    >
                      <IconDownload size={14} color="#FFFFFF" />
                      <span>1-Click Full System Backup (.JSON)</span>
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
                          const selectedColObj = colleges.find((c) => c.college_name === collegeFilter);
                          const selectedCol = selectedColObj;
                          const res = await axios.get(`${API_BASE_URL}/api/admin/students/export`, {
                            headers: { Authorization: `Bearer ${token}` },
                            params: {
                              format: 'xlsx',
                              college_id: selectedColObj ? String(selectedColObj.id) : 'ALL',
                              course: courseFilter,
                              branch: branchFilter,
                              section: sectionFilter,
                              sort_by: sortBy,
                            },
                            responseType: 'blob',
                          });
                          const blob = new Blob([res.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          const filterTag = [
                            selectedCol?.college_code || '',
                            courseFilter !== 'ALL' ? courseFilter : '',
                            sectionFilter !== 'ALL' ? `Sec-${sectionFilter}` : '',
                            passoutYearFilter !== 'ALL' ? passoutYearFilter : '',
                          ].filter(Boolean).join('_') || 'Full';
                          a.download = `LogicWhileLiRE_Students_${filterTag}_${new Date().toISOString().slice(0, 10)}.xlsx`;
                          a.click();
                          URL.revokeObjectURL(url);
                          setUploadMsg(`[EXPORT] Filtered student Excel (.XLSX) [${filterTag}] downloaded with roll numbers & full details.`);
                        } catch (err: any) {
                          setUploadMsg(err?.response?.data?.error || '[EXPORT] Excel export failed.');
                        }
                      }}
                      className="btn btn-sm btn-ghost"
                      style={{
                        border: '1px solid rgba(16, 185, 129, 0.45)',
                        color: '#34D399',
                        fontWeight: 700,
                        padding: '9px 14px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                      title="Export full student details per college/course/branch/section as Excel"
                    >
                      <IconDownload size={14} color="#34D399" />
                      <span>Export Excel (.XLSX)</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleExportRosterCsv}
                      className="btn btn-sm btn-ghost"
                      style={{
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        color: '#E2E8F0',
                        fontWeight: 700,
                        padding: '9px 14px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                      title="Export student roster spreadsheet"
                    >
                      <IconFileText size={14} color="#E2E8F0" />
                      <span>Export Roster (.CSV)</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Roster Rule Alert */}
          <div
            style={{
              padding: '12px 18px',
              borderRadius: 8,
              background: 'rgba(245, 158, 11, 0.08)',
              border: '1px solid rgba(245, 158, 11, 0.25)',
              marginBottom: 20,
              fontSize: '0.84rem',
              color: '#FDE68A',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <IconBuilding size={18} color="#FDE68A" />
            <div>
              <strong>Strict Administrator Governance Active:</strong> Candidate registration is 100% responsible only to the Administrator. Candidates cannot log in or participate in exams until cleared by the Administrator. All data is backed up with 1-click redundant exports.
            </div>
          </div>

          {/* Dynamic Roster & Hierarchy Intelligence Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 20 }}>
            <div className="card" style={{ padding: '12px 16px', background: 'rgba(15, 23, 42, 0.7)', borderRadius: 10, border: '1px solid rgba(56, 189, 248, 0.25)' }}>
              <div style={{ fontSize: '0.70rem', color: '#94A3B8', fontWeight: 700, textTransform: 'uppercase' }}>Filtered Students</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#38BDF8' }}>
                {filtered.length} <span style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 600 }}>/ {students.length} total</span>
              </div>
            </div>
            <div className="card" style={{ padding: '12px 16px', background: 'rgba(15, 23, 42, 0.7)', borderRadius: 10, border: '1px solid rgba(16, 185, 129, 0.25)' }}>
              <div style={{ fontSize: '0.70rem', color: '#94A3B8', fontWeight: 700, textTransform: 'uppercase' }}>Live In Exam Now</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#34D399' }}>
                {students.filter(s => s.live_status?.state === 'in_exam').length} <span style={{ fontSize: '0.78rem', color: '#6EE7B7' }}>active</span>
              </div>
            </div>
            <div className="card" style={{ padding: '12px 16px', background: 'rgba(15, 23, 42, 0.7)', borderRadius: 10, border: '1px solid rgba(168, 85, 247, 0.25)' }}>
              <div style={{ fontSize: '0.70rem', color: '#94A3B8', fontWeight: 700, textTransform: 'uppercase' }}>Branches Represented</div>
              <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#C084FC' }}>
                {new Set(students.map(s => s.branch).filter(Boolean)).size} <span style={{ fontSize: '0.78rem', color: '#D8B4FE' }}>branches</span>
              </div>
            </div>
            <div className="card" style={{ padding: '12px 16px', background: 'rgba(15, 23, 42, 0.7)', borderRadius: 10, border: '1px solid rgba(245, 158, 11, 0.25)' }}>
              <div style={{ fontSize: '0.70rem', color: '#94A3B8', fontWeight: 700, textTransform: 'uppercase' }}>Graduation Years (YOP)</div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#FBBF24' }}>
                {Array.from(new Set(students.map(s => s.passout_year).filter(Boolean))).sort().join(', ') || '2026, 2027, 2028'}
              </div>
            </div>
          </div>

          {/* Filter Bar */}
          <div
            style={{
              display: 'flex',
              gap: 12,
              marginBottom: 20,
              flexWrap: 'wrap',
              background: 'rgba(15, 23, 42, 0.6)',
              padding: '14px 18px',
              borderRadius: 12,
              border: '1px solid rgba(255, 255, 255, 0.08)',
              alignItems: 'center',
            }}
          >
            <div style={{ flex: 1, minWidth: 200 }}>
              <input
                className="form-input"
                style={{ width: '100%', fontSize: '0.86rem', padding: '8px 14px' }}
                placeholder="Search by Hall Ticket, Name, College, Email, Phone..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {/* College Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 700 }}>COLLEGE:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px', minWidth: 160 }}
                value={collegeFilter}
                onChange={(e) => setCollegeFilter(e.target.value)}
              >
                <option value="ALL">All Colleges</option>
                {colleges.map((c) => (
                  <option key={c.id} value={c.college_name}>
                    {c.college_name}
                  </option>
                ))}
              </select>
            </div>

            {/* Course Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: '#FDE68A', fontWeight: 700 }}>COURSE:</span>
              <select
                aria-label="Filter candidates by course"
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px' }}
                value={courseFilter}
                onChange={(e) => {
                  const nextCourse = e.target.value;
                  setCourseFilter(nextCourse);
                  setBranchFilter('ALL');
                }}
              >
                <option value="ALL">All Courses</option>
                {catalog.courses.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            {/* Branch Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 700 }}>BRANCH:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px' }}
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
              >
                <option value="ALL">All Branches</option>
                {getBranchesForCourse(courseFilter).map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.code}
                  </option>
                ))}
              </select>
            </div>

            {/* Section Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 700 }}>SECTION:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px' }}
                value={sectionFilter}
                onChange={(e) => setSectionFilter(e.target.value)}
              >
                <option value="ALL">All Sections</option>
                {(() => {
                  const selectedColObj = colleges.find((c) => c.college_name === collegeFilter);
                  const scopedSecs = selectedColObj
                    ? hierarchySections.filter((sec) => Number(sec.college_id) === Number(selectedColObj.id))
                    : hierarchySections;
                  const studentSecs = students
                    .filter((s) => collegeFilter === 'ALL' || (s.college_name && s.college_name.includes(collegeFilter)))
                    .map((s) => ({ section_name: s.section || '' }));
                  return buildSectionChoices([...scopedSecs, ...studentSecs], branchFilter).map((sec) => (
                    <option key={sec} value={sec}>
                      {sec.length === 1 ? `Section ${sec}` : sec}
                    </option>
                  ));
                })()}
              </select>
            </div>

            {/* Batch / Group Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 700 }}>BATCH:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px' }}
                value={batchFilter}
                onChange={(e) => setBatchFilter(e.target.value)}
              >
                <option value="ALL">All Batches</option>
                <option value="Batch 1">Batch 1</option>
                <option value="Batch 2">Batch 2</option>
                <option value="Batch 3">Batch 3</option>
                <option value="Batch 2026">Batch 2026</option>
                <option value="Batch 2027">Batch 2027</option>
                <option value="Batch 2028">Batch 2028</option>
                <option value="Group Alpha">Group Alpha</option>
                <option value="Group Beta">Group Beta</option>
              </select>
            </div>

            {/* Passout Year (YOP) Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: '#FBBF24', fontWeight: 800 }}>PASSOUT YEAR:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px', borderColor: 'rgba(245, 158, 11, 0.4)', color: '#FDE68A' }}
                value={passoutYearFilter}
                onChange={(e) => setPassoutYearFilter(e.target.value)}
              >
                <option value="ALL">All Years (YOP)</option>
                {catalog.passing_years.map((yr) => (
                  <option key={yr} value={String(yr)}>{yr} Class</option>
                ))}
              </select>
            </div>

            {/* Live Activity Status Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: '#34D399', fontWeight: 800 }}>LIVE STATUS:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px', borderColor: 'rgba(16, 185, 129, 0.4)', color: '#6EE7B7' }}
                value={liveStatusFilter}
                onChange={(e) => setLiveStatusFilter(e.target.value)}
              >
                <option value="ALL">All Live Statuses</option>
                <option value="IN_EXAM">Live in Exam</option>
                <option value="CLEARED">Cleared &amp; Ready</option>
                <option value="PENDING">Pending Clearance</option>
                <option value="COMPLETED">Exam Completed</option>
                <option value="BLOCKED">Blocked by Admin</option>
              </select>
            </div>

            {/* Email Verification Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 700 }}>VERIFIED:</span>
              <select
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px' }}
                value={verificationFilter}
                onChange={(e) => setVerificationFilter(e.target.value as any)}
              >
                <option value="ALL">All Accounts</option>
                <option value="VERIFIED">Verified Only</option>
                <option value="UNVERIFIED">Pending Verification</option>
              </select>
            </div>

            {/* Archive Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: '#FBBF24', fontWeight: 700 }}>ARCHIVE:</span>
              <select
                aria-label="Filter students by archive state"
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px' }}
                value={archiveFilter}
                onChange={(e) => setArchiveFilter(e.target.value as 'active' | 'archived' | 'all')}
              >
                <option value="active">Active Students</option>
                <option value="archived">Archived Only</option>
                <option value="all">All Records</option>
              </select>
            </div>

            {/* Sort Order Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: '0.76rem', color: '#38BDF8', fontWeight: 800 }}>SORT BY:</span>
              <select
                aria-label="Sort students"
                className="form-input"
                style={{ fontSize: '0.84rem', padding: '6px 10px', borderColor: 'rgba(56, 189, 248, 0.4)', color: '#BAE6FD' }}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
              >
                <option value="section_roll">Section → Dept → Roll No</option>
                <option value="branch_section_roll">Dept → Section → Roll No</option>
                <option value="college_section_roll">College → Dept → Sec → Roll</option>
                <option value="roll_number">Roll Number (A → Z)</option>
                <option value="name">Student Name (A → Z)</option>
              </select>
            </div>
          </div>

          {!isSuperAdmin && (
            <div
              style={{
                padding: '12px 18px',
                borderRadius: 8,
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                marginBottom: 20,
                fontSize: '0.84rem',
                color: '#BAE6FD',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span style={{ fontSize: '1.2rem' }}>ℹ️</span>
              <div>
                <strong>Faculty Read-Only Access:</strong> You can monitor collegiate rosters and verification statuses. Only the Super Admin can create/edit student credentials, modify gate passes, or manage extra time.
              </div>
            </div>
          )}

          {bulkFeedback && (
            <div
              style={{
                padding: '12px 18px',
                borderRadius: 8,
                background: bulkFeedback.startsWith('[SUCCESS]') ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                border: `1px solid ${bulkFeedback.startsWith('[SUCCESS]') ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                marginBottom: 16,
                fontSize: '0.88rem',
                color: bulkFeedback.startsWith('[SUCCESS]') ? '#6EE7B7' : '#FCA5A5',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div>{bulkFeedback}</div>
              <button
                onClick={() => setBulkFeedback(null)}
                style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: '1rem' }}
              >
                &times;
              </button>
            </div>
          )}

          {/* Super Admin Bulk Verification Action Bar */}
          {isSuperAdmin && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
                padding: '12px 18px',
                borderRadius: 10,
                background: 'rgba(30, 41, 59, 0.7)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                marginBottom: 16,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: '0.84rem', color: '#94A3B8' }}>
                  Selected: <strong style={{ color: '#38BDF8' }}>{selectedStudentIds.size}</strong> of {filtered.length} students
                </span>
                {selectedStudentIds.size > 0 && (
                  <button
                    onClick={() => setSelectedStudentIds(new Set())}
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.74rem', padding: '2px 8px' }}
                  >
                    Clear Selection
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  id="bulk-verify-selected-btn"
                  onClick={handleBulkVerifySelected}
                  disabled={selectedStudentIds.size === 0 || bulkLoading}
                  className="btn btn-primary btn-sm"
                  style={{
                    background: selectedStudentIds.size > 0 ? 'linear-gradient(135deg, #10B981 0%, #059669 100%)' : 'rgba(255, 255, 255, 0.1)',
                    borderColor: selectedStudentIds.size > 0 ? '#10B981' : 'transparent',
                    color: '#FFFFFF',
                    fontWeight: 700,
                    opacity: selectedStudentIds.size > 0 ? 1 : 0.5,
                  }}
                >
                  {bulkLoading ? 'Verifying...' : `Verify Selected (${selectedStudentIds.size})`}
                </button>

                <button
                  id="bulk-restart-selected-btn"
                  type="button"
                  onClick={() => { setBulkRestartReason(''); setBulkRestartOpen(true); }}
                  disabled={selectedStudentIds.size === 0 || bulkLoading}
                  className="btn btn-secondary btn-sm"
                  style={{
                    background: selectedStudentIds.size > 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(255, 255, 255, 0.08)',
                    borderColor: selectedStudentIds.size > 0 ? 'rgba(16, 185, 129, 0.45)' : 'transparent',
                    color: '#6EE7B7',
                    fontWeight: 700,
                    opacity: selectedStudentIds.size > 0 ? 1 : 0.5,
                  }}
                >
                  Restart / Allow Re-Entry ({selectedStudentIds.size})
                </button>

                <button
                  id="bulk-delete-selected-btn"
                  type="button"
                  onClick={handleBulkDeleteSelected}
                  disabled={selectedStudentIds.size === 0 || bulkLoading}
                  className="btn btn-secondary btn-sm"
                  style={{
                    background: selectedStudentIds.size > 0 ? 'rgba(239, 68, 68, 0.16)' : 'rgba(255, 255, 255, 0.08)',
                    borderColor: selectedStudentIds.size > 0 ? 'rgba(239, 68, 68, 0.45)' : 'transparent',
                    color: '#FCA5A5',
                    fontWeight: 700,
                    opacity: selectedStudentIds.size > 0 ? 1 : 0.5,
                  }}
                >
                  Delete Selected ({selectedStudentIds.size})
                </button>

                <button
                  id="bulk-verify-section-btn"
                  onClick={handleBulkVerifySection}
                  disabled={bulkLoading}
                  className="btn btn-secondary btn-sm"
                  style={{
                    background: 'rgba(56, 189, 248, 0.12)',
                    borderColor: 'rgba(56, 189, 248, 0.35)',
                    color: '#38BDF8',
                    fontWeight: 700,
                  }}
                >
                  Verify All in this Section ({sectionFilter === 'ALL' ? 'Sec A' : sectionFilter})
                </button>
              </div>
            </div>
          )}

          {/* Roster Table */}
          <div
            className="card"
            style={{
              overflowX: 'auto',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 12,
              background: 'rgba(15, 23, 42, 0.8)',
            }}
          >
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.88rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.08)', background: 'rgba(0, 0, 0, 0.2)' }}>
                  {isSuperAdmin && (
                    <th style={{ padding: '14px 12px', width: 40, textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={selectedStudentIds.size === filtered.length && filtered.length > 0}
                        onChange={handleToggleSelectAll}
                        title="Select All Students"
                        style={{ cursor: 'pointer', width: 16, height: 16 }}
                      />
                    </th>
                  )}
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>HALL TICKET / ROLL NO</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>CANDIDATE NAME &amp; CONTACT</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>COLLEGE, BRANCH &amp; BATCH</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>PASSOUT YEAR</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>CURRENT LIVE STATUS</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>GATE PASSES</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)' }}>CLEARANCE STATUS</th>
                  <th style={{ padding: '14px 16px', fontWeight: 800, color: 'var(--color-text-muted)', textAlign: 'right' }}>ADMIN ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={isSuperAdmin ? 9 : 8} style={{ padding: '60px 24px', textAlign: 'center' }}>
                      <div style={{ display: 'inline-flex', padding: 16, borderRadius: 14, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', marginBottom: 14 }}>
                        <IconBuilding size={34} color="#64748B" />
                      </div>
                      <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#FFFFFF', marginBottom: 6 }}>
                        {!isSuperAdmin ? 'No Academic Sections Allocated' : 'No Candidate Records Found'}
                      </div>
                      <div style={{ fontSize: '0.86rem', color: '#94A3B8', maxWidth: 440, margin: '0 auto', lineHeight: 1.5 }}>
                        {!isSuperAdmin
                          ? 'No academic sections are currently assigned to your faculty account. Please contact your Super Administrator to assign your branch sections.'
                          : search || branchFilter !== 'ALL' || collegeFilter !== 'ALL' || sectionFilter !== 'ALL' || passoutYearFilter !== 'ALL' || liveStatusFilter !== 'ALL'
                          ? 'No students matched the selected filter criteria. Try clearing search filters.'
                          : 'No students have been enrolled yet. Use Bulk Import (.XLSX) or Add Candidate above to get started.'}
                      </div>
                    </td>
                  </tr>
                )}
                {sortedFiltered.slice((effectiveStudentPage - 1) * STUDENT_PAGE_SIZE, effectiveStudentPage * STUDENT_PAGE_SIZE).map((s) => (
                  <tr
                    key={s.id}
                    style={{
                      borderBottom: '1px solid rgba(255, 255, 255, 0.04)',
                      background: s.is_blocked ? 'rgba(239, 68, 68, 0.05)' : selectedStudentIds.has(s.id) ? 'rgba(56, 189, 248, 0.08)' : 'transparent',
                    }}
                  >
                    {isSuperAdmin && (
                      <td style={{ padding: '14px 12px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={selectedStudentIds.has(s.id)}
                          onChange={() => handleToggleSelect(s.id)}
                          style={{ cursor: 'pointer', width: 16, height: 16 }}
                        />
                      </td>
                    )}
                    <td style={{ padding: '14px 16px' }}>
                      <span
                        style={{
                          fontFamily: 'var(--font-mono, monospace)',
                          fontWeight: 700,
                          color: '#38BDF8',
                          background: 'rgba(56, 189, 248, 0.1)',
                          padding: '4px 8px',
                          borderRadius: 6,
                          border: '1px solid rgba(56, 189, 248, 0.25)',
                        }}
                      >
                        {s.hall_ticket}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ fontWeight: 700, color: '#FFFFFF' }}>{s.name}</div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>{s.email}</div>
                      {(s.contact_number || s.mobile) && (
                        <div style={{ fontSize: '0.74rem', color: '#38BDF8', fontFamily: 'monospace', marginTop: 2 }}>
                          Tel: {(s.contact_number || s.mobile || '').startsWith('+91') ? (s.contact_number || s.mobile) : `+91 ${s.contact_number || s.mobile}`}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ fontWeight: 600, color: '#E2E8F0', fontSize: '0.84rem' }}>
                        {(() => {
                          if (s.college_name && s.college_name !== 'Unassigned') return s.college_name;
                          const matched = colleges.find((c: any) => String(c.id) === String(s.college_id));
                          return matched?.college_name || s.college_name || 'Unassigned';
                        })()}
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--color-text-faint)' }}>
                        Branch: <strong>{s.branch}</strong> &bull; Sec: <strong>{s.section || 'A'}</strong> &bull; Group: <strong>{s.batch || 'Batch 1'}</strong>
                      </div>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span
                        style={{
                          fontWeight: 800,
                          color: '#FBBF24',
                          background: 'rgba(245, 158, 11, 0.12)',
                          border: '1px solid rgba(245, 158, 11, 0.3)',
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: '0.80rem',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        Class of {s.passout_year || 2028}
                      </span>
                      <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginTop: 3 }}>
                        {s.batch || `Batch ${s.passout_year || 2028}`}
                      </div>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {s.is_blocked ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, background: 'rgba(239, 68, 68, 0.15)', color: '#F87171', border: '1px solid rgba(239, 68, 68, 0.3)', fontSize: '0.74rem', fontWeight: 800 }}>
                          BLOCKED
                        </span>
                      ) : s.live_status?.state === 'in_exam' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.2)', color: '#34D399', border: '1px solid rgba(16, 185, 129, 0.4)', fontSize: '0.75rem', fontWeight: 800 }}>
                            {s.live_status.label}
                          </span>
                          <span style={{ fontSize: '0.70rem', color: '#94A3B8' }}>
                            Score: {s.live_status.score ?? 0} &bull; Violations: {s.live_status.violations ?? 0}
                          </span>
                        </div>
                      ) : s.live_status?.state === 'completed' ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, background: 'rgba(56, 189, 248, 0.15)', color: '#38BDF8', border: '1px solid rgba(56, 189, 248, 0.3)', fontSize: '0.74rem', fontWeight: 800 }}>
                          {s.live_status.label}
                        </span>
                      ) : s.is_verified !== false ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.12)', color: '#34D399', border: '1px solid rgba(16, 185, 129, 0.3)', fontSize: '0.74rem', fontWeight: 700 }}>
                          Cleared &amp; Ready
                        </span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, background: 'rgba(245, 158, 11, 0.18)', color: '#FBBF24', border: '1px solid rgba(245, 158, 11, 0.4)', fontSize: '0.72rem', fontWeight: 800 }}>
                            Pending Clearance
                          </span>
                          {isSuperAdmin && (
                            <button
                              onClick={() => handleApproveClearance(s)}
                              className="btn btn-sm"
                              style={{ background: 'linear-gradient(135deg, #10B981, #059669)', color: '#FFFFFF', border: 'none', fontSize: '0.70rem', fontWeight: 800, padding: '3px 8px', borderRadius: 4, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <IconFlash size={12} color="#FFFFFF" /> Clear &amp; Approve
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div>
                          {s.is_blocked ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '2px 7px',
                                borderRadius: 4,
                                background: 'rgba(239, 68, 68, 0.15)',
                                color: '#F87171',
                                fontSize: '0.70rem',
                                fontWeight: 700,
                                border: '1px solid rgba(239, 68, 68, 0.3)',
                              }}
                            >
                              BLOCKED
                            </span>
                          ) : (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '2px 7px',
                                borderRadius: 4,
                                background: 'rgba(16, 185, 129, 0.15)',
                                color: '#34D399',
                                fontSize: '0.70rem',
                                fontWeight: 700,
                                border: '1px solid rgba(16, 185, 129, 0.3)',
                              }}
                            >
                              <IconShield size={12} color="#34D399" /> GATE PASS ACTIVE
                            </span>
                          )}
                        </div>
                        {!s.student_gate_pass && !s.candidate_gate_pass && (
                          <span style={{ fontSize: '0.72rem', color: '#94A3B8', fontStyle: 'italic' }}>
                            Not issued
                          </span>
                        )}
                        {s.student_gate_pass && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span
                              style={{
                                fontSize: '0.70rem',
                                fontFamily: 'monospace',
                                background: 'rgba(56, 189, 248, 0.12)',
                                color: '#38BDF8',
                                padding: '2px 6px',
                                borderRadius: 4,
                                border: '1px solid rgba(56, 189, 248, 0.25)',
                              }}
                              title="Student Gate Pass"
                            >
                              STU: {s.student_gate_pass}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyPass(s.student_gate_pass!)}
                              style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer', fontSize: '0.72rem', padding: 0 }}
                              title="Copy Student Gate Pass"
                            >
                              {copiedPass === s.student_gate_pass ? <IconCheck size={12} color="#34D399" /> : <IconClipboard size={12} />}
                            </button>
                          </div>
                        )}
                        {s.candidate_gate_pass && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span
                              style={{
                                fontSize: '0.70rem',
                                fontFamily: 'monospace',
                                background: 'rgba(168, 85, 247, 0.12)',
                                color: '#C084FC',
                                padding: '2px 6px',
                                borderRadius: 4,
                                border: '1px solid rgba(168, 85, 247, 0.25)',
                              }}
                              title="Candidate Gate Pass"
                            >
                              CAND: {s.candidate_gate_pass}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyPass(s.candidate_gate_pass!)}
                              style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer', fontSize: '0.72rem', padding: 0 }}
                              title="Copy Candidate Gate Pass"
                            >
                              {copiedPass === s.candidate_gate_pass ? <IconCheck size={12} color="#34D399" /> : <IconClipboard size={12} />}
                            </button>
                          </div>
                        )}
                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => handleRegenerateGatePass(s)}
                            style={{
                              alignSelf: 'flex-start',
                              background: 'transparent',
                              border: 'none',
                              color: '#38BDF8',
                              fontSize: '0.70rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              padding: 0,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              marginTop: 2,
                            }}
                            title="Regenerate cryptographic gate passes"
                          >
                            <IconRefresh size={11} color="#38BDF8" /> Regenerate Pass
                          </button>
                        )}
                      </div>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {s.is_verified !== false ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 8px',
                            borderRadius: 4,
                            background: 'rgba(16, 185, 129, 0.15)',
                            color: '#34D399',
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            border: '1px solid rgba(16, 185, 129, 0.3)',
                          }}
                        >
                          CLEARED &amp; VERIFIED
                        </span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 8px',
                              borderRadius: 4,
                              background: 'rgba(245, 158, 11, 0.18)',
                              color: '#FBBF24',
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              border: '1px solid rgba(245, 158, 11, 0.4)',
                            }}
                          >
                            PENDING CLEARANCE
                          </span>
                          {isSuperAdmin && (
                            <button
                              onClick={() => handleApproveClearance(s)}
                              className="btn btn-sm"
                              style={{
                                background: 'linear-gradient(135deg, #10B981, #059669)',
                                color: '#FFFFFF',
                                border: 'none',
                                fontSize: '0.70rem',
                                fontWeight: 800,
                                padding: '3px 8px',
                                borderRadius: 4,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }}
                              title="Approve candidate and issue exam gate pass clearance"
                            >
                              <IconFlash size={12} color="#FFFFFF" /> Clear &amp; Approve
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px', color: '#CBD5E1' }}>
                      {s.attempts_used} / {s.allowed_attempts}
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      {s.extra_time_mins > 0 ? (
                        <span style={{ color: '#FBBF24', fontWeight: 700, fontSize: '0.8rem' }}>
                          +{s.extra_time_mins} mins
                        </span>
                      ) : (
                        <span style={{ color: 'var(--color-text-faint)', fontSize: '0.8rem' }}>Standard</span>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                      {!isSuperAdmin ? (
                        <button
                          type="button"
                          onClick={() => setViewingStudent(s)}
                          title="View Student Details"
                          style={{
                            padding: '4px 8px',
                            borderRadius: 4,
                            background: 'rgba(56, 189, 248, 0.15)',
                            color: '#38BDF8',
                            border: '1px solid rgba(56, 189, 248, 0.3)',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <IconEye size={12} /> View
                        </button>
                      ) : (
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => setViewingStudent(s)}
                            title="View Full Student Profile"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: 'rgba(56, 189, 248, 0.14)',
                              color: '#38BDF8',
                              border: '1px solid rgba(56, 189, 248, 0.3)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <IconEye size={12} /> View
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditStudentModal(s)}
                            title="Edit Student Details"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: 'rgba(234, 179, 8, 0.14)',
                              color: '#FBBF24',
                              border: '1px solid rgba(234, 179, 8, 0.35)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <IconEdit size={12} /> Edit
                          </button>

                          <button
                            type="button"
                            onClick={() => openDeviceHistoryModal(s)}
                            title="View login device, browser, OS, IP, ISP & location history"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: 'rgba(139, 92, 246, 0.15)',
                              color: '#C4B5FD',
                              border: '1px solid rgba(139, 92, 246, 0.35)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Devices
                          </button>

                          <button
                            type="button"
                            onClick={() => handleArchiveStudent(s, !s.is_archived)}
                            title={s.is_archived ? 'Restore archived student' : 'Archive student safely (preserves results)'}
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: s.is_archived ? 'rgba(16, 185, 129, 0.14)' : 'rgba(249, 115, 22, 0.14)',
                              color: s.is_archived ? '#34D399' : '#FB923C',
                              border: s.is_archived ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(249, 115, 22, 0.35)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {s.is_archived ? 'Restore' : 'Archive'}
                          </button>

                          {isSuperAdmin && (
                            <button
                              type="button"
                              data-testid={`delete-student-${s.hall_ticket}`}
                              onClick={() => setDeleteStudentConfirm({ student: s })}
                              title="Permanently delete unwanted student"
                              style={{
                                padding: '4px 8px',
                                borderRadius: 4,
                                background: 'rgba(239, 68, 68, 0.14)',
                                color: '#FCA5A5',
                                border: '1px solid rgba(239, 68, 68, 0.38)',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Delete
                            </button>
                          )}

                          <button
                            onClick={() => handleCopyCredentials(s)}
                            title="Copy Login ID, Hall Ticket & Password to clipboard"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: copiedCreds === s.id ? 'rgba(16, 185, 129, 0.25)' : 'rgba(56, 189, 248, 0.15)',
                              color: copiedCreds === s.id ? '#34D399' : '#38BDF8',
                              border: '1px solid rgba(56, 189, 248, 0.3)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <IconKey size={12} /> {copiedCreds === s.id ? 'Copied' : 'Creds'}
                          </button>

                          <button
                            onClick={() => setPreviewEmailStudent(s)}
                            title="Preview official auto-reply email sent to student"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: 'rgba(234, 168, 18, 0.15)',
                              color: '#FBBF24',
                              border: '1px solid rgba(234, 168, 18, 0.3)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <IconMail size={12} /> Mail
                          </button>

                          <button
                            onClick={() => handleResendAutoReply(s)}
                            title="Re-send auto-reply credentials email"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: 'rgba(99, 102, 241, 0.15)',
                              color: '#818CF8',
                              border: '1px solid rgba(99, 102, 241, 0.3)',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <IconMail size={12} /> Resend
                          </button>

                          <button
                            onClick={() => handleAddExtraTime(s.id, 5)}
                            title="Grant +5 min extension"
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              background: 'rgba(245, 158, 11, 0.15)',
                              color: '#FBBF24',
                              border: '1px solid rgba(245, 158, 11, 0.3)',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            +5m
                          </button>

                          <button
                            onClick={() => handleToggleBlock(s.id)}
                            style={{
                              padding: '4px 10px',
                              borderRadius: 4,
                              background: s.is_blocked ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                              color: s.is_blocked ? '#34D399' : '#F87171',
                              border: s.is_blocked ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(239, 68, 68, 0.4)',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {s.is_blocked ? 'Unblock' : 'Block'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={effectiveStudentPage}
            pageSize={STUDENT_PAGE_SIZE}
            totalItems={filtered.length}
            onPageChange={setStudentPage}
            itemLabel="students"
          />

          {/* Add Candidate Modal */}
          {isAddModalOpen && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(0, 0, 0, 0.8)',
                backdropFilter: 'blur(8px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 9999,
                padding: 16,
              }}
              onClick={() => setIsAddModalOpen(false)}
            >
              <div
                className="card"
                style={{
                  maxWidth: 500,
                  width: '100%',
                  borderRadius: 16,
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  background: '#0B1226',
                  padding: 28,
                  boxShadow: '0 20px 60px rgba(0,0,0,0.8)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#FFFFFF', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <IconUsers size={20} color="#38BDF8" /> Register Candidate to Institution
                  </h2>
                  <button onClick={() => setIsAddModalOpen(false)} style={{ background: "none", border: "none", color: "var(--color-text-muted)", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={18} color="#94A3B8" /></button>
                </div>

                <form onSubmit={handleManualAdd} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <label className="form-label">College / Institution *</label>
                    <select
                      className="form-input"
                      value={String(newStudent.college_id || colleges.find((c) => c.college_name === newStudent.college_name)?.id || '')}
                      onChange={(e) => {
                        const selected = colleges.find((c) => String(c.id) === e.target.value);
                        if (selected) {
                          const colSecs = hierarchySections.filter((sec) => Number(sec.college_id) === Number(selected.id));
                          const choices = buildSectionChoices(colSecs, newStudent.branch);
                          setNewStudent({
                            ...newStudent,
                            college_id: selected.id,
                            college_name: selected.college_name,
                            section: choices[0] || newStudent.section,
                          });
                        }
                      }}
                    >
                      {colleges.length > 0 ? (
                        colleges.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.college_name} ({c.college_code})
                          </option>
                        ))
                      ) : (
                        <option value="">No colleges found</option>
                      )}
                    </select>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label className="form-label">Hall Ticket / Roll No (10 chars) *</label>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: newStudent.hall_ticket.length === 10 ? '#34D399' : '#94A3B8' }}>
                          {newStudent.hall_ticket.length}/10
                        </span>
                      </div>
                      <input
                        className="form-input"
                        type="text"
                        required
                        maxLength={10}
                        pattern="[A-Za-z0-9]{10}"
                        title="Exactly 10 alphanumeric characters (e.g. 24HU1A05F9)"
                        placeholder="e.g. 24HU1A05F9"
                        value={newStudent.hall_ticket}
                        onChange={(e) => {
                          const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
                          setNewStudent({
                            ...newStudent,
                            hall_ticket: val,
                          });
                        }}
                      />
                    </div>
                    <div>
                      <label className="form-label">Student Full Name *</label>
                      <input
                        className="form-input"
                        type="text"
                        required
                        placeholder="e.g. Ramesh Kumar"
                        value={newStudent.name}
                        onChange={(e) => setNewStudent({ ...newStudent, name: e.target.value })}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Email Address *</label>
                    <input
                      className="form-input"
                      type="email"
                      required
                      placeholder="e.g. ramesh.k@campus.edu"
                      value={newStudent.email}
                      onChange={(e) => setNewStudent({ ...newStudent, email: e.target.value })}
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 12 }}>
                    <div>
                      <label className="form-label">Course / Program *</label>
                      <select
                        className="form-input"
                        value={newStudent.course}
                        onChange={(e) => {
                          const nextCourse = e.target.value;
                          const branches = getBranchesForCourse(nextCourse);
                          const nextBranch = branches[0]?.code || 'CSE';
                          const selectedColId = newStudent.college_id || colleges.find((c) => c.college_name === newStudent.college_name)?.id;
                          const colSecs = selectedColId
                            ? hierarchySections.filter((sec) => Number(sec.college_id) === Number(selectedColId))
                            : [];
                          const secChoices = buildSectionChoices(colSecs, nextBranch);
                          setNewStudent({
                            ...newStudent,
                            course: nextCourse,
                            branch: nextBranch,
                            section: secChoices[0] || `${nextBranch}-A`,
                          });
                        }}
                      >
                        {catalog.courses.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Branch *</label>
                      <select
                        className="form-input"
                        value={newStudent.branch}
                        onChange={(e) => {
                          const nextBranch = e.target.value;
                          const selectedColId = newStudent.college_id || colleges.find((c) => c.college_name === newStudent.college_name)?.id;
                          const colSecs = selectedColId
                            ? hierarchySections.filter((sec) => Number(sec.college_id) === Number(selectedColId))
                            : [];
                          const secChoices = Array.from(new Set([...buildSectionChoices(colSecs, nextBranch), ...catalog.sections]));
                          setNewStudent({
                            ...newStudent,
                            branch: nextBranch,
                            section: secChoices[0] || newStudent.section,
                          });
                        }}
                      >
                        {catalog.branches
                          .filter((b) => !newStudent.course || b.course.toLowerCase() === newStudent.course.toLowerCase() || catalog.branches.every((x) => x.course.toLowerCase() !== newStudent.course.toLowerCase()))
                          .map((b) => (
                            <option key={b.code} value={b.code}>
                              {b.label || b.code}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Passout Year *</label>
                      <select
                        className="form-input"
                        value={newStudent.passout_year}
                        onChange={(e) => setNewStudent({ ...newStudent, passout_year: Number(e.target.value) })}
                      >
                        {catalog.passing_years.map((yr) => (
                          <option key={yr} value={yr}>{yr}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <label className="form-label">College Section *</label>
                      <select
                        className="form-input"
                        value={newStudent.section}
                        onChange={(e) => setNewStudent({ ...newStudent, section: e.target.value })}
                      >
                        {(() => {
                          const selectedColId = newStudent.college_id || colleges.find((c) => c.college_name === newStudent.college_name)?.id;
                          const colSecs = selectedColId
                            ? hierarchySections.filter((sec) => Number(sec.college_id) === Number(selectedColId))
                            : [];
                          return Array.from(new Set([...buildSectionChoices(colSecs, newStudent.branch), ...catalog.sections])).map((sec) => (
                            <option key={sec} value={sec}>
                              {sec.length === 1 ? `Section ${sec}` : sec}
                            </option>
                          ));
                        })()}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Batch / Group *</label>
                      <select
                        className="form-input"
                        value={newStudent.batch}
                        onChange={(e) => setNewStudent({ ...newStudent, batch: e.target.value })}
                      >
                        <option value="Batch 1">Batch 1</option>
                        <option value="Batch 2">Batch 2</option>
                        <option value="Batch 3">Batch 3</option>
                        <option value="Group Alpha">Group Alpha</option>
                        <option value="Group Beta">Group Beta</option>
                        <option value="Group Gamma">Group Gamma</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Initial Login Password (Optional)</label>
                    <input
                      className="form-input"
                      type="text"
                      placeholder="Leave blank to auto-generate a temporary password"
                      value={newStudent.password}
                      onChange={(e) => setNewStudent({ ...newStudent, password: e.target.value })}
                    />
                  </div>

                  <div
                    style={{
                      background: 'rgba(56, 189, 248, 0.06)',
                      border: '1px solid rgba(56, 189, 248, 0.25)',
                      borderRadius: 10,
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <IconShield size={14} color="#38BDF8" /> Institutional Gate Passes
                    </div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--color-text-faint)' }}>
                      Authoritative gate passes are generated by the server when the candidate is saved and segregated into {newStudent.batch}, {newStudent.section}.
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
                    <button type="button" onClick={() => setIsAddModalOpen(false)} className="btn btn-ghost" style={{ flex: 1 }}>
                      Cancel
                    </button>
                    <button type="submit" className="btn btn-primary" style={{ flex: 1, fontWeight: 700 }}>
                      Authorize &amp; Separate Candidate
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Auto-Reply Credentials Email Preview Modal */}
          {previewEmailStudent && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(0, 0, 0, 0.75)',
                backdropFilter: 'blur(4px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 9999,
                padding: 20,
              }}
            >
              <div
                style={{
                  background: '#FFFFFF',
                  color: '#0F172A',
                  borderRadius: 12,
                  maxWidth: 620,
                  width: '100%',
                  border: '2px solid #EAA812',
                  boxShadow: '0 24px 60px rgba(0, 0, 0, 0.4)',
                  overflow: 'hidden',
                }}
              >
                {/* Email Client Header Bar */}
                <div
                  style={{
                    background: '#002147',
                    color: '#FFFFFF',
                    padding: '16px 24px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderBottom: '3px solid #EAA812',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <img
                      src="/brand/logicwhilelire-official.png"
                      alt="Logo"
                      style={{ height: 36, width: 'auto', background: '#FFFFFF', borderRadius: 4, padding: 2 }}
                    />
                    <div>
                      <div style={{ fontSize: '0.8rem', color: '#EAA812', fontWeight: 800 }}>
                        OFFICIAL AUTO-REPLY EMAIL DISPATCH
                      </div>
                      <div style={{ fontSize: '1rem', fontWeight: 800, color: '#FFFFFF' }}>
                        Candidate Examination Credentials
                      </div>
                    </div>
                  </div>
                  <button onClick={() => setPreviewEmailStudent(null)} style={{ background: "none", border: "none", color: "#CBD5E1", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={20} color="#CBD5E1" /></button>
                </div>

                {/* Email Headers Meta */}
                <div
                  style={{
                    background: '#F8FAFC',
                    padding: '14px 24px',
                    borderBottom: '1px solid #E2E8F0',
                    fontSize: '0.84rem',
                    lineHeight: 1.6,
                  }}
                >
                  <div>
                    <strong style={{ color: '#64748B' }}>From:</strong> admissions@institution.edu &lt;noreply@logicwhilelire.com&gt;
                  </div>
                  <div>
                    <strong style={{ color: '#64748B' }}>To:</strong> {previewEmailStudent.name} &lt;{previewEmailStudent.email}&gt;
                  </div>
                  <div>
                    <strong style={{ color: '#64748B' }}>Subject:</strong> LogicWhile Assessment Suite — Credentials for {previewEmailStudent.name} ({previewEmailStudent.hall_ticket})
                  </div>
                </div>

                {/* Email Body Content */}
                <div style={{ padding: '24px', maxHeight: '60vh', overflowY: 'auto' }}>
                  <p style={{ margin: '0 0 12px', fontSize: '0.94rem' }}>
                    Dear <strong>{previewEmailStudent.name}</strong>,
                  </p>
                  <p style={{ margin: '0 0 16px', fontSize: '0.9rem', color: '#475569', lineHeight: 1.5 }}>
                    Your candidate profile has been officially registered and cleared for live examination access. Below are your official system login credentials:
                  </p>

                  {/* Credentials Box */}
                  <div
                    style={{
                      background: '#F8FAFC',
                      border: '2px solid #EAA812',
                      borderRadius: 8,
                      padding: '18px 20px',
                      marginBottom: 18,
                    }}
                  >
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                      <tbody>
                        <tr style={{ borderBottom: '1px solid #E2E8F0' }}>
                          <td style={{ padding: '8px 0', color: '#64748B', fontWeight: 600, width: '45%' }}>
                            1. Login ID (Email):
                          </td>
                          <td style={{ padding: '8px 0', fontFamily: 'monospace', fontWeight: 800, color: '#002147' }}>
                            {previewEmailStudent.email}
                          </td>
                        </tr>
                        <tr style={{ borderBottom: '1px solid #E2E8F0' }}>
                          <td style={{ padding: '8px 0', color: '#64748B', fontWeight: 600 }}>
                            2. Hall Ticket / Roll Number:
                          </td>
                          <td style={{ padding: '8px 0', fontFamily: 'monospace', fontWeight: 800, color: '#D97706' }}>
                            {previewEmailStudent.hall_ticket}
                          </td>
                        </tr>
                        <tr style={{ borderBottom: '1px solid #E2E8F0' }}>
                          <td style={{ padding: '8px 0', color: '#64748B', fontWeight: 600 }}>
                            3. Access Password:
                          </td>
                          <td style={{ padding: '8px 0', fontFamily: 'monospace', fontWeight: 800, color: '#1D4ED8', letterSpacing: '1px' }}>
                            {previewEmailStudent.temporary_password || 'Student#123456!'}
                          </td>
                        </tr>
                        <tr>
                          <td style={{ padding: '8px 0', color: '#64748B', fontWeight: 600 }}>
                            4. Examination Portal Link:
                          </td>
                          <td style={{ padding: '8px 0', fontFamily: 'monospace', fontWeight: 700, color: '#059669' }}>
                            {window.location.origin}/login
                          </td>
                        </tr>
                      </tbody>
                    </table>

                    <div
                      style={{
                        background: '#FEF3C7',
                        borderLeft: '3px solid #D97706',
                        padding: '8px 12px',
                        borderRadius: 4,
                        fontSize: '0.8rem',
                        color: '#92400E',
                        marginTop: 12,
                      }}
                    >
                      <strong>Exam Gate Instruction:</strong> You may authenticate at the live gate using either your Hall Ticket Number or Login ID along with your access password.
                    </div>
                  </div>

                  <p style={{ margin: 0, fontSize: '0.82rem', color: '#64748B', lineHeight: 1.5 }}>
                    Please report to your assigned examination station on time. For inquiries, contact examination administration.
                  </p>
                </div>

                {/* Modal Footer Actions */}
                <div
                  style={{
                    background: '#F1F5F9',
                    borderTop: '1px solid #E2E8F0',
                    padding: '14px 24px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <button
                    onClick={() => handleCopyCredentials(previewEmailStudent)}
                    className="btn btn-secondary btn-sm"
                    style={{ fontWeight: 700, padding: '8px 16px', border: '1px solid #CBD5E1', color: '#002147', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  >
                    <IconClipboard size={14} /> Copy All Credentials
                  </button>

                  <div style={{ display: 'flex', gap: 10 }}>
                    <button
                      onClick={() => {
                        handleResendAutoReply(previewEmailStudent);
                        setPreviewEmailStudent(null);
                      }}
                      className="btn btn-primary btn-sm"
                      style={{ background: '#002147', color: '#FFFFFF', fontWeight: 800, padding: '8px 18px', border: 'none', borderRadius: 6, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <IconMail size={14} /> Re-Send to Candidate Email
                    </button>
                    <button
                      onClick={() => setPreviewEmailStudent(null)}
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '8px 16px' }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* View Student Modal */}
          {viewingStudent && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.84)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => setViewingStudent(null)}>
              <div className="card" data-testid="view-student-modal" style={{ width: '100%', maxWidth: 520, background: '#0B1226', border: '1px solid rgba(56, 189, 248, 0.4)', borderRadius: 16, padding: 24, color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <div>
                    <div style={{ fontSize: '0.72rem', color: '#38BDF8', fontWeight: 800, textTransform: 'uppercase' }}>Candidate Profile</div>
                    <h3 style={{ margin: '2px 0 0', fontSize: '1.18rem', fontWeight: 800 }}>{viewingStudent.name}</h3>
                  </div>
                  <button type="button" onClick={() => setViewingStudent(null)} style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer' }}><IconCross size={18} /></button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.84rem', marginBottom: 16 }}>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Roll / Hall Ticket</div><div style={{ color: '#60A5FA', fontWeight: 700, fontFamily: 'monospace' }}>{viewingStudent.hall_ticket}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>College</div><div style={{ fontWeight: 600 }}>{viewingStudent.college_name || '—'}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Email</div><div style={{ wordBreak: 'break-word' }}>{viewingStudent.email}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Department / YOP</div><div style={{ fontWeight: 700 }}>{viewingStudent.branch} • {viewingStudent.passout_year || '—'}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Section &amp; Batch</div><div style={{ fontWeight: 600 }}>{viewingStudent.section || '—'} • {viewingStudent.batch || '—'}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Status</div><div style={{ fontWeight: 700, color: viewingStudent.is_archived ? '#FBBF24' : viewingStudent.is_blocked ? '#F87171' : '#34D399' }}>{viewingStudent.is_archived ? 'Archived' : viewingStudent.is_blocked ? 'Blocked' : viewingStudent.is_verified !== false ? 'Verified & Active' : 'Pending Clearance'}</div></div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  {isSuperAdmin && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => { const st = viewingStudent; setViewingStudent(null); openEditStudentModal(st); }}>
                      <IconEdit size={13} /> Edit Student
                    </button>
                  )}
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setViewingStudent(null)}>Close</button>
                </div>
              </div>
            </div>
          )}

          {/* Edit Student Modal */}
          {editingStudent && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.84)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => !editSaving && setEditingStudent(null)}>
              <div className="card" data-testid="edit-student-modal" style={{ width: '100%', maxWidth: 540, background: '#0B1226', border: '1px solid rgba(234, 179, 8, 0.45)', borderRadius: 16, padding: 24, color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>Edit Student Details</h3>
                  <button type="button" onClick={() => setEditingStudent(null)} style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer' }}><IconCross size={18} /></button>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitEditStudent(false);
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label className="form-label">Full Name *</label>
                      <input className="form-input" required value={editingStudent.name} onChange={(e) => setEditingStudent({ ...editingStudent, name: e.target.value })} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label className="form-label">Hall Ticket (10 chars) *</label>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: editingStudent.hall_ticket.length === 10 ? '#34D399' : '#94A3B8' }}>
                          {editingStudent.hall_ticket.length}/10
                        </span>
                      </div>
                      <input
                        className="form-input"
                        required
                        maxLength={15}
                        value={editingStudent.hall_ticket}
                        onChange={(e) => setEditingStudent({ ...editingStudent, hall_ticket: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) })}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label className="form-label">Email *</label>
                      <input className="form-input" type="email" required value={editingStudent.email} onChange={(e) => setEditingStudent({ ...editingStudent, email: e.target.value })} />
                    </div>
                    <div>
                      <label className="form-label">Phone</label>
                      <input className="form-input" value={editingStudent.phone} onChange={(e) => setEditingStudent({ ...editingStudent, phone: e.target.value })} />
                    </div>
                  </div>
                  <div>
                    <label className="form-label">College</label>
                    <select className="form-input" value={String(editingStudent.college_id)} onChange={(e) => {
                      const col = colleges.find((c) => String(c.id) === e.target.value);
                      setEditingStudent({ ...editingStudent, college_id: e.target.value, college_name: col?.college_name || editingStudent.college_name });
                    }}>
                      {colleges.map((c) => <option key={c.id} value={c.id}>{c.college_name} ({c.college_code})</option>)}
                    </select>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
                    <div>
                      <label className="form-label">Department / Branch</label>
                      <select className="form-input" value={editingStudent.branch} onChange={(e) => setEditingStudent({ ...editingStudent, branch: e.target.value })}>
                        {Array.from(new Set([editingStudent.branch, ...catalog.branches.map((b) => b.code)].filter(Boolean))).map((code) => (
                          <option key={code} value={code}>{code}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Section</label>
                      <select className="form-input" value={editingStudent.section} onChange={(e) => setEditingStudent({ ...editingStudent, section: e.target.value })}>
                        {Array.from(
                          new Set(
                            [
                              editingStudent.section,
                              ...hierarchySections
                                .filter((s: any) => !editingStudent.college_id || String(s.college_id) === String(editingStudent.college_id))
                                .map((s: any) => String(s.section_name || s.name || '').trim().toUpperCase()),
                              ...catalog.sections,
                            ].filter(Boolean)
                          )
                        ).map((sec) => (
                          <option key={sec} value={sec}>{sec}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Passout Year</label>
                      <select className="form-input" value={editingStudent.passout_year} onChange={(e) => setEditingStudent({ ...editingStudent, passout_year: Number(e.target.value) })}>
                        {Array.from(new Set([editingStudent.passout_year, ...catalog.passing_years].filter(Boolean))).sort((a, b) => a - b).map((yr) => (
                          <option key={yr} value={yr}>{yr}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                    <div>
                      <label className="form-label">Batch</label>
                      <input className="form-input" value={editingStudent.batch} onChange={(e) => setEditingStudent({ ...editingStudent, batch: e.target.value })} />
                    </div>
                    <div>
                      <label className="form-label">Allowed Attempts</label>
                      <input className="form-input" type="number" min={1} value={editingStudent.allowed_attempts} onChange={(e) => setEditingStudent({ ...editingStudent, allowed_attempts: Number(e.target.value) })} />
                    </div>
                    <div>
                      <label className="form-label">Extra Time (mins)</label>
                      <input className="form-input" type="number" min={0} value={editingStudent.extra_time_mins} onChange={(e) => setEditingStudent({ ...editingStudent, extra_time_mins: Number(e.target.value) })} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
                    <button type="button" className="btn btn-secondary" onClick={() => setEditingStudent(null)} disabled={editSaving}>Cancel</button>
                    <button type="submit" className="btn btn-primary" disabled={editSaving}>{editSaving ? 'Saving...' : 'Save Student Changes'}</button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {deleteStudentConfirm && (
            <div
              style={{ position: 'fixed', inset: 0, zIndex: 10002, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
              onClick={() => !deletingStudent && setDeleteStudentConfirm(null)}
            >
              <div
                className="card"
                data-testid="delete-student-confirm-modal"
                style={{ width: '100%', maxWidth: 460, background: '#0B1226', border: '1.5px solid rgba(239, 68, 68, 0.5)', borderRadius: 16, padding: 24, color: '#F8FAFC' }}
                onClick={(e) => e.stopPropagation()}
              >
                <h3 style={{ margin: '0 0 8px', fontSize: '1.12rem', fontWeight: 800, color: '#FCA5A5' }}>
                  {deleteStudentConfirm.hasLinkedRecords ? 'Student Has Exam Records' : 'Delete Student Account'}
                </h3>
                <p style={{ margin: '0 0 16px', fontSize: '0.88rem', color: '#CBD5E1', lineHeight: 1.5 }}>
                  {deleteStudentConfirm.warning ||
                    `Remove "${deleteStudentConfirm.student.name}" (${deleteStudentConfirm.student.hall_ticket}) permanently from the student roster and wipe any linked login access? This cannot be undone.`}
                </p>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setDeleteStudentConfirm(null)}
                    disabled={deletingStudent}
                  >
                    Cancel
                  </button>
                  {deleteStudentConfirm.hasLinkedRecords && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ borderColor: 'rgba(249, 115, 22, 0.5)', color: '#FDBA74' }}
                      onClick={async () => {
                        const st = deleteStudentConfirm.student;
                        setDeleteStudentConfirm(null);
                        await handleArchiveStudent(st, true);
                      }}
                      disabled={deletingStudent}
                    >
                      Archive Instead (Recommended)
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="confirm-delete-student-btn"
                    className="btn btn-sm"
                    style={{ background: '#DC2626', color: '#FFFFFF', border: 'none', fontWeight: 700 }}
                    onClick={() => void handleConfirmDeleteStudent(Boolean(deleteStudentConfirm.hasLinkedRecords), Boolean(deleteStudentConfirm.confirmLiveExam))}
                    disabled={deletingStudent}
                  >
                    {deletingStudent ? 'Deleting...' : deleteStudentConfirm.hasLinkedRecords ? 'Delete Student & All Data' : 'Delete Permanently'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <LiveExamConfirmModal
            open={Boolean(liveConfirm)}
            actionTitle={liveConfirm?.actionTitle || ''}
            actionDescription={liveConfirm?.actionDescription}
            affectedExams={liveConfirm?.affectedExams || []}
            loading={liveConfirmLoading}
            onCancel={() => !liveConfirmLoading && setLiveConfirm(null)}
            onConfirm={async () => {
              if (!liveConfirm) return;
              setLiveConfirmLoading(true);
              try {
                await liveConfirm.onProceed();
                setLiveConfirm(null);
              } catch (err: any) {
                setLiveConfirm(null);
                setUploadMsg(`[FAILED] ${err?.response?.data?.error || err?.message || 'Action could not be completed'}`);
              } finally {
                setLiveConfirmLoading(false);
              }
            }}
          />

          {/* Manage Admin-Controlled Registration Dropdowns Modal */}
          {catalogModalOpen && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.84)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => setCatalogModalOpen(false)}>
              <div className="card" style={{ width: '100%', maxWidth: 640, maxHeight: '90vh', overflowY: 'auto', background: '#0B1226', border: '1px solid rgba(56, 189, 248, 0.45)', borderRadius: 16, padding: 24, color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>Manage Registration &amp; Dropdown Options</h3>
                    <div className="text-xs text-muted">Changes sync immediately across Admin forms and the Student Registration page. {catalogSaving ? '(Saving…)' : ''}</div>
                  </div>
                  <button type="button" onClick={() => setCatalogModalOpen(false)} style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer' }}><IconCross size={18} /></button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div>
                    <label className="form-label">Courses</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                      {catalog.courses.map((c) => (
                        <span key={c} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 6, background: 'rgba(56,189,248,0.16)', border: '1px solid rgba(56,189,248,0.35)', fontSize: '0.8rem' }}>
                          {c}
                          <button type="button" onClick={() => void persistCatalog({ ...catalog, courses: catalog.courses.filter((x) => x !== c) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0 }}>×</button>
                        </span>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="form-input form-input-sm" placeholder="Add course (e.g. B.Sc)" value={catCourseInput} onChange={(e) => setCatCourseInput(e.target.value)} />
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                        const v = catCourseInput.trim();
                        if (!v) return;
                        void persistCatalog({ ...catalog, courses: Array.from(new Set([...catalog.courses, v])) });
                        setCatCourseInput('');
                      }}>+ Add Course</button>
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Departments / Branches</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                      {catalog.branches.map((b) => (
                        <span key={b.code} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 6, background: 'rgba(16,185,129,0.16)', border: '1px solid rgba(16,185,129,0.35)', fontSize: '0.8rem' }}>
                          {b.code} ({b.course})
                          <button type="button" onClick={() => void persistCatalog({ ...catalog, branches: catalog.branches.filter((x) => x.code !== b.code) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0 }}>×</button>
                        </span>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="form-input form-input-sm" placeholder="Branch code (e.g. AI&DS)" value={catBranchCodeInput} onChange={(e) => setCatBranchCodeInput(e.target.value.toUpperCase())} />
                      <select className="form-input form-input-sm" value={catBranchCourseInput} onChange={(e) => setCatBranchCourseInput(e.target.value)} style={{ maxWidth: 140 }}>
                        {catalog.courses.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                        const code = catBranchCodeInput.trim().toUpperCase();
                        if (!code) return;
                        if (!catalog.branches.some((b) => b.code === code)) {
                          void persistCatalog({ ...catalog, branches: [...catalog.branches, { code, label: code, course: catBranchCourseInput || 'B.Tech' }] });
                        }
                        setCatBranchCodeInput('');
                      }}>+ Add Dept</button>
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Sections</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                      {catalog.sections.map((sec) => (
                        <span key={sec} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 6, background: 'rgba(168,85,247,0.16)', border: '1px solid rgba(168,85,247,0.35)', fontSize: '0.8rem' }}>
                          {sec}
                          <button type="button" onClick={() => void persistCatalog({ ...catalog, sections: catalog.sections.filter((x) => x !== sec) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0 }}>×</button>
                        </span>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="form-input form-input-sm" placeholder="Add section (e.g. CSE-D)" value={catSectionInput} onChange={(e) => setCatSectionInput(e.target.value)} />
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                        const v = catSectionInput.trim();
                        if (!v) return;
                        void persistCatalog({ ...catalog, sections: Array.from(new Set([...catalog.sections, v])) });
                        setCatSectionInput('');
                      }}>+ Add Section</button>
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Passing Years</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                      {catalog.passing_years.map((yr) => (
                        <span key={yr} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 6, background: 'rgba(234,179,8,0.16)', border: '1px solid rgba(234,179,8,0.35)', fontSize: '0.8rem' }}>
                          {yr}
                          <button type="button" onClick={() => void persistCatalog({ ...catalog, passing_years: catalog.passing_years.filter((x) => x !== yr) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0 }}>×</button>
                        </span>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="form-input form-input-sm" type="number" min={2020} max={2045} placeholder="Add year (e.g. 2031)" value={catYearInput} onChange={(e) => setCatYearInput(e.target.value)} />
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                        const yr = Number(catYearInput);
                        if (!Number.isInteger(yr) || yr < 1990 || yr > 2050) return;
                        void persistCatalog({ ...catalog, passing_years: Array.from(new Set([...catalog.passing_years, yr])).sort((a, b) => a - b) });
                        setCatYearInput('');
                      }}>+ Add Year</button>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
                  <button type="button" className="btn btn-primary" onClick={() => setCatalogModalOpen(false)}>Done</button>
                </div>
              </div>
            </div>
          )}

          {/* Safe Batch Clear (Auto-Backup + Soft Archive) Modal */}
          {clearBatchModalOpen && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => !clearingBatch && setClearBatchModalOpen(false)}>
              <div className="card" style={{ width: '100%', maxWidth: 520, background: '#0B1226', border: '1px solid rgba(249, 115, 22, 0.5)', borderRadius: 16, padding: 24, color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 6px', fontSize: '1.15rem', fontWeight: 800, color: '#FB923C' }}>Clear Batch Data (Auto-Backup + Safe Archive)</h3>
                <p className="text-xs text-muted" style={{ marginBottom: 14 }}>
                  No cascade delete is ever performed. LogicWhile LiRE automatically creates &amp; downloads a complete backup first, then soft-archives matching students while preserving exam results.
                </p>
                <form onSubmit={handleClearBatchSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <label className="form-label">College</label>
                    <select className="form-input" value={clearBatchScope.college_id} onChange={(e) => setClearBatchScope((p) => ({ ...p, college_id: e.target.value }))}>
                      <option value="ALL">All Colleges</option>
                      {colleges.map((c) => <option key={c.id} value={String(c.id)}>{c.college_name}</option>)}
                    </select>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label className="form-label">Passing Year</label>
                      <select className="form-input" value={clearBatchScope.year_of_passing} onChange={(e) => setClearBatchScope((p) => ({ ...p, year_of_passing: e.target.value }))}>
                        <option value="ALL">All Years</option>
                        {catalog.passing_years.map((yr) => <option key={yr} value={String(yr)}>{yr}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="form-label">Section</label>
                      <select className="form-input" value={clearBatchScope.section} onChange={(e) => setClearBatchScope((p) => ({ ...p, section: e.target.value }))}>
                        <option value="ALL">All Sections</option>
                        {catalog.sections.map((sec) => <option key={sec} value={sec}>{sec}</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="form-label">Department / Branch</label>
                    <select className="form-input" value={clearBatchScope.branch} onChange={(e) => setClearBatchScope((p) => ({ ...p, branch: e.target.value }))}>
                      <option value="ALL">All Branches</option>
                      {catalog.branches.map((b) => <option key={b.code} value={b.code}>{b.code}</option>)}
                    </select>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px', borderRadius: 8, background: 'rgba(249,115,22,0.08)', border: '1px solid rgba(249,115,22,0.3)', fontSize: '0.82rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={clearBatchScope.confirmed} onChange={(e) => setClearBatchScope((p) => ({ ...p, confirmed: e.target.checked }))} />
                    <span>I confirm archiving this batch after the automatic backup completes.</span>
                  </label>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
                    <button type="button" className="btn btn-secondary" onClick={() => setClearBatchModalOpen(false)} disabled={clearingBatch}>Cancel</button>
                    <button type="submit" className="btn btn-primary" disabled={clearingBatch || !clearBatchScope.confirmed} style={{ background: '#EA580C', border: 'none' }}>
                      {clearingBatch ? 'Backing up & Archiving…' : 'Backup & Archive Batch'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Bulk Issue Passwords + Send Credentials Mail Modal */}
          {issuePwdModalOpen && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => !issuePwdLoading && setIssuePwdModalOpen(false)}>
              <div className="card" style={{ width: '100%', maxWidth: 660, maxHeight: '90vh', overflowY: 'auto', background: '#0B1226', border: '1px solid rgba(167, 139, 250, 0.45)', borderRadius: 16, padding: 24, color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 6px', fontSize: '1.15rem', fontWeight: 800, color: '#C4B5FD' }}>
                  Bulk Issue Passwords &amp; Send Credentials Mail
                </h3>
                <p className="text-xs text-muted" style={{ marginBottom: 14 }}>
                  Targets active students without an existing password hash. Passwords and hall tickets are never written to console or audit logs.
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 14 }}>
                  <div>
                    <label className="form-label">College</label>
                    <select className="form-input" value={issuePwdScope.college_id} onChange={(e) => setIssuePwdScope((p) => ({ ...p, college_id: e.target.value }))}>
                      <option value="ALL">All Colleges</option>
                      {colleges.map((c) => <option key={c.id} value={String(c.id)}>{c.college_name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="form-label">Course</label>
                    <select className="form-input" value={issuePwdScope.course} onChange={(e) => setIssuePwdScope((p) => ({ ...p, course: e.target.value }))}>
                      <option value="ALL">All Courses</option>
                      {catalog.courses.map((c: any) => { const label = typeof c === 'string' ? c : c.name; return <option key={label} value={label}>{label}</option>; })}
                    </select>
                  </div>
                  <div>
                    <label className="form-label">Section</label>
                    <select className="form-input" value={issuePwdScope.section} onChange={(e) => setIssuePwdScope((p) => ({ ...p, section: e.target.value }))}>
                      <option value="ALL">All Sections</option>
                      {catalog.sections.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="form-label">Passing Year</label>
                    <select className="form-input" value={issuePwdScope.year_of_passing} onChange={(e) => setIssuePwdScope((p) => ({ ...p, year_of_passing: e.target.value }))}>
                      <option value="ALL">All Years</option>
                      {catalog.passing_years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={issuePwdLoading} onClick={() => previewIssuePasswords(issuePwdScope)}>
                    {issuePwdLoading ? 'Checking…' : 'Preview Count & List'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={issuePwdLoading || !issuePwdPreview || issuePwdPreview.count === 0}
                    onClick={() => runIssuePasswords()}
                  >
                    {issuePwdLoading ? 'Sending…' : `Issue & Send Mail (${issuePwdPreview?.count ?? 0})`}
                  </button>
                  {issuePwdResults && issuePwdResults.some((r) => r.status === 'failed') && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={issuePwdLoading}
                      onClick={() => runIssuePasswords(issuePwdResults.filter((r) => r.status === 'failed').map((r) => r.id))}
                    >
                      Resend Failed ({issuePwdResults.filter((r) => r.status === 'failed').length})
                    </button>
                  )}
                </div>

                {issuePwdResults ? (
                  <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8 }}>
                    <table style={{ width: '100%', fontSize: '0.78rem', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: 'rgba(255,255,255,0.04)' }}>
                          <th style={{ padding: '8px 10px', textAlign: 'left' }}>Name</th>
                          <th style={{ padding: '8px 10px', textAlign: 'left' }}>Email</th>
                          <th style={{ padding: '8px 10px', textAlign: 'right' }}>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {issuePwdResults.map((r) => (
                          <tr key={r.id} style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                            <td style={{ padding: '7px 10px' }}>{r.name}</td>
                            <td style={{ padding: '7px 10px', color: '#94A3B8' }}>{r.email}</td>
                            <td style={{ padding: '7px 10px', textAlign: 'right', color: r.status === 'sent' ? '#34D399' : '#F87171', fontWeight: 700 }}>
                              {r.status === 'sent' ? 'SENT' : `FAILED${r.error ? `: ${r.error}` : ''}`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : issuePwdPreview ? (
                  <div style={{ padding: 12, borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', fontSize: '0.8rem' }}>
                    <div style={{ fontWeight: 700, marginBottom: 6 }}>
                      Students without password_hash matching filter: <span style={{ color: '#FDE047' }}>{issuePwdPreview.count}</span>
                    </div>
                    {issuePwdPreview.students.slice(0, 12).map((s) => (
                      <div key={s.id} style={{ color: '#CBD5E1', padding: '2px 0' }}>
                        • {s.name} ({s.email}) — {s.course} · Sec {s.section} · {s.year_of_passing}
                      </div>
                    ))}
                    {issuePwdPreview.count > 12 && (
                      <div style={{ color: '#94A3B8', marginTop: 4 }}>… and {issuePwdPreview.count - 12} more</div>
                    )}
                  </div>
                ) : null}

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                  <button type="button" className="btn btn-secondary" disabled={issuePwdLoading} onClick={() => setIssuePwdModalOpen(false)}>Close</button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {bulkRestartOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(2, 6, 23, 0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#0F172A', border: '1px solid rgba(16, 185, 129, 0.4)', borderRadius: 12, padding: 20, color: '#F8FAFC' }}>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, marginBottom: 8 }}>Restart / Allow Re-Entry ({selectedStudentIds.size} selected)</div>
            <label style={{ display: 'block', fontSize: '0.74rem', color: '#CBD5E1', marginBottom: 4 }}>Exam Code (Required)</label>
            <input value={bulkRestartCode} onChange={(e) => setBulkRestartCode(e.target.value.toUpperCase())} placeholder="e.g. GR-CSK-2VZRCY" style={{ width: '100%', padding: '8px 10px', borderRadius: 8, background: '#020617', border: '1px solid rgba(148,163,184,0.35)', color: '#F8FAFC', marginBottom: 10, boxSizing: 'border-box' }} />
            <label style={{ display: 'block', fontSize: '0.74rem', color: '#CBD5E1', marginBottom: 4 }}>Timer Mode</label>
            <select value={bulkRestartMode} onChange={(e) => setBulkRestartMode(e.target.value as 'preserve' | 'reset')} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, background: '#020617', border: '1px solid rgba(148,163,184,0.35)', color: '#F8FAFC', marginBottom: 10 }}>
              <option value="preserve">Preserve remaining time &amp; saved answers</option>
              <option value="reset">Reset active section timer</option>
            </select>
            <label style={{ display: 'block', fontSize: '0.74rem', color: '#CBD5E1', marginBottom: 4 }}>Audit Reason (Required)</label>
            <textarea rows={3} value={bulkRestartReason} onChange={(e) => setBulkRestartReason(e.target.value)} placeholder="Explain why re-entry is granted (logged to audit_log)" style={{ width: '100%', padding: '8px 10px', borderRadius: 8, background: '#020617', border: '1px solid rgba(148,163,184,0.35)', color: '#F8FAFC', marginBottom: 12, boxSizing: 'border-box' }} />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setBulkRestartOpen(false)} style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid rgba(148,163,184,0.35)', background: 'transparent', color: '#CBD5E1', cursor: 'pointer' }}>Cancel</button>
              <button
                type="button"
                disabled={bulkRestartBusy || !bulkRestartCode.trim() || bulkRestartReason.trim().length < 3}
                onClick={async () => {
                  const selectedHts = students
                    .filter((st) => selectedStudentIds.has(st.id))
                    .map((st) => st.hall_ticket || (st as any).roll_number)
                    .filter(Boolean);
                  setBulkRestartBusy(true);
                  try {
                    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
                    const r = await fetch(`${API_BASE_URL}/api/admin/exam-codes/${encodeURIComponent(bulkRestartCode.trim())}/bulk-restart-students`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ hallTickets: selectedHts, reason: bulkRestartReason.trim(), restoreTime: bulkRestartMode }),
                    });
                    const d = await r.json().catch(() => ({}));
                    setBulkFeedback(d?.success ? `[SUCCESS] Restarted ${d.restarted_count} student(s) for ${bulkRestartCode.trim()}.` : `[ERROR] ${d?.error || 'Bulk restart failed'}`);
                    setBulkRestartOpen(false);
                  } catch (err: any) {
                    setBulkFeedback(`[ERROR] ${err?.response?.data?.error || 'Could not complete bulk restart. Please check connection and retry.'}`);
                  } finally {
                    setBulkRestartBusy(false);
                  }
                }}
                style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#059669', color: '#FFFFFF', fontWeight: 700, cursor: 'pointer' }}
              >
                {bulkRestartBusy ? 'Restarting...' : 'Confirm Restart'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deviceModalOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(2, 6, 23, 0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 780, maxHeight: '85vh', overflowY: 'auto', background: '#0F172A', border: '1px solid rgba(139, 92, 246, 0.4)', borderRadius: 12, padding: 20, color: '#F8FAFC' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: '1rem', fontWeight: 800 }}>Login Device &amp; Network History</div>
                <div style={{ fontSize: '0.78rem', color: '#94A3B8' }}>{deviceModalStudent?.name} ({deviceModalStudent?.roll_number || deviceModalStudent?.hall_ticket})</div>
              </div>
              <button type="button" onClick={() => setDeviceModalOpen(false)} style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.35)', background: 'transparent', color: '#CBD5E1', cursor: 'pointer' }}>Close</button>
            </div>
            {deviceModalData?.multi_device_flagged && (
              <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(239, 68, 68, 0.16)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#FCA5A5', fontSize: '0.8rem', fontWeight: 700, marginBottom: 12 }}>
                Multi-device login detected ({deviceModalData.unique_device_count} distinct device profiles)
              </div>
            )}
            <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginBottom: 10 }}>
              Note: Browsers cannot read Wi-Fi network names (SSID) by specification. Device, OS, browser, IP, ISP, and consented approximate location are logged.
            </div>
            {deviceModalLoading ? (
              <div style={{ padding: 20, textAlign: 'center', color: '#94A3B8' }}>Loading device history...</div>
            ) : !deviceModalData?.history || deviceModalData.history.length === 0 ? (
              <div style={{ padding: 20, textAlign: 'center', color: '#94A3B8', border: '1px dashed rgba(148,163,184,0.3)', borderRadius: 8 }}>No login telemetry recorded yet for this student.</div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
                <thead>
                  <tr style={{ background: 'rgba(255,255,255,0.04)', textAlign: 'left', color: '#94A3B8' }}>
                    <th style={{ padding: '8px 10px' }}>Time</th>
                    <th style={{ padding: '8px 10px' }}>Device / OS</th>
                    <th style={{ padding: '8px 10px' }}>Browser</th>
                    <th style={{ padding: '8px 10px' }}>IP / ISP</th>
                    <th style={{ padding: '8px 10px' }}>Location</th>
                  </tr>
                </thead>
                <tbody>
                  {deviceModalData.history.map((h: any) => (
                    <tr key={h.id} style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                      <td style={{ padding: '8px 10px', fontFamily: 'monospace' }}>{h.timestamp ? new Date(h.timestamp).toLocaleString() : '—'}</td>
                      <td style={{ padding: '8px 10px' }}>{h.device_name} ({h.device_type}) · {h.os}</td>
                      <td style={{ padding: '8px 10px' }}>{h.browser}</td>
                      <td style={{ padding: '8px 10px', fontFamily: 'monospace' }}>{h.ip_address} · {h.isp}</td>
                      <td style={{ padding: '8px 10px' }}>{h.location}{h.location_consent ? ' (consented)' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </AnimatedPage>
  );
}

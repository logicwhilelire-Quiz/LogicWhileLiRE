import { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import axios from 'axios';
import AdminSidebar from '../../components/layout/AdminSidebar';
import { API_BASE_URL } from '../../lib/config';
import { getAdminCatalog, saveAdminCatalog, deleteAdminCollege, deleteAdminStudent, type AcademicCatalogPayload } from '../../lib/api';
import { updateAdminStudent } from '../../lib/api';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from '../../constants/academicCatalog';
import {
  IconBuilding,
  IconCheck,
  IconCross,
  IconPlus,
  IconDownload,
  IconRefresh,
  IconKey,
  IconUsers,
  IconSearch,
  IconPhone,
  IconMail,
  IconEdit,
  IconEye,
  IconGraduation,
  IconRadio,
  IconClock,
  IconStop,
  IconAlert,
  IconLayers,
  IconTrash,
} from '../../components/icons/HumanIcons';
import LiveExamConfirmModal, { type AffectedLiveExamItem } from '../../components/admin/LiveExamConfirmModal';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';

const BASE_URL = API_BASE_URL;

function api(path: string, opts?: Parameters<typeof axios>[1]) {
  const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
  return axios({
    url: `${BASE_URL}${path}`,
    withCredentials: true,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...opts,
  });
}

export interface CollegeBranch {
  branch_code: string;
  branch_name: string;
  batch_count: number;
  batches: string[];
  section_count: number;
  sections: string[];
  passout_years: number[];
  student_count: number;
  live_active_count: number;
}

export interface EnrichedStudent {
  id: string;
  name: string;
  first_name?: string;
  last_name?: string;
  roll_number: string;
  hall_ticket?: string;
  email: string;
  contact_number: string;
  college_id: number;
  college_name: string;
  branch: string;
  branch_code: string;
  section: string;
  batch: string;
  passout_year: number;
  year_of_passing?: number;
  student_gate_pass?: string;
  candidate_gate_pass?: string;
  is_verified: boolean;
  is_blocked: boolean;
  block_reason?: string | null;
  created_at: string;
  live_status?: {
    state: 'in_exam' | 'in_lobby' | 'cleared' | 'pending' | 'completed' | 'blocked';
    label: string;
    exam_code?: string;
    current_question?: number;
    score?: number;
    max_score?: number;
    violations?: number;
    started_at?: string;
    submitted_at?: string;
  };
}

export interface LiveStatusSummary {
  in_exam: number;
  in_lobby: number;
  cleared_ready: number;
  pending_clearance: number;
  completed: number;
  blocked: number;
}

export interface College {
  id: number;
  college_name: string;
  college_code: string;
  city: string;
  state: string;
  contact_email: string;
  contact_phone: string;
  is_active: boolean;
  registration_enabled?: boolean;
  created_at: string;
  // Deep hierarchy & live telemetry:
  total_branches?: number;
  branches?: CollegeBranch[];
  total_batches?: number;
  batches?: string[];
  total_sections?: number;
  sections?: string[];
  passout_years?: number[];
  total_students?: number;
  linked_exams?: number;
  is_archived?: boolean;
  archived_at?: string | null;
  live_status_summary?: LiveStatusSummary;
  students?: EnrichedStudent[];
}

export default function CollegesPage() {
  const navigate = useNavigate();
  const [colleges, setColleges] = useState<College[]>([]);
  const [overallSummary, setOverallSummary] = useState<{
    total_students: number;
    live_in_exam: number;
    pending_clearance: number;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editCollege, setEditCollege] = useState<College | null>(null);
  const [codeManuallyEdited, setCodeManuallyEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // View College Modal & Archive Filter & Live Exam Confirmation State
  const [viewingCollege, setViewingCollege] = useState<College | null>(null);
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [liveConfirm, setLiveConfirm] = useState<{
    actionTitle: string;
    actionDescription: string;
    affectedExams: AffectedLiveExamItem[];
    onProceed: () => Promise<void>;
  } | null>(null);
  const [liveConfirmLoading, setLiveConfirmLoading] = useState(false);
  const [deleteCollegeTarget, setDeleteCollegeTarget] = useState<College | null>(null);
  const [deletingCollege, setDeletingCollege] = useState(false);
  const [deleteRosterStudent, setDeleteRosterStudent] = useState<{
    student: EnrichedStudent;
    warning?: string;
    hasLinkedRecords?: boolean;
    confirmLiveExam?: boolean;
  } | null>(null);
  const [deletingRosterStudent, setDeletingRosterStudent] = useState(false);

  // Search & Filter for main college table
  const [collegeSearch, setCollegeSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('ALL');

  // Selected College & Direct Student Login Options State
  const [selectedAccessCollegeId, setSelectedAccessCollegeId] = useState<string>('');
  const [accessOptions, setAccessOptions] = useState<{
    direct_login_enabled: boolean;
    auto_verify_on_login: boolean;
    allow_roll_number_quick_login: boolean;
    allow_direct_exam_entry: boolean;
    skip_email_otp_gate: boolean;
    default_exam_code: string;
  }>({
    direct_login_enabled: false,
    auto_verify_on_login: false,
    allow_roll_number_quick_login: false,
    allow_direct_exam_entry: false,
    skip_email_otp_gate: false,
    default_exam_code: '',
  });
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessSaving, setAccessSaving] = useState(false);
  const [verifyingCollegeStudents, setVerifyingCollegeStudents] = useState(false);
  const [copiedAccessLink, setCopiedAccessLink] = useState<string | null>(null);

  // Deep-dive Inspector Modal State
  const [inspectCollege, setInspectCollege] = useState<College | null>(null);
  const [inspectTab, setInspectTab] = useState<'branches' | 'passout' | 'live' | 'students'>('branches');
  const [studentSearch, setStudentSearch] = useState('');
  const [filterCourse, setFilterCourse] = useState('ALL');
  const [filterBranch, setFilterBranch] = useState('ALL');
  const [filterSection, setFilterSection] = useState('ALL');
  const [filterPassoutYear, setFilterPassoutYear] = useState('ALL');
  const [filterLiveStatus, setFilterLiveStatus] = useState('ALL');
  const [editingRosterStudent, setEditingRosterStudent] = useState<{
    id: string;
    name: string;
    roll_number: string;
    email: string;
    contact_number: string;
    branch: string;
    section: string;
    batch: string;
    passout_year: number;
    is_verified: boolean;
  } | null>(null);
  const [savingRosterStudent, setSavingRosterStudent] = useState(false);
  const [page, setPage] = useState(1);
  const COLLEGE_PAGE_SIZE = 15;

  const [form, setForm] = useState({
    college_name: '',
    college_code: '',
    city: '',
    state: 'Andhra Pradesh',
    contact_email: '',
    contact_phone: '',
    registration_enabled: true,
    selected_courses: ['B.Tech'] as string[],
    selected_branches: ['CSE', 'ECE'] as string[],
    selected_sections: ['A', 'B'] as string[],
    selected_years: [2026, 2027, 2028, 2029, 2030, 2031] as number[],
    direct_login_enabled: false,
    auto_verify_on_login: false,
    allow_roll_number_quick_login: false,
    allow_direct_exam_entry: false,
    skip_email_otp_gate: false,
    default_exam_code: '',
  });

  const [catalog, setCatalog] = useState<AcademicCatalogPayload>({
    courses: ['B.Tech', 'M.Tech', 'MBA', 'MCA'],
    branches: [
      { code: 'CSE', label: 'Computer Science & Engineering (CSE)', course: 'B.Tech' },
      { code: 'CSM', label: 'CSE — AI & ML (CSM)', course: 'B.Tech' },
      { code: 'CSD', label: 'CSE — Data Science (CSD)', course: 'B.Tech' },
      { code: 'IT', label: 'Information Technology (IT)', course: 'B.Tech' },
      { code: 'ECE', label: 'Electronics & Communication (ECE)', course: 'B.Tech' },
      { code: 'EEE', label: 'Electrical & Electronics (EEE)', course: 'B.Tech' },
      { code: 'MECH', label: 'Mechanical Engineering (MECH)', course: 'B.Tech' },
    ],
    sections: ['A', 'B', 'C', 'D', 'E', 'F'],
    passing_years: [2026, 2027, 2028, 2029, 2030],
  });
  const [newCourseInput, setNewCourseInput] = useState('');
  const [newBranchInput, setNewBranchInput] = useState('');
  const [newSectionInput, setNewSectionInput] = useState('');
  const [newYearInput, setNewYearInput] = useState('');
  const [catalogSaving, setCatalogSaving] = useState(false);

  const loadCatalog = async () => {
    try {
      const res = await getAdminCatalog();
      if (res.data?.catalog) setCatalog(res.data.catalog);
    } catch { /* keep defaults */ }
  };

  const persistCatalogList = async (updated: AcademicCatalogPayload) => {
    setCatalog(updated);
    setCatalogSaving(true);
    try {
      const res = await saveAdminCatalog(updated);
      if (res.data?.catalog) setCatalog(res.data.catalog);
    } catch { /* optimistic UI retained */ }
    finally { setCatalogSaving(false); }
  };

  function enhanceCollegeRecord(c: any): College {
    const branches: CollegeBranch[] = Array.isArray(c.branches) ? c.branches : [];
    const batches: string[] = Array.isArray(c.batches) ? c.batches : [];
    const sections: string[] = Array.isArray(c.sections) ? c.sections : [];
    const passoutYears: number[] = Array.isArray(c.passout_years) ? c.passout_years : [];

    return {
      ...c,
      registration_enabled: c.registration_enabled !== false,
      total_branches: c.total_branches ?? branches.length,
      branches,
      total_batches: c.total_batches ?? batches.length,
      batches,
      total_sections: c.total_sections ?? sections.length,
      sections,
      passout_years: passoutYears,
      total_students: c.total_students ?? c.students?.length ?? 0,
      live_status_summary: c.live_status_summary || { in_exam: 0, in_lobby: 0, cleared_ready: 0, pending_clearance: 0, completed: 0, blocked: 0 },
      students: c.students || []
    };
  }

  async function load() {
    setLoading(true);
    setError('');
    try {
      let loadedColleges: College[] = [];
      let resolved = false;

      // Tier 1: Enriched admin breakdown
      try {
        const res = await api('/api/admin/colleges?breakdown=true');
        if (res.data?.success && Array.isArray(res.data?.colleges)) {
          loadedColleges = res.data.colleges.map(enhanceCollegeRecord);
          if (res.data.overall_summary) setOverallSummary(res.data.overall_summary);
          resolved = true;
        }
      } catch {
        // Silently continue to Tier 2
      }

      // Tier 2: Public breakdown fallback
      if (!resolved) {
        try {
          const fbRes = await api('/api/colleges?breakdown=true');
          if (fbRes.data?.success && Array.isArray(fbRes.data?.colleges)) {
            loadedColleges = fbRes.data.colleges.map(enhanceCollegeRecord);
            if (fbRes.data.overall_summary) setOverallSummary(fbRes.data.overall_summary);
            resolved = true;
          }
        } catch {
          // Silently continue to Tier 3
        }
      }

      // Tier 3: Standard colleges list
      if (!resolved) {
        try {
          const plainRes = await api('/api/admin/colleges');
          if (plainRes.data?.success && Array.isArray(plainRes.data?.colleges)) {
            loadedColleges = plainRes.data.colleges.map(enhanceCollegeRecord);
            resolved = true;
          }
        } catch {
          // Silently continue to Tier 4
        }
      }

      // Tier 4: Public colleges endpoint
      if (!resolved) {
        try {
          const pubRes = await api('/api/colleges');
          if (pubRes.data?.success && Array.isArray(pubRes.data?.colleges)) {
            loadedColleges = pubRes.data.colleges.map(enhanceCollegeRecord);
            resolved = true;
          }
        } catch {
          // Silently continue
        }
      }

      if (resolved) {
        setColleges(loadedColleges);
        if (inspectCollege) {
          const updated = loadedColleges.find(c => c.id === inspectCollege.id) || null;
          setInspectCollege(updated);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); loadCatalog(); }, []);

  function suggestCollegeCode(name: string): string {
    const words = String(name || '')
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !['OF', 'AND', 'THE', 'FOR', 'IN', 'AT'].includes(w));
    if (words.length === 0) return '';
    let base = words.length >= 2
      ? words.slice(0, 5).map((w) => w[0]).join('')
      : words[0].slice(0, 5);
    if (base.length < 2) base = words[0].slice(0, 4);
    const existingSet = new Set(colleges.map((c) => String(c.college_code || '').toUpperCase()));
    let candidate = base;
    let suffix = 2;
    while (existingSet.has(candidate)) {
      candidate = `${base}${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  useEffect(() => {
    if (!selectedAccessCollegeId && colleges.length > 0) {
      const firstActive = colleges.find((c) => !c.is_archived) || colleges[0];
      if (firstActive) setSelectedAccessCollegeId(String(firstActive.id));
    }
  }, [colleges, selectedAccessCollegeId]);

  useEffect(() => {
    if (!selectedAccessCollegeId) return;
    let active = true;
    setAccessLoading(true);
    api(`/api/admin/colleges/${encodeURIComponent(selectedAccessCollegeId)}/access-options`)
      .then((res) => {
        if (!active || !res.data?.options) return;
        const o = res.data.options;
        setAccessOptions({
          direct_login_enabled: Boolean(o.direct_login_enabled),
          auto_verify_on_login: Boolean(o.auto_verify_on_login),
          allow_roll_number_quick_login: false,
          allow_direct_exam_entry: Boolean(o.allow_direct_exam_entry),
          skip_email_otp_gate: Boolean(o.skip_email_otp_gate),
          default_exam_code: String(o.default_exam_code || ''),
        });
      })
      .catch(() => {})
      .finally(() => {
        if (active) setAccessLoading(false);
      });
    return () => { active = false; };
  }, [selectedAccessCollegeId]);

  async function handleSaveAccessOptions() {
    if (!selectedAccessCollegeId) return;
    setAccessSaving(true);
    setError('');
    try {
      const res = await api(`/api/admin/colleges/${encodeURIComponent(selectedAccessCollegeId)}/access-options`, {
        method: 'PUT',
        data: accessOptions,
      });
      if (res.data?.success) {
        setSuccess('College student direct-login options saved successfully!');
        setTimeout(() => setSuccess(''), 4000);
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to save college direct-login options.');
    } finally {
      setAccessSaving(false);
    }
  }

  async function handleVerifyAllCollegeStudents() {
    if (!selectedAccessCollegeId) return;
    setVerifyingCollegeStudents(true);
    setError('');
    try {
      const res = await api(`/api/admin/colleges/${encodeURIComponent(selectedAccessCollegeId)}/verify-all-students`, {
        method: 'POST',
      });
      if (res.data?.success) {
        setSuccess(res.data.message || 'All pending students in this college have been cleared for direct login!');
        load();
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to verify students for this college.');
    } finally {
      setVerifyingCollegeStudents(false);
    }
  }

  function openAdd() {
    setEditCollege(null);
    setForm({
      college_name: '',
      college_code: '',
      city: '',
      state: 'Andhra Pradesh',
      contact_email: '',
      contact_phone: '',
      registration_enabled: true,
      selected_courses: ['B.Tech'] as string[],
      selected_branches: ['CSE', 'ECE'] as string[],
      selected_sections: ['A', 'B'] as string[],
      selected_years: [2026, 2027, 2028, 2029, 2030, 2031] as number[],
      direct_login_enabled: false,
      auto_verify_on_login: false,
      allow_roll_number_quick_login: false,
      allow_direct_exam_entry: false,
      skip_email_otp_gate: false,
      default_exam_code: '',
    });
    setShowForm(true);
    setError('');
    setSuccess('');
  }

  async function openEdit(college: College) {
    setEditCollege(college);
    setCodeManuallyEdited(true);
    const existingBranches = (college.branches || []).map((b) => String(b.branch_code || '').toUpperCase()).filter(Boolean);
    const existingSections = (college.sections || []).map((s) => String(s || '').trim()).filter(Boolean);
    const existingYears = (college.passout_years || []).filter(Boolean);
    setForm({
      college_name: college.college_name,
      college_code: college.college_code,
      city: college.city || '',
      state: college.state || 'Andhra Pradesh',
      contact_email: college.contact_email || '',
      contact_phone: college.contact_phone || '',
      registration_enabled: college.registration_enabled !== false,
      selected_courses: catalog.courses.slice(0, 2),
      selected_branches: existingBranches.length > 0 ? existingBranches : ['CSE'],
      selected_sections: existingSections.length > 0 ? existingSections : ['A', 'B'],
      selected_years: existingYears.length > 0 ? existingYears : [...catalog.passing_years],
      direct_login_enabled: false,
      auto_verify_on_login: false,
      allow_roll_number_quick_login: false,
      allow_direct_exam_entry: false,
      skip_email_otp_gate: false,
      default_exam_code: '',
    });
    setShowForm(true);
    setError('');
    setSuccess('');
    try {
      const optRes = await api(`/api/admin/colleges/${college.id}/access-options`);
      const opts = optRes.data?.options;
      if (opts) {
        setForm((prev) => ({
          ...prev,
          direct_login_enabled: Boolean(opts.direct_login_enabled),
          auto_verify_on_login: Boolean(opts.auto_verify_on_login),
          allow_roll_number_quick_login: false,
          allow_direct_exam_entry: Boolean(opts.allow_direct_exam_entry),
          skip_email_otp_gate: Boolean(opts.skip_email_otp_gate),
          default_exam_code: opts.default_exam_code || '',
        }));
      }
    } catch { /* non-blocking default fallback */ }
  }

  async function submitSaveCollege(confirmLiveExam = false) {
    setSaving(true);
    setError('');
    try {
      const collegePayload = {
        college_name: form.college_name,
        college_code: form.college_code,
        city: form.city,
        state: form.state,
        contact_email: form.contact_email,
        contact_phone: form.contact_phone,
        registration_enabled: form.registration_enabled,
      };
      const accessPayload = {
        direct_login_enabled: form.direct_login_enabled,
        auto_verify_on_login: form.auto_verify_on_login,
        allow_roll_number_quick_login: form.allow_roll_number_quick_login,
        allow_direct_exam_entry: form.allow_direct_exam_entry,
        skip_email_otp_gate: form.skip_email_otp_gate,
        default_exam_code: form.default_exam_code.trim().toUpperCase(),
      };
      let savedCollegeId: string | number | undefined = editCollege?.id;
      if (editCollege) {
        await api(`/api/admin/colleges/${editCollege.id}`, {
          method: 'PATCH',
          data: confirmLiveExam ? { ...collegePayload, confirm_live_exam: true } : collegePayload,
        });
        setSuccess('College & direct-login settings updated successfully');
      } else {
        const createdRes = await api('/api/admin/colleges', { method: 'POST', data: collegePayload });
        savedCollegeId = createdRes.data?.college?.id;
        setSuccess('College created with student portal access settings');
      }
      if (savedCollegeId) {
        await api(`/api/admin/colleges/${savedCollegeId}/access-options`, {
          method: 'PUT',
          data: accessPayload,
        }).catch(() => {});
        if (String(selectedAccessCollegeId) === String(savedCollegeId)) {
          setAccessOptions(accessPayload);
        }
      }
      setShowForm(false);
      load();
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Update to ${editCollege?.college_name || 'College'}`,
          actionDescription: 'Updating this college affects one or more live exams currently active or launched for students.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await submitSaveCollege(true);
          },
        });
      } else if (err?.response?.status === 401) {
        setError('Admin session has expired. Please log in again to continue.');
      } else {
        setError(data?.error || 'Save failed');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    await submitSaveCollege(false);
  }

  async function handleToggle(college: College, confirmLiveExam = false) {
    try {
      await api(`/api/admin/colleges/${college.id}`, {
        method: 'PATCH',
        data: { is_active: !college.is_active, ...(confirmLiveExam ? { confirm_live_exam: true } : {}) },
      });
      setColleges(prev => prev.map(c => c.id === college.id ? { ...c, is_active: !c.is_active } : c));
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${college.is_active ? 'Disable' : 'Enable'} ${college.college_name}`,
          actionDescription: 'Changing college active status affects one or more live exams.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleToggle(college, true);
          },
        });
      } else {
        setError(data?.error || 'Failed to update status');
      }
    }
  }

  async function handleToggleRegistration(college: College, confirmLiveExam = false) {
    try {
      const nextVal = !(college.registration_enabled !== false);
      await api(`/api/admin/colleges/${college.id}`, {
        method: 'PATCH',
        data: { registration_enabled: nextVal, ...(confirmLiveExam ? { confirm_live_exam: true } : {}) },
      });
      setColleges(prev => prev.map(c => c.id === college.id ? { ...c, registration_enabled: nextVal } : c));
      setSuccess(`Student registration ${nextVal ? 'ENABLED' : 'DISABLED'} for ${college.college_name}`);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Toggle Registration Gate — ${college.college_name}`,
          actionDescription: 'Changing student registration settings affects an ongoing or launched live exam.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleToggleRegistration(college, true);
          },
        });
      } else {
        setError(data?.error || 'Failed to update registration status');
      }
    }
  }

  async function handleArchiveCollege(college: College, archived = true, confirmLiveExam = false) {
    setError('');
    try {
      const res = await api(`/api/admin/colleges/${college.id}/archive`, {
        method: 'POST',
        data: { archived, ...(confirmLiveExam ? { confirm_live_exam: true } : {}) },
      });
      setColleges(prev =>
        prev.map(c =>
          c.id === college.id
            ? {
                ...c,
                is_archived: archived,
                is_active: !archived,
                registration_enabled: archived ? false : c.registration_enabled,
                archived_at: archived ? new Date().toISOString() : null,
              }
            : c
        )
      );
      setSuccess(res.data?.message || (archived ? `${college.college_name} archived safely.` : `${college.college_name} restored.`));
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} ${college.college_name}`,
          actionDescription: archived
            ? 'Archiving this college pauses new registrations while preserving all historical data, but this college currently has live exam(s).'
            : 'Restoring this college will re-activate campus access.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleArchiveCollege(college, archived, true);
          },
        });
      } else {
        setError(data?.error || 'Archive action failed');
      }
    }
  }

  async function handleConfirmDeleteCollege() {
    if (!deleteCollegeTarget) return;
    setDeletingCollege(true);
    setError('');
    setSuccess('');
    try {
      const res = await deleteAdminCollege(deleteCollegeTarget.id);
      setColleges((prev) => prev.filter((c) => c.id !== deleteCollegeTarget.id));
      setSuccess(res.data?.message || `College "${deleteCollegeTarget.college_name}" deleted.`);
      setDeleteCollegeTarget(null);
    } catch (err: any) {
      const msg = err?.response?.data?.error || 'Could not delete college.';
      setError(msg);
      setDeleteCollegeTarget(null);
    } finally {
      setDeletingCollege(false);
    }
  }

  async function handleConfirmDeleteRosterStudent(force = false, confirmLiveExam = false, explicitTarget?: EnrichedStudent) {
    const target = explicitTarget || deleteRosterStudent?.student;
    if (!target) return;
    setDeletingRosterStudent(true);
    setError('');
    setSuccess('');
    try {
      const res = await deleteAdminStudent(target.id, force, confirmLiveExam);
      if (inspectCollege && inspectCollege.students) {
        const nextStudents = inspectCollege.students.filter((s) => s.id !== target.id);
        const updatedCollege = {
          ...inspectCollege,
          students: nextStudents,
          total_students: Math.max(0, (inspectCollege.total_students || nextStudents.length + 1) - 1),
        };
        setInspectCollege(updatedCollege);
        setColleges((prev) => prev.map((c) => (c.id === updatedCollege.id ? updatedCollege : c)));
      }
      setDeleteRosterStudent(null);
      setLiveConfirm(null);
      setSuccess(res.data?.message || `Student "${target.name}" (${target.roll_number}) deleted permanently.`);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'HAS_LINKED_RECORDS' && !force) {
        setLiveConfirm(null);
        setDeleteRosterStudent({
          student: target,
          warning: data.error,
          hasLinkedRecords: true,
          confirmLiveExam,
        });
      } else if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED' && !confirmLiveExam) {
        setDeleteRosterStudent(null);
        setLiveConfirm({
          actionTitle: `Delete Student ${target.name} (${target.roll_number})`,
          actionDescription: 'Removing this student affects a currently live exam scope. Confirm only to remove all access and records for this student.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleConfirmDeleteRosterStudent(force, true, target);
          },
        });
      } else {
        setLiveConfirm(null);
        setError(data?.error || 'Could not delete student.');
        setDeleteRosterStudent(null);
      }
    } finally {
      setDeletingRosterStudent(false);
    }
  }

  async function handleBulkUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setError('');
    setSuccess('');
    try {
      const formData = new FormData();
      formData.append('file', file);
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
      const res = await axios.post(`${BASE_URL}/api/admin/colleges/import`, formData, {
        withCredentials: true,
        headers: {
          'Content-Type': 'multipart/form-data',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      setSuccess(`Successfully imported ${res.data.inserted || 0} college(s) from Excel!`);
      load();
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to import colleges from Excel spreadsheet.');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  // Quick verify/clear student from inspect modal
  async function handleToggleVerifyStudent(student: EnrichedStudent) {
    try {
      const nextVal = !student.is_verified;
      await api(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        data: { is_verified: nextVal }
      });
      // Update local state in inspected college and list
      if (inspectCollege && inspectCollege.students) {
        const updatedStudents = inspectCollege.students.map(s =>
          s.id === student.id ? { ...s, is_verified: nextVal, live_status: nextVal ? { state: 'cleared' as const, label: 'Cleared & Ready' } : { state: 'pending' as const, label: 'Pending Admin Clearance' } } : s
        );
        const updatedCollege = { ...inspectCollege, students: updatedStudents };
        setInspectCollege(updatedCollege);
        setColleges(prev => prev.map(c => c.id === updatedCollege.id ? updatedCollege : c));
      }
      setSuccess(`Updated verification for ${student.name} (${student.roll_number})`);
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to toggle verification');
    }
  }

  // Quick block/unblock student from inspect modal
  async function handleToggleBlockStudent(student: EnrichedStudent) {
    try {
      const nextVal = !student.is_blocked;
      await api(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        data: { is_blocked: nextVal, block_reason: nextVal ? 'Admin blocked from College Control' : null }
      });
      if (inspectCollege && inspectCollege.students) {
        const updatedStudents = inspectCollege.students.map(s =>
          s.id === student.id ? { ...s, is_blocked: nextVal, live_status: nextVal ? { state: 'blocked' as const, label: 'Blocked by Admin' } : { state: 'pending' as const, label: 'Pending Admin Clearance' } } : s
        );
        const updatedCollege = { ...inspectCollege, students: updatedStudents };
        setInspectCollege(updatedCollege);
        setColleges(prev => prev.map(c => c.id === updatedCollege.id ? updatedCollege : c));
      }
      setSuccess(`${nextVal ? 'Blocked' : 'Unblocked'} candidate ${student.name}`);
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to toggle block status');
    }
  }

  async function handleSaveRosterStudent(e: React.FormEvent) {
    e.preventDefault();
    if (!editingRosterStudent) return;
    setSavingRosterStudent(true);
    setError('');
    try {
      const payload = {
        name: editingRosterStudent.name.trim(),
        roll_number: editingRosterStudent.roll_number.trim().toUpperCase(),
        hall_ticket: editingRosterStudent.roll_number.trim().toUpperCase(),
        email: editingRosterStudent.email.trim().toLowerCase(),
        phone: editingRosterStudent.contact_number.trim(),
        branch: editingRosterStudent.branch.trim().toUpperCase(),
        section: editingRosterStudent.section.trim().toUpperCase(),
        batch: editingRosterStudent.batch.trim(),
        passout_year: Number(editingRosterStudent.passout_year),
        is_verified: editingRosterStudent.is_verified,
      };
      await updateAdminStudent(editingRosterStudent.id, payload);
      if (inspectCollege && inspectCollege.students) {
        const updatedStudents = inspectCollege.students.map((st) =>
          st.id === editingRosterStudent.id
            ? {
                ...st,
                name: payload.name,
                roll_number: payload.roll_number,
                email: payload.email,
                contact_number: payload.phone,
                branch: payload.branch,
                section: payload.section,
                batch: payload.batch,
                passout_year: payload.passout_year,
                is_verified: payload.is_verified,
              }
            : st
        );
        const updatedCollege = { ...inspectCollege, students: updatedStudents };
        setInspectCollege(updatedCollege);
        setColleges((prev) => prev.map((c) => (c.id === updatedCollege.id ? updatedCollege : c)));
      }
      setSuccess(`Updated student ${payload.name} (${payload.roll_number})`);
      setEditingRosterStudent(null);
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to update student record');
    } finally {
      setSavingRosterStudent(false);
    }
  }

  // Export full registered student roster CSV (sorted by Section -> Branch -> Roll Number)
  function exportCollegeStudentsCSV(college: College) {
    const list = [...(college.students || [])].sort((a, b) =>
      String(a.section || 'A').localeCompare(String(b.section || 'A'), undefined, { numeric: true }) ||
      String(a.branch || '').localeCompare(String(b.branch || '')) ||
      String(a.roll_number || '').localeCompare(String(b.roll_number || ''), undefined, { numeric: true })
    );
    if (list.length === 0) {
      alert('No candidates registered under this college yet to export.');
      return;
    }
    const headers = [
      'Roll Number',
      'Candidate Name',
      'Email',
      'Contact Phone',
      'College',
      'Branch',
      'Section',
      'Batch',
      'Passout Year',
      'Student Gate Pass',
      'Candidate Gate Pass',
      'Live State',
      'Live Status Details',
      'Score',
      'Violations',
      'Verified',
      'Blocked',
      'Registered At'
    ];
    const rows = list.map(s => [
      `"${s.roll_number || ''}"`,
      `"${s.name || ''}"`,
      `"${s.email || ''}"`,
      `"${s.contact_number || ''}"`,
      `"${college.college_name}"`,
      `"${s.branch || ''}"`,
      `"${s.section || ''}"`,
      `"${s.batch || ''}"`,
      `"${s.passout_year || ''}"`,
      `"${s.student_gate_pass || ''}"`,
      `"${s.candidate_gate_pass || ''}"`,
      `"${s.live_status?.state || ''}"`,
      `"${(s.live_status?.label || '').replace(/"/g, '""')}"`,
      `"${s.live_status?.score ?? ''}"`,
      `"${s.live_status?.violations ?? 0}"`,
      `"${s.is_verified ? 'YES' : 'NO'}"`,
      `"${s.is_blocked ? 'YES' : 'NO'}"`,
      `"${s.created_at || ''}"`,
    ]);
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `${college.college_code}_candidates_roster.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  // Filtered colleges list for main table
  const filteredColleges = useMemo(() => {
    return colleges.filter(c => {
      if (archiveFilter === 'active' && c.is_archived) return false;
      if (archiveFilter === 'archived' && !c.is_archived) return false;
      if (courseFilter !== 'ALL') {
        const courseBranches = new Set(getBranchesForCourse(courseFilter).map(b => b.code.toUpperCase()));
        const hasCourseBranch =
          (c.branches || []).some(b => courseBranches.has((b.branch_code || '').toUpperCase())) ||
          (c.students || []).some(s => inferCourseFromBranch(s.branch) === courseFilter);
        if (!hasCourseBranch) return false;
      }
      if (!collegeSearch.trim()) return true;
      const q = collegeSearch.toLowerCase().trim();
      return (
        c.college_name.toLowerCase().includes(q) ||
        c.college_code.toLowerCase().includes(q) ||
        (c.city && c.city.toLowerCase().includes(q)) ||
        (c.branches && c.branches.some(b => b.branch_code.toLowerCase().includes(q) || b.branch_name.toLowerCase().includes(q)))
      );
    });
  }, [colleges, collegeSearch, courseFilter, archiveFilter]);

  // Filtered & sorted students for inspect modal (Section -> Branch -> Roll Number)
  const filteredStudents = useMemo(() => {
    if (!inspectCollege || !inspectCollege.students) return [];
    return inspectCollege.students
      .filter(s => {
        if (filterCourse !== 'ALL' && inferCourseFromBranch(s.branch) !== filterCourse) return false;
        if (filterBranch !== 'ALL' && s.branch !== filterBranch) return false;
        if (filterSection !== 'ALL' && s.section !== filterSection) return false;
        if (filterPassoutYear !== 'ALL' && String(s.passout_year) !== filterPassoutYear) return false;
        if (filterLiveStatus !== 'ALL') {
          const state = s.live_status?.state || (s.is_blocked ? 'blocked' : s.is_verified ? 'cleared' : 'pending');
          if (state !== filterLiveStatus.toLowerCase()) return false;
        }
        if (studentSearch.trim()) {
          const q = studentSearch.toLowerCase().trim();
          const matches =
            s.name.toLowerCase().includes(q) ||
            s.roll_number.toLowerCase().includes(q) ||
            s.email.toLowerCase().includes(q) ||
            s.contact_number.toLowerCase().includes(q) ||
            (s.student_gate_pass && s.student_gate_pass.toLowerCase().includes(q)) ||
            s.branch.toLowerCase().includes(q) ||
            s.section.toLowerCase().includes(q) ||
            s.batch.toLowerCase().includes(q);
          if (!matches) return false;
        }
        return true;
      })
      .sort((a, b) =>
        String(a.section || 'A').localeCompare(String(b.section || 'A'), undefined, { numeric: true }) ||
        String(a.branch || '').localeCompare(String(b.branch || '')) ||
        String(a.roll_number || '').localeCompare(String(b.roll_number || ''), undefined, { numeric: true })
      );
  }, [inspectCollege, studentSearch, filterCourse, filterBranch, filterSection, filterPassoutYear, filterLiveStatus]);

  // Overall totals across all loaded colleges
  const totalRegisteredStudents = overallSummary?.total_students ?? colleges.reduce((acc, c) => acc + (c.total_students || c.students?.length || 0), 0);
  const totalLiveInExam = overallSummary?.live_in_exam ?? colleges.reduce((acc, c) => acc + (c.live_status_summary?.in_exam || 0), 0);
  const totalPendingClearance = overallSummary?.pending_clearance ?? colleges.reduce((acc, c) => acc + (c.live_status_summary?.pending_clearance || 0), 0);
  const totalBranchesCount = colleges.reduce((acc, c) => acc + (c.total_branches || c.branches?.length || 0), 0);

  return (
    <div style={{ display: 'flex', minHeight: '100vh', fontFamily: "'Inter', system-ui, sans-serif", background: 'var(--color-bg, #070a14)' }}>
      {/* Sidebar */}
      <AdminSidebar activeTab="colleges" />

      {/* Main Content */}
      <main className="admin-content" style={{ flex: 1, padding: '28px 36px', overflowY: 'auto' }}>
        {/* Top Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24, flexWrap: 'wrap', gap: 14 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <h1 style={{ fontSize: '1.75rem', fontWeight: 800, margin: 0, letterSpacing: '-0.02em', color: 'var(--color-text)', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconBuilding size={24} color="#38BDF8" /> College & Session Control
              </h1>
              <span className="badge badge-primary" style={{ fontSize: '0.75rem', padding: '3px 8px' }}>
                ADMIN SOVEREIGNTY
              </span>
            </div>
            <p className="text-muted text-sm" style={{ margin: 0 }}>
              Centrally govern all college branches, batches, sections, passout years, registration gates, and live candidate activity telemetry.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleBulkUpload}
              accept=".xlsx,.csv"
              style={{ display: 'none' }}
            />
            <button
              id="refresh-colleges-btn"
              className="btn btn-secondary"
              onClick={load}
              disabled={loading}
              title="Refresh live college data and candidate telemetry"
              style={{ background: 'var(--color-surface-2)', color: 'var(--color-text)', border: '1px solid var(--color-border)', display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <IconRefresh size={14} /> Refresh
            </button>
            <button
              id="bulk-import-college-btn"
              className="btn btn-secondary"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
              style={{ background: '#002147', color: '#FFFFFF', border: '1px solid #334155', display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <IconDownload size={14} /> {importing ? 'Importing...' : 'Bulk Import Excel'}
            </button>
            <button id="add-college-btn" className="btn btn-primary" onClick={openAdd} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconPlus size={14} /> Add College
            </button>
          </div>
        </div>

        {/* Alerts */}
        <AnimatePresence>
          {error && (
            <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className="alert alert-error" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span>{error}</span>
              {(error.toLowerCase().includes('expired') || error.toLowerCase().includes('token') || error.toLowerCase().includes('authentication') || error.toLowerCase().includes('session')) && (
                <button
                  type="button"
                  onClick={() => navigate('/admin/login')}
                  className="btn btn-sm btn-primary"
                  style={{ whiteSpace: 'nowrap', padding: '4px 12px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <IconKey size={14} /> Log In
                </button>
              )}
            </motion.div>
          )}
          {success && (
            <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className="alert alert-success" style={{ marginBottom: 16 }} onClick={() => setSuccess('')}>
              {success}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Real-time Telemetry & Intelligence KPI Cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, marginBottom: 24 }}>
          <div className="card card-sm">
            <div className="text-muted text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconBuilding size={13} color="var(--lw-blue-text, #38BDF8)" /> Colleges Configured
            </div>
            <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)' }}>{colleges.length}</div>
            <div className="text-muted text-xs">{colleges.filter(c => c.is_active).length} Active Campuses</div>
          </div>

          <div className="card card-sm" style={{ borderLeft: '3px solid #6366f1' }}>
            <div className="text-muted text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconLayers size={13} color="var(--lw-blue-text, #818CF8)" /> Branches & Batches
            </div>
            <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--lw-blue-text, #818cf8)' }}>{totalBranchesCount}</div>
            <div className="text-muted text-xs">Mapped across campuses</div>
          </div>

          <div className="card card-sm" style={{ borderLeft: '3px solid #38bdf8' }}>
            <div className="text-muted text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconUsers size={13} color="var(--lw-blue-text, #38BDF8)" /> Registered Candidates
            </div>
            <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--lw-blue-text, #38bdf8)' }}>{totalRegisteredStudents}</div>
            <div className="text-muted text-xs">Full student rosters</div>
          </div>

          <div className="card card-sm" style={{ borderLeft: '3px solid #10b981' }}>
            <div className="text-muted text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10B981', display: 'inline-block' }} /> Live in Exam Now
            </div>
            <div style={{ fontSize: '1.9rem', fontWeight: 800, color: '#34d399', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{totalLiveInExam}</span>
              {totalLiveInExam > 0 && <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#10b981', display: 'inline-block', boxShadow: '0 0 10px #10b981' }} />}
            </div>
            <div className="text-muted text-xs">Real-time candidate activity</div>
          </div>

          <div className="card card-sm" style={{ background: 'rgba(15, 23, 42, 0.7)', borderLeft: '3px solid #f59e0b', border: '1px solid rgba(255,255,255,0.08)' }}>
            <div className="text-muted text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconClock size={13} color="#FBBF24" /> Pending Clearance
            </div>
            <div style={{ fontSize: '1.9rem', fontWeight: 800, color: '#fbbf24' }}>{totalPendingClearance}</div>
            <div className="text-muted text-xs">Awaiting admin gate pass</div>
          </div>
        </div>

        {/* Select College & Configure Zero-Disturbance Student Direct Login Options */}
        {colleges.length > 0 && (() => {
          const activeSelCol = colleges.find((c) => String(c.id) === selectedAccessCollegeId) || colleges[0];
          const originUrl = typeof window !== 'undefined' ? window.location.origin : '';
          const directLoginUrl = activeSelCol
            ? `${originUrl}/login?college=${encodeURIComponent(activeSelCol.college_code)}${accessOptions.default_exam_code ? `&exam=${encodeURIComponent(accessOptions.default_exam_code)}` : ''}`
            : '';
          const directExamUrl = activeSelCol
            ? `${originUrl}/enter-exam?college=${encodeURIComponent(activeSelCol.college_code)}${accessOptions.default_exam_code ? `&code=${encodeURIComponent(accessOptions.default_exam_code)}` : ''}`
            : '';
          return (
            <section
              style={{
                marginBottom: 24,
                padding: '20px 24px',
                borderRadius: 14,
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(15, 23, 42, 0.92) 100%)',
                border: '1.5px solid rgba(56, 189, 248, 0.35)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
                <div>
                  <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#34D399', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                    College Selection · Direct Student Login &amp; Zero-Disturbance Options
                  </div>
                  <h2 style={{ margin: '2px 0 0', fontSize: '1.15rem', fontWeight: 800, color: '#F8FAFC' }}>
                    Select College to Configure Direct Student Access
                  </h2>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    aria-label="Select college for direct student login options"
                    className="form-input form-input-sm"
                    value={selectedAccessCollegeId}
                    onChange={(e) => setSelectedAccessCollegeId(e.target.value)}
                    style={{ minWidth: 260, background: '#0B1536', border: '1px solid rgba(56,189,248,0.45)', color: '#F8FAFC', fontWeight: 700 }}
                  >
                    {colleges.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.college_name} ({c.college_code})
                      </option>
                    ))}
                  </select>

                  {activeSelCol && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => navigate(`/admin/hierarchy?college=${activeSelCol.id}`)}
                      style={{ borderColor: 'rgba(234, 168, 18, 0.45)', color: '#FDE68A' }}
                    >
                      <IconLayers size={13} /> Manage Sections
                    </button>
                  )}
                </div>
              </div>

              {accessLoading ? (
                <div className="text-muted text-xs" style={{ padding: '8px 0' }}>Loading college direct-login options...</div>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10, marginBottom: 14 }}>
                    {[
                      { key: 'direct_login_enabled' as const, title: 'Direct Campus Login (OFF by default)', desc: 'Enable campus-scoped sign-in link (still requires Password or OTP)' },
                      { key: 'auto_verify_on_login' as const, title: 'Auto-Verify Email on Verified Login', desc: 'Auto-clear email verification flag after valid Password/OTP authentication' },
                      { key: 'allow_direct_exam_entry' as const, title: 'Campus Exam Code Pre-Fill', desc: 'Allow pre-filling the default exam code after Password/OTP login' },
                      { key: 'skip_email_otp_gate' as const, title: 'Skip Extra Email OTP Prompt', desc: 'Skip repeated email OTP gates once authenticated with password' },
                    ].map((opt) => (
                      <label
                        key={opt.key}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 10,
                          padding: '10px 12px',
                          borderRadius: 10,
                          background: accessOptions[opt.key] ? 'rgba(16, 185, 129, 0.10)' : 'rgba(255,255,255,0.03)',
                          border: accessOptions[opt.key] ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(255,255,255,0.08)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={accessOptions[opt.key]}
                          onChange={(e) => setAccessOptions((prev) => ({ ...prev, [opt.key]: e.target.checked }))}
                          style={{ marginTop: 3, width: 16, height: 16, accentColor: '#10B981' }}
                        />
                        <div>
                          <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#F8FAFC' }}>{opt.title}</div>
                          <div style={{ fontSize: '0.73rem', color: '#94A3B8', lineHeight: 1.4 }}>{opt.desc}</div>
                        </div>
                      </label>
                    ))}

                    <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#FDE68A', marginBottom: 6 }}>
                        Default Exam Code (Optional)
                      </label>
                      <input
                        type="text"
                        className="form-input form-input-sm"
                        placeholder="e.g. VRSEC-CSE-01"
                        value={accessOptions.default_exam_code}
                        onChange={(e) => setAccessOptions((prev) => ({ ...prev, default_exam_code: e.target.value.toUpperCase() }))}
                        style={{ width: '100%', fontFamily: 'monospace', background: '#050B22', color: '#FFD000' }}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      {directLoginUrl && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            navigator.clipboard.writeText(directLoginUrl);
                            setCopiedAccessLink('login');
                            setTimeout(() => setCopiedAccessLink(null), 2500);
                          }}
                          style={{ fontSize: '0.76rem' }}
                        >
                          {copiedAccessLink === 'login' ? 'Copied Direct Login Link!' : `Copy Direct Student Login Link (${activeSelCol?.college_code})`}
                        </button>
                      )}
                      {directExamUrl && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            navigator.clipboard.writeText(directExamUrl);
                            setCopiedAccessLink('exam');
                            setTimeout(() => setCopiedAccessLink(null), 2500);
                          }}
                          style={{ fontSize: '0.76rem', color: '#38BDF8', borderColor: 'rgba(56,189,248,0.35)' }}
                        >
                          {copiedAccessLink === 'exam' ? 'Copied Exam Entry Link!' : 'Copy Direct Exam Entry Link'}
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={verifyingCollegeStudents}
                        onClick={handleVerifyAllCollegeStudents}
                        style={{ background: 'rgba(16, 185, 129, 0.14)', borderColor: 'rgba(16, 185, 129, 0.4)', color: '#34D399', fontWeight: 700 }}
                      >
                        {verifyingCollegeStudents ? 'Verifying...' : '1-Click Clear All Students in College'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={accessSaving}
                        onClick={handleSaveAccessOptions}
                        style={{ fontWeight: 800 }}
                      >
                        {accessSaving ? 'Saving...' : 'Save Direct Login Options'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>
          );
        })()}

        {/* Unified Search, Filter & Real Count Toolbar */}
        {(() => {
          const collegeTotalPages = Math.max(1, Math.ceil(filteredColleges.length / COLLEGE_PAGE_SIZE));
          const safeCollegePage = Math.min(page, collegeTotalPages);
          const paginatedColleges = filteredColleges.slice((safeCollegePage - 1) * COLLEGE_PAGE_SIZE, safeCollegePage * COLLEGE_PAGE_SIZE);

          return (
            <>
              <PortalTableToolbar
                searchValue={collegeSearch}
                onSearchChange={(val) => { setCollegeSearch(val); setPage(1); }}
                searchPlaceholder="Search colleges by name, code, branch, or city..."
                searchInputId="search-college-input"
                totalItems={colleges.length}
                filteredItems={filteredColleges.length}
                page={safeCollegePage}
                pageSize={COLLEGE_PAGE_SIZE}
                itemLabel="colleges"
                hasActiveFilters={courseFilter !== 'ALL' || archiveFilter !== 'active'}
                onResetFilters={() => { setCollegeSearch(''); setCourseFilter('ALL'); setArchiveFilter('active'); setPage(1); }}
                onRefresh={load}
                refreshing={loading}
                filters={(
                  <>
                    <select
                      aria-label="Filter colleges by course"
                      className="form-input form-input-sm"
                      value={courseFilter}
                      onChange={e => { setCourseFilter(e.target.value); setPage(1); }}
                      style={{ width: 'auto', minWidth: 180, background: 'rgba(15, 23, 42, 0.8)', border: '1px solid rgba(255,255,255,0.1)' }}
                    >
                      <option value="ALL">All Courses</option>
                      {COURSE_OPTIONS.map(c => (
                        <option key={c.value} value={c.value}>{c.label} — {c.fullName}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter colleges by archive status"
                      className="form-input form-input-sm"
                      value={archiveFilter}
                      onChange={e => { setArchiveFilter(e.target.value as 'active' | 'archived' | 'all'); setPage(1); }}
                      style={{ width: 'auto', minWidth: 150, background: 'rgba(15, 23, 42, 0.8)', border: '1px solid rgba(255,255,255,0.1)' }}
                    >
                      <option value="active">Active Colleges</option>
                      <option value="archived">Archived Only</option>
                      <option value="all">All Colleges</option>
                    </select>
                  </>
                )}
              />

              {/* Colleges Table */}
              {loading ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {[1, 2, 3, 4].map(i => <div key={i} className="skeleton" style={{ height: 68, borderRadius: 10 }} />)}
                </div>
              ) : filteredColleges.length === 0 ? (
                <div className="card text-center" style={{ padding: 60, background: 'rgba(15, 23, 42, 0.6)' }}>
                  <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center' }}>
                    <IconBuilding size={48} color="#64748B" />
                  </div>
                  <p className="font-bold mb-1" style={{ color: '#f8fafc' }}>
                    {collegeSearch ? 'No colleges match your search' : 'No colleges added yet'}
                  </p>
                  <p className="text-muted text-sm mb-2">
                    {collegeSearch ? 'Try a different college name or code.' : 'Add your first college to start managing branches, batches, and candidate sessions.'}
                  </p>
                  {!collegeSearch && <button className="btn btn-primary" onClick={openAdd}>Add First College</button>}
                </div>
              ) : (
                <>
                  <div style={{ overflowX: 'auto', background: 'rgba(15, 23, 42, 0.6)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)' }}>
                    <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>COLLEGE NAME & DETAILS</th>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>CODE</th>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>BRANCHES & BATCHES</th>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>SECTIONS</th>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>PASSOUT YEARS</th>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>REGISTERED & LIVE STATUS</th>
                          <th style={{ padding: '14px 16px', textAlign: 'left', fontSize: '0.8rem', color: '#94a3b8' }}>REGISTRATION GATE</th>
                          <th style={{ padding: '14px 16px', textAlign: 'right', fontSize: '0.8rem', color: '#94a3b8' }}>ADMIN ACTIONS</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paginatedColleges.map(college => {
                          const branches = college.branches || [];
                          const sections = college.sections || [];
                          const passoutYears = college.passout_years || [];
                  const liveSummary = college.live_status_summary || { in_exam: 0, in_lobby: 0, cleared_ready: 0, pending_clearance: 0, completed: 0, blocked: 0 };
                  const totalStudents = college.total_students ?? college.students?.length ?? 0;

                  return (
                    <tr key={college.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      {/* Name & Contact */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.95rem', color: '#f8fafc' }}>{college.college_name}</div>
                          {college.is_archived && (
                            <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '2px 7px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.18)', color: '#FBBF24', border: '1px solid rgba(245, 158, 11, 0.4)' }}>
                              ARCHIVED
                            </span>
                          )}
                        </div>
                        <div className="text-muted text-xs" style={{ marginTop: 2 }}>
                          {college.city ? `${college.city}, ${college.state || 'AP'}` : college.state || 'Andhra Pradesh'}
                          {college.contact_phone && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 6 }}>
                              • <IconPhone size={10} /> {college.contact_phone}
                            </span>
                          )}
                        </div>
                        {college.contact_email && (
                          <div className="text-muted text-xs" style={{ color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                            <IconMail size={10} /> {college.contact_email}
                          </div>
                        )}
                      </td>

                      {/* Code */}
                      <td style={{ padding: '14px 16px' }}>
                        <span style={{ fontFamily: 'monospace', background: 'rgba(99, 102, 241, 0.15)', color: '#a5b4fc', borderRadius: 6, padding: '3px 8px', fontSize: '0.82rem', fontWeight: 700, border: '1px solid rgba(99, 102, 241, 0.3)' }}>
                          {college.college_code}
                        </span>
                      </td>

                      {/* Branches & Batches */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {branches.slice(0, 3).map(b => (
                              <span
                                key={b.branch_code}
                                style={{
                                  fontSize: '0.72rem',
                                  padding: '2px 6px',
                                  borderRadius: 4,
                                  background: 'rgba(56, 189, 248, 0.12)',
                                  color: '#38bdf8',
                                  border: '1px solid rgba(56, 189, 248, 0.25)',
                                  fontWeight: 600,
                                }}
                              >
                                {b.branch_code} ({b.batch_count || 1} {b.batch_count === 1 ? 'batch' : 'batches'})
                              </span>
                            ))}
                            {branches.length > 3 && (
                              <span style={{ fontSize: '0.72rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.06)', color: '#94a3b8' }}>
                                +{branches.length - 3} more
                              </span>
                            )}
                          </div>
                          <div className="text-muted text-xs">
                            {branches.length} branch(es) • {college.total_batches || college.batches?.length || 1} batch(es)
                          </div>
                        </div>
                      </td>

                      {/* Sections */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: 160 }}>
                          {sections.slice(0, 4).map(sec => (
                            <span
                              key={sec}
                              style={{
                                fontSize: '0.72rem',
                                padding: '2px 6px',
                                borderRadius: 4,
                                background: 'rgba(168, 85, 247, 0.12)',
                                color: '#c084fc',
                                border: '1px solid rgba(168, 85, 247, 0.25)',
                                fontWeight: 600,
                              }}
                            >
                              Sec {sec}
                            </span>
                          ))}
                          {sections.length > 4 && (
                            <span style={{ fontSize: '0.72rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.06)', color: '#94a3b8' }}>
                              +{sections.length - 4}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Passout Years */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {passoutYears.map(yr => (
                            <span
                              key={yr}
                              style={{
                                fontSize: '0.72rem',
                                padding: '2px 6px',
                                borderRadius: 4,
                                background: 'rgba(234, 179, 8, 0.12)',
                                color: '#facc15',
                                border: '1px solid rgba(234, 179, 8, 0.25)',
                                fontWeight: 600,
                              }}
                            >
                              {yr}
                            </span>
                          ))}
                        </div>
                      </td>

                      {/* Registered Students & Live Telemetry */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#f1f5f9', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <IconUsers size={12} color="#38BDF8" /> {totalStudents} Registered
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {liveSummary.in_exam > 0 ? (
                              <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', fontWeight: 700, border: '1px solid rgba(16, 185, 129, 0.4)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#34d399', display: 'inline-block' }} /> {liveSummary.in_exam} In Exam
                              </span>
                            ) : null}
                            {liveSummary.pending_clearance > 0 ? (
                              <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.2)', color: '#fbbf24', fontWeight: 600, border: '1px solid rgba(245, 158, 11, 0.3)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <IconClock size={10} color="#FBBF24" /> {liveSummary.pending_clearance} Pending
                              </span>
                            ) : null}
                            {liveSummary.cleared_ready > 0 ? (
                              <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(99, 102, 241, 0.2)', color: '#818cf8', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <IconCheck size={10} color="#818CF8" /> {liveSummary.cleared_ready} Cleared
                              </span>
                            ) : null}
                            {liveSummary.completed > 0 ? (
                              <span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.06)', color: '#94a3b8', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <IconCheck size={10} color="#94A3B8" /> {liveSummary.completed} Done
                              </span>
                            ) : null}
                            {totalStudents === 0 && (
                              <span className="text-muted text-xs">No candidates yet</span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Registration Enabled Toggle */}
                      <td style={{ padding: '14px 16px' }}>
                        <button
                          id={`toggle-reg-college-${college.id}`}
                          type="button"
                          onClick={() => handleToggleRegistration(college)}
                          className={`badge ${college.registration_enabled !== false ? 'badge-success' : 'badge-neutral'}`}
                          style={{
                            cursor: 'pointer',
                            border: '1px solid currentColor',
                            padding: '4px 10px',
                            fontSize: '0.76rem',
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}
                          title="Click to enable/disable student registration portal access for this college"
                        >
                          {college.registration_enabled !== false ? <><IconCheck size={11} color="#10B981" /> Gate Open</> : <><IconCross size={11} color="#EF4444" /> Gate Closed</>}
                        </button>
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          {/* Deep Inspector Button */}
                          <button
                            id={`inspect-college-${college.id}`}
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setInspectCollege(college);
                              setInspectTab('branches');
                            }}
                            style={{
                              background: 'linear-gradient(135deg, #4f46e5, #06b6d4)',
                              border: 'none',
                              color: '#ffffff',
                              fontWeight: 700,
                              fontSize: '0.78rem',
                              padding: '5px 12px',
                              boxShadow: '0 2px 8px rgba(79, 70, 229, 0.35)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5
                            }}
                            title="Inspect branches, batches, sections, passout years, and live candidate activity"
                          >
                            <IconSearch size={12} /> Inspect Roster & Sections
                          </button>

                          <button
                            id={`hierarchy-college-${college.id}`}
                            className="btn btn-secondary btn-sm"
                            onClick={() => navigate(`/admin/hierarchy?college=${college.id}`)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4, borderColor: 'rgba(234, 168, 18, 0.35)', color: '#FDE68A' }}
                            title="Configure courses, cohorts, sections & batches for this college"
                          >
                            <IconLayers size={12} /> Sections
                          </button>

                          <button
                            id={`view-college-${college.id}`}
                            className="btn btn-secondary btn-sm"
                            onClick={() => setViewingCollege(college)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4, borderColor: 'rgba(56, 189, 248, 0.35)', color: '#38BDF8' }}
                            title="View full college details"
                          >
                            <IconEye size={12} color="#38BDF8" /> View
                          </button>

                          <button
                            id={`edit-college-${college.id}`}
                            className="btn btn-secondary btn-sm"
                            onClick={() => openEdit(college)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <IconEdit size={12} /> Edit
                          </button>

                          <button
                            id={`toggle-college-${college.id}`}
                            className={`btn btn-sm ${college.is_active ? 'btn-danger' : 'btn-secondary'}`}
                            onClick={() => handleToggle(college)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px' }}
                          >
                            {college.is_active ? 'Disable' : 'Enable'}
                          </button>

                          <button
                            id={`exam-codes-college-${college.id}`}
                            className="btn btn-ghost btn-sm"
                            onClick={() => navigate(`/admin/exam-codes?college=${college.id}`)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            title="Manage exam codes for this college"
                          >
                            <IconKey size={12} /> Codes
                          </button>

                          <button
                            id={`create-exam-college-${college.id}`}
                            className="btn btn-secondary btn-sm"
                            onClick={() => navigate(`/admin/create-exam?college=${college.id}`)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4, borderColor: 'rgba(16,185,129,0.35)', color: '#6EE7B7' }}
                            title="Auto-allocate a new multi-section exam for this college"
                          >
                            <IconPlus size={12} /> Create Exam
                          </button>

                          <button
                            id={`students-college-${college.id}`}
                            className="btn btn-ghost btn-sm"
                            onClick={() => navigate(`/admin/students?college=${college.id}`)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            title="Manage roster and bulk import for this college"
                          >
                            <IconUsers size={12} /> Students
                          </button>

                          <button
                            id={`archive-college-${college.id}`}
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleArchiveCollege(college, !college.is_archived)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', color: college.is_archived ? '#4ade80' : '#fbbf24', borderColor: college.is_archived ? 'rgba(74,222,128,0.35)' : 'rgba(251,191,36,0.35)' }}
                            title={college.is_archived ? 'Restore archived college' : 'Archive college safely (no data deleted)'}
                          >
                            {college.is_archived ? 'Restore' : 'Archive'}
                          </button>

                          <button
                            id={`delete-college-${college.id}`}
                            className="btn btn-secondary btn-sm"
                            onClick={() => setDeleteCollegeTarget(college)}
                            style={{ fontSize: '0.78rem', padding: '5px 10px', color: '#FCA5A5', borderColor: 'rgba(239,68,68,0.4)' }}
                            title="Delete unused college permanently (blocked if students or exams exist)"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    page={safeCollegePage}
                    pageSize={COLLEGE_PAGE_SIZE}
                    totalItems={filteredColleges.length}
                    onPageChange={setPage}
                    itemLabel="colleges"
                  />
                </>
              )}
            </>
          );
        })()}
      </main>

      {/* ──────────────────────────────────────────────────────────── */}
      {/* ── COLLEGE DEEP-DIVE INSPECTOR MODAL ── */}
      {/* ──────────────────────────────────────────────────────────── */}
      <AnimatePresence>
        {inspectCollege && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="modal-overlay"
            style={{ zIndex: 1200, padding: 16 }}
            onClick={() => setInspectCollege(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="modal"
              style={{
                maxWidth: 1180,
                width: '96vw',
                maxHeight: '92vh',
                overflowY: 'auto',
                padding: '28px 32px',
                background: 'rgba(10, 15, 30, 0.98)',
                border: '1px solid rgba(255,255,255,0.12)',
                boxShadow: '0 25px 50px -12px rgba(0,0,0,0.85)',
                borderRadius: 16
              }}
              onClick={e => e.stopPropagation()}
            >
              {/* Modal Top Bar */}
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 20, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 16, flexWrap: 'wrap', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h2 style={{ fontSize: '1.45rem', fontWeight: 800, margin: 0, color: '#f8fafc', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <IconBuilding size={20} color="#38BDF8" /> {inspectCollege.college_name}
                    </h2>
                    <span style={{ fontFamily: 'monospace', background: 'rgba(99, 102, 241, 0.2)', color: '#a5b4fc', borderRadius: 6, padding: '3px 10px', fontSize: '0.85rem', fontWeight: 700, border: '1px solid rgba(99, 102, 241, 0.4)' }}>
                      GR-{inspectCollege.college_code}
                    </span>
                    <span className={`badge ${inspectCollege.registration_enabled !== false ? 'badge-success' : 'badge-neutral'}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {inspectCollege.registration_enabled !== false ? <><IconCheck size={11} color="#10B981" /> Student Registration Active</> : <><IconCross size={11} color="#EF4444" /> Registration Suspended</>}
                    </span>
                  </div>
                  <div className="text-muted text-xs" style={{ marginTop: 4 }}>
                    {inspectCollege.city ? `${inspectCollege.city}, ${inspectCollege.state}` : inspectCollege.state}
                    {inspectCollege.contact_phone && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 6 }}>
                        • <IconPhone size={10} /> {inspectCollege.contact_phone}
                      </span>
                    )}
                    {inspectCollege.contact_email && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 6 }}>
                        • <IconMail size={10} /> {inspectCollege.contact_email}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      const cid = inspectCollege.id;
                      setInspectCollege(null);
                      navigate(`/admin/hierarchy?college=${cid}`);
                    }}
                    style={{ background: '#002147', border: '1px solid #EAA812', color: '#FDE68A', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    title="Manage courses, branches, and college sections in Hierarchy Control"
                  >
                    <IconLayers size={13} /> Manage Sections & Courses
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => exportCollegeStudentsCSV(inspectCollege)}
                    style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    title="Export complete roster of all registered candidates with contacts, batches, and live status"
                  >
                    <IconDownload size={13} /> Export Roster CSV
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => setInspectCollege(null)}
                    style={{ fontSize: '1.2rem', padding: '4px 8px', lineHeight: 1 }}
                  >
                    <IconCross size={16} />
                  </button>
                </div>
              </div>

              {/* Quick KPI Strip inside modal */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 10, marginBottom: 20 }}>
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div className="text-muted text-xs">Total Branches</div>
                  <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#818cf8' }}>
                    {inspectCollege.total_branches || inspectCollege.branches?.length || 0}
                  </div>
                </div>
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div className="text-muted text-xs">Total Batches</div>
                  <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#38bdf8' }}>
                    {inspectCollege.total_batches || inspectCollege.batches?.length || 1}
                  </div>
                </div>
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div className="text-muted text-xs">Total Sections</div>
                  <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#c084fc' }}>
                    {inspectCollege.total_sections || inspectCollege.sections?.length || 1}
                  </div>
                </div>
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div className="text-muted text-xs">Registered Students</div>
                  <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#f1f5f9' }}>
                    {inspectCollege.total_students || inspectCollege.students?.length || 0}
                  </div>
                </div>
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.25)' }}>
                  <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#34d399', display: 'inline-block' }} /> Live In Exam
                  </div>
                  <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#34d399' }}>
                    {inspectCollege.live_status_summary?.in_exam || 0}
                  </div>
                </div>
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.25)' }}>
                  <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <IconClock size={11} color="#FBBF24" /> Pending Clearance
                  </div>
                  <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#fbbf24' }}>
                    {inspectCollege.live_status_summary?.pending_clearance || 0}
                  </div>
                </div>
              </div>

              {/* Inspector Tabs Navigation */}
              <div style={{ display: 'flex', gap: 6, borderBottom: '1px solid rgba(255,255,255,0.08)', marginBottom: 20 }}>
                <button
                  type="button"
                  onClick={() => setInspectTab('branches')}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px 8px 0 0',
                    border: 'none',
                    background: inspectTab === 'branches' ? 'rgba(99, 102, 241, 0.2)' : 'transparent',
                    color: inspectTab === 'branches' ? '#a5b4fc' : '#94a3b8',
                    borderBottom: inspectTab === 'branches' ? '2px solid #6366f1' : '2px solid transparent',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <IconLayers size={14} /> Branches & Batches Matrix ({inspectCollege.branches?.length || 0})
                </button>

                <button
                  type="button"
                  onClick={() => setInspectTab('passout')}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px 8px 0 0',
                    border: 'none',
                    background: inspectTab === 'passout' ? 'rgba(99, 102, 241, 0.2)' : 'transparent',
                    color: inspectTab === 'passout' ? '#a5b4fc' : '#94a3b8',
                    borderBottom: inspectTab === 'passout' ? '2px solid #6366f1' : '2px solid transparent',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <IconGraduation size={14} /> Passout Years & Graduation Classes
                </button>

                <button
                  type="button"
                  onClick={() => setInspectTab('live')}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px 8px 0 0',
                    border: 'none',
                    background: inspectTab === 'live' ? 'rgba(16, 185, 129, 0.2)' : 'transparent',
                    color: inspectTab === 'live' ? '#34d399' : '#94a3b8',
                    borderBottom: inspectTab === 'live' ? '2px solid #10b981' : '2px solid transparent',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <IconRadio size={14} color="#34D399" /> Live Candidate Telemetry ({inspectCollege.live_status_summary?.in_exam || 0} active)
                </button>

                <button
                  type="button"
                  onClick={() => setInspectTab('students')}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px 8px 0 0',
                    border: 'none',
                    background: inspectTab === 'students' ? 'rgba(99, 102, 241, 0.2)' : 'transparent',
                    color: inspectTab === 'students' ? '#a5b4fc' : '#94a3b8',
                    borderBottom: inspectTab === 'students' ? '2px solid #6366f1' : '2px solid transparent',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <IconUsers size={14} /> Registered Candidate Roster ({inspectCollege.students?.length || 0})
                </button>
              </div>

              {/* ────────────────────────────────────────────── */}
              {/* TAB 1: BRANCHES & BATCHES MATRIX */}
              {/* ────────────────────────────────────────────── */}
              {inspectTab === 'branches' && (
                <div>
                  <div style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <p className="text-muted text-xs" style={{ margin: 0 }}>
                      Complete branch hierarchy, batches allocated, section mapping, and live active candidates.
                    </p>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
                    {(inspectCollege.branches || []).map(b => (
                      <div
                        key={b.branch_code}
                        style={{
                          background: 'rgba(255,255,255,0.03)',
                          border: '1px solid rgba(255,255,255,0.08)',
                          borderRadius: 12,
                          padding: '18px 20px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 12
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '0.9rem', fontWeight: 800, background: 'rgba(56, 189, 248, 0.2)', color: '#38bdf8', padding: '3px 8px', borderRadius: 6, border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                                {b.branch_code}
                              </span>
                              <span style={{ fontSize: '0.72rem', fontWeight: 700, background: 'rgba(234, 168, 18, 0.16)', color: '#FDE68A', padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(234, 168, 18, 0.3)' }}>
                                {inferCourseFromBranch(b.branch_code)}
                              </span>
                            </div>
                            <div style={{ fontWeight: 700, fontSize: '1rem', color: '#f8fafc', marginTop: 6 }}>
                              {b.branch_name}
                            </div>
                          </div>

                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontWeight: 800, fontSize: '1.25rem', color: '#f1f5f9' }}>
                              {b.student_count}
                            </div>
                            <div className="text-muted text-xs">Candidates</div>
                          </div>
                        </div>

                        {/* Batch Details */}
                        <div style={{ background: 'rgba(0,0,0,0.2)', padding: '10px 12px', borderRadius: 8 }}>
                          <div style={{ fontSize: '0.75rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>
                            Batches ({b.batch_count || b.batches.length || 1})
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {b.batches.map(bat => (
                              <span key={bat} style={{ fontSize: '0.74rem', padding: '2px 8px', borderRadius: 4, background: 'rgba(99, 102, 241, 0.15)', color: '#c7d2fe', fontWeight: 600 }}>
                                Batch {bat}
                              </span>
                            ))}
                          </div>
                        </div>

                        {/* Section Details */}
                        <div style={{ background: 'rgba(0,0,0,0.2)', padding: '10px 12px', borderRadius: 8 }}>
                          <div style={{ fontSize: '0.75rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>
                            Sections ({b.section_count || b.sections.length || 1})
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {b.sections.map(sec => (
                              <span key={sec} style={{ fontSize: '0.74rem', padding: '2px 8px', borderRadius: 4, background: 'rgba(168, 85, 247, 0.15)', color: '#e9d5ff', fontWeight: 600 }}>
                                Sec {sec}
                              </span>
                            ))}
                          </div>
                        </div>

                        {/* Passout Years Covered */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                          <div className="text-muted text-xs">
                            Graduating: {b.passout_years.join(', ') || '2026–2030'}
                          </div>
                          {b.live_active_count > 0 ? (
                            <span style={{ fontSize: '0.72rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#34d399', display: 'inline-block' }} /> {b.live_active_count} In Exam
                            </span>
                          ) : (
                            <span className="text-muted text-xs">0 active now</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ────────────────────────────────────────────── */}
              {/* TAB 2: PASSOUT YEARS & GRADUATION CLASSES */}
              {/* ────────────────────────────────────────────── */}
              {inspectTab === 'passout' && (
                <div>
                  <p className="text-muted text-xs" style={{ marginBottom: 16 }}>
                    Distribution of candidates by graduating passout year (dynamic admin-configured years), their branches, and exam readiness.
                  </p>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
                    {Array.from(new Set([
                      ...((inspectCollege as any).passing_years || []),
                      ...((inspectCollege as any).selected_years || []),
                      ...(inspectCollege.students || []).map(s => Number(s.passout_year || s.year_of_passing)).filter(n => Number.isFinite(n) && n > 1990),
                      2025, 2026, 2027, 2028, 2029, 2030, 2031, 2032,
                    ])).sort((a, b) => a - b).map(yr => {
                      const yrStudents = (inspectCollege.students || []).filter(s => s.passout_year === yr || s.year_of_passing === yr);
                      const yrBranches = Array.from(new Set(yrStudents.map(s => s.branch)));
                      const yrActive = yrStudents.filter(s => s.live_status?.state === 'in_exam').length;
                      const yrCleared = yrStudents.filter(s => s.is_verified).length;

                      return (
                        <div
                          key={yr}
                          style={{
                            background: yrStudents.length > 0 ? 'rgba(234, 179, 8, 0.05)' : 'rgba(255,255,255,0.02)',
                            border: yrStudents.length > 0 ? '1px solid rgba(234, 179, 8, 0.25)' : '1px solid rgba(255,255,255,0.06)',
                            borderRadius: 12,
                            padding: '16px 18px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: '1.2rem', fontWeight: 800, color: '#facc15' }}>{yr}</span>
                              <span style={{ fontSize: '0.72rem', background: 'rgba(255,255,255,0.08)', padding: '2px 6px', borderRadius: 4, color: '#94a3b8' }}>
                                Class of {yr}
                              </span>
                            </div>
                            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#f8fafc' }}>
                              {yrStudents.length}
                            </div>
                          </div>

                          <div className="text-muted text-xs">
                            {yrBranches.length > 0
                              ? `Branches: ${yrBranches.join(', ')}`
                              : 'No registered candidates yet'}
                          </div>

                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                            {yrActive > 0 && (
                              <span style={{ fontSize: '0.72rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#34d399', display: 'inline-block' }} /> {yrActive} in exam
                              </span>
                            )}
                            <span style={{ fontSize: '0.72rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(99, 102, 241, 0.15)', color: '#a5b4fc', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconCheck size={10} color="#A5B4FC" /> {yrCleared} cleared
                            </span>
                            <span style={{ fontSize: '0.72rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconClock size={10} color="#FBBF24" /> {yrStudents.length - yrCleared} pending
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ────────────────────────────────────────────── */}
              {/* TAB 3: LIVE CANDIDATE ACTIVITY TELEMETRY */}
              {/* ────────────────────────────────────────────── */}
              {inspectTab === 'live' && (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 20 }}>
                    <div style={{ padding: '14px 16px', borderRadius: 10, background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                      <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10B981', display: 'inline-block' }} /> TAKING ACTIVE EXAM NOW
                      </div>
                      <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#34d399', marginTop: 4 }}>
                        {inspectCollege.live_status_summary?.in_exam || 0}
                      </div>
                      <div className="text-muted text-xs">Real-time interactive session</div>
                    </div>

                    <div style={{ padding: '14px 16px', borderRadius: 10, background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                      <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconClock size={12} color="#FBBF24" /> PENDING ADMIN CLEARANCE
                      </div>
                      <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#fbbf24', marginTop: 4 }}>
                        {inspectCollege.live_status_summary?.pending_clearance || 0}
                      </div>
                      <div className="text-muted text-xs">Needs admin approval to test</div>
                    </div>

                    <div style={{ padding: '14px 16px', borderRadius: 10, background: 'rgba(99, 102, 241, 0.12)', border: '1px solid rgba(99, 102, 241, 0.3)' }}>
                      <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconCheck size={12} color="#818CF8" /> CLEARED & READY IN LOBBY
                      </div>
                      <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#818cf8', marginTop: 4 }}>
                        {inspectCollege.live_status_summary?.cleared_ready || 0}
                      </div>
                      <div className="text-muted text-xs">Gate pass validated</div>
                    </div>

                    <div style={{ padding: '14px 16px', borderRadius: 10, background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                      <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconCheck size={12} color="#38BDF8" /> EXAM COMPLETED & SUBMITTED
                      </div>
                      <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#38bdf8', marginTop: 4 }}>
                        {inspectCollege.live_status_summary?.completed || 0}
                      </div>
                      <div className="text-muted text-xs">Scores recorded</div>
                    </div>

                    <div style={{ padding: '14px 16px', borderRadius: 10, background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
                      <div className="text-muted text-xs" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconStop size={12} color="#EF4444" /> BLOCKED CANDIDATES
                      </div>
                      <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#f87171', marginTop: 4 }}>
                        {inspectCollege.live_status_summary?.blocked || 0}
                      </div>
                      <div className="text-muted text-xs">Access denied by admin</div>
                    </div>
                  </div>

                  {/* Active candidate stream */}
                  <h4 style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: 10, color: '#f8fafc' }}>
                    Live Activity Stream
                  </h4>

                  {((inspectCollege.students || []).filter(s => s.live_status?.state === 'in_exam' || s.live_status?.state === 'completed')).length === 0 ? (
                    <div style={{ padding: 30, textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'center' }}>
                        <IconRadio size={28} color="#64748B" />
                      </div>
                      <p className="text-muted text-sm" style={{ margin: 0 }}>
                        No candidates currently taking an active exam session right now.
                      </p>
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto', background: 'rgba(0,0,0,0.2)', borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.03)' }}>
                            <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '0.76rem', color: '#94a3b8' }}>CANDIDATE</th>
                            <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '0.76rem', color: '#94a3b8' }}>BRANCH / SEC</th>
                            <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '0.76rem', color: '#94a3b8' }}>EXAM CODE</th>
                            <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '0.76rem', color: '#94a3b8' }}>CURRENT PROGRESS / QUESTION</th>
                            <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '0.76rem', color: '#94a3b8' }}>VIOLATIONS</th>
                            <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '0.76rem', color: '#94a3b8' }}>LIVE SCORE</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(inspectCollege.students || [])
                            .filter(s => s.live_status?.state === 'in_exam' || s.live_status?.state === 'completed')
                            .map(s => (
                              <tr key={s.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                <td style={{ padding: '10px 14px' }}>
                                  <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#f1f5f9' }}>{s.name}</div>
                                  <div className="font-mono text-muted text-xs">{s.roll_number}</div>
                                </td>
                                <td style={{ padding: '10px 14px' }}>
                                  <span style={{ fontSize: '0.74rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
                                    {s.branch} • Sec {s.section}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 14px', fontFamily: 'monospace', fontSize: '0.82rem', color: '#a5b4fc' }}>
                                  {s.live_status?.exam_code || 'EXAM-PORTAL'}
                                </td>
                                <td style={{ padding: '10px 14px' }}>
                                  <span style={{
                                    fontSize: '0.74rem',
                                    padding: '3px 8px',
                                    borderRadius: 4,
                                    background: s.live_status?.state === 'in_exam' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.06)',
                                    color: s.live_status?.state === 'in_exam' ? '#34d399' : '#94a3b8',
                                    fontWeight: 700
                                  }}>
                                    {s.live_status?.label}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 14px' }}>
                                  <span style={{
                                    color: (s.live_status?.violations || 0) > 0 ? '#f87171' : '#34d399',
                                    fontWeight: 700,
                                    fontSize: '0.82rem'
                                  }}>
                                    {s.live_status?.violations ?? 0}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 14px', fontWeight: 700, fontSize: '0.86rem', color: '#f8fafc' }}>
                                  {s.live_status?.score !== undefined ? `${s.live_status.score} / ${s.live_status.max_score || 10}` : 'In session'}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* ────────────────────────────────────────────── */}
              {/* TAB 4: REGISTERED CANDIDATE ROSTER */}
              {/* ────────────────────────────────────────────── */}
              {inspectTab === 'students' && (
                <div>
                  {/* Filters Bar inside Tab 4 */}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="Search candidates by name, roll no, phone, gate pass..."
                        value={studentSearch}
                        onChange={e => setStudentSearch(e.target.value)}
                        style={{ padding: '7px 12px', fontSize: '0.82rem', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)' }}
                      />
                    </div>

                    {/* Course Filter */}
                    <select
                      aria-label="Filter candidates by course"
                      className="form-input"
                      value={filterCourse}
                      onChange={e => setFilterCourse(e.target.value)}
                      style={{ width: 'auto', padding: '7px 10px', fontSize: '0.82rem', background: '#0B1536', color: '#f8fafc', border: '1px solid rgba(255,255,255,0.18)' }}
                    >
                      <option value="ALL">All Courses</option>
                      {COURSE_OPTIONS.map(c => (
                        <option key={c.value} value={c.value}>{c.label}</option>
                      ))}
                    </select>

                    {/* Branch Filter */}
                    <select
                      className="form-input"
                      value={filterBranch}
                      onChange={e => setFilterBranch(e.target.value)}
                      style={{ width: 'auto', padding: '7px 10px', fontSize: '0.82rem', background: '#0B1536', color: '#f8fafc', border: '1px solid rgba(255,255,255,0.18)' }}
                    >
                      <option value="ALL">All Branches</option>
                      {(inspectCollege.branches || []).map(b => (
                        <option key={b.branch_code} value={b.branch_code}>{b.branch_code}</option>
                      ))}
                    </select>

                    {/* Section Filter */}
                    <select
                      className="form-input"
                      value={filterSection}
                      onChange={e => setFilterSection(e.target.value)}
                      style={{ width: 'auto', padding: '7px 10px', fontSize: '0.82rem', background: '#0B1536', color: '#f8fafc', border: '1px solid rgba(255,255,255,0.18)' }}
                    >
                      <option value="ALL">All Sections</option>
                      {buildSectionChoices(
                        (inspectCollege.sections || []).map((sec) => ({ section_name: sec })),
                        filterBranch !== 'ALL' ? filterBranch : undefined
                      ).map(sec => (
                        <option key={sec} value={sec}>Sec {sec}</option>
                      ))}
                    </select>

                    {/* Passout Year Filter */}
                    <select
                      className="form-input"
                      value={filterPassoutYear}
                      onChange={e => setFilterPassoutYear(e.target.value)}
                      style={{ width: 'auto', padding: '7px 10px', fontSize: '0.82rem', background: '#0B1536', color: '#f8fafc', border: '1px solid rgba(255,255,255,0.18)' }}
                    >
                      <option value="ALL">All Passout Years</option>
                      {Array.from(new Set([
                        ...((inspectCollege as any).passing_years || []),
                        ...((inspectCollege as any).selected_years || []),
                        ...(inspectCollege.students || []).map(s => Number(s.passout_year || s.year_of_passing)).filter(n => Number.isFinite(n) && n > 1990),
                        2025, 2026, 2027, 2028, 2029, 2030, 2031, 2032,
                      ])).sort((a, b) => a - b).map(yr => (
                        <option key={yr} value={String(yr)}>YOP {yr}</option>
                      ))}
                    </select>

                    {/* Live Status Filter */}
                    <select
                      className="form-input"
                      value={filterLiveStatus}
                      onChange={e => setFilterLiveStatus(e.target.value)}
                      style={{ width: 'auto', padding: '7px 10px', fontSize: '0.82rem', background: '#0B1536', color: '#f8fafc', border: '1px solid rgba(255,255,255,0.18)' }}
                    >
                      <option value="ALL">All Live Statuses</option>
                      <option value="IN_EXAM">In Exam</option>
                      <option value="CLEARED">Cleared & Ready</option>
                      <option value="PENDING">Pending Clearance</option>
                      <option value="COMPLETED">Completed</option>
                      <option value="BLOCKED">Blocked</option>
                    </select>
                  </div>

                  {/* Student Table */}
                  {filteredStudents.length === 0 ? (
                    <div style={{ padding: 40, textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: 10 }}>
                      <p className="text-muted text-sm">No registered candidates match your filters.</p>
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto', maxHeight: '55vh', borderRadius: 10, border: '1px solid rgba(255,255,255,0.08)' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead style={{ position: 'sticky', top: 0, background: '#0b1120', zIndex: 2 }}>
                          <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>ROLL NO / HT</th>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>STUDENT NAME</th>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>CONTACT PHONE</th>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>BRANCH & SEC</th>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>BATCH & YOP</th>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>GATE PASS</th>
                            <th style={{ padding: '10px 12px', textAlign: 'left', fontSize: '0.74rem', color: '#94a3b8' }}>CURRENT LIVE STATUS</th>
                            <th style={{ padding: '10px 12px', textAlign: 'right', fontSize: '0.74rem', color: '#94a3b8' }}>ADMIN ACTION</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredStudents.map(s => {
                            const liveState = s.live_status?.state || (s.is_blocked ? 'blocked' : s.is_verified ? 'cleared' : 'pending');
                            return (
                              <tr key={s.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                <td style={{ padding: '10px 12px', fontFamily: 'monospace', fontWeight: 700, color: '#f8fafc', fontSize: '0.82rem' }}>
                                  {s.roll_number}
                                </td>
                                <td style={{ padding: '10px 12px' }}>
                                  <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#f1f5f9' }}>{s.name}</div>
                                  <div className="text-muted text-xs" style={{ color: '#64748b' }}>{s.email}</div>
                                </td>
                                <td style={{ padding: '10px 12px', fontSize: '0.8rem', color: '#cbd5e1' }}>
                                  {s.contact_number ? (
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                      <IconPhone size={11} color="#94A3B8" /> {s.contact_number}
                                    </span>
                                  ) : '—'}
                                </td>
                                <td style={{ padding: '10px 12px' }}>
                                  <span style={{ fontSize: '0.74rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', fontWeight: 600 }}>
                                    {s.branch} • {s.section}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 12px' }}>
                                  <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#e2e8f0' }}>{s.batch}</div>
                                  <div className="text-muted text-xs">YOP: {s.passout_year}</div>
                                </td>
                                <td style={{ padding: '10px 12px' }}>
                                  <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: 4, color: '#94a3b8' }}>
                                    {s.student_gate_pass || s.candidate_gate_pass || '—'}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 12px' }}>
                                  <span style={{
                                    fontSize: '0.74rem',
                                    padding: '3px 8px',
                                    borderRadius: 4,
                                    fontWeight: 700,
                                    background: liveState === 'in_exam'
                                      ? 'rgba(16, 185, 129, 0.2)'
                                      : liveState === 'cleared'
                                        ? 'rgba(99, 102, 241, 0.2)'
                                        : liveState === 'blocked'
                                          ? 'rgba(239, 68, 68, 0.2)'
                                          : 'rgba(245, 158, 11, 0.2)',
                                    color: liveState === 'in_exam'
                                      ? '#34d399'
                                      : liveState === 'cleared'
                                        ? '#818cf8'
                                        : liveState === 'blocked'
                                          ? '#f87171'
                                          : '#fbbf24',
                                    border: `1px solid currentColor`,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4
                                  }}>
                                    {liveState === 'cleared' && <IconCheck size={11} color="#818CF8" />}
                                    {liveState === 'pending' && <IconClock size={11} color="#FBBF24" />}
                                    {liveState === 'blocked' && <IconStop size={11} color="#F87171" />}
                                    {liveState === 'in_exam' && <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#34D399', display: 'inline-block' }} />}
                                    {s.live_status?.label || (s.is_verified ? 'Cleared & Ready' : 'Pending Clearance')}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() =>
                                        setEditingRosterStudent({
                                          id: s.id,
                                          name: s.name || '',
                                          roll_number: s.roll_number || '',
                                          email: s.email || '',
                                          contact_number: s.contact_number || '',
                                          branch: s.branch || 'CSE',
                                          section: s.section || 'A',
                                          batch: s.batch || '',
                                          passout_year: Number(s.passout_year || 2026),
                                          is_verified: s.is_verified !== false,
                                        })
                                      }
                                      style={{
                                        fontSize: '0.72rem',
                                        padding: '3px 8px',
                                        color: '#FBBF24',
                                        border: '1px solid rgba(234, 179, 8, 0.35)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 3
                                      }}
                                      title="Edit student details"
                                    >
                                      <IconEdit size={10} color="#FBBF24" /> Edit
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() => handleToggleVerifyStudent(s)}
                                      style={{
                                        fontSize: '0.72rem',
                                        padding: '3px 8px',
                                        color: s.is_verified ? '#f87171' : '#34d399',
                                        border: '1px solid rgba(255,255,255,0.1)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 3
                                      }}
                                      title={s.is_verified ? 'Revoke gate clearance' : 'Grant gate clearance'}
                                    >
                                      {s.is_verified ? 'Revoke' : <><IconCheck size={10} color="#34D399" /> Clear</>}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() => handleToggleBlockStudent(s)}
                                      style={{
                                        fontSize: '0.72rem',
                                        padding: '3px 8px',
                                        color: s.is_blocked ? '#34d399' : '#f87171',
                                        border: '1px solid rgba(255,255,255,0.1)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 3
                                      }}
                                      title={s.is_blocked ? 'Unblock candidate' : 'Block candidate'}
                                    >
                                      {s.is_blocked ? 'Unblock' : <><IconStop size={10} color="#F87171" /> Block</>}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() => setDeleteRosterStudent({ student: s })}
                                      style={{
                                        fontSize: '0.72rem',
                                        padding: '3px 8px',
                                        color: '#F87171',
                                        border: '1px solid rgba(239, 68, 68, 0.35)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 3
                                      }}
                                      title="Permanently remove unwanted student and all linked records"
                                    >
                                      <IconTrash size={10} color="#F87171" /> Delete
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ──────────────────────────────────────────────────────────── */}
      {/* ── CREATE / EDIT COLLEGE FORM MODAL ── */}
      {/* ──────────────────────────────────────────────────────────── */}
      <AnimatePresence>
        {showForm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="modal-overlay"
            onClick={() => setShowForm(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 20 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className="modal"
              style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto', background: 'rgba(15, 23, 42, 0.98)', border: '1px solid rgba(255,255,255,0.12)' }}
              onClick={e => e.stopPropagation()}
            >
              <h3 style={{ fontWeight: 800, fontSize: '1.25rem', marginBottom: 20, color: '#f8fafc', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {editCollege ? <><IconEdit size={18} color="#38BDF8" /> Edit College</> : <><IconBuilding size={18} color="#38BDF8" /> Add New College</>}
              </h3>

              {error && (
                <div
                  className="alert alert-error mb-2"
                  style={{
                    fontSize: '0.88rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <span>{error}</span>
                  {(error.toLowerCase().includes('expired') ||
                    error.toLowerCase().includes('token') ||
                    error.toLowerCase().includes('authentication') ||
                    error.toLowerCase().includes('session')) && (
                      <button
                        type="button"
                        onClick={() => navigate('/admin/login')}
                        className="btn btn-sm btn-primary"
                        style={{ whiteSpace: 'nowrap', padding: '4px 12px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <IconKey size={14} /> Log In
                      </button>
                    )}
                </div>
              )}

              <form id="college-form" onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">College Name *</label>
                  <input className="form-input" placeholder="VR Siddhartha Engineering College" value={form.college_name}
                    maxLength={150}
                    onChange={e => setForm(p => ({ ...p, college_name: e.target.value }))} required />
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">College Code *</label>
                  <input className="form-input font-mono" placeholder="e.g. ENG01" value={form.college_code}
                    maxLength={20}
                    onChange={e => setForm(p => ({ ...p, college_code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }))}
                    required disabled={!!editCollege}
                    style={{ fontFamily: 'monospace', letterSpacing: '0.08em' }} />
                  <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                    Used in exam codes: GR-<strong>{form.college_code || 'CODE'}</strong>-XXXXXX
                    {editCollege && ' (cannot change code after creation)'}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">City</label>
                    <input className="form-input" placeholder="e.g. Hyderabad" value={form.city}
                      maxLength={100}
                      onChange={e => setForm(p => ({ ...p, city: e.target.value }))} />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">State</label>
                    <input className="form-input" value={form.state}
                      maxLength={100}
                      onChange={e => setForm(p => ({ ...p, state: e.target.value }))} />
                  </div>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Contact Email</label>
                  <input className="form-input" type="email" placeholder="principal@college.edu" value={form.contact_email}
                    onChange={e => setForm(p => ({ ...p, contact_email: e.target.value }))} />
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Contact Phone</label>
                  <input className="form-input" placeholder="+91 99999 99999" value={form.contact_phone}
                    onChange={e => setForm(p => ({ ...p, contact_phone: e.target.value }))} />
                </div>

                <div className="form-group" style={{ margin: 0, padding: '12px', background: 'rgba(255,255,255,0.03)', borderRadius: 10, border: '1px solid rgba(56, 189, 248, 0.25)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: '0.84rem', color: '#38BDF8' }}>
                      Courses, Departments, Sections &amp; Passing Years (Auto-Provisioned on Save)
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setForm((p) => ({
                            ...p,
                            selected_courses: [...catalog.courses],
                            selected_branches: catalog.branches.map((b) => b.code),
                            selected_sections: [...catalog.sections],
                            selected_years: [...catalog.passing_years],
                          }))
                        }
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: 6,
                          cursor: 'pointer',
                          background: 'rgba(16, 185, 129, 0.16)',
                          border: '1px solid rgba(16, 185, 129, 0.45)',
                          color: '#6EE7B7',
                        }}
                      >
                        Auto-Fill All Standards
                      </button>
                      {catalogSaving && <span className="text-xs text-muted">Syncing…</span>}
                    </div>
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginBottom: 8 }}>
                    Will automatically provision <strong>{form.selected_branches.length * form.selected_years.length}</strong> branch cohorts, <strong>{form.selected_sections.length}</strong> sections, and <strong>{form.selected_years.length}</strong> academic years.
                  </div>

                  {/* Courses */}
                  <div style={{ marginBottom: 10 }}>
                    <div className="text-xs text-muted" style={{ marginBottom: 4 }}>Courses / Programs</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                      {catalog.courses.map((course) => {
                        const active = form.selected_courses.includes(course);
                        return (
                          <span key={course} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, fontSize: '0.74rem', background: active ? 'rgba(56,189,248,0.2)' : 'rgba(255,255,255,0.05)', border: active ? '1px solid #38BDF8' : '1px solid rgba(255,255,255,0.12)', color: active ? '#E0F2FE' : '#94A3B8' }}>
                            <button type="button" onClick={() => setForm(p => ({ ...p, selected_courses: active ? p.selected_courses.filter(x => x !== course) : [...p.selected_courses, course] }))} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700, padding: 0 }}>{course}</button>
                            <button type="button" title={`Remove ${course} from list`} onClick={() => { void persistCatalogList({ ...catalog, courses: catalog.courses.filter(x => x !== course) }); setForm(p => ({ ...p, selected_courses: p.selected_courses.filter(x => x !== course) })); }} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0, lineHeight: 1 }}>×</button>
                          </span>
                        );
                      })}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="form-input form-input-sm" placeholder="Add course (e.g. BBA)" value={newCourseInput} onChange={e => setNewCourseInput(e.target.value)} style={{ flex: 1 }} />
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                        const val = newCourseInput.trim();
                        if (!val) return;
                        if (!catalog.courses.includes(val)) void persistCatalogList({ ...catalog, courses: [...catalog.courses, val] });
                        if (!form.selected_courses.includes(val)) setForm(p => ({ ...p, selected_courses: [...p.selected_courses, val] }));
                        setNewCourseInput('');
                      }}>+ Add</button>
                    </div>
                  </div>

                  {/* Departments / Branches */}
                  <div style={{ marginBottom: 10 }}>
                    <div className="text-xs text-muted" style={{ marginBottom: 4 }}>Departments / Branches</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                      {catalog.branches.map((br) => {
                        const active = form.selected_branches.includes(br.code);
                        return (
                          <span key={br.code} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, fontSize: '0.74rem', background: active ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.05)', border: active ? '1px solid #10B981' : '1px solid rgba(255,255,255,0.12)', color: active ? '#D1FAE5' : '#94A3B8' }}>
                            <button type="button" onClick={() => setForm(p => ({ ...p, selected_branches: active ? p.selected_branches.filter(x => x !== br.code) : [...p.selected_branches, br.code] }))} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700, padding: 0 }}>{br.code}</button>
                            <button type="button" title={`Remove ${br.code} from list`} onClick={() => { void persistCatalogList({ ...catalog, branches: catalog.branches.filter(x => x.code !== br.code) }); setForm(p => ({ ...p, selected_branches: p.selected_branches.filter(x => x !== br.code) })); }} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0, lineHeight: 1 }}>×</button>
                          </span>
                        );
                      })}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="form-input form-input-sm" placeholder="Add dept code (e.g. AI&DS)" value={newBranchInput} onChange={e => setNewBranchInput(e.target.value.toUpperCase())} style={{ flex: 1 }} />
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                        const code = newBranchInput.trim().toUpperCase();
                        if (!code) return;
                        if (!catalog.branches.some(b => b.code === code)) {
                          void persistCatalogList({ ...catalog, branches: [...catalog.branches, { code, label: code, course: form.selected_courses[0] || 'B.Tech' }] });
                        }
                        if (!form.selected_branches.includes(code)) setForm(p => ({ ...p, selected_branches: [...p.selected_branches, code] }));
                        setNewBranchInput('');
                      }}>+ Add</button>
                    </div>
                  </div>

                  {/* Sections */}
                  <div style={{ marginBottom: 10 }}>
                    <div className="text-xs text-muted" style={{ marginBottom: 4 }}>Sections</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                      {catalog.sections.map((sec) => {
                        const active = form.selected_sections.includes(sec);
                        return (
                          <span key={sec} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, fontSize: '0.74rem', background: active ? 'rgba(168,85,247,0.2)' : 'rgba(255,255,255,0.05)', border: active ? '1px solid #A855F7' : '1px solid rgba(255,255,255,0.12)', color: active ? '#F3E8FF' : '#94A3B8' }}>
                            <button type="button" onClick={() => setForm(p => ({ ...p, selected_sections: active ? p.selected_sections.filter(x => x !== sec) : [...p.selected_sections, sec] }))} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700, padding: 0 }}>{sec}</button>
                            <button type="button" title={`Remove ${sec} from list`} onClick={() => { void persistCatalogList({ ...catalog, sections: catalog.sections.filter(x => x !== sec) }); setForm(p => ({ ...p, selected_sections: p.selected_sections.filter(x => x !== sec) })); }} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0, lineHeight: 1 }}>×</button>
                          </span>
                        );
                      })}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="form-input form-input-sm" placeholder="Add section (e.g. CSE-C)" value={newSectionInput} onChange={e => setNewSectionInput(e.target.value)} style={{ flex: 1 }} />
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                        const val = newSectionInput.trim();
                        if (!val) return;
                        if (!catalog.sections.includes(val)) void persistCatalogList({ ...catalog, sections: [...catalog.sections, val] });
                        if (!form.selected_sections.includes(val)) setForm(p => ({ ...p, selected_sections: [...p.selected_sections, val] }));
                        setNewSectionInput('');
                      }}>+ Add</button>
                    </div>
                  </div>

                  {/* Passing Years */}
                  <div>
                    <div className="text-xs text-muted" style={{ marginBottom: 4 }}>Passing Years</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                      {catalog.passing_years.map((yr) => {
                        const active = form.selected_years.includes(yr);
                        return (
                          <span key={yr} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, fontSize: '0.74rem', background: active ? 'rgba(234,179,8,0.2)' : 'rgba(255,255,255,0.05)', border: active ? '1px solid #FACC15' : '1px solid rgba(255,255,255,0.12)', color: active ? '#FEF08A' : '#94A3B8' }}>
                            <button type="button" onClick={() => setForm(p => ({ ...p, selected_years: active ? p.selected_years.filter(x => x !== yr) : [...p.selected_years, yr].sort((a, b) => a - b) }))} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700, padding: 0 }}>{yr}</button>
                            <button type="button" title={`Remove ${yr} from list`} onClick={() => { void persistCatalogList({ ...catalog, passing_years: catalog.passing_years.filter(x => x !== yr) }); setForm(p => ({ ...p, selected_years: p.selected_years.filter(x => x !== yr) })); }} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 0, lineHeight: 1 }}>×</button>
                          </span>
                        );
                      })}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input className="form-input form-input-sm" type="number" min={2020} max={2045} placeholder="Add passing year (e.g. 2031)" value={newYearInput} onChange={e => setNewYearInput(e.target.value)} style={{ flex: 1 }} />
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                        const yr = Number(newYearInput);
                        if (!Number.isInteger(yr) || yr < 1990 || yr > 2050) return;
                        if (!catalog.passing_years.includes(yr)) void persistCatalogList({ ...catalog, passing_years: [...catalog.passing_years, yr].sort((a, b) => a - b) });
                        if (!form.selected_years.includes(yr)) setForm(p => ({ ...p, selected_years: [...p.selected_years, yr].sort((a, b) => a - b) }));
                        setNewYearInput('');
                      }}>+ Add</button>
                    </div>
                  </div>
                </div>

                <div className="form-group" style={{ margin: 0, padding: '10px 12px', background: 'rgba(255,255,255,0.03)', borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', margin: 0 }}>
                    <input
                      id="form-registration-toggle"
                      type="checkbox"
                      checked={form.registration_enabled}
                      onChange={e => setForm(p => ({ ...p, registration_enabled: e.target.checked }))}
                      style={{ width: 18, height: 18, accentColor: 'var(--color-primary)' }}
                    />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.9rem', color: '#f8fafc' }}>Allow Student Registration</div>
                      <div className="text-muted text-xs">When enabled, students can register through the gate and select this college (2025–2030 batches)</div>
                    </div>
                  </label>
                </div>

                <div style={{ padding: '12px', background: 'rgba(56, 189, 248, 0.06)', borderRadius: 10, border: '1px solid rgba(56, 189, 248, 0.22)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    Direct Student Login &amp; Exam Access Controls
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={form.direct_login_enabled}
                      onChange={e => setForm(p => ({ ...p, direct_login_enabled: e.target.checked }))}
                      style={{ width: 16, height: 16, accentColor: '#38BDF8' }}
                    />
                    <span style={{ fontSize: '0.84rem', color: '#E2E8F0', fontWeight: 600 }}>Enable Direct Student Login Without Extra Gate</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={form.auto_verify_on_login}
                      onChange={e => setForm(p => ({ ...p, auto_verify_on_login: e.target.checked }))}
                      style={{ width: 16, height: 16, accentColor: '#10B981' }}
                    />
                    <span style={{ fontSize: '0.84rem', color: '#E2E8F0', fontWeight: 600 }}>Auto-Verify Pending Accounts on Login</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={form.skip_email_otp_gate}
                      onChange={e => setForm(p => ({ ...p, skip_email_otp_gate: e.target.checked }))}
                      style={{ width: 16, height: 16, accentColor: '#F59E0B' }}
                    />
                    <span style={{ fontSize: '0.84rem', color: '#E2E8F0', fontWeight: 600 }}>Skip Email OTP Verification Gate for Direct Logins</span>
                  </label>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.76rem' }}>Default Quick Exam Code (Optional)</label>
                    <input
                      className="form-input font-mono"
                      placeholder="e.g. GR-VRSEC-7TCBC8"
                      maxLength={30}
                      value={form.default_exam_code}
                      onChange={e => setForm(p => ({ ...p, default_exam_code: e.target.value.toUpperCase() }))}
                    />
                  </div>
                </div>

                {editCollege && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 12px', background: 'rgba(234, 168, 18, 0.08)', borderRadius: 8, border: '1px solid rgba(234, 168, 18, 0.25)' }}>
                    <div style={{ fontSize: '0.8rem', color: '#FDE68A' }}>
                      Need to add or edit branches, years, or sections for this college?
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const targetId = editCollege.id;
                        setShowForm(false);
                        navigate(`/admin/hierarchy?college=${targetId}`);
                      }}
                      style={{ whiteSpace: 'nowrap', borderColor: 'rgba(234, 168, 18, 0.4)', color: '#FDE68A' }}
                    >
                      <IconLayers size={13} /> Edit Sections
                    </button>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
                  <button id="college-form-cancel" type="button" className="btn btn-ghost btn-full" onClick={() => setShowForm(false)}>Cancel</button>
                  <button id="college-form-save" type="submit" className="btn btn-primary btn-full" disabled={saving}>
                    {saving ? <><div className="btn-spinner" /> Saving...</> : (editCollege ? 'Update College' : 'Add College')}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── VIEW COLLEGE DETAILS MODAL ── */}
      {viewingCollege && (
        <div
          className="modal-overlay"
          style={{ zIndex: 1300, padding: 16, background: 'rgba(2, 6, 23, 0.82)', animation: 'none' }}
          onClick={() => setViewingCollege(null)}
        >
          <div
            className="modal"
            data-testid="view-college-modal"
            style={{ maxWidth: 540, width: '100%', padding: 26, background: '#0B1536', border: '1px solid rgba(56,189,248,0.4)', borderRadius: 16 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                  College Profile
                </div>
                <h3 style={{ margin: '2px 0 0', fontSize: '1.2rem', fontWeight: 800, color: '#F8FAFC' }}>
                  {viewingCollege.college_name}
                </h3>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setViewingCollege(null)} aria-label="Close view college modal">
                <IconCross size={16} color="#94A3B8" />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.84rem', marginBottom: 16 }}>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>College Code</div>
                <div style={{ fontWeight: 700, color: '#A78BFA', fontFamily: 'monospace' }}>{viewingCollege.college_code}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Status</div>
                <div style={{ fontWeight: 700, color: viewingCollege.is_archived ? '#FBBF24' : viewingCollege.is_active ? '#34D399' : '#94A3B8' }}>
                  {viewingCollege.is_archived ? 'Archived' : viewingCollege.is_active ? 'Active' : 'Disabled'}
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>City / State</div>
                <div style={{ fontWeight: 600, color: '#F1F5F9' }}>{[viewingCollege.city, viewingCollege.state].filter(Boolean).join(', ') || '—'}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Registration Gate</div>
                <div style={{ fontWeight: 700, color: viewingCollege.registration_enabled !== false ? '#34D399' : '#F87171' }}>
                  {viewingCollege.registration_enabled !== false ? 'Open' : 'Closed'}
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Contact Email</div>
                <div style={{ fontWeight: 600, color: '#F1F5F9', wordBreak: 'break-word' }}>{viewingCollege.contact_email || '—'}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Contact Phone</div>
                <div style={{ fontWeight: 600, color: '#F1F5F9' }}>{viewingCollege.contact_phone || '—'}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Total Students</div>
                <div style={{ fontWeight: 800, color: '#38BDF8' }}>{viewingCollege.total_students ?? viewingCollege.students?.length ?? 0}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15, 23, 42, 0.7)' }}>
                <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Sections / Branches</div>
                <div style={{ fontWeight: 600, color: '#F1F5F9' }}>
                  {(viewingCollege.sections || []).length} sections • {(viewingCollege.branches || []).length} branches
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const targetId = viewingCollege.id;
                  setViewingCollege(null);
                  navigate(`/admin/hierarchy?college=${targetId}`);
                }}
                style={{ borderColor: 'rgba(234, 168, 18, 0.4)', color: '#FDE68A' }}
              >
                <IconLayers size={13} /> Add / Edit Sections
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { const target = viewingCollege; setViewingCollege(null); openEdit(target); }}>
                <IconEdit size={13} /> Edit College
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setViewingCollege(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── EDIT STUDENT MODAL (DIRECT FROM COLLEGE ROSTER) ── */}
      {editingRosterStudent && (
        <div
          className="modal-overlay"
          style={{ zIndex: 1350, padding: 16, background: 'rgba(2, 6, 23, 0.85)' }}
          onClick={() => setEditingRosterStudent(null)}
        >
          <div
            className="modal"
            style={{ maxWidth: 480, width: '100%', padding: 24, background: '#0B1536', border: '1px solid rgba(255,180,0,0.4)', borderRadius: 16 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#F8FAFC', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconEdit size={16} color="#FBBF24" /> Edit Student Details
              </h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingRosterStudent(null)}>
                <IconCross size={16} color="#94A3B8" />
              </button>
            </div>
            <form onSubmit={handleSaveRosterStudent} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Full Name</label>
                  <input
                    className="form-input form-input-sm"
                    value={editingRosterStudent.name}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, name: e.target.value } : p)}
                    required
                  />
                </div>
                <div>
                  <label className="form-label">Roll / Hall Ticket</label>
                  <input
                    className="form-input form-input-sm font-mono"
                    value={editingRosterStudent.roll_number}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, roll_number: e.target.value.toUpperCase() } : p)}
                    required
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Email</label>
                  <input
                    className="form-input form-input-sm"
                    type="email"
                    value={editingRosterStudent.email}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, email: e.target.value } : p)}
                  />
                </div>
                <div>
                  <label className="form-label">Phone</label>
                  <input
                    className="form-input form-input-sm"
                    value={editingRosterStudent.contact_number}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, contact_number: e.target.value } : p)}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">Department / Branch</label>
                  <input
                    className="form-input form-input-sm"
                    value={editingRosterStudent.branch}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, branch: e.target.value.toUpperCase() } : p)}
                  />
                </div>
                <div>
                  <label className="form-label">Section</label>
                  <input
                    className="form-input form-input-sm"
                    value={editingRosterStudent.section}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, section: e.target.value.toUpperCase() } : p)}
                  />
                </div>
                <div>
                  <label className="form-label">Passout Year</label>
                  <input
                    className="form-input form-input-sm"
                    type="number"
                    value={editingRosterStudent.passout_year}
                    onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, passout_year: Number(e.target.value) || 2026 } : p)}
                  />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', color: '#E2E8F0', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={editingRosterStudent.is_verified}
                  onChange={(e) => setEditingRosterStudent((p) => p ? { ...p, is_verified: e.target.checked } : p)}
                />
                Verified &amp; Cleared for Direct Login
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingRosterStudent(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingRosterStudent}>
                  {savingRosterStudent ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteRosterStudent && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 10002, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !deletingRosterStudent && setDeleteRosterStudent(null)}
        >
          <div
            className="card"
            data-testid="delete-college-student-confirm-modal"
            style={{ width: '100%', maxWidth: 460, background: '#0B1226', border: '1.5px solid rgba(239, 68, 68, 0.5)', borderRadius: 16, padding: 24, color: '#F8FAFC' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '1.12rem', fontWeight: 800, color: '#FCA5A5' }}>
              {deleteRosterStudent.hasLinkedRecords ? 'Student Has Exam Records' : 'Delete Unwanted Student'}
            </h3>
            <p style={{ margin: '0 0 16px', fontSize: '0.88rem', color: '#CBD5E1', lineHeight: 1.5 }}>
              {deleteRosterStudent.warning ||
                `Permanently remove "${deleteRosterStudent.student.name}" (${deleteRosterStudent.student.roll_number}) so zero connection remains with this college? This cannot be undone.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDeleteRosterStudent(null)}
                disabled={deletingRosterStudent}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-delete-college-student-btn"
                className="btn btn-sm"
                style={{ background: '#DC2626', color: '#FFFFFF', border: 'none', fontWeight: 700 }}
                onClick={() => void handleConfirmDeleteRosterStudent(Boolean(deleteRosterStudent.hasLinkedRecords), Boolean(deleteRosterStudent.confirmLiveExam))}
                disabled={deletingRosterStudent}
              >
                {deletingRosterStudent ? 'Deleting...' : deleteRosterStudent.hasLinkedRecords ? 'Delete Student & All Data' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteCollegeTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 10002, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !deletingCollege && setDeleteCollegeTarget(null)}
        >
          <div
            className="card"
            data-testid="delete-college-confirm-modal"
            style={{ width: '100%', maxWidth: 460, background: '#0B1226', border: '1.5px solid rgba(239, 68, 68, 0.5)', borderRadius: 16, padding: 24, color: '#F8FAFC' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '1.12rem', fontWeight: 800, color: '#FCA5A5' }}>
              Delete College Permanently?
            </h3>
            <p style={{ margin: '0 0 16px', fontSize: '0.88rem', color: '#CBD5E1', lineHeight: 1.5 }}>
              Are you sure you want to remove <strong>{deleteCollegeTarget.college_name}</strong> ({deleteCollegeTarget.college_code})? If this college has linked students or exams, deletion will be safely blocked so live records are never wiped.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDeleteCollegeTarget(null)}
                disabled={deletingCollege}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-delete-college-btn"
                className="btn btn-sm"
                style={{ background: '#DC2626', color: '#FFFFFF', border: 'none', fontWeight: 700 }}
                onClick={() => void handleConfirmDeleteCollege()}
                disabled={deletingCollege}
              >
                {deletingCollege ? 'Deleting...' : 'Delete College'}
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
            setError(err?.response?.data?.error || err?.message || 'Action could not be completed.');
          } finally {
            setLiveConfirmLoading(false);
          }
        }}
      />
    </div>
  );
}

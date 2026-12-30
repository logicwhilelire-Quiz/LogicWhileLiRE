import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import axios from 'axios';
import AdminSidebar from '../../components/layout/AdminSidebar';
import { API_BASE_URL } from '../../lib/config';
import { getHierarchyOverview, validateAndPreviewQuestions, confirmImportQuestions, archiveExamById, deleteExamCodeById, startExam } from '../../lib/api';
import StudentPreviewModal from '../../components/exam/StudentPreviewModal';
import LiveExamConfirmModal, { type AffectedLiveExamItem } from '../../components/admin/LiveExamConfirmModal';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  buildSectionChoices,
} from '../../constants/academicCatalog';
import {
  IconKey,
  IconFlash,
  IconQrCode,
  IconDownload,
  IconTrophy,
  IconAlert,
  IconClock,
  IconClipboard,
  IconChart,
  IconFileText,
  IconCross,
  IconCheck,
  IconPlus,
  IconEye,
  IconEdit,
  IconTrash,
  IconCode,
} from '../../components/icons/HumanIcons';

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

function apiForm(path: string, data: FormData) {
  const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
  return axios.post(`${BASE_URL}${path}`, data, {
    withCredentials: true,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}

interface College {
  id: number;
  college_name: string;
  college_code: string;
}

interface ExamCode {
  id: number;
  exam_code: string;
  exam_name: string;
  subject: string;
  branch?: string | null;
  passout_year?: number | null;
  section_id?: string | null;
  section_ids?: string[] | null;
  total_questions: number;
  duration_minutes: number;
  start_time: string;
  end_time: string;
  is_active: boolean;
  is_launched?: boolean;
  is_archived?: boolean;
  paper_id?: string | null;
  proctoring_enabled?: boolean;
  negative_marking?: number;
  max_violations?: number;
  created_at: string;
  college: { college_name: string; college_code: string };
}

export default function ExamCodesPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const filterCollegeId = searchParams.get('college');

  const [examCodes, setExamCodes] = useState<ExamCode[]>([]);
  const [colleges, setColleges] = useState<College[]>([]);
  const [hierarchySections, setHierarchySections] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [startingCode, setStartingCode] = useState<string | null>(null);

  // QR modal state
  const [qrModal, setQrModal] = useState<{ code: ExamCode; qrUrl: string; entryUrl: string } | null>(null);

  // Import modal
  const [importModal, setImportModal] = useState<ExamCode | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [modalValidating, setModalValidating] = useState(false);
  const [modalPreviewData, setModalPreviewData] = useState<{
    total_rows: number;
    valid_count: number;
    invalid_count: number;
    duplicate_count?: number;
    preview: any[];
  } | null>(null);
  const [previewStudentExam, setPreviewStudentExam] = useState<{ code: string; name: string } | null>(null);
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [codeSearch, setCodeSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'Live' | 'Upcoming' | 'Expired' | 'Inactive'>('ALL');
  const [page, setPage] = useState(1);
  const EC_PAGE_SIZE = 15;
  const [viewingCode, setViewingCode] = useState<ExamCode | null>(null);
  const [editingCode, setEditingCode] = useState<{
    exam_code: string;
    exam_name: string;
    subject: string;
    duration_minutes: number;
    branch: string;
    passout_year: string;
    section_ids: string[];
    proctoring_enabled: boolean;
    detect_no_face: boolean;
    detect_multiple_faces: boolean;
    detect_camera_off: boolean;
    fullscreen_lock: boolean;
    tab_switch_detection: boolean;
    negative_marking: number;
    max_violations: number;
    watermark_opacity: number;
    watermark_show_exam_code: boolean;
    violation_action: 'terminate' | 'auto_submit' | 'warn';
    camera_persistence_seconds: number;
    camera_off_suspend_seconds: number;
    grace_period_seconds: number;
    no_face_points: number;
    multi_face_points: number;
    look_away_warnings_per_violation: number;
    college_id?: number | string | null;
    is_launched?: boolean;
    _focusSection?: string;
  } | null>(null);
  const [editCustomSection, setEditCustomSection] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [liveConfirm, setLiveConfirm] = useState<{
    actionTitle: string;
    actionDescription: string;
    affectedExams: AffectedLiveExamItem[];
    onProceed: () => Promise<void>;
  } | null>(null);
  const [liveConfirmLoading, setLiveConfirmLoading] = useState(false);
  const [deleteExamCodeTarget, setDeleteExamCodeTarget] = useState<{
    examCode: ExamCode;
    warning?: string;
    hasLinkedRecords?: boolean;
    confirmLiveExam?: boolean;
  } | null>(null);
  const [deletingExamCode, setDeletingExamCode] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({
    college_id: filterCollegeId || '',
    exam_name: '',
    subject: '',
    course: 'B.Tech',
    branch: '',
    passout_year: '',
    section_ids: [] as string[],
    total_questions: '30',
    duration_minutes: '60',
    start_time: '',
    end_time: '',
  });

  async function load() {
    setLoading(true);
    try {
      let ecRes: any, colRes: any;
      try {
        [ecRes, colRes] = await Promise.all([
          api('/api/admin/exam-codes'),
          api('/api/admin/colleges'),
        ]);
      } catch {
        [ecRes, colRes] = await Promise.all([
          api('/api/exam-codes').catch(() => ({ data: { exam_codes: [] } })),
          api('/api/colleges').catch(() => ({ data: { colleges: [] } })),
        ]);
      }
      let codes = ecRes?.data?.exam_codes || [];
      if (filterCollegeId) codes = codes.filter((c: ExamCode) => c.college && String((c as any).college_id) === filterCollegeId);
      setExamCodes(codes);
      setColleges(colRes?.data?.colleges || []);
      try {
        const hierRes = await getHierarchyOverview();
        if (hierRes.data?.success && Array.isArray(hierRes.data.sections)) {
          setHierarchySections(hierRes.data.sections);
        }
      } catch {
        // Optional hierarchy preload
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to load exam codes from server.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!form.college_id) {
      setError('Please select a target College.');
      return;
    }
    if (!form.exam_name.trim() || !form.subject.trim()) {
      setError('Exam Name and Subject are required.');
      return;
    }
    if (!(Number(form.duration_minutes) > 0) || !(Number(form.total_questions) > 0)) {
      setError('Duration and Total Questions must be greater than 0.');
      return;
    }
    if (form.start_time && form.end_time && new Date(form.end_time) <= new Date(form.start_time)) {
      setError('End time must be after Start time.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        college_id: form.college_id,
        exam_name: form.exam_name,
        subject: form.subject,
        branch: form.branch || undefined,
        passout_year: form.passout_year ? Number(form.passout_year) : undefined,
        section_id: form.section_ids[0] || undefined,
        section_ids: form.section_ids.length > 0 ? form.section_ids : undefined,
        total_questions: form.total_questions,
        duration_minutes: form.duration_minutes,
        start_time: form.start_time,
        end_time: form.end_time,
      };
      const res = await api('/api/admin/exam-codes', { method: 'POST', data: payload });
      setSuccess(`Exam code ${res.data.exam_code.exam_code} created!`);
      setShowForm(false);
      load();
      // Show QR immediately
      setQrModal({
        code: res.data.exam_code,
        qrUrl: res.data.qr,
        entryUrl: res.data.entry_url,
      });
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Creation failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(ec: ExamCode, confirmLiveExam = false) {
    try {
      await api(`/api/admin/exam-codes/${ec.id}/toggle`, {
        method: 'PATCH',
        data: { is_active: !ec.is_active, ...(confirmLiveExam ? { confirm_live_exam: true } : {}) },
      });
      setExamCodes(prev => prev.map(c => c.id === ec.id ? { ...c, is_active: !c.is_active } : c));
      setSuccess(`Exam code ${ec.exam_code} is now ${!ec.is_active ? 'ACTIVE' : 'INACTIVE'}.`);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${ec.is_active ? 'Turn Off' : 'Turn On'} Live Exam Code (${ec.exam_code})`,
          actionDescription: 'Changing activation status immediately affects students writing or waiting for this live exam.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleToggle(ec, true),
        });
      } else {
        setError(data?.error || 'Failed to update status');
      }
    }
  }

  async function submitEditExamCode(confirmLiveExam = false) {
    if (!editingCode) return;
    setEditSaving(true);
    setError('');
    try {
      await api(`/api/admin/exam-codes/${encodeURIComponent(editingCode.exam_code)}/settings`, {
        method: 'PATCH',
        data: {
          exam_name: editingCode.exam_name.trim(),
          subject: editingCode.subject.trim(),
          duration_minutes: Number(editingCode.duration_minutes),
          branch: editingCode.branch.trim() || null,
          passout_year: editingCode.passout_year ? Number(editingCode.passout_year) : null,
          section_ids: editingCode.section_ids,
          section_id: editingCode.section_ids[0] || null,
          proctoring_enabled: editingCode.proctoring_enabled,
          detect_no_face: editingCode.detect_no_face !== false,
          detect_multiple_faces: editingCode.detect_multiple_faces !== false,
          detect_camera_off: editingCode.detect_camera_off !== false,
          fullscreen_lock: editingCode.fullscreen_lock !== false,
          tab_switch_detection: editingCode.tab_switch_detection !== false,
          negative_marking: Number(editingCode.negative_marking || 0),
          max_violations: Number(editingCode.max_violations || 3),
          watermark_opacity: Number(editingCode.watermark_opacity || 0.08),
          watermark_show_exam_code: editingCode.watermark_show_exam_code !== false,
          violation_action: editingCode.violation_action || 'terminate',
          camera_persistence_seconds: Number(editingCode.camera_persistence_seconds || 4),
          camera_off_suspend_seconds: Math.max(1, Number(editingCode.camera_off_suspend_seconds || 3)),
          grace_period_seconds: Math.max(0, Number(editingCode.grace_period_seconds || 0)),
          no_face_points: Math.max(0, Number(editingCode.no_face_points ?? 1)),
          multi_face_points: Math.max(0, Number(editingCode.multi_face_points ?? 2)),
          look_away_warnings_per_violation: Math.max(1, Number(editingCode.look_away_warnings_per_violation || 3)),
          ...(confirmLiveExam ? { confirm_live_exam: true } : {}),
        },
      });
      setEditingCode(null);
      setSuccess(`Updated exam code ${editingCode.exam_code} successfully.`);
      load();
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Update to Live Exam (${editingCode.exam_code})`,
          actionDescription: 'Editing settings on this live exam immediately impacts connected students.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => submitEditExamCode(true),
        });
      } else {
        setError(data?.error || 'Failed to update exam code settings');
      }
    } finally {
      setEditSaving(false);
    }
  }

  async function handleArchiveExamCode(ec: ExamCode, archived: boolean, confirmLiveExam = false) {
    try {
      const res = await archiveExamById(
        ec.exam_code || String(ec.id),
        archived,
        confirmLiveExam ? { confirm_live_exam: true } : undefined
      );
      setExamCodes(prev =>
        prev.map(c => c.id === ec.id ? { ...c, is_archived: archived, is_active: !archived } : c)
      );
      setSuccess(res.data?.message || (archived ? `Archived ${ec.exam_code}.` : `Restored ${ec.exam_code}.`));
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} Live Exam (${ec.exam_code})`,
          actionDescription: archived
            ? 'Archiving stops active exam entry while preserving all questions, attempts, and scores.'
            : 'Restoring re-enables exam code access.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleArchiveExamCode(ec, archived, true),
        });
      } else {
        setError(data?.error || 'Archive action failed');
      }
    }
  }

  async function handleConfirmDeleteExamCode(force = false, confirmLiveExam = false, explicitExamCode?: ExamCode) {
    const ec = explicitExamCode || deleteExamCodeTarget?.examCode;
    if (!ec) return;
    setDeletingExamCode(true);
    setError('');
    setSuccess('');
    try {
      const res = await deleteExamCodeById(ec.exam_code || String(ec.id), force, confirmLiveExam);
      setExamCodes((prev) => prev.filter((c) => c.id !== ec.id));
      setDeleteExamCodeTarget(null);
      setLiveConfirm(null);
      setSuccess(res.data?.message || `Exam "${ec.exam_name}" (${ec.exam_code}) deleted permanently.`);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'HAS_LINKED_RECORDS' && !force) {
        setLiveConfirm(null);
        setDeleteExamCodeTarget({
          examCode: ec,
          warning: data.error,
          hasLinkedRecords: true,
          confirmLiveExam,
        });
      } else if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED' && !confirmLiveExam) {
        setDeleteExamCodeTarget(null);
        setLiveConfirm({
          actionTitle: `Delete Live Exam (${ec.exam_code})`,
          actionDescription: 'Deleting this live exam will also remove its questions and attempts if confirmed.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleConfirmDeleteExamCode(force, true, ec);
          },
        });
      } else {
        setLiveConfirm(null);
        setError(data?.error || 'Failed to delete exam code.');
        setDeleteExamCodeTarget(null);
      }
    } finally {
      setDeletingExamCode(false);
    }
  }

  async function openQR(ec: ExamCode) {
    try {
      const res = await api(`/api/admin/exam-codes/${ec.id}/report`);
      // Show QR from a fresh generation
      const clientOrigin = window.location.origin;
      const entryUrl = `${clientOrigin}/enter-exam?code=${ec.exam_code}`;
      // Get QR as data URL by fetching the endpoint
      const qrRes = await axios.get(`${BASE_URL}/api/admin/exam-codes/${ec.id}/qr`, {
        responseType: 'blob',
        withCredentials: true,
        headers: { Authorization: `Bearer ${localStorage.getItem('admin_token') || ''}` },
      });
      const qrUrl = URL.createObjectURL(qrRes.data);
      setQrModal({ code: ec, qrUrl, entryUrl });
    } catch {
      setError('Failed to load QR');
    }
  }

  async function handleModalFileSelected(f: File | null, ec: ExamCode) {
    setImportFile(f);
    setModalPreviewData(null);
    setError('');
    if (!f) return;
    setModalValidating(true);
    try {
      const res = await validateAndPreviewQuestions(f, ec.exam_code);
      if (res.data?.success) {
        setModalPreviewData(res.data);
      } else {
        setError(res.data?.error || 'Validation failed');
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to parse Excel file');
    } finally {
      setModalValidating(false);
    }
  }

  function handleRemoveModalPreviewRow(idx: number) {
    if (!modalPreviewData) return;
    const nextRows = modalPreviewData.preview.filter((_: any, i: number) => i !== idx);
    const validCount = nextRows.filter((r: any) => r.valid).length;
    setModalPreviewData({
      total_rows: nextRows.length,
      valid_count: validCount,
      invalid_count: nextRows.length - validCount,
      preview: nextRows,
    });
  }

  async function handleImport() {
    if (!importModal) return;
    const validQuestions = modalPreviewData?.preview?.filter((q: any) => q.valid) || [];
    if (validQuestions.length === 0) {
      setError('Cannot import: 0 valid questions selected in preview.');
      return;
    }
    setImporting(true);
    setError('');
    try {
      const res = await confirmImportQuestions({
        examCode: importModal.exam_code,
        examId: importModal.exam_code,
        questions: validQuestions,
      });
      const savedCount = res.data?.imported_count ?? validQuestions.length;
      setSuccess(`Saved ${savedCount} question${savedCount === 1 ? '' : 's'} into "${importModal.exam_code}".`);
      setImportModal(null);
      setImportFile(null);
      setModalPreviewData(null);
      load();
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Import failed');
    } finally {
      setImporting(false);
    }
  }

  function formatDateTime(iso?: string | null) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' });
  }

  async function handleQuickStart(ec: ExamCode) {
    setError('');
    setSuccess('');
    setStartingCode(ec.exam_code);
    try {
      await startExam(ec.exam_code, { allow_late_join: true });
      setExamCodes(prev => prev.map(c => c.id === ec.id ? { ...c, is_launched: true } : c));
      setSuccess(`Exam ${ec.exam_code} started! All waiting lobby candidates are now unlocked.`);
    } catch (err: any) {
      setError(err?.response?.data?.error || `Failed to start ${ec.exam_code}.`);
    } finally {
      setStartingCode(null);
    }
  }

  function getStatus(ec: ExamCode): { label: string; color: string } {
    const now = new Date();
    if (!ec.is_active) return { label: 'Inactive', color: '#64748b' };
    if (now > new Date(ec.end_time)) return { label: 'Expired', color: '#ef4444' };
    if (ec.is_launched) return { label: 'Started (Live)', color: '#00B894' };
    return { label: 'Waiting Lobby (Not Started)', color: '#F59E0B' };
  }

  const defaultStartTime = () => {
    const d = new Date(); d.setMinutes(d.getMinutes() + 5);
    return d.toISOString().slice(0, 16);
  };
  const defaultEndTime = () => {
    const d = new Date(); d.setHours(d.getHours() + 2);
    return d.toISOString().slice(0, 16);
  };

  return (
    <div style={{ display: 'flex', minHeight: '100vh', fontFamily: "'Inter', system-ui, sans-serif", background: 'var(--color-bg, #070a14)' }}>
      {/* Sidebar */}
      <AdminSidebar activeTab="exam-codes" />

      {/* Main */}
      <main className="admin-content">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 28, flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h1 style={{ fontSize: '1.7rem', fontWeight: 800, marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <IconKey size={26} color="#A29BFE" />
              <span>Exam Codes</span>
            </h1>
            <p className="text-muted text-sm">Generate and manage unique exam codes (GR-COLLEGE-XXXXXX or legacy LW-) for each college's assessment.</p>
          </div>
          <button id="generate-exam-code-btn" className="btn btn-primary"
            onClick={() => {
              setForm(p => ({ ...p, start_time: defaultStartTime(), end_time: defaultEndTime() }));
              setShowForm(true);
              setError('');
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <IconFlash size={15} color="#FFFFFF" />
            <span>Generate Exam Code</span>
          </button>
        </div>

        {/* Alerts */}
        <AnimatePresence>
          {error && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="alert alert-error" style={{ marginBottom: 16 }} onClick={() => setError('')}>{error}</motion.div>}
          {success && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="alert alert-success" style={{ marginBottom: 16 }} onClick={() => setSuccess('')}>{success}</motion.div>}
        </AnimatePresence>

        {/* Stats scoped to active vs archived filter */}
        {(() => {
          const archiveScopedCodes = examCodes.filter(e =>
            archiveFilter === 'active' ? !e.is_archived : archiveFilter === 'archived' ? Boolean(e.is_archived) : true
          );
          const filteredExamCodes = archiveScopedCodes.filter((ec) => {
            const st = ec.is_archived ? 'Archived' : getStatus(ec).label;
            if (statusFilter !== 'ALL' && st !== statusFilter) return false;
            if (codeSearch.trim()) {
              const q = codeSearch.toLowerCase().trim();
              const hay = `${ec.exam_code || ''} ${ec.exam_name || ''} ${ec.subject || ''} ${ec.college?.college_name || ''} ${ec.college?.college_code || ''}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          });
          const ecTotalPages = Math.max(1, Math.ceil(filteredExamCodes.length / EC_PAGE_SIZE));
          const safeEcPage = Math.min(page, ecTotalPages);
          const paginatedExamCodes = filteredExamCodes.slice((safeEcPage - 1) * EC_PAGE_SIZE, safeEcPage * EC_PAGE_SIZE);

          return (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14, marginBottom: 20 }}>
                {[
                  { label: archiveFilter === 'archived' ? 'Archived Codes' : archiveFilter === 'all' ? 'All Codes' : 'Active Codes', value: archiveScopedCodes.length, color: 'inherit' },
                  { label: 'Live Now', value: archiveScopedCodes.filter(e => !e.is_archived && getStatus(e).label === 'Live').length, color: '#00B894' },
                  { label: 'Upcoming', value: archiveScopedCodes.filter(e => !e.is_archived && getStatus(e).label === 'Upcoming').length, color: '#FDCB6E' },
                  { label: 'Expired', value: archiveScopedCodes.filter(e => !e.is_archived && getStatus(e).label === 'Expired').length, color: '#ef4444' },
                ].map(s => (
                  <div key={s.label} className="card card-sm" style={{ borderLeft: s.color !== 'inherit' ? `3px solid ${s.color}` : undefined }}>
                    <div className="text-muted text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>{s.label}</div>
                    <div style={{ fontSize: '2rem', fontWeight: 800, color: s.color }}>{s.value}</div>
                  </div>
                ))}
              </div>

              <PortalTableToolbar
                searchValue={codeSearch}
                onSearchChange={(val) => { setCodeSearch(val); setPage(1); }}
                searchPlaceholder="Search by exam code, title, subject, or college..."
                searchInputId="exam-codes-search"
                totalItems={archiveScopedCodes.length}
                filteredItems={filteredExamCodes.length}
                page={safeEcPage}
                pageSize={EC_PAGE_SIZE}
                itemLabel="exam codes"
                hasActiveFilters={statusFilter !== 'ALL' || archiveFilter !== 'active'}
                onResetFilters={() => { setCodeSearch(''); setStatusFilter('ALL'); setArchiveFilter('active'); setPage(1); }}
                filters={(
                  <>
                    <select
                      aria-label="Filter exam codes by live status"
                      className="form-input form-input-sm"
                      value={statusFilter}
                      onChange={(e) => { setStatusFilter(e.target.value as any); setPage(1); }}
                      style={{ width: 'auto', minWidth: 140, background: 'var(--color-surface-2)', color: 'var(--color-text)' }}
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="Live">Live</option>
                      <option value="Upcoming">Upcoming</option>
                      <option value="Expired">Expired</option>
                      <option value="Inactive">Inactive</option>
                    </select>
                    <select
                      aria-label="Filter exam codes by archive status"
                      className="form-input form-input-sm"
                      value={archiveFilter}
                      onChange={(e) => { setArchiveFilter(e.target.value as 'active' | 'archived' | 'all'); setPage(1); }}
                      style={{ width: 'auto', minWidth: 150, background: 'var(--color-surface-2)', color: 'var(--color-text)' }}
                    >
                      <option value="active">Active Exam Codes</option>
                      <option value="archived">Archived Only</option>
                      <option value="all">All Exam Codes</option>
                    </select>
                  </>
                )}
              />

              {/* Table */}
              {loading ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{[1, 2, 3].map(i => <div key={i} className="skeleton" style={{ height: 60, borderRadius: 10 }} />)}</div>
              ) : filteredExamCodes.length === 0 ? (
                <div className="card text-center" style={{ padding: 60 }}>
                  <div style={{ display: 'inline-flex', padding: 16, borderRadius: '50%', background: 'rgba(162, 155, 254, 0.1)', marginBottom: 16 }}>
                    <IconKey size={40} color="#A29BFE" />
                  </div>
                  <p className="font-bold mb-1">
                    {examCodes.length === 0 ? 'No exam codes yet' : 'No exam codes match your filters'}
                  </p>
                  <p className="text-muted text-sm mb-2">
                    {examCodes.length === 0 ? 'Generate your first exam code to start an assessment.' : 'Try adjusting your search or status filter.'}
                  </p>
                  {examCodes.length === 0 && (
                    <button className="btn btn-primary" onClick={() => setShowForm(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <IconFlash size={15} color="#FFFFFF" />
                      <span>Generate First Code</span>
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Exam Code</th>
                          <th>College</th>
                          <th>Exam Name</th>
                          <th>Time Window</th>
                          <th>Duration</th>
                          <th>Qs</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paginatedExamCodes.map(ec => {
                  const status = ec.is_archived ? { label: 'Archived', color: '#FBBF24' } : getStatus(ec);
                  return (
                    <tr key={ec.id}>
                      <td>
                        <span style={{ fontFamily: 'monospace', background: 'rgba(108,92,231,0.12)', color: '#a29bfe', borderRadius: 6, padding: '3px 10px', fontSize: '0.85rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
                          {ec.exam_code}
                        </span>
                      </td>
                      <td className="text-muted text-sm">{ec.college?.college_name || '—'}</td>
                      <td>
                        <div className="font-bold text-sm">{ec.exam_name}</div>
                        {(() => {
                          const allocatedSections = (ec.section_ids && ec.section_ids.length > 0)
                            ? ec.section_ids
                            : (ec.section_id ? [ec.section_id] : []);
                          const openEditAllocation = (targetSection?: string) => setEditingCode({
                            exam_code: ec.exam_code,
                            exam_name: ec.exam_name || '',
                            subject: ec.subject || '',
                            duration_minutes: ec.duration_minutes || 60,
                            branch: ec.branch || '',
                            passout_year: ec.passout_year ? String(ec.passout_year) : '',
                            section_ids: allocatedSections,
                            proctoring_enabled: ec.proctoring_enabled !== false,
                            detect_no_face: ((ec as any).proctoring_config?.detect_no_face ?? (ec as any).detect_no_face) !== false,
                            detect_multiple_faces: ((ec as any).proctoring_config?.detect_multiple_faces ?? (ec as any).detect_multiple_faces) !== false,
                            detect_camera_off: ((ec as any).proctoring_config?.detect_camera_off ?? (ec as any).detect_camera_off) !== false,
                            fullscreen_lock: (ec as any).fullscreen_lock !== false,
                            tab_switch_detection: (ec as any).tab_switch_detection !== false,
                            negative_marking: Number(ec.negative_marking || 0),
                            max_violations: Number((ec as any).proctoring_config?.max_violation_points ?? ec.max_violations ?? 3),
                            watermark_opacity: Number((ec as any).watermark_opacity || 0.08),
                            watermark_show_exam_code: (ec as any).watermark_show_exam_code !== false,
                            violation_action: ((ec as any).violation_action || 'terminate') as 'terminate' | 'auto_submit' | 'warn',
                            camera_persistence_seconds: Number((ec as any).camera_persistence_seconds || 4),
                            camera_off_suspend_seconds: Number((ec as any).proctoring_config?.camera_off_suspend_seconds ?? (ec as any).camera_off_suspend_seconds ?? 3),
                            grace_period_seconds: Number((ec as any).proctoring_config?.grace_period_seconds ?? (ec as any).grace_period_seconds ?? 0),
                            no_face_points: Number((ec as any).proctoring_config?.no_face_points ?? (ec as any).no_face_points ?? 1),
                            multi_face_points: Number((ec as any).proctoring_config?.multi_face_points ?? (ec as any).multi_face_points ?? 2),
                            look_away_warnings_per_violation: Number((ec as any).proctoring_config?.look_away_warnings_per_violation ?? (ec as any).look_away_warnings_per_violation ?? 3),
                            college_id: (ec as any).college_id ?? null,
                            is_launched: Boolean(ec.is_launched),
                            ...(targetSection ? { _focusSection: targetSection } : {}),
                          } as any);
                          const downloadAllocationSheet = async (targetSection: string) => {
                            try {
                              const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || '';
                              const res = await axios.get(`${BASE_URL}/api/admin/students/export`, {
                                headers: token ? { Authorization: `Bearer ${token}` } : {},
                                params: {
                                  college_id: (ec as any).college_id || 'ALL',
                                  branch: ec.branch || 'ALL',
                                  section: targetSection,
                                  year: ec.passout_year ? String(ec.passout_year) : 'ALL',
                                  format: 'xlsx',
                                },
                                responseType: 'blob',
                              });
                              const blob = new Blob([res.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = `${ec.exam_code}_Section_${targetSection}_Allocation.xlsx`;
                              a.click();
                              URL.revokeObjectURL(url);
                            } catch {
                              setError(`Failed to download allocation sheet for section ${targetSection}.`);
                            }
                          };

                          const downloadPaperFormat = async (format: 'xlsx' | 'pdf' | 'docx') => {
                            setError('');
                            try {
                              const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || '';
                              const res = await axios.get(`${BASE_URL}/api/admin/exam-codes/${encodeURIComponent(ec.exam_code)}/export-paper?format=${format}`, {
                                headers: token ? { Authorization: `Bearer ${token}` } : {},
                                responseType: 'blob',
                              });
                              const mime = format === 'pdf'
                                ? 'application/pdf'
                                : format === 'docx'
                                  ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                                  : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
                              const blob = new Blob([res.data], { type: mime });
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = `${ec.exam_code}_Question_Paper.${format}`;
                              a.click();
                              URL.revokeObjectURL(url);
                              setSuccess(`Downloaded ${format.toUpperCase()} question paper for "${ec.exam_code}".`);
                            } catch (err: any) {
                              setError(err?.response?.data?.error || `No questions available to download for "${ec.exam_code}".`);
                            }
                          };

                          const reusePaperInNewExam = async () => {
                            setError('');
                            try {
                              if (ec.paper_id) {
                                navigate(`/admin/create-exam?paperId=${encodeURIComponent(ec.paper_id)}`);
                                return;
                              }
                              const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || '';
                              const res = await axios.post(
                                `${BASE_URL}/api/admin/exam-codes/${encodeURIComponent(ec.exam_code)}/save-to-library`,
                                {},
                                { headers: token ? { Authorization: `Bearer ${token}` } : {} }
                              );
                              const savedId = res.data?.paper_id;
                              if (savedId) {
                                navigate(`/admin/create-exam?paperId=${encodeURIComponent(savedId)}`);
                              } else {
                                setSuccess(res.data?.message || `Saved "${ec.exam_code}" to Paper Library.`);
                              }
                            } catch (err: any) {
                              setError(err?.response?.data?.error || `Failed to save "${ec.exam_code}" to Paper Library.`);
                            }
                          };

                          return (
                            <>
                              {ec.paper_id && (
                                <span style={{ display: 'inline-block', marginTop: 3, marginRight: 4, fontSize: '0.67rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: 'rgba(16,185,129,0.16)', color: '#34D399' }}>
                                  Library Paper
                                </span>
                              )}
                              {ec.total_questions > 0 && (
                                <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    onClick={() => void downloadPaperFormat('xlsx')}
                                    title="Download this exam's question paper as Excel (.xlsx)"
                                    style={{ fontSize: '0.66rem', fontWeight: 700, padding: '2px 6px', borderRadius: 4, border: '1px solid rgba(16,185,129,0.45)', background: 'rgba(16,185,129,0.12)', color: '#34D399', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                                  >
                                    <IconDownload size={10} /> XLSX
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void downloadPaperFormat('pdf')}
                                    title="Download this exam's question paper as PDF (.pdf)"
                                    style={{ fontSize: '0.66rem', fontWeight: 700, padding: '2px 6px', borderRadius: 4, border: '1px solid rgba(248,113,113,0.45)', background: 'rgba(248,113,113,0.12)', color: '#FCA5A5', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                                  >
                                    <IconDownload size={10} /> PDF
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void downloadPaperFormat('docx')}
                                    title="Download this exam's question paper as Word Document (.docx)"
                                    style={{ fontSize: '0.66rem', fontWeight: 700, padding: '2px 6px', borderRadius: 4, border: '1px solid rgba(56,189,248,0.45)', background: 'rgba(56,189,248,0.12)', color: '#7DD3FC', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                                  >
                                    <IconDownload size={10} /> DOCX
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void reusePaperInNewExam()}
                                    title="Save to Paper Library & reuse in a new exam for any college or section"
                                    style={{ fontSize: '0.66rem', fontWeight: 700, padding: '2px 6px', borderRadius: 4, border: '1px solid rgba(255,194,0,0.45)', background: 'rgba(255,194,0,0.12)', color: '#FDE047', cursor: 'pointer' }}
                                  >
                                    Reuse ↗
                                  </button>
                                </div>
                              )}
                              {(ec.branch || ec.passout_year || allocatedSections.length > 0) && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                  {ec.branch && (
                                    <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.14)', color: '#38bdf8' }}>
                                      {ec.branch}
                                    </span>
                                  )}
                                  {ec.passout_year && (
                                    <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: 'rgba(234, 179, 8, 0.14)', color: '#facc15' }}>
                                      YOP {ec.passout_year}
                                    </span>
                                  )}
                                  {allocatedSections.map((sec) => (
                                    <span key={sec} style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: 'rgba(168, 85, 247, 0.14)', color: '#c084fc' }}>
                                      Sec {sec}
                                    </span>
                                  ))}
                                </div>
                              )}
                              {allocatedSections.length >= 2 && (
                                <div data-testid={`multi-allocations-${ec.exam_code}`} style={{ marginTop: 8, padding: '6px 8px', borderRadius: 8, background: 'rgba(15, 23, 42, 0.65)', border: '1px solid rgba(168, 85, 247, 0.25)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#C084FC', textTransform: 'uppercase' }}>
                                    Multi-Section Allocations ({allocatedSections.length})
                                  </div>
                                  {allocatedSections.map((sec) => (
                                    <div key={`alloc-row-${ec.id}-${sec}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: '0.74rem', padding: '3px 6px', borderRadius: 6, background: 'rgba(255,255,255,0.03)' }}>
                                      <span style={{ fontWeight: 700, color: '#E2E8F0' }}>Section {sec}</span>
                                      <div style={{ display: 'flex', gap: 4 }}>
                                        <button
                                          type="button"
                                          className="btn btn-ghost btn-sm"
                                          onClick={() => openEditAllocation(sec)}
                                          style={{ padding: '2px 7px', fontSize: '0.7rem', color: '#FBBF24', border: '1px solid rgba(251,191,36,0.35)' }}
                                          title={`Edit allocation for Section ${sec}`}
                                        >
                                          <IconEdit size={11} /> Edit
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn-ghost btn-sm"
                                          onClick={() => void downloadAllocationSheet(sec)}
                                          style={{ padding: '2px 7px', fontSize: '0.7rem', color: '#34D399', border: '1px solid rgba(52,211,153,0.35)' }}
                                          title={`Download student allocation Excel for Section ${sec}`}
                                        >
                                          <IconDownload size={11} /> Download
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </td>
                      <td className="text-muted text-xs" style={{ whiteSpace: 'nowrap' }}>
                        <div>{formatDateTime(ec.start_time)}</div>
                        <div style={{ color: '#64748b' }}>→ {formatDateTime(ec.end_time)}</div>
                      </td>
                      <td className="text-muted">{ec.duration_minutes}m</td>
                      <td className="text-muted">{ec.total_questions}</td>
                      <td>
                        <span style={{ padding: '3px 10px', borderRadius: 999, fontSize: '0.78rem', fontWeight: 700, color: status.color, background: `${status.color}18`, whiteSpace: 'nowrap' }}>
                          {status.label}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button id={`view-ec-${ec.id}`} className="btn btn-secondary btn-sm" onClick={() => setViewingCode(ec)} title="View Exam Details" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <IconEye size={13} />
                            <span>View</span>
                          </button>
                          <button id={`edit-ec-${ec.id}`} className="btn btn-secondary btn-sm" onClick={() => setEditingCode({
                            exam_code: ec.exam_code,
                            exam_name: ec.exam_name || '',
                            subject: ec.subject || '',
                            duration_minutes: ec.duration_minutes || 60,
                            branch: ec.branch || '',
                            passout_year: ec.passout_year ? String(ec.passout_year) : '',
                            section_ids: Array.isArray(ec.section_ids) ? ec.section_ids : (ec.section_id ? [ec.section_id] : []),
                            proctoring_enabled: ec.proctoring_enabled !== false,
                            detect_no_face: ((ec as any).proctoring_config?.detect_no_face ?? (ec as any).detect_no_face) !== false,
                            detect_multiple_faces: ((ec as any).proctoring_config?.detect_multiple_faces ?? (ec as any).detect_multiple_faces) !== false,
                            detect_camera_off: ((ec as any).proctoring_config?.detect_camera_off ?? (ec as any).detect_camera_off) !== false,
                            fullscreen_lock: (ec as any).fullscreen_lock !== false,
                            tab_switch_detection: (ec as any).tab_switch_detection !== false,
                            negative_marking: Number(ec.negative_marking || 0),
                            max_violations: Number((ec as any).proctoring_config?.max_violation_points ?? ec.max_violations ?? 3),
                            watermark_opacity: Number((ec as any).watermark_opacity || 0.08),
                            watermark_show_exam_code: (ec as any).watermark_show_exam_code !== false,
                            violation_action: ((ec as any).violation_action || 'terminate') as 'terminate' | 'auto_submit' | 'warn',
                            camera_persistence_seconds: Number((ec as any).camera_persistence_seconds || 4),
                            camera_off_suspend_seconds: Number((ec as any).proctoring_config?.camera_off_suspend_seconds ?? (ec as any).camera_off_suspend_seconds ?? 3),
                            grace_period_seconds: Number((ec as any).proctoring_config?.grace_period_seconds ?? (ec as any).grace_period_seconds ?? 0),
                            no_face_points: Number((ec as any).proctoring_config?.no_face_points ?? (ec as any).no_face_points ?? 1),
                            multi_face_points: Number((ec as any).proctoring_config?.multi_face_points ?? (ec as any).multi_face_points ?? 2),
                            look_away_warnings_per_violation: Number((ec as any).proctoring_config?.look_away_warnings_per_violation ?? (ec as any).look_away_warnings_per_violation ?? 3),
                            college_id: (ec as any).college_id ?? null,
                            is_launched: Boolean(ec.is_launched),
                          })} title="Edit Exam Details" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, borderColor: 'rgba(234,179,8,0.35)', color: '#FBBF24' }}>
                            <IconEdit size={13} />
                            <span>Edit</span>
                          </button>
                          <button id={`monitor-ec-${ec.id}`} className="btn btn-primary btn-sm" onClick={() => navigate(`/admin/monitor/${ec.exam_code}`)} title="Live Monitor & Waiting Lobby" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <IconFlash size={13} />
                            <span>Lobby</span>
                          </button>
                          {ec.is_active && !ec.is_launched && !ec.is_archived && (
                            <button
                              id={`start-ec-${ec.id}`}
                              className="btn btn-sm"
                              disabled={startingCode === ec.exam_code}
                              onClick={() => void handleQuickStart(ec)}
                              title="Start exam and unlock Waiting Lobby candidates now"
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#10B981', color: '#052E16', fontWeight: 800, border: 'none' }}
                            >
                              <IconFlash size={13} />
                              <span>{startingCode === ec.exam_code ? 'Starting...' : 'Start Exam'}</span>
                            </button>
                          )}
                          <button id={`preview-student-${ec.id}`} className="btn btn-outline btn-sm" onClick={() => setPreviewStudentExam({ code: ec.exam_code, name: ec.exam_name })} title="Preview as student" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, borderColor: 'rgba(56, 189, 248, 0.4)', color: '#38BDF8' }}>
                            <IconEye size={13} color="#38BDF8" />
                            <span>Preview as student</span>
                          </button>
                          <button id={`qr-${ec.id}`} className="btn btn-secondary btn-sm" onClick={() => openQR(ec)} title="View QR & Share" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <IconQrCode size={13} />
                            <span>QR</span>
                          </button>
                          <button id={`import-q-${ec.id}`} className="btn btn-ghost btn-sm" onClick={() => { setImportModal(ec); setImportFile(null); setModalPreviewData(null); setError(''); }} title="Upload Questions" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <IconDownload size={13} />
                            <span>Qs</span>
                          </button>
                          <button id={`leaderboard-ec-${ec.id}`} className="btn btn-ghost btn-sm" onClick={() => navigate(`/leaderboard-ec/${ec.exam_code}`)} title="Leaderboard" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <IconTrophy size={13} color="#F59E0B" />
                          </button>
                          <button id={`toggle-ec-${ec.id}`} className={`btn btn-sm ${ec.is_active ? 'btn-danger' : 'btn-primary'}`} onClick={() => handleToggle(ec)}>
                            {ec.is_active ? 'Off' : 'On'}
                          </button>
                          <button id={`archive-ec-${ec.id}`} className="btn btn-ghost btn-sm" onClick={() => handleArchiveExamCode(ec, !ec.is_archived)} style={{ color: ec.is_archived ? '#34D399' : '#FB923C', border: '1px solid currentColor' }} title={ec.is_archived ? 'Restore exam code' : 'Archive exam code'}>
                            {ec.is_archived ? 'Restore' : 'Archive'}
                          </button>
                          <button
                            id={`delete-ec-${ec.id}`}
                            className="btn btn-ghost btn-sm"
                            onClick={() => setDeleteExamCodeTarget({ examCode: ec })}
                            style={{ color: '#F87171', border: '1px solid rgba(239, 68, 68, 0.4)', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            title="Delete exam permanently"
                          >
                            <IconTrash size={12} />
                            <span>Delete</span>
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
                    page={safeEcPage}
                    pageSize={EC_PAGE_SIZE}
                    totalItems={filteredExamCodes.length}
                    onPageChange={setPage}
                    itemLabel="exam codes"
                  />
                </>
              )}
            </>
          );
        })()}
      </main>

      {/* ── CREATE FORM MODAL ── */}
      <AnimatePresence>
        {showForm && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="modal-overlay" onClick={() => setShowForm(false)}>
            <motion.div initial={{ opacity: 0, scale: 0.94, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94, y: 20 }} transition={{ duration: 0.3 }} className="modal" style={{ maxWidth: 540 }} onClick={e => e.stopPropagation()}>
              <h3 style={{ fontWeight: 800, fontSize: '1.2rem', marginBottom: 6, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconFlash size={18} color="#F59E0B" />
                <span>Generate Exam Code</span>
              </h3>
              <p className="text-muted text-sm" style={{ marginBottom: 20 }}>A unique GR-COLLEGE-XXXXXX code will be auto-generated (legacy LW- codes remain fully supported).</p>

              {error && <div className="alert alert-error mb-2" style={{ fontSize: '0.88rem' }}>{error}</div>}

              <form id="exam-code-form" onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">College *</label>
                  <select className="form-input" value={form.college_id} onChange={e => setForm(p => ({ ...p, college_id: e.target.value, section_ids: [] }))} required
                    style={{ background: 'var(--color-surface-2)', color: 'var(--color-text)' }}>
                    <option value="">Select College</option>
                    {colleges.map(c => <option key={c.id} value={c.id}>{c.college_name} ({c.college_code})</option>)}
                  </select>
                  {colleges.length === 0 && (
                    <div className="text-xs" style={{ marginTop: 4, color: '#FDCB6E', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <IconAlert size={13} color="#FDCB6E" />
                      <span>No colleges found.</span>
                      <button type="button" className="btn-ghost" style={{ color: '#a29bfe', cursor: 'pointer', border: 'none', background: 'transparent', fontSize: '0.78rem', padding: 0, textDecoration: 'underline' }} onClick={() => { setShowForm(false); navigate('/admin/colleges'); }}>Add College first</button>
                    </div>
                  )}
                </div>

                {/* Course, Branch & Passout Year Selection */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">Course</label>
                    <select
                      aria-label="Exam course program"
                      className="form-input"
                      value={form.course}
                      onChange={e => setForm(p => ({ ...p, course: e.target.value, branch: '' }))}
                      style={{ background: 'var(--color-surface-2)', color: 'var(--color-text)' }}
                    >
                      {COURSE_OPTIONS.map(c => (
                        <option key={c.value} value={c.value}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">Branch Target</label>
                    <select
                      aria-label="Exam target branch"
                      className="form-input"
                      value={form.branch}
                      onChange={e => setForm(p => ({ ...p, branch: e.target.value }))}
                      style={{ background: 'var(--color-surface-2)', color: 'var(--color-text)' }}
                    >
                      <option value="">All Branches</option>
                      {getBranchesForCourse(form.course).map(b => (
                        <option key={b.code} value={b.code}>{b.code}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">YOP</label>
                    <select
                      aria-label="Exam passout year"
                      className="form-input"
                      value={form.passout_year}
                      onChange={e => setForm(p => ({ ...p, passout_year: e.target.value }))}
                      style={{ background: 'var(--color-surface-2)', color: 'var(--color-text)' }}
                    >
                      <option value="">All YOP</option>
                      {[2025, 2026, 2027, 2028, 2029, 2030].map(yr => (
                        <option key={yr} value={String(yr)}>{yr}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* College Sections Multi-Select */}
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">College Sections (Optional — leave empty for all sections)</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {buildSectionChoices(
                      form.college_id
                        ? hierarchySections.filter(sec => Number(sec.college_id) === Number(form.college_id))
                        : [],
                      form.branch
                    ).map(sec => {
                      const active = form.section_ids.includes(sec);
                      return (
                        <button
                          key={sec}
                          type="button"
                          onClick={() =>
                            setForm(p => ({
                              ...p,
                              section_ids: active
                                ? p.section_ids.filter(s => s !== sec)
                                : [...p.section_ids, sec],
                            }))
                          }
                          style={{
                            padding: '4px 10px',
                            borderRadius: 6,
                            fontSize: '0.78rem',
                            fontWeight: active ? 700 : 500,
                            cursor: 'pointer',
                            background: active ? 'rgba(168, 85, 247, 0.22)' : 'rgba(255,255,255,0.04)',
                            color: active ? '#e9d5ff' : '#94a3b8',
                            border: active ? '1px solid #a855f7' : '1px solid rgba(255,255,255,0.1)',
                          }}
                        >
                          {sec}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Exam Name *</label>
                  <input className="form-input" placeholder="CRT-DAY-12 / Aptitude Mock Test" value={form.exam_name} onChange={e => setForm(p => ({ ...p, exam_name: e.target.value }))} required />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">Subject</label>
                    <input className="form-input" placeholder="Aptitude / Coding" value={form.subject} onChange={e => setForm(p => ({ ...p, subject: e.target.value }))} />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">Total Questions</label>
                    <input className="form-input" type="number" min="1" max="200" value={form.total_questions} onChange={e => setForm(p => ({ ...p, total_questions: e.target.value }))} />
                  </div>
                </div>

                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Duration (minutes)</label>
                  <input className="form-input" type="number" min="5" max="300" value={form.duration_minutes} onChange={e => setForm(p => ({ ...p, duration_minutes: e.target.value }))} />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">Start Time *</label>
                    <input className="form-input" type="datetime-local" value={form.start_time} onChange={e => setForm(p => ({ ...p, start_time: e.target.value }))} required />
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label">End Time *</label>
                    <input className="form-input" type="datetime-local" value={form.end_time} onChange={e => setForm(p => ({ ...p, end_time: e.target.value }))} required />
                  </div>
                </div>

                <div style={{ background: 'rgba(108,92,231,0.08)', border: '1px solid rgba(108,92,231,0.2)', borderRadius: 10, padding: '12px 16px', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                  Code preview: <strong style={{ color: '#a29bfe', fontFamily: 'monospace' }}>GR-{form.college_id ? (colleges.find(c => String(c.id) === form.college_id)?.college_code || 'CODE') : 'CODE'}-XXXXXX</strong>
                  <br />Share this code with your entire college batch. Existing LW- and new GR- codes are accepted seamlessly.
                </div>

                <div style={{ display: 'flex', gap: 12 }}>
                  <button id="exam-code-form-cancel" type="button" className="btn btn-ghost btn-full" onClick={() => setShowForm(false)}>Cancel</button>
                  <button id="exam-code-form-generate" type="submit" className="btn btn-primary btn-full" disabled={saving || colleges.length === 0} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                    {saving ? <><div className="btn-spinner" /> Generating...</> : <><IconFlash size={15} /><span>Generate Code</span></>}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── QR MODAL ── */}
      <AnimatePresence>
        {qrModal && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="modal-overlay" onClick={() => setQrModal(null)}>
            <motion.div initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.94 }} className="modal" style={{ maxWidth: 420, textAlign: 'center' }} onClick={e => e.stopPropagation()}>
              <h3 style={{ fontWeight: 800, fontSize: '1.2rem', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconQrCode size={18} color="#A29BFE" />
                <span>Exam Code QR</span>
              </h3>
              <p className="text-muted text-sm" style={{ marginBottom: 16 }}>Share this QR or code with your college batch</p>

              <div style={{ display: 'inline-block', background: '#fff', borderRadius: 12, padding: 16, marginBottom: 16 }}>
                <img src={qrModal.qrUrl} alt="Exam Code QR" style={{ width: 220, height: 220, display: 'block' }} />
              </div>

              <div style={{ fontFamily: 'monospace', fontSize: '1.3rem', fontWeight: 900, color: '#a29bfe', marginBottom: 12, letterSpacing: '0.06em' }}>
                {qrModal.code.exam_code}
              </div>

              <div style={{ background: 'rgba(108,92,231,0.08)', borderRadius: 10, padding: '12px 16px', marginBottom: 20, fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'left' }}>
                <div style={{ marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <IconFileText size={13} color="#A29BFE" />
                  <span>{qrModal.code.exam_name}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <IconClock size={13} color="#94A3B8" />
                  <span>{qrModal.code.duration_minutes} min | {qrModal.code.total_questions} questions</span>
                </div>
                <div style={{ marginTop: 8, wordBreak: 'break-all', color: '#a29bfe', fontSize: '0.78rem' }}>
                  {qrModal.entryUrl}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
                <a
                  href={qrModal.qrUrl}
                  download={`${qrModal.code.exam_code}-qr.png`}
                  className="btn btn-primary btn-sm"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <IconDownload size={13} />
                  <span>Download QR</span>
                </a>
                <button onClick={() => navigator.clipboard.writeText(qrModal.code.exam_code)} className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <IconClipboard size={13} />
                  <span>Copy Code</span>
                </button>
                <button id="close-qr-modal" onClick={() => setQrModal(null)} className="btn btn-ghost btn-sm">Close</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── IMPORT QUESTIONS MODAL (WITH PARSED PREVIEW) ── */}
      <AnimatePresence>
        {importModal && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="modal-overlay" onClick={() => setImportModal(null)}>
            <motion.div initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.94 }} className="modal" style={{ maxWidth: modalPreviewData ? 920 : 520, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
              <h3 style={{ fontWeight: 800, fontSize: '1.2rem', marginBottom: 4, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconDownload size={18} color="#38BDF8" />
                <span>Upload &amp; Preview Questions</span>
              </h3>
              <p className="text-muted text-sm" style={{ marginBottom: 4 }}>Exam code: <strong style={{ color: '#a29bfe', fontFamily: 'monospace' }}>{importModal.exam_code}</strong></p>
              <p className="text-muted text-xs" style={{ marginBottom: 14 }}>Choose an .xlsx, .xls, .csv, or .docx file to inspect every parsed question, section duration, options, code blocks, images, and row errors before saving.</p>

              {error && <div className="alert alert-error mb-2" style={{ fontSize: '0.88rem' }}>{error}</div>}

              <div
                className="upload-zone"
                onClick={() => fileRef.current?.click()}
                style={{ marginBottom: 14, cursor: 'pointer', padding: modalPreviewData ? '14px 16px' : undefined }}
              >
                <div className="upload-icon" style={{ display: 'flex', justifyContent: 'center', marginBottom: 6 }}>
                  <IconChart size={28} color="#38BDF8" />
                </div>
                <div className="upload-text">{importFile ? importFile.name : 'Click to select Excel (.xlsx/.xls), CSV, or Word (.docx)'}</div>
                <div className="upload-hint">Max 5MB &bull; Preview loads automatically before saving</div>
                <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,.docx" style={{ display: 'none' }} onChange={e => handleModalFileSelected(e.target.files?.[0] || null, importModal)} />
              </div>

              {modalValidating && (
                <div style={{ textAlign: 'center', padding: 18, color: '#94a3b8', fontSize: '0.85rem' }}>
                  <div className="btn-spinner" style={{ margin: '0 auto 8px' }} />
                  Parsing &amp; validating rows...
                </div>
              )}

              {modalPreviewData && (
                <div style={{ flex: 1, overflowY: 'auto', marginBottom: 14, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, padding: 12, background: 'rgba(15, 23, 42, 0.7)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, fontSize: '0.8rem', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ color: '#e2e8f0', fontWeight: 700 }}>
                      Parsed {modalPreviewData.total_rows} rows &bull; <span style={{ color: '#4ade80' }}>{modalPreviewData.valid_count} valid</span> &bull; <span style={{ color: '#f87171' }}>{modalPreviewData.invalid_count} invalid/duplicate</span>
                    </span>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => navigate(`/admin/questions/import?examCode=${importModal.exam_code}`)}>
                      Open Full Row Editor &rarr;
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {modalPreviewData.preview.map((q: any, idx: number) => (
                      <div key={idx} style={{ padding: 10, borderRadius: 8, background: q.valid ? 'rgba(34, 197, 94, 0.06)' : 'rgba(239, 68, 68, 0.09)', border: `1px solid ${q.valid ? 'rgba(34, 197, 94, 0.3)' : 'rgba(239, 68, 68, 0.35)'}` }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                          <span style={{ fontSize: '0.72rem', fontWeight: 800, color: q.valid ? '#4ade80' : '#fca5a5' }}>
                            Row #{q.row_number} &bull; {q.type} &bull; {q.valid ? 'VALID' : q.duplicate ? 'DUPLICATE' : 'INVALID'}
                          </span>
                          <button type="button" onClick={() => handleRemoveModalPreviewRow(idx)} className="btn btn-ghost btn-sm" style={{ padding: '2px 6px', color: '#f87171', fontSize: '0.7rem' }}>
                            <IconTrash size={12} color="#f87171" /> Remove
                          </button>
                        </div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#f8fafc', marginBottom: 4 }}>{q.question || '(Empty question)'}</div>
                        {q.starter_code && (
                          <pre style={{ margin: '4px 0', padding: 6, borderRadius: 4, background: '#070b14', fontSize: '0.72rem', color: '#38BDF8', overflowX: 'auto' }}>{q.starter_code}</pre>
                        )}
                        {q.diagram_url && (
                          <div style={{ display: 'inline-block', background: '#FFFFFF', padding: 4, borderRadius: 6, marginBottom: 4 }}>
                            <img src={q.diagram_url} alt={`Row ${q.row_number}`} style={{ maxHeight: 74, maxWidth: 240, objectFit: 'contain', borderRadius: 4, display: 'block' }} />
                          </div>
                        )}
                        {q.type !== 'Coding' && (
                          <div style={{ fontSize: '0.74rem', color: '#cbd5e1', marginBottom: 4 }}>
                            A: {q.option_a || '-'} | B: {q.option_b || '-'} | C: {q.option_c || '-'} | D: {q.option_d || '-'} &bull; <strong style={{ color: '#4ade80' }}>Ans: {q.correct_answer || '-'}</strong>
                          </div>
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                          <label
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#38BDF8', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer', padding: '1px 7px', borderRadius: 4, border: '1px solid rgba(56,189,248,0.35)', background: 'rgba(56,189,248,0.08)' }}
                          >
                            <span>{q.diagram_url ? 'Replace Image' : '+ Attach Image'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              style={{ display: 'none' }}
                              onChange={(e) => {
                                const imgFile = e.target.files?.[0];
                                e.target.value = '';
                                if (!imgFile || imgFile.size > 1_500_000) return;
                                const reader = new FileReader();
                                reader.onload = () => {
                                  if (typeof reader.result !== 'string') return;
                                  const nextUrl = reader.result;
                                  setModalPreviewData((prev: any) => {
                                    if (!prev) return prev;
                                    const nextRows = prev.preview.map((row: any, i: number) => {
                                      if (i !== idx) return row;
                                      const remErrs = (row.errors || []).filter((err: string) => !/diagram|image/i.test(err));
                                      return { ...row, diagram_url: nextUrl, errors: remErrs, valid: remErrs.length === 0 };
                                    });
                                    const validCount = nextRows.filter((r: any) => r.valid).length;
                                    return { ...prev, preview: nextRows, valid_count: validCount, invalid_count: nextRows.length - validCount };
                                  });
                                };
                                reader.readAsDataURL(imgFile);
                              }}
                            />
                          </label>
                          {q.diagram_url && (
                            <button
                              type="button"
                              onClick={() => {
                                setModalPreviewData((prev: any) => {
                                  if (!prev) return prev;
                                  const nextRows = prev.preview.map((row: any, i: number) => i === idx ? { ...row, diagram_url: '' } : row);
                                  return { ...prev, preview: nextRows };
                                });
                              }}
                              style={{ fontSize: '0.7rem', padding: '1px 7px', borderRadius: 4, border: '1px solid rgba(239,68,68,0.38)', background: 'rgba(239,68,68,0.12)', color: '#FCA5A5', cursor: 'pointer', fontWeight: 700 }}
                            >
                              Remove Image
                            </button>
                          )}
                        </div>
                        {q.errors && q.errors.length > 0 && (
                          <div style={{ marginTop: 4, fontSize: '0.72rem', color: '#fecaca', fontFamily: 'monospace' }}>
                            {q.errors.map((e: string, i: number) => <div key={i}>&bull; {e}</div>)}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-ghost btn-full" onClick={() => setImportModal(null)}>Cancel</button>
                <button id="import-questions-submit" type="button" className="btn btn-primary btn-full" disabled={!modalPreviewData || modalPreviewData.valid_count === 0 || importing} onClick={handleImport} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  {importing ? <><div className="btn-spinner" /> Saving...</> : <><IconDownload size={14} /><span>Confirm and Save ({modalPreviewData?.valid_count || 0} Valid)</span></>}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {previewStudentExam && (
        <StudentPreviewModal
          examCode={previewStudentExam.code}
          examTitle={previewStudentExam.name}
          onClose={() => setPreviewStudentExam(null)}
        />
      )}

      {/* View Exam Code Modal */}
      {viewingCode && (
        <div className="modal-overlay" onClick={() => setViewingCode(null)}>
          <div className="modal" data-testid="view-exam-code-modal" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: '0.72rem', color: '#38BDF8', fontWeight: 800, textTransform: 'uppercase' }}>Exam Code Profile</div>
                <h3 style={{ margin: '2px 0 0', fontWeight: 800 }}>{viewingCode.exam_name}</h3>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setViewingCode(null)}><IconCross size={16} /></button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.84rem', marginBottom: 16 }}>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Code</div><div style={{ fontWeight: 800, color: '#A29BFE', fontFamily: 'monospace' }}>{viewingCode.exam_code}</div></div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>College</div><div style={{ fontWeight: 600 }}>{viewingCode.college?.college_name || '—'}</div></div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Branch / YOP</div><div style={{ fontWeight: 700 }}>{viewingCode.branch || 'All'} • {viewingCode.passout_year || 'All Years'}</div></div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Duration / Qs</div><div style={{ fontWeight: 700 }}>{viewingCode.duration_minutes} mins • {viewingCode.total_questions} Qs</div></div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setViewingCode(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Exam Code Modal */}
      {editingCode && (
        <div className="modal-overlay" onClick={() => !editSaving && setEditingCode(null)}>
          <div className="modal" data-testid="edit-exam-code-modal" style={{ maxWidth: 580, maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontWeight: 800 }}>Edit Exam — {editingCode.exam_code}</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingCode(null)}><IconCross size={16} /></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); submitEditExamCode(false); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="form-group" style={{ margin: 0 }}>
                <label className="form-label">Exam Name *</label>
                <input className="form-input" required value={editingCode.exam_name} onChange={e => setEditingCode({ ...editingCode, exam_name: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 0.7fr', gap: 10 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Subject</label>
                  <input className="form-input" value={editingCode.subject} onChange={e => setEditingCode({ ...editingCode, subject: e.target.value })} />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Duration (mins)</label>
                  <input className="form-input" type="number" min={5} value={editingCode.duration_minutes} onChange={e => setEditingCode({ ...editingCode, duration_minutes: Number(e.target.value) })} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Branch</label>
                  <input className="form-input" value={editingCode.branch} onChange={e => setEditingCode({ ...editingCode, branch: e.target.value.toUpperCase() })} placeholder="CSE" />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Passout Year</label>
                  <input className="form-input" type="number" value={editingCode.passout_year} onChange={e => setEditingCode({ ...editingCode, passout_year: e.target.value })} placeholder="2026" />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Max Strikes</label>
                  <input className="form-input" type="number" min={1} value={editingCode.max_violations} onChange={e => setEditingCode({ ...editingCode, max_violations: Number(e.target.value) })} />
                </div>
              </div>
              {/* Editable Target Section Allocations */}
              <div className="form-group" style={{ margin: 0, padding: '10px 12px', borderRadius: 10, background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(168, 85, 247, 0.28)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                  <label className="form-label" style={{ margin: 0, color: '#C084FC' }}>
                    Allocated Section(s) {editingCode._focusSection ? `(Focused: ${editingCode._focusSection})` : ''}
                  </label>
                  <span style={{ fontSize: '0.7rem', color: '#94A3B8' }}>
                    {editingCode.section_ids.length > 0 ? `${editingCode.section_ids.length} selected` : 'All Sections'}
                  </span>
                </div>
                {(() => {
                  const colSectionRows = hierarchySections.filter(
                    (s: any) => !editingCode.college_id || String(s.college_id) === String(editingCode.college_id)
                  );
                  const baseOpts = buildSectionChoices(colSectionRows, editingCode.branch || undefined);
                  const allOpts = Array.from(new Set([...baseOpts, ...editingCode.section_ids]));
                  return (
                    <>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                        {allOpts.map((sec) => {
                          const active = editingCode.section_ids.some((x) => x.toUpperCase() === sec.toUpperCase());
                          const isFocused = editingCode._focusSection && editingCode._focusSection.toUpperCase() === sec.toUpperCase();
                          return (
                            <button
                              key={`edit-sec-${sec}`}
                              type="button"
                              onClick={() => {
                                const exists = editingCode.section_ids.some((x) => x.toUpperCase() === sec.toUpperCase());
                                const next = exists
                                  ? editingCode.section_ids.filter((x) => x.toUpperCase() !== sec.toUpperCase())
                                  : [...editingCode.section_ids, sec];
                                setEditingCode({ ...editingCode, section_ids: next });
                              }}
                              style={{
                                padding: '4px 10px',
                                borderRadius: 6,
                                fontSize: '0.76rem',
                                fontWeight: active ? 700 : 500,
                                cursor: 'pointer',
                                background: active ? 'rgba(168, 85, 247, 0.28)' : '#1E293B',
                                color: active ? '#F3E8FF' : '#94A3B8',
                                border: isFocused
                                  ? '1.5px solid #FBBF24'
                                  : active
                                    ? '1px solid #A855F7'
                                    : '1px solid rgba(255,255,255,0.1)',
                              }}
                            >
                              {active ? `✓ ${sec}` : sec}
                            </button>
                          );
                        })}
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          className="form-input form-input-sm"
                          placeholder="Add custom section (e.g. CSE-E)"
                          value={editCustomSection}
                          onChange={(e) => setEditCustomSection(e.target.value.toUpperCase())}
                          style={{ flex: 1 }}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            const val = editCustomSection.trim().toUpperCase();
                            if (!val) return;
                            if (!editingCode.section_ids.some((x) => x.toUpperCase() === val)) {
                              setEditingCode({ ...editingCode, section_ids: [...editingCode.section_ids, val] });
                            }
                            setEditCustomSection('');
                          }}
                        >
                          Add
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Violation Action</label>
                  <select
                    className="form-input"
                    value={editingCode.violation_action}
                    onChange={e => setEditingCode({ ...editingCode, violation_action: e.target.value as any })}
                  >
                    <option value="terminate">Terminate</option>
                    <option value="auto_submit">Auto Submit</option>
                    <option value="warn">Warn Only</option>
                  </select>
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Cam Persistence (s)</label>
                  <input
                    className="form-input"
                    type="number"
                    min={2}
                    max={15}
                    value={editingCode.camera_persistence_seconds}
                    onChange={e => setEditingCode({ ...editingCode, camera_persistence_seconds: Math.max(2, Number(e.target.value) || 4) })}
                  />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Grace Time (s)</label>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    max={600}
                    value={editingCode.grace_period_seconds ?? 0}
                    onChange={e => setEditingCode({ ...editingCode, grace_period_seconds: Math.max(0, Number(e.target.value) || 0) })}
                  />
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">No-Face / Multi-Face Pts</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="form-input"
                      type="number"
                      min={0}
                      max={10}
                      title="No-Face points (>3s)"
                      value={editingCode.no_face_points ?? 1}
                      onChange={e => setEditingCode({ ...editingCode, no_face_points: Math.max(0, Number(e.target.value) || 0) })}
                    />
                    <input
                      className="form-input"
                      type="number"
                      min={0}
                      max={10}
                      title="Multi-Face points"
                      value={editingCode.multi_face_points ?? 2}
                      onChange={e => setEditingCode({ ...editingCode, multi_face_points: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                </div>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Look-Away Warns / Pt</label>
                  <input
                    className="form-input"
                    type="number"
                    min={1}
                    max={10}
                    value={editingCode.look_away_warnings_per_violation || 3}
                    onChange={e => setEditingCode({ ...editingCode, look_away_warnings_per_violation: Math.max(1, Number(e.target.value) || 3) })}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">Watermark Opacity ({Math.round(editingCode.watermark_opacity * 100)}%)</label>
                  <input
                    type="range"
                    min={0.03}
                    max={0.25}
                    step={0.01}
                    value={editingCode.watermark_opacity}
                    onChange={e => setEditingCode({ ...editingCode, watermark_opacity: Number(e.target.value) })}
                    style={{ width: '100%', accentColor: '#EAA812', marginTop: 8 }}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', color: '#E2E8F0', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editingCode.proctoring_enabled !== false}
                    onChange={e => setEditingCode({ ...editingCode, proctoring_enabled: e.target.checked })}
                    style={{ width: 15, height: 15, accentColor: '#EAA812' }}
                  />
                  <span>AI Camera Proctoring Required (Camera ON / OFF)</span>
                </label>
                {editingCode.proctoring_enabled !== false && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, paddingLeft: 22, paddingTop: 2, paddingBottom: 4 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: '#CBD5E1', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={editingCode.detect_no_face !== false}
                        onChange={e => setEditingCode({ ...editingCode, detect_no_face: e.target.checked })}
                        style={{ accentColor: '#38BDF8' }}
                      />
                      <span>No Person Detection</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: '#CBD5E1', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={editingCode.detect_multiple_faces !== false}
                        onChange={e => setEditingCode({ ...editingCode, detect_multiple_faces: e.target.checked })}
                        style={{ accentColor: '#EF4444' }}
                      />
                      <span>Multi-Face Detection</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: '#CBD5E1', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={editingCode.detect_camera_off !== false}
                        onChange={e => setEditingCode({ ...editingCode, detect_camera_off: e.target.checked })}
                        style={{ accentColor: '#F59E0B' }}
                      />
                      <span>Camera Off / Covered Suspend</span>
                    </label>
                  </div>
                )}
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', color: '#E2E8F0', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editingCode.fullscreen_lock !== false}
                    onChange={e => setEditingCode({ ...editingCode, fullscreen_lock: e.target.checked })}
                    style={{ width: 15, height: 15, accentColor: '#EAA812' }}
                  />
                  <span>Out-of-Screen / Fullscreen Exit Violation Lock</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', color: '#E2E8F0', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editingCode.tab_switch_detection !== false}
                    onChange={e => setEditingCode({ ...editingCode, tab_switch_detection: e.target.checked })}
                    style={{ width: 15, height: 15, accentColor: '#EAA812' }}
                  />
                  <span>Tab Switch / Window Minimize Violation Detection</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem', color: '#E2E8F0', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editingCode.watermark_show_exam_code !== false}
                    onChange={e => setEditingCode({ ...editingCode, watermark_show_exam_code: e.target.checked })}
                    style={{ width: 15, height: 15, accentColor: '#EAA812' }}
                  />
                  <span>Show Exam Code in diagonal watermark (Candidate Name + Hall Ticket always visible)</span>
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setEditingCode(null)} disabled={editSaving}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={editSaving}>{editSaving ? 'Saving...' : 'Save Changes'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteExamCodeTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 10002, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !deletingExamCode && setDeleteExamCodeTarget(null)}
        >
          <div
            className="card"
            data-testid="delete-exam-code-confirm-modal"
            style={{ width: '100%', maxWidth: 460, background: '#0B1226', border: '1.5px solid rgba(239, 68, 68, 0.5)', borderRadius: 16, padding: 24, color: '#F8FAFC' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '1.12rem', fontWeight: 800, color: '#FCA5A5' }}>
              {deleteExamCodeTarget.hasLinkedRecords ? 'Exam Has Linked Attempts / Results' : 'Delete Exam Permanently?'}
            </h3>
            <p style={{ margin: '0 0 16px', fontSize: '0.88rem', color: '#CBD5E1', lineHeight: 1.5 }}>
              {deleteExamCodeTarget.warning ||
                `Delete "${deleteExamCodeTarget.examCode.exam_name}" (${deleteExamCodeTarget.examCode.exam_code}) permanently? Any unused questions attached only to this exam code will also be removed.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDeleteExamCodeTarget(null)}
                disabled={deletingExamCode}
              >
                Cancel
              </button>
              {deleteExamCodeTarget.hasLinkedRecords && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ borderColor: 'rgba(249, 115, 22, 0.5)', color: '#FDBA74' }}
                  onClick={async () => {
                    const ec = deleteExamCodeTarget.examCode;
                    setDeleteExamCodeTarget(null);
                    await handleArchiveExamCode(ec, true);
                  }}
                  disabled={deletingExamCode}
                >
                  Archive Instead (Recommended)
                </button>
              )}
              <button
                type="button"
                data-testid="confirm-delete-exam-code-btn"
                className="btn btn-sm"
                style={{ background: '#DC2626', color: '#FFFFFF', border: 'none', fontWeight: 700 }}
                onClick={() => void handleConfirmDeleteExamCode(Boolean(deleteExamCodeTarget.hasLinkedRecords), Boolean(deleteExamCodeTarget.confirmLiveExam))}
                disabled={deletingExamCode}
              >
                {deletingExamCode ? 'Deleting...' : deleteExamCodeTarget.hasLinkedRecords ? 'Delete Exam & Attempts' : 'Delete Permanently'}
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

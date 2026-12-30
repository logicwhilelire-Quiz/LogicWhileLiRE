import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { listExams, activateExam, createExam, startExam, updateExamSettings, archiveExamById, deleteExamById, extractErrorMessage } from '../../lib/api';
import { API_BASE_URL } from '../../lib/config';
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import BrandLogo from '../../components/BrandLogo';
import LiveExamConfirmModal, { type AffectedLiveExamItem } from '../../components/admin/LiveExamConfirmModal';
import { getStaffSessionUser, getActivePortalToken } from '../../lib/staffSession';
import { generateSystemBackupArchive, exportRosterCsvString } from '../../lib/adminRosterStore';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
} from '../../constants/academicCatalog';
import {
  IconLock,
  IconPlus,
  IconFlash,
  IconRocket,
  IconStop,
  IconDownload,
  IconChart,
  IconEdit,
  IconRadio,
  IconClipboard,
  IconCamera,
  IconShield,
  IconProhibit,
  IconRefresh,
  IconTrophy,
  IconKey,
  IconTarget,
  IconAlert,
  IconCheck,
  IconCross,
  IconFileText,
  IconLaunch,
  IconClock,
  IconEye,
  IconTrash,
} from '../../components/icons/HumanIcons';
import StudentPreviewModal from '../../components/exam/StudentPreviewModal';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';


interface ExamItem {
  id: string;
  title: string;
  exam_code?: string;
  college_name?: string;
  branch?: string | null;
  sections?: string[];
  duration_minutes: number;
  passing_percentage?: number;
  is_active: boolean;
  is_launched?: boolean;
  is_archived?: boolean;
  archived_at?: string | null;
  passout_year?: number | null;
  section_id?: string | null;
  results_published?: boolean;
  proctoring_enabled?: boolean;
  leaderboard_enabled?: boolean;
  negative_marking?: number;
  shuffle_questions?: boolean;
  shuffle_options?: boolean;
  allow_reentry?: boolean;
  fullscreen_lock?: boolean;
  tab_switch_detection?: boolean;
  created_at: string;
}

export default function ExamControl() {
  const navigate = useNavigate();
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingExam, setEditingExam] = useState<ExamItem | null>(null);
  const [viewingExam, setViewingExam] = useState<ExamItem | null>(null);
  const [previewStudentExam, setPreviewStudentExam] = useState<{ code: string; name: string } | null>(null);
  const [courseFilter, setCourseFilter] = useState<string>('ALL');
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [examSearch, setExamSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const EXAMS_PAGE_SIZE = 15;
  const [liveConfirm, setLiveConfirm] = useState<{
    actionTitle: string;
    actionDescription: string;
    affectedExams: AffectedLiveExamItem[];
    onProceed: () => Promise<void>;
  } | null>(null);
  const [liveConfirmLoading, setLiveConfirmLoading] = useState(false);
  const [deleteExamTarget, setDeleteExamTarget] = useState<{
    exam: ExamItem;
    warning?: string;
    hasLinkedRecords?: boolean;
    confirmLiveExam?: boolean;
  } | null>(null);
  const [deletingExam, setDeletingExam] = useState(false);

  // Master Exam Command State
  const [selectedControlCode, setSelectedControlCode] = useState<string>('');
  const [examLifeState, setExamLifeState] = useState<'idle' | 'lobby' | 'started' | 'paused' | 'stopped'>('idle');
  const [commandFeedback, setCommandFeedback] = useState<string | null>(null);
  const [commandFeedbackTone, setCommandFeedbackTone] = useState<'success' | 'error'>('success');

  const showFeedback = (msg: string, tone: 'success' | 'error' = 'success', autoClearMs = tone === 'success' ? 5000 : 7000) => {
    setCommandFeedbackTone(tone);
    setCommandFeedback(msg);
    if (autoClearMs > 0) {
      setTimeout(() => setCommandFeedback(null), autoClearMs);
    }
  };

  const currentUser = getStaffSessionUser();
  const isSuperAdmin =
    currentUser.role === 'super_admin' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'inspector' ||
    currentUser.role === 'college_admin';

  useEffect(() => {
    try {
      const state = (localStorage.getItem(`admin_exam_state_${selectedControlCode}`) as any) || 'idle';
      setExamLifeState(state);
    } catch {}
  }, [selectedControlCode]);

  const broadcastExamCommand = (code: string, state: 'idle' | 'lobby' | 'started' | 'paused' | 'stopped', msg: string, durationMinutes?: number) => {
    try {
      localStorage.setItem(`admin_exam_state_${code}`, state);
      if (state === 'started') {
        localStorage.setItem(`admin_exam_started_at_${code}`, String(Date.now()));
        // Store duration so WaitingLobby can use the real exam duration (not hardcoded 3600)
        const dur = durationMinutes || exams.find((e) => e.exam_code === code || e.id === code)?.duration_minutes || 60;
        localStorage.setItem(`admin_exam_duration_${code}`, String(dur * 60));
      }
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('logicwhilelire_admin_exam_commands');
        bc.postMessage({ examCode: code, state, timestamp: Date.now(), durationMinutes: durationMinutes || exams.find((e) => e.exam_code === code || e.id === code)?.duration_minutes || 60 });
        bc.close();
      }
    } catch {}
    setExamLifeState(state);
    setCommandFeedback(msg);
    setTimeout(() => setCommandFeedback(null), 5000);
  };

  const sendServerExamControl = async (action: 'lobby' | 'pause' | 'resume' | 'stop') => {
    if (!selectedControlCode) return;
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
    await axios.post(
      `${API_BASE_URL}/api/v1/exams/${encodeURIComponent(selectedControlCode)}/control`,
      { action },
      { headers: token ? { Authorization: `Bearer ${token}` } : {} }
    );
  };

  const handleLaunchLobbyCommand = async () => {
    if (!selectedControlCode) return;
    try {
      await sendServerExamControl('lobby');
      broadcastExamCommand(selectedControlCode, 'lobby', `Exam Lobby for [${selectedControlCode}] is now OPEN across all terminals. Students can enter the waiting room.`);
    } catch (err: any) {
      setCommandFeedback(`Lobby Open Failed: ${err?.response?.data?.error || err?.message || 'Server error opening lobby.'}`);
    }
  };

  const handleStartExamCommand = async () => {
    if (!selectedControlCode) return;
    const selectedExam = exams.find((e) => e.exam_code === selectedControlCode || e.id === selectedControlCode);
    try {
      await startExam(selectedControlCode, { allow_late_join: false });
      broadcastExamCommand(
        selectedControlCode,
        'started',
        `EXAM STARTED: Administrator dispatched the official start command for ${selectedControlCode}. Student assessment timers are live.`,
        selectedExam?.duration_minutes
      );
    } catch (err: any) {
      const errMsg = err?.response?.data?.error || err?.message || `Failed to start exam ${selectedControlCode}.`;
      setCommandFeedback(`Start Blocked: ${errMsg}`);
    }
  };


  const handlePauseExamCommand = async () => {
    if (!selectedControlCode) return;
    try {
      await sendServerExamControl('pause');
      broadcastExamCommand(selectedControlCode, 'paused', `EXAM PAUSED: Active student testing screens for ${selectedControlCode} are frozen globally.`);
    } catch (err: any) {
      setCommandFeedback(`Pause Failed: ${err?.response?.data?.error || err?.message || 'Server error pausing exam.'}`);
    }
  };

  const handleResumeExamCommand = async () => {
    if (!selectedControlCode) return;
    try {
      await sendServerExamControl('resume');
      broadcastExamCommand(selectedControlCode, 'started', `EXAM RESUMED: Student screens for ${selectedControlCode} are unlocked and countdown has resumed.`);
    } catch (err: any) {
      setCommandFeedback(`Resume Failed: ${err?.response?.data?.error || err?.message || 'Server error resuming exam.'}`);
    }
  };

  const handleStopExamCommand = async () => {
    if (!selectedControlCode) return;
    if (!window.confirm(`Are you sure you want to stop and terminate exam [${selectedControlCode}]? All active student exams will be force-submitted and locked.`)) return;
    try {
      await sendServerExamControl('stop');
      broadcastExamCommand(selectedControlCode, 'stopped', `EXAM TERMINATED: Central command has ended the assessment globally. All answers auto-submitted.`);
    } catch (err: any) {
      setCommandFeedback(`Terminate Failed: ${err?.response?.data?.error || err?.message || 'Server error terminating exam.'}`);
    }
  };

  const fetchRosterFromServer = async () => {
    const token = getActivePortalToken(true);
    const res = await axios.get(`${API_BASE_URL}/api/admin/students`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return (res.data?.students || []).map((s: any) => ({
      id: String(s.id || s.roll_number),
      hall_ticket: s.roll_number || s.hall_ticket || '',
      name: s.name || '',
      email: s.email || '',
      college_name: s.college_name || '',
      branch: s.branch || s.branch_code || '',
      section: s.section || '',
      batch: s.batch || '',
      passout_year: s.passout_year || s.year_of_passing || 0,
      is_verified: s.is_verified !== false,
      is_blocked: Boolean(s.is_blocked),
      block_reason: s.block_reason,
    }));
  };

  const handleBackupCompleteSystem = async () => {
    let roster;
    try { roster = await fetchRosterFromServer(); }
    catch (err: any) {
      setCommandFeedback(`Backup failed — could not read students from the server: ${err?.response?.data?.error || err.message}`);
      setTimeout(() => setCommandFeedback(null), 6000);
      return;
    }
    const backup = generateSystemBackupArchive(roster);
    const fullBackup = {
      ...backup,
      exams,
      active_commands: {
        examCode: selectedControlCode,
        state: examLifeState,
      },
    };
    const blob = new Blob([JSON.stringify(fullBackup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LogicWhileLiRE_Complete_System_Backup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setCommandFeedback(`Full System Data Backup successfully generated and downloaded!`);
    setTimeout(() => setCommandFeedback(null), 5000);
  };

  const handleExportCsv = async () => {
    let roster;
    try { roster = await fetchRosterFromServer(); }
    catch (err: any) {
      setCommandFeedback(`Export failed — could not read students from the server: ${err?.response?.data?.error || err.message}`);
      setTimeout(() => setCommandFeedback(null), 6000);
      return;
    }
    const csvContent = exportRosterCsvString(roster);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LogicWhileLiRE_Student_Roster_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setCommandFeedback(`Student roster CSV successfully exported!`);
    setTimeout(() => setCommandFeedback(null), 5000);
  };

  // Form State
  const [form, setForm] = useState({
    title: '',
    exam_code: 'LW-',
    duration_minutes: 60,
    passing_percentage: 40,
    proctoring_enabled: true,
    leaderboard_enabled: true,
    negative_marking: 0,
    shuffle_questions: true,
    shuffle_options: true,
    allow_reentry: true,
    fullscreen_lock: true,
    tab_switch_detection: true,
    results_published: true,
  });

  const loadExams = () => {
    setLoading(true);
    setLoadError(null);
    const token = getActivePortalToken(true);
    Promise.all([
      listExams(),
      axios.get(`${API_BASE_URL}/api/admin/exam-codes`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }),
    ])
      .then(([r, ecRes]) => {
        const raw = r.data.exams || [];
        const ecList: any[] = ecRes.data?.exam_codes || ecRes.data?.data || [];
        const ecMap = new Map<string, any>();
        for (const ec of ecList) {
          if (ec.exam_code) ecMap.set(String(ec.exam_code).toUpperCase(), ec);
        }
        const mapped = raw.map((e: any) => {
          const code = (e.exam_code || `LW-${e.id.slice(0, 6).toUpperCase()}`).toUpperCase();
          const ecMeta = ecMap.get(code);
          return {
            ...e,
            exam_code: code,
            college_name: e.college_name || ecMeta?.college?.college_name || ecMeta?.college_name || undefined,
            branch: e.branch || ecMeta?.branch || null,
            sections: e.sections || ecMeta?.section_ids || (ecMeta?.section_id ? [ecMeta.section_id] : []),
            passing_percentage: e.passing_percentage ?? 40,
            is_launched: e.is_launched ?? e.is_active,
            results_published: e.results_published !== false,
            proctoring_enabled: e.proctoring_enabled ?? true,
            leaderboard_enabled: e.leaderboard_enabled ?? true,
            negative_marking: e.negative_marking ?? 0,
            shuffle_questions: e.shuffle_questions ?? true,
            shuffle_options: e.shuffle_options ?? true,
            allow_reentry: e.allow_reentry ?? true,
            fullscreen_lock: e.fullscreen_lock ?? true,
            tab_switch_detection: e.tab_switch_detection ?? true,
          };
        });
        for (const ec of ecList) {
          const code = String(ec.exam_code || '').toUpperCase();
          if (code && !mapped.some((m: ExamItem) => (m.exam_code || '').toUpperCase() === code)) {
            mapped.push({
              id: ec.id || code,
              title: ec.exam_name || ec.subject || code,
              exam_code: code,
              college_name: ec.college?.college_name || ec.college_name || undefined,
              branch: ec.branch || null,
              sections: ec.section_ids || (ec.section_id ? [ec.section_id] : []),
              duration_minutes: ec.duration_minutes || 60,
              passing_percentage: ec.passing_percentage ?? 40,
              is_active: Boolean(ec.is_active),
              is_launched: Boolean(ec.is_launched ?? ec.is_active),
              results_published: ec.results_published !== false,
              proctoring_enabled: ec.proctoring_enabled ?? true,
              leaderboard_enabled: ec.is_leaderboard_public ?? true,
              negative_marking: ec.negative_marking ?? 0,
              shuffle_questions: ec.shuffle_questions ?? true,
              shuffle_options: ec.shuffle_options ?? true,
              allow_reentry: ec.allow_reentry ?? true,
              fullscreen_lock: ec.fullscreen_lock ?? true,
              tab_switch_detection: ec.tab_switch_detection ?? true,
              created_at: ec.created_at || new Date().toISOString(),
            });
          }
        }
        setExams(mapped);
        if (mapped.length > 0) {
          setSelectedControlCode(mapped[0].exam_code || mapped[0].id);
        } else {
          setSelectedControlCode('');
          setExamLifeState('idle');
          setCommandFeedback(null);
        }
      })
      .catch((err: any) => {
        console.error('[ExamControl] Failed to load exams:', err);
        setLoadError(err?.response?.data?.error || err?.message || 'Failed to load exams from server.');
        setExams([]);
        setSelectedControlCode('');
        setExamLifeState('idle');
        setCommandFeedback(null);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadExams();
  }, [navigate]);

  const handleToggleLaunch = async (exam: ExamItem, confirmLiveExam = false) => {
    const nextState = !exam.is_active;
    setCommandFeedback(null);
    try {
      await activateExam(exam.id, nextState, confirmLiveExam ? { confirm_live_exam: true } : undefined);
      setExams((prev) =>
        prev.map((e) =>
          e.id === exam.id ? { ...e, is_active: nextState, is_launched: nextState } : e
        )
      );
      showFeedback(`Exam ${exam.exam_code || exam.title} ${nextState ? 'activated' : 'deactivated'} successfully.`, 'success', 4000);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${nextState ? 'Activate' : 'Deactivate'} Live Exam (${exam.exam_code || exam.title})`,
          actionDescription: 'Changing the activation state of this live exam immediately impacts student access.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleToggleLaunch(exam, true),
        });
      } else {
        showFeedback(extractErrorMessage(err, 'Could not update exam activation. Refresh the list and try again.'), 'error');
      }
    }
  };

  const SETTING_LABELS: Record<string, string> = {
    proctoring_enabled: 'AI Pro Camera Wall',
    fullscreen_lock: 'Fullscreen Lockdown',
    tab_switch_detection: 'Tab & Multi-Face Guard',
    shuffle_questions: 'Question Swapping',
    shuffle_options: 'Options Swapping',
    allow_reentry: 'Terminated Re-Entry Resume',
    leaderboard_enabled: 'Public Leaderboard',
    results_published: 'Results Visibility',
  };

  const handleToggleOption = async (examId: string, field: keyof ExamItem, confirmLiveExam = false) => {
    const target = exams.find((e) => e.id === examId);
    if (!target) return;
    const nextVal = !target[field];
    const label = SETTING_LABELS[String(field)] || 'Exam setting';
    setCommandFeedback(null);
    try {
      await updateExamSettings(examId, {
        [field]: nextVal,
        ...(confirmLiveExam ? { confirm_live_exam: true } : {}),
      });
      setExams((prev) =>
        prev.map((e) => (e.id === examId ? { ...e, [field]: nextVal } : e))
      );
      showFeedback(`${label} ${nextVal ? 'enabled' : 'disabled'} for ${target.exam_code || target.title}.`, 'success', 3500);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Change to Live Exam (${target.exam_code || target.title})`,
          actionDescription: `Toggling "${label}" affects a currently live exam.`,
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleToggleOption(examId, field, true),
        });
      } else {
        showFeedback(extractErrorMessage(err, `Could not save ${label.toLowerCase()}. Refresh and try again.`), 'error');
      }
    }
  };

  const handleOpenCreateModal = () => {
    setEditingExam(null);
    setForm({
      title: '',
      exam_code: `LW-${Math.floor(100 + Math.random() * 900)}`,
      duration_minutes: 60,
      passing_percentage: 40,
      proctoring_enabled: true,
      leaderboard_enabled: true,
      negative_marking: 0,
      shuffle_questions: true,
      shuffle_options: true,
      allow_reentry: true,
      fullscreen_lock: true,
      tab_switch_detection: true,
      results_published: true,
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (exam: ExamItem) => {
    setEditingExam(exam);
    setForm({
      title: exam.title,
      exam_code: exam.exam_code || `LW-${exam.id.slice(0, 6).toUpperCase()}`,
      duration_minutes: exam.duration_minutes || 60,
      passing_percentage: exam.passing_percentage ?? 40,
      proctoring_enabled: exam.proctoring_enabled ?? true,
      leaderboard_enabled: exam.leaderboard_enabled ?? true,
      negative_marking: exam.negative_marking ?? 0,
      shuffle_questions: exam.shuffle_questions ?? true,
      shuffle_options: exam.shuffle_options ?? true,
      allow_reentry: exam.allow_reentry ?? true,
      fullscreen_lock: exam.fullscreen_lock ?? true,
      tab_switch_detection: exam.tab_switch_detection ?? true,
      results_published: exam.results_published !== false,
    });
    setIsModalOpen(true);
  };

  const handleDuplicate = async (exam: ExamItem) => {
    const copyCode = `${exam.exam_code || 'LW'}-COPY-${Math.floor(100 + Math.random() * 900)}`;
    try {
      const res = await createExam({
        title: `${exam.title} (Copy)`,
        exam_code: copyCode,
        duration_minutes: Number(exam.duration_minutes || 60),
        is_leaderboard_public: exam.leaderboard_enabled ?? true,
      } as any);
      const created = res.data?.exam;
      if (created) {
        await loadExams();
        showFeedback(`Duplicated exam "${exam.title}" to ${copyCode}.`, 'success');
      }
    } catch (err: any) {
      showFeedback(extractErrorMessage(err, 'Could not duplicate exam. Check the exam details and try again.'), 'error');
    }
  };

  const handleArchiveExam = async (exam: ExamItem, archived = true, confirmLiveExam = false) => {
    setCommandFeedback(null);
    try {
      const res = await archiveExamById(exam.id, archived, confirmLiveExam ? { confirm_live_exam: true } : undefined);
      setExams((prev) =>
        prev.map((e) =>
          e.id === exam.id
            ? { ...e, is_archived: archived, is_active: !archived, is_launched: archived ? false : e.is_launched }
            : e
        )
      );
      showFeedback(res.data?.message || (archived ? 'Exam archived safely.' : 'Exam restored.'), 'success');
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} Live Exam (${exam.exam_code || exam.title})`,
          actionDescription: archived
            ? 'Archiving this live exam stops active access while preserving all questions, attempts, and student results.'
            : 'Restoring this exam makes it available again.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleArchiveExam(exam, archived, true),
        });
      } else {
        showFeedback(extractErrorMessage(err, 'Could not update archive status. Refresh the exam list and try again.'), 'error');
      }
    }
  };

  const handleConfirmDeleteExam = async (force = false, confirmLiveExam = false, explicitExam?: ExamItem) => {
    const exam = explicitExam || deleteExamTarget?.exam;
    if (!exam) return;
    setDeletingExam(true);
    setCommandFeedback(null);
    try {
      const targetId = exam.exam_code || exam.id;
      const res = await deleteExamById(targetId, force, confirmLiveExam);
      setExams((prev) => prev.filter((e) => e.id !== exam.id));
      setDeleteExamTarget(null);
      setLiveConfirm(null);
      showFeedback(res.data?.message || `Exam "${exam.title}" deleted permanently.`, 'success');
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'HAS_LINKED_RECORDS' && !force) {
        setLiveConfirm(null);
        setDeleteExamTarget({
          exam,
          warning: data.error,
          hasLinkedRecords: true,
          confirmLiveExam,
        });
      } else if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED' && !confirmLiveExam) {
        setDeleteExamTarget(null);
        setLiveConfirm({
          actionTitle: `Delete Live Exam (${exam.exam_code || exam.title})`,
          actionDescription: 'Permanently deleting this live exam will remove the exam and its linked attempts/questions.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            await handleConfirmDeleteExam(force, true, exam);
          },
        });
      } else {
        setLiveConfirm(null);
        setDeleteExamTarget(null);
        showFeedback(extractErrorMessage(err, 'Could not delete exam. Please refresh and try again.'), 'error');
      }
    } finally {
      setDeletingExam(false);
    }
  };

  const submitSaveExam = async (confirmLiveExam = false) => {
    if (!form.title.trim()) return;
    setCommandFeedback(null);

    if (editingExam) {
      try {
        await updateExamSettings(editingExam.id, {
          title: form.title,
          exam_code: form.exam_code,
          duration_minutes: Number(form.duration_minutes),
          passing_percentage: Number(form.passing_percentage),
          proctoring_enabled: form.proctoring_enabled,
          leaderboard_enabled: form.leaderboard_enabled,
          negative_marking: Number(form.negative_marking),
          shuffle_questions: form.shuffle_questions,
          shuffle_options: form.shuffle_options,
          allow_reentry: form.allow_reentry,
          fullscreen_lock: form.fullscreen_lock,
          tab_switch_detection: form.tab_switch_detection,
          results_published: form.results_published,
          ...(confirmLiveExam ? { confirm_live_exam: true } : {}),
        });
        setExams((prev) =>
          prev.map((item) =>
            item.id === editingExam.id
              ? {
                  ...item,
                  title: form.title,
                  exam_code: form.exam_code,
                  duration_minutes: Number(form.duration_minutes),
                  passing_percentage: Number(form.passing_percentage),
                  proctoring_enabled: form.proctoring_enabled,
                  leaderboard_enabled: form.leaderboard_enabled,
                  negative_marking: Number(form.negative_marking),
                  shuffle_questions: form.shuffle_questions,
                  shuffle_options: form.shuffle_options,
                  allow_reentry: form.allow_reentry,
                  fullscreen_lock: form.fullscreen_lock,
                  tab_switch_detection: form.tab_switch_detection,
                  results_published: form.results_published,
                }
              : item
          )
        );
        setIsModalOpen(false);
        setEditingExam(null);
        showFeedback(`Exam "${form.title}" updated and saved to database.`, 'success');
      } catch (err: any) {
        const data = err?.response?.data;
        if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
          setLiveConfirm({
            actionTitle: `Confirm Update to Live Exam (${editingExam.exam_code || editingExam.title})`,
            actionDescription: 'Updating options on a live exam immediately affects connected candidates.',
            affectedExams: data.affected_live_exams || [],
            onProceed: async () => submitSaveExam(true),
          });
        } else {
          showFeedback(extractErrorMessage(err, 'Could not save exam changes. Check all fields and try again.'), 'error');
        }
      }
      return;
    }

    try {
      const res = await createExam({
        title: form.title,
        duration_minutes: Number(form.duration_minutes),
        exam_code: form.exam_code,
      } as any);

      const newExam: ExamItem = {
        id: res.data?.exam?.id,
        title: form.title,
        exam_code: form.exam_code,
        duration_minutes: Number(form.duration_minutes),
        passing_percentage: Number(form.passing_percentage),
        is_active: false,
        is_launched: false,
        results_published: form.results_published,
        proctoring_enabled: form.proctoring_enabled,
        leaderboard_enabled: form.leaderboard_enabled,
        negative_marking: form.negative_marking,
        shuffle_questions: form.shuffle_questions,
        fullscreen_lock: form.fullscreen_lock,
        tab_switch_detection: form.tab_switch_detection,
        created_at: new Date().toISOString(),
      };

      setExams((prev) => [newExam, ...prev]);
      setIsModalOpen(false);
      showFeedback(`Exam "${form.title}" (${form.exam_code}) created in database.`, 'success');
    } catch (err: any) {
      showFeedback(extractErrorMessage(err, 'Could not create exam. Check your inputs and try again.'), 'error');
    }
  };

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="exams" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: '#FFC200', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                LogicWhile LiRE Admin Control
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Exam Control Center
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                Add, Edit Options, Configure Timing, Toggle Security Locks, Duplicate, and Authoritatively Launch Exams
              </p>
            </div>

            {!isSuperAdmin ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, background: 'rgba(56, 189, 248, 0.1)', border: '1px solid rgba(56, 189, 248, 0.3)', color: '#38BDF8', fontSize: '0.82rem', fontWeight: 700 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconLock size={14} /><span>Faculty Read-Only Mode</span></span>
              </div>
            ) : (
              <button
                onClick={handleOpenCreateModal}
                className="btn btn-primary"
                style={{
                  padding: '10px 22px',
                  fontWeight: 700,
                  borderRadius: 8,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                  boxShadow: '0 4px 14px rgba(255, 122, 0, 0.4)',
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconPlus size={14} /><span>Add New Exam</span></span>
              </button>
            )}
          </div>

          {/* Feedback Banner */}
          {commandFeedback && (
            <div
              role="status"
              style={{
                marginBottom: 20,
                padding: '14px 18px',
                borderRadius: 12,
                background: commandFeedbackTone === 'error'
                  ? 'linear-gradient(135deg, rgba(239, 68, 68, 0.2) 0%, rgba(220, 38, 38, 0.14) 100%)'
                  : 'linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(56, 189, 248, 0.15) 100%)',
                border: commandFeedbackTone === 'error'
                  ? '1.5px solid rgba(239, 68, 68, 0.55)'
                  : '1.5px solid rgba(16, 185, 129, 0.5)',
                color: commandFeedbackTone === 'error' ? '#FCA5A5' : '#34d399',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                boxShadow: commandFeedbackTone === 'error'
                  ? '0 8px 24px rgba(239, 68, 68, 0.2)'
                  : '0 8px 24px rgba(16, 185, 129, 0.25)',
              }}
            >
              {commandFeedbackTone === 'error'
                ? <IconAlert size={18} color="#F87171" />
                : <IconFlash size={18} color="#FFC200" />}
              <div style={{ flex: 1, fontSize: '0.92rem' }}>{commandFeedback}</div>
              <button
                type="button"
                onClick={() => setCommandFeedback(null)}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                aria-label="Close"
              >
                <IconCross size={15} color="#94A3B8" />
              </button>
            </div>
          )}

          {/* MASTER EXAM COMMAND DECK & DATA BACKUP CENTER */}
          <div
            className="card"
            style={{
              marginBottom: 28,
              padding: '26px 28px',
              borderRadius: 18,
              background: 'linear-gradient(145deg, rgba(15, 23, 42, 0.95) 0%, rgba(10, 15, 30, 0.98) 100%)',
              border: '1.5px solid rgba(255, 194, 0, 0.45)',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.7), 0 0 30px rgba(255, 194, 0, 0.15)',
              position: 'relative',
            }}
          >
            {/* Top Bar with BrandLogo & System Authority Pill */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 20, borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <BrandLogo size="md" variant="standard" />
                <div style={{ height: 32, width: 1, background: 'rgba(255, 255, 255, 0.15)' }} />
                <div>
                  <div style={{ fontSize: '0.74rem', color: '#FFC200', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                    CENTRAL COMMAND CONSOLE
                  </div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#FFFFFF' }}>
                    Authoritative Exam Lifecycle &amp; Security Controller
                  </div>
                </div>
              </div>

              {/* Live Status Chip */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: '0.78rem', color: '#94A3B8', fontWeight: 600 }}>Active State:</span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 14px',
                    borderRadius: 20,
                    fontWeight: 800,
                    fontSize: '0.8rem',
                    letterSpacing: '0.04em',
                    background:
                      examLifeState === 'started'
                        ? 'rgba(16, 185, 129, 0.2)'
                        : examLifeState === 'paused'
                        ? 'rgba(245, 158, 11, 0.2)'
                        : examLifeState === 'lobby'
                        ? 'rgba(56, 189, 248, 0.2)'
                        : examLifeState === 'stopped'
                        ? 'rgba(239, 68, 68, 0.2)'
                        : 'rgba(255, 255, 255, 0.08)',
                    color:
                      examLifeState === 'started'
                        ? '#34D399'
                        : examLifeState === 'paused'
                        ? '#FBBF24'
                        : examLifeState === 'lobby'
                        ? '#38BDF8'
                        : examLifeState === 'stopped'
                        ? '#F87171'
                        : '#94A3B8',
                    border:
                      examLifeState === 'started'
                        ? '1px solid rgba(16, 185, 129, 0.5)'
                        : examLifeState === 'paused'
                        ? '1px solid rgba(245, 158, 11, 0.5)'
                        : examLifeState === 'lobby'
                        ? '1px solid rgba(56, 189, 248, 0.5)'
                        : examLifeState === 'stopped'
                        ? '1px solid rgba(239, 68, 68, 0.5)'
                        : '1px solid rgba(255, 255, 255, 0.15)',
                    boxShadow:
                      examLifeState === 'started'
                        ? '0 0 14px rgba(16, 185, 129, 0.4)'
                        : examLifeState === 'paused'
                        ? '0 0 14px rgba(245, 158, 11, 0.4)'
                        : 'none',
                  }}
                >
                  <span
                    style={{
                      display: 'inline-block',
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background:
                        examLifeState === 'started'
                          ? '#10B981'
                          : examLifeState === 'paused'
                          ? '#F59E0B'
                          : examLifeState === 'lobby'
                          ? '#38BDF8'
                          : examLifeState === 'stopped'
                          ? '#EF4444'
                          : '#64748B',
                    }}
                  />
                  <span>
                    {!selectedControlCode || exams.length === 0
                      ? 'NO ACTIVE EXAM'
                      : examLifeState === 'started'
                      ? 'Exam in progress (active)'
                      : examLifeState === 'paused'
                      ? 'Exam paused (screens frozen)'
                      : examLifeState === 'lobby'
                      ? 'Lobby launched (waiting for admin)'
                      : examLifeState === 'stopped'
                      ? 'Exam stopped and submitted'
                      : 'Ready / Idle'}
                  </span>
                </span>
              </div>
            </div>

            {/* Target Exam Code Selector & Direct Controls Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) 2fr', gap: 20, alignItems: 'center', marginBottom: 20 }} className="admin-command-grid">
              {/* Exam Code Selector */}
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#94A3B8', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Target Exam Code Under Admin Authority:
                </label>
                <select
                  value={selectedControlCode}
                  onChange={(e) => setSelectedControlCode(e.target.value)}
                  className="form-input"
                  style={{
                    fontWeight: 800,
                    color: '#FFC200',
                    background: 'rgba(0, 0, 0, 0.4)',
                    borderColor: 'rgba(255, 194, 0, 0.4)',
                    fontSize: '0.96rem',
                    padding: '10px 14px',
                  }}
                >
                  {exams.length === 0 ? (
                    <option value="">No Active Exams Created Yet</option>
                  ) : (
                    exams.map((ex) => (
                      <option key={ex.id} value={ex.exam_code || ex.id}>
                        {ex.exam_code || ex.id} — {ex.title}
                      </option>
                    ))
                  )}
                </select>
                <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: 4 }}>
                  Students in lobby enter with this code and await your start command.
                </div>
              </div>

              {/* Master Push Commands */}
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#94A3B8', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Authoritative Exam Execution Commands:
                </label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {/* 1. Launch Lobby */}
                  <button
                    type="button"
                    onClick={handleLaunchLobbyCommand}
                    disabled={!selectedControlCode || exams.length === 0}
                    className="btn btn-sm"
                    style={{
                      background: 'rgba(56, 189, 248, 0.15)',
                      border: '1.5px solid rgba(56, 189, 248, 0.5)',
                      color: '#38BDF8',
                      fontWeight: 800,
                      padding: '9px 16px',
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      opacity: (!selectedControlCode || exams.length === 0) ? 0.4 : 1,
                      cursor: (!selectedControlCode || exams.length === 0) ? 'not-allowed' : 'pointer',
                    }}
                    title="Open waiting lobby for students to join and wait"
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconRocket size={14} /><span>1. Launch Lobby</span></span>
                  </button>

                  {/* 2. Start Exam */}
                  <button
                    type="button"
                    onClick={handleStartExamCommand}
                    disabled={!selectedControlCode || exams.length === 0}
                    className="btn btn-sm"
                    style={{
                      background: '#059669',
                      border: '1px solid rgba(16, 185, 129, 0.45)',
                      color: '#FFFFFF',
                      fontWeight: 600,
                      padding: '9px 18px',
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      opacity: (!selectedControlCode || exams.length === 0) ? 0.4 : 1,
                      cursor: (!selectedControlCode || exams.length === 0) ? 'not-allowed' : 'pointer',
                    }}
                    title="Dispatches live start command to all students in lobby"
                  >
                    <IconLaunch size={14} color="#FFFFFF" />
                    <span>2. Start Exam Now</span>
                  </button>

                  {/* 3. Pause / Freeze */}
                  {examLifeState === 'paused' ? (
                    <button
                      type="button"
                      onClick={handleResumeExamCommand}
                      disabled={!selectedControlCode || exams.length === 0}
                      className="btn btn-sm"
                      style={{
                        background: '#D97706',
                        border: 'none',
                        color: '#FFFFFF',
                        fontWeight: 600,
                        padding: '9px 16px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        opacity: (!selectedControlCode || exams.length === 0) ? 0.4 : 1,
                        cursor: (!selectedControlCode || exams.length === 0) ? 'not-allowed' : 'pointer',
                      }}
                      title="Resume exam and unfreeze student screens"
                    >
                      <IconLaunch size={14} color="#FFFFFF" />
                      <span>Resume Exam</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handlePauseExamCommand}
                      disabled={!selectedControlCode || exams.length === 0}
                      className="btn btn-sm"
                      style={{
                        background: 'rgba(245, 158, 11, 0.14)',
                        border: '1px solid rgba(245, 158, 11, 0.4)',
                        color: '#FBBF24',
                        fontWeight: 600,
                        padding: '9px 16px',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        opacity: (!selectedControlCode || exams.length === 0) ? 0.4 : 1,
                        cursor: (!selectedControlCode || exams.length === 0) ? 'not-allowed' : 'pointer',
                      }}
                      title="Freeze all student screens immediately"
                    >
                      <IconClock size={14} color="#FBBF24" />
                      <span>3. Pause / Freeze</span>
                    </button>
                  )}

                  {/* 4. Stop & Terminate */}
                  <button
                    type="button"
                    onClick={handleStopExamCommand}
                    disabled={!selectedControlCode || exams.length === 0}
                    className="btn btn-sm"
                    style={{
                      background: 'rgba(239, 68, 68, 0.15)',
                      border: '1.5px solid rgba(239, 68, 68, 0.5)',
                      color: '#F87171',
                      fontWeight: 800,
                      padding: '9px 16px',
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      opacity: (!selectedControlCode || exams.length === 0) ? 0.4 : 1,
                      cursor: (!selectedControlCode || exams.length === 0) ? 'not-allowed' : 'pointer',
                    }}
                    title="End exam and auto-submit all active student sessions"
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconStop size={14} color="#EF4444" /><span>4. Stop &amp; Conclude</span></span>
                  </button>
                </div>
              </div>
            </div>

            {/* Bottom Actions: 1-Click Complete System Data Backup & CSV Export */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
                paddingTop: 16,
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconDownload size={16} />
                <div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#FFFFFF' }}>
                    Authoritative Data Redundancy &amp; Audit Vault
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#94A3B8' }}>
                    Complete backup snapshot of all rosters, candidate attempts, responses, and proctor security logs
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={handleBackupCompleteSystem}
                  className="btn btn-sm"
                  style={{
                    background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                    border: 'none',
                    color: '#FFFFFF',
                    fontWeight: 800,
                    padding: '8px 16px',
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    boxShadow: '0 4px 14px rgba(2, 132, 199, 0.4)',
                  }}
                  title="Download complete timestamped JSON backup archive"
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconDownload size={14} /><span>1-Click Full System Backup (.JSON)</span></span>
                </button>

                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="btn btn-sm btn-ghost"
                  style={{
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    color: '#E2E8F0',
                    fontWeight: 700,
                    padding: '8px 14px',
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                  title="Export student roster spreadsheet"
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconChart size={14} /><span>Export Roster (.CSV)</span></span>
                </button>
              </div>
            </div>
          </div>

          {/* Quick Notice */}
          <div
            style={{
              padding: '14px 18px',
              borderRadius: 10,
              background: isSuperAdmin ? 'rgba(255, 194, 0, 0.08)' : 'rgba(56, 189, 248, 0.08)',
              border: `1px solid ${isSuperAdmin ? 'rgba(255, 194, 0, 0.25)' : 'rgba(56, 189, 248, 0.25)'}`,
              marginBottom: 24,
              fontSize: '0.86rem',
              color: 'var(--color-text)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span style={{ display: 'inline-flex' }}>{isSuperAdmin ? <IconLock size={18} color='#38BDF8' /> : <IconAlert size={18} color='#38BDF8' />}</span>
            <div>
              {isSuperAdmin ? (
                <><strong>Administrator Authority:</strong> You have 100% control over all exam options and execution. The student exam will start <strong>only when you issue the start command</strong> above. Click <strong>Edit Options</strong> on any exam to customize codes, durations, pass criteria, or negative marking.</>
              ) : (
                <><strong>Faculty View (Read-Only):</strong> You can review exam configuration and view live telemetric sessions. Creating exams, modifying parameters, and launching attempts are reserved for the Administrator.</>
              )}
            </div>
          </div>

          {loading ? (
            <div style={{ padding: 60, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              Loading exam roster...
            </div>
          ) : loadError ? (
            <div
              className="card"
              style={{
                padding: '32px 24px',
                textAlign: 'center',
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                borderRadius: 14,
              }}
            >
              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#FCA5A5', marginBottom: 8 }}>
                Failed to Load Exams
              </div>
              <p style={{ color: '#FECACA', fontSize: '0.88rem', margin: '0 0 16px' }}>{loadError}</p>
              <button type="button" onClick={loadExams} className="btn btn-primary btn-sm">
                Retry Loading
              </button>
            </div>
          ) : exams.length === 0 ? (
            <div
              className="card"
              style={{
                padding: '48px 24px',
                textAlign: 'center',
                background: 'rgba(15, 23, 42, 0.5)',
                border: '1px dashed rgba(255, 255, 255, 0.15)',
                borderRadius: 14,
              }}
            >
              <div style={{ display: 'inline-flex', padding: 14, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)', marginBottom: 12 }}><IconFileText size={36} color="#38BDF8" /></div>
              <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#F8FAFC' }}>
                No Exams Created Yet
              </div>
              <p style={{ color: '#94A3B8', fontSize: '0.88rem', maxWidth: 440, margin: '8px auto 20px' }}>
                The exam platform is currently clean. Click below to create and configure your first institution assessment.
              </p>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={handleOpenCreateModal}
                  className="btn btn-primary"
                  style={{ padding: '10px 22px', fontWeight: 800, borderRadius: 8 }}
                >
                  Create First Exam
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {(() => {
                const filteredExams = exams.filter((exam) => {
                  if (archiveFilter === 'active' && exam.is_archived) return false;
                  if (archiveFilter === 'archived' && !exam.is_archived) return false;
                  if (courseFilter !== 'ALL' && inferCourseFromBranch(exam.branch) !== courseFilter) return false;
                  if (branchFilter !== 'ALL' && (exam.branch || '').toUpperCase() !== branchFilter.toUpperCase()) return false;
                  if (examSearch.trim()) {
                    const q = examSearch.toLowerCase().trim();
                    const hay = `${exam.title || ''} ${exam.exam_code || ''} ${exam.branch || ''}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                  }
                  return true;
                });
                const examTotalPages = Math.max(1, Math.ceil(filteredExams.length / EXAMS_PAGE_SIZE));
                const safeExamPage = Math.min(page, examTotalPages);
                const paginatedExams = filteredExams.slice((safeExamPage - 1) * EXAMS_PAGE_SIZE, safeExamPage * EXAMS_PAGE_SIZE);

                return (
                  <>
                    <PortalTableToolbar
                      searchValue={examSearch}
                      onSearchChange={(val) => { setExamSearch(val); setPage(1); }}
                      searchPlaceholder="Search exams by title, code, or branch..."
                      searchInputId="exam-control-search"
                      totalItems={exams.length}
                      filteredItems={filteredExams.length}
                      page={safeExamPage}
                      pageSize={EXAMS_PAGE_SIZE}
                      itemLabel="exams"
                      hasActiveFilters={courseFilter !== 'ALL' || branchFilter !== 'ALL' || archiveFilter !== 'active'}
                      onResetFilters={() => {
                        setExamSearch('');
                        setCourseFilter('ALL');
                        setBranchFilter('ALL');
                        setArchiveFilter('active');
                        setPage(1);
                      }}
                      filters={(
                        <>
                          <select
                            aria-label="Filter exams by course"
                            className="form-input form-input-sm"
                            value={courseFilter}
                            onChange={(e) => { setCourseFilter(e.target.value); setBranchFilter('ALL'); setPage(1); }}
                            style={{ width: 'auto', minWidth: 130 }}
                          >
                            <option value="ALL">All Courses</option>
                            {COURSE_OPTIONS.map((c) => (
                              <option key={c.value} value={c.value}>{c.label}</option>
                            ))}
                          </select>
                          <select
                            aria-label="Filter exams by branch"
                            className="form-input form-input-sm"
                            value={branchFilter}
                            onChange={(e) => { setBranchFilter(e.target.value); setPage(1); }}
                            style={{ width: 'auto', minWidth: 160 }}
                          >
                            <option value="ALL">All Branches</option>
                            {getBranchesForCourse(courseFilter).map((b) => (
                              <option key={b.code} value={b.code}>{b.code} — {b.label.split('(')[0].trim()}</option>
                            ))}
                          </select>
                          <select
                            aria-label="Filter exams by archive status"
                            className="form-input form-input-sm"
                            value={archiveFilter}
                            onChange={(e) => { setArchiveFilter(e.target.value as 'active' | 'archived' | 'all'); setPage(1); }}
                            style={{ width: 'auto', minWidth: 140 }}
                          >
                            <option value="active">Active Exams</option>
                            <option value="archived">Archived Only</option>
                            <option value="all">All Exams</option>
                          </select>
                        </>
                      )}
                    />

                    {filteredExams.length === 0 ? (
                      <div className="card text-center" style={{ padding: 48, background: 'rgba(11, 18, 38, 0.75)' }}>
                        <p className="text-muted">No exams match your current search or scope filter.</p>
                      </div>
                    ) : (
                      paginatedExams.map((exam) => (
                <div
                  key={exam.id}
                  className="card"
                  style={{
                    padding: '24px 28px',
                    borderRadius: 14,
                    border: `1px solid ${exam.is_active ? 'rgba(16, 185, 129, 0.35)' : 'rgba(255, 194, 0, 0.2)'}`,
                    background: exam.is_active ? 'rgba(16, 185, 129, 0.04)' : 'rgba(11, 18, 38, 0.75)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 16,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#FFFFFF', margin: 0 }}>
                          {exam.title}
                        </h2>
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: 6,
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            background: exam.is_active ? '#10B98125' : 'rgba(255,255,255,0.06)',
                            color: exam.is_active ? '#10B981' : 'var(--color-text-muted)',
                            border: `1px solid ${exam.is_active ? '#10B98150' : 'transparent'}`,
                          }}
                        >
                          {exam.is_active ? 'Live' : 'Draft'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 16, marginTop: 8, fontSize: '0.82rem', color: 'var(--color-text-muted)', flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconKey size={13} color='#FFC200' /><span>Code: <strong style={{ color: '#FFC200' }}>{exam.exam_code}</strong></span></span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconClock size={13} color='#94A3B8' /><span>Duration: <strong>{exam.duration_minutes} mins</strong></span></span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconTarget size={13} color='#38BDF8' /><span>Pass Criteria: <strong>{exam.passing_percentage}%</strong></span></span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconAlert size={13} color='#F59E0B' /><span>Negative: <strong>{exam.negative_marking ? `-${exam.negative_marking}` : 'None'}</strong></span></span>
                        {exam.branch && <span>Scope: <strong style={{ color: '#E2E8F0' }}>{inferCourseFromBranch(exam.branch)} · {exam.branch}</strong></span>}
                        {exam.college_name && <span>College: <strong style={{ color: '#CBD5E1' }}>{exam.college_name}</strong></span>}
                      </div>
                    </div>

                    {/* Action Controls */}
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      {isSuperAdmin ? (
                        <>
                          <button
                            onClick={() => setViewingExam(exam)}
                            className="btn btn-sm"
                            style={{
                              background: 'rgba(56, 189, 248, 0.14)',
                              color: '#38BDF8',
                              border: '1px solid rgba(56, 189, 248, 0.4)',
                              fontWeight: 700,
                              padding: '8px 12px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                            title="View Full Exam Details"
                          >
                            <IconEye size={13} color="#38BDF8" /><span>View</span>
                          </button>

                          {/* EDIT ALL OPTIONS BUTTON */}
                          <button
                            onClick={() => handleOpenEditModal(exam)}
                            className="btn btn-sm"
                            style={{
                              background: 'rgba(255, 194, 0, 0.14)',
                              color: '#FFC200',
                              border: '1px solid rgba(255, 194, 0, 0.4)',
                              fontWeight: 700,
                              padding: '8px 14px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                            }}
                            title="Edit All Options for this Exam"
                          >
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><IconEdit size={13} /><span>Edit Options</span></span>
                          </button>

                          <button
                            onClick={() => handleToggleLaunch(exam)}
                            className="btn btn-sm"
                            style={{
                              background: exam.is_active ? 'rgba(239, 68, 68, 0.15)' : 'rgba(43, 127, 255, 0.2)',
                              color: exam.is_active ? '#EF4444' : 'var(--color-primary-light, #38BDF8)',
                              border: `1px solid ${exam.is_active ? '#EF444440' : 'rgba(43, 127, 255, 0.5)'}`,
                              fontWeight: 800,
                              padding: '8px 14px',
                            }}
                          >
                            {exam.is_active ? 'Deactivate' : 'Launch'}
                          </button>

                          <button
                            onClick={() => setPreviewStudentExam({ code: exam.exam_code || exam.id, name: exam.title })}
                            className="btn btn-sm"
                            style={{
                              background: 'rgba(56, 189, 248, 0.12)',
                              color: '#38BDF8',
                              border: '1px solid rgba(56, 189, 248, 0.35)',
                              fontWeight: 700,
                              padding: '8px 12px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                            title="Preview as student"
                          >
                            <IconEye size={13} color="#38BDF8" />
                            <span>Preview as student</span>
                          </button>

                          <button
                            onClick={() => navigate(`/admin/live-console/${exam.exam_code || exam.id}`)}
                            className="btn btn-sm"
                            style={{
                              background: 'rgba(16, 185, 129, 0.12)',
                              color: '#10b981',
                              border: '1px solid rgba(16, 185, 129, 0.35)',
                              fontWeight: 700,
                              padding: '8px 12px',
                            }}
                            title="Open Instructor Live Console"
                          >
                            Live
                          </button>

                          <button
                            onClick={() => handleDuplicate(exam)}
                            className="btn btn-ghost btn-sm"
                            style={{ border: '1px solid var(--color-border)' }}
                            title="Duplicate Exam"
                          >
                            Copy
                          </button>

                          <button
                            onClick={() => handleArchiveExam(exam, !exam.is_archived)}
                            className="btn btn-ghost btn-sm"
                            style={{
                              color: exam.is_archived ? '#34D399' : '#FBBF24',
                              border: `1px solid ${exam.is_archived ? 'rgba(52,211,153,0.35)' : 'rgba(251,191,36,0.28)'}`,
                            }}
                            title={exam.is_archived ? 'Restore archived exam' : 'Archive Exam safely (preserves questions, attempts, and results)'}
                          >
                            {exam.is_archived ? 'Restore' : 'Archive'}
                          </button>

                          <button
                            onClick={() => setDeleteExamTarget({ exam })}
                            className="btn btn-ghost btn-sm"
                            style={{
                              color: '#F87171',
                              border: '1px solid rgba(239, 68, 68, 0.4)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                            title="Delete exam permanently"
                          >
                            <IconTrash size={12} />
                            <span>Delete</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            onClick={() => setPreviewStudentExam({ code: exam.exam_code || exam.id, name: exam.title })}
                            className="btn btn-sm"
                            style={{
                              background: 'rgba(56, 189, 248, 0.12)',
                              color: '#38BDF8',
                              border: '1px solid rgba(56, 189, 248, 0.35)',
                              fontWeight: 700,
                              padding: '8px 12px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                            title="Preview as student"
                          >
                            <IconEye size={13} color="#38BDF8" />
                            <span>Preview as student</span>
                          </button>
                          <button
                            onClick={() => navigate(`/admin/live-console/${exam.exam_code || exam.id}`)}
                            className="btn btn-sm"
                            style={{
                              background: 'rgba(16, 185, 129, 0.12)',
                              color: '#10b981',
                              border: '1px solid rgba(16, 185, 129, 0.35)',
                              fontWeight: 700,
                              padding: '8px 14px',
                            }}
                            title="Open Instructor Live Console"
                          >
                            View Live Telemetry
                          </button>
                          <span style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)', fontStyle: 'italic', padding: '6px 10px', background: 'rgba(255,255,255,0.04)', borderRadius: 6 }}>
                            Faculty Read-Only
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Feature Control Switches */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                      gap: 12,
                      padding: '14px 16px',
                      background: 'rgba(255, 255, 255, 0.02)',
                      borderRadius: 8,
                      border: '1px solid rgba(255, 255, 255, 0.05)',
                    }}
                  >
                    {[
                      { key: 'proctoring_enabled', label: 'AI Pro Camera Wall', icon: <IconCamera size={16} color='#38BDF8' /> },
                      { key: 'fullscreen_lock', label: 'Fullscreen Lockdown', icon: <IconShield size={16} color='#F59E0B' /> },
                      { key: 'tab_switch_detection', label: 'Tab & Multi-Face Guard', icon: <IconProhibit size={16} color='#EF4444' /> },
                      { key: 'shuffle_questions', label: 'Question Swapping (Per Section)', icon: <IconRefresh size={16} color='#A855F7' /> },
                      { key: 'shuffle_options', label: 'Options Swapping (MCQ)', icon: <IconRefresh size={16} color='#EC4899' /> },
                      { key: 'allow_reentry', label: 'Terminated Re-Entry Resume', icon: <IconFlash size={16} color='#10B981' /> },
                      { key: 'leaderboard_enabled', label: 'Public Leaderboard', icon: <IconTrophy size={16} color='#EAB308' /> },
                      { key: 'results_published', label: 'Results Visible', icon: <IconChart size={16} color='#10B981' /> },
                    ].map((toggle) => {
                      const enabled = (exam as any)[toggle.key];
                      return (
                        <button
                          key={toggle.key}
                          onClick={() => {
                            if (!isSuperAdmin) return;
                            handleToggleOption(exam.id, toggle.key as keyof ExamItem);
                          }}
                          style={{
                            background: enabled ? 'rgba(56, 189, 248, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                            border: `1px solid ${enabled ? 'rgba(56, 189, 248, 0.35)' : 'rgba(255, 255, 255, 0.08)'}`,
                            borderRadius: 8,
                            padding: '8px 12px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            color: enabled ? '#F8FAFC' : '#64748B',
                            cursor: isSuperAdmin ? 'pointer' : 'default',
                            transition: 'all 0.2s',
                            opacity: isSuperAdmin ? 1 : 0.85,
                          }}
                        >
                          <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>
                            {toggle.icon} {toggle.label}
                          </span>
                          <span
                            style={{
                              fontSize: '0.72rem',
                              fontWeight: 800,
                              color: enabled ? '#38BDF8' : '#64748B',
                            }}
                          >
                            {enabled ? 'ON' : 'OFF'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                      ))
                    )}
                    <PaginationBar
                      page={safeExamPage}
                      pageSize={EXAMS_PAGE_SIZE}
                      totalItems={filteredExams.length}
                      onPageChange={setPage}
                      itemLabel="exams"
                    />
                  </>
                );
              })()}
            </div>
          )}

          {/* Modal for Creating & Editing Exam Options */}
          {isModalOpen && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(0, 0, 0, 0.75)',
                backdropFilter: 'blur(8px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000,
                padding: 20,
              }}
              onClick={() => setIsModalOpen(false)}
            >
              <div
                className="card"
                style={{
                  maxWidth: 600,
                  width: '100%',
                  maxHeight: '90vh',
                  overflowY: 'auto',
                  borderRadius: 16,
                  border: '1px solid rgba(255, 194, 0, 0.4)',
                  background: '#0B1226',
                  padding: 32,
                  boxShadow: '0 20px 60px rgba(0, 0, 0, 0.7)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
                  <h2 style={{ fontSize: '1.35rem', fontWeight: 800, margin: 0, color: '#FFFFFF' }}>
                    {editingExam ? 'Edit Exam Options & Rules' : 'Add New Assessment'}
                  </h2>
                  <button
                    onClick={() => setIsModalOpen(false)}
                    style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                    aria-label="Close"
                  >
                    <IconCross size={18} color="#94A3B8" />
                  </button>
                </div>

                <form onSubmit={(e) => { e.preventDefault(); submitSaveExam(false); }} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div>
                    <label className="form-label">Exam Title</label>
                    <input
                      className="form-input"
                      type="text"
                      required
                      placeholder="e.g. Sector 1 · Quantitative Speed Maths Final"
                      value={form.title}
                      onChange={(e) => setForm({ ...form, title: e.target.value })}
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label className="form-label">Portal Access Code</label>
                      <input
                        className="form-input"
                        type="text"
                        required
                        placeholder="LW-EXAM-2026"
                        value={form.exam_code}
                        onChange={(e) => setForm({ ...form, exam_code: e.target.value.toUpperCase() })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Duration (Minutes)</label>
                      <input
                        className="form-input"
                        type="number"
                        min="5"
                        required
                        value={form.duration_minutes}
                        onChange={(e) => setForm({ ...form, duration_minutes: Number(e.target.value) })}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label className="form-label">Passing Score (%)</label>
                      <input
                        className="form-input"
                        type="number"
                        min="1"
                        max="100"
                        value={form.passing_percentage}
                        onChange={(e) => setForm({ ...form, passing_percentage: Number(e.target.value) })}
                      />
                    </div>
                    <div>
                      <label className="form-label">Negative Marking (Penalty per wrong)</label>
                      <input
                        className="form-input"
                        type="number"
                        step="0.25"
                        min="0"
                        value={form.negative_marking}
                        onChange={(e) => setForm({ ...form, negative_marking: Number(e.target.value) })}
                      />
                    </div>
                  </div>

                  {/* Switch Controls */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
                    <label style={{ fontSize: '0.84rem', fontWeight: 700, color: '#FFC200' }}>
                      Security & Integrity Options
                    </label>

                    {[
                      { key: 'proctoring_enabled', label: 'Enable AI Webcam Proctoring & Multi-Face Detection' },
                      { key: 'fullscreen_lock', label: 'Enforce Fullscreen Lockdown (Exit = Strike/Terminate)' },
                      { key: 'tab_switch_detection', label: 'Strict Tab Switch & Devtools Detection' },
                      { key: 'shuffle_questions', label: 'Swap Question Order Within Each Section Per Student' },
                      { key: 'shuffle_options', label: 'Swap MCQ Options Per Student (Score by Stable Option ID)' },
                      { key: 'allow_reentry', label: 'Allow Admin/Inspector Re-Entry Resume for Terminated Students' },
                      { key: 'leaderboard_enabled', label: 'Enable Live Candidate Leaderboard' },
                      { key: 'results_published', label: 'Publish Results & Report Cards to Candidates' },
                    ].map((item) => (
                      <label key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '0.85rem', color: '#FFFFFF', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={(form as any)[item.key]}
                          onChange={(e) => setForm({ ...form, [item.key]: e.target.checked })}
                          style={{ width: 16, height: 16, accentColor: '#FF7A00' }}
                        />
                        {item.label}
                      </label>
                    ))}
                  </div>

                  <div style={{ display: 'flex', gap: 12, marginTop: 18 }}>
                    <button
                      type="button"
                      onClick={() => setIsModalOpen(false)}
                      className="btn btn-ghost"
                      style={{ flex: 1 }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      style={{
                        flex: 1,
                        fontWeight: 700,
                        background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                      }}
                    >
                      {editingExam ? 'Save & Update Options' : 'Create & Deploy Exam'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </main>
      </div>
      {previewStudentExam && (
        <StudentPreviewModal
          examCode={previewStudentExam.code}
          examTitle={previewStudentExam.name}
          onClose={() => setPreviewStudentExam(null)}
        />
      )}

      {/* View Exam Details Modal */}
      {viewingExam && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.84)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => setViewingExam(null)}
        >
          <div className="card" data-testid="view-exam-modal" style={{ width: '100%', maxWidth: 540, background: '#0B1226', border: '1px solid rgba(56, 189, 248, 0.45)', borderRadius: 16, padding: 24, color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: '0.72rem', color: '#38BDF8', fontWeight: 800, textTransform: 'uppercase' }}>Exam Details</div>
                <h3 style={{ margin: '2px 0 0', fontSize: '1.18rem', fontWeight: 800 }}>{viewingExam.title}</h3>
              </div>
              <button type="button" onClick={() => setViewingExam(null)} style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer' }}><IconCross size={18} /></button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.84rem', marginBottom: 16 }}>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Exam Code</div><div style={{ color: '#FFC200', fontWeight: 800, fontFamily: 'monospace' }}>{viewingExam.exam_code || viewingExam.id}</div></div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Status</div><div style={{ fontWeight: 700, color: viewingExam.is_archived ? '#FBBF24' : viewingExam.is_active ? '#34D399' : '#94A3B8' }}>{viewingExam.is_archived ? 'Archived' : viewingExam.is_launched || viewingExam.is_active ? 'Live / Active' : 'Draft'}</div></div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Duration / Pass %</div><div style={{ fontWeight: 700 }}>{viewingExam.duration_minutes} mins • {viewingExam.passing_percentage ?? 40}%</div></div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>College / Scope</div><div style={{ fontWeight: 600 }}>{viewingExam.college_name || 'All'} {viewingExam.branch ? `• ${viewingExam.branch}` : ''}</div></div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { const ex = viewingExam; setViewingExam(null); handleOpenEditModal(ex); }}><IconEdit size={13} /> Edit Options</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setViewingExam(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {deleteExamTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 10002, background: 'rgba(2, 6, 23, 0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !deletingExam && setDeleteExamTarget(null)}
        >
          <div
            className="card"
            data-testid="delete-exam-confirm-modal"
            style={{ width: '100%', maxWidth: 460, background: '#0B1226', border: '1.5px solid rgba(239, 68, 68, 0.5)', borderRadius: 16, padding: 24, color: '#F8FAFC' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '1.12rem', fontWeight: 800, color: '#FCA5A5' }}>
              {deleteExamTarget.hasLinkedRecords ? 'Exam Has Attempts or Results' : 'Delete Exam Permanently?'}
            </h3>
            <p style={{ margin: '0 0 16px', fontSize: '0.88rem', color: '#CBD5E1', lineHeight: 1.5 }}>
              {deleteExamTarget.warning ||
                `Delete "${deleteExamTarget.exam.title}"${deleteExamTarget.exam.exam_code ? ` (${deleteExamTarget.exam.exam_code})` : ''} permanently? This cannot be undone.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDeleteExamTarget(null)}
                disabled={deletingExam}
              >
                Cancel
              </button>
              {deleteExamTarget.hasLinkedRecords && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ borderColor: 'rgba(249, 115, 22, 0.5)', color: '#FDBA74' }}
                  onClick={async () => {
                    const ex = deleteExamTarget.exam;
                    setDeleteExamTarget(null);
                    await handleArchiveExam(ex, true);
                  }}
                  disabled={deletingExam}
                >
                  Archive Instead (Recommended)
                </button>
              )}
              <button
                type="button"
                data-testid="confirm-delete-exam-btn"
                className="btn btn-sm"
                style={{ background: '#DC2626', color: '#FFFFFF', border: 'none', fontWeight: 700 }}
                onClick={() => void handleConfirmDeleteExam(Boolean(deleteExamTarget.hasLinkedRecords), Boolean(deleteExamTarget.confirmLiveExam))}
                disabled={deletingExam}
              >
                {deletingExam ? 'Deleting...' : deleteExamTarget.hasLinkedRecords ? 'Delete Exam & All Data' : 'Delete Permanently'}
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
            showFeedback(extractErrorMessage(err, 'Action could not be completed.'), 'error');
          } finally {
            setLiveConfirmLoading(false);
          }
        }}
      />
    </AnimatedPage>
  );
}

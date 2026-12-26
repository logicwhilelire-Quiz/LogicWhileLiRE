import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { extractErrorMessage } from '../../lib/api';
const axios = api;
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';
import { API_BASE_URL } from '../../lib/config';
import { getActivePortalToken } from '../../lib/staffSession';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from '../../constants/academicCatalog';
import {
  IconRefresh,
  IconFlash,
  IconTarget,
  IconCheck,
  IconAlert,
  IconLock,
  IconFileText,
} from '../../components/icons/HumanIcons';

interface ExamOption {
  exam_code: string;
  exam_name?: string;
  college_name?: string;
  branch?: string | null;
  passout_year?: number | null;
  sections?: string[];
  total_questions?: number;
  total_marks?: number;
  results_published?: boolean;
}

interface SectionBreakdownEntry {
  section: string;
  correct: number;
  wrong: number;
  skipped: number;
  total: number;
  marks: number;
  max_marks: number;
}

interface ResultItem {
  id: string;
  attempt_id?: string;
  exam_code: string;
  hall_ticket: string;
  name: string;
  college_name?: string;
  branch?: string;
  section?: string;
  batch?: string;
  passout_year?: number | null;
  raw_score: number;
  grace_marks: number;
  score_override?: number;
  override_reason?: string | null;
  final_score: number;
  max_score: number;
  percentage?: number;
  correct_count?: number;
  wrong_count?: number;
  skipped_count?: number;
  section_breakdown?: SectionBreakdownEntry[];
  essay_rating?: string | { score: number; verdict?: string; evaluated?: boolean } | null;
  attendance?: 'Attended' | 'Not Attended';
  time_seconds: number;
  violations: number;
  status: 'passed' | 'failed' | 'in_progress' | 'terminated_cheating' | 'not_attended' | string;
  created_at?: string;
  end_time?: string;
}

interface ExamStats {
  average_score: number;
  max_score: number;
  pass_rate: number;
  total_violations: number;
  results_published: boolean;
  total_candidates: number;
  attended_count?: number;
  absent_count?: number;
}

export default function ResultControl() {
  const navigate = useNavigate();
  const [selectedExam, setSelectedExam] = useState<string>('');
  const [colleges, setColleges] = useState<Array<{ id: string | number; college_name: string }>>([]);
  const [collegeFilter, setCollegeFilter] = useState<string>('ALL');
  const [courseFilter, setCourseFilter] = useState<string>('ALL');
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const RESULTS_PAGE_SIZE = 20;
  const [exams, setExams] = useState<ExamOption[]>([]);
  const [results, setResults] = useState<ResultItem[]>([]);
  const [stats, setStats] = useState<ExamStats>({
    average_score: 0,
    max_score: 0,
    pass_rate: 0,
    total_violations: 0,
    results_published: false,
    total_candidates: 0,
  });
  const [resultsPublished, setResultsPublished] = useState(false);
  const [leaderboardPublished, setLeaderboardPublished] = useState(true);
  const [togglingLeaderboardPub, setTogglingLeaderboardPub] = useState(false);
  const [leaderboardFrozen, setLeaderboardFrozen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recalculating, setRecalculating] = useState(false);
  const [togglingPublish, setTogglingPublish] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [actionTone, setActionTone] = useState<'success' | 'error'>('success');

  const showResultFeedback = (msg: string, tone: 'success' | 'error' = 'success') => {
    setActionTone(tone);
    setActionMsg(msg);
  };

  // Manual Essay & Coding Evaluation Drawer State
  const [evalModalOpen, setEvalModalOpen] = useState(false);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalSaving, setEvalSaving] = useState(false);
  const [evalTargetName, setEvalTargetName] = useState('');
  const [evalAttemptId, setEvalAttemptId] = useState('');
  const [evalResponses, setEvalResponses] = useState<Array<{
    question_id: string;
    section: string;
    type: string;
    prompt: string;
    max_marks: number;
    word_limit_min?: number;
    word_limit_max?: number;
    rubric_hint?: string;
    response_text: string;
    word_count: number;
    awarded_marks: number | null;
    rating?: string | null;
    rubric_reasons?: Record<string, string> | null;
    eval_status?: string | null;
    marks_display?: string;
    remarks: string;
  }>>([]);
  const [evalDraftGrades, setEvalDraftGrades] = useState<Record<string, { marks: string; remarks: string; rating?: string }>>({});
  const [evalOverallRemarks, setEvalOverallRemarks] = useState('');
  const [aiHookNote, setAiHookNote] = useState<Record<string, string>>({});
  const [exportingResults, setExportingResults] = useState(false);

  // Per-Student Answer Sheet Modal State
  const [answerSheetOpen, setAnswerSheetOpen] = useState(false);
  const [answerSheetLoading, setAnswerSheetLoading] = useState(false);
  const [answerSheetData, setAnswerSheetData] = useState<{
    attempt: any;
    items: Array<{
      index: number;
      question_id: string;
      question_text: string;
      question_type: string;
      section: string;
      student_answer: string | null;
      correct_answer: string;
      status: 'correct' | 'wrong' | 'skipped' | 'manual_review';
      marks_awarded: number;
      max_marks: number;
    }>;
  } | null>(null);

  const handleExportResults = async (
    format: 'xlsx' | 'csv' | 'pdf',
    mode: 'complete_exam' | 'college_wise' | 'section_wise' | 'all_structured' = 'complete_exam'
  ) => {
    setExportingResults(true);
    try {
      const res = await api.get(`${API_BASE_URL}/api/admin/results/export`, {
        headers: getAuthHeaders(),
        params: {
          examCode: selectedExam || 'ALL',
          college_id: collegeFilter,
          course: courseFilter,
          branch: branchFilter,
          section: sectionFilter,
          year: yearFilter,
          format,
          mode,
        },
        responseType: 'blob',
      });
      const blob = new Blob([res.data], {
        type: format === 'csv'
          ? 'text/csv;charset=utf-8;'
          : format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const modeTag =
        mode === 'college_wise'
          ? '_CollegeWise'
          : mode === 'section_wise'
          ? '_SectionWise'
          : mode === 'all_structured'
          ? '_Structured_All'
          : '_ExamWise';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `LogicWhileLiRE_Results_${selectedExam || 'ALL'}${modeTag}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      showResultFeedback(`Exported ${format.toUpperCase()} (${mode.replace('_', ' ')}) results report cleanly.`, 'success');
    } catch (err: any) {
      showResultFeedback(extractErrorMessage(err, 'Could not export results report. Check filters and try again.'), 'error');
    } finally {
      setExportingResults(false);
    }
  };

  const openStudentAnswerSheet = async (item: ResultItem) => {
    const attemptId = item.attempt_id || item.id;
    if (!attemptId) return;
    setAnswerSheetOpen(true);
    setAnswerSheetLoading(true);
    setAnswerSheetData(null);
    try {
      const res = await api.get(`${API_BASE_URL}/api/admin/results/${encodeURIComponent(attemptId)}/answer-sheet`, {
        headers: getAuthHeaders(),
      });
      if (res.data?.success) {
        setAnswerSheetData({ attempt: res.data.attempt, items: res.data.items || [] });
      }
    } catch (err: any) {
      showResultFeedback(extractErrorMessage(err, 'Could not load candidate answer sheet. Refresh and try again.'), 'error');
      setAnswerSheetOpen(false);
    } finally {
      setAnswerSheetLoading(false);
    }
  };

  const getAuthHeaders = () => {
    const token = getActivePortalToken(true);
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const fetchResults = useCallback(async (examCodeToFetch?: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const code = examCodeToFetch !== undefined ? examCodeToFetch : selectedExam;
      const params: Record<string, string> = {};
      if (code && code !== 'ALL') params.examCode = code;
      if (collegeFilter !== 'ALL') params.college_id = collegeFilter;
      if (branchFilter !== 'ALL') params.branch = branchFilter;
      if (sectionFilter !== 'ALL') params.section = sectionFilter;
      const res = await api.get(`${API_BASE_URL}/api/admin/results`, {
        params,
        headers: getAuthHeaders(),
        withCredentials: true,
      });

      if (res.data?.success) {
        const fetchedExams: ExamOption[] = res.data.exams || [];
        setExams(fetchedExams);

        if (!code && fetchedExams.length > 0) {
          setSelectedExam(fetchedExams[0].exam_code);
        } else if (res.data.selectedExam && !examCodeToFetch) {
          setSelectedExam(res.data.selectedExam);
        }

        setResults(res.data.results || []);
        if (res.data.stats) {
          setStats(res.data.stats);
          setResultsPublished(Boolean(res.data.stats.results_published));
          setLeaderboardPublished(res.data.stats.is_leaderboard_public !== false);
        }
      }
    } catch (err: any) {
      console.error('[ResultControl] Failed to load live results from API:', err);
      setLoadError(err?.response?.data?.error || err?.message || 'Failed to load results from server.');
    } finally {
      setLoading(false);
    }
  }, [selectedExam, collegeFilter, branchFilter, sectionFilter]);

  useEffect(() => {
    fetchResults();
    api.get(`${API_BASE_URL}/api/colleges`, { headers: getAuthHeaders(), withCredentials: true })
      .then((res) => { if (Array.isArray(res.data?.colleges)) setColleges(res.data.colleges); })
      .catch(() => {});
  }, []);

  const handleExamChange = (newCode: string) => {
    setSelectedExam(newCode);
    setActionMsg('');
    fetchResults(newCode);
  };

  const handleToggleLeaderboardPublish = async () => {
    if (!selectedExam || selectedExam === 'ALL') {
      showResultFeedback('Please select a specific exam code to publish or unpublish the leaderboard.', 'error');
      return;
    }
    setTogglingLeaderboardPub(true);
    setActionMsg('');
    try {
      const nextState = !leaderboardPublished;
      const res = await api.patch(
        `${API_BASE_URL}/api/admin/exam-codes/${encodeURIComponent(selectedExam)}/leaderboard-publish`,
        { publish: nextState },
        { headers: getAuthHeaders(), withCredentials: true }
      );
      if (res.data?.success) {
        setLeaderboardPublished(Boolean(res.data.is_leaderboard_public));
        showResultFeedback(res.data.message, 'success');
      }
    } catch (err: any) {
      showResultFeedback(extractErrorMessage(err, 'Could not update leaderboard visibility. Refresh and try again.'), 'error');
    } finally {
      setTogglingLeaderboardPub(false);
    }
  };

  const handleTogglePublish = async () => {
    if (!selectedExam || selectedExam === 'ALL') {
      showResultFeedback('Please select a specific exam code to toggle result publication.', 'error');
      return;
    }
    setTogglingPublish(true);
    setActionMsg('');
    try {
      const nextState = !resultsPublished;
      const res = await api.post(
        `${API_BASE_URL}/api/admin/results/toggle-publish`,
        { examCode: selectedExam, publish: nextState },
        { headers: getAuthHeaders(), withCredentials: true }
      );
      if (res.data?.success) {
        const confirmedPublished = Boolean(res.data.results_published);
        setResultsPublished(confirmedPublished);
        setExams((prev) => prev.map((ex) => (
          ex.exam_code === selectedExam ? { ...ex, results_published: confirmedPublished } : ex
        )));
        showResultFeedback(res.data.message, 'success');
      }
    } catch (err: any) {
      showResultFeedback(extractErrorMessage(err, 'Could not update result publication status. Refresh and try again.'), 'error');
    } finally {
      setTogglingPublish(false);
    }
  };

  const handleRecalculate = async () => {
    if (!selectedExam || selectedExam === 'ALL') {
      showResultFeedback('Please select a specific exam code to recalculate.', 'error');
      return;
    }
    setRecalculating(true);
    setActionMsg('');
    try {
      const res = await api.post(
        `${API_BASE_URL}/api/admin/results/recalculate`,
        { examCode: selectedExam },
        { headers: getAuthHeaders(), withCredentials: true }
      );
      if (res.data?.success) {
        showResultFeedback(res.data.message, 'success');
        await fetchResults(selectedExam);
      }
    } catch (err: any) {
      showResultFeedback(extractErrorMessage(err, 'Could not recalculate results. Refresh and try again.'), 'error');
    } finally {
      setRecalculating(false);
    }
  };

  const handleAddGrace = async (item: ResultItem, amount: number) => {
    setActionMsg('');
    try {
      const nextGrace = item.grace_marks + amount;
      const res = await api.post(
        `${API_BASE_URL}/api/admin/results/${item.id}/override`,
        { grace_marks: nextGrace },
        { headers: getAuthHeaders(), withCredentials: true }
      );
      if (res.data?.success) {
        showResultFeedback(`Granted +${amount} grace marks to ${item.name} (${item.hall_ticket}).`, 'success');
        setResults(prev => prev.map(r => r.id === item.id ? {
          ...r,
          grace_marks: nextGrace,
          final_score: (r.score_override ?? r.raw_score) + nextGrace,
          status: ((r.score_override ?? r.raw_score) + nextGrace) >= r.max_score * 0.4 ? 'passed' : 'failed',
        } : r));
      }
    } catch (err: any) {
      setActionMsg(`Failed to apply grace marks: ${err?.response?.data?.error || err.message}`);
    }
  };

  const handleOverrideScore = async (item: ResultItem) => {
    const promptVal = prompt(
      `Enter new authoritative score for ${item.name} (0 - ${item.max_score}):`,
      String(item.score_override ?? item.raw_score)
    );
    if (promptVal === null) return;
    const num = Number(promptVal);
    if (isNaN(num) || num < 0) {
      alert('Invalid score entered.');
      return;
    }

    const reason = prompt('Enter audit reason for this score override (optional):', 'Administrative review');

    try {
      const res = await api.post(
        `${API_BASE_URL}/api/admin/results/${item.id}/override`,
        { score_override: num, reason },
        { headers: getAuthHeaders(), withCredentials: true }
      );
      if (res.data?.success) {
        setActionMsg(`Score overridden to ${num} for ${item.name}.`);
        setResults(prev => prev.map(r => r.id === item.id ? {
          ...r,
          score_override: num,
          override_reason: reason,
          final_score: num + r.grace_marks,
          status: (num + r.grace_marks) >= r.max_score * 0.4 ? 'passed' : 'failed',
        } : r));
      }
    } catch (err: any) {
      setActionMsg(`Failed to override score: ${err?.response?.data?.error || err.message}`);
    }
  };

  const openManualEvaluate = async (r: ResultItem) => {
    const attemptId = r.attempt_id || r.id;
    setEvalAttemptId(attemptId);
    setEvalTargetName(`${r.name} (${r.hall_ticket}) — ${r.exam_code}`);
    setEvalModalOpen(true);
    setEvalLoading(true);
    setAiHookNote({});
    try {
      const res = await axios.get(`${API_BASE_URL}/api/admin/exam-codes/${encodeURIComponent(r.exam_code)}/submissions`, {
        headers: getAuthHeaders(),
      });
      const match = (res.data?.submissions || []).find((s: any) => String(s.attempt_id) === String(attemptId));
      const resps = match?.responses || [];
      setEvalResponses(resps);
      setEvalOverallRemarks(match?.evaluation_remarks || '');
      const draft: Record<string, { marks: string; remarks: string; rating?: string }> = {};
      for (const item of resps) {
        draft[item.question_id] = {
          marks: item.awarded_marks !== null && item.awarded_marks !== undefined ? String(item.awarded_marks) : '',
          remarks: item.remarks || '',
          rating: item.rating || '',
        };
      }
      setEvalDraftGrades(draft);
    } catch (err: any) {
      setActionMsg(`Failed to load subjective responses: ${err?.response?.data?.error || err.message}`);
    } finally {
      setEvalLoading(false);
    }
  };

  const handleSaveManualEvaluation = async () => {
    if (!evalAttemptId) return;
    setEvalSaving(true);
    try {
      const gradesPayload: Record<string, { marks: number; remarks: string; rating?: string }> = {};
      let selectedEssayRating: string | undefined;
      for (const item of evalResponses) {
        const d = evalDraftGrades[item.question_id];
        if (item.type === 'essay' && d?.rating) {
          selectedEssayRating = d.rating;
        }
        gradesPayload[item.question_id] = {
          marks: item.type === 'essay' ? 0 : Math.max(0, Math.min(item.max_marks, Number(d?.marks || 0) || 0)),
          remarks: d?.remarks || '',
          ...(item.type === 'essay' && d?.rating ? { rating: d.rating } : {}),
        };
      }
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/attempts/${encodeURIComponent(evalAttemptId)}/evaluate`,
        {
          grades: gradesPayload,
          remarks: evalOverallRemarks,
          ...(selectedEssayRating ? { essay_rating: selectedEssayRating } : {}),
        },
        { headers: getAuthHeaders() }
      );
      setActionMsg(
        `Saved evaluation for ${evalTargetName}${res.data.essay_rating ? ` (Essay Rating: ${res.data.essay_rating} · Marks NA)` : `: +${res.data.manual_score} manual marks (New Total: ${res.data.total_score})`}.`
      );
      setEvalModalOpen(false);
      await fetchResults(selectedExam);
    } catch (err: any) {
      showResultFeedback(extractErrorMessage(err, 'Could not save evaluation override. Refresh and try again.'), 'error');
    } finally {
      setEvalSaving(false);
    }
  };

  const handleAiEvaluateHook = async (questionId: string) => {
    if (!evalAttemptId) return;
    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/admin/attempts/${encodeURIComponent(evalAttemptId)}/ai-evaluate-preview`,
        { questionId },
        { headers: getAuthHeaders() }
      );
      const ev = res.data?.evaluation;
      if (ev) {
        setAiHookNote((prev) => ({
          ...prev,
          [questionId]: `[${ev.provider}] Rating: ${ev.rating} (Marks: ${ev.marksDisplay || 'NA'}) — ${ev.feedback}`,
        }));
        if (ev.rating && ev.rating !== 'Pending evaluation') {
          setEvalDraftGrades((prev) => ({
            ...prev,
            [questionId]: {
              ...(prev[questionId] || { marks: '0', remarks: '' }),
              rating: ev.rating,
              remarks: prev[questionId]?.remarks || ev.feedback || '',
            },
          }));
        }
        if (ev.rubricReasons) {
          setEvalResponses((prev) =>
            prev.map((it) => it.question_id === questionId ? { ...it, rubric_reasons: ev.rubricReasons, rating: ev.rating, eval_status: ev.status } : it)
          );
        }
      }
    } catch (err: any) {
      setAiHookNote((prev) => ({
        ...prev,
        [questionId]: `AI Hook error: ${err?.response?.data?.error || err.message}`,
      }));
    }
  };

  const collegeChoices = useMemo(() => {
    const set = new Set<string>();
    exams.forEach((ex) => { if (ex.college_name) set.add(ex.college_name); });
    results.forEach((r) => { if (r.college_name) set.add(r.college_name); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [exams, results]);

  const filteredResults = useMemo(() => {
    return results.filter((r) => {
      if (collegeFilter !== 'ALL' && (r.college_name || '') !== collegeFilter) return false;
      if (courseFilter !== 'ALL' && inferCourseFromBranch(r.branch) !== courseFilter) return false;
      if (branchFilter !== 'ALL' && (r.branch || '').toUpperCase() !== branchFilter.toUpperCase()) return false;
      if (sectionFilter !== 'ALL') {
        const secA = (r.section || '').toUpperCase().replace(/^SECTION\s*/i, '').trim();
        const secB = sectionFilter.toUpperCase().replace(/^SECTION\s*/i, '').trim();
        if (secA !== secB && !secA.endsWith(`-${secB}`) && !secB.endsWith(`-${secA}`)) return false;
      }
      if (yearFilter !== 'ALL' && String(r.passout_year || '') !== yearFilter) return false;
      if (statusFilter !== 'ALL' && String(r.status || '').toLowerCase() !== statusFilter.toLowerCase()) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const hay = `${r.name || ''} ${r.hall_ticket || ''} ${r.exam_code || ''} ${r.section || ''} ${r.college_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [results, collegeFilter, courseFilter, branchFilter, sectionFilter, yearFilter, statusFilter, searchQuery]);

  const resultsTotalPages = Math.max(1, Math.ceil(filteredResults.length / RESULTS_PAGE_SIZE));
  const safeResultsPage = Math.min(page, resultsTotalPages);
  const paginatedResults = useMemo(
    () => filteredResults.slice((safeResultsPage - 1) * RESULTS_PAGE_SIZE, safeResultsPage * RESULTS_PAGE_SIZE),
    [filteredResults, safeResultsPage]
  );

  const activeExamObj = exams.find((e) => e.exam_code === selectedExam);
  const sectionChoices = buildSectionChoices(
    [
      ...(activeExamObj?.sections || []).map((s) => ({ section_name: s })),
      ...results.map((r) => ({ section_name: r.section || '' })),
    ],
    branchFilter !== 'ALL' ? branchFilter : activeExamObj?.branch
  );

  const attendedFiltered = filteredResults.filter((r) => r.attendance !== 'Not Attended' && r.status !== 'not_attended');
  const absentFilteredCount = filteredResults.length - attendedFiltered.length;
  const maxScoreDisplay = stats.max_score || attendedFiltered[0]?.max_score || 0;
  const avgScore = attendedFiltered.length > 0
    ? (attendedFiltered.reduce((acc, r) => acc + ((r.score_override ?? r.raw_score) + r.grace_marks), 0) / attendedFiltered.length).toFixed(1)
    : stats.average_score.toFixed(1);
  const passRate = attendedFiltered.length > 0
    ? Math.round((attendedFiltered.filter((r) => r.status === 'passed').length / attendedFiltered.length) * 100)
    : stats.pass_rate;
  const totalViolations = attendedFiltered.length > 0
    ? attendedFiltered.reduce((acc, r) => acc + (r.violations || 0), 0)
    : stats.total_violations;

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="results" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-primary, #38BDF8)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                Admin Evaluation & Scoring
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text, #F8FAFC)', margin: 0, fontFamily: 'var(--font-display, sans-serif)' }}>
                Result & Analytics Control
              </h1>
              <p style={{ color: 'var(--color-text-muted, #94A3B8)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                Live database scores, score overrides, grace marks, and candidate result publication
              </p>
            </div>

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                onClick={handleRecalculate}
                className="btn btn-secondary"
                disabled={recalculating || loading}
                style={{ padding: '10px 18px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <IconRefresh size={14} /> {recalculating ? 'Recalculating...' : 'Recalculate All'}
              </button>

              <button
                onClick={handleToggleLeaderboardPublish}
                disabled={togglingLeaderboardPub || loading || !selectedExam || selectedExam === 'ALL'}
                className="btn"
                style={{
                  padding: '10px 18px',
                  fontWeight: 700,
                  borderRadius: 8,
                  background: leaderboardPublished ? 'rgba(255, 180, 0, 0.16)' : 'rgba(148, 163, 184, 0.15)',
                  color: leaderboardPublished ? '#FFB400' : '#CBD5E1',
                  border: `1px solid ${leaderboardPublished ? 'rgba(255, 180, 0, 0.45)' : 'rgba(148, 163, 184, 0.3)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                {leaderboardPublished ? 'Leaderboard Published (Click to Hide)' : 'Leaderboard Hidden (Click to Publish)'}
              </button>

              <button
                onClick={handleTogglePublish}
                disabled={togglingPublish || loading}
                className="btn"
                style={{
                  padding: '10px 20px',
                  fontWeight: 700,
                  borderRadius: 8,
                  background: resultsPublished ? 'rgba(16, 185, 129, 0.2)' : 'rgba(43, 127, 255, 0.2)',
                  color: resultsPublished ? '#10B981' : 'var(--color-primary, #38BDF8)',
                  border: `1px solid ${resultsPublished ? 'rgba(16, 185, 129, 0.4)' : 'rgba(43, 127, 255, 0.4)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                {resultsPublished ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10B981', display: 'inline-block' }} />
                    Results Live to Candidates
                  </span>
                ) : (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <IconLock size={14} /> Results Hidden (Click to Publish)
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Exam Filter Selector Bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              background: 'rgba(15, 23, 42, 0.8)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
              borderRadius: 10,
              padding: '14px 20px',
              marginBottom: 24,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <IconTarget size={18} color="#FFBE00" />
              <span style={{ fontWeight: 700, fontSize: '0.9rem', color: '#F8FAFC' }}>Selected Examination:</span>
            </div>

            <div style={{ flex: '1 1 280px', maxWidth: 400 }}>
              <select
                id="exam-select-dropdown"
                value={selectedExam}
                onChange={(e) => handleExamChange(e.target.value)}
                style={{
                  width: '100%',
                  background: 'rgba(30, 41, 59, 0.95)',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  color: '#FFFFFF',
                  borderRadius: 8,
                  padding: '8px 14px',
                  fontSize: '0.9rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                {exams.map((ex) => (
                  <option key={ex.exam_code} value={ex.exam_code}>
                    {ex.exam_code} — {ex.exam_name || 'Examination'}{ex.branch ? ` (${inferCourseFromBranch(ex.branch)} ${ex.branch})` : ''}
                  </option>
                ))}
                <option value="ALL">All Examinations (Combined View)</option>
              </select>
            </div>

            <select
              aria-label="Filter results by college"
              value={collegeFilter}
              onChange={(e) => setCollegeFilter(e.target.value)}
              style={{ background: 'rgba(30, 41, 59, 0.95)', border: '1px solid rgba(56, 189, 248, 0.35)', color: '#E2E8F0', borderRadius: 8, padding: '8px 10px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              <option value="ALL">All Colleges</option>
              {collegeChoices.map((col) => <option key={col} value={col}>{col}</option>)}
            </select>

            <select
              aria-label="Filter results by course"
              value={courseFilter}
              onChange={(e) => { setCourseFilter(e.target.value); setBranchFilter('ALL'); }}
              style={{ background: 'rgba(30, 41, 59, 0.95)', border: '1px solid rgba(234, 168, 18, 0.35)', color: '#FDE68A', borderRadius: 8, padding: '8px 10px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              <option value="ALL">All Courses</option>
              {COURSE_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>

            <select
              aria-label="Filter results by branch"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              style={{ background: 'rgba(30, 41, 59, 0.95)', border: '1px solid rgba(255,255,255,0.16)', color: '#FFFFFF', borderRadius: 8, padding: '8px 10px', fontSize: '0.84rem', fontWeight: 600 }}
            >
              <option value="ALL">All Branches</option>
              {getBranchesForCourse(courseFilter).map((b) => <option key={b.code} value={b.code}>{b.code}</option>)}
            </select>

            <select
              aria-label="Filter results by section"
              value={sectionFilter}
              onChange={(e) => setSectionFilter(e.target.value)}
              style={{ background: 'rgba(30, 41, 59, 0.95)', border: '1px solid rgba(168, 85, 247, 0.35)', color: '#E9D5FF', borderRadius: 8, padding: '8px 10px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              <option value="ALL">All Sections</option>
              {sectionChoices.map((sec) => (
                <option key={sec} value={sec}>{sec.length === 1 ? `Section ${sec}` : sec}</option>
              ))}
            </select>

            <select
              aria-label="Filter results by year"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              style={{ background: 'rgba(30, 41, 59, 0.95)', border: '1px solid rgba(56, 189, 248, 0.35)', color: '#BAE6FD', borderRadius: 8, padding: '8px 10px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              <option value="ALL">All Years</option>
              {[2026, 2027, 2028, 2029, 2030, 2031, 2032].map((y) => (
                <option key={y} value={String(y)}>{y}</option>
              ))}
            </select>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={exportingResults}
                onClick={() => handleExportResults('xlsx', 'complete_exam')}
                className="btn btn-sm"
                style={{ padding: '6px 11px', fontSize: '0.78rem', background: 'rgba(255, 180, 0, 0.16)', border: '1px solid rgba(255, 180, 0, 0.45)', color: '#FFD000', fontWeight: 700 }}
              >
                1. Exam-Wise (.XLSX)
              </button>
              <button
                type="button"
                disabled={exportingResults}
                onClick={() => handleExportResults('xlsx', 'college_wise')}
                className="btn btn-sm"
                style={{ padding: '6px 11px', fontSize: '0.78rem', background: 'rgba(56, 189, 248, 0.16)', border: '1px solid rgba(56, 189, 248, 0.45)', color: '#38BDF8', fontWeight: 700 }}
              >
                2. College-Wise (.XLSX)
              </button>
              <button
                type="button"
                disabled={exportingResults}
                onClick={() => handleExportResults('xlsx', 'section_wise')}
                className="btn btn-sm"
                style={{ padding: '6px 11px', fontSize: '0.78rem', background: 'rgba(168, 85, 247, 0.16)', border: '1px solid rgba(168, 85, 247, 0.45)', color: '#D8B4FE', fontWeight: 700 }}
              >
                3. Section-Wise (.XLSX)
              </button>
              <button
                type="button"
                disabled={exportingResults}
                onClick={() => handleExportResults('xlsx', 'all_structured')}
                className="btn btn-sm"
                style={{ padding: '6px 11px', fontSize: '0.78rem', background: 'rgba(16, 185, 129, 0.18)', border: '1px solid rgba(16, 185, 129, 0.5)', color: '#34D399', fontWeight: 800 }}
              >
                All 3 Sheets (.XLSX)
              </button>
              <button
                type="button"
                disabled={exportingResults}
                onClick={() => handleExportResults('pdf', 'complete_exam')}
                className="btn btn-sm"
                style={{ padding: '6px 11px', fontSize: '0.78rem', background: 'rgba(236, 72, 153, 0.16)', border: '1px solid rgba(236, 72, 153, 0.45)', color: '#F9A8D4', fontWeight: 700 }}
              >
                Export PDF
              </button>
              <button
                type="button"
                disabled={exportingResults}
                onClick={() => handleExportResults('csv', 'section_wise')}
                className="btn btn-sm"
                style={{ padding: '6px 11px', fontSize: '0.78rem', background: 'rgba(56, 189, 248, 0.14)', border: '1px solid rgba(56, 189, 248, 0.4)', color: '#38BDF8', fontWeight: 700 }}
              >
                Export CSV
              </button>
              <button
                onClick={() => fetchResults(selectedExam)}
                className="btn btn-ghost btn-sm"
                style={{ padding: '6px 12px', fontSize: '0.8rem', border: '1px solid rgba(255,255,255,0.1)', display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <IconFlash size={13} /> Refresh Live Data
              </button>
            </div>
          </div>

          {/* Action Feedback Banner */}
          {actionMsg && (
            <div
              role="status"
              style={{
                padding: '12px 16px',
                borderRadius: 8,
                background: actionTone === 'error' ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.14)',
                border: actionTone === 'error' ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid rgba(16, 185, 129, 0.4)',
                color: actionTone === 'error' ? '#FCA5A5' : '#34D399',
                fontWeight: 600,
                fontSize: '0.85rem',
                marginBottom: 20,
              }}
            >
              {actionMsg}
            </div>
          )}

          {/* Metric KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 28 }}>
            <div className="card" style={{ padding: '18px 22px', borderRadius: 10, background: 'rgba(11, 18, 38, 0.7)', border: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-muted)', fontWeight: 700 }}>Average Score</div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-primary, #38BDF8)', marginTop: 4 }}>
                {avgScore} / {maxScoreDisplay}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                {attendedFiltered.length} attended{absentFilteredCount > 0 ? ` • ${absentFilteredCount} not attended` : ''}
              </div>
            </div>

            <div className="card" style={{ padding: '18px 22px', borderRadius: 10, background: 'rgba(11, 18, 38, 0.7)', border: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-muted)', fontWeight: 700 }}>Pass Rate</div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: '#10B981', marginTop: 4 }}>{passRate}%</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)', marginTop: 2 }}>Threshold: ≥ 40%</div>
            </div>

            <div className="card" style={{ padding: '18px 22px', borderRadius: 10, background: 'rgba(11, 18, 38, 0.7)', border: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-muted)', fontWeight: 700 }}>Cheating Flags</div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: totalViolations > 0 ? '#EF4444' : '#10B981', marginTop: 4 }}>
                {totalViolations}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)', marginTop: 2 }}>Tab switch & Devtools alerts</div>
            </div>

            <div className="card" style={{ padding: '18px 22px', borderRadius: 10, background: 'rgba(11, 18, 38, 0.7)', border: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-muted)', fontWeight: 700 }}>Leaderboard State</div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: leaderboardFrozen ? '#F59E0B' : '#10B981', marginTop: 8 }}>
                {leaderboardFrozen ? 'Frozen by Admin' : 'Real-time Synchronized'}
              </div>
              <button
                onClick={() => setLeaderboardFrozen(!leaderboardFrozen)}
                className="btn btn-ghost btn-sm"
                style={{ fontSize: '0.72rem', padding: '2px 8px', marginTop: 6 }}
              >
                {leaderboardFrozen ? 'Unfreeze' : 'Freeze Leaderboard'}
              </button>
            </div>
          </div>

          {/* Candidate Search, Status Filter & Real Count Toolbar */}
          <PortalTableToolbar
            searchValue={searchQuery}
            onSearchChange={(val) => { setSearchQuery(val); setPage(1); }}
            searchPlaceholder="Search candidate name, hall ticket, or exam code..."
            searchInputId="results-search-input"
            totalItems={results.length}
            filteredItems={filteredResults.length}
            page={safeResultsPage}
            pageSize={RESULTS_PAGE_SIZE}
            itemLabel="candidate results"
            hasActiveFilters={courseFilter !== 'ALL' || branchFilter !== 'ALL' || sectionFilter !== 'ALL' || statusFilter !== 'ALL'}
            onResetFilters={() => {
              setSearchQuery('');
              setCourseFilter('ALL');
              setBranchFilter('ALL');
              setSectionFilter('ALL');
              setStatusFilter('ALL');
              setPage(1);
            }}
            onRefresh={() => fetchResults(selectedExam)}
            refreshing={loading}
            filters={(
              <select
                aria-label="Filter results by status"
                className="form-input form-input-sm"
                value={statusFilter}
                onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
                style={{ width: 'auto', minWidth: 150 }}
              >
                <option value="ALL">All Statuses</option>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
                <option value="in_progress">In Progress</option>
                <option value="terminated_cheating">Terminated</option>
                <option value="not_attended">Not Attended</option>
              </select>
            )}
          />

          {/* Results Table or Empty State */}
          {loading ? (
            <div style={{ padding: 48, textAlign: 'center', color: '#94A3B8' }}>
              <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center' }}>
                <IconFlash size={28} color="#38BDF8" />
              </div>
              <div>Loading real candidate attempts and scores from database...</div>
            </div>
          ) : loadError ? (
            <div
              className="card"
              style={{
                padding: '32px 24px',
                textAlign: 'center',
                borderRadius: 12,
                border: '1px solid rgba(239, 68, 68, 0.35)',
                background: 'rgba(239, 68, 68, 0.08)',
              }}
            >
              <h3 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FCA5A5', marginBottom: 8 }}>
                Failed to Load Results
              </h3>
              <p style={{ color: '#FECACA', fontSize: '0.88rem', margin: '0 auto 16px' }}>{loadError}</p>
              <button onClick={() => fetchResults(selectedExam)} className="btn btn-primary btn-sm">
                Retry
              </button>
            </div>
          ) : filteredResults.length === 0 ? (
            <div
              className="card"
              style={{
                padding: '48px 32px',
                textAlign: 'center',
                borderRadius: 12,
                border: '1px dashed rgba(56, 189, 248, 0.3)',
                background: 'rgba(15, 23, 42, 0.6)',
              }}
            >
              <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center' }}>
                <IconFileText size={36} color="#64748B" />
              </div>
              <h3 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#F8FAFC', marginBottom: 8 }}>
                No Candidate Submissions Found for {selectedExam}
              </h3>
              <p style={{ color: '#94A3B8', fontSize: '0.9rem', maxWidth: 500, margin: '0 auto 20px auto' }}>
                Candidates who enter the examination portal and submit their answers will appear here with instant auto-grading, cheating logs, and rank telemetry.
              </p>
              <button
                onClick={() => fetchResults(selectedExam)}
                className="btn btn-secondary"
                style={{ padding: '8px 18px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <IconRefresh size={14} /> Refresh Attempts
              </button>
            </div>
          ) : (
            <>
            <div className="card" style={{ padding: 0, overflow: 'hidden', borderRadius: 12, border: '1px solid var(--color-border)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                <thead>
                  <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--color-border)' }}>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Candidate</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Course / Section</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Exam Code</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Auto-Graded</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Grace</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Final Score</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Section Marks &amp; Accuracy</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Status</th>
                    <th style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--color-text-faint)', fontWeight: 600 }}>Admin Adjustments</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedResults.map((r) => {
                    const isAbsent = r.attendance === 'Not Attended' || r.status === 'not_attended';
                    const finalScore = (r.score_override ?? r.raw_score) + r.grace_marks;
                    const pctDisplay = typeof r.percentage === 'number'
                      ? r.percentage
                      : (r.max_score > 0 ? Math.round((finalScore / r.max_score) * 100) : 0);
                    return (
                      <tr key={r.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)', opacity: isAbsent ? 0.78 : 1 }}>
                        <td style={{ padding: '14px 18px' }}>
                          <div style={{ fontWeight: 700, color: '#FFFFFF' }}>{r.name}</div>
                          <div style={{ fontSize: '0.74rem', fontFamily: 'var(--font-mono, monospace)', color: 'var(--color-primary, #38BDF8)' }}>
                            {r.hall_ticket}
                          </div>
                        </td>
                        <td style={{ padding: '14px 18px' }}>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#FDE68A' }}>
                            {inferCourseFromBranch(r.branch)} • {r.branch || 'CSE'}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#C084FC' }}>
                            Sec {r.section || 'A'}{r.college_name ? ` • ${r.college_name}` : ''}
                          </div>
                        </td>
                        <td style={{ padding: '14px 18px', color: 'var(--color-text-muted)' }}>
                          <span className="badge badge-neutral" style={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>
                            {r.exam_code}
                          </span>
                        </td>
                        <td style={{ padding: '14px 18px', color: 'var(--color-text-muted)' }}>
                          {isAbsent ? (
                            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)' }}>—</span>
                          ) : (
                            <>
                              <div>{r.raw_score} / {r.max_score}</div>
                              <div style={{ fontSize: '0.7rem', color: '#10B981', fontWeight: 600 }}>Auto-graded</div>
                            </>
                          )}
                        </td>
                        <td style={{ padding: '14px 18px' }}>
                          <span style={{ color: !isAbsent && r.grace_marks > 0 ? '#10B981' : 'var(--color-text-faint)', fontWeight: 700 }}>
                            {isAbsent ? '—' : `+${r.grace_marks}`}
                          </span>
                        </td>
                        <td style={{ padding: '14px 18px' }}>
                          {isAbsent ? (
                            <span style={{ fontSize: '0.8rem', color: '#94A3B8', fontWeight: 600 }}>Not Attempted</span>
                          ) : (
                            <>
                              <strong style={{ fontSize: '1.05rem', color: '#FFFFFF' }}>
                                {finalScore} / {r.max_score}
                              </strong>
                              <span style={{ marginLeft: 6, fontSize: '0.75rem', color: '#38BDF8', fontWeight: 700 }}>
                                ({pctDisplay}%)
                              </span>
                              {r.score_override !== undefined && (
                                <div style={{ fontSize: '0.7rem', color: '#F59E0B' }}>
                                  Overridden {r.override_reason ? `(${r.override_reason})` : ''}
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td style={{ padding: '14px 18px', maxWidth: 260 }}>
                          {isAbsent ? (
                            <span style={{ fontSize: '0.74rem', color: '#94A3B8' }}>Eligible candidate did not submit</span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {(r.correct_count !== undefined || r.wrong_count !== undefined) && (
                                <div style={{ fontSize: '0.73rem', color: '#CBD5E1', fontWeight: 600 }}>
                                  <span style={{ color: '#34D399' }}>C:{r.correct_count ?? 0}</span>
                                  {' • '}
                                  <span style={{ color: '#F87171' }}>W:{r.wrong_count ?? 0}</span>
                                  {' • '}
                                  <span style={{ color: '#94A3B8' }}>S:{r.skipped_count ?? 0}</span>
                                  {r.essay_rating && (
                                    <span style={{ marginLeft: 6, color: '#F9A8D4' }}>
                                      • Essay AI: {typeof r.essay_rating === 'string' ? r.essay_rating : `${r.essay_rating.score}/10`}
                                    </span>
                                  )}
                                </div>
                              )}
                              {Array.isArray(r.section_breakdown) && r.section_breakdown.length > 0 ? (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                  {r.section_breakdown.map((sec) => (
                                    <span
                                      key={sec.section}
                                      style={{
                                        fontSize: '0.68rem',
                                        padding: '2px 6px',
                                        borderRadius: 4,
                                        background: 'rgba(56, 189, 248, 0.1)',
                                        border: '1px solid rgba(56, 189, 248, 0.22)',
                                        color: '#BAE6FD',
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {sec.section}: {sec.marks}/{sec.max_marks}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)' }}>Overall section summary</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '14px 18px' }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 4,
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              background: isAbsent
                                ? 'rgba(148, 163, 184, 0.15)'
                                : r.status === 'passed'
                                ? 'rgba(16, 185, 129, 0.15)'
                                : r.status === 'in_progress'
                                ? 'rgba(56, 189, 248, 0.15)'
                                : 'rgba(239, 68, 68, 0.15)',
                              color: isAbsent
                                ? '#CBD5E1'
                                : r.status === 'passed'
                                ? '#10B981'
                                : r.status === 'in_progress'
                                ? '#38BDF8'
                                : '#EF4444',
                            }}
                          >
                            {isAbsent ? 'NOT ATTENDED' : r.status.toUpperCase()}
                          </span>
                          {r.violations > 0 && (
                            <div style={{ fontSize: '0.7rem', color: '#EF4444', marginTop: 2, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              <IconAlert size={10} color="#EF4444" /> {r.violations} flags
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {!isAbsent && (
                              <button
                                onClick={() => openStudentAnswerSheet(r)}
                                className="btn btn-ghost btn-sm"
                                style={{ fontSize: '0.75rem', border: '1px solid rgba(56, 189, 248, 0.4)', color: '#38BDF8' }}
                                title="Inspect Question-by-Question Answer Sheet (Correct vs Wrong)"
                              >
                                Answer Sheet
                              </button>
                            )}
                            <button
                              onClick={() => navigate(`/reports/student/${encodeURIComponent(r.hall_ticket)}`)}
                              className="btn btn-ghost btn-sm"
                              style={{ fontSize: '0.75rem', border: '1px solid rgba(16, 185, 129, 0.35)', color: '#34D399' }}
                              title="Open Full Student Performance Report"
                            >
                              Dossier
                            </button>
                            {!isAbsent && (
                              <>
                                <button
                                  onClick={() => openManualEvaluate(r)}
                                  className="btn btn-sm"
                                  style={{ fontSize: '0.75rem', background: 'rgba(236, 72, 153, 0.16)', border: '1px solid rgba(236, 72, 153, 0.4)', color: '#F9A8D4' }}
                                  title="Manually grade Essay & Coding answers with marks and remarks"
                                >
                                  Evaluate
                                </button>
                                <button
                                  onClick={() => handleAddGrace(r, 2)}
                                  className="btn btn-ghost btn-sm"
                                  style={{ fontSize: '0.75rem', border: '1px solid var(--color-border)' }}
                                  title="Add 2 Grace Marks"
                                >
                                  +2 Grace
                                </button>
                                <button
                                  onClick={() => handleOverrideScore(r)}
                                  className="btn btn-sm"
                                  style={{ fontSize: '0.75rem', background: 'rgba(43, 127, 255, 0.15)', color: 'var(--color-primary, #38BDF8)' }}
                                >
                                  Override
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={safeResultsPage}
              pageSize={RESULTS_PAGE_SIZE}
              totalItems={filteredResults.length}
              onPageChange={setPage}
              itemLabel="candidate results"
            />
            </>
          )}

          {/* Manual Essay & Coding Evaluation Modal */}
          {evalModalOpen && (
            <div
              className="modal-overlay"
              style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(2, 6, 23, 0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
              onClick={() => setEvalModalOpen(false)}
            >
              <div
                style={{ width: '100%', maxWidth: 860, maxHeight: '88vh', overflowY: 'auto', background: '#0b1120', border: '1px solid rgba(236, 72, 153, 0.4)', borderRadius: 16, padding: 24, color: '#F8FAFC' }}
                onClick={(e) => e.stopPropagation()}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800 }}>Manual Evaluation — Essay &amp; Coding</h3>
                    <div style={{ fontSize: '0.8rem', color: '#94A3B8', marginTop: 2 }}>{evalTargetName}</div>
                  </div>
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setEvalModalOpen(false)}>
                    Close
                  </button>
                </div>

                {evalLoading ? (
                  <div style={{ padding: 32, textAlign: 'center', color: '#94A3B8' }}>Loading candidate responses...</div>
                ) : evalResponses.length === 0 ? (
                  <div style={{ padding: 24, borderRadius: 10, background: 'rgba(255,255,255,0.04)', color: '#CBD5E1', fontSize: '0.86rem' }}>
                    No subjective (Essay or Coding) questions found for this exam.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    {evalResponses.map((item, idx) => {
                      const draft = evalDraftGrades[item.question_id] || { marks: '', remarks: '' };
                      return (
                        <div key={item.question_id} style={{ padding: 16, borderRadius: 12, background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(255,255,255,0.1)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
                            <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#FDE68A' }}>
                              #{idx + 1} • {item.section} ({item.type.toUpperCase()}) • {item.type === 'essay' ? 'Marks: NA (5-Level Rating)' : `Max ${item.max_marks} Marks`}
                              {item.type === 'essay' && (
                                <span style={{ marginLeft: 8, padding: '2px 8px', borderRadius: 999, fontSize: '0.72rem', background: 'rgba(236, 72, 153, 0.16)', border: '1px solid rgba(236, 72, 153, 0.45)', color: '#F9A8D4' }}>
                                  {item.rating || (item.eval_status === 'pending' ? 'Pending evaluation' : 'Not rated')}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              style={{ fontSize: '0.72rem', borderColor: 'rgba(56, 189, 248, 0.4)', color: '#7DD3FC' }}
                              onClick={() => handleAiEvaluateHook(item.question_id)}
                            >
                              {item.type === 'essay' ? 'Run / Retry AI Rubric' : 'AI Hook Pre-Check'}
                            </button>
                          </div>
                          <div style={{ fontSize: '0.82rem', color: '#CBD5E1', marginBottom: 8, whiteSpace: 'pre-wrap' }}>{item.prompt}</div>
                          {item.type === 'essay' && (
                            <div style={{ fontSize: '0.74rem', color: '#94A3B8', marginBottom: 6 }}>
                              Candidate Word Count: <strong style={{ color: '#38BDF8' }}>{item.word_count}</strong> words
                              {item.word_limit_min ? ` (Required: ${item.word_limit_min}–${item.word_limit_max} words)` : ''}
                            </div>
                          )}
                          {item.type === 'essay' && item.rubric_reasons && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 6, marginBottom: 8, padding: '8px 10px', borderRadius: 8, background: 'rgba(30, 41, 59, 0.65)', border: '1px solid rgba(148, 163, 184, 0.2)', fontSize: '0.72rem' }}>
                              {Object.entries(item.rubric_reasons).map(([k, v]) => (
                                <div key={k}>
                                  <strong style={{ color: '#38BDF8', textTransform: 'uppercase' }}>{k.replace('_', ' ')}: </strong>
                                  <span style={{ color: '#CBD5E1' }}>{String(v)}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <pre style={{ margin: '0 0 10px', padding: 12, borderRadius: 8, background: '#050814', border: '1px solid rgba(255,255,255,0.08)', color: '#E2E8F0', fontSize: '0.8rem', whiteSpace: 'pre-wrap', maxHeight: 200, overflowY: 'auto' }}>
                            {item.response_text || '(No response submitted)'}
                          </pre>
                          {aiHookNote[item.question_id] && (
                            <div style={{ fontSize: '0.76rem', color: '#7DD3FC', marginBottom: 8, padding: '6px 10px', borderRadius: 6, background: 'rgba(56, 189, 248, 0.1)' }}>
                              {aiHookNote[item.question_id]}
                            </div>
                          )}
                          <div style={{ display: 'grid', gridTemplateColumns: item.type === 'essay' ? '180px 1fr' : '140px 1fr', gap: 10, alignItems: 'center' }}>
                            {item.type === 'essay' ? (
                              <select
                                className="form-input"
                                value={draft.rating || ''}
                                onChange={(e) => setEvalDraftGrades((prev) => ({
                                  ...prev,
                                  [item.question_id]: { ...draft, marks: '0', rating: e.target.value },
                                }))}
                              >
                                <option value="">Select Essay Rating...</option>
                                <option value="Poor">Poor</option>
                                <option value="Average">Average</option>
                                <option value="Good">Good</option>
                                <option value="Very Good">Very Good</option>
                                <option value="Excellent">Excellent</option>
                              </select>
                            ) : (
                              <input
                                type="number"
                                min={0}
                                max={item.max_marks}
                                step="0.5"
                                className="form-input"
                                placeholder={`Marks / ${item.max_marks}`}
                                value={draft.marks}
                                onChange={(e) => setEvalDraftGrades((prev) => ({
                                  ...prev,
                                  [item.question_id]: { ...draft, marks: e.target.value },
                                }))}
                              />
                            )}
                            <input
                              type="text"
                              className="form-input"
                              placeholder="Evaluator remarks for this answer..."
                              value={draft.remarks}
                              onChange={(e) => setEvalDraftGrades((prev) => ({
                                ...prev,
                                [item.question_id]: { ...draft, remarks: e.target.value },
                              }))}
                            />
                          </div>
                        </div>
                      );
                    })}

                    <div>
                      <label className="form-label" style={{ fontSize: '0.8rem' }}>Overall Evaluation Remarks</label>
                      <textarea
                        rows={2}
                        className="form-input"
                        value={evalOverallRemarks}
                        onChange={(e) => setEvalOverallRemarks(e.target.value)}
                        placeholder="Overall evaluator feedback stored with this candidate attempt..."
                      />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                      <button type="button" className="btn btn-ghost" onClick={() => setEvalModalOpen(false)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-success"
                        disabled={evalSaving}
                        onClick={handleSaveManualEvaluation}
                        style={{ fontWeight: 700 }}
                      >
                        {evalSaving ? 'Saving...' : 'Save Evaluation & Update Score'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Per-Student Answer Sheet Modal */}
          {answerSheetOpen && (
            <div
              onClick={() => setAnswerSheetOpen(false)}
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 9999,
                background: 'rgba(2, 6, 23, 0.85)',
                backdropFilter: 'blur(8px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 20,
              }}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  width: '100%',
                  maxWidth: 900,
                  maxHeight: '88vh',
                  overflowY: 'auto',
                  background: '#0B1226',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: 16,
                  padding: '22px 24px',
                  boxShadow: '0 24px 64px rgba(0,0,0,0.8)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#F8FAFC' }}>
                      Candidate Answer Sheet {answerSheetData?.attempt ? `— ${answerSheetData.attempt.student_name} (${answerSheetData.attempt.hall_ticket})` : ''}
                    </h3>
                    {answerSheetData?.attempt && (
                      <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginTop: 4 }}>
                        Exam: <strong style={{ color: '#38BDF8' }}>{answerSheetData.attempt.exam_code}</strong> · Score: <strong style={{ color: '#10B981' }}>{answerSheetData.attempt.score}/{answerSheetData.attempt.max_score}</strong> · Correct: {answerSheetData.attempt.correct_count} · Wrong: {answerSheetData.attempt.wrong_count}
                      </div>
                    )}
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAnswerSheetOpen(false)}>Close ×</button>
                </div>

                {answerSheetLoading ? (
                  <div style={{ padding: 40, textAlign: 'center', color: '#94A3B8' }}>Loading question-by-question sheet...</div>
                ) : !answerSheetData || answerSheetData.items.length === 0 ? (
                  <div style={{ padding: 40, textAlign: 'center', color: '#94A3B8' }}>No question breakdown found for this attempt.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {answerSheetData.items.map((item) => {
                      const badgeColor =
                        item.status === 'correct' ? '#10B981' : item.status === 'wrong' ? '#EF4444' : item.status === 'manual_review' ? '#38BDF8' : '#94A3B8';
                      return (
                        <div key={item.question_id} style={{ padding: 12, borderRadius: 10, background: 'rgba(15, 23, 42, 0.85)', border: `1px solid ${badgeColor}40` }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                            <span style={{ fontWeight: 800, fontSize: '0.8rem', color: '#FDE68A' }}>
                              Q{item.index} · {item.section} ({item.question_type.toUpperCase()})
                            </span>
                            <span style={{ fontSize: '0.74rem', fontWeight: 800, color: badgeColor, textTransform: 'uppercase' }}>
                              {item.status.replace('_', ' ')} ({item.marks_awarded}/{item.max_marks})
                            </span>
                          </div>
                          <div style={{ fontSize: '0.84rem', color: '#E2E8F0', marginBottom: 8 }}>{item.question_text}</div>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.78rem' }}>
                            <div style={{ padding: '6px 10px', borderRadius: 6, background: 'rgba(255,255,255,0.04)' }}>
                              <strong style={{ color: '#94A3B8' }}>Student Answer: </strong>
                              <span style={{ color: item.status === 'wrong' ? '#FCA5A5' : '#F8FAFC' }}>{item.student_answer || 'Skipped'}</span>
                            </div>
                            <div style={{ padding: '6px 10px', borderRadius: 6, background: 'rgba(16,185,129,0.08)' }}>
                              <strong style={{ color: '#34D399' }}>Correct Key: </strong>
                              <span style={{ color: '#ECFDF5' }}>{item.correct_answer}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </AnimatedPage>
  );
}

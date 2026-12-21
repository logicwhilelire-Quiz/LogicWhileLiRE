import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import PortalGuideBanner from '../../components/ui/PortalGuideBanner';
import PaginationBar from '../../components/ui/PaginationBar';
import { API_BASE_URL } from '../../lib/config';
import {
  IconCheck,
  IconCross,
  IconTrash,
  IconChart,
  IconPlus,
  IconGlobe,
  IconCpu,
  IconCode,
  IconFlash,
  IconBuilding,
  IconSearch,
  IconBook,
  IconEye,
  IconEdit,
  IconDownload,
  IconAlert,
} from '../../components/icons/HumanIcons';

import {
  listQuestionBank,
  createQuestionBankItem,
  updateQuestionBankItem,
  archiveQuestionBankItem,
  listColleges,
} from '../../lib/api';
import LiveExamConfirmModal, { type AffectedLiveExamItem } from '../../components/admin/LiveExamConfirmModal';

interface TestCase {
  id?: string;
  input_text?: string;
  expected_output?: string;
  input?: string;
  output?: string;
  marks?: number;
  is_hidden?: boolean;
}

interface QuestionItem {
  id: string;
  question: string;
  question_type: 'mcq' | 'coding' | 'code' | 'aptitude' | 'diagram' | 'essay';
  options?: { a: string; b: string; c: string; d: string };
  option_a?: string;
  option_b?: string;
  option_c?: string;
  option_d?: string;
  correct_option?: string;
  correct_answer?: string;
  marks: number;
  penalty?: number;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  topic: string;
  sector?: string;
  section?: string;
  college_id?: number | string | null;
  college_name?: string;
  college_code?: string;
  exam_code?: string;
  diagram_url?: string;
  tags?: string[];
  pinned_options?: string[];
  department?: string;
  category?: string;
  test_cases?: any;
  is_archived?: boolean;
  archived_at?: string | null;
}

interface SavedPaperItem {
  id: string;
  title: string;
  description?: string;
  college_id?: string | null;
  department?: string | null;
  category?: string | null;
  section?: string | null;
  topic?: string | null;
  total_questions: number;
  total_marks: number;
  duration_minutes: number;
  is_archived: boolean;
  created_at: string;
}

const SECTOR_OPTIONS = [
  'Sector 1 · Quantitative Aptitude & Velocity',
  'Sector 2 · Logical Reasoning & Deduction',
  'Sector 3 · Core Computer Science Systems',
  'Sector 4 · Data Structures & Algorithms',
  'Sector 5 · Full-Stack & Distributed Architecture',
];

const INITIAL_FALLBACK_QUESTIONS: QuestionItem[] = [];

export default function QuestionControl({ defaultShowPapers = false }: { defaultShowPapers?: boolean } = {}) {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Filter States
  const [filterCollege, setFilterCollege] = useState<string>('all');
  const [filterSector, setFilterSector] = useState<string>('all');
  const [filterType, setFilterType] = useState<string>('all');
  const [filterDifficulty, setFilterDifficulty] = useState<string>('all');
  const [topicFilter, setTopicFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 25;

  // Questions and Colleges
  const [questions, setQuestions] = useState<QuestionItem[]>(INITIAL_FALLBACK_QUESTIONS);
  const [sectorOptions, setSectorOptions] = useState<string[]>(SECTOR_OPTIONS);
  const [colleges, setColleges] = useState<Array<{ id: number; college_name: string; college_code: string }>>([]);
  const [examCodesList, setExamCodesList] = useState<Array<{ exam_code: string; exam_name?: string; branch?: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState('');

  // Modals
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionItem | null>(null);
  const [viewingQuestion, setViewingQuestion] = useState<QuestionItem | null>(null);
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [savedPapers, setSavedPapers] = useState<SavedPaperItem[]>([]);
  const [showSavedPapersPanel, setShowSavedPapersPanel] = useState(defaultShowPapers);
  const [editingPaper, setEditingPaper] = useState<SavedPaperItem | null>(null);
  const [editPaperSaving, setEditPaperSaving] = useState(false);
  const [newPaperTitle, setNewPaperTitle] = useState('');
  const [newPaperDept, setNewPaperDept] = useState('CSE');
  const [newPaperCategory, setNewPaperCategory] = useState('Placement Assessment');
  const [paperSaving, setPaperSaving] = useState(false);
  const [paperPreviewData, setPaperPreviewData] = useState<{ paper: SavedPaperItem; items: any[] } | null>(null);
  const [applyPaperTargetCode, setApplyPaperTargetCode] = useState<Record<string, string>>({});
  const [liveConfirm, setLiveConfirm] = useState<{
    actionTitle: string;
    actionDescription: string;
    affectedExams: AffectedLiveExamItem[];
    onProceed: () => Promise<void>;
  } | null>(null);
  const [liveConfirmLoading, setLiveConfirmLoading] = useState(false);

  // Form State
  const [form, setForm] = useState({
    question: '',
    question_type: 'mcq' as 'mcq' | 'coding' | 'aptitude' | 'diagram' | 'essay',
    option_a: '',
    option_b: '',
    option_c: '',
    option_d: '',
    correct_option: 'a',
    marks: 2,
    penalty: 0,
    difficulty: 'Medium' as 'Easy' | 'Medium' | 'Hard',
    topic: 'Core Computer Science',
    sector: SECTOR_OPTIONS[0],
    diagram_url: '',
    starter_code: '',
    tags: '',
    pinned_options: [] as string[],
    exam_code: 'CS2026',
    test_cases: [
      { id: 'tc-1', input_text: '', expected_output: '', marks: 5, is_hidden: false },
      { id: 'tc-2', input_text: '', expected_output: '', marks: 5, is_hidden: true },
    ],
  });

  const loadSavedPapers = () => {
    const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
    axios.get(`${API_BASE_URL}/api/admin/question-papers?archived=all`, {
      withCredentials: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => {
        if (Array.isArray(res.data?.papers)) setSavedPapers(res.data.papers);
      })
      .catch(() => {});
  };

  // Fetch colleges, saved papers, live sectors, and live exam codes once
  useEffect(() => {
    loadSavedPapers();
    axios.get(`${API_BASE_URL}/api/sectors`).then((res) => {
      if (res.data?.success && Array.isArray(res.data.sectors) && res.data.sectors.length > 0) {
        const names = res.data.sectors.map((s: any) => String(s.name || s.shortName || s.id));
        setSectorOptions(names);
        setForm((prev) => ({ ...prev, sector: names[0] || prev.sector }));
      }
    }).catch(() => {});
    listColleges()
      .then((res) => {
        if (res.data?.colleges && Array.isArray(res.data.colleges)) {
          setColleges(res.data.colleges);
        }
      })
      .catch(() => {});

    const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
    axios.get(`${API_BASE_URL}/api/admin/exam-codes`, {
      withCredentials: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => {
        const list = res.data?.exam_codes || [];
        if (Array.isArray(list) && list.length > 0) {
          setExamCodesList(list);
          setForm((prev) => prev.exam_code === 'CS2026' ? { ...prev, exam_code: list[0].exam_code } : prev);
        }
      })
      .catch(() => {});
  }, []);

  // Fetch questions based on active filters
  const loadQuestions = () => {
    setLoading(true);
    listQuestionBank({
      college_id: filterCollege !== 'all' ? filterCollege : undefined,
      question_type: filterType !== 'all' ? filterType : undefined,
      difficulty: filterDifficulty !== 'all' ? filterDifficulty : undefined,
      topic: topicFilter !== 'all' ? topicFilter : undefined,
      sector: filterSector !== 'all' ? filterSector : undefined,
      search: debouncedSearch.trim() ? debouncedSearch.trim() : undefined,
    })
      .then((res) => {
        if (res.data?.questions && Array.isArray(res.data.questions)) {
          setQuestions(res.data.questions);
        } else {
          setQuestions([]);
        }
      })
      .catch(() => {
        setQuestions([]);
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setCurrentPage(1);
    loadQuestions();
  }, [filterCollege, filterSector, filterType, filterDifficulty, topicFilter, debouncedSearch]);

  const handleOpenCreateModal = () => {
    setEditingQuestion(null);
    setForm({
      question: '',
      question_type: 'mcq',
      option_a: '',
      option_b: '',
      option_c: '',
      option_d: '',
      correct_option: 'a',
      marks: 2,
      penalty: 0,
      difficulty: 'Medium',
      topic: 'Algorithms & Core CS',
      sector: sectorOptions[0] || SECTOR_OPTIONS[0],
      diagram_url: '',
      starter_code: '',
      tags: '',
      pinned_options: [],
      exam_code: examCodesList[0]?.exam_code || '',
      test_cases: [
        { id: 'tc-1', input_text: '', expected_output: '', marks: 5, is_hidden: false },
        { id: 'tc-2', input_text: '', expected_output: '', marks: 5, is_hidden: true },
      ],
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (q: QuestionItem) => {
    setEditingQuestion(q);
    const rawType = q.question_type === 'code' ? 'coding' : q.question_type;
    const tcs = Array.isArray(q.test_cases)
      ? q.test_cases.map((t: any, i: number) => ({
          id: t.id || `tc-${i + 1}`,
          input_text: t.input_text || t.input || '',
          expected_output: t.expected_output || t.output || '',
          marks: Number(t.marks || 5),
          is_hidden: Boolean(t.is_hidden),
        }))
      : [
          { id: 'tc-1', input_text: '', expected_output: '', marks: 5, is_hidden: false },
          { id: 'tc-2', input_text: '', expected_output: '', marks: 5, is_hidden: true },
        ];

    setForm({
      question: q.question,
      question_type: (rawType as any) || 'mcq',
      option_a: q.option_a || q.options?.a || '',
      option_b: q.option_b || q.options?.b || '',
      option_c: q.option_c || q.options?.c || '',
      option_d: q.option_d || q.options?.d || '',
      correct_option: (q.correct_option || q.correct_answer || 'a').toLowerCase(),
      marks: Number(q.marks || 2),
      penalty: Number(q.penalty || 0),
      difficulty: q.difficulty || 'Medium',
      topic: q.topic || 'General',
      sector: q.sector || SECTOR_OPTIONS[0],
      diagram_url: q.diagram_url || '',
      starter_code: (q as any).starter_code || '',
      tags: q.tags?.filter((t) => !t.startsWith('diagram:')).join(', ') || '',
      pinned_options: Array.isArray(q.pinned_options) ? q.pinned_options : [],
      exam_code: q.exam_code || 'CS2026',
      test_cases: tcs,
    });
    setIsModalOpen(true);
  };

  const submitQuestionForm = async (confirmLiveExam = false) => {
    if (!form.question.trim()) return;

    const payload: any = {
      question: form.question,
      question_text: form.question,
      question_type: form.question_type,
      marks: Number(form.marks),
      penalty: Number(form.penalty),
      difficulty: form.difficulty,
      topic: form.topic,
      sector: form.sector,
      exam_code: form.exam_code || 'CS2026',
      tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
      pinned_options: Array.isArray(form.pinned_options) ? form.pinned_options : [],
      ...(confirmLiveExam ? { confirm_live_exam: true } : {}),
    };

    if (form.question_type === 'mcq' || form.question_type === 'aptitude' || form.question_type === 'diagram') {
      payload.option_a = form.option_a;
      payload.option_b = form.option_b;
      payload.option_c = form.option_c;
      payload.option_d = form.option_d;
      payload.options = {
        a: form.option_a,
        b: form.option_b,
        c: form.option_c,
        d: form.option_d,
      };
      payload.correct_option = form.correct_option;
      payload.correct_answer = form.correct_option.toUpperCase();
      if (form.diagram_url && form.diagram_url.trim()) {
        payload.diagram_url = form.diagram_url.trim();
      }
      if (form.starter_code && form.starter_code.trim()) {
        payload.starter_code = form.starter_code;
      }
    } else if (form.question_type === 'essay') {
      payload.option_a = 'Essay Response';
      payload.option_b = '-';
      payload.option_c = '-';
      payload.option_d = '-';
      payload.correct_option = 'a';
      payload.correct_answer = 'A';
      payload.marks = 0;
      if (form.diagram_url && form.diagram_url.trim()) {
        payload.diagram_url = form.diagram_url.trim();
      }
    } else if (form.question_type === 'coding') {
      if (form.diagram_url && form.diagram_url.trim()) {
        payload.diagram_url = form.diagram_url.trim();
      }
      if (form.starter_code && form.starter_code.trim()) {
        payload.starter_code = form.starter_code;
      }
      payload.test_cases = form.test_cases.filter(
        (tc) => tc.expected_output && tc.expected_output.trim() !== ''
      );
    }

    try {
      if (editingQuestion) {
        await updateQuestionBankItem(editingQuestion.id, payload);
        setActionMsg('Question updated successfully.');
      } else {
        await createQuestionBankItem(payload);
        setActionMsg('Question created and added to master bank.');
      }
      setIsModalOpen(false);
      setEditingQuestion(null);
      loadQuestions();
      setTimeout(() => setActionMsg(''), 4000);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Edit to Question (${form.exam_code || editingQuestion?.exam_code || 'Live Exam'})`,
          actionDescription: 'This question belongs to an active or launched live exam. Confirm before applying updates.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => submitQuestionForm(true),
        });
      } else {
        setActionMsg(`[ERROR] ${data?.error || err?.message || 'Failed to save question.'}`);
        setTimeout(() => setActionMsg(''), 5000);
      }
    }
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitQuestionForm(false);
  };

  const handleArchiveQuestion = async (q: QuestionItem, archived = true, confirmLiveExam = false) => {
    try {
      const res = await archiveQuestionBankItem(
        q.id,
        archived,
        confirmLiveExam ? { confirm_live_exam: true } : undefined
      );
      setActionMsg(res.data?.message || (archived ? 'Question archived safely.' : 'Question restored.'));
      loadQuestions();
      setTimeout(() => setActionMsg(''), 4000);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} Question (${q.exam_code || 'Live Exam'})`,
          actionDescription: archived
            ? 'Archiving removes this question from active future fetches while preserving all student answers and scores.'
            : 'Restoring returns this question to the active question bank.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleArchiveQuestion(q, archived, true),
        });
      } else {
        setActionMsg(`[ERROR] ${data?.error || 'Failed to update question archive state'}`);
        setTimeout(() => setActionMsg(''), 5000);
      }
    }
  };

  // Distinct Topics for topic filter dropdown
  const uniqueTopics = Array.from(
    new Set(questions.map((q) => q.topic).filter(Boolean))
  );

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="questions" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: '#FFC200', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                LogicWhileLiRE Assessment Vault
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Master Question Bank
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                Full administrative control across MCQs, Coding Challenges, Visual Diagrams, and Quantitative Aptitude.
              </p>
            </div>

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => { setShowSavedPapersPanel((v) => !v); loadSavedPapers(); }}
                className="btn btn-outline"
                style={{ padding: '10px 16px', fontWeight: 700, borderRadius: 8, borderColor: 'rgba(56, 189, 248, 0.45)', color: '#38BDF8', display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <IconBook size={14} color="#38BDF8" />
                <span>Saved Papers ({savedPapers.filter((p) => !p.is_archived).length})</span>
              </button>
              <button
                onClick={() => navigate('/admin/questions/import')}
                className="btn btn-secondary"
                style={{ padding: '10px 18px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconChart size={14} /><span>Excel Importer &amp; Validator</span></span>
              </button>

              <button
                onClick={handleOpenCreateModal}
                className="btn btn-primary"
                style={{
                  padding: '10px 20px',
                  fontWeight: 700,
                  borderRadius: 8,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconPlus size={14} /><span>Add Question</span></span>
              </button>
            </div>
          </div>

          {/* Action Notification Banner */}
          <PortalGuideBanner
            portal="faculty"
            steps={[
              'Prepare and tag questions by College, Sector/Section, Topic, Difficulty, and Pinned Options.',
              'Group filtered questions into Reusable Saved Papers — past exams stay immutable even if you edit bank items.',
              'Preview any Saved Paper strictly as a student sees it before applying it to a scheduled exam.',
              'Review Essays & Scoped Results for your assigned sections inside Results & Reports.',
            ]}
          />
          {actionMsg && (
            <div
              className="animate-slide-up"
              style={{
                padding: '12px 18px',
                borderRadius: 8,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                color: '#10B981',
                fontWeight: 600,
                fontSize: '0.88rem',
                marginBottom: 20,
              }}
            >
              {actionMsg}
            </div>
          )}

          {/* Institutional 5-Sector Navigation Strip */}
          <div
            style={{
              display: 'flex',
              gap: 8,
              marginBottom: 20,
              overflowX: 'auto',
              paddingBottom: 4,
            }}
          >
            {[
              { id: 'all', label: 'All Sectors (Full Bank)', icon: <IconGlobe size={15} color="#38BDF8" /> },
              { id: 'Sector 1', label: 'S1 · Quantitative Aptitude', icon: <IconChart size={15} color="#10B981" /> },
              { id: 'Sector 2', label: 'S2 · Logical Reasoning', icon: <IconCpu size={15} color="#A855F7" /> },
              { id: 'Sector 3', label: 'S3 · Core CS Systems', icon: <IconCode size={15} color="#06B6D4" /> },
              { id: 'Sector 4', label: 'S4 · Algorithms & DS', icon: <IconFlash size={15} color="#F59E0B" /> },
              { id: 'Sector 5', label: 'S5 · Full-Stack Architecture', icon: <IconBuilding size={15} color="#EC4899" /> },
            ].map((s) => {
              const active = filterSector === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setFilterSector(s.id)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 8,
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    transition: 'all 0.15s ease',
                    border: active ? '1px solid #FFC200' : '1px solid rgba(255, 255, 255, 0.12)',
                    background: active
                      ? 'linear-gradient(135deg, rgba(255, 194, 0, 0.22) 0%, rgba(234, 88, 12, 0.25) 100%)'
                      : 'rgba(15, 23, 42, 0.6)',
                    color: active ? '#FFC200' : '#94A3B8',
                  }}
                >
                  <span>{s.icon}</span>
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>

          {/* Multi-Dimensional Filter Bar (College, Topic, Difficulty, Type, Search) */}
          <div
            className="card"
            style={{
              padding: '18px 22px',
              borderRadius: 12,
              background: 'rgba(15, 23, 42, 0.75)',
              border: '1px solid rgba(255, 194, 0, 0.2)',
              marginBottom: 24,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14, marginBottom: 14 }}>
              {/* College Filter */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  College Scope
                </label>
                <select
                  className="form-input"
                  value={filterCollege}
                  onChange={(e) => setFilterCollege(e.target.value)}
                  style={{ width: '100%', fontSize: '0.84rem' }}
                >
                  <option value="all">All Colleges / Global</option>
                  {colleges.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.college_name} ({col.college_code})
                    </option>
                  ))}
                </select>
              </div>

              {/* Difficulty Filter */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Difficulty Tier
                </label>
                <select
                  className="form-input"
                  value={filterDifficulty}
                  onChange={(e) => setFilterDifficulty(e.target.value)}
                  style={{ width: '100%', fontSize: '0.84rem' }}
                >
                  <option value="all">All Difficulties</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>

              {/* Topic Filter */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Topic / Subtopic
                </label>
                <select
                  className="form-input"
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value)}
                  style={{ width: '100%', fontSize: '0.84rem' }}
                >
                  <option value="all">All Topics</option>
                  {uniqueTopics.map((top) => (
                    <option key={top} value={top}>
                      {top}
                    </option>
                  ))}
                </select>
              </div>

              {/* Free-Text Search */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Keyword Search
                </label>
                <input
                  type="text"
                  placeholder="Search question text, tags..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="form-input"
                  style={{ width: '100%', fontSize: '0.84rem' }}
                />
              </div>
            </div>

            {/* Question Type Filter Pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: 14 }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#CBD5E1' }}>Question Type:</span>
              {[
                { id: 'all', label: 'All Types' },
                { id: 'mcq', label: 'MCQs' },
                { id: 'coding', label: 'Coding Challenges' },
                { id: 'aptitude', label: 'Aptitude & Velocity' },
                { id: 'diagram', label: 'Diagram & Visual' },
                { id: 'essay', label: 'Essay Writing' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setFilterType(tab.id)}
                  className="btn btn-ghost btn-sm"
                  style={{
                    borderRadius: 6,
                    padding: '6px 12px',
                    fontSize: '0.78rem',
                    fontWeight: filterType === tab.id ? 700 : 500,
                    background: filterType === tab.id ? 'rgba(255, 194, 0, 0.15)' : 'transparent',
                    border: `1px solid ${filterType === tab.id ? '#FFC200' : 'rgba(255, 255, 255, 0.1)'}`,
                    color: filterType === tab.id ? '#FFC200' : 'var(--color-text-muted)',
                  }}
                >
                  {tab.label}
                </button>
              ))}
              <select
                aria-label="Filter questions by archive status"
                className="form-input"
                value={archiveFilter}
                onChange={(e) => { setArchiveFilter(e.target.value as 'active' | 'archived' | 'all'); setCurrentPage(1); }}
                style={{ width: 'auto', minWidth: 150, marginLeft: 'auto', fontSize: '0.8rem', padding: '5px 10px' }}
              >
                <option value="active">Active Questions</option>
                <option value="archived">Archived Only</option>
                <option value="all">All Questions</option>
              </select>
            </div>
          </div>

          {/* Reusable Saved Question Papers Library Panel */}
          {showSavedPapersPanel && (
            <div className="card" style={{ padding: '20px 24px', borderRadius: 14, background: 'rgba(11, 18, 38, 0.88)', border: '1px solid rgba(56, 189, 248, 0.35)', marginBottom: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#F8FAFC' }}>
                    Reusable Saved Question Papers (Immutable Snapshots)
                  </h3>
                  <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginTop: 2 }}>
                    Editing a bank question later never alters saved papers or historical exam results.
                  </div>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowSavedPapersPanel(false)}>
                  Close
                </button>
              </div>

              {/* Save current visible questions into a reusable paper */}
              <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1fr auto', gap: 8, alignItems: 'center', marginBottom: 16 }}>
                <input
                  className="form-input"
                  placeholder="Paper Title (e.g. Infosys Campus Paper A)"
                  value={newPaperTitle}
                  onChange={(e) => setNewPaperTitle(e.target.value)}
                />
                <input
                  className="form-input"
                  placeholder="Department (e.g. CSE)"
                  value={newPaperDept}
                  onChange={(e) => setNewPaperDept(e.target.value)}
                />
                <input
                  className="form-input"
                  placeholder="Category (e.g. Placement)"
                  value={newPaperCategory}
                  onChange={(e) => setNewPaperCategory(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={paperSaving || !newPaperTitle.trim() || questions.length === 0}
                  onClick={async () => {
                    const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                    setPaperSaving(true);
                    try {
                      const activeBank = questions.filter((q) => !q.is_archived);
                      await axios.post(`${API_BASE_URL}/api/admin/question-papers`, {
                        title: newPaperTitle.trim(),
                        college_id: filterCollege !== 'all' ? filterCollege : null,
                        department: newPaperDept.trim(),
                        category: newPaperCategory.trim(),
                        section: filterSector !== 'all' ? filterSector : 'General',
                        topic: topicFilter !== 'all' ? topicFilter : 'Mixed',
                        questions: activeBank.slice(0, 120),
                      }, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
                      setNewPaperTitle('');
                      setActionMsg(`Saved reusable paper "${newPaperTitle.trim()}" (${Math.min(120, activeBank.length)} snapshot questions).`);
                      loadSavedPapers();
                    } catch (err: any) {
                      setActionMsg(`[ERROR] ${err?.response?.data?.error || err.message}`);
                    } finally {
                      setPaperSaving(false);
                    }
                  }}
                >
                  {paperSaving ? 'Saving...' : `Save Filtered (${questions.filter((q) => !q.is_archived).length} Qs)`}
                </button>
              </div>

              {savedPapers.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', color: '#94A3B8', fontSize: '0.84rem', border: '1px dashed rgba(255,255,255,0.12)', borderRadius: 10 }}>
                  No saved reusable papers yet. Filter questions above and click "Save Filtered" to snapshot your first paper.
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
                  {savedPapers.map((sp) => (
                    <div key={sp.id} style={{ padding: 14, borderRadius: 10, background: 'rgba(15,23,42,0.75)', border: `1px solid ${sp.is_archived ? 'rgba(148,163,184,0.2)' : 'rgba(56,189,248,0.28)'}`, opacity: sp.is_archived ? 0.65 : 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6, marginBottom: 6 }}>
                        <strong style={{ color: '#F8FAFC', fontSize: '0.92rem' }}>{sp.title}</strong>
                        <span style={{ fontSize: '0.68rem', padding: '2px 7px', borderRadius: 4, background: 'rgba(56,189,248,0.15)', color: '#7DD3FC', fontWeight: 700 }}>
                          {sp.total_questions} Qs · {sp.total_marks}M
                        </span>
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginBottom: 10 }}>
                        {sp.department || 'All Depts'} • {sp.category || 'General'} {sp.is_archived ? '• ARCHIVED' : ''}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          style={{ fontSize: '0.7rem', padding: '3px 8px' }}
                          onClick={async () => {
                            const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                            const res = await axios.get(`${API_BASE_URL}/api/admin/question-papers/${sp.id}?preview=student`, {
                              headers: token ? { Authorization: `Bearer ${token}` } : {},
                            });
                            setPaperPreviewData({ paper: res.data.paper, items: res.data.items || [] });
                          }}
                        >
                          Preview as Student
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          style={{ fontSize: '0.7rem', padding: '3px 8px', color: '#FBBF24', borderColor: 'rgba(251,191,36,0.35)' }}
                          onClick={async () => {
                            const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                            await axios.post(`${API_BASE_URL}/api/admin/question-papers/${sp.id}/duplicate`, {}, {
                              headers: token ? { Authorization: `Bearer ${token}` } : {},
                            });
                            setActionMsg(`Duplicated paper "${sp.title}".`);
                            loadSavedPapers();
                          }}
                        >
                          Clone
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          style={{ fontSize: '0.7rem', padding: '3px 8px', color: '#38BDF8', borderColor: 'rgba(56,189,248,0.35)' }}
                          onClick={() => setEditingPaper({ ...sp })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          style={{ fontSize: '0.7rem', padding: '3px 8px', color: '#34D399', borderColor: 'rgba(16,185,129,0.35)' }}
                          onClick={() => navigate(`/admin/create-exam?paperId=${encodeURIComponent(sp.id)}`)}
                          title="Use this saved paper directly in a brand-new exam without re-uploading"
                        >
                          Allocate to New Exam
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: '0.7rem', padding: '3px 8px', color: sp.is_archived ? '#34D399' : '#F87171' }}
                          onClick={async () => {
                            const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                            await axios.patch(`${API_BASE_URL}/api/admin/question-papers/${sp.id}/archive`, { archived: !sp.is_archived }, {
                              headers: token ? { Authorization: `Bearer ${token}` } : {},
                            });
                            loadSavedPapers();
                          }}
                        >
                          {sp.is_archived ? 'Restore' : 'Archive'}
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          className="form-input"
                          placeholder="Target Exam Code"
                          value={applyPaperTargetCode[sp.id] || ''}
                          onChange={(e) => setApplyPaperTargetCode((prev) => ({ ...prev, [sp.id]: e.target.value.toUpperCase() }))}
                          style={{ fontSize: '0.72rem', padding: '4px 8px', flex: 1 }}
                        />
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ fontSize: '0.7rem', padding: '4px 9px' }}
                          disabled={!(applyPaperTargetCode[sp.id] || '').trim()}
                          onClick={async () => {
                            const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                            const targetCode = (applyPaperTargetCode[sp.id] || '').trim();
                            try {
                              const r = await axios.post(`${API_BASE_URL}/api/admin/question-papers/${sp.id}/apply-to-exam`, { exam_code: targetCode }, {
                                headers: token ? { Authorization: `Bearer ${token}` } : {},
                              });
                              setActionMsg(`Applied "${sp.title}" (${r.data.applied_questions} Qs) to Exam ${targetCode}.`);
                            } catch (err: any) {
                              setActionMsg(`[ERROR] ${err?.response?.data?.error || err.message}`);
                            }
                          }}
                        >
                          Apply
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Student Paper Preview Modal (Answer Keys Strictly Stripped) */}
          {paperPreviewData && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 1050, background: 'rgba(2,6,23,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }} onClick={() => setPaperPreviewData(null)}>
              <div className="card" style={{ maxWidth: 820, width: '100%', maxHeight: '85vh', overflowY: 'auto', padding: 26, background: '#0B1226', border: '1px solid rgba(56,189,248,0.4)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <div>
                    <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase' }}>Exact Student View Preview (Answer Keys Hidden)</div>
                    <h3 style={{ margin: 0, color: '#F8FAFC' }}>{paperPreviewData.paper.title} ({paperPreviewData.items.length} Questions)</h3>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPaperPreviewData(null)}>Close ×</button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {paperPreviewData.items.map((it: any, idx: number) => (
                    <div key={it.id || idx} style={{ padding: 14, borderRadius: 10, background: 'rgba(15,23,42,0.8)', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <div style={{ fontSize: '0.72rem', color: '#FDE047', fontWeight: 700, marginBottom: 4 }}>
                        Q{idx + 1} • {it.section} • {String(it.question_type || 'mcq').toUpperCase()} • {it.question_type === 'essay' ? 'Marks: NA' : `${it.marks} Marks`}
                      </div>
                      <div style={{ color: '#F8FAFC', fontSize: '0.9rem', whiteSpace: 'pre-wrap', marginBottom: 8 }}>{it.question_text}</div>
                      {it.question_type !== 'essay' && it.question_type !== 'coding' && (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: '0.82rem', color: '#CBD5E1' }}>
                          {['option_a', 'option_b', 'option_c', 'option_d'].map((ok, oi) => it[ok] ? (
                            <div key={ok} style={{ padding: '6px 10px', borderRadius: 6, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' }}>
                              <strong>{String.fromCharCode(65 + oi)}.</strong> {it[ok]}
                            </div>
                          ) : null)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Question Cards List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {loading ? (
              <div style={{ textAlign: 'center', padding: '40px 0', color: '#94A3B8' }}>
                <div className="btn-spinner" style={{ margin: '0 auto 12px' }} />
                Loading question bank records...
              </div>
            ) : questions.length === 0 ? (
              <div
                className="card"
                style={{
                  padding: 40,
                  textAlign: 'center',
                  background: 'rgba(15, 23, 42, 0.5)',
                  border: '1px dashed rgba(255, 255, 255, 0.15)',
                }}
              >
                <div style={{ display: 'inline-flex', padding: 12, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)', marginBottom: 8 }}><IconSearch size={32} color="#38BDF8" /></div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#F8FAFC' }}>
                  No Questions Found
                </div>
                <p style={{ color: '#94A3B8', fontSize: '0.85rem', margin: '4px 0 16px' }}>
                  No questions match your current combination of College, Type, Topic, and Difficulty filters.
                </p>
                <button
                  onClick={() => {
                    setFilterCollege('all');
                    setFilterType('all');
                    setFilterDifficulty('all');
                    setTopicFilter('all');
                    setSearch('');
                  }}
                  className="btn btn-outline text-xs"
                >
                  Reset All Filters
                </button>
              </div>
            ) : (() => {
              const visibleQuestions = questions.filter((q) => {
                if (archiveFilter === 'active' && q.is_archived) return false;
                if (archiveFilter === 'archived' && !q.is_archived) return false;
                return true;
              });
              if (visibleQuestions.length === 0) {
                return (
                  <div className="card" style={{ padding: 32, textAlign: 'center', background: 'rgba(15, 23, 42, 0.5)', border: '1px dashed rgba(255, 255, 255, 0.15)', color: '#94A3B8' }}>
                    No {archiveFilter === 'archived' ? 'archived' : 'active'} questions match the current filters.
                  </div>
                );
              }
              return visibleQuestions.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((q, sliceIdx) => {
                const idx = (currentPage - 1) * PAGE_SIZE + sliceIdx;
                const rawType = q.question_type === 'code' ? 'coding' : q.question_type;
                return (
                  <div
                    key={q.id}
                    className="card"
                    style={{
                      padding: '22px 26px',
                      borderRadius: 14,
                      border: '1px solid rgba(255, 194, 0, 0.25)',
                      background: 'rgba(11, 18, 38, 0.75)',
                      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                      <div style={{ flex: 1, minWidth: 280 }}>
                        {/* Badges Bar */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--color-text-faint)' }}>
                            #{idx + 1}
                          </span>

                          {/* Question Type Badge */}
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 4,
                              fontSize: '0.7rem',
                              fontWeight: 800,
                              textTransform: 'uppercase',
                              background:
                                rawType === 'coding'
                                  ? 'rgba(139, 92, 246, 0.2)'
                                  : rawType === 'essay'
                                  ? 'rgba(236, 72, 153, 0.2)'
                                  : rawType === 'diagram'
                                  ? 'rgba(245, 158, 11, 0.2)'
                                  : rawType === 'aptitude'
                                  ? 'rgba(16, 185, 129, 0.2)'
                                  : 'rgba(56, 189, 248, 0.2)',
                              color:
                                rawType === 'coding'
                                  ? '#A78BFA'
                                  : rawType === 'essay'
                                  ? '#F472B6'
                                  : rawType === 'diagram'
                                  ? '#FBBF24'
                                  : rawType === 'aptitude'
                                  ? '#34D399'
                                  : '#38BDF8',
                              border: `1px solid currentColor`,
                            }}
                          >
                            {rawType === 'coding'
                              ? 'Coding Challenge'
                              : rawType === 'essay'
                              ? 'Essay Writing'
                              : rawType === 'diagram'
                              ? 'Diagram Question'
                              : rawType === 'aptitude'
                              ? 'Analytical Aptitude'
                              : 'MCQ'}
                          </span>

                          {/* Difficulty Badge */}
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: 4,
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              background:
                                q.difficulty === 'Easy'
                                  ? 'rgba(34, 197, 94, 0.15)'
                                  : q.difficulty === 'Hard'
                                  ? 'rgba(239, 68, 68, 0.15)'
                                  : 'rgba(245, 158, 11, 0.15)',
                              color:
                                q.difficulty === 'Easy'
                                  ? '#4ADE80'
                                  : q.difficulty === 'Hard'
                                  ? '#F87171'
                                  : '#FBBF24',
                            }}
                          >
                            {q.difficulty}
                          </span>

                          {/* Marks & Penalty */}
                          <span style={{ fontSize: '0.75rem', color: '#10B981', fontWeight: 800 }}>
                            +{q.marks} Marks
                          </span>
                          {q.penalty !== undefined && q.penalty > 0 && (
                            <span style={{ fontSize: '0.75rem', color: '#EF4444', fontWeight: 700 }}>
                              -{q.penalty} Penalty
                            </span>
                          )}

                          {/* Topic / College */}
                          <span style={{ fontSize: '0.75rem', color: '#CBD5E1', fontWeight: 600 }}>
                            {q.topic}
                          </span>
                          {q.college_name && (
                            <span style={{ fontSize: '0.75rem', color: '#93C5FD', fontWeight: 600 }}>
                              {q.college_name}
                            </span>
                          )}
                          {q.exam_code && (
                            <span style={{ fontSize: '0.72rem', color: '#94A3B8', fontFamily: 'monospace' }}>
                              [{q.exam_code}]
                            </span>
                          )}
                        </div>

                        {/* Question Text */}
                        <div style={{ fontSize: '1.02rem', fontWeight: 700, color: 'var(--color-text)', lineHeight: 1.5, marginBottom: 12 }}>
                          {q.question}
                        </div>

                        {/* Diagram Preview Thumbnail if Diagram Type */}
                        {q.diagram_url && (
                          <div style={{ marginBottom: 12 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <img
                                src={q.diagram_url}
                                alt="Diagram preview"
                                style={{
                                  maxHeight: 120,
                                  maxWidth: 240,
                                  objectFit: 'cover',
                                  borderRadius: 8,
                                  border: '1px solid rgba(255, 194, 0, 0.3)',
                                }}
                                onError={(e) => {
                                  (e.target as HTMLElement).style.display = 'none';
                                }}
                              />
                              <a
                                href={q.diagram_url}
                                target="_blank"
                                rel="noreferrer"
                                style={{ fontSize: '0.75rem', color: '#FBBF24', textDecoration: 'underline' }}
                              >
                                Open Full Diagram &rarr;
                              </a>
                            </div>
                          </div>
                        )}

                        {/* Options Grid for MCQ, Diagram, Aptitude */}
                        {rawType !== 'coding' && (q.options || q.option_a) && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginTop: 8 }}>
                            {[
                              { label: 'A', val: q.option_a || q.options?.a },
                              { label: 'B', val: q.option_b || q.options?.b },
                              { label: 'C', val: q.option_c || q.options?.c },
                              { label: 'D', val: q.option_d || q.options?.d },
                            ].map((opt) => {
                              const isCorrect =
                                (q.correct_option || q.correct_answer || '').toUpperCase() === opt.label;
                              return (
                                <div
                                  key={opt.label}
                                  style={{
                                    padding: '8px 12px',
                                    borderRadius: 6,
                                    fontSize: '0.82rem',
                                    background: isCorrect ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                                    border: `1px solid ${isCorrect ? 'rgba(16, 185, 129, 0.5)' : 'rgba(255, 255, 255, 0.08)'}`,
                                    color: isCorrect ? '#34D399' : 'var(--color-text-muted)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 6,
                                  }}
                                >
                                  <strong>{opt.label}:</strong> {opt.val || '-'}
                                  {isCorrect && <span style={{ marginLeft: 'auto', fontSize: '0.72rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 3 }}><IconCheck size={12} color='#10B981' /><span>KEY</span></span>}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Test Cases for Coding Challenges */}
                        {rawType === 'coding' && (
                          <div style={{ marginTop: 10, padding: '10px 14px', borderRadius: 8, background: 'rgba(0, 0, 0, 0.35)', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                            <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#A78BFA', textTransform: 'uppercase', marginBottom: 4 }}>
                              Test Cases Specification:
                            </div>
                            {Array.isArray(q.test_cases) && q.test_cases.length > 0 ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {q.test_cases.map((tc: any, tcIdx: number) => (
                                  <div key={tcIdx} style={{ fontSize: '0.75rem', fontFamily: 'monospace', color: '#CBD5E1' }}>
                                    <span style={{ color: tc.is_hidden ? '#F59E0B' : '#38BDF8', fontWeight: 700 }}>
                                      [{tc.is_hidden ? 'HIDDEN' : 'PUBLIC'}]
                                    </span>{' '}
                                    Input: <code style={{ color: '#F8FAFC' }}>{tc.input_text || tc.input}</code> &rarr; Expected:{' '}
                                    <code style={{ color: '#34D399' }}>{tc.expected_output || tc.output}</code>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div style={{ fontSize: '0.75rem', color: '#94A3B8', fontFamily: 'monospace' }}>
                                {typeof q.test_cases === 'string' ? q.test_cases : 'Standard test suite configured.'}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* CRUD Actions: View, Edit, Delete */}
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <button
                          onClick={() => setViewingQuestion(q)}
                          className="btn btn-sm"
                          style={{
                            background: 'rgba(56, 189, 248, 0.12)',
                            color: '#38BDF8',
                            border: '1px solid rgba(56, 189, 248, 0.4)',
                            fontWeight: 700,
                            padding: '6px 12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                          title="View Full Question Details"
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><IconEye size={13} /><span>View</span></span>
                        </button>

                        <button
                          onClick={() => handleOpenEditModal(q)}
                          className="btn btn-sm"
                          style={{
                            background: 'rgba(255, 194, 0, 0.14)',
                            color: '#FFC200',
                            border: '1px solid rgba(255, 194, 0, 0.4)',
                            fontWeight: 700,
                            padding: '6px 12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                          title="Edit Question and Options"
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><IconEdit size={13} /><span>Edit</span></span>
                        </button>

                        <button
                          onClick={() => handleArchiveQuestion(q, !q.is_archived)}
                          className="btn btn-ghost btn-sm"
                          style={{
                            color: q.is_archived ? '#34D399' : '#FB923C',
                            border: `1px solid ${q.is_archived ? 'rgba(52, 211, 153, 0.35)' : 'rgba(249, 115, 22, 0.35)'}`,
                            padding: '6px 10px',
                            fontWeight: 700,
                          }}
                          title={q.is_archived ? 'Restore archived question' : 'Archive Question safely (preserves student history)'}
                        >
                          {q.is_archived ? 'Restore' : 'Archive'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              });
            })()}
          </div>

          <PaginationBar
            page={currentPage}
            pageSize={PAGE_SIZE}
            totalItems={questions.length}
            onPageChange={setCurrentPage}
            itemLabel="questions"
          />

          {/* VIEW DETAILS MODAL */}
          {viewingQuestion && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(0, 0, 0, 0.8)',
                backdropFilter: 'blur(8px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000,
                padding: 20,
              }}
              onClick={() => setViewingQuestion(null)}
            >
              <div
                className="card animate-slide-up"
                style={{
                  maxWidth: 640,
                  width: '100%',
                  maxHeight: '85vh',
                  overflowY: 'auto',
                  borderRadius: 16,
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  background: '#0B1226',
                  padding: 28,
                  boxShadow: '0 24px 60px rgba(0, 0, 0, 0.75)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <IconEye size={20} color="#38BDF8" />
                    <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#FFFFFF' }}>
                      Question Specification Details
                    </h2>
                  </div>
                  <button onClick={() => setViewingQuestion(null)} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={18} color="#94A3B8" /></button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38BDF8', padding: '3px 8px', borderRadius: 4, fontSize: '0.75rem', fontWeight: 700 }}>
                      Type: {(viewingQuestion.question_type === 'code' ? 'Coding' : viewingQuestion.question_type).toUpperCase()}
                    </span>
                    <span style={{ background: 'rgba(34, 197, 94, 0.15)', color: '#4ADE80', padding: '3px 8px', borderRadius: 4, fontSize: '0.75rem', fontWeight: 700 }}>
                      Difficulty: {viewingQuestion.difficulty}
                    </span>
                    <span style={{ background: 'rgba(255, 194, 0, 0.15)', color: '#FFC200', padding: '3px 8px', borderRadius: 4, fontSize: '0.75rem', fontWeight: 700 }}>
                      Marks: +{viewingQuestion.marks} | Pen: -{viewingQuestion.penalty || 0}
                    </span>
                  </div>

                  <div>
                    <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase' }}>
                      Question Prompt:
                    </label>
                    <div style={{ fontSize: '1rem', fontWeight: 700, color: '#F8FAFC', lineHeight: 1.5, marginTop: 4 }}>
                      {viewingQuestion.question}
                    </div>
                  </div>

                  {viewingQuestion.diagram_url && (
                    <div>
                      <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#FBBF24', textTransform: 'uppercase' }}>
                        Diagram Asset:
                      </label>
                      <div style={{ marginTop: 6 }}>
                        <img
                          src={viewingQuestion.diagram_url}
                          alt="Diagram"
                          style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 8, border: '1px solid rgba(255, 255, 255, 0.1)' }}
                        />
                      </div>
                    </div>
                  )}

                  {viewingQuestion.options && (
                    <div>
                      <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', marginBottom: 6, display: 'block' }}>
                        Options &amp; Answer Key:
                      </label>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        {Object.entries(viewingQuestion.options).map(([k, v]) => {
                          const isCorrect = (viewingQuestion.correct_option || viewingQuestion.correct_answer || '').toLowerCase() === k.toLowerCase();
                          return (
                            <div
                              key={k}
                              style={{
                                padding: '8px 12px',
                                borderRadius: 6,
                                background: isCorrect ? 'rgba(34, 197, 94, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                                border: `1px solid ${isCorrect ? 'rgba(34, 197, 94, 0.5)' : 'rgba(255, 255, 255, 0.1)'}`,
                                color: isCorrect ? '#4ADE80' : '#CBD5E1',
                                fontSize: '0.85rem',
                              }}
                            >
                              <strong>Option {k.toUpperCase()}:</strong> {v}
                              {isCorrect && ' (Correct)'}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
                    <button onClick={() => setViewingQuestion(null)} className="btn btn-secondary text-xs">
                      Close Window
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* CREATE & EDIT MODAL */}
          {isModalOpen && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(0, 0, 0, 0.8)',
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
                className="card animate-slide-up"
                style={{
                  maxWidth: 720,
                  width: '100%',
                  maxHeight: '92vh',
                  overflowY: 'auto',
                  borderRadius: 16,
                  border: '1px solid rgba(255, 194, 0, 0.4)',
                  background: '#0B1226',
                  padding: 32,
                  boxShadow: '0 24px 60px rgba(0, 0, 0, 0.75)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
                  <h2 style={{ fontSize: '1.35rem', fontWeight: 800, margin: 0, color: '#FFFFFF' }}>
                    {editingQuestion ? 'Edit Question in Master Bank' : 'Add Question to Bank'}
                  </h2>
                  <button onClick={() => setIsModalOpen(false)} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={18} color="#94A3B8" /></button>
                </div>

                <form onSubmit={handleSaveQuestion} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <label className="form-label">Question Classification</label>
                      <select
                        className="form-input"
                        value={form.question_type}
                        onChange={(e) => setForm({ ...form, question_type: e.target.value as any })}
                      >
                        <option value="mcq">Multiple Choice Question (MCQ)</option>
                        <option value="coding">Coding Challenge (Execution Suite)</option>
                        <option value="aptitude">Analytical &amp; Quantitative Aptitude</option>
                        <option value="diagram">Diagram / Visual Question</option>
                        <option value="essay">Essay Writing (Subjective)</option>
                      </select>
                    </div>

                    <div>
                      <label className="form-label">Target Exam Code</label>
                      <input
                        list="question-exam-codes-list"
                        className="form-input font-mono"
                        value={form.exam_code}
                        onChange={(e) => setForm({ ...form, exam_code: e.target.value.toUpperCase() })}
                        placeholder="Select or type exam code..."
                      />
                      <datalist id="question-exam-codes-list">
                        {examCodesList.map((ec) => (
                          <option key={ec.exam_code} value={ec.exam_code}>
                            {ec.exam_name || ec.exam_code}{ec.branch ? ` (${ec.branch})` : ''}
                          </option>
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Question Statement / Problem Prompt <span style={{ fontSize: '0.72rem', color: '#94A3B8', fontWeight: 500 }}>(Ctrl+V pastes screenshots directly)</span></label>
                    <textarea
                      className="form-input"
                      rows={3}
                      required
                      placeholder="Enter the full question statement (or paste an image directly with Ctrl+V)..."
                      value={form.question}
                      onChange={(e) => setForm({ ...form, question: e.target.value })}
                      onPaste={(e) => {
                        const items = Array.from(e.clipboardData?.items || []);
                        const imgItem = items.find((it) => it.type.startsWith('image/'));
                        if (!imgItem) return;
                        const file = imgItem.getAsFile();
                        if (!file) return;
                        if (file.size > 1_200_000) {
                          alert('Pasted image is larger than 1.2 MB. Please resize or use a hosted URL.');
                          return;
                        }
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result === 'string') {
                            setForm((prev) => ({
                              ...prev,
                              diagram_url: reader.result as string,
                            }));
                          }
                        };
                        reader.readAsDataURL(file);
                      }}
                    />
                  </div>

                  {/* Universal Image Paste / Upload / URL (works for ALL question types) */}
                  <div
                    onPaste={(e) => {
                      const items = Array.from(e.clipboardData?.items || []);
                      const imgItem = items.find((it) => it.type.startsWith('image/'));
                      if (!imgItem) return;
                      const file = imgItem.getAsFile();
                      if (!file) return;
                      if (file.size > 1_200_000) {
                        alert('Pasted image is larger than 1.2 MB. Please resize or use a hosted URL.');
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () => {
                        if (typeof reader.result === 'string') {
                          setForm((prev) => ({ ...prev, diagram_url: reader.result as string }));
                        }
                      };
                      reader.readAsDataURL(file);
                    }}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      border: '1px dashed rgba(56, 189, 248, 0.35)',
                      background: 'rgba(15, 23, 42, 0.45)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                      <label className="form-label" style={{ margin: 0 }}>
                        Attach Image / Diagram (URL, Upload, or Ctrl+V Paste)
                      </label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <label
                          style={{
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: 6,
                            border: '1px solid rgba(56, 189, 248, 0.4)',
                            background: 'rgba(56, 189, 248, 0.12)',
                            color: '#7DD3FC',
                            cursor: 'pointer',
                          }}
                        >
                          Upload Image
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/svg+xml"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              if (file.size > 1_200_000) {
                                alert('Image must be under 1.2 MB.');
                                return;
                              }
                              const reader = new FileReader();
                              reader.onload = () => {
                                if (typeof reader.result === 'string') {
                                  setForm((prev) => ({ ...prev, diagram_url: reader.result as string }));
                                }
                              };
                              reader.readAsDataURL(file);
                            }}
                          />
                        </label>
                        {form.diagram_url && (
                          <button
                            type="button"
                            onClick={() => setForm({ ...form, diagram_url: '' })}
                            style={{ fontSize: '0.72rem', padding: '3px 8px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: '#FCA5A5', cursor: 'pointer' }}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      className="form-input font-mono"
                      required={form.question_type === 'diagram'}
                      placeholder="/question-images/image1.png, https://..., or press Ctrl+V with a screenshot"
                      value={form.diagram_url}
                      onChange={(e) => setForm({ ...form, diagram_url: e.target.value })}
                    />
                    {form.diagram_url && (
                      <div style={{ marginTop: 8, padding: 8, background: '#FFFFFF', borderRadius: 6, display: 'inline-block' }}>
                        <img
                          src={form.diagram_url}
                          alt="Preview"
                          style={{ maxHeight: 120, maxWidth: '100%', objectFit: 'contain', borderRadius: 4, display: 'block' }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Dedicated Code / Pseudocode Block (preserves exact line breaks & indentation) */}
                  <div>
                    <label className="form-label">Code / Pseudocode Snippet (optional — preserves indentation &amp; line breaks)</label>
                    <textarea
                      className="form-input font-mono"
                      rows={4}
                      placeholder={'Integer a, b, c\nSet a = 4, b = 6\nFor (each c from 1 to 3)\n  a = a + b\nEnd For\nPrint a'}
                      value={form.starter_code || ''}
                      onChange={(e) => setForm({ ...form, starter_code: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Tab') {
                          e.preventDefault();
                          const el = e.currentTarget;
                          const start = el.selectionStart;
                          const end = el.selectionEnd;
                          const nextVal = `${el.value.slice(0, start)}  ${el.value.slice(end)}`;
                          setForm({ ...form, starter_code: nextVal });
                          requestAnimationFrame(() => {
                            el.selectionStart = el.selectionEnd = start + 2;
                          });
                        }
                      }}
                      style={{ fontSize: '0.82rem', lineHeight: 1.5, whiteSpace: 'pre', tabSize: 2 }}
                    />
                  </div>

                  {/* Options inputs for MCQ, Diagram, Aptitude */}
                  {form.question_type !== 'coding' && form.question_type !== 'essay' ? (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <label className="form-label">Option A</label>
                          <input className="form-input" value={form.option_a} onChange={(e) => setForm({ ...form, option_a: e.target.value })} required />
                        </div>
                        <div>
                          <label className="form-label">Option B</label>
                          <input className="form-input" value={form.option_b} onChange={(e) => setForm({ ...form, option_b: e.target.value })} required />
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <label className="form-label">Option C</label>
                          <input className="form-input" value={form.option_c} onChange={(e) => setForm({ ...form, option_c: e.target.value })} required />
                        </div>
                        <div>
                          <label className="form-label">Option D</label>
                          <input className="form-input" value={form.option_d} onChange={(e) => setForm({ ...form, option_d: e.target.value })} required />
                        </div>
                      </div>

                      <div>
                        <label className="form-label">Correct Option Key</label>
                        <select className="form-input" value={form.correct_option} onChange={(e) => setForm({ ...form, correct_option: e.target.value })}>
                          <option value="a">Option A</option>
                          <option value="b">Option B</option>
                          <option value="c">Option C</option>
                          <option value="d">Option D</option>
                        </select>
                      </div>

                      <div>
                        <label className="form-label">Pin Fixed Options During Shuffle (e.g. "All of the above")</label>
                        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', padding: '6px 0' }}>
                          {(['A', 'B', 'C', 'D'] as const).map((ltr) => {
                            const checked = (form.pinned_options || []).includes(ltr);
                            return (
                              <label key={ltr} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: '#CBD5E1', cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const next = e.target.checked
                                      ? Array.from(new Set([...(form.pinned_options || []), ltr]))
                                      : (form.pinned_options || []).filter((x) => x !== ltr);
                                    setForm({ ...form, pinned_options: next });
                                  }}
                                />
                                Pin Option {ltr}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  ) : (
                    <div>
                      <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#38BDF8', marginBottom: 8 }}>
                        Test Cases (Public &amp; Hidden Boundary Suites)
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {form.test_cases.map((tc, idx) => (
                          <div key={tc.id || idx} style={{ display: 'grid', gridTemplateColumns: '2fr 2fr 1fr auto', gap: 8, alignItems: 'center' }}>
                            <input
                              className="form-input"
                              placeholder="Input parameters"
                              value={tc.input_text}
                              onChange={(e) => {
                                const next = [...form.test_cases];
                                next[idx].input_text = e.target.value;
                                setForm({ ...form, test_cases: next });
                              }}
                            />
                            <input
                              className="form-input"
                              placeholder="Expected output"
                              value={tc.expected_output}
                              onChange={(e) => {
                                const next = [...form.test_cases];
                                next[idx].expected_output = e.target.value;
                                setForm({ ...form, test_cases: next });
                              }}
                            />
                            <input
                              className="form-input"
                              type="number"
                              placeholder="Marks"
                              value={tc.marks}
                              onChange={(e) => {
                                const next = [...form.test_cases];
                                next[idx].marks = Number(e.target.value);
                                setForm({ ...form, test_cases: next });
                              }}
                            />
                            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.75rem', color: '#FFC200', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={tc.is_hidden}
                                onChange={(e) => {
                                  const next = [...form.test_cases];
                                  next[idx].is_hidden = e.target.checked;
                                  setForm({ ...form, test_cases: next });
                                }}
                              />
                              Hidden
                            </label>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                    <div>
                      <label className="form-label">Marks {form.question_type === 'essay' ? '(0 / NA)' : ''}</label>
                      <input className="form-input" type="number" min={form.question_type === 'essay' ? 0 : 1} value={form.question_type === 'essay' ? 0 : form.marks} onChange={(e) => setForm({ ...form, marks: Number(e.target.value) })} />
                    </div>
                    <div>
                      <label className="form-label">Penalty / Negative</label>
                      <input className="form-input" type="number" step="0.25" min="0" value={form.penalty} onChange={(e) => setForm({ ...form, penalty: Number(e.target.value) })} />
                    </div>
                    <div>
                      <label className="form-label">Difficulty</label>
                      <select className="form-input" value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value as any })}>
                        <option value="Easy">Easy</option>
                        <option value="Medium">Medium</option>
                        <option value="Hard">Hard</option>
                      </select>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <label className="form-label">Topic / Subtopic</label>
                      <input className="form-input" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />
                    </div>
                    <div>
                      <label className="form-label">Tags (comma-separated)</label>
                      <input
                        className="form-input"
                        placeholder="e.g. Invariants, Time Complexity"
                        value={form.tags}
                        onChange={(e) => setForm({ ...form, tags: e.target.value })}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 12, marginTop: 14 }}>
                    <button type="button" onClick={() => setIsModalOpen(false)} className="btn btn-ghost" style={{ flex: 1 }}>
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
                      {editingQuestion ? 'Save Question Changes' : 'Add to Master Bank'}
                    </button>
                  </div>
                </form>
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
              } finally {
                setLiveConfirmLoading(false);
              }
            }}
          />

          {/* Edit Saved Question Paper Modal */}
          {editingPaper && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, 0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => !editPaperSaving && setEditingPaper(null)}>
              <div className="card" style={{ width: '100%', maxWidth: 480, background: '#0B1226', border: '1px solid rgba(56, 189, 248, 0.45)', borderRadius: 16, padding: 24 }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 12px', fontSize: '1.1rem', fontWeight: 800, color: '#F8FAFC' }}>Edit Saved Question Paper</h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setEditPaperSaving(true);
                    try {
                      const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                      await axios.patch(
                        `${API_BASE_URL}/api/admin/question-papers/${editingPaper.id}`,
                        {
                          title: editingPaper.title,
                          department: editingPaper.department,
                          category: editingPaper.category,
                          duration_minutes: editingPaper.duration_minutes,
                        },
                        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
                      );
                      setActionMsg(`Updated saved paper "${editingPaper.title}".`);
                      setEditingPaper(null);
                      loadSavedPapers();
                    } catch (err: any) {
                      setActionMsg(`[ERROR] ${err?.response?.data?.error || err.message}`);
                    } finally {
                      setEditPaperSaving(false);
                    }
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  <div>
                    <label className="form-label">Paper Title *</label>
                    <input className="form-input" required value={editingPaper.title} onChange={(e) => setEditingPaper({ ...editingPaper, title: e.target.value })} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label className="form-label">Department</label>
                      <input className="form-input" value={editingPaper.department || ''} onChange={(e) => setEditingPaper({ ...editingPaper, department: e.target.value })} />
                    </div>
                    <div>
                      <label className="form-label">Duration (mins)</label>
                      <input className="form-input" type="number" min={1} value={editingPaper.duration_minutes || 60} onChange={(e) => setEditingPaper({ ...editingPaper, duration_minutes: Number(e.target.value) })} />
                    </div>
                  </div>
                  <div>
                    <label className="form-label">Category</label>
                    <input className="form-input" value={editingPaper.category || ''} onChange={(e) => setEditingPaper({ ...editingPaper, category: e.target.value })} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
                    <button type="button" className="btn btn-secondary" onClick={() => setEditingPaper(null)} disabled={editPaperSaving}>Cancel</button>
                    <button type="submit" className="btn btn-primary" disabled={editPaperSaving}>{editPaperSaving ? 'Saving...' : 'Save Paper'}</button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </main>
      </div>
    </AnimatedPage>
  );
}

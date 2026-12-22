import { useState, useEffect, useRef, useMemo } from 'react';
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
  IconCode,
  IconSearch,
  IconBook,
  IconEye,
  IconEdit,
} from '../../components/icons/HumanIcons';

import {
  listQuestionBank,
  createQuestionBankItem,
  updateQuestionBankItem,
  archiveQuestionBankItem,
  listColleges,
  extractErrorMessage,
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
  question_set?: string;
  set_number?: number | null;
  display_order?: number;
  college_id?: number | string | null;
  college_name?: string;
  college_code?: string;
  exam_code?: string;
  exam_name?: string;
  diagram_url?: string;
  starter_code?: string | null;
  tags?: string[];
  pinned_options?: string[];
  department?: string;
  category?: string;
  test_cases?: any;
  is_archived?: boolean;
  archived_at?: string | null;
  created_at?: string;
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
  used_in_exams_count?: number;
  created_at: string;
}

const DEFAULT_SECTION_SUGGESTIONS = [
  '01 Reasoning Ability',
  '02 Technical Ability',
  '03 Verbal Ability',
  '04 Pseudocode',
  '05 Numerical Puzzle',
  '06 English Grammar',
  '07 English Writing',
  '08 Coding Assessment',
];

const INITIAL_FALLBACK_QUESTIONS: QuestionItem[] = [];

function normalizeSetLabel(q: QuestionItem): string {
  const direct = String(q.question_set || '').trim().toUpperCase().replace(/^SET\s+/i, '');
  if (/^[A-Z]$/.test(direct)) return direct;
  if (Array.isArray(q.tags)) {
    const tag = q.tags.find((t) => typeof t === 'string' && /^set\s*:\s*[a-z]$/i.test(t.trim()));
    if (tag) return tag.split(':')[1].trim().toUpperCase();
  }
  if (q.set_number && q.set_number >= 1 && q.set_number <= 26) {
    return String.fromCharCode(64 + q.set_number);
  }
  return '';
}

function naturalSectionCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

const DIFFICULTY_RANK: Record<string, number> = { Easy: 1, Medium: 2, Hard: 3 };

export default function QuestionControl({ defaultShowPapers = false }: { defaultShowPapers?: boolean } = {}) {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Filter, Sort & Group States
  const [filterCollege, setFilterCollege] = useState<string>('all');
  const [filterSection, setFilterSection] = useState<string>('all');
  const [filterSet, setFilterSet] = useState<string>('all');
  const [filterExamCode, setFilterExamCode] = useState<string>('all');
  const [filterType, setFilterType] = useState<string>('all');
  const [filterDifficulty, setFilterDifficulty] = useState<string>('all');
  const [topicFilter, setTopicFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'section' | 'set' | 'exam' | 'newest' | 'difficulty' | 'marks_desc' | 'type'>('section');
  const [groupBy, setGroupBy] = useState<'section' | 'set' | 'exam' | 'none'>('section');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 30;

  // Questions and Colleges
  const [questions, setQuestions] = useState<QuestionItem[]>(INITIAL_FALLBACK_QUESTIONS);
  const [colleges, setColleges] = useState<Array<{ id: number; college_name: string; college_code: string }>>([]);
  const [examCodesList, setExamCodesList] = useState<Array<{ exam_code: string; exam_name?: string; branch?: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [actionTone, setActionTone] = useState<'success' | 'error'>('success');

  const showActionFeedback = (msg: string, tone: 'success' | 'error' = 'success', ms = 4500) => {
    setActionTone(tone);
    setActionMsg(msg);
    if (ms > 0) setTimeout(() => setActionMsg(''), ms);
  };

  // Modals & Saved Papers Controls
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionItem | null>(null);
  const [viewingQuestion, setViewingQuestion] = useState<QuestionItem | null>(null);
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [savedPapers, setSavedPapers] = useState<SavedPaperItem[]>([]);
  const [savedPapersFilter, setSavedPapersFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [savedPapersSort, setSavedPapersSort] = useState<'newest' | 'title' | 'questions' | 'marks'>('newest');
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
    section: DEFAULT_SECTION_SUGGESTIONS[0],
    question_set: '',
    diagram_url: '',
    starter_code: '',
    tags: '',
    pinned_options: [] as string[],
    exam_code: '',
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

  // Fetch colleges, saved papers, and live exam codes once
  useEffect(() => {
    loadSavedPapers();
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
          setForm((prev) => (!prev.exam_code || prev.exam_code === 'CS2026') ? { ...prev, exam_code: list[0].exam_code } : prev);
        }
      })
      .catch(() => {});
  }, []);

  // Fetch questions based on server-side scope (college/search) — section/set/type/difficulty filter instantaneously client-side so counts stay visible!
  const loadQuestions = () => {
    setLoading(true);
    listQuestionBank({
      college_id: filterCollege !== 'all' ? filterCollege : undefined,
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
  }, [filterCollege, debouncedSearch]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filterSection, filterSet, filterExamCode, filterType, filterDifficulty, topicFilter, archiveFilter, sortBy, groupBy]);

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
      section: filterSection !== 'all' ? filterSection : DEFAULT_SECTION_SUGGESTIONS[0],
      question_set: filterSet !== 'all' && filterSet !== 'unassigned' ? filterSet : '',
      diagram_url: '',
      starter_code: '',
      tags: '',
      pinned_options: [],
      exam_code: filterExamCode !== 'all' ? filterExamCode : (examCodesList[0]?.exam_code || ''),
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
      marks: rawType === 'essay' ? 0 : Number(q.marks ?? 1),
      penalty: Number(q.penalty || 0),
      difficulty: q.difficulty || 'Medium',
      topic: q.topic || 'General',
      section: q.section || 'General',
      question_set: normalizeSetLabel(q),
      diagram_url: q.diagram_url || '',
      starter_code: (q as any).starter_code || '',
      tags: (q.tags || []).filter((t) => !t.startsWith('diagram:') && !/^set\s*:/i.test(t) && !/^type\s*:/i.test(t)).join(', '),
      pinned_options: Array.isArray(q.pinned_options) ? q.pinned_options : [],
      exam_code: q.exam_code || examCodesList[0]?.exam_code || '',
      test_cases: tcs,
    });
    setIsModalOpen(true);
  };

  const submitQuestionForm = async (confirmLiveExam = false) => {
    if (!form.question.trim()) return;

    const cleanTags = form.tags.split(',').map((t) => t.trim()).filter((t) => t && !/^set\s*:/i.test(t) && !/^type\s*:/i.test(t));
    cleanTags.push(`type:${form.question_type}`);
    if (form.question_set) {
      cleanTags.push(`set:${form.question_set}`);
    }

    const payload: any = {
      question: form.question,
      question_text: form.question,
      question_type: form.question_type,
      marks: form.question_type === 'essay' ? 0 : Number(form.marks),
      penalty: Number(form.penalty),
      difficulty: form.difficulty,
      topic: form.topic,
      section: form.section.trim() || 'General',
      question_set: form.question_set || '',
      exam_code: form.exam_code || examCodesList[0]?.exam_code || 'CS2026',
      tags: cleanTags,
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

    setActionMsg('');
    try {
      if (editingQuestion) {
        const res = await updateQuestionBankItem(editingQuestion.id, payload);
        showActionFeedback(
          res?.data?.message || 'Question and options updated successfully.',
          'success'
        );
      } else {
        await createQuestionBankItem(payload);
        showActionFeedback('Question created and added to master bank.', 'success');
      }
      setIsModalOpen(false);
      setEditingQuestion(null);
      loadQuestions();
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
        showActionFeedback(extractErrorMessage(err, 'Could not save the question. Check your options and try again.'), 'error', 6000);
      }
    }
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitQuestionForm(false);
  };

  const handleArchiveQuestion = async (q: QuestionItem, archived = true, confirmLiveExam = false) => {
    setActionMsg('');
    try {
      const res = await archiveQuestionBankItem(
        q.id,
        archived,
        confirmLiveExam ? { confirm_live_exam: true } : undefined
      );
      showActionFeedback(res.data?.message || (archived ? 'Question archived safely.' : 'Question restored.'), 'success');
      loadQuestions();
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
        showActionFeedback(extractErrorMessage(err, 'Could not update question archive state. Refresh and try again.'), 'error', 6000);
      }
    }
  };

  // Pool matching archive filter (used to compute live section/set/exam counts)
  const archiveScopedQuestions = useMemo(
    () =>
      questions.filter((q) => {
        if (archiveFilter === 'active' && q.is_archived) return false;
        if (archiveFilter === 'archived' && !q.is_archived) return false;
        return true;
      }),
    [questions, archiveFilter]
  );

  // Dynamic Sections with real question counts (sorted naturally: 01, 02, ... 07, ...)
  const dynamicSections = useMemo(() => {
    const map = new Map<string, { count: number; marks: number }>();
    for (const q of archiveScopedQuestions) {
      const sec = String(q.section || 'General').trim() || 'General';
      const entry = map.get(sec) || { count: 0, marks: 0 };
      entry.count += 1;
      entry.marks += q.question_type === 'essay' ? 0 : (Number(q.marks) || 0);
      map.set(sec, entry);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => naturalSectionCompare(a, b))
      .map(([name, meta]) => ({ name, ...meta }));
  }, [archiveScopedQuestions]);

  // Dynamic Sets (Set A / Set B / Set C / Set D / Unassigned) with live counts
  const dynamicSets = useMemo(() => {
    const counts = new Map<string, number>();
    let unassignedCount = 0;
    for (const q of archiveScopedQuestions) {
      const s = normalizeSetLabel(q);
      if (s) counts.set(s, (counts.get(s) || 0) + 1);
      else unassignedCount += 1;
    }
    const items = Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, count]) => ({ id, label: `Set ${id}`, count }));
    if (unassignedCount > 0) {
      items.push({ id: 'unassigned', label: 'Unassigned', count: unassignedCount });
    }
    return items;
  }, [archiveScopedQuestions]);

  // Distinct Exam Codes present in bank (with exam name & question count)
  const bankExamCodes = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    for (const q of archiveScopedQuestions) {
      const code = String(q.exam_code || '').trim().toUpperCase();
      if (!code) continue;
      const entry = map.get(code) || {
        name: q.exam_name || examCodesList.find((e) => e.exam_code.toUpperCase() === code)?.exam_name || code,
        count: 0,
      };
      entry.count += 1;
      map.set(code, entry);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, meta]) => ({ code, ...meta }));
  }, [archiveScopedQuestions, examCodesList]);

  // Distinct Topics for topic filter dropdown
  const uniqueTopics = useMemo(
    () =>
      Array.from(new Set(archiveScopedQuestions.map((q) => q.topic).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [archiveScopedQuestions]
  );

  // Filtered + Sorted questions
  const filteredSortedQuestions = useMemo(() => {
    const list = archiveScopedQuestions.filter((q) => {
      if (filterSection !== 'all' && (String(q.section || 'General').trim() || 'General') !== filterSection) {
        return false;
      }
      if (filterSet !== 'all') {
        const s = normalizeSetLabel(q);
        if (filterSet === 'unassigned' && s !== '') return false;
        if (filterSet !== 'unassigned' && s !== filterSet) return false;
      }
      if (filterExamCode !== 'all' && String(q.exam_code || '').toUpperCase() !== filterExamCode) {
        return false;
      }
      if (filterType !== 'all') {
        const rawT = q.question_type === 'code' ? 'coding' : q.question_type;
        if (rawT !== filterType) return false;
      }
      if (filterDifficulty !== 'all' && q.difficulty !== filterDifficulty) {
        return false;
      }
      if (topicFilter !== 'all' && q.topic !== topicFilter) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'section') {
        const secCmp = naturalSectionCompare(String(a.section || 'General'), String(b.section || 'General'));
        if (secCmp !== 0) return secCmp;
        const setCmp = (normalizeSetLabel(a) || 'ZZ').localeCompare(normalizeSetLabel(b) || 'ZZ');
        if (setCmp !== 0) return setCmp;
        const ordCmp = (Number(a.display_order) || 999999) - (Number(b.display_order) || 999999);
        if (ordCmp !== 0) return ordCmp;
        return String(a.question || '').localeCompare(String(b.question || ''));
      }
      if (sortBy === 'set') {
        const setCmp = (normalizeSetLabel(a) || 'ZZ').localeCompare(normalizeSetLabel(b) || 'ZZ');
        if (setCmp !== 0) return setCmp;
        return naturalSectionCompare(String(a.section || 'General'), String(b.section || 'General'));
      }
      if (sortBy === 'exam') {
        const exCmp = String(a.exam_code || 'ZZZ').localeCompare(String(b.exam_code || 'ZZZ'));
        if (exCmp !== 0) return exCmp;
        return naturalSectionCompare(String(a.section || 'General'), String(b.section || 'General'));
      }
      if (sortBy === 'difficulty') {
        const dCmp = (DIFFICULTY_RANK[a.difficulty] || 2) - (DIFFICULTY_RANK[b.difficulty] || 2);
        if (dCmp !== 0) return dCmp;
        return naturalSectionCompare(String(a.section || 'General'), String(b.section || 'General'));
      }
      if (sortBy === 'marks_desc') {
        const mCmp = (Number(b.marks) || 0) - (Number(a.marks) || 0);
        if (mCmp !== 0) return mCmp;
        return naturalSectionCompare(String(a.section || 'General'), String(b.section || 'General'));
      }
      if (sortBy === 'type') {
        const tCmp = String(a.question_type).localeCompare(String(b.question_type));
        if (tCmp !== 0) return tCmp;
        return naturalSectionCompare(String(a.section || 'General'), String(b.section || 'General'));
      }
      // newest
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });

    return list;
  }, [archiveScopedQuestions, filterSection, filterSet, filterExamCode, filterType, filterDifficulty, topicFilter, sortBy]);

  const filteredTotalMarks = useMemo(
    () => filteredSortedQuestions.reduce((sum, q) => sum + (q.question_type === 'essay' ? 0 : (Number(q.marks) || 0)), 0),
    [filteredSortedQuestions]
  );

  // Saved Papers sorted & filtered (Active by default!)
  const activeSavedPapersCount = useMemo(() => savedPapers.filter((p) => !p.is_archived).length, [savedPapers]);
  const archivedSavedPapersCount = useMemo(() => savedPapers.filter((p) => p.is_archived).length, [savedPapers]);
  const visibleSavedPapers = useMemo(() => {
    const base = savedPapers.filter((p) => {
      if (savedPapersFilter === 'active' && p.is_archived) return false;
      if (savedPapersFilter === 'archived' && !p.is_archived) return false;
      return true;
    });
    return [...base].sort((a, b) => {
      if (savedPapersSort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
      if (savedPapersSort === 'questions') return (Number(b.total_questions) || 0) - (Number(a.total_questions) || 0);
      if (savedPapersSort === 'marks') return (Number(b.total_marks) || 0) - (Number(a.total_marks) || 0);
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  }, [savedPapers, savedPapersFilter, savedPapersSort]);

  const hasActiveFilters =
    filterCollege !== 'all' ||
    filterSection !== 'all' ||
    filterSet !== 'all' ||
    filterExamCode !== 'all' ||
    filterType !== 'all' ||
    filterDifficulty !== 'all' ||
    topicFilter !== 'all' ||
    search.trim() !== '' ||
    archiveFilter !== 'active';

  const resetAllFilters = () => {
    setFilterCollege('all');
    setFilterSection('all');
    setFilterSet('all');
    setFilterExamCode('all');
    setFilterType('all');
    setFilterDifficulty('all');
    setTopicFilter('all');
    setArchiveFilter('active');
    setSearch('');
  };

  const sectionSuggestions = useMemo(
    () => Array.from(new Set([...DEFAULT_SECTION_SUGGESTIONS, ...dynamicSections.map((s) => s.name)])).sort(naturalSectionCompare),
    [dynamicSections]
  );

  // Page slice & grouped buckets
  const pagedQuestions = useMemo(
    () => filteredSortedQuestions.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredSortedQuestions, currentPage]
  );

  const groupedPagedQuestions = useMemo(() => {
    if (groupBy === 'none') {
      return [{ key: '__all__', label: '', count: pagedQuestions.length, marks: pagedQuestions.reduce((s, q) => s + (q.question_type === 'essay' ? 0 : (Number(q.marks) || 0)), 0), items: pagedQuestions }];
    }
    const groups = new Map<string, { label: string; items: QuestionItem[] }>();
    for (const q of pagedQuestions) {
      let key = '';
      let label = '';
      if (groupBy === 'section') {
        key = String(q.section || 'General').trim() || 'General';
        label = key;
      } else if (groupBy === 'set') {
        const s = normalizeSetLabel(q);
        key = s ? `SET-${s}` : 'SET-ZZ';
        label = s ? `Set ${s}` : 'Unassigned Set';
      } else {
        const code = String(q.exam_code || 'UNASSIGNED').toUpperCase();
        key = code;
        label = q.exam_name && q.exam_name !== code ? `${code} — ${q.exam_name}` : code;
      }
      const g = groups.get(key) || { label, items: [] };
      g.items.push(q);
      groups.set(key, g);
    }
    return Array.from(groups.entries()).map(([key, g]) => ({
      key,
      label: g.label,
      count: g.items.length,
      marks: g.items.reduce((s, q) => s + (q.question_type === 'essay' ? 0 : (Number(q.marks) || 0)), 0),
      items: g.items,
    }));
  }, [pagedQuestions, groupBy]);

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="questions" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: '#FFC200', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                LogicWhile LiRE Assessment Vault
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
                <span>Saved Papers ({activeSavedPapersCount})</span>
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
              role="status"
              style={{
                padding: '12px 18px',
                borderRadius: 8,
                background: actionTone === 'error' ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.12)',
                border: actionTone === 'error' ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid rgba(16, 185, 129, 0.3)',
                color: actionTone === 'error' ? '#FCA5A5' : '#10B981',
                fontWeight: 600,
                fontSize: '0.88rem',
                marginBottom: 20,
              }}
            >
              {actionMsg}
            </div>
          )}

          {/* Dynamic Section Navigation Strip (built from real question sections — sorted 01 → 07, A → Z) */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
              marginBottom: 16,
            }}
          >
            <button
              type="button"
              onClick={() => setFilterSection('all')}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                fontSize: '0.8rem',
                fontWeight: 700,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                border: filterSection === 'all' ? '1px solid #FFC200' : '1px solid rgba(255, 255, 255, 0.12)',
                background: filterSection === 'all'
                  ? 'linear-gradient(135deg, rgba(255, 194, 0, 0.22) 0%, rgba(234, 88, 12, 0.22) 100%)'
                  : 'rgba(15, 23, 42, 0.6)',
                color: filterSection === 'all' ? '#FFC200' : '#CBD5E1',
              }}
            >
              <IconGlobe size={14} color={filterSection === 'all' ? '#FFC200' : '#38BDF8'} />
              <span>All Sections ({archiveScopedQuestions.length})</span>
            </button>

            {dynamicSections.map((sec) => {
              const active = filterSection === sec.name;
              return (
                <button
                  key={sec.name}
                  type="button"
                  onClick={() => setFilterSection(active ? 'all' : sec.name)}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    border: active ? '1px solid #FFC200' : '1px solid rgba(255, 255, 255, 0.12)',
                    background: active
                      ? 'linear-gradient(135deg, rgba(255, 194, 0, 0.22) 0%, rgba(234, 88, 12, 0.22) 100%)'
                      : 'rgba(15, 23, 42, 0.6)',
                    color: active ? '#FFC200' : '#94A3B8',
                  }}
                >
                  <span>{sec.name}</span>
                  <span
                    style={{
                      fontSize: '0.7rem',
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: active ? 'rgba(255, 194, 0, 0.25)' : 'rgba(148, 163, 184, 0.15)',
                      color: active ? '#FEF08A' : '#CBD5E1',
                    }}
                  >
                    {sec.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Multi-Dimensional Filter, Sort & Grouping Bar */}
          <div
            className="card"
            style={{
              padding: '18px 22px',
              borderRadius: 12,
              background: 'rgba(15, 23, 42, 0.75)',
              border: '1px solid rgba(255, 194, 0, 0.2)',
              marginBottom: 20,
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, marginBottom: 14 }}>
              {/* College Filter */}
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  College Scope
                </label>
                <select
                  className="form-input"
                  value={filterCollege}
                  onChange={(e) => setFilterCollege(e.target.value)}
                  style={{ width: '100%', fontSize: '0.82rem' }}
                >
                  <option value="all">All Colleges / Global</option>
                  {colleges.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.college_name} ({col.college_code})
                    </option>
                  ))}
                </select>
              </div>

              {/* Exam Code / Paper Filter */}
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Exam Code / Paper
                </label>
                <select
                  className="form-input"
                  value={filterExamCode}
                  onChange={(e) => setFilterExamCode(e.target.value)}
                  style={{ width: '100%', fontSize: '0.82rem' }}
                >
                  <option value="all">All Exam Papers ({bankExamCodes.length})</option>
                  {bankExamCodes.map((ec) => (
                    <option key={ec.code} value={ec.code}>
                      {ec.code} — {ec.name} ({ec.count})
                    </option>
                  ))}
                </select>
              </div>

              {/* Difficulty Filter */}
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Difficulty
                </label>
                <select
                  className="form-input"
                  value={filterDifficulty}
                  onChange={(e) => setFilterDifficulty(e.target.value)}
                  style={{ width: '100%', fontSize: '0.82rem' }}
                >
                  <option value="all">All Difficulties</option>
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>

              {/* Topic Filter */}
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Topic
                </label>
                <select
                  className="form-input"
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value)}
                  style={{ width: '100%', fontSize: '0.82rem' }}
                >
                  <option value="all">All Topics</option>
                  {uniqueTopics.map((top) => (
                    <option key={top} value={top}>
                      {top}
                    </option>
                  ))}
                </select>
              </div>

              {/* Sort By */}
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Sort By
                </label>
                <select
                  aria-label="Sort questions"
                  className="form-input"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as any)}
                  style={{ width: '100%', fontSize: '0.82rem' }}
                >
                  <option value="section">Section (01 → 07, A → Z)</option>
                  <option value="set">Set (A → D, then Section)</option>
                  <option value="exam">Exam Code (A → Z)</option>
                  <option value="marks_desc">Marks (High → Low)</option>
                  <option value="difficulty">Difficulty (Easy → Hard)</option>
                  <option value="type">Question Type</option>
                  <option value="newest">Newest First</option>
                </select>
              </div>

              {/* Free-Text Search */}
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Keyword Search
                </label>
                <input
                  type="text"
                  placeholder="Search question, section, code..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="form-input"
                  style={{ width: '100%', fontSize: '0.82rem' }}
                />
              </div>
            </div>

            {/* Row 2: Set Pills + Question Type Pills + Group By + Archive Filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: 12, marginBottom: 10 }}>
              <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#CBD5E1' }}>Set:</span>
              <button
                type="button"
                onClick={() => setFilterSet('all')}
                className="btn btn-ghost btn-sm"
                style={{
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: '0.76rem',
                  fontWeight: filterSet === 'all' ? 700 : 500,
                  background: filterSet === 'all' ? 'rgba(56, 189, 248, 0.18)' : 'transparent',
                  border: `1px solid ${filterSet === 'all' ? '#38BDF8' : 'rgba(255, 255, 255, 0.1)'}`,
                  color: filterSet === 'all' ? '#7DD3FC' : '#94A3B8',
                }}
              >
                All Sets
              </button>
              {dynamicSets.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setFilterSet(filterSet === s.id ? 'all' : s.id)}
                  className="btn btn-ghost btn-sm"
                  style={{
                    borderRadius: 6,
                    padding: '4px 10px',
                    fontSize: '0.76rem',
                    fontWeight: filterSet === s.id ? 700 : 500,
                    background: filterSet === s.id ? 'rgba(168, 85, 247, 0.2)' : 'transparent',
                    border: `1px solid ${filterSet === s.id ? '#C084FC' : 'rgba(255, 255, 255, 0.1)'}`,
                    color: filterSet === s.id ? '#E9D5FF' : '#94A3B8',
                  }}
                >
                  {s.label} ({s.count})
                </button>
              ))}

              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#CBD5E1' }}>Group:</span>
                {([
                  { id: 'section', label: 'By Section' },
                  { id: 'set', label: 'By Set' },
                  { id: 'exam', label: 'By Exam' },
                  { id: 'none', label: 'Flat' },
                ] as const).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGroupBy(g.id)}
                    style={{
                      borderRadius: 6,
                      padding: '4px 10px',
                      fontSize: '0.74rem',
                      fontWeight: groupBy === g.id ? 700 : 500,
                      cursor: 'pointer',
                      background: groupBy === g.id ? 'rgba(255, 194, 0, 0.18)' : 'rgba(255, 255, 255, 0.03)',
                      border: `1px solid ${groupBy === g.id ? '#FFC200' : 'rgba(255, 255, 255, 0.1)'}`,
                      color: groupBy === g.id ? '#FFC200' : '#94A3B8',
                    }}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Row 3: Question Type Filter Pills + Status + Reset */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderTop: '1px solid rgba(255, 255, 255, 0.06)', paddingTop: 10 }}>
              <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#CBD5E1' }}>Type:</span>
              {[
                { id: 'all', label: 'All Types' },
                { id: 'mcq', label: 'MCQs' },
                { id: 'coding', label: 'Coding' },
                { id: 'aptitude', label: 'Aptitude' },
                { id: 'diagram', label: 'Diagram' },
                { id: 'essay', label: 'Essay' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setFilterType(tab.id)}
                  className="btn btn-ghost btn-sm"
                  style={{
                    borderRadius: 6,
                    padding: '4px 10px',
                    fontSize: '0.76rem',
                    fontWeight: filterType === tab.id ? 700 : 500,
                    background: filterType === tab.id ? 'rgba(255, 194, 0, 0.15)' : 'transparent',
                    border: `1px solid ${filterType === tab.id ? '#FFC200' : 'rgba(255, 255, 255, 0.1)'}`,
                    color: filterType === tab.id ? '#FFC200' : 'var(--color-text-muted)',
                  }}
                >
                  {tab.label}
                </button>
              ))}
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="btn btn-ghost btn-sm"
                    style={{ fontSize: '0.74rem', padding: '4px 10px', color: '#FCA5A5', border: '1px solid rgba(248,113,113,0.35)' }}
                  >
                    Reset Filters
                  </button>
                )}
                <select
                  aria-label="Filter questions by archive status"
                  className="form-input"
                  value={archiveFilter}
                  onChange={(e) => setArchiveFilter(e.target.value as 'active' | 'archived' | 'all')}
                  style={{ width: 'auto', minWidth: 145, fontSize: '0.78rem', padding: '5px 10px' }}
                >
                  <option value="active">Active Questions</option>
                  <option value="archived">Archived Only</option>
                  <option value="all">All Statuses</option>
                </select>
              </div>
            </div>
          </div>

          {/* Reusable Saved Question Papers Library Panel */}
          {showSavedPapersPanel && (
            <div className="card" style={{ padding: '20px 24px', borderRadius: 14, background: 'rgba(11, 18, 38, 0.88)', border: '1px solid rgba(56, 189, 248, 0.35)', marginBottom: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#F8FAFC' }}>
                    Reusable Saved Question Papers ({activeSavedPapersCount} Active{archivedSavedPapersCount > 0 ? ` · ${archivedSavedPapersCount} Archived` : ''})
                  </h3>
                  <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginTop: 2 }}>
                    Immutable snapshots sorted &amp; filtered cleanly. Editing a bank question later never alters saved papers or past results.
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {([
                    { id: 'active', label: `Active (${activeSavedPapersCount})` },
                    { id: 'archived', label: `Archived (${archivedSavedPapersCount})` },
                    { id: 'all', label: `All (${savedPapers.length})` },
                  ] as const).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSavedPapersFilter(t.id)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 6,
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        border: savedPapersFilter === t.id ? '1px solid #38BDF8' : '1px solid rgba(255,255,255,0.12)',
                        background: savedPapersFilter === t.id ? 'rgba(56,189,248,0.18)' : 'rgba(15,23,42,0.6)',
                        color: savedPapersFilter === t.id ? '#7DD3FC' : '#94A3B8',
                      }}
                    >
                      {t.label}
                    </button>
                  ))}
                  <select
                    aria-label="Sort saved papers"
                    className="form-input"
                    value={savedPapersSort}
                    onChange={(e) => setSavedPapersSort(e.target.value as any)}
                    style={{ width: 'auto', minWidth: 140, fontSize: '0.76rem', padding: '4px 8px' }}
                  >
                    <option value="newest">Newest First</option>
                    <option value="title">Title (A → Z)</option>
                    <option value="questions">Most Questions</option>
                    <option value="marks">Highest Marks</option>
                  </select>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowSavedPapersPanel(false)}>
                    Close
                  </button>
                </div>
              </div>

              {/* Save current visible sorted/filtered questions into a reusable paper */}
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
                  disabled={paperSaving || !newPaperTitle.trim() || filteredSortedQuestions.filter((q) => !q.is_archived).length === 0}
                  onClick={async () => {
                    const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                    const activeBank = filteredSortedQuestions.filter((q) => !q.is_archived);
                    setPaperSaving(true);
                    try {
                      await axios.post(`${API_BASE_URL}/api/admin/question-papers`, {
                        title: newPaperTitle.trim(),
                        college_id: filterCollege !== 'all' ? filterCollege : null,
                        department: newPaperDept.trim(),
                        category: newPaperCategory.trim(),
                        section: filterSection !== 'all' ? filterSection : 'General',
                        topic: topicFilter !== 'all' ? topicFilter : 'Mixed',
                        questions: activeBank.slice(0, 120),
                      }, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
                      const savedTitle = newPaperTitle.trim();
                      setNewPaperTitle('');
                      showActionFeedback(`Saved reusable paper "${savedTitle}" (${Math.min(120, activeBank.length)} snapshot questions).`, 'success');
                      loadSavedPapers();
                    } catch (err: any) {
                      showActionFeedback(extractErrorMessage(err, 'Could not save paper to library. Try again.'), 'error', 6000);
                    } finally {
                      setPaperSaving(false);
                    }
                  }}
                >
                  {paperSaving ? 'Saving...' : `Save Filtered (${filteredSortedQuestions.filter((q) => !q.is_archived).length} Qs)`}
                </button>
              </div>

              {visibleSavedPapers.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', color: '#94A3B8', fontSize: '0.84rem', border: '1px dashed rgba(255,255,255,0.12)', borderRadius: 10 }}>
                  {savedPapersFilter === 'archived'
                    ? 'No archived papers.'
                    : savedPapers.length > 0
                    ? 'No active papers match this view.'
                    : 'No saved reusable papers yet. Filter questions above and click "Save Filtered" to snapshot your first paper.'}
                  {savedPapersFilter === 'active' && archivedSavedPapersCount > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ marginLeft: 10, color: '#7DD3FC' }}
                      onClick={() => setSavedPapersFilter('archived')}
                    >
                      View Archived ({archivedSavedPapersCount})
                    </button>
                  )}
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: 12 }}>
                  {visibleSavedPapers.map((sp) => (
                    <div key={sp.id} style={{ padding: 14, borderRadius: 10, background: 'rgba(15,23,42,0.75)', border: `1px solid ${sp.is_archived ? 'rgba(148,163,184,0.22)' : 'rgba(56,189,248,0.28)'}`, opacity: sp.is_archived ? 0.78 : 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 6 }}>
                        <strong style={{ color: '#F8FAFC', fontSize: '0.92rem', lineHeight: 1.3 }}>{sp.title}</strong>
                        <span style={{ fontSize: '0.68rem', padding: '2px 8px', borderRadius: 4, background: 'rgba(56,189,248,0.15)', color: '#7DD3FC', fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0 }}>
                          {sp.total_questions} Qs · {sp.total_marks}M
                        </span>
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginBottom: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span>{sp.department || 'All Depts'} • {sp.category || 'General'}</span>
                        {sp.used_in_exams_count !== undefined && sp.used_in_exams_count > 0 && (
                          <span style={{ padding: '1px 6px', borderRadius: 4, background: 'rgba(16,185,129,0.14)', color: '#6EE7B7', fontWeight: 600 }}>
                            Used in {sp.used_in_exams_count} exam{sp.used_in_exams_count === 1 ? '' : 's'}
                          </span>
                        )}
                        {sp.is_archived && (
                          <span style={{ padding: '1px 6px', borderRadius: 4, background: 'rgba(148,163,184,0.18)', color: '#CBD5E1', fontWeight: 700 }}>
                            ARCHIVED
                          </span>
                        )}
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
                        {(['xlsx', 'pdf', 'docx'] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            className="btn btn-outline btn-sm"
                            style={{
                              fontSize: '0.68rem',
                              padding: '3px 7px',
                              color: fmt === 'pdf' ? '#FCA5A5' : fmt === 'docx' ? '#7DD3FC' : '#6EE7B7',
                              borderColor: fmt === 'pdf' ? 'rgba(248,113,113,0.4)' : fmt === 'docx' ? 'rgba(56,189,248,0.4)' : 'rgba(16,185,129,0.4)',
                            }}
                            title={`Download "${sp.title}" as ${fmt.toUpperCase()}`}
                            onClick={async () => {
                              try {
                                const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || '';
                                const res = await axios.get(`${API_BASE_URL}/api/admin/question-papers/${encodeURIComponent(sp.id)}/export?format=${fmt}`, {
                                  headers: token ? { Authorization: `Bearer ${token}` } : {},
                                  responseType: 'blob',
                                });
                                const mime = fmt === 'pdf'
                                  ? 'application/pdf'
                                  : fmt === 'docx'
                                    ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                                    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
                                const blob = new Blob([res.data], { type: mime });
                                const url = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = url;
                                a.download = `${sp.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.${fmt}`;
                                a.click();
                                URL.revokeObjectURL(url);
                                showActionFeedback(`Downloaded "${sp.title}" as ${fmt.toUpperCase()}.`, 'success');
                              } catch (err: any) {
                                showActionFeedback(extractErrorMessage(err, 'Could not download paper. Refresh and try again.'), 'error', 6000);
                              }
                            }}
                          >
                            ↓ {fmt.toUpperCase()}
                          </button>
                        ))}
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
                              showActionFeedback(`Applied "${sp.title}" (${r.data.applied_questions} Qs) to Exam ${targetCode}.`, 'success');
                            } catch (err: any) {
                              showActionFeedback(extractErrorMessage(err, 'Could not apply paper to target exam. Check the exam code and try again.'), 'error', 6000);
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

          {/* Live Sorted/Grouped Summary Bar */}
          {!loading && filteredSortedQuestions.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, padding: '8px 14px', borderRadius: 8, background: 'rgba(15,23,42,0.55)', border: '1px solid rgba(255,255,255,0.08)', flexWrap: 'wrap', gap: 8, fontSize: '0.8rem', color: '#CBD5E1' }}>
              <div>
                Showing <strong style={{ color: '#F8FAFC' }}>{filteredSortedQuestions.length}</strong> of <strong style={{ color: '#F8FAFC' }}>{archiveScopedQuestions.length}</strong> questions
                {' · '}
                <strong style={{ color: '#34D399' }}>{filteredTotalMarks} Total Marks</strong>
                {dynamicSections.length > 0 && (
                  <>
                    {' · '}
                    <strong style={{ color: '#FDE047' }}>{dynamicSections.length} Sections</strong>
                  </>
                )}
              </div>
              <div style={{ color: '#94A3B8', fontSize: '0.76rem' }}>
                Sorted by <strong style={{ color: '#E2E8F0' }}>{sortBy === 'section' ? 'Section' : sortBy === 'set' ? 'Set' : sortBy === 'exam' ? 'Exam Code' : sortBy === 'marks_desc' ? 'Marks' : sortBy === 'difficulty' ? 'Difficulty' : sortBy === 'type' ? 'Type' : 'Newest'}</strong>
                {groupBy !== 'none' && (
                  <>
                    {' · '}Grouped <strong style={{ color: '#E2E8F0' }}>{groupBy === 'section' ? 'by Section' : groupBy === 'set' ? 'by Set' : 'by Exam Code'}</strong>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Question Cards List (Sorted & Grouped) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {loading ? (
              <div style={{ textAlign: 'center', padding: '40px 0', color: '#94A3B8' }}>
                <div className="btn-spinner" style={{ margin: '0 auto 12px' }} />
                Loading question bank records...
              </div>
            ) : filteredSortedQuestions.length === 0 ? (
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
                  No questions match your current combination of Section, Set, Exam Code, College, Type, Topic, and Difficulty filters.
                </p>
                <button
                  onClick={resetAllFilters}
                  className="btn btn-outline text-xs"
                >
                  Reset All Filters
                </button>
              </div>
            ) : (() => {
              let runningIdx = (currentPage - 1) * PAGE_SIZE;
              return groupedPagedQuestions.map((group) => (
                <div key={group.key} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {groupBy !== 'none' && (
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 16px',
                        borderRadius: 10,
                        background: 'linear-gradient(90deg, rgba(255,194,0,0.12) 0%, rgba(15,23,42,0.85) 100%)',
                        border: '1px solid rgba(255,194,0,0.28)',
                        marginTop: 4,
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#FFC200', padding: '2px 7px', borderRadius: 4, background: 'rgba(255,194,0,0.16)' }}>
                          {groupBy === 'section' ? 'Section' : groupBy === 'set' ? 'Set' : 'Exam Paper'}
                        </span>
                        <strong style={{ color: '#F8FAFC', fontSize: '0.96rem' }}>{group.label}</strong>
                      </div>
                      <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#7DD3FC', whiteSpace: 'nowrap' }}>
                        {group.count} Q{group.count === 1 ? '' : 's'} · {group.marks} Marks
                      </span>
                    </div>
                  )}

                  {group.items.map((q) => {
                    runningIdx += 1;
                    const idx = runningIdx;
                    const rawType = q.question_type === 'code' ? 'coding' : q.question_type;
                    const setLabel = normalizeSetLabel(q);
                    return (
                      <div
                        key={q.id}
                        className="card"
                        style={{
                          padding: '20px 24px',
                          borderRadius: 14,
                          border: '1px solid rgba(255, 194, 0, 0.22)',
                          background: 'rgba(11, 18, 38, 0.78)',
                          boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                          <div style={{ flex: 1, minWidth: 280 }}>
                            {/* Badges Bar */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--color-text-faint)' }}>
                                #{idx}
                              </span>

                              {/* Section Badge */}
                              {q.section && (
                                <span
                                  style={{
                                    padding: '2px 8px',
                                    borderRadius: 4,
                                    fontSize: '0.7rem',
                                    fontWeight: 700,
                                    background: 'rgba(255, 194, 0, 0.14)',
                                    color: '#FDE047',
                                    border: '1px solid rgba(255, 194, 0, 0.3)',
                                  }}
                                >
                                  {q.section}
                                </span>
                              )}

                              {/* Set Badge */}
                              {setLabel && (
                                <span
                                  style={{
                                    padding: '2px 8px',
                                    borderRadius: 4,
                                    fontSize: '0.7rem',
                                    fontWeight: 800,
                                    background: 'rgba(168, 85, 247, 0.18)',
                                    color: '#E9D5FF',
                                    border: '1px solid rgba(192, 132, 252, 0.4)',
                                  }}
                                >
                                  Set {setLabel}
                                </span>
                              )}

                              {/* Question Type Badge */}
                              <span
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: 4,
                                  fontSize: '0.68rem',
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
                                  ? 'Coding'
                                  : rawType === 'essay'
                                  ? 'Essay'
                                  : rawType === 'diagram'
                                  ? 'Diagram'
                                  : rawType === 'aptitude'
                                  ? 'Aptitude'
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
                              <span style={{ fontSize: '0.74rem', color: rawType === 'essay' ? '#F9A8D4' : '#10B981', fontWeight: 800 }}>
                                {rawType === 'essay' ? 'Marks: NA (Rubric)' : `+${q.marks} Marks`}
                              </span>
                              {q.penalty !== undefined && q.penalty > 0 && rawType !== 'essay' && (
                                <span style={{ fontSize: '0.74rem', color: '#EF4444', fontWeight: 700 }}>
                                  -{q.penalty} Penalty
                                </span>
                              )}

                              {/* Topic / Exam Code */}
                              {q.topic && q.topic.toLowerCase() !== String(q.section || '').toLowerCase() && q.topic.toLowerCase() !== String(q.section || '').replace(/^\d+\s+/, '').toLowerCase() && (
                                <span style={{ fontSize: '0.74rem', color: '#CBD5E1', fontWeight: 600 }}>
                                  {q.topic}
                                </span>
                              )}
                              {q.exam_code && (
                                <span style={{ fontSize: '0.72rem', color: '#94A3B8', fontFamily: 'monospace' }}>
                                  [{q.exam_code}]
                                </span>
                              )}
                            </div>

                            {/* Question Text */}
                            <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text)', lineHeight: 1.5, marginBottom: 10, whiteSpace: 'pre-wrap' }}>
                              {q.question}
                            </div>

                            {/* Code / Pseudocode Block */}
                            {q.starter_code && q.starter_code.trim() !== '' && (
                              <pre
                                style={{
                                  margin: '0 0 12px 0',
                                  padding: '10px 14px',
                                  borderRadius: 8,
                                  background: 'rgba(2, 6, 23, 0.85)',
                                  border: '1px solid rgba(56, 189, 248, 0.25)',
                                  color: '#E2E8F0',
                                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                                  fontSize: '0.8rem',
                                  lineHeight: 1.5,
                                  overflowX: 'auto',
                                  whiteSpace: 'pre',
                                }}
                              >
                                {q.starter_code}
                              </pre>
                            )}

                            {/* Diagram Preview Thumbnail */}
                            {q.diagram_url && (
                              <div style={{ marginBottom: 12 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                  <img
                                    src={q.diagram_url}
                                    alt="Diagram preview"
                                    style={{
                                      maxHeight: 130,
                                      maxWidth: 260,
                                      objectFit: 'contain',
                                      borderRadius: 8,
                                      background: '#FFFFFF',
                                      padding: 4,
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

                            {/* Steady 2×2 Side-by-Side Options Grid */}
                            {rawType !== 'coding' && rawType !== 'essay' && (q.options || q.option_a) && (
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 8 }}>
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
                                        minWidth: 0,
                                      }}
                                    >
                                      <strong>{opt.label}.</strong>
                                      <span style={{ overflowWrap: 'anywhere' }}>{opt.val || '-'}</span>
                                      {isCorrect && <span style={{ marginLeft: 'auto', fontSize: '0.7rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}><IconCheck size={12} color='#10B981' /><span>KEY</span></span>}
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

                          {/* CRUD Actions: View, Edit, Archive */}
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
                  })}
                </div>
              ));
            })()}
          </div>

          <PaginationBar
            page={currentPage}
            pageSize={PAGE_SIZE}
            totalItems={filteredSortedQuestions.length}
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

                  <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 12 }}>
                    <div>
                      <label className="form-label">Section (e.g. 01 Reasoning Ability)</label>
                      <input
                        list="question-sections-list"
                        className="form-input"
                        placeholder="01 Reasoning Ability"
                        value={form.section}
                        onChange={(e) => setForm({ ...form, section: e.target.value })}
                      />
                      <datalist id="question-sections-list">
                        {sectionSuggestions.map((sec) => (
                          <option key={sec} value={sec} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="form-label">Question Set</label>
                      <select
                        className="form-input"
                        value={form.question_set}
                        onChange={(e) => setForm({ ...form, question_set: e.target.value })}
                      >
                        <option value="">Unassigned (All Sets)</option>
                        <option value="A">Set A</option>
                        <option value="B">Set B</option>
                        <option value="C">Set C</option>
                        <option value="D">Set D</option>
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
                      showActionFeedback(`Updated saved paper "${editingPaper.title}".`, 'success');
                      setEditingPaper(null);
                      loadSavedPapers();
                    } catch (err: any) {
                      showActionFeedback(extractErrorMessage(err, 'Could not save paper changes. Check the paper details and try again.'), 'error', 6000);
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

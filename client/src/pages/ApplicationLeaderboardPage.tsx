import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import * as XLSX from 'xlsx';
import axios from 'axios';
import { io as connectSocket, type Socket } from 'socket.io-client';
import AnimatedPage from '../components/AnimatedPage';
import AdminSidebar from '../components/layout/AdminSidebar';
import BrandLogo from '../components/BrandLogo';
import PaginationBar from '../components/ui/PaginationBar';
import { API_BASE_URL, SOCKET_URL } from '../lib/config';
import { getStaffSessionUser, hasStaffToken } from '../lib/staffSession';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from '../constants/academicCatalog';
import {
  IconTrophy,
  IconShield,
  IconRadio,
  IconRefresh,
  IconDownload,
  IconFileText,
  IconBuilding,
  IconLayers,
  IconLock,
} from '../components/icons/HumanIcons';

interface LbExamOption {
  exam_code: string;
  exam_name: string;
  college_id?: string;
  college_name?: string;
  branch?: string;
  sections?: string[];
  passout_year?: number | null;
  total_marks?: number;
  duration_minutes?: number;
  is_launched?: boolean;
}

interface LbEntry {
  rank: number;
  attempt_id?: string;
  exam_code: string;
  exam_name: string;
  hall_ticket: string;
  name: string;
  college_id?: string;
  college_name: string;
  branch: string;
  section: string;
  batch?: string;
  passout_year?: number | null;
  score: number;
  max_score: number;
  percentage: number;
  correct_count?: number;
  wrong_count?: number;
  time_taken_seconds: number;
  status: string;
}

function formatDuration(secs: number): string {
  const s = Math.max(0, Number(secs || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}

export default function ApplicationLeaderboardPage() {
  const navigate = useNavigate();
  const { examCode: paramExamCode } = useParams<{ examCode?: string }>();
  const staffUser = getStaffSessionUser('/admin/inspector');
  const role = String(staffUser.role || 'unauthenticated').toLowerCase();
  const isAuthorized =
    hasStaffToken() &&
    (role === 'super_admin' || role === 'admin' || role === 'inspector' || role === 'college_admin');

  const [exams, setExams] = useState<LbExamOption[]>([]);
  const [selectedExam, setSelectedExam] = useState<string>(
    paramExamCode ? paramExamCode.toUpperCase() : ''
  );
  const [entries, setEntries] = useState<LbEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState<'exam' | 'college' | 'section'>('exam');

  const [collegeFilter, setCollegeFilter] = useState<string>('ALL');
  const [courseFilter, setCourseFilter] = useState<string>('ALL');
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const PAGE_SIZE = 25;

  const fetchLeaderboard = useCallback(
    async (examOverride?: string) => {
      if (!isAuthorized) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        const targetCode = examOverride !== undefined ? examOverride : selectedExam;
        const staffTok =
          localStorage.getItem('inspector_token') ||
          sessionStorage.getItem('inspector_token') ||
          localStorage.getItem('admin_token') ||
          sessionStorage.getItem('admin_token') ||
          '';

        const res = await axios.get(`${API_BASE_URL}/api/live-leaderboard`, {
          params: targetCode ? { examCode: targetCode } : {},
          headers: staffTok ? { Authorization: `Bearer ${staffTok}` } : undefined,
        });

        if (res.data?.success) {
          const examList: LbExamOption[] = Array.isArray(res.data.exams) ? res.data.exams : [];
          setExams(examList);
          if (!targetCode && res.data.selected_exam?.exam_code) {
            setSelectedExam(String(res.data.selected_exam.exam_code));
          }
          const rawRows: LbEntry[] = Array.isArray(res.data.leaderboard) ? res.data.leaderboard : [];
          setEntries(rawRows);
        }
      } catch (err: any) {
        setError(err?.response?.data?.error || 'Failed to load application leaderboard.');
      } finally {
        setLoading(false);
      }
    },
    [isAuthorized, selectedExam]
  );

  useEffect(() => {
    fetchLeaderboard(paramExamCode ? paramExamCode.toUpperCase() : undefined);
  }, [isAuthorized, paramExamCode]);

  const socketRef = useRef<Socket | null>(null);
  useEffect(() => {
    if (!isAuthorized || !selectedExam) return;
    const sock = connectSocket(SOCKET_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
    });
    socketRef.current = sock;
    const roomCode = selectedExam.toUpperCase();
    sock.on('connect', () => {
      sock.emit('leaderboard:join', { examCode: roomCode });
    });
    const refreshFromLiveEvent = (evt: any) => {
      const evtCode = String(evt?.exam_id || evt?.exam_code || '').toUpperCase();
      if (!evtCode || evtCode === roomCode) {
        fetchLeaderboard(roomCode);
      }
    };
    sock.on('LEADERBOARD_SNAPSHOT', refreshFromLiveEvent);
    sock.on('telemetry:update', refreshFromLiveEvent);
    return () => {
      sock.disconnect();
      socketRef.current = null;
    };
  }, [isAuthorized, selectedExam, fetchLeaderboard]);

  const collegeOptions = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (e.college_name) set.add(e.college_name);
    });
    exams.forEach((ex) => {
      if (ex.college_name) set.add(ex.college_name);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [entries, exams]);

  const sectionChoices = useMemo(() => {
    return buildSectionChoices(
      entries.map((e) => ({ section_name: e.section })),
      branchFilter
    );
  }, [entries, branchFilter]);

  const filteredEntries = useMemo(() => {
    return entries.filter((e) => {
      if (collegeFilter !== 'ALL' && e.college_name !== collegeFilter) return false;
      if (courseFilter !== 'ALL' && inferCourseFromBranch(e.branch) !== courseFilter) return false;
      if (branchFilter !== 'ALL' && (e.branch || '').toUpperCase() !== branchFilter.toUpperCase()) return false;
      if (sectionFilter !== 'ALL') {
        const sA = (e.section || '').toUpperCase().replace(/^SECTION\s*/i, '').trim();
        const sB = sectionFilter.toUpperCase().replace(/^SECTION\s*/i, '').trim();
        if (sA !== sB && !sA.endsWith(`-${sB}`) && !sB.endsWith(`-${sA}`)) return false;
      }
      if (yearFilter !== 'ALL' && String(e.passout_year || '') !== yearFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const hay = `${e.name} ${e.hall_ticket} ${e.college_name} ${e.branch} ${e.section} ${e.exam_code}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, collegeFilter, courseFilter, branchFilter, sectionFilter, yearFilter, searchQuery]);

  const examSorted = useMemo(() => {
    return [...filteredEntries].sort(
      (a, b) =>
        String(a.exam_code || '').localeCompare(String(b.exam_code || '')) ||
        b.score - a.score ||
        a.time_taken_seconds - b.time_taken_seconds
    );
  }, [filteredEntries]);

  const collegeSorted = useMemo(() => {
    return [...filteredEntries].sort(
      (a, b) =>
        String(a.college_name || '').localeCompare(String(b.college_name || '')) ||
        b.score - a.score ||
        a.time_taken_seconds - b.time_taken_seconds
    );
  }, [filteredEntries]);

  const sectionSorted = useMemo(() => {
    return [...filteredEntries].sort(
      (a, b) =>
        String(a.college_name || '').localeCompare(String(b.college_name || '')) ||
        String(a.branch || '').localeCompare(String(b.branch || '')) ||
        String(a.section || '').localeCompare(String(b.section || ''), undefined, { numeric: true }) ||
        b.score - a.score ||
        String(a.hall_ticket || '').localeCompare(String(b.hall_ticket || ''), undefined, { numeric: true })
    );
  }, [filteredEntries]);

  const activeRows = useMemo(() => {
    if (viewMode === 'college') return collegeSorted;
    if (viewMode === 'section') return sectionSorted;
    return examSorted;
  }, [viewMode, examSorted, collegeSorted, sectionSorted]);

  const collegeGroups = useMemo(() => {
    const map = new Map<string, LbEntry[]>();
    for (const row of collegeSorted) {
      const k = row.college_name || 'Unassigned College';
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(row);
    }
    return Array.from(map.entries());
  }, [collegeSorted]);

  const sectionGroups = useMemo(() => {
    const map = new Map<string, LbEntry[]>();
    for (const row of sectionSorted) {
      const k = `${row.college_name || 'Unassigned'} — ${row.branch || 'CSE'} — Section ${row.section || 'A'}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(row);
    }
    return Array.from(map.entries());
  }, [sectionSorted]);

  useEffect(() => {
    setPage(1);
  }, [viewMode, selectedExam, collegeFilter, courseFilter, branchFilter, sectionFilter, yearFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(activeRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedRows = useMemo(
    () => activeRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [activeRows, safePage]
  );

  const buildSheetRows = (list: LbEntry[]) =>
    list.map((r, idx) => ({
      Rank: idx + 1,
      'Exam Code': r.exam_code,
      'Exam Name': r.exam_name,
      College: r.college_name,
      Department: r.branch,
      Section: r.section,
      'Roll / Hall Ticket': r.hall_ticket,
      'Candidate Name': r.name,
      'Passout Year': r.passout_year || '',
      Score: r.score,
      'Max Score': r.max_score,
      'Accuracy (%)': r.percentage,
      Correct: r.correct_count ?? '',
      Wrong: r.wrong_count ?? '',
      'Time Taken': formatDuration(r.time_taken_seconds),
      Status: r.status,
    }));

  const handleDownload = (
    mode: 'complete_exam' | 'college_wise' | 'section_wise' | 'all_structured',
    format: 'xlsx' | 'csv'
  ) => {
    const codeLabel = selectedExam || 'ALL';
    const wb = XLSX.utils.book_new();

    if (mode === 'all_structured') {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildSheetRows(examSorted)), '1_Complete_Exam_Wise');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildSheetRows(collegeSorted)), '2_College_Wise');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildSheetRows(sectionSorted)), '3_Section_Wise');
      XLSX.writeFile(wb, `LogicWhileLiRE_Leaderboard_${codeLabel}_Structured_All.xlsx`);
      return;
    }

    const targetList =
      mode === 'college_wise' ? collegeSorted : mode === 'section_wise' ? sectionSorted : examSorted;
    const sheetRows = buildSheetRows(targetList);
    const sheetName =
      mode === 'college_wise'
        ? 'College_Wise_Leaderboard'
        : mode === 'section_wise'
        ? 'Section_Wise_Leaderboard'
        : 'Complete_Exam_Leaderboard';

    const ws = XLSX.utils.json_to_sheet(sheetRows);
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    if (format === 'csv') {
      const csv = XLSX.utils.sheet_to_csv(ws);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `LogicWhileLiRE_Leaderboard_${codeLabel}_${mode}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    XLSX.writeFile(wb, `LogicWhileLiRE_Leaderboard_${codeLabel}_${mode}.xlsx`);
  };

  if (!isAuthorized) {
    return (
      <AnimatedPage>
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            background: 'radial-gradient(ellipse at 50% 0%, #0A1C68 0%, #050B22 60%, #030718 100%)',
            color: '#F8FAFC',
          }}
        >
          <div style={{ marginBottom: 22 }}>
            <BrandLogo size="md" variant="standard" showTagline={true} themeOverride="dark" />
          </div>
          <div
            style={{
              maxWidth: 520,
              width: '100%',
              background: 'rgba(10, 18, 46, 0.94)',
              border: '1.5px solid rgba(255, 180, 0, 0.45)',
              borderRadius: 16,
              padding: '32px 28px',
              textAlign: 'center',
              boxShadow: '0 24px 60px rgba(0,0,0,0.65)',
            }}
          >
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: 14,
                margin: '0 auto 14px',
                background: 'rgba(255, 180, 0, 0.14)',
                border: '1px solid rgba(255, 180, 0, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <IconLock size={26} color="#FFB400" />
            </div>
            <div
              style={{
                fontSize: '0.74rem',
                fontWeight: 800,
                letterSpacing: '0.08em',
                color: '#FFB400',
                textTransform: 'uppercase',
                marginBottom: 6,
              }}
            >
              Restricted Application Leaderboard
            </div>
            <h1 style={{ fontSize: '1.55rem', fontWeight: 800, margin: '0 0 10px', color: '#FFFFFF' }}>
              Admin &amp; Inspector Access Only
            </h1>
            <p style={{ fontSize: '0.9rem', color: '#94A3B8', lineHeight: 1.6, margin: '0 0 22px' }}>
              The application-wide leaderboard and exam/college/section-wise rank downloads are restricted exclusively to authorized Administrators and Exam Inspectors.
            </p>
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
              <Link
                to="/inspector?redirect=/leaderboard"
                style={{
                  padding: '10px 20px',
                  borderRadius: 10,
                  background: 'linear-gradient(135deg, #7C3AED 0%, #5B21B6 100%)',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: '0.88rem',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <IconRadio size={15} /> Inspector Login
              </Link>
              <Link
                to="/admin?redirect=/leaderboard"
                style={{
                  padding: '10px 20px',
                  borderRadius: 10,
                  background: 'linear-gradient(135deg, #FFB400 0%, #D97706 100%)',
                  color: '#050B22',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <IconShield size={15} /> Admin Login
              </Link>
              <Link
                to="/"
                style={{
                  padding: '10px 18px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  color: '#E2E8F0',
                  fontWeight: 600,
                  fontSize: '0.88rem',
                  textDecoration: 'none',
                }}
              >
                Back to Home
              </Link>
            </div>
          </div>
        </div>
      </AnimatedPage>
    );
  }

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="leaderboard" />

        <main className="admin-content" style={{ flex: 1, padding: '28px 36px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 22 }}>
            <div>
              <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#FFB400', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                Admin &amp; Inspector Authority Only
              </div>
              <h1 style={{ fontSize: '1.85rem', fontWeight: 800, color: '#F8FAFC', margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
                <IconTrophy size={26} color="#FFB400" /> Application Leaderboard &amp; Structured Downloads
              </h1>
              <p style={{ color: '#94A3B8', fontSize: '0.86rem', margin: '4px 0 0' }}>
                Complete exam-wise, college-wise, and section-wise rank standings with ordered multi-sheet exports.
              </p>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => navigate('/')}
                className="btn btn-secondary btn-sm"
                style={{ padding: '8px 14px', fontSize: '0.8rem' }}
              >
                Home
              </button>
              <button
                type="button"
                onClick={() => fetchLeaderboard(selectedExam)}
                className="btn btn-primary btn-sm"
                style={{ padding: '8px 14px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <IconRefresh size={14} /> Refresh Live Standings
              </button>
            </div>
          </div>

          {/* Structured Download Bar: 1. Complete Exam-Wise -> 2. College-Wise -> 3. Section-Wise */}
          <div
            style={{
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(15, 23, 42, 0.94) 100%)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              borderRadius: 12,
              padding: '14px 18px',
              marginBottom: 20,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#E2E8F0' }}>
              Structured Leaderboard Downloads ({filteredEntries.length} rows):
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                onClick={() => handleDownload('complete_exam', 'xlsx')}
                className="btn btn-sm"
                style={{ background: 'rgba(255, 180, 0, 0.16)', border: '1px solid rgba(255, 180, 0, 0.45)', color: '#FFD000', fontWeight: 700, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <IconDownload size={13} /> 1. Complete Exam-Wise (.XLSX)
              </button>
              <button
                type="button"
                onClick={() => handleDownload('college_wise', 'xlsx')}
                className="btn btn-sm"
                style={{ background: 'rgba(56, 189, 248, 0.16)', border: '1px solid rgba(56, 189, 248, 0.45)', color: '#38BDF8', fontWeight: 700, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <IconBuilding size={13} /> 2. College-Wise (.XLSX)
              </button>
              <button
                type="button"
                onClick={() => handleDownload('section_wise', 'xlsx')}
                className="btn btn-sm"
                style={{ background: 'rgba(168, 85, 247, 0.18)', border: '1px solid rgba(168, 85, 247, 0.45)', color: '#D8B4FE', fontWeight: 700, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <IconLayers size={13} /> 3. Section-Wise (.XLSX)
              </button>
              <button
                type="button"
                onClick={() => handleDownload('all_structured', 'xlsx')}
                className="btn btn-sm"
                style={{ background: 'linear-gradient(135deg, #10B981 0%, #059669 100%)', border: 'none', color: '#FFFFFF', fontWeight: 800, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <IconFileText size={13} /> All 3 Sheets Pack (.XLSX)
              </button>
              <button
                type="button"
                onClick={() =>
                  handleDownload(
                    viewMode === 'college' ? 'college_wise' : viewMode === 'section' ? 'section_wise' : 'complete_exam',
                    'csv'
                  )
                }
                className="btn btn-sm btn-ghost"
                style={{ border: '1px solid rgba(255,255,255,0.2)', color: '#CBD5E1', fontWeight: 700, fontSize: '0.78rem' }}
              >
                Export Current View (.CSV)
              </button>
            </div>
          </div>

          {/* Filter & Grouping Controls */}
          <div
            style={{
              background: 'rgba(15, 23, 42, 0.78)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 12,
              padding: '14px 18px',
              marginBottom: 20,
              display: 'flex',
              flexWrap: 'wrap',
              gap: 10,
              alignItems: 'center',
            }}
          >
            <select
              aria-label="Select Exam"
              value={selectedExam}
              onChange={(e) => {
                setSelectedExam(e.target.value);
                fetchLeaderboard(e.target.value);
              }}
              className="form-input form-input-sm"
              style={{ minWidth: 220, background: '#0B1536', border: '1px solid rgba(56,189,248,0.4)', color: '#F8FAFC' }}
            >
              {exams.map((ex) => (
                <option key={ex.exam_code} value={ex.exam_code}>
                  {ex.exam_code} — {ex.exam_name}
                </option>
              ))}
              <option value="ALL">All Exams Combined</option>
            </select>

            <select
              aria-label="Filter by College"
              value={collegeFilter}
              onChange={(e) => setCollegeFilter(e.target.value)}
              className="form-input form-input-sm"
              style={{ minWidth: 180, background: '#0B1536', color: '#F8FAFC' }}
            >
              <option value="ALL">All Colleges</option>
              {collegeOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Course"
              value={courseFilter}
              onChange={(e) => {
                setCourseFilter(e.target.value);
                setBranchFilter('ALL');
              }}
              className="form-input form-input-sm"
              style={{ background: '#0B1536', color: '#FDE68A' }}
            >
              <option value="ALL">All Courses</option>
              {COURSE_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Branch"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="form-input form-input-sm"
              style={{ background: '#0B1536', color: '#F8FAFC' }}
            >
              <option value="ALL">All Departments</option>
              {getBranchesForCourse(courseFilter).map((b) => (
                <option key={b.code} value={b.code}>
                  {b.code}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Section"
              value={sectionFilter}
              onChange={(e) => setSectionFilter(e.target.value)}
              className="form-input form-input-sm"
              style={{ background: '#0B1536', color: '#D8B4FE' }}
            >
              <option value="ALL">All Sections</option>
              {sectionChoices.map((sec) => (
                <option key={sec} value={sec}>
                  {sec.length === 1 ? `Section ${sec}` : sec}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Passout Year"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="form-input form-input-sm"
              style={{ background: '#0B1536', color: '#BAE6FD' }}
            >
              <option value="ALL">All Years</option>
              {[2025, 2026, 2027, 2028, 2029, 2030].map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>

            <input
              type="text"
              placeholder="Search Name, Roll, College..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="form-input form-input-sm"
              style={{ flex: '1 1 180px', background: '#0B1536', color: '#F8FAFC' }}
            />
          </div>

          {/* Grouping Mode Switcher */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 18, flexWrap: 'wrap' }}>
            {[
              { id: 'exam' as const, label: '1. Complete Exam-Wise View' },
              { id: 'college' as const, label: `2. College-Wise View (${collegeGroups.length})` },
              { id: 'section' as const, label: `3. Section-Wise View (${sectionGroups.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewMode(tab.id)}
                className="btn btn-sm"
                style={{
                  padding: '8px 16px',
                  borderRadius: 8,
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  background: viewMode === tab.id ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.04)',
                  border: viewMode === tab.id ? '1.5px solid #38BDF8' : '1px solid rgba(255,255,255,0.1)',
                  color: viewMode === tab.id ? '#38BDF8' : '#94A3B8',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {error && <div className="alert alert-error" style={{ marginBottom: 16 }}>{error}</div>}

          {loading ? (
            <div style={{ padding: 48, textAlign: 'center', color: '#94A3B8' }}>
              Loading application leaderboard standings...
            </div>
          ) : activeRows.length === 0 ? (
            <div className="card" style={{ padding: 48, textAlign: 'center', color: '#94A3B8', background: 'rgba(15,23,42,0.7)' }}>
              No leaderboard submissions match the selected filters.
            </div>
          ) : (
            <>
              {viewMode === 'college' && collegeGroups.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 18 }}>
                  {collegeGroups.map(([colName, list]) => {
                    const avg = Math.round(list.reduce((s, r) => s + r.percentage, 0) / list.length);
                    return (
                      <div key={colName} style={{ padding: '12px 16px', borderRadius: 10, background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(56,189,248,0.28)' }}>
                        <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#F8FAFC' }}>{colName}</div>
                        <div style={{ fontSize: '0.76rem', color: '#94A3B8', marginTop: 4 }}>
                          {list.length} candidate(s) · Avg {avg}% · Top: <strong style={{ color: '#FFB400' }}>{list[0]?.score}/{list[0]?.max_score}</strong>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {viewMode === 'section' && sectionGroups.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, marginBottom: 18 }}>
                  {sectionGroups.map(([secLabel, list]) => {
                    const avg = Math.round(list.reduce((s, r) => s + r.percentage, 0) / list.length);
                    return (
                      <div key={secLabel} style={{ padding: '12px 16px', borderRadius: 10, background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(168,85,247,0.32)' }}>
                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#E9D5FF' }}>{secLabel}</div>
                        <div style={{ fontSize: '0.76rem', color: '#94A3B8', marginTop: 4 }}>
                          {list.length} candidate(s) · Avg {avg}% · Top: <strong style={{ color: '#34D399' }}>{list[0]?.name} ({list[0]?.score})</strong>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div style={{ overflowX: 'auto', background: 'rgba(15, 23, 42, 0.78)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)' }}>
                <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.08)', color: '#94A3B8', fontSize: '0.74rem', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 14px', textAlign: 'left' }}>Rank</th>
                      <th style={{ padding: '12px 14px', textAlign: 'left' }}>Candidate &amp; Roll No</th>
                      <th style={{ padding: '12px 14px', textAlign: 'left' }}>College</th>
                      <th style={{ padding: '12px 14px', textAlign: 'left' }}>Dept / Section</th>
                      <th style={{ padding: '12px 14px', textAlign: 'left' }}>Exam</th>
                      <th style={{ padding: '12px 14px', textAlign: 'right' }}>Score</th>
                      <th style={{ padding: '12px 14px', textAlign: 'right' }}>Accuracy</th>
                      <th style={{ padding: '12px 14px', textAlign: 'right' }}>Time</th>
                      <th style={{ padding: '12px 14px', textAlign: 'right' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedRows.map((row, idx) => {
                      const displayRank = (safePage - 1) * PAGE_SIZE + idx + 1;
                      return (
                        <tr key={`${row.exam_code}-${row.hall_ticket}-${idx}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                          <td style={{ padding: '11px 14px', fontWeight: 800, color: displayRank <= 3 ? '#FFB400' : '#E2E8F0' }}>
                            #{displayRank}
                          </td>
                          <td style={{ padding: '11px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#F8FAFC' }}>{row.name}</div>
                            <div style={{ fontFamily: 'monospace', fontSize: '0.76rem', color: '#38BDF8' }}>{row.hall_ticket}</div>
                          </td>
                          <td style={{ padding: '11px 14px', color: '#CBD5E1' }}>{row.college_name}</td>
                          <td style={{ padding: '11px 14px' }}>
                            <span style={{ color: '#FDE68A', fontWeight: 700 }}>{row.branch}</span>
                            <span style={{ color: '#94A3B8' }}> · Sec </span>
                            <span style={{ color: '#D8B4FE', fontWeight: 700 }}>{row.section}</span>
                          </td>
                          <td style={{ padding: '11px 14px', fontFamily: 'monospace', color: '#93C5FD', fontSize: '0.78rem' }}>{row.exam_code}</td>
                          <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#FFFFFF' }}>
                            {row.score}{row.max_score > 0 ? ` / ${row.max_score}` : ''}
                          </td>
                          <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 700, color: '#34D399' }}>
                            {row.percentage}%
                          </td>
                          <td style={{ padding: '11px 14px', textAlign: 'right', fontFamily: 'monospace', color: '#CBD5E1' }}>
                            {formatDuration(row.time_taken_seconds)}
                          </td>
                          <td style={{ padding: '11px 14px', textAlign: 'right' }}>
                            <span
                              style={{
                                fontSize: '0.72rem',
                                padding: '2px 8px',
                                borderRadius: 999,
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                background: row.status === 'in_progress' ? 'rgba(56,189,248,0.16)' : 'rgba(16,185,129,0.16)',
                                color: row.status === 'in_progress' ? '#38BDF8' : '#34D399',
                              }}
                            >
                              {row.status === 'in_progress' ? 'Writing' : 'Submitted'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <PaginationBar
                page={safePage}
                pageSize={PAGE_SIZE}
                totalItems={activeRows.length}
                onPageChange={setPage}
                itemLabel="entries"
              />
            </>
          )}
        </main>
      </div>
    </AnimatedPage>
  );
}

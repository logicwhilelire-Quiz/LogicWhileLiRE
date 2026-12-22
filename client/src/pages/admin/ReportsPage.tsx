import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { listExams, getExcelReportUrl, getPdfReportUrl } from '../../lib/api';
import { API_BASE_URL } from '../../lib/config';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from '../../constants/academicCatalog';
import AdminSidebar from '../../components/layout/AdminSidebar';
import AnimatedPage from '../../components/AnimatedPage';
import {
  IconClipboard,
  IconBook,
  IconSettings,
  IconBuilding,
  IconChart,
  IconFileText,
  IconTrophy,
  IconCheck,
  IconShare,
  IconShield,
  IconAnalytics,
} from '../../components/icons/HumanIcons';


interface ExamItem {
  id: string;
  title: string;
  exam_code?: string;
  college_name?: string;
  branch?: string | null;
  passout_year?: number | null;
  sections?: string[];
  total_questions?: number;
  duration_minutes?: number;
  is_published?: boolean;
}

export default function ReportsPage() {
  const navigate = useNavigate();
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [loading, setLoading] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [courseFilter, setCourseFilter] = useState('ALL');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [sectionFilter, setSectionFilter] = useState('ALL');
  const [downloadingFormat, setDownloadingFormat] = useState<'excel' | 'pdf' | null>(null);
  const [liveSummary, setLiveSummary] = useState<{
    exam_name: string;
    total_attempts: number;
    completed: number;
    terminated: number;
    avg_score: string;
    avg_percent: string;
  } | null>(null);
  const [livePreviewRows, setLivePreviewRows] = useState<Array<{
    rank: number | null;
    hall_ticket: string;
    name: string;
    score: number;
    max_score: number;
    percentage: number;
    violations: number;
    status: string;
  }>>([]);

  useEffect(() => {
    const token = localStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
    Promise.all([
      listExams().catch(() => ({ data: { exams: [] } })),
      axios.get(`${API_BASE_URL}/api/admin/exam-codes`, {
        withCredentials: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }).catch(() => ({ data: { exam_codes: [] } })),
    ])
      .then(([r, ecRes]) => {
        const legacyExams: ExamItem[] = r.data?.exams || [];
        const codeRows: any[] = ecRes.data?.exam_codes || [];
        const byCode = new Map<string, any>();
        for (const ec of codeRows) {
          if (ec.exam_code) byCode.set(String(ec.exam_code).toUpperCase(), ec);
        }

        const merged = legacyExams.map((ex) => {
          const ec = ex.exam_code ? byCode.get(ex.exam_code.toUpperCase()) : undefined;
          const secs = ec
            ? (Array.isArray(ec.section_ids) && ec.section_ids.length > 0 ? ec.section_ids : ec.section_id ? [ec.section_id] : [])
            : [];
          return {
            ...ex,
            college_name: ec?.college?.college_name || undefined,
            branch: (ex as any).branch || ec?.branch || null,
            passout_year: (ex as any).passout_year || ec?.passout_year || null,
            sections: secs,
          };
        });

        for (const ec of codeRows) {
          if (!merged.some((m) => m.exam_code?.toUpperCase() === String(ec.exam_code || '').toUpperCase())) {
            const secs = Array.isArray(ec.section_ids) && ec.section_ids.length > 0 ? ec.section_ids : ec.section_id ? [ec.section_id] : [];
            merged.push({
              id: String(ec.id),
              title: ec.exam_name || ec.subject || ec.exam_code,
              exam_code: ec.exam_code,
              college_name: ec.college?.college_name || undefined,
              branch: ec.branch || null,
              passout_year: ec.passout_year || null,
              sections: secs,
              total_questions: ec.total_questions,
              duration_minutes: ec.duration_minutes,
            });
          }
        }

        setExams(merged);
        if (merged.length > 0) {
          setSelectedExamId(merged[0].id);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const selectedExam = exams.find((e) => e.id === selectedExamId);

  useEffect(() => {
    if (!selectedExamId) {
      setLiveSummary(null);
      setLivePreviewRows([]);
      return;
    }
    const targetIdOrCode = selectedExam?.exam_code || selectedExamId;
    const token = localStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
    let active = true;
    axios.get(`${API_BASE_URL}/api/admin/exam-codes/${encodeURIComponent(targetIdOrCode)}/report`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      timeout: 12000,
    }).then((res) => {
      if (!active || !res.data?.success) return;
      setLiveSummary(res.data.summary || null);
      setLivePreviewRows(Array.isArray(res.data.attempts) ? res.data.attempts.slice(0, 12) : []);
    }).catch(() => {
      if (active) {
        setLiveSummary(null);
        setLivePreviewRows([]);
      }
    });
    return () => { active = false; };
  }, [selectedExamId, selectedExam?.exam_code]);

  const handleDownloadReport = async (format: 'excel' | 'pdf') => {
    if (!selectedExamId || downloadingFormat) return;
    const targetKey = selectedExam?.exam_code || selectedExamId;
    const url = format === 'excel' ? getExcelReportUrl(targetKey) : getPdfReportUrl(targetKey);
    const token = localStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
    setDownloadingFormat(format);
    showToast(format === 'excel' ? 'Generating Excel Ledger (.xlsx)...' : 'Compiling Certified PDF Dossier...');
    try {
      const res = await axios.get(url, {
        responseType: 'blob',
        withCredentials: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        timeout: 30000,
      });
      const blob = new Blob([res.data], {
        type: format === 'excel'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/pdf',
      });
      const dlUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      const safeName = String(selectedExam?.exam_code || selectedExam?.title || 'exam').replace(/[^a-zA-Z0-9_-]/g, '_');
      a.download = `LogicWhileLiRE_${safeName}_report.${format === 'excel' ? 'xlsx' : 'pdf'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(dlUrl);
      showToast(format === 'excel' ? 'Excel report downloaded successfully.' : 'PDF report downloaded successfully.');
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || 'Report download failed. Please check your login and retry.';
      showToast(msg);
    } finally {
      setDownloadingFormat(null);
    }
  };

  const filteredExams = exams.filter((e) => {
    if (courseFilter !== 'ALL' && inferCourseFromBranch(e.branch) !== courseFilter) return false;
    if (branchFilter !== 'ALL' && (e.branch || '').toUpperCase() !== branchFilter.toUpperCase()) return false;
    if (sectionFilter !== 'ALL' && Array.isArray(e.sections) && e.sections.length > 0) {
      const target = sectionFilter.toUpperCase().replace(/^SECTION\s*/i, '');
      const hasSec = e.sections.some((s) => s.toUpperCase().replace(/^SECTION\s*/i, '') === target);
      if (!hasSec) return false;
    }
    return (
      e.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (e.exam_code && e.exam_code.toLowerCase().includes(searchTerm.toLowerCase()))
    );
  });

  const handleCopyLink = (url: string, type: string) => {
    navigator.clipboard.writeText(url);
    showToast(`${type} link copied to clipboard.`);
  };

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="results" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, marginBottom: 28 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: '#EAA812', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                LogicWhile LiRE Institutional Intelligence
              </div>
              <h1 style={{ fontSize: '2rem', fontWeight: 800, color: 'var(--color-text, #FFFFFF)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Executive Reports &amp; Exports
              </h1>
              <p style={{ color: 'var(--color-text-muted, #94A3B8)', fontSize: '0.9rem', margin: '6px 0 0' }}>
                Generate certified Excel workbooks, print-ready PDF grade sheets, and live leaderboard feeds for institutional assessment.
              </p>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={() => navigate('/admin/questions')}
                className="btn btn-secondary"
                style={{ padding: '9px 16px', fontWeight: 700, borderRadius: 8, fontSize: '0.84rem' }}
              >
                Question Bank
              </button>
              <button
                onClick={() => navigate('/admin/exams')}
                className="btn btn-primary"
                style={{
                  padding: '9px 18px',
                  fontWeight: 700,
                  borderRadius: 8,
                  fontSize: '0.84rem',
                  background: 'linear-gradient(135deg, #EAA812 0%, #D97706 100%)',
                  color: '#002147',
                  border: 'none',
                }}
              >
                Exam Management
              </button>
            </div>
          </div>

          {/* Toast Notification */}
          {toastMessage && (
            <div
              className="animate-slide-up"
              style={{
                position: 'fixed',
                bottom: 30,
                right: 30,
                zIndex: 9999,
                background: '#0F172A',
                border: '1.5px solid #10B981',
                borderRadius: 10,
                padding: '12px 20px',
                color: '#34D399',
                fontWeight: 700,
                fontSize: '0.88rem',
                boxShadow: '0 10px 30px rgba(0, 0, 0, 0.5), 0 0 15px rgba(16, 185, 129, 0.25)',
              }}
            >
              {toastMessage}
            </div>
          )}

          {/* Exam Selector Strip */}
          <div
            style={{
              background: 'rgba(15, 23, 42, 0.65)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: 14,
              padding: '18px 24px',
              marginBottom: 28,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flex: '1 1 320px' }}>
              <IconBuilding size={22} color="#38BDF8" />
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 800, color: '#38BDF8', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 4 }}>
                  Active Examination Assessment
                </label>
                <select
                  id="reports-exam-select"
                  className="form-input"
                  value={selectedExamId}
                  onChange={(e) => setSelectedExamId(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 14px',
                    borderRadius: 8,
                    background: '#090E1D',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    color: '#F8FAFC',
                    fontSize: '0.9rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {exams.length === 0 ? (
                    <option value="">No examinations created yet</option>
                  ) : (
                    filteredExams.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.title} {e.exam_code ? `(${e.exam_code})` : ''}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <select
                aria-label="Filter report exams by course"
                value={courseFilter}
                onChange={(e) => { setCourseFilter(e.target.value); setBranchFilter('ALL'); }}
                style={{ padding: '9px 12px', borderRadius: 8, background: '#090E1D', border: '1px solid rgba(234, 168, 18, 0.35)', color: '#FDE68A', fontSize: '0.84rem', fontWeight: 700 }}
              >
                <option value="ALL">All Courses</option>
                {COURSE_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
              <select
                aria-label="Filter report exams by branch"
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                style={{ padding: '9px 12px', borderRadius: 8, background: '#090E1D', border: '1px solid rgba(255,255,255,0.14)', color: '#F8FAFC', fontSize: '0.84rem' }}
              >
                <option value="ALL">All Branches</option>
                {getBranchesForCourse(courseFilter).map((b) => <option key={b.code} value={b.code}>{b.code}</option>)}
              </select>
              <select
                aria-label="Filter report exams by section"
                value={sectionFilter}
                onChange={(e) => setSectionFilter(e.target.value)}
                style={{ padding: '9px 12px', borderRadius: 8, background: '#090E1D', border: '1px solid rgba(168,85,247,0.35)', color: '#E9D5FF', fontSize: '0.84rem', fontWeight: 700 }}
              >
                <option value="ALL">All Sections</option>
                {buildSectionChoices((selectedExam?.sections || []).map((s) => ({ section_name: s })), branchFilter !== 'ALL' ? branchFilter : selectedExam?.branch).map((sec) => (
                  <option key={sec} value={sec}>{sec.length === 1 ? `Section ${sec}` : sec}</option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Filter exam title or code..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{
                  padding: '9px 14px',
                  borderRadius: 8,
                  background: '#090E1D',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color: '#F8FAFC',
                  fontSize: '0.84rem',
                  width: 200,
                }}
              />
              <span style={{ fontSize: '0.78rem', color: '#94A3B8', fontVariantNumeric: 'tabular-nums' }}>
                Showing <strong style={{ color: '#E2E8F0' }}>{filteredExams.length}</strong> of <strong style={{ color: '#E2E8F0' }}>{exams.length}</strong> exams
              </span>
              {(searchTerm || courseFilter !== 'ALL' || branchFilter !== 'ALL' || sectionFilter !== 'ALL') && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => { setSearchTerm(''); setCourseFilter('ALL'); setBranchFilter('ALL'); setSectionFilter('ALL'); }}
                  style={{ fontSize: '0.78rem', border: '1px solid rgba(255,255,255,0.14)' }}
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {selectedExam && (
            <>
              {/* Executive Summary Metrics Strip */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: 16,
                  marginBottom: 32,
                }}
              >
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.6)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 12,
                    padding: '16px 20px',
                    borderTop: '3px solid #EAA812',
                  }}
                >
                  <div style={{ fontSize: '0.72rem', color: '#94A3B8', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Exam Designation
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#FFFFFF', marginTop: 4 }}>
                    {selectedExam.exam_code || '—'}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#EAA812', marginTop: 2, fontWeight: 600 }}>
                    {selectedExam.branch ? `${inferCourseFromBranch(selectedExam.branch)} • ${selectedExam.branch}` : 'Official LIRE Code'}
                    {selectedExam.sections && selectedExam.sections.length > 0 ? ` • Sec ${selectedExam.sections.join(', ')}` : ''}
                  </div>
                </div>

                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.6)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 12,
                    padding: '16px 20px',
                    borderTop: '3px solid #10B981',
                  }}
                >
                  <div style={{ fontSize: '0.72rem', color: '#94A3B8', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Telemetry Mode
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#10B981', marginTop: 4 }}>
                    Server Authoritative
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#34D399', marginTop: 2, fontWeight: 600 }}>
                    Synchronized Anti-Cheat Mesh
                  </div>
                </div>

                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.6)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 12,
                    padding: '16px 20px',
                    borderTop: '3px solid #0284c7',
                  }}
                >
                  <div style={{ fontSize: '0.72rem', color: '#94A3B8', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Export Standard
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#38BDF8', marginTop: 4 }}>
                    AICTE / NAAC Format
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#93C5FD', marginTop: 2, fontWeight: 600 }}>
                    Dual-Sheet Accreditation Ready
                  </div>
                </div>

                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.6)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 12,
                    padding: '16px 20px',
                    borderTop: '3px solid #8B5CF6',
                  }}
                >
                  <div style={{ fontSize: '0.72rem', color: '#94A3B8', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Integrity Verification
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#C084FC', marginTop: 4 }}>
                    Audit Ledger Active
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#DDD6FE', marginTop: 2, fontWeight: 600 }}>
                    Full Tab &amp; Hardware Logs
                  </div>
                </div>
              </div>

              {/* 3 Executive Export Workbenches */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                  gap: 24,
                  marginBottom: 32,
                }}
              >
                {/* 1. Official Excel Master Ledger */}
                <div
                  className="card animate-slide-up"
                  style={{
                    background: 'linear-gradient(145deg, rgba(15, 23, 42, 0.95), rgba(6, 12, 30, 0.92))',
                    border: '1.5px solid rgba(16, 185, 129, 0.35)',
                    borderRadius: 16,
                    padding: '28px 24px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.4)',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                      <IconChart size={32} color="#10B981" />
                      <span
                        style={{
                          background: 'rgba(16, 185, 129, 0.15)',
                          border: '1px solid rgba(16, 185, 129, 0.4)',
                          color: '#34D399',
                          fontSize: '0.7rem',
                          fontWeight: 800,
                          padding: '4px 10px',
                          borderRadius: 20,
                          textTransform: 'uppercase',
                        }}
                      >
                        Institutional Ledger (.xlsx)
                      </span>
                    </div>

                    <h3 style={{ fontSize: '1.3rem', fontWeight: 800, color: '#FFFFFF', margin: '0 0 10px' }}>
                      Master Excel Assessment Ledger
                    </h3>
                    <p style={{ color: '#94A3B8', fontSize: '0.84rem', lineHeight: 1.6, margin: '0 0 16px' }}>
                      Certified multi-sheet workbook containing comprehensive participant results, rank ordering, section-wise score distribution, and synchronous anti-cheat violations log.
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#10B981" />
                        <span><strong>Sheet 1: Ranked Performance</strong> (Rank, Name, Hall Ticket, Score, Max, Graded At)</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#10B981" />
                        <span><strong>Sheet 2: Violations &amp; Telemetry</strong> (Session ID, Incident Type, Exact Timestamp, Notes)</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#10B981" />
                        <span><strong>Compliance:</strong> Faculty privacy PII masking enabled automatically</span>
                      </div>
                    </div>
                  </div>

                  <div>
                    <button
                      id="download-excel-btn"
                      type="button"
                      disabled={downloadingFormat !== null}
                      onClick={() => handleDownloadReport('excel')}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        background: 'linear-gradient(135deg, #10B981 0%, #059669 100%)',
                        color: '#FFFFFF',
                        fontWeight: 800,
                        fontSize: '0.88rem',
                        padding: '12px 20px',
                        borderRadius: 10,
                        border: 'none',
                        cursor: downloadingFormat ? 'wait' : 'pointer',
                        opacity: downloadingFormat === 'excel' ? 0.8 : 1,
                        boxShadow: '0 4px 20px rgba(16, 185, 129, 0.4)',
                        transition: 'all 0.2s ease',
                      }}
                    >
                      <span>⬇️</span>
                      <span>{downloadingFormat === 'excel' ? 'Generating Excel (.xlsx)...' : 'Download Excel Workbook (.xlsx)'}</span>
                    </button>
                  </div>
                </div>

                {/* 2. Executive PDF Dossier */}
                <div
                  className="card animate-slide-up"
                  style={{
                    background: 'linear-gradient(145deg, rgba(15, 23, 42, 0.95), rgba(6, 12, 30, 0.92))',
                    border: '1.5px solid rgba(2, 132, 199, 0.35)',
                    borderRadius: 16,
                    padding: '28px 24px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.4)',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                      <IconFileText size={32} color="#0284c7" />
                      <span
                        style={{
                          background: 'rgba(2, 132, 199, 0.15)',
                          border: '1px solid rgba(2, 132, 199, 0.4)',
                          color: '#38BDF8',
                          fontSize: '0.7rem',
                          fontWeight: 800,
                          padding: '4px 10px',
                          borderRadius: 20,
                          textTransform: 'uppercase',
                        }}
                      >
                        Archival Dossier (.pdf)
                      </span>
                    </div>

                    <h3 style={{ fontSize: '1.3rem', fontWeight: 800, color: '#FFFFFF', margin: '0 0 10px' }}>
                      Certified PDF Grade Sheet
                    </h3>
                    <p style={{ color: '#94A3B8', fontSize: '0.84rem', lineHeight: 1.6, margin: '0 0 16px' }}>
                      Formal printable document formatted for departmental records, board evaluations, and candidate certification with official LogicWhile seals.
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#0284c7" />
                        <span><strong>Official Seal &amp; Header:</strong> LogicWhile LiRE certified banner</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#0284c7" />
                        <span><strong>Ranked Merit Roster:</strong> Individual student scores, accuracy, and honors</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#0284c7" />
                        <span><strong>Sign-off Section:</strong> Dedicated Inspector &amp; Chief Examiner signatures</span>
                      </div>
                    </div>
                  </div>

                  <div>
                    <button
                      id="download-pdf-btn"
                      type="button"
                      disabled={downloadingFormat !== null}
                      onClick={() => handleDownloadReport('pdf')}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        background: 'linear-gradient(135deg, #0284c7 0%, #1d4ed8 100%)',
                        color: '#FFFFFF',
                        fontWeight: 800,
                        fontSize: '0.88rem',
                        padding: '12px 20px',
                        borderRadius: 10,
                        border: 'none',
                        cursor: downloadingFormat ? 'wait' : 'pointer',
                        opacity: downloadingFormat === 'pdf' ? 0.8 : 1,
                        boxShadow: '0 4px 20px rgba(2, 132, 199, 0.4)',
                        transition: 'all 0.2s ease',
                      }}
                    >
                      <span>⬇️</span>
                      <span>{downloadingFormat === 'pdf' ? 'Compiling PDF Dossier...' : 'Download Certified PDF Dossier'}</span>
                    </button>
                  </div>
                </div>

                {/* 3. Live Synchronous Leaderboard */}
                <div
                  className="card animate-slide-up"
                  style={{
                    background: 'linear-gradient(145deg, rgba(15, 23, 42, 0.95), rgba(6, 12, 30, 0.92))',
                    border: '1.5px solid rgba(234, 168, 18, 0.35)',
                    borderRadius: 16,
                    padding: '28px 24px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.4)',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                      <IconTrophy size={32} color="#EAA812" />
                      <span
                        style={{
                          background: 'rgba(234, 168, 18, 0.15)',
                          border: '1px solid rgba(234, 168, 18, 0.4)',
                          color: '#EAA812',
                          fontSize: '0.7rem',
                          fontWeight: 800,
                          padding: '4px 10px',
                          borderRadius: 20,
                          textTransform: 'uppercase',
                        }}
                      >
                        Real-Time Telemetry
                      </span>
                    </div>

                    <h3 style={{ fontSize: '1.3rem', fontWeight: 800, color: '#FFFFFF', margin: '0 0 10px' }}>
                      Synchronous Live Leaderboard
                    </h3>
                    <p style={{ color: '#94A3B8', fontSize: '0.84rem', lineHeight: 1.6, margin: '0 0 16px' }}>
                      Interactive, real-time board powered by live websocket channels. Restricted to Admin and Inspector logins.
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#EAA812" />
                        <span><strong>Zero Latency:</strong> Real-time rank animations on each submission</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#EAA812" />
                        <span><strong>Projection Mode:</strong> High-contrast stage view for auditoriums</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: '#CBD5E1' }}>
                        <IconCheck size={14} color="#EAA812" />
                        <span><strong>Direct Sharing:</strong> Public URL accessible without admin credentials</span>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 10 }}>
                    <button
                      id="open-leaderboard-btn"
                      onClick={() => window.open(`/leaderboard/${selectedExamId}`, '_blank')}
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        background: 'linear-gradient(135deg, #EAA812 0%, #D97706 100%)',
                        color: '#002147',
                        fontWeight: 800,
                        fontSize: '0.88rem',
                        padding: '12px 14px',
                        borderRadius: 10,
                        border: 'none',
                        cursor: 'pointer',
                        boxShadow: '0 4px 20px rgba(234, 168, 18, 0.4)',
                        transition: 'all 0.2s ease',
                      }}
                    >
                      <IconShare size={14} />
                      <span>Launch Board</span>
                    </button>
                    <button
                      onClick={() => handleCopyLink(`${window.location.origin}/leaderboard/${selectedExamId}`, 'Leaderboard')}
                      title="Copy Public Leaderboard Link"
                      style={{
                        background: 'rgba(255, 255, 255, 0.08)',
                        border: '1px solid rgba(255, 255, 255, 0.15)',
                        color: '#F8FAFC',
                        borderRadius: 10,
                        padding: '12px 16px',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: '0.84rem',
                      }}
                    >
                      Copy Link
                    </button>
                  </div>
                </div>
              </div>

              {/* Instant Admin Exam Summary Preview */}
              {liveSummary && (
                <div style={{ marginBottom: 24, background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(56,189,248,0.28)', borderRadius: 14, padding: '18px 20px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                    <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, color: '#F8FAFC' }}>
                      Instant Live Summary — {liveSummary.exam_name}
                    </h4>
                    <div style={{ display: 'flex', gap: 12, fontSize: '0.78rem', color: '#CBD5E1', flexWrap: 'wrap' }}>
                      <span>Total: <strong>{liveSummary.total_attempts}</strong></span>
                      <span>Completed: <strong style={{ color: '#34D399' }}>{liveSummary.completed}</strong></span>
                      <span>Terminated: <strong style={{ color: '#F87171' }}>{liveSummary.terminated}</strong></span>
                      <span>Avg Score: <strong style={{ color: '#FBBF24' }}>{liveSummary.avg_score} ({liveSummary.avg_percent}%)</strong></span>
                    </div>
                  </div>
                  {livePreviewRows.length > 0 && (
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                        <thead>
                          <tr style={{ color: '#94A3B8', textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                            <th style={{ padding: '6px 8px' }}>Rank</th>
                            <th style={{ padding: '6px 8px' }}>Hall Ticket</th>
                            <th style={{ padding: '6px 8px' }}>Name</th>
                            <th style={{ padding: '6px 8px' }}>Score</th>
                            <th style={{ padding: '6px 8px' }}>Violations</th>
                            <th style={{ padding: '6px 8px' }}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {livePreviewRows.map((row, idx) => (
                            <tr key={`${row.hall_ticket}-${idx}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', color: '#E2E8F0' }}>
                              <td style={{ padding: '6px 8px', fontWeight: 800, color: '#FFB400' }}>{row.rank ? `#${row.rank}` : 'DQ'}</td>
                              <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>{row.hall_ticket}</td>
                              <td style={{ padding: '6px 8px' }}>{row.name}</td>
                              <td style={{ padding: '6px 8px' }}>{row.score}/{row.max_score} ({row.percentage}%)</td>
                              <td style={{ padding: '6px 8px', color: row.violations > 0 ? '#F87171' : '#34D399' }}>{row.violations}</td>
                              <td style={{ padding: '6px 8px', textTransform: 'uppercase', fontSize: '0.7rem' }}>{row.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Active Assistance & Protocol Bar */}
              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.5)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 12,
                  padding: '18px 24px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 16,
                }}
              >
                <IconShield size={24} color="#38BDF8" />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#38BDF8', letterSpacing: '0.02em' }}>
                    Institutional Compliance &amp; Audit Trail Guarantee
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginTop: 3, lineHeight: 1.5 }}>
                    All exported results and proctoring telemetry are cryptographically indexed under the Super Admin authoritative ledger. Excel and PDF files maintain unalterable graded timestamps, preventing retroactive grade tampering and guaranteeing full NIRF/AICTE examination accreditation integrity.
                  </div>
                </div>
              </div>
            </>
          )}

          {!selectedExam && !loading && (
            <div className="card text-center" style={{ padding: 60, maxWidth: 540, margin: '40px auto' }}>
              <div style={{ display: 'inline-flex', padding: 16, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)', marginBottom: 16 }}><IconAnalytics size={40} color="#38BDF8" /></div>
              <h2 style={{ fontSize: '1.3rem', fontWeight: 800, marginBottom: 8, color: '#FFF' }}>
                Select an Assessment to Begin
              </h2>
              <p style={{ color: '#94A3B8', fontSize: '0.88rem', lineHeight: 1.6 }}>
                Choose an examination from the top selector to access certified multi-sheet Excel records, high-resolution PDF dossiers, and synchronous live leaderboard feeds.
              </p>
            </div>
          )}
        </main>
      </div>
    </AnimatedPage>
  );
}

import { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { validateAndPreviewQuestions, confirmImportQuestions, listExams } from '../../lib/api';
import { API_BASE_URL } from '../../lib/config';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
} from '../../constants/academicCatalog';
import AdminSidebar from '../../components/layout/AdminSidebar';
import AnimatedPage from '../../components/AnimatedPage';
import {
  IconDownload,
  IconCheck,
  IconAlert,
  IconClipboard,
  IconChart,
  IconFileText,
  IconSearch,
  IconCross,
  IconEdit,
  IconTrash,
  IconEye,
  IconCode,
} from '../../components/icons/HumanIcons';
import StudentPreviewModal from '../../components/exam/StudentPreviewModal';
import ExamQuestionCard from '../../components/exam/ExamQuestionCard';
import ExamCodeEditor from '../../components/exam/ExamCodeEditor';


interface PreviewItem {
  row_number: number;
  valid: boolean;
  type?: 'MCQ' | 'Coding' | 'Aptitude' | 'Diagram' | string;
  college?: string;
  department?: string;
  year?: string;
  section?: string;
  category?: string;
  topic?: string;
  question: string;
  option_a?: string;
  option_b?: string;
  option_c?: string;
  option_d?: string;
  correct_answer: string;
  marks: number;
  penalty: number;
  difficulty?: string;
  diagram_url?: string;
  test_cases?: string;
  starter_code?: string;
  explanation?: string;
  tags?: string;
  duplicate?: boolean;
  duplicate_of_row?: number | null;
  keep_duplicate?: boolean;
  errors: string[];
  warnings?: string[];
}

const SELECT_DARK_STYLE: React.CSSProperties = {
  backgroundColor: '#0B1536',
  color: '#F8FAFC',
  colorScheme: 'dark',
  border: '1px solid rgba(56, 189, 248, 0.35)',
};

function preservePreviewText(raw: unknown): string {
  const norm = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!norm.trim()) return '';
  return norm.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
}

function revalidatePreviewRows(items: PreviewItem[]) {
  const seen = new Map<string, number>();
  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;

  const updated = items.map((item) => {
    const errors: string[] = [];
    const qPreserved = preservePreviewText(item.question || '');
    const qText = qPreserved.trim();
    const rawType = String(item.type || 'MCQ').trim();
    const tLower = rawType.toLowerCase();
    const cType =
      tLower === 'coding' || tLower === 'code'
        ? 'Coding'
        : tLower === 'diagram'
        ? 'Diagram'
        : tLower === 'aptitude'
        ? 'Aptitude'
        : tLower === 'pseudocode' || tLower === 'pseudo_code'
        ? 'Pseudocode'
        : tLower === 'essay' || tLower === 'writing' || tLower === 'subjective'
        ? 'Essay'
        : 'MCQ';

    let duplicate = false;
    let duplicateOfRow: number | null = null;
    if (!qText) {
      errors.push('Question text is required');
    } else if (!item.keep_duplicate) {
      const secKey = String(item.section || 'General').toLowerCase().replace(/\s+/g, ' ').trim();
      const optSig = [item.option_a, item.option_b, item.option_c, item.option_d].map((o) => String(o || '').toLowerCase().trim()).join('|');
      const key = `${secKey}||${qText.toLowerCase().replace(/\s+/g, ' ').trim()}||${optSig}`;
      if (seen.has(key)) {
        duplicate = true;
        duplicateOfRow = seen.get(key) || null;
        duplicateCount++;
        errors.push(`Duplicate question in section "${item.section || 'General'}" (matches row #${duplicateOfRow})`);
      } else {
        seen.set(key, item.row_number);
      }
    }

    const correctPreserved = preservePreviewText(item.correct_answer || '');
    let correct = correctPreserved.trim();
    if (cType === 'MCQ' || cType === 'Diagram' || cType === 'Pseudocode' || cType === 'Aptitude') {
      const optList = [item.option_a, item.option_b, item.option_c, item.option_d].map((o) => String(o || '').trim().toLowerCase());
      const exactIdx = optList.findIndex((o) => o && o === correct.toLowerCase());
      if (exactIdx >= 0) {
        correct = ['A', 'B', 'C', 'D'][exactIdx];
      } else {
        const mLet = correct.match(/^(?:(?:option|choice|ans(?:wer)?)\s*[:-]?\s*)?\(?([a-d])\)?(?:[.):-]\s*.*)?$/i);
        if (mLet) correct = mLet[1].toUpperCase();
        else if (/^[1-4]$/.test(correct)) correct = ['A', 'B', 'C', 'D'][Number(correct) - 1];
      }
    }
    const warnings: string[] = [...(Array.isArray(item.warnings) ? item.warnings : [])];
    const trimmedRawAns = correctPreserved.trim();
    const numericOpts = [item.option_a, item.option_b, item.option_c, item.option_d]
      .map((o) => String(o || '').trim())
      .filter((o) => /^-?\d+(?:\.\d+)?$/.test(o));
    if (
      (cType === 'MCQ' || cType === 'Diagram' || cType === 'Pseudocode' || cType === 'Aptitude') &&
      /^[0-5]$/.test(trimmedRawAns) &&
      numericOpts.length > 0 &&
      warnings.length === 0
    ) {
      warnings.push(
        `Numeric answer "${trimmedRawAns}" with numeric options interpreted as ${correct || trimmedRawAns}. Use letter keys (A-D) to avoid ambiguity.`
      );
    }
    if (cType !== 'Essay' && !correct) {
      errors.push('Correct Answer is required');
    }

    if (cType === 'MCQ' || cType === 'Diagram' || cType === 'Pseudocode' || cType === 'Aptitude') {
      if (!String(item.option_a || '').trim()) errors.push(`Option A is required for ${cType}`);
      if (!String(item.option_b || '').trim()) errors.push(`Option B is required for ${cType}`);
      if (!String(item.option_c || '').trim()) errors.push(`Option C is required for ${cType}`);
      if (!String(item.option_d || '').trim()) errors.push(`Option D is required for ${cType}`);
      if (correct && !['A', 'B', 'C', 'D'].includes(correct.toUpperCase())) {
        errors.push(`Correct Answer for ${cType} must be A, B, C, or D (got "${correct}")`);
      }
    }
    if (cType === 'Diagram') {
      const dUrl = String(item.diagram_url || '').trim();
      if (!dUrl) {
        errors.push('Diagram URL is required for Diagram questions');
      } else if (
        !dUrl.startsWith('http://') &&
        !dUrl.startsWith('https://') &&
        !dUrl.startsWith('data:image/') &&
        !dUrl.startsWith('/images/') &&
        !dUrl.startsWith('/question-images/')
      ) {
        errors.push('Diagram URL must be a valid HTTP/HTTPS image URL, data:image/ URI, or /images/ or /question-images/ path');
      }
    }
    if (cType === 'Coding' && !String(item.test_cases || '').trim()) {
      errors.push('Test cases are required for Coding questions');
    }
    if (cType !== 'Essay' && (!item.marks || Number(item.marks) <= 0)) {
      errors.push('Marks must be a positive number greater than 0');
    }

    const isValid = errors.length === 0;
    if (isValid) validCount++;
    else invalidCount++;

    return {
      ...item,
      question: qPreserved,
      starter_code: item.starter_code ? preservePreviewText(item.starter_code) : item.starter_code,
      type: cType,
      marks: cType === 'Essay' ? 0 : item.marks,
      correct_answer: cType === 'Essay'
        ? 'A'
        : (cType === 'MCQ' || cType === 'Diagram' || cType === 'Pseudocode' || cType === 'Aptitude') && correct
          ? correct.toUpperCase()
          : correctPreserved,
      valid: isValid,
      duplicate,
      duplicate_of_row: duplicateOfRow,
      errors,
      warnings,
    };
  });

  const warningCount = updated.filter((r) => Array.isArray(r.warnings) && r.warnings.length > 0).length;

  return {
    total_rows: updated.length,
    valid_count: validCount,
    invalid_count: invalidCount,
    warning_count: warningCount,
    duplicate_count: duplicateCount,
    preview: updated,
    errors: updated.filter((r) => !r.valid).map((r) => `Row ${r.row_number}: ${r.errors.join('; ')}`),
    warnings: updated
      .filter((r) => Array.isArray(r.warnings) && r.warnings.length > 0)
      .map((r) => `Row ${r.row_number}: ${(r.warnings || []).join('; ')}`),
    can_import: validCount > 0,
  };
}

export default function ImportQuestionsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const defaultExamId = searchParams.get('examCode') || searchParams.get('examId') || searchParams.get('code') || '';

  const [examCode, setExamCode] = useState(defaultExamId);
  const [courseFilter, setCourseFilter] = useState<string>('ALL');
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [availableExams, setAvailableExams] = useState<Array<{ id: string; exam_code?: string; title?: string; branch?: string | null; college_name?: string | null }>>([]);
  const [file, setFile] = useState<File | null>(null);
  const [validating, setValidating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [filterTab, setFilterTab] = useState<'all' | 'valid' | 'invalid'>('all');
  const [skippedRows, setSkippedRows] = useState<Array<{ row_number: number; question: string; errors?: string[] }>>([]);
  const [importReport, setImportReport] = useState<Array<{ row_number: number; question: string; type?: string; status: 'saved' | 'rejected'; reason: string }>>([]);
  const [reportFilter, setReportFilter] = useState<'all' | 'saved' | 'rejected'>('all');

  // Preview state
  const [previewData, setPreviewData] = useState<{
    total_rows: number;
    valid_count: number;
    invalid_count: number;
    warning_count?: number;
    preview: PreviewItem[];
    errors: string[];
    warnings?: string[];
    can_import: boolean;
  } | null>(null);

  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [uploadStudentViewIdx, setUploadStudentViewIdx] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    Promise.all([
      listExams(1, 50).catch(() => ({ data: { exams: [] } })),
      axios.get(`${API_BASE_URL}/api/admin/exam-codes`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }).catch(() => ({ data: { exam_codes: [] } })),
    ])
      .then(([res, ecRes]) => {
        const merged: Array<{ id: string; exam_code?: string; title?: string; branch?: string | null; college_name?: string | null }> = [];
        const ecList: any[] = ecRes.data?.exam_codes || ecRes.data?.data || [];
        const ecByCode = new Map<string, any>();
        for (const ec of ecList) {
          const code = String(ec.exam_code || '').toUpperCase();
          if (code) {
            ecByCode.set(code, ec);
            merged.push({
              id: ec.id || code,
              exam_code: code,
              title: ec.exam_name || ec.subject || code,
              branch: ec.branch || null,
              college_name: ec.college?.college_name || ec.college_name || null,
            });
          }
        }
        if (Array.isArray(res.data?.exams)) {
          for (const ex of res.data.exams) {
            const rawCode = String(ex.exam_code || '').trim().toUpperCase();
            const isUuidLike = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(rawCode);
            const safeCode = rawCode && !isUuidLike
              ? rawCode
              : `LW-${String(ex.id || '').replace(/-/g, '').slice(0, 8).toUpperCase()}`;
            if (safeCode && !ecByCode.has(safeCode)) {
              ecByCode.set(safeCode, ex);
              merged.push({
                id: String(ex.id),
                exam_code: safeCode,
                title: ex.title || safeCode,
                branch: ex.branch || null,
                college_name: ex.college_name || null,
              });
            }
          }
        }
        setAvailableExams(merged);
        if (!defaultExamId && merged.length > 0) {
          setExamCode(merged[0].exam_code || '');
        }
      })
      .catch(() => {});
  }, [defaultExamId]);

  const filteredExams = useMemo(() => {
    return availableExams.filter((ex) => {
      if (courseFilter !== 'ALL' && inferCourseFromBranch(ex.branch) !== courseFilter) return false;
      if (branchFilter !== 'ALL' && (ex.branch || '').toUpperCase() !== branchFilter.toUpperCase()) return false;
      return true;
    });
  }, [availableExams, courseFilter, branchFilter]);

  function handleFile(f: File) {
    const lower = f.name.toLowerCase();
    if (!lower.endsWith('.xlsx') && !lower.endsWith('.xls') && !lower.endsWith('.csv') && !lower.endsWith('.docx') && !lower.endsWith('.pdf')) {
      setGeneralError('Only Excel (.xlsx/.xls), CSV (.csv), Word (.docx), or PDF (.pdf) files are supported.');
      return;
    }
    setFile(f);
    setPreviewData(null);
    setImportSuccess(null);
    setSkippedRows([]);
    setImportReport([]);
    setGeneralError(null);
    // Auto-parse & preview immediately upon choosing Excel/CSV file
    void validateChosenFile(f);
  }

  async function handleDownloadXlsxTemplate() {
    try {
      const res = await fetch(`${API_BASE_URL}/api/admin/questions/sample-template`);
      if (!res.ok) throw new Error('Server returned ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'LogicWhileLiRE_Sample_Questions_Template.xlsx');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setGeneralError('Failed to download Excel template: ' + err.message);
    }
  }

  function handleDownloadCsvTemplate() {
    const csvContent =
      'College,Department,Year,Section,Category,Topic,Question Type,Question,Option A,Option B,Option C,Option D,Correct Answer,Marks,Penalty,Difficulty,Starter Code,Diagram URL,Test Cases,Explanation\n' +
      '"VRSEC","CSE","2026","Section 1 · DSA","Data Structures","Binary Search Trees","MCQ","What is the average time complexity of searching in a balanced BST?","O(1)","O(log n)","O(n)","O(n log n)","B",2,0.25,"Easy","","","","Balanced trees halve the search space at each step."\n' +
      '"VRSEC","CSE","2026","Section 2 · Coding","Algorithms","Strings","Coding","Write a function isPalindrome(s) checking letters where i < j && s[i] != s[j].\n  - Preserve spaces/tabs in solution\n  - Handle uppercase & lowercase","","","","","def isPalindrome(s):\n    s = s.lower()\n    return s == s[::-1]",10,0,"Medium","def isPalindrome(s):\n    # Your code here\n    return True","","[{\\"input\\": \\"racecar\\", \\"output\\": \\"true\\"}]","Compare lowercased string with its reverse."\n' +
      '"VRSEC","CSE","2026","Section 3 · Systems","Architecture","Networks","Diagram","Identify the gateway node in the network topology diagram.","Auth Proxy","Worker","Envoy Ingress","Cache","C",3,0.5,"Hard","","https://images.unsplash.com/photo-1558494949-ef010cbdcc31","","Envoy acts as L7 ingress."\n' +
      '"VRSEC","ECE","2026","Section 4 · Aptitude","Aptitude","Quant Velocity","Aptitude","A train traveling at 72 km/h crosses a 180m platform in 15 seconds. Train length?","100 m","120 m","150 m","180 m","B",2,0,"Medium","","","","Speed = 20 m/s; 20 * 15 - 180 = 120 m."\n';

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'LogicWhileLiRE_Questions_Template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<PreviewItem | null>(null);
  const [lastSavedInfo, setLastSavedInfo] = useState<{ count: number; examCode: string } | null>(null);
  const [previewStudentCode, setPreviewStudentCode] = useState<string | null>(null);

  async function validateChosenFile(chosenFile: File) {
    setValidating(true);
    setGeneralError(null);
    setImportSuccess(null);
    setSkippedRows([]);
    setEditingRowIdx(null);
    setEditDraft(null);

    try {
      const res = await validateAndPreviewQuestions(chosenFile, examCode.trim().toUpperCase() || undefined);
      if (res.data?.success) {
        setPreviewData(res.data);
      } else {
        setGeneralError(res.data?.error || 'Validation failed. Please check your Excel structure.');
      }
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || 'Failed to parse Excel file.';
      setGeneralError(msg);
    } finally {
      setValidating(false);
    }
  }

  async function handleValidate() {
    if (!file) {
      setGeneralError('Please select or drop an Excel (.xlsx) file first.');
      return;
    }
    await validateChosenFile(file);
  }

  function handleStartEditRow(idx: number, row: PreviewItem) {
    setEditingRowIdx(idx);
    setEditDraft({ ...row });
  }

  function handleSaveEditRow(idx: number) {
    if (!previewData || !editDraft) return;
    const nextList = previewData.preview.map((item, i) => (i === idx ? editDraft : item));
    setPreviewData(revalidatePreviewRows(nextList));
    setEditingRowIdx(null);
    setEditDraft(null);
  }

  function handleRemovePreviewRow(idx: number) {
    if (!previewData) return;
    const nextList = previewData.preview.filter((_, i) => i !== idx);
    if (editingRowIdx === idx) {
      setEditingRowIdx(null);
      setEditDraft(null);
    }
    if (nextList.length === 0) {
      setPreviewData(null);
      return;
    }
    setPreviewData(revalidatePreviewRows(nextList));
  }

  async function handleConfirmImport() {
    if (!previewData || !previewData.preview || previewData.preview.length === 0) {
      setGeneralError('No validated questions available for import.');
      return;
    }
    const targetCode = examCode.trim().toUpperCase();
    if (!targetCode) {
      setGeneralError('Please enter or select a target Exam Code before importing.');
      return;
    }
    const validQuestions = previewData.preview.filter((q) => q.valid);

    if (validQuestions.length === 0) {
      setGeneralError('Cannot import: 0 valid questions found in preview. Please edit or remove invalid rows.');
      return;
    }

    setImporting(true);
    setGeneralError(null);
    setImportReport([]);
    setReportFilter('all');

    try {
      const res = await confirmImportQuestions({
        examCode: targetCode,
        examId: targetCode,
        questions: previewData.preview,
      });

      if (res.data?.success) {
        const count = res.data.saved_count ?? res.data.imported_count ?? validQuestions.length;
        const resolvedCode = res.data.exam_code || targetCode;
        setLastSavedInfo({ count, examCode: resolvedCode });
        setImportSuccess(`Saved ${count} verified question${count === 1 ? '' : 's'} into exam "${resolvedCode}".`);
        if (Array.isArray(res.data.report) && res.data.report.length > 0) {
          setImportReport(res.data.report);
        } else {
          setImportReport(
            previewData.preview.map((row) => ({
              row_number: row.row_number,
              question: row.question,
              type: row.type,
              status: row.valid ? 'saved' : 'rejected',
              reason: row.valid ? `Saved to ${resolvedCode}` : (row.errors || []).join('; '),
            }))
          );
        }
        if (res.data.invalid_rows && res.data.invalid_rows.length > 0) {
          setSkippedRows(res.data.invalid_rows);
        } else {
          setSkippedRows([]);
        }
        setFile(null);
        setPreviewData(null);
        setEditingRowIdx(null);
        setEditDraft(null);
      } else {
        setGeneralError(res.data?.error || 'Failed to commit questions to database.');
      }
    } catch (err: any) {
      if (Array.isArray(err?.response?.data?.report)) {
        setImportReport(err.response.data.report);
      }
      setGeneralError(err?.response?.data?.error || err?.message || 'Import failed.');
    } finally {
      setImporting(false);
    }
  }

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ minHeight: '100vh', display: 'flex', background: 'var(--color-bg, #090d16)' }}>
        <AdminSidebar activeTab="questions" />

        <main className="admin-content" style={{ flex: 1, padding: '28px 32px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                <IconDownload size={22} color="#38BDF8" />
                <h1 style={{ fontSize: '1.6rem', fontWeight: 800, margin: 0, color: 'var(--color-text)' }}>
                  Faculty Question Uploader
                </h1>
              </div>
              <p className="text-muted text-sm" style={{ margin: 0 }}>
                Upload institutional MCQ, Coding, Aptitude, Diagram, Pseudocode, or Essay papers via Excel (.xlsx/.xls), CSV, Word (.docx), or PDF (.pdf) with full preview and row-by-row reporting.
              </p>
            </div>

            <button
              onClick={() => navigate('/admin/questions')}
              className="btn btn-outline text-xs"
              style={{ padding: '8px 16px' }}
            >
              &larr; Back to Question Bank
            </button>
          </div>

          {/* Feedback Alerts */}
          {importSuccess && (
            <div className="alert alert-success mb-3 animate-slide-up" role="alert" style={{ fontSize: '0.92rem' }}>
              <IconCheck size={20} color="#10B981" />
              <div>
                <strong>Saved {lastSavedInfo?.count ?? ''} Questions!</strong> {importSuccess}
                <div style={{ marginTop: 8, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => navigate('/admin/questions')}
                    className="btn btn-primary text-xs"
                    style={{ padding: '5px 12px' }}
                  >
                    View in Question Bank &rarr;
                  </button>
                  {lastSavedInfo?.examCode && (
                    <button
                      type="button"
                      onClick={() => setPreviewStudentCode(lastSavedInfo.examCode)}
                      className="btn btn-outline text-xs"
                      style={{ padding: '5px 12px', display: 'inline-flex', alignItems: 'center', gap: 6, color: '#38BDF8', borderColor: 'rgba(56, 189, 248, 0.45)' }}
                    >
                      <IconEye size={13} color="#38BDF8" />
                      Preview as student
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {generalError && (
            <div className="alert alert-error mb-3 animate-slide-up" role="alert" style={{ fontSize: '0.92rem' }}>
              <IconAlert size={20} color="#EF4444" />
              <div>{generalError}</div>
            </div>
          )}

          {/* Upload Configuration & Dropzone Card */}
          <div className="card mb-4" style={{ padding: '24px 28px', background: 'rgba(15, 23, 42, 0.75)', border: '1px solid rgba(59, 130, 246, 0.2)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20, marginBottom: 20 }}>
              {/* Target Exam Selection */}
              <div>
                <label className="form-label" htmlFor="import-exam-selector" style={{ fontWeight: 700, fontSize: '0.85rem' }}>
                  Target Exam Code / Cohort Scope
                </label>
                <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <select
                    aria-label="Filter exams by course"
                    className="form-input form-input-sm"
                    value={courseFilter}
                    onChange={(e) => { setCourseFilter(e.target.value); setBranchFilter('ALL'); }}
                    style={{ minWidth: 120, ...SELECT_DARK_STYLE }}
                  >
                    <option value="ALL" style={SELECT_DARK_STYLE}>All Courses</option>
                    {COURSE_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value} style={SELECT_DARK_STYLE}>{c.label}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter exams by branch"
                    className="form-input form-input-sm"
                    value={branchFilter}
                    onChange={(e) => setBranchFilter(e.target.value)}
                    style={{ minWidth: 140, ...SELECT_DARK_STYLE }}
                  >
                    <option value="ALL" style={SELECT_DARK_STYLE}>All Branches</option>
                    {getBranchesForCourse(courseFilter).map((b) => (
                      <option key={b.code} value={b.code} style={SELECT_DARK_STYLE}>{b.code}</option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    id="import-exam-selector"
                    className="form-input font-mono"
                    type="text"
                    placeholder="e.g. GR-RVIT-XXXXXX"
                    value={examCode}
                    onChange={(e) => setExamCode(e.target.value.toUpperCase())}
                    style={{ flex: 1 }}
                  />
                  {filteredExams.length > 0 && (
                    <select
                      aria-label="Select target exam"
                      className="form-input"
                      style={{ maxWidth: 230, ...SELECT_DARK_STYLE }}
                      onChange={(e) => setExamCode(e.target.value)}
                      value={examCode}
                    >
                      <option value="" style={SELECT_DARK_STYLE}>Choose Exam ({filteredExams.length})</option>
                      {filteredExams.map((ex) => (
                        <option key={ex.id} value={ex.exam_code || ex.id} style={SELECT_DARK_STYLE}>
                          {ex.exam_code || ex.id}{ex.title && ex.title !== ex.exam_code ? ` — ${ex.title}` : ''}{ex.branch ? ` · ${ex.branch}` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <span className="text-muted text-xs" style={{ display: 'block', marginTop: 4 }}>
                  Questions are bound directly to the selected exam code and cohort scope.
                </span>
              </div>

              {/* Supported Columns Summary */}
              <div style={{ background: 'rgba(30, 41, 59, 0.55)', borderRadius: 8, padding: '12px 16px', border: '1px solid rgba(56, 189, 248, 0.2)' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#93c5fd', marginBottom: 4 }}>
                  Supported Excel / CSV Columns (Full + 5-Column Legacy)
                </div>
                <div style={{ fontSize: '0.76rem', color: '#cbd5e1', lineHeight: 1.5 }}>
                  <strong>Core:</strong> Question Type (MCQ/Coding/Aptitude/Diagram/Pseudocode/Essay), Question, Option A–D, Correct Answer, Marks, Section Duration
                  <br />
                  <strong>Scope &amp; Grouping:</strong> College, Department, Year, Section, Category, Topic
                  <br />
                  <strong>Word, PDF &amp; Advanced:</strong> Supports .docx tables/papers, text-based .pdf question papers, Starter Code, Test Cases, Diagram URL, Penalty, Difficulty, Explanation
                </div>
              </div>
            </div>

            {/* Dropzone */}
            <div
              className={`upload-zone ${dragging ? 'dragging' : ''}`}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files[0];
                if (f) handleFile(f);
              }}
              style={{
                border: '2px dashed rgba(59, 130, 246, 0.4)',
                borderRadius: 12,
                padding: '36px 20px',
                textAlign: 'center',
                background: dragging ? 'rgba(59, 130, 246, 0.1)' : 'rgba(15, 23, 42, 0.4)',
                cursor: 'pointer',
                transition: 'all 0.2s',
              }}
            >
              <div style={{ display: 'inline-flex', padding: 12, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)', marginBottom: 10 }}><IconChart size={36} color="#38BDF8" /></div>
              {file ? (
                <>
                  <div style={{ fontSize: '1rem', fontWeight: 700, color: '#4ade80', marginBottom: 4 }}>
                    {file.name}
                  </div>
                  <div className="text-muted text-xs">
                    {(file.size / 1024).toFixed(1)} KB &bull; Click or drop another file to replace
                  </div>
                </>
              ) : (
                <>
                  <div style={{ fontSize: '1rem', fontWeight: 700, color: '#f8fafc', marginBottom: 4 }}>
                    Drop your question paper Excel, Word (.docx), or PDF (.pdf) file here
                  </div>
                  <div className="text-muted text-xs">
                    Supports .xlsx, .xls, .csv, .docx, and text-based .pdf files &bull; Max 15 MB &bull; Embedded Excel/Word images extracted automatically &bull; Click to browse
                  </div>
                </>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,.docx,.pdf"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) handleFile(f);
                }}
              />
            </div>

            {/* Action Bar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 18, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <a
                  id="btn-download-master-xlsx-bank"
                  href="/templates/LogicWhileLiRE_Master_Question_Bank.xlsx"
                  download="LogicWhileLiRE_Master_Question_Bank.xlsx"
                  className="btn btn-primary text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, textDecoration: 'none' }}
                >
                  Master Question Bank (.xlsx)
                </a>
                <a
                  id="btn-download-master-docx-bank"
                  href="/templates/LogicWhileLiRE_Master_Question_Bank.docx"
                  download="LogicWhileLiRE_Master_Question_Bank.docx"
                  className="btn btn-secondary text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, textDecoration: 'none' }}
                >
                  Master Word Bank (.docx)
                </a>
                <a
                  id="btn-download-pdf-format-guide"
                  href="/templates/LogicWhileLiRE_PDF_Question_Format_Guide.pdf"
                  download="LogicWhileLiRE_PDF_Question_Format_Guide.pdf"
                  className="btn btn-secondary text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, textDecoration: 'none' }}
                >
                  PDF Format Guide (.pdf)
                </a>
                <button
                  type="button"
                  id="btn-download-xlsx-template"
                  onClick={handleDownloadXlsxTemplate}
                  className="btn btn-outline text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}
                >
                  2-Sheet Excel Template (.xlsx)
                </button>
                <a
                  id="btn-download-infosys-xlsx-template"
                  href="/templates/Infosys_Question_Import_Template.xlsx"
                  download="Infosys_Question_Import_Template.xlsx"
                  className="btn btn-outline text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, textDecoration: 'none' }}
                >
                  Download Infosys Sample Paper (.xlsx)
                </a>
                <a
                  id="btn-download-normal-mcq-template"
                  href="/templates/Normal_MCQ_Sample_Paper.xlsx"
                  download="Normal_MCQ_Sample_Paper.xlsx"
                  className="btn btn-outline text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, textDecoration: 'none' }}
                >
                  Download Normal MCQ Sample Paper (.xlsx)
                </a>
                <button
                  type="button"
                  id="btn-download-csv-template"
                  onClick={handleDownloadCsvTemplate}
                  className="btn btn-outline text-xs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  Legacy CSV (.csv)
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {file && (
                  <button
                    type="button"
                    onClick={() => { setFile(null); setPreviewData(null); }}
                    className="btn btn-outline text-xs"
                  >
                    Clear File
                  </button>
                )}

              <button
                type="button"
                id="btn-validate-preview"
                onClick={handleValidate}
                disabled={validating || !file}
                className="btn btn-primary"
                style={{ padding: '10px 22px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}
              >
                {validating ? (
                  <>
                    <div className="btn-spinner" />
                    Validating Rows...
                  </>
                ) : (
                  <>
                    Validate &amp; Preview Questions
                  </>
                )}
              </button>
              </div>
            </div>
          </div>

          {/* Row-by-Row Import Report (Saved & Rejected + Reason) */}
          {importReport.length > 0 && (
            <div className="card mb-4 animate-slide-up" style={{ padding: '18px 22px', background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: '#f8fafc' }}>
                    Row-by-Row Import Report ({importReport.length} rows processed)
                  </h3>
                  <div className="text-muted text-xs" style={{ marginTop: 2 }}>
                    Saved: <strong style={{ color: '#4ade80' }}>{importReport.filter((r) => r.status === 'saved').length}</strong> &bull; Rejected: <strong style={{ color: '#f87171' }}>{importReport.filter((r) => r.status === 'rejected').length}</strong> (zero rows silently skipped)
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {(['all', 'saved', 'rejected'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setReportFilter(tab)}
                      className={`btn text-xs ${reportFilter === tab ? 'btn-primary' : 'btn-outline'}`}
                      style={{ padding: '4px 12px', borderRadius: 16 }}
                    >
                      {tab === 'all' ? `All (${importReport.length})` : tab === 'saved' ? `Saved (${importReport.filter((r) => r.status === 'saved').length})` : `Rejected (${importReport.filter((r) => r.status === 'rejected').length})`}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ overflowX: 'auto', maxHeight: 320, overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ background: 'rgba(15, 23, 42, 0.95)', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                      <th style={{ padding: '8px 12px', textAlign: 'center', width: 70, color: '#94a3b8' }}>Row #</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center', width: 95, color: '#94a3b8' }}>Status</th>
                      <th style={{ padding: '8px 12px', textAlign: 'center', width: 90, color: '#94a3b8' }}>Type</th>
                      <th style={{ padding: '8px 12px', textAlign: 'left', color: '#94a3b8' }}>Question</th>
                      <th style={{ padding: '8px 12px', textAlign: 'left', color: '#94a3b8' }}>Reason / Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importReport
                      .filter((r) => reportFilter === 'all' || r.status === reportFilter)
                      .map((r, idx) => (
                        <tr key={`${r.row_number}-${idx}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)', background: r.status === 'saved' ? 'rgba(34, 197, 94, 0.05)' : 'rgba(239, 68, 68, 0.08)' }}>
                          <td style={{ padding: '8px 12px', textAlign: 'center', fontWeight: 700, color: '#cbd5e1' }}>#{r.row_number}</td>
                          <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                            <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 6, color: r.status === 'saved' ? '#4ade80' : '#fca5a5', background: r.status === 'saved' ? 'rgba(34, 197, 94, 0.18)' : 'rgba(239, 68, 68, 0.2)', border: `1px solid ${r.status === 'saved' ? 'rgba(34, 197, 94, 0.4)' : 'rgba(239, 68, 68, 0.4)'}` }}>
                              {r.status.toUpperCase()}
                            </span>
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'center', color: '#93c5fd', fontWeight: 700 }}>{r.type || 'MCQ'}</td>
                          <td style={{ padding: '8px 12px', color: '#f8fafc', maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.question}>{r.question || '(Empty question)'}</td>
                          <td style={{ padding: '8px 12px', color: r.status === 'saved' ? '#86efac' : '#fecaca', fontFamily: 'monospace', fontSize: '0.74rem' }}>{r.reason}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Skipped Rows Report (legacy fallback if report not present) */}
          {importReport.length === 0 && skippedRows.length > 0 && (
            <div className="card mb-4 animate-slide-up" style={{ padding: '18px 22px', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.35)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#f87171', fontWeight: 800, fontSize: '0.96rem', marginBottom: 6 }}>
                <IconAlert size={14} color="#F59E0B" />
                <span>{skippedRows.length} Invalid Question{skippedRows.length > 1 ? 's' : ''} Skipped During Import:</span>
              </div>
              <p className="text-muted text-xs" style={{ margin: '0 0 10px 0' }}>
                Only verified valid questions were committed to the assessment vault. Please correct the rows below in your Excel sheet and re-upload:
              </p>
              <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {skippedRows.map((sr, idx) => (
                  <div key={idx} style={{ background: 'rgba(15, 23, 42, 0.6)', padding: '8px 12px', borderRadius: 6, border: '1px solid rgba(239, 68, 68, 0.2)' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#fca5a5' }}>
                      Row {sr.row_number}: {sr.question || 'Untitled Question'}
                    </div>
                    {sr.errors && sr.errors.length > 0 && (
                      <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        {sr.errors.map((e, eIdx) => (
                          <span key={eIdx} style={{ color: '#fee2e2', fontSize: '0.74rem', fontFamily: 'monospace' }}>
                            &bull; {e}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Validation & Preview Section */}
          {previewData && (
            <section className="animate-slide-up" style={{ marginBottom: 40 }}>
              {/* Summary Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 20 }}>
                <div className="card" style={{ padding: '16px 20px', background: 'rgba(30, 41, 59, 0.5)', border: '1px solid rgba(255, 255, 255, 0.1)' }}>
                  <div className="text-muted text-xs font-bold uppercase">Total Parsed Rows</div>
                  <div style={{ fontSize: '1.8rem', fontWeight: 900, color: '#f8fafc', marginTop: 4 }}>
                    {previewData.total_rows}
                  </div>
                </div>

                <div className="card" style={{ padding: '16px 20px', background: 'rgba(34, 197, 94, 0.1)', border: '1px solid rgba(34, 197, 94, 0.3)' }}>
                  <div style={{ color: '#86efac', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>Valid Questions</div>
                  <div style={{ fontSize: '1.8rem', fontWeight: 900, color: '#4ade80', marginTop: 4 }}>
                    {previewData.valid_count}
                  </div>
                </div>

                <div className="card" style={{ padding: '16px 20px', background: previewData.invalid_count > 0 ? 'rgba(239, 68, 68, 0.1)' : 'rgba(30, 41, 59, 0.5)', border: previewData.invalid_count > 0 ? '1px solid rgba(239, 68, 68, 0.3)' : '1px solid rgba(255, 255, 255, 0.1)' }}>
                  <div style={{ color: previewData.invalid_count > 0 ? '#fca5a5' : '#94a3b8', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>
                    Errors / Needs Attention
                  </div>
                  <div style={{ fontSize: '1.8rem', fontWeight: 900, color: previewData.invalid_count > 0 ? '#ef4444' : '#94a3b8', marginTop: 4 }}>
                    {previewData.invalid_count}
                  </div>
                </div>

                {(previewData.warning_count || 0) > 0 && (
                  <div className="card" style={{ padding: '16px 20px', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.42)' }}>
                    <div style={{ color: '#fbbf24', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>
                      Ambiguous Answer Warnings
                    </div>
                    <div style={{ fontSize: '1.8rem', fontWeight: 900, color: '#f59e0b', marginTop: 4 }}>
                      {previewData.warning_count}
                    </div>
                  </div>
                )}
              </div>

              {/* Confirm Import Banner */}
              <div
                style={{
                  background: 'linear-gradient(90deg, rgba(30, 58, 138, 0.6) 0%, rgba(15, 23, 42, 0.9) 100%)',
                  border: '1px solid rgba(59, 130, 246, 0.4)',
                  borderRadius: 12,
                  padding: '18px 24px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 16,
                  marginBottom: 20,
                }}
              >
                <div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 600, color: '#f8fafc' }}>
                    Ready to commit verified questions to "{examCode.trim() || 'selected exam'}"
                  </div>
                  <div className="text-muted text-xs" style={{ marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                    {previewData.valid_count} verified question{previewData.valid_count !== 1 ? 's' : ''} will be imported into the active exam.
                    {previewData.invalid_count > 0 && (
                      <span style={{ color: '#fca5a5', marginLeft: 4 }}>
                        ({previewData.invalid_count} invalid row{previewData.invalid_count > 1 ? 's' : ''} will be skipped and reported)
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setUploadStudentViewIdx(0)}
                    disabled={!previewData.preview || previewData.preview.length === 0}
                    className="btn btn-secondary"
                    style={{ padding: '10px 16px', fontWeight: 700, fontSize: '0.86rem', border: '1px solid rgba(56, 189, 248, 0.45)', color: '#38BDF8', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  >
                    <IconEye size={14} color="#38BDF8" /> Student Exam View Preview
                  </button>
                  <button
                    type="button"
                    id="btn-confirm-import"
                    onClick={handleConfirmImport}
                    disabled={importing || previewData.valid_count === 0}
                    className="btn btn-primary"
                    style={{ padding: '10px 22px', fontWeight: 600, fontSize: '0.9rem' }}
                  >
                    {importing ? (
                      <>
                        <div className="btn-spinner" />
                        Importing to Database...
                      </>
                    ) : (
                      <>
                        Confirm and Save ({previewData.valid_count} Valid Questions) &rarr;
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Preview Filter Tabs */}
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                <button
                  type="button"
                  onClick={() => setFilterTab('all')}
                  className={`btn text-xs ${filterTab === 'all' ? 'btn-primary' : 'btn-outline'}`}
                  style={{ padding: '6px 14px', borderRadius: 20 }}
                >
                  All Rows ({previewData.total_rows})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTab('valid')}
                  className={`btn text-xs ${filterTab === 'valid' ? 'btn-primary' : 'btn-outline'}`}
                  style={{ padding: '6px 14px', borderRadius: 20 }}
                >
                  Valid Only ({previewData.valid_count})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTab('invalid')}
                  className={`btn text-xs ${filterTab === 'invalid' ? 'btn-primary' : 'btn-outline'}`}
                  style={{ padding: '6px 14px', borderRadius: 20 }}
                >
                  Errors Only ({previewData.invalid_count})
                </button>
              </div>

              {/* Preview Table */}
              <div className="card" style={{ padding: 0, overflow: 'hidden', border: '1px solid rgba(255, 255, 255, 0.1)' }}>
                <div style={{ padding: '14px 20px', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3 style={{ fontSize: '0.98rem', fontWeight: 700, margin: 0, color: '#f8fafc' }}>
                    Parsed Question Preview
                  </h3>
                  <span className="text-muted text-xs">
                    Green = Valid &amp; Ready &bull; Red = Validation Errors
                  </span>
                </div>

                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ background: 'rgba(15, 23, 42, 0.9)', borderBottom: '1px solid rgba(255, 255, 255, 0.1)' }}>
                        <th style={{ padding: '12px 14px', textAlign: 'center', width: 90, color: '#94a3b8' }}>Status</th>
                        <th style={{ padding: '12px 14px', textAlign: 'center', width: 90, color: '#94a3b8' }}>Type</th>
                        <th style={{ padding: '12px 14px', textAlign: 'left', minWidth: 260, color: '#94a3b8' }}>Question Text</th>
                        <th style={{ padding: '12px 14px', textAlign: 'left', minWidth: 280, color: '#94a3b8' }}>Options / Specifications</th>
                        <th style={{ padding: '12px 14px', textAlign: 'center', width: 90, color: '#94a3b8' }}>Correct</th>
                        <th style={{ padding: '12px 14px', textAlign: 'center', width: 100, color: '#94a3b8' }}>Scoring</th>
                        <th style={{ padding: '12px 14px', textAlign: 'left', width: 120, color: '#94a3b8' }}>Section / Topic</th>
                        <th style={{ padding: '12px 14px', textAlign: 'center', width: 120, color: '#94a3b8' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewData.preview
                        .map((q, rawIdx) => ({ q, rawIdx }))
                        .filter(({ q }) => {
                          if (filterTab === 'valid') return q.valid;
                          if (filterTab === 'invalid') return !q.valid;
                          return true;
                        })
                        .map(({ q, rawIdx }) => {
                          const isEditing = editingRowIdx === rawIdx && editDraft !== null;
                          return (
                          <tr
                            key={`${q.row_number}-${rawIdx}`}
                            style={{
                              borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
                              background: q.valid ? 'rgba(34, 197, 94, 0.04)' : 'rgba(239, 68, 68, 0.08)',
                              borderLeft: q.valid ? '4px solid #22c55e' : '4px solid #ef4444',
                            }}
                          >
                            <td style={{ padding: '12px 14px', textAlign: 'center', verticalAlign: 'top' }}>
                              <div style={{ fontWeight: 800, fontSize: '0.75rem', color: '#94a3b8' }}>
                                Row #{q.row_number}
                              </div>
                              {q.valid ? (
                                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#4ade80', background: 'rgba(34, 197, 94, 0.2)', padding: '2px 8px', borderRadius: 8, display: 'inline-block', marginTop: 4, border: '1px solid rgba(34, 197, 94, 0.4)' }}>
                                  VALID
                                </span>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                  <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f87171', background: 'rgba(239, 68, 68, 0.2)', padding: '2px 8px', borderRadius: 8, display: 'inline-block', border: '1px solid rgba(239, 68, 68, 0.4)' }}>
                                    {q.duplicate ? 'DUPLICATE' : 'INVALID'}
                                  </span>
                                  {q.duplicate && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (!previewData) return;
                                        const nextRows = previewData.preview.map((row) =>
                                          row.row_number === q.row_number ? { ...row, keep_duplicate: true } : row
                                        );
                                        setPreviewData({ ...previewData, ...revalidatePreviewRows(nextRows) });
                                      }}
                                      style={{ fontSize: '0.68rem', fontWeight: 700, color: '#4ade80', background: 'rgba(34,197,94,0.14)', border: '1px solid rgba(34,197,94,0.45)', borderRadius: 6, padding: '2px 6px', cursor: 'pointer' }}
                                    >
                                      Include Anyway
                                    </button>
                                  )}
                                </div>
                              )}
                              {q.warnings && q.warnings.length > 0 && (
                                <span style={{ fontSize: '0.68rem', fontWeight: 800, color: '#fbbf24', background: 'rgba(245, 158, 11, 0.2)', padding: '2px 7px', borderRadius: 8, display: 'inline-block', marginTop: 4, border: '1px solid rgba(245, 158, 11, 0.45)' }}>
                                  WARNING
                                </span>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', textAlign: 'center', verticalAlign: 'top' }}>
                              {isEditing && editDraft ? (
                                <select
                                  className="form-input form-input-sm"
                                  value={editDraft.type || 'MCQ'}
                                  onChange={(e) => setEditDraft({ ...editDraft, type: e.target.value })}
                                  style={SELECT_DARK_STYLE}
                                >
                                  <option value="MCQ" style={SELECT_DARK_STYLE}>MCQ</option>
                                  <option value="Coding" style={SELECT_DARK_STYLE}>Coding</option>
                                  <option value="Diagram" style={SELECT_DARK_STYLE}>Diagram</option>
                                  <option value="Aptitude" style={SELECT_DARK_STYLE}>Aptitude</option>
                                </select>
                              ) : (
                                <span
                                  style={{
                                    display: 'inline-block',
                                    padding: '3px 8px',
                                    borderRadius: 6,
                                    fontSize: '0.72rem',
                                    fontWeight: 800,
                                    background:
                                      q.type === 'Coding'
                                        ? 'rgba(147, 51, 234, 0.2)'
                                        : q.type === 'Diagram'
                                        ? 'rgba(245, 158, 11, 0.2)'
                                        : q.type === 'Aptitude'
                                        ? 'rgba(16, 185, 129, 0.2)'
                                        : 'rgba(59, 130, 246, 0.2)',
                                    color:
                                      q.type === 'Coding'
                                        ? '#c084fc'
                                        : q.type === 'Diagram'
                                        ? '#fbbf24'
                                        : q.type === 'Aptitude'
                                        ? '#34d399'
                                        : '#60a5fa',
                                    border: '1px solid currentColor',
                                  }}
                                >
                                  {q.type || 'MCQ'}
                                </span>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', color: '#f8fafc', fontWeight: 600, verticalAlign: 'top' }}>
                              {isEditing && editDraft ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                  <textarea
                                    className="form-input"
                                    rows={3}
                                    value={editDraft.question}
                                    onChange={(e) => setEditDraft({ ...editDraft, question: e.target.value })}
                                    placeholder="Question statement"
                                    style={{ fontSize: '0.8rem' }}
                                  />
                                  <textarea
                                    className="form-input"
                                    rows={2}
                                    value={editDraft.starter_code || ''}
                                    onChange={(e) => setEditDraft({ ...editDraft, starter_code: e.target.value })}
                                    placeholder="Optional code block / starter code"
                                    style={{ fontSize: '0.75rem', fontFamily: 'monospace' }}
                                  />
                                </div>
                              ) : (
                                <>
                                  <div style={{ whiteSpace: 'pre-wrap', tabSize: 4, maxHeight: 150, overflowY: 'auto', fontFamily: q.type === 'Coding' ? 'monospace' : 'inherit', fontSize: q.type === 'Coding' ? '0.79rem' : 'inherit' }}>
                                    {q.question || <em style={{ color: '#f87171' }}>(Empty question text)</em>}
                                  </div>
                                  {q.starter_code && (
                                    <div style={{ marginTop: 8, background: '#070b14', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: 6, padding: '8px 10px' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.7rem', color: '#38BDF8', fontWeight: 700, marginBottom: 4 }}>
                                        <IconCode size={12} color="#38BDF8" />
                                        Code Block Preview (Indentation Preserved)
                                      </div>
                                      <pre style={{ margin: 0, fontSize: '0.74rem', fontFamily: 'monospace', whiteSpace: 'pre', tabSize: 4, color: '#e2e8f0', overflowX: 'auto', maxHeight: 130, overflowY: 'auto' }}>{q.starter_code}</pre>
                                    </div>
                                  )}
                                </>
                              )}
                              {q.errors && q.errors.length > 0 && (
                                <div style={{ marginTop: 8, padding: '6px 10px', background: 'rgba(239, 68, 68, 0.15)', borderRadius: 6, border: '1px solid rgba(239, 68, 68, 0.35)' }}>
                                  <div style={{ color: '#fca5a5', fontWeight: 700, fontSize: '0.74rem', marginBottom: 2 }}>
                                    ROW #{q.row_number} ERROR{q.errors.length > 1 ? 'S' : ''}:
                                  </div>
                                  {q.errors.map((err, eIdx) => (
                                    <div key={eIdx} style={{ color: '#fee2e2', fontSize: '0.73rem', fontFamily: 'monospace' }}>
                                      &bull; {err}
                                    </div>
                                  ))}
                                </div>
                              )}
                              {q.warnings && q.warnings.length > 0 && (
                                <div style={{ marginTop: 8, padding: '6px 10px', background: 'rgba(245, 158, 11, 0.15)', borderRadius: 6, border: '1px solid rgba(245, 158, 11, 0.45)' }}>
                                  <div style={{ color: '#fbbf24', fontWeight: 700, fontSize: '0.74rem', marginBottom: 2 }}>
                                    ROW #{q.row_number} WARNING:
                                  </div>
                                  {q.warnings.map((w, wIdx) => (
                                    <div key={wIdx} style={{ color: '#fef3c7', fontSize: '0.73rem' }}>
                                      &bull; {w}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', verticalAlign: 'top' }}>
                              {isEditing && editDraft ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                  {(editDraft.type || '').toLowerCase() === 'coding' ? (
                                    <textarea
                                      className="form-input"
                                      rows={3}
                                      value={editDraft.test_cases || ''}
                                      onChange={(e) => setEditDraft({ ...editDraft, test_cases: e.target.value })}
                                      placeholder='Test cases JSON or "Input: 1 2; Output: 3"'
                                      style={{ fontSize: '0.75rem', fontFamily: 'monospace' }}
                                    />
                                  ) : (
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                                      <input className="form-input form-input-sm" value={editDraft.option_a || ''} onChange={(e) => setEditDraft({ ...editDraft, option_a: e.target.value })} placeholder="Option A" />
                                      <input className="form-input form-input-sm" value={editDraft.option_b || ''} onChange={(e) => setEditDraft({ ...editDraft, option_b: e.target.value })} placeholder="Option B" />
                                      <input className="form-input form-input-sm" value={editDraft.option_c || ''} onChange={(e) => setEditDraft({ ...editDraft, option_c: e.target.value })} placeholder="Option C" />
                                      <input className="form-input form-input-sm" value={editDraft.option_d || ''} onChange={(e) => setEditDraft({ ...editDraft, option_d: e.target.value })} placeholder="Option D" />
                                    </div>
                                  )}
                                  <input
                                    className="form-input form-input-sm"
                                    value={editDraft.diagram_url || ''}
                                    onChange={(e) => setEditDraft({ ...editDraft, diagram_url: e.target.value })}
                                    onPaste={(e) => {
                                      const items = Array.from(e.clipboardData?.items || []);
                                      const imgItem = items.find((it) => it.type.startsWith('image/'));
                                      if (!imgItem) return;
                                      const pasted = imgItem.getAsFile();
                                      if (!pasted || pasted.size > 1_200_000) return;
                                      const reader = new FileReader();
                                      reader.onload = () => {
                                        if (typeof reader.result === 'string') {
                                          setEditDraft((prev) => (prev ? { ...prev, diagram_url: reader.result as string } : prev));
                                        }
                                      };
                                      reader.readAsDataURL(pasted);
                                    }}
                                    placeholder="Diagram / Image URL (or Ctrl+V paste screenshot)"
                                  />
                                </div>
                              ) : (
                                <>
                                  {q.diagram_url && (
                                    <div style={{ marginBottom: 8, padding: 6, borderRadius: 6, background: 'rgba(15, 23, 42, 0.65)', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
                                      <img
                                        src={q.diagram_url}
                                        alt={`Row ${q.row_number} diagram`}
                                        style={{ maxWidth: '100%', maxHeight: 96, borderRadius: 4, display: 'block', marginBottom: 4, objectFit: 'contain', background: '#FFFFFF', padding: 3 }}
                                      />
                                      {q.diagram_url.startsWith('data:image/') ? (
                                        <span style={{ fontSize: '0.7rem', color: '#4ade80', fontWeight: 700 }}>
                                          Embedded Diagram Image (ready)
                                        </span>
                                      ) : (
                                        <a href={q.diagram_url} target="_blank" rel="noreferrer" style={{ fontSize: '0.7rem', color: '#fbbf24', textDecoration: 'underline', wordBreak: 'break-all' }}>
                                          {q.diagram_url}
                                        </a>
                                      )}
                                    </div>
                                  )}
                                  {q.type === 'Coding' ? (
                                    <div style={{ background: 'rgba(15, 23, 42, 0.6)', padding: '6px 10px', borderRadius: 6, border: '1px solid rgba(255, 255, 255, 0.08)', marginBottom: 6 }}>
                                      <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#c084fc', marginBottom: 2 }}>
                                        Test Cases Specification:
                                      </div>
                                      <div style={{ fontSize: '0.72rem', color: '#cbd5e1', fontFamily: 'monospace', maxHeight: 72, overflowY: 'auto' }}>
                                        {q.test_cases || '(No test cases provided)'}
                                      </div>
                                    </div>
                                  ) : (
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: '0.76rem', marginBottom: 6 }}>
                                      <div style={{ background: q.correct_answer === 'A' ? 'rgba(34, 197, 94, 0.15)' : 'rgba(255, 255, 255, 0.04)', padding: '3px 8px', borderRadius: 4, border: q.correct_answer === 'A' ? '1px solid rgba(34, 197, 94, 0.4)' : '1px solid transparent' }}>
                                        <strong>A:</strong> {q.option_a || <span style={{ color: '#f87171' }}>(missing)</span>}
                                      </div>
                                      <div style={{ background: q.correct_answer === 'B' ? 'rgba(34, 197, 94, 0.15)' : 'rgba(255, 255, 255, 0.04)', padding: '3px 8px', borderRadius: 4, border: q.correct_answer === 'B' ? '1px solid rgba(34, 197, 94, 0.4)' : '1px solid transparent' }}>
                                        <strong>B:</strong> {q.option_b || <span style={{ color: '#f87171' }}>(missing)</span>}
                                      </div>
                                      <div style={{ background: q.correct_answer === 'C' ? 'rgba(34, 197, 94, 0.15)' : 'rgba(255, 255, 255, 0.04)', padding: '3px 8px', borderRadius: 4, border: q.correct_answer === 'C' ? '1px solid rgba(34, 197, 94, 0.4)' : '1px solid transparent' }}>
                                        <strong>C:</strong> {q.option_c || <span style={{ color: '#f87171' }}>(missing)</span>}
                                      </div>
                                      <div style={{ background: q.correct_answer === 'D' ? 'rgba(34, 197, 94, 0.15)' : 'rgba(255, 255, 255, 0.04)', padding: '3px 8px', borderRadius: 4, border: q.correct_answer === 'D' ? '1px solid rgba(34, 197, 94, 0.4)' : '1px solid transparent' }}>
                                        <strong>D:</strong> {q.option_d || <span style={{ color: '#f87171' }}>(missing)</span>}
                                      </div>
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <label
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#38BDF8', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer', padding: '2px 7px', borderRadius: 4, border: '1px solid rgba(56,189,248,0.35)', background: 'rgba(56,189,248,0.08)' }}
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
                                            setPreviewData((prev) => {
                                              if (!prev) return prev;
                                              const nextRows = prev.preview.map((row, i) => {
                                                if (i !== rawIdx) return row;
                                                const remainingErrors = (row.errors || []).filter((err) => !/diagram|image/i.test(err));
                                                return { ...row, diagram_url: nextUrl, errors: remainingErrors, valid: remainingErrors.length === 0 };
                                              });
                                              const validCount = nextRows.filter((r) => r.valid).length;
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
                                          setPreviewData((prev) => {
                                            if (!prev) return prev;
                                            const nextRows = prev.preview.map((row, i) => i === rawIdx ? { ...row, diagram_url: '' } : row);
                                            return { ...prev, preview: nextRows };
                                          });
                                        }}
                                        style={{ fontSize: '0.7rem', padding: '2px 7px', borderRadius: 4, border: '1px solid rgba(239,68,68,0.38)', background: 'rgba(239,68,68,0.12)', color: '#FCA5A5', cursor: 'pointer', fontWeight: 700 }}
                                      >
                                        Remove Image
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', textAlign: 'center', verticalAlign: 'top' }}>
                              {isEditing && editDraft ? (
                                <input
                                  className="form-input form-input-sm"
                                  style={{ width: 64, textAlign: 'center', fontWeight: 700 }}
                                  value={editDraft.correct_answer}
                                  onChange={(e) => setEditDraft({ ...editDraft, correct_answer: e.target.value })}
                                  placeholder="A-D"
                                />
                              ) : (
                                <span
                                  style={{
                                    display: 'inline-block',
                                    padding: '3px 8px',
                                    borderRadius: 8,
                                    fontWeight: 800,
                                    fontSize: '0.78rem',
                                    background: 'rgba(34, 197, 94, 0.2)',
                                    color: '#4ade80',
                                    border: '1px solid rgba(34, 197, 94, 0.4)',
                                    maxWidth: 120,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {q.correct_answer || '-'}
                                </span>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', textAlign: 'center', verticalAlign: 'top' }}>
                              {isEditing && editDraft ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <input
                                    type="number"
                                    min={1}
                                    className="form-input form-input-sm"
                                    value={editDraft.marks}
                                    onChange={(e) => setEditDraft({ ...editDraft, marks: Number(e.target.value) || 1 })}
                                  />
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.25"
                                    className="form-input form-input-sm"
                                    value={editDraft.penalty}
                                    onChange={(e) => setEditDraft({ ...editDraft, penalty: Number(e.target.value) || 0 })}
                                  />
                                </div>
                              ) : (
                                <>
                                  <div style={{ fontWeight: 700, color: '#f8fafc' }}>+{q.marks} m</div>
                                  {q.penalty > 0 ? (
                                    <div style={{ fontSize: '0.72rem', color: '#f87171' }}>-{q.penalty} pen</div>
                                  ) : (
                                    <div style={{ fontSize: '0.72rem', color: '#64748b' }}>no neg</div>
                                  )}
                                </>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', verticalAlign: 'top' }}>
                              {isEditing && editDraft ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <input className="form-input form-input-sm" value={editDraft.college || ''} onChange={(e) => setEditDraft({ ...editDraft, college: e.target.value })} placeholder="College" />
                                  <input className="form-input form-input-sm" value={editDraft.department || ''} onChange={(e) => setEditDraft({ ...editDraft, department: e.target.value })} placeholder="Department" />
                                  <input className="form-input form-input-sm" value={editDraft.year || ''} onChange={(e) => setEditDraft({ ...editDraft, year: e.target.value })} placeholder="Year" />
                                  <input className="form-input form-input-sm" value={editDraft.section || ''} onChange={(e) => setEditDraft({ ...editDraft, section: e.target.value })} placeholder="Section" />
                                  <input className="form-input form-input-sm" value={editDraft.category || ''} onChange={(e) => setEditDraft({ ...editDraft, category: e.target.value })} placeholder="Category" />
                                  <input className="form-input form-input-sm" value={editDraft.topic || ''} onChange={(e) => setEditDraft({ ...editDraft, topic: e.target.value })} placeholder="Topic" />
                                </div>
                              ) : (
                                <>
                                  <div style={{ fontWeight: 600, color: '#cbd5e1' }}>{q.section || 'General'}</div>
                                  <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                                    {q.category ? `${q.category} • ` : ''}{q.topic || 'General'} &bull; {q.difficulty}
                                  </div>
                                  {(q.college || q.department || q.year) && (
                                    <div style={{ fontSize: '0.68rem', color: '#7dd3fc', marginTop: 2 }}>
                                      {[q.college, q.department, q.year].filter(Boolean).join(' • ')}
                                    </div>
                                  )}
                                </>
                              )}
                            </td>

                            <td style={{ padding: '12px 14px', textAlign: 'center', verticalAlign: 'top' }}>
                              {isEditing ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEditRow(rawIdx)}
                                    className="btn btn-primary btn-sm"
                                    style={{ fontSize: '0.72rem', padding: '4px 8px' }}
                                  >
                                    Save Row
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => { setEditingRowIdx(null); setEditDraft(null); }}
                                    className="btn btn-outline btn-sm"
                                    style={{ fontSize: '0.72rem', padding: '4px 8px' }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div style={{ display: 'flex', gap: 6, justifyContent: 'center', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    onClick={() => setUploadStudentViewIdx(rawIdx)}
                                    className="btn btn-outline btn-sm"
                                    title="Preview exactly as student sees this question"
                                    style={{ padding: '4px 8px', color: '#38BDF8', borderColor: 'rgba(56,189,248,0.4)', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem' }}
                                  >
                                    <IconEye size={12} color="#38BDF8" />
                                    Student View
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditRow(rawIdx, q)}
                                    className="btn btn-outline btn-sm"
                                    title="Edit question row"
                                    style={{ padding: '4px 8px', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem' }}
                                  >
                                    <IconEdit size={12} />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRemovePreviewRow(rawIdx)}
                                    className="btn btn-ghost btn-sm"
                                    title="Remove row from preview"
                                    style={{ padding: '4px 8px', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.35)', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem' }}
                                  >
                                    <IconTrash size={12} color="#f87171" />
                                    Remove
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>
      {previewStudentCode && (
        <StudentPreviewModal
          examCode={previewStudentCode}
          onClose={() => setPreviewStudentCode(null)}
        />
      )}

      {/* Exact Student Exam View Preview BEFORE upload confirmation */}
      {uploadStudentViewIdx !== null && previewData?.preview && previewData.preview[uploadStudentViewIdx] && (
        <div
          className="modal-overlay"
          onClick={() => setUploadStudentViewIdx(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(2, 6, 23, 0.88)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <div
            style={{ maxWidth: 960, width: '100%', maxHeight: '90vh', overflowY: 'auto', background: '#070D1E', border: '1px solid rgba(56, 189, 248, 0.45)', borderRadius: 16, padding: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase' }}>Exact Student Exam View Preview</div>
                <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#F8FAFC' }}>
                  Question {uploadStudentViewIdx + 1} of {previewData.preview.length} ({previewData.preview[uploadStudentViewIdx].section || previewData.preview[uploadStudentViewIdx].topic || 'General'})
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-outline btn-sm" disabled={uploadStudentViewIdx === 0} onClick={() => setUploadStudentViewIdx((i) => Math.max(0, (i ?? 0) - 1))}>← Prev</button>
                <button type="button" className="btn btn-outline btn-sm" disabled={uploadStudentViewIdx >= previewData.preview.length - 1} onClick={() => setUploadStudentViewIdx((i) => Math.min(previewData.preview.length - 1, (i ?? 0) + 1))}>Next →</button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setUploadStudentViewIdx(null)}>Close Preview</button>
              </div>
            </div>

            {(() => {
              const pq = previewData.preview[uploadStudentViewIdx];
              const pt = String(pq.type || 'mcq').toLowerCase();
              const normT = pt === 'coding' || pt === 'code' ? 'code' : pt === 'essay' ? 'essay' : pt === 'diagram' ? 'diagram' : pt === 'aptitude' ? 'aptitude' : 'mcq';
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <ExamQuestionCard
                    questionIndex={uploadStudentViewIdx}
                    question={{
                      id: `preview-${uploadStudentViewIdx}`,
                      text: pq.question,
                      type: normT as any,
                      options: normT === 'code' || normT === 'essay' ? [] : [pq.option_a, pq.option_b, pq.option_c, pq.option_d].filter(Boolean) as string[],
                      topic: pq.topic || 'General',
                      diagram_url: pq.diagram_url || null,
                      starter_code: pq.starter_code || undefined,
                    }}
                    sector={{ name: pq.section || pq.topic || 'Preview', color: '#38BDF8' }}
                  />
                  {normT === 'code' && (
                    <ExamCodeEditor value={pq.starter_code || ''} onChange={() => {}} readOnly height={220} showRunButton={false} />
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </AnimatedPage>
  );
}

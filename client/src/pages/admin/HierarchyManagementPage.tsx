import React, { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getStaffSessionUser } from '../../lib/staffSession';
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  buildSectionChoices,
} from '../../constants/academicCatalog';
import {
  getHierarchyOverview,
  listAcademicYears,
  createAcademicYear,
  updateAcademicYear,
  archiveAcademicYear,
  deleteAcademicYear,
  listCohorts,
  createCohort,
  updateCohort,
  archiveCohort,
  deleteCohort,
  listSections,
  createSection,
  updateSection,
  archiveSection,
  deleteSection,
  listBatches,
  createBatch,
  updateBatch,
  archiveBatch,
  deleteBatch,
  listHierarchyStudents,
  createHierarchyStudent,
  updateAdminStudent,
  archiveAdminStudent,
  deleteAdminStudent,
  bulkImportStudents,
  previewHierarchyImport,
  exportBatchStudentsUrl,
  resetStudentPassword,
  setup2FA,
  verifyAndEnable2FA,
  disable2FA,
  runSystemBackup,
  downloadSystemBackupZip,
  type AcademicYear,
  type Cohort,
  type Section,
  type Batch,
  type HierarchyStudent,
} from '../../lib/api';
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import BrandLogo from '../../components/BrandLogo';
import LiveExamConfirmModal, { type AffectedLiveExamItem } from '../../components/admin/LiveExamConfirmModal';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';
import {
  IconCheck,
  IconCross,
  IconShield,
  IconDownload,
  IconBuilding,
  IconUsers,
  IconKey,
  IconFlash,
  IconFileText,
  IconSearch,
  IconAlert,
  IconRefresh,
  IconEye,
  IconEdit,
  IconTrash,
} from '../../components/icons/HumanIcons';


export default function HierarchyManagementPage() {
  const currentUser = getStaffSessionUser();

  const [searchParams, setSearchParams] = useSearchParams();
  const isSuperAdmin = currentUser.role === 'super_admin' || currentUser.role === 'admin' || currentUser.role === 'inspector';
  const isInspector = currentUser.role === 'inspector' || currentUser.role === 'college_admin';

  // State: Colleges & Hierarchy Tree
  const [colleges, setColleges] = useState<any[]>([]);
  const [selectedCollegeId, setSelectedCollegeId] = useState<number>(() => {
    const urlCollege = Number(searchParams.get('college'));
    if (isSuperAdmin && Number.isFinite(urlCollege) && urlCollege > 0) return urlCollege;
    return Number(currentUser.college_id) || 1;
  });
  const [academicYears, setAcademicYears] = useState<AcademicYear[]>([]);
  const [selectedYearId, setSelectedYearId] = useState<string | number | null>(null);
  const [cohorts, setCohorts] = useState<Cohort[]>([]);
  const [selectedCohortId, setSelectedCohortId] = useState<string | number | null>(null);
  const [sections, setSections] = useState<Section[]>([]);
  const [selectedSectionId, setSelectedSectionId] = useState<string | number | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string | number | null>(null);

  // State: Students in active selection
  const [students, setStudents] = useState<HierarchyStudent[]>([]);
  const [searchStudent, setSearchStudent] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  // View / Edit Modals for Hierarchy Entities (Year / Department-Cohort / Section / Batch) & Students
  const [viewingNode, setViewingNode] = useState<{ kind: 'year' | 'department' | 'section' | 'batch'; item: any } | null>(null);
  const [editingNode, setEditingNode] = useState<{
    kind: 'year' | 'department' | 'section' | 'batch';
    id: string | number;
    name: string;
    degree?: string;
    branch?: string;
    yop?: number;
    capacity?: number;
    room_number?: string;
  } | null>(null);
  const [viewingStudent, setViewingStudent] = useState<HierarchyStudent | null>(null);
  const [editingStudent, setEditingStudent] = useState<{
    id: string;
    name: string;
    roll_number: string;
    email: string;
    phone: string;
    branch: string;
    section: string;
    batch: string;
    passout_year: number;
  } | null>(null);
  const [liveConfirm, setLiveConfirm] = useState<{
    actionTitle: string;
    actionDescription: string;
    affectedExams: AffectedLiveExamItem[];
    onProceed: () => Promise<void>;
  } | null>(null);
  const [liveConfirmLoading, setLiveConfirmLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: 'year' | 'department' | 'section' | 'batch' | 'student';
    id: string;
    name: string;
    warning?: string;
    hasLinkedRecords?: boolean;
  } | null>(null);
  const [deletingTarget, setDeletingTarget] = useState(false);

  // Modals
  const [showAddYearModal, setShowAddYearModal] = useState(false);
  const [yearName, setYearName] = useState('');

  const [showAddCohortModal, setShowAddCohortModal] = useState(false);
  const [cohortName, setCohortName] = useState('');
  const [cohortYop, setCohortYop] = useState<number>(new Date().getFullYear() + 4);
  const [cohortDegree, setCohortDegree] = useState('B.Tech');
  const [cohortBranch, setCohortBranch] = useState('CSE');

  const [showAddSectionModal, setShowAddSectionModal] = useState(false);
  const [sectionName, setSectionName] = useState('');

  const [showAddBatchModal, setShowAddBatchModal] = useState(false);
  const [batchName, setBatchName] = useState('');

  const [showAddStudentModal, setShowAddStudentModal] = useState(false);
  const [studentForm, setStudentForm] = useState({
    roll_number: '',
    name: '',
    email: '',
    phone: '',
  });

  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewData, setPreviewData] = useState<any | null>(null);
  const [importResult, setImportResult] = useState<any | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 2FA Security Modal
  const [show2faModal, setShow2faModal] = useState(false);
  const [twoFaData, setTwoFaData] = useState<{ secret: string; otpauth_url: string; qr_code_url: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [twoFaStatus, setTwoFaStatus] = useState<string>('');

  // Initial Load
  useEffect(() => {
    loadHierarchy();
  }, []);

  async function loadHierarchy() {
    setLoading(true);
    try {
      const res = await getHierarchyOverview();
      if (res.data?.success) {
        const fetchedColleges = res.data.colleges || [];
        setColleges(fetchedColleges);
        // Determine active college (prefer URL ?college= for super admin)
        const urlCollege = Number(searchParams.get('college'));
        let collegeId: number = Number(currentUser.college_id) || 0;
        if (isSuperAdmin && Number.isFinite(urlCollege) && urlCollege > 0 && fetchedColleges.some((c: any) => c.id === urlCollege)) {
          collegeId = urlCollege;
        }
        if (!collegeId && fetchedColleges.length > 0) {
          collegeId = Number(fetchedColleges[0].id) || 0;
        }
        if (collegeId) {
          setSelectedCollegeId(collegeId);
          await loadYearsForCollege(collegeId);
        }
      }
    } catch (err: any) {
      console.warn('Hierarchy auto-recovery active:', err?.message);
    } finally {
      setLoading(false);
    }
  }

  async function loadYearsForCollege(cid: number) {
    try {
      const res = await listAcademicYears(cid);
      const yrs = res.data.academic_years || [];
      setAcademicYears(yrs);
      if (yrs.length > 0) {
        const current = yrs.find((y) => y.is_current) || yrs[0];
        setSelectedYearId(current.id);
        await loadCohortsForYear(cid, current.id);
      } else {
        setSelectedYearId(null);
        setCohorts([]);
        setSelectedCohortId(null);
        setSections([]);
        setSelectedSectionId(null);
        setBatches([]);
        setSelectedBatchId(null);
        setStudents([]);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function loadCohortsForYear(cid: string | number, yid: string | number) {
    try {
      const res = await listCohorts({ college_id: cid, academic_year_id: yid });
      const chs = res.data.cohorts || [];
      setCohorts(chs);
      if (chs.length > 0) {
        setSelectedCohortId(chs[0].id);
        await loadSectionsForCohort(chs[0].id);
      } else {
        setSelectedCohortId(null);
        setSections([]);
        setSelectedSectionId(null);
        setBatches([]);
        setSelectedBatchId(null);
        setStudents([]);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function loadSectionsForCohort(chid: string | number) {
    try {
      const res = await listSections(chid);
      const secs = res.data.sections || [];
      setSections(secs);
      if (secs.length > 0) {
        setSelectedSectionId(secs[0].id);
        await loadBatchesForSection(secs[0].id);
      } else {
        setSelectedSectionId(null);
        setBatches([]);
        setSelectedBatchId(null);
        setStudents([]);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function loadBatchesForSection(secId: string | number) {
    try {
      const res = await listBatches(secId);
      const bts = res.data.batches || [];
      setBatches(bts);
      if (bts.length > 0) {
        setSelectedBatchId(bts[0].id);
        await loadStudents(secId, bts[0].id);
      } else {
        setSelectedBatchId(null);
        setStudents([]);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function loadStudents(secId?: string | number, batchId?: string | number) {
    try {
      const res = await listHierarchyStudents({
        college_id: selectedCollegeId,
        section_id: secId || (selectedSectionId ?? undefined),
        batch_id: batchId || (selectedBatchId ?? undefined),
      });
      setStudents(res.data.students || []);
    } catch (err) {
      console.error(err);
    }
  }

  // Handle College Change
  async function handleSelectCollege(cid: number) {
    setSelectedCollegeId(cid);
    await loadYearsForCollege(cid);
  }

  // Handle Year Change
  async function handleSelectYear(yid: string | number) {
    setSelectedYearId(yid);
    await loadCohortsForYear(selectedCollegeId, yid);
  }

  // Handle Cohort Change
  async function handleSelectCohort(chid: string | number) {
    setSelectedCohortId(chid);
    await loadSectionsForCohort(chid);
  }

  // Handle Section Change
  async function handleSelectSection(secId: string | number) {
    setSelectedSectionId(secId);
    await loadBatchesForSection(secId);
  }

  // Handle Batch Change
  async function handleSelectBatch(batchId: string | number) {
    setSelectedBatchId(batchId);
    if (selectedSectionId) {
      await loadStudents(selectedSectionId, batchId);
    }
  }

  // Add Academic Year
  async function handleCreateYear() {
    if (!yearName.trim()) return;
    try {
      await createAcademicYear({
        college_id: selectedCollegeId,
        year_name: yearName.trim(),
        is_current: academicYears.length === 0,
      });
      setShowAddYearModal(false);
      setYearName('');
      setMessage({ text: 'Academic Year created successfully', type: 'success' });
      await loadYearsForCollege(selectedCollegeId);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to create academic year', type: 'error' });
    }
  }

  // Add Cohort
  async function handleCreateCohort() {
    if (!cohortName.trim() || !selectedYearId) return;
    const finalYop = Number(cohortYop) || (new Date().getFullYear() + 4);
    try {
      await createCohort({
        college_id: selectedCollegeId,
        academic_year_id: selectedYearId,
        cohort_name: cohortName.trim(),
        name: cohortName.trim(),
        yop: finalYop,
        year_of_passing: finalYop,
        degree: cohortDegree || 'B.Tech',
        branch: cohortBranch || 'CSE',
      });
      setShowAddCohortModal(false);
      setCohortName('');
      setMessage({ text: 'Cohort created successfully', type: 'success' });
      await loadCohortsForYear(selectedCollegeId, selectedYearId);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to create cohort', type: 'error' });
    }
  }

  // Add Section (supports single name or comma-separated multiple sections e.g. "E, F, G")
  async function handleCreateSection() {
    if (!sectionName.trim() || !selectedCohortId) return;
    const rawTokens = sectionName
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const uniqueNames: string[] = [];
    const seen = new Set(
      sections.map((s) => String(s.section_name || s.name || '').trim().toUpperCase())
    );
    for (const token of rawTokens) {
      const upper = token.toUpperCase();
      if (!seen.has(upper)) {
        seen.add(upper);
        uniqueNames.push(token);
      }
    }
    if (uniqueNames.length === 0) {
      setMessage({ text: 'All entered section(s) already exist in this cohort.', type: 'error' });
      return;
    }
    try {
      for (const name of uniqueNames) {
        await createSection({
          college_id: selectedCollegeId,
          academic_year_id: selectedYearId || undefined,
          cohort_id: selectedCohortId,
          section_name: name,
          name,
        } as any);
      }
      setShowAddSectionModal(false);
      setSectionName('');
      setMessage({
        text: uniqueNames.length === 1
          ? `Section "${uniqueNames[0]}" created successfully`
          : `Created ${uniqueNames.length} sections (${uniqueNames.join(', ')}) successfully`,
        type: 'success',
      });
      await loadSectionsForCohort(selectedCohortId);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to create section', type: 'error' });
    }
  }

  // Add Batch
  async function handleCreateBatch() {
    if (!batchName.trim() || !selectedSectionId) return;
    try {
      await createBatch({
        college_id: selectedCollegeId,
        academic_year_id: selectedYearId || undefined,
        cohort_id: selectedCohortId || undefined,
        section_id: selectedSectionId,
        batch_name: batchName.trim(),
        name: batchName.trim(),
      } as any);
      setShowAddBatchModal(false);
      setBatchName('');
      setMessage({ text: 'Batch created successfully', type: 'success' });
      await loadBatchesForSection(selectedSectionId);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to create batch', type: 'error' });
    }
  }

  // Add Single Student
  async function handleCreateStudent() {
    if (!selectedSectionId || !selectedBatchId) {
      setMessage({ text: 'A student must belong to exactly one section and one batch.', type: 'error' });
      return;
    }
    if (!studentForm.roll_number || !studentForm.name || !studentForm.email) {
      setMessage({ text: 'Please fill in Roll Number, Full Name, and Student Email.', type: 'error' });
      return;
    }

    try {
      const activeCohort = cohorts.find((c) => c.id === selectedCohortId);
      const activeSection = sections.find((s) => s.id === selectedSectionId);
      const activeBatch = batches.find((b) => b.id === selectedBatchId);
      const res = await createHierarchyStudent({
        roll_number: studentForm.roll_number.trim(),
        name: studentForm.name.trim(),
        email: studentForm.email.trim(),
        phone: studentForm.phone.trim(),
        college_id: selectedCollegeId,
        academic_year_id: selectedYearId || undefined,
        cohort_id: selectedCohortId || undefined,
        section_id: selectedSectionId,
        batch_id: selectedBatchId,
        branch_code: activeCohort?.branch || undefined,
        year_of_passing: activeCohort?.yop || activeCohort?.year_of_passing || undefined,
        section: activeSection?.section_name || undefined,
        batch: activeBatch?.batch_name || undefined,
      });

      setShowAddStudentModal(false);
      setStudentForm({ roll_number: '', name: '', email: '', phone: '' });
      setMessage({
        text: `Student ${res.data.student.name} created! Welcome email dispatched with temporary password: ${res.data.temporaryPassword}`,
        type: 'success',
      });
      await loadStudents(selectedSectionId, selectedBatchId);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to create student', type: 'error' });
    }
  }

  // Reset Student Password
  async function handleResetStudentPassword(student: HierarchyStudent) {
    if (!confirm(`Reset password for ${student.name} (${student.roll_number || student.email})? A new temporary password will be issued and emailed.`)) {
      return;
    }
    try {
      const res = await resetStudentPassword(student.id);
      setMessage({
        text: `Password reset for ${student.name}. Temporary Password: ${res.data.temporaryPassword} (Email sent)`,
        type: 'success',
      });
      await loadStudents(selectedSectionId ?? undefined, selectedBatchId ?? undefined);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to reset password', type: 'error' });
    }
  }

  async function submitEditNode(confirmLiveExam = false) {
    if (!editingNode || !editingNode.name.trim()) return;
    try {
      const extra = confirmLiveExam ? { confirm_live_exam: true } : {};
      if (editingNode.kind === 'year') {
        await updateAcademicYear(editingNode.id, { year_name: editingNode.name.trim(), ...extra });
        await loadYearsForCollege(selectedCollegeId);
      } else if (editingNode.kind === 'department') {
        await updateCohort(editingNode.id, {
          name: editingNode.name.trim(),
          cohort_name: editingNode.name.trim(),
          degree: editingNode.degree || 'B.Tech',
          branch: editingNode.branch || 'CSE',
          yop: Number(editingNode.yop) || new Date().getFullYear(),
          ...extra,
        });
        if (selectedYearId) await loadCohortsForYear(selectedCollegeId, selectedYearId);
      } else if (editingNode.kind === 'section') {
        await updateSection(editingNode.id, {
          name: editingNode.name.trim(),
          section_name: editingNode.name.trim(),
          ...(editingNode.room_number !== undefined ? { room_number: editingNode.room_number.trim() } : {}),
          ...(editingNode.capacity !== undefined ? { capacity: Number(editingNode.capacity || 60) } : {}),
          ...extra,
        } as any);
        if (selectedCohortId) await loadSectionsForCohort(selectedCohortId);
      } else if (editingNode.kind === 'batch') {
        await updateBatch(editingNode.id, {
          name: editingNode.name.trim(),
          batch_name: editingNode.name.trim(),
          capacity: Number(editingNode.capacity || 40),
          ...extra,
        } as any);
        if (selectedSectionId) await loadBatchesForSection(selectedSectionId);
      }
      setEditingNode(null);
      setMessage({ text: 'Updated successfully.', type: 'success' });
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Update to ${editingNode.kind.toUpperCase()}`,
          actionDescription: 'Editing this academic structure item affects one or more currently live exams.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => submitEditNode(true),
        });
      } else {
        setMessage({ text: data?.error || 'Failed to update item', type: 'error' });
      }
    }
  }

  async function handleArchiveNode(
    kind: 'year' | 'department' | 'section' | 'batch',
    item: any,
    archived: boolean,
    confirmLiveExam = false
  ) {
    try {
      const extra = confirmLiveExam ? { confirm_live_exam: true } : undefined;
      if (kind === 'year') {
        await archiveAcademicYear(item.id, archived, extra);
        await loadYearsForCollege(selectedCollegeId);
      } else if (kind === 'department') {
        await archiveCohort(item.id, archived, extra);
        if (selectedYearId) await loadCohortsForYear(selectedCollegeId, selectedYearId);
      } else if (kind === 'section') {
        await archiveSection(item.id, archived, extra);
        if (selectedCohortId) await loadSectionsForCohort(selectedCohortId);
      } else if (kind === 'batch') {
        await archiveBatch(item.id, archived, extra);
        if (selectedSectionId) await loadBatchesForSection(selectedSectionId);
      }
      setMessage({ text: archived ? `${kind} archived safely.` : `${kind} restored.`, type: 'success' });
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} ${kind}`,
          actionDescription: 'This action impacts one or more live exams currently active for students.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleArchiveNode(kind, item, archived, true),
        });
      } else {
        setMessage({ text: data?.error || `Failed to ${archived ? 'archive' : 'restore'} ${kind}`, type: 'error' });
      }
    }
  }

  async function submitEditStudent(confirmLiveExam = false) {
    if (!editingStudent) return;
    try {
      await updateAdminStudent(editingStudent.id, {
        name: editingStudent.name.trim(),
        roll_number: editingStudent.roll_number.trim().toUpperCase(),
        hall_ticket: editingStudent.roll_number.trim().toUpperCase(),
        email: editingStudent.email.trim().toLowerCase(),
        phone: editingStudent.phone.trim(),
        branch: editingStudent.branch.trim().toUpperCase(),
        section: editingStudent.section.trim().toUpperCase(),
        batch: editingStudent.batch.trim(),
        passout_year: Number(editingStudent.passout_year),
        ...(confirmLiveExam ? { confirm_live_exam: true } : {}),
      });
      setEditingStudent(null);
      setMessage({ text: 'Student details updated successfully.', type: 'success' });
      await loadStudents(selectedSectionId ?? undefined, selectedBatchId ?? undefined);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `Confirm Update to Student ${editingStudent.name}`,
          actionDescription: 'Updating this student affects an active or launched live exam.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => submitEditStudent(true),
        });
      } else {
        setMessage({ text: data?.error || 'Failed to update student', type: 'error' });
      }
    }
  }

  async function handleArchiveStudent(student: HierarchyStudent, archived: boolean, confirmLiveExam = false) {
    try {
      const res = await archiveAdminStudent(student.id, archived, confirmLiveExam ? { confirm_live_exam: true } : undefined);
      setMessage({ text: res.data?.message || (archived ? 'Student archived.' : 'Student restored.'), type: 'success' });
      await loadStudents(selectedSectionId ?? undefined, selectedBatchId ?? undefined);
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED') {
        setLiveConfirm({
          actionTitle: `${archived ? 'Archive' : 'Restore'} Student ${student.name}`,
          actionDescription: 'Archiving or restoring this candidate affects one or more live exams.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => handleArchiveStudent(student, archived, true),
        });
      } else {
        setMessage({ text: data?.error || 'Failed to update student archive state', type: 'error' });
      }
    }
  }

  async function handleConfirmDeleteTarget(force = false, confirmLiveExam = false) {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingTarget(true);
    try {
      let res: any;
      if (target.kind === 'year') {
        res = await deleteAcademicYear(target.id, force, confirmLiveExam);
        await loadYearsForCollege(selectedCollegeId);
      } else if (target.kind === 'department') {
        res = await deleteCohort(target.id, force, confirmLiveExam);
        if (selectedYearId) await loadCohortsForYear(selectedCollegeId, selectedYearId);
      } else if (target.kind === 'section') {
        res = await deleteSection(target.id, force, confirmLiveExam);
        if (selectedCohortId) await loadSectionsForCohort(selectedCohortId);
      } else if (target.kind === 'batch') {
        res = await deleteBatch(target.id, force, confirmLiveExam);
        if (selectedSectionId) await loadBatchesForSection(selectedSectionId);
      } else if (target.kind === 'student') {
        res = await deleteAdminStudent(target.id, force, confirmLiveExam);
        await loadStudents(selectedSectionId ?? undefined, selectedBatchId ?? undefined);
      }
      setDeleteTarget(null);
      setMessage({ text: res?.data?.message || `${target.kind} "${target.name}" deleted permanently.`, type: 'success' });
    } catch (err: any) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === 'HAS_LINKED_RECORDS' && !force) {
        setDeleteTarget({
          ...target,
          warning: data.error,
          hasLinkedRecords: true,
        });
      } else if (err?.response?.status === 409 && data?.code === 'LIVE_EXAM_CONFIRMATION_REQUIRED' && !confirmLiveExam) {
        setDeleteTarget(null);
        setLiveConfirm({
          actionTitle: `Confirm Delete ${target.kind.toUpperCase()} (${target.name})`,
          actionDescription: 'Deleting this record impacts an active or launched live exam.',
          affectedExams: data.affected_live_exams || [],
          onProceed: async () => {
            setDeleteTarget(target);
            await handleConfirmDeleteTarget(force, true);
          },
        });
      } else {
        setDeleteTarget(null);
        setMessage({ text: data?.error || `Failed to delete ${target.kind}`, type: 'error' });
      }
    } finally {
      setDeletingTarget(false);
    }
  }

  // Preview Bulk Import & Duplicate Detection
  async function handlePreview() {
    if (!importFile) {
      alert('Please select an Excel (.xlsx/.xls) or CSV file first');
      return;
    }
    setPreviewing(true);
    setPreviewData(null);
    try {
      const res = await previewHierarchyImport(importFile);
      setPreviewData(res.data);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to generate import preview', type: 'error' });
    } finally {
      setPreviewing(false);
    }
  }

  // Bulk Import (Idempotent with Section Auto-Linking & Audit Log)
  async function handleBulkImportSubmit() {
    if (!importFile) {
      alert('Please select an Excel (.xlsx/.xls) or CSV file');
      return;
    }

    setImporting(true);
    setImportResult(null);
    try {
      const res = await bulkImportStudents(importFile, {
        college_id: selectedCollegeId,
        section_id: selectedSectionId || undefined,
        batch_id: selectedBatchId || undefined,
      });
      setImportResult(res.data);
      setMessage({
        text: `Idempotent import completed: ${res.data.summary.inserted} students processed / enrolled.`,
        type: 'success',
      });
      await loadStudents(selectedSectionId ?? undefined, selectedBatchId ?? undefined);
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to process bulk import', type: 'error' });
    } finally {
      setImporting(false);
    }
  }

  // 2FA Setup
  async function handleOpen2fa() {
    setShow2faModal(true);
    setTwoFaStatus('');
    try {
      const res = await setup2FA();
      setTwoFaData(res.data);
    } catch (err: any) {
      setTwoFaStatus(err.response?.data?.error || 'Failed to initiate 2FA setup');
    }
  }

  async function handleVerify2fa() {
    if (!totpCode || totpCode.trim().length !== 6) {
      setTwoFaStatus('Please enter the 6-digit authenticator code');
      return;
    }
    try {
      await verifyAndEnable2FA(totpCode.trim());
      setTwoFaStatus('2FA Successfully Enabled! Your account is now protected with TOTP.');
      setTotpCode('');
    } catch (err: any) {
      setTwoFaStatus(err.response?.data?.error || 'Invalid TOTP code. Please try again.');
    }
  }

  async function handleDisable2fa() {
    if (!totpCode || totpCode.trim().length !== 6) {
      setTwoFaStatus('Enter 6-digit TOTP code to confirm 2FA deactivation');
      return;
    }
    try {
      await disable2FA(totpCode.trim());
      setTwoFaStatus('2FA disabled successfully.');
      setTotpCode('');
    } catch (err: any) {
      setTwoFaStatus(err.response?.data?.error || 'Failed to disable 2FA');
    }
  }

  // Run System Backup
  async function handleRunBackup() {
    try {
      setMessage({ text: 'Exporting all key tables, batch student lists, and exam result sheets...', type: 'info' });
      const res = await downloadSystemBackupZip();
      const blob = new Blob([res.data], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `logicwhilelire_backup_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setMessage({ text: 'System backup package (.zip with CSV, JSON, batch-wise lists, and row-count manifest) downloaded successfully!', type: 'success' });
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Failed to download backup', type: 'error' });
    }
  }

  const visibleYears = academicYears.filter((y) => (showArchived ? true : !y.is_archived));
  const visibleCohorts = cohorts.filter((c) => (showArchived ? true : !c.is_archived));
  const visibleSections = sections.filter((s) => (showArchived ? true : !s.is_archived));
  const visibleBatches = batches.filter((b) => (showArchived ? true : !b.is_archived));

  const [studentPage, setStudentPage] = useState(1);
  const HIERARCHY_PAGE_SIZE = 20;

  const filteredStudents = students
    .filter((s) => {
      if (!showArchived && s.is_archived) return false;
      if (!searchStudent) return true;
      const q = searchStudent.toLowerCase();
      return (
        s.name.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        (s.roll_number && s.roll_number.toLowerCase().includes(q))
      );
    })
    .sort((a, b) =>
      String((a as any).section || '').localeCompare(String((b as any).section || ''), undefined, { numeric: true }) ||
      String((a as any).branch_code || (a as any).branch || '').localeCompare(String((b as any).branch_code || (b as any).branch || '')) ||
      String(a.roll_number || '').localeCompare(String(b.roll_number || ''), undefined, { numeric: true })
    );

  const hierarchyTotalPages = Math.max(1, Math.ceil(filteredStudents.length / HIERARCHY_PAGE_SIZE));
  const safeStudentPage = Math.min(studentPage, hierarchyTotalPages);
  const paginatedStudents = filteredStudents.slice((safeStudentPage - 1) * HIERARCHY_PAGE_SIZE, safeStudentPage * HIERARCHY_PAGE_SIZE);

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="hierarchy" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Top Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-primary)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                Academic Architecture & Roster
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Hierarchy & Student Roster
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                College &rarr; Academic Year &rarr; Cohort (YOP) &rarr; Section &rarr; Batch (Single section &amp; batch assignment model)
              </p>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="btn btn-secondary"
                style={{
                  padding: '8px 14px',
                  borderRadius: 8,
                  fontSize: '0.84rem',
                  borderColor: showArchived ? '#FBBF24' : undefined,
                  color: showArchived ? '#FBBF24' : undefined,
                }}
              >
                {showArchived ? 'Showing Archived + Active' : 'Show Archived'}
              </button>
              <button
                onClick={handleOpen2fa}
                className="btn btn-secondary"
                style={{ padding: '8px 16px', borderRadius: 8, fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: 6 }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconShield size={14} /><span>2FA Security</span></span>
              </button>

              {isSuperAdmin && (
                <button
                  id="download-backup-btn"
                  onClick={handleRunBackup}
                  className="btn btn-secondary"
                  style={{ padding: '8px 16px', borderRadius: 8, fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconDownload size={14} /><span>Download backup now</span></span>
                </button>
              )}
            </div>
          </div>

          {/* Flash Notification */}
          {message && (
            <div
              style={{
                padding: '12px 16px',
                borderRadius: 8,
                marginBottom: 20,
                fontSize: '0.88rem',
                fontWeight: 600,
                background:
                  message.type === 'success'
                    ? 'rgba(16, 185, 129, 0.15)'
                    : message.type === 'error'
                    ? 'rgba(239, 68, 68, 0.15)'
                    : 'rgba(59, 130, 246, 0.15)',
                color:
                  message.type === 'success'
                    ? '#34D399'
                    : message.type === 'error'
                    ? '#F87171'
                    : '#60A5FA',
                border:
                  message.type === 'success'
                    ? '1px solid rgba(16, 185, 129, 0.3)'
                    : message.type === 'error'
                    ? '1px solid rgba(239, 68, 68, 0.3)'
                    : '1px solid rgba(59, 130, 246, 0.3)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span>{message.text}</span>
              <button onClick={() => setMessage(null)} style={{ background: "transparent", border: "none", color: "inherit", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={14} /></button>
            </div>
          )}

          {/* College Selector (Scoped for Inspector, Selectable for Super Admin) */}
          <div
            className="card"
            style={{
              padding: '18px 24px',
              borderRadius: 12,
              background: 'rgba(15, 23, 42, 0.65)',
              border: '1px solid var(--color-border)',
              marginBottom: 24,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <div style={{ display: 'inline-flex', padding: 10, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)' }}><IconBuilding size={28} color="#38BDF8" /></div>
              <div>
                <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-primary)', fontWeight: 800 }}>
                  Active College Scope
                </div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#FFFFFF' }}>
                  {(() => {
                    const activeCol = colleges.find((c) => c.id === selectedCollegeId);
                    return activeCol ? `${activeCol.college_name || activeCol.name}${activeCol.college_code || activeCol.code ? ` (${activeCol.college_code || activeCol.code})` : ''}` : `College #${selectedCollegeId}`;
                  })()}
                  {isInspector && (
                    <span style={{ marginLeft: 8, fontSize: '0.72rem', background: '#EAB308', color: '#000', padding: '2px 8px', borderRadius: 12, fontWeight: 700 }}>
                      INSPECTOR ENFORCED
                    </span>
                  )}
                </div>
              </div>
            </div>

            {isSuperAdmin && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <label style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>Switch College:</label>
                <select
                  value={selectedCollegeId}
                  onChange={(e) => {
                    const nextId = Number(e.target.value);
                    setSearchParams(nextId ? { college: String(nextId) } : {});
                    handleSelectCollege(nextId);
                  }}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    background: 'rgba(30, 41, 59, 0.8)',
                    color: '#FFF',
                    border: '1px solid var(--color-border)',
                    fontSize: '0.85rem',
                    fontWeight: 600,
                  }}
                >
                  {colleges.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.college_name || c.name} ({c.college_code || c.code})
                    </option>
                  ))}
                </select>
                <Link
                  to="/admin/colleges"
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    background: '#002147',
                    border: '1.5px solid #EAA812',
                    color: '#EAA812',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  Manage Colleges
                </Link>
              </div>
            )}
          </div>

          {/* 4-Step Interactive Breadcrumb Ribbon: Year -> Cohort -> Section -> Batch */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16, marginBottom: 28 }}>
            {/* 1. Academic Year */}
            <div
              className="card"
              style={{
                padding: '16px 20px',
                borderRadius: 12,
                background: 'rgba(15, 23, 42, 0.5)',
                border: selectedYearId ? '1.5px solid #EAA812' : '1px solid var(--color-border)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 800, color: '#EAA812', letterSpacing: '0.05em' }}>
                  1. Academic Year
                </span>
                <button
                  onClick={() => setShowAddYearModal(true)}
                  style={{
                    padding: '2px 8px',
                    fontSize: '0.72rem',
                    borderRadius: 6,
                    background: 'rgba(234, 168, 18, 0.2)',
                    border: '1px solid rgba(234, 168, 18, 0.4)',
                    color: '#FDE68A',
                    cursor: 'pointer',
                    fontWeight: 700,
                  }}
                >
                  + Add Year
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                {visibleYears.map((y) => (
                  <div
                    key={y.id}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: selectedYearId === y.id ? 'rgba(234, 168, 18, 0.2)' : 'rgba(30, 41, 59, 0.3)',
                      border: selectedYearId === y.id ? '1px solid #EAA812' : '1px solid transparent',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      opacity: y.is_archived ? 0.65 : 1,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectYear(y.id)}
                      style={{
                        flex: 1,
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        fontSize: '0.84rem',
                        fontWeight: selectedYearId === y.id ? 700 : 500,
                        color: selectedYearId === y.id ? '#FFFFFF' : 'var(--color-text-muted)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>{y.year_name}</span>
                      {y.is_archived ? (
                        <span style={{ fontSize: '0.62rem', background: 'rgba(245,158,11,0.2)', color: '#FBBF24', padding: '1px 5px', borderRadius: 6, fontWeight: 700 }}>Archived</span>
                      ) : y.is_current ? (
                        <span style={{ fontSize: '0.62rem', background: '#10B981', color: '#000', padding: '1px 5px', borderRadius: 6, fontWeight: 700 }}>Active</span>
                      ) : null}
                    </button>
                    {isSuperAdmin && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button type="button" title="View Academic Year" onClick={() => setViewingNode({ kind: 'year', item: y })} style={{ background: 'none', border: 'none', color: '#38BDF8', cursor: 'pointer', padding: 2 }}><IconEye size={13} /></button>
                        <button type="button" title="Edit Academic Year" onClick={() => setEditingNode({ kind: 'year', id: y.id, name: y.year_name })} style={{ background: 'none', border: 'none', color: '#FBBF24', cursor: 'pointer', padding: 2 }}><IconEdit size={13} /></button>
                        <button type="button" title={y.is_archived ? 'Restore Year' : 'Archive Year'} onClick={() => handleArchiveNode('year', y, !y.is_archived)} style={{ background: 'none', border: 'none', color: y.is_archived ? '#34D399' : '#FB923C', fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', padding: '1px 4px' }}>{y.is_archived ? 'Rest' : 'Arch'}</button>
                        <button type="button" title="Delete Academic Year" onClick={() => setDeleteTarget({ kind: 'year', id: String(y.id), name: y.year_name || String(y.id) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 2 }}><IconTrash size={13} /></button>
                      </div>
                    )}
                  </div>
                ))}
                {visibleYears.length === 0 && <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)' }}>No academic years defined yet.</div>}
              </div>
            </div>

            {/* 2. Department / Cohort (YOP) */}
            <div
              className="card"
              style={{
                padding: '16px 20px',
                borderRadius: 12,
                background: 'rgba(15, 23, 42, 0.5)',
                border: selectedCohortId ? '1px solid rgba(139, 92, 246, 0.4)' : '1px solid var(--color-border)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 800, color: '#A78BFA', letterSpacing: '0.05em' }}>
                  2. Dept / Cohort (YOP)
                </span>
                <button
                  disabled={!selectedYearId}
                  onClick={() => setShowAddCohortModal(true)}
                  style={{
                    padding: '2px 8px',
                    fontSize: '0.72rem',
                    borderRadius: 6,
                    background: 'rgba(139, 92, 246, 0.2)',
                    border: '1px solid rgba(139, 92, 246, 0.4)',
                    color: '#C4B5FD',
                    cursor: selectedYearId ? 'pointer' : 'not-allowed',
                    opacity: selectedYearId ? 1 : 0.4,
                    fontWeight: 700,
                  }}
                >
                  + Add Dept/Cohort
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                {visibleCohorts.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: selectedCohortId === c.id ? 'rgba(139, 92, 246, 0.2)' : 'rgba(30, 41, 59, 0.3)',
                      border: selectedCohortId === c.id ? '1px solid #8B5CF6' : '1px solid transparent',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      opacity: c.is_archived ? 0.65 : 1,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectCohort(c.id)}
                      style={{
                        flex: 1,
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        fontSize: '0.84rem',
                        fontWeight: selectedCohortId === c.id ? 700 : 500,
                        color: selectedCohortId === c.id ? '#FFFFFF' : 'var(--color-text-muted)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span>{c.cohort_name}</span>
                        {c.is_archived && <span style={{ fontSize: '0.62rem', background: 'rgba(245,158,11,0.2)', color: '#FBBF24', padding: '1px 5px', borderRadius: 6, fontWeight: 700 }}>Archived</span>}
                      </span>
                      <span style={{ fontSize: '0.7rem', color: '#94A3B8' }}>
                        {c.degree || 'B.Tech'} • {c.branch || 'CSE'} • YOP {c.yop}
                      </span>
                    </button>
                    {isSuperAdmin && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button type="button" title="View Department/Cohort" onClick={() => setViewingNode({ kind: 'department', item: c })} style={{ background: 'none', border: 'none', color: '#38BDF8', cursor: 'pointer', padding: 2 }}><IconEye size={13} /></button>
                        <button type="button" title="Edit Department/Cohort" onClick={() => setEditingNode({ kind: 'department', id: c.id, name: c.cohort_name || c.name || '', degree: c.degree || 'B.Tech', branch: c.branch || 'CSE', yop: c.yop || 2026 })} style={{ background: 'none', border: 'none', color: '#FBBF24', cursor: 'pointer', padding: 2 }}><IconEdit size={13} /></button>
                        <button type="button" title={c.is_archived ? 'Restore Dept' : 'Archive Dept'} onClick={() => handleArchiveNode('department', c, !c.is_archived)} style={{ background: 'none', border: 'none', color: c.is_archived ? '#34D399' : '#FB923C', fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', padding: '1px 4px' }}>{c.is_archived ? 'Rest' : 'Arch'}</button>
                        <button type="button" title="Delete Department/Cohort" onClick={() => setDeleteTarget({ kind: 'department', id: String(c.id), name: c.cohort_name || c.name || String(c.id) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 2 }}><IconTrash size={13} /></button>
                      </div>
                    )}
                  </div>
                ))}
                {visibleCohorts.length === 0 && <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)' }}>Select a year to view departments/cohorts.</div>}
              </div>
            </div>

            {/* 3. Section */}
            <div
              className="card"
              style={{
                padding: '16px 20px',
                borderRadius: 12,
                background: 'rgba(15, 23, 42, 0.5)',
                border: selectedSectionId ? '1px solid rgba(236, 72, 153, 0.4)' : '1px solid var(--color-border)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 800, color: '#F472B6', letterSpacing: '0.05em' }}>
                  3. Section
                </span>
                <button
                  disabled={!selectedCohortId}
                  onClick={() => setShowAddSectionModal(true)}
                  style={{
                    padding: '2px 8px',
                    fontSize: '0.72rem',
                    borderRadius: 6,
                    background: 'rgba(236, 72, 153, 0.2)',
                    border: '1px solid rgba(236, 72, 153, 0.4)',
                    color: '#FBCFE8',
                    cursor: selectedCohortId ? 'pointer' : 'not-allowed',
                    opacity: selectedCohortId ? 1 : 0.4,
                    fontWeight: 700,
                  }}
                >
                  + Add Section
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                {visibleSections.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: selectedSectionId === s.id ? 'rgba(236, 72, 153, 0.2)' : 'rgba(30, 41, 59, 0.3)',
                      border: selectedSectionId === s.id ? '1px solid #EC4899' : '1px solid transparent',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      opacity: s.is_archived ? 0.65 : 1,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectSection(s.id)}
                      style={{
                        flex: 1,
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        fontSize: '0.84rem',
                        fontWeight: selectedSectionId === s.id ? 700 : 500,
                        color: selectedSectionId === s.id ? '#FFFFFF' : 'var(--color-text-muted)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>Section {s.section_name}</span>
                      {s.is_archived && <span style={{ fontSize: '0.62rem', background: 'rgba(245,158,11,0.2)', color: '#FBBF24', padding: '1px 5px', borderRadius: 6, fontWeight: 700 }}>Archived</span>}
                    </button>
                    {isSuperAdmin && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button type="button" title="View Section" onClick={() => setViewingNode({ kind: 'section', item: s })} style={{ background: 'none', border: 'none', color: '#38BDF8', cursor: 'pointer', padding: 2 }}><IconEye size={13} /></button>
                        <button type="button" title="Edit Section" onClick={() => setEditingNode({ kind: 'section', id: s.id, name: s.section_name || s.name || '', room_number: (s as any).room_number || '', capacity: Number((s as any).capacity || 60) })} style={{ background: 'none', border: 'none', color: '#FBBF24', cursor: 'pointer', padding: 2 }}><IconEdit size={13} /></button>
                        <button type="button" title={s.is_archived ? 'Restore Section' : 'Archive Section'} onClick={() => handleArchiveNode('section', s, !s.is_archived)} style={{ background: 'none', border: 'none', color: s.is_archived ? '#34D399' : '#FB923C', fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', padding: '1px 4px' }}>{s.is_archived ? 'Rest' : 'Arch'}</button>
                        <button type="button" title="Delete Section" onClick={() => setDeleteTarget({ kind: 'section', id: String(s.id), name: s.section_name || s.name || String(s.id) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 2 }}><IconTrash size={13} /></button>
                      </div>
                    )}
                  </div>
                ))}
                {visibleSections.length === 0 && <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)' }}>Select a cohort to view sections.</div>}
              </div>
            </div>

            {/* 4. Batch */}
            <div
              className="card"
              style={{
                padding: '16px 20px',
                borderRadius: 12,
                background: 'rgba(15, 23, 42, 0.5)',
                border: selectedBatchId ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid var(--color-border)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 800, color: '#34D399', letterSpacing: '0.05em' }}>
                  4. Batch
                </span>
                <button
                  disabled={!selectedSectionId}
                  onClick={() => setShowAddBatchModal(true)}
                  style={{
                    padding: '2px 8px',
                    fontSize: '0.72rem',
                    borderRadius: 6,
                    background: 'rgba(16, 185, 129, 0.2)',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    color: '#A7F3D0',
                    cursor: selectedSectionId ? 'pointer' : 'not-allowed',
                    opacity: selectedSectionId ? 1 : 0.4,
                    fontWeight: 700,
                  }}
                >
                  + Add Batch
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                {visibleBatches.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: selectedBatchId === b.id ? 'rgba(16, 185, 129, 0.2)' : 'rgba(30, 41, 59, 0.3)',
                      border: selectedBatchId === b.id ? '1px solid #10B981' : '1px solid transparent',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      opacity: b.is_archived ? 0.65 : 1,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectBatch(b.id)}
                      style={{
                        flex: 1,
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        fontSize: '0.84rem',
                        fontWeight: selectedBatchId === b.id ? 700 : 500,
                        color: selectedBatchId === b.id ? '#FFFFFF' : 'var(--color-text-muted)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>Batch {b.batch_name}</span>
                      {b.is_archived && <span style={{ fontSize: '0.62rem', background: 'rgba(245,158,11,0.2)', color: '#FBBF24', padding: '1px 5px', borderRadius: 6, fontWeight: 700 }}>Archived</span>}
                    </button>
                    {isSuperAdmin && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button type="button" title="View Batch" onClick={() => setViewingNode({ kind: 'batch', item: b })} style={{ background: 'none', border: 'none', color: '#38BDF8', cursor: 'pointer', padding: 2 }}><IconEye size={13} /></button>
                        <button type="button" title="Edit Batch" onClick={() => setEditingNode({ kind: 'batch', id: b.id, name: b.batch_name || b.name || '', capacity: b.capacity || b.max_students || 40 })} style={{ background: 'none', border: 'none', color: '#FBBF24', cursor: 'pointer', padding: 2 }}><IconEdit size={13} /></button>
                        <button type="button" title={b.is_archived ? 'Restore Batch' : 'Archive Batch'} onClick={() => handleArchiveNode('batch', b, !b.is_archived)} style={{ background: 'none', border: 'none', color: b.is_archived ? '#34D399' : '#FB923C', fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', padding: '1px 4px' }}>{b.is_archived ? 'Rest' : 'Arch'}</button>
                        <button type="button" title="Delete Batch" onClick={() => setDeleteTarget({ kind: 'batch', id: String(b.id), name: b.batch_name || b.name || String(b.id) })} style={{ background: 'none', border: 'none', color: '#F87171', cursor: 'pointer', padding: 2 }}><IconTrash size={13} /></button>
                      </div>
                    )}
                  </div>
                ))}
                {visibleBatches.length === 0 && <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)' }}>Select a section to view batches.</div>}
              </div>
            </div>
          </div>

          {/* Student Roster in Active Batch */}
          <div
            className="card"
            style={{
              padding: '24px',
              borderRadius: 12,
              background: 'rgba(15, 23, 42, 0.7)',
              border: '1px solid var(--color-border)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 14 }}>
              <div>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 800, color: '#FFF', margin: 0 }}>
                  Assigned Student Roster
                </h2>
                <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                  Section:{' '}
                  <strong style={{ color: '#FFF' }}>
                    {sections.find((s) => s.id === selectedSectionId)?.section_name || 'None'}
                  </strong>{' '}
                  • Batch:{' '}
                  <strong style={{ color: '#FFF' }}>
                    {batches.find((b) => b.id === selectedBatchId)?.batch_name || 'None'}
                  </strong>{' '}
                  ({filteredStudents.length} Students)
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  disabled={!selectedBatchId}
                  onClick={() => setShowAddStudentModal(true)}
                  className="btn btn-primary"
                  style={{ padding: '8px 16px', borderRadius: 8, fontSize: '0.84rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconUsers size={14} /><span>Add Student</span></span>
                </button>

                <button
                  disabled={!selectedBatchId}
                  onClick={() => setShowBulkImportModal(true)}
                  className="btn btn-secondary"
                  style={{ padding: '8px 16px', borderRadius: 8, fontSize: '0.84rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconDownload size={14} /><span>Bulk Import (CSV/Excel)</span></span>
                </button>

                {selectedBatchId && (
                  <>
                    <a
                      href={exportBatchStudentsUrl(selectedBatchId, 'xlsx')}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-secondary"
                      style={{ padding: '8px 16px', borderRadius: 8, fontSize: '0.84rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconFileText size={14} /><span>Export Batch (Excel)</span></span>
                    </a>
                    <a
                      href={exportBatchStudentsUrl(selectedBatchId, 'csv')}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-secondary"
                      style={{ padding: '8px 14px', borderRadius: 8, fontSize: '0.84rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconDownload size={14} /><span>CSV</span></span>
                    </a>
                  </>
                )}
              </div>
            </div>

            <PortalTableToolbar
              searchValue={searchStudent}
              onSearchChange={(val) => { setSearchStudent(val); setStudentPage(1); }}
              searchPlaceholder="Search student by name, roll, or email..."
              totalItems={students.length}
              filteredItems={filteredStudents.length}
              page={safeStudentPage}
              pageSize={HIERARCHY_PAGE_SIZE}
              itemLabel="students"
              hasActiveFilters={showArchived}
              onResetFilters={() => { setSearchStudent(''); setStudentPage(1); }}
            />

            {/* Students Table */}
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left', color: 'var(--color-text-muted)' }}>
                    <th style={{ padding: '12px 14px' }}>Roll / Hall Ticket</th>
                    <th style={{ padding: '12px 14px' }}>Student Name</th>
                    <th style={{ padding: '12px 14px' }}>Email Address</th>
                    <th style={{ padding: '12px 14px' }}>Section & Batch</th>
                    <th style={{ padding: '12px 14px' }}>First-Login Status</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedStudents.map((st) => (
                    <tr key={st.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)' }}>
                      <td style={{ padding: '12px 14px', fontWeight: 700, color: '#60A5FA', fontFamily: 'monospace' }}>
                        {st.roll_number || st.hall_ticket || '—'}
                      </td>
                      <td style={{ padding: '12px 14px', fontWeight: 600, color: '#FFFFFF' }}>{st.name}</td>
                      <td style={{ padding: '12px 14px', color: 'var(--color-text-muted)' }}>{st.email}</td>
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ background: 'rgba(59, 130, 246, 0.1)', color: '#93C5FD', padding: '2px 8px', borderRadius: 6, fontSize: '0.75rem', marginRight: 6 }}>
                          Sec {sections.find((s) => s.id === st.section_id)?.section_name || st.section_id}
                        </span>
                        <span style={{ background: 'rgba(16, 185, 129, 0.1)', color: '#6EE7B7', padding: '2px 8px', borderRadius: 6, fontSize: '0.75rem' }}>
                          Batch {batches.find((b) => b.id === st.batch_id)?.batch_name || st.batch_id}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        {st.must_change_password ? (
                          <span style={{ background: 'rgba(234, 179, 8, 0.15)', color: '#FACC15', padding: '3px 8px', borderRadius: 12, fontSize: '0.72rem', fontWeight: 700 }}>
                            Pending Password Change
                          </span>
                        ) : (
                          <span style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34D399', padding: '3px 8px', borderRadius: 12, fontSize: '0.72rem', fontWeight: 700 }}>
                            Password Set
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => setViewingStudent(st)}
                            style={{
                              padding: '4px 8px',
                              borderRadius: 6,
                              background: 'rgba(56, 189, 248, 0.14)',
                              border: '1px solid rgba(56, 189, 248, 0.3)',
                              color: '#38BDF8',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            <IconEye size={12} /> View
                          </button>
                          {isSuperAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditingStudent({
                                  id: st.id,
                                  name: st.name || '',
                                  roll_number: st.roll_number || st.hall_ticket || '',
                                  email: st.email || '',
                                  phone: st.phone || (st as any).contact_number || '',
                                  branch: (st as any).branch || (st as any).branch_code || 'CSE',
                                  section: String((st as any).section || 'A'),
                                  batch: String((st as any).batch || 'Batch 1'),
                                  passout_year: Number((st as any).passout_year || (st as any).year_of_passing || 2026),
                                })}
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  background: 'rgba(234, 179, 8, 0.14)',
                                  border: '1px solid rgba(234, 179, 8, 0.35)',
                                  color: '#FBBF24',
                                  fontSize: '0.74rem',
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
                                onClick={() => handleArchiveStudent(st, !st.is_archived)}
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  background: st.is_archived ? 'rgba(16, 185, 129, 0.14)' : 'rgba(249, 115, 22, 0.14)',
                                  border: st.is_archived ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(249, 115, 22, 0.35)',
                                  color: st.is_archived ? '#34D399' : '#FB923C',
                                  fontSize: '0.74rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {st.is_archived ? 'Restore' : 'Archive'}
                              </button>
                              <button
                                onClick={() => handleResetStudentPassword(st)}
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: 6,
                                  background: 'rgba(239, 68, 68, 0.15)',
                                  border: '1px solid rgba(239, 68, 68, 0.3)',
                                  color: '#F87171',
                                  fontSize: '0.74rem',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Reset Pass
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget({ kind: 'student', id: st.id, name: `${st.name} (${st.roll_number || st.hall_ticket})` })}
                                title="Delete student permanently and remove all linked exam records"
                                style={{
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  background: 'rgba(220, 38, 38, 0.18)',
                                  border: '1px solid rgba(239, 68, 68, 0.45)',
                                  color: '#FCA5A5',
                                  fontSize: '0.74rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                }}
                              >
                                <IconTrash size={12} /> Delete
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredStudents.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: '32px 14px', textAlign: 'center', color: 'var(--color-text-faint)' }}>
                        No students enrolled in this batch yet. Click "Add Student" or "Bulk Import" to populate.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={safeStudentPage}
              pageSize={HIERARCHY_PAGE_SIZE}
              totalItems={filteredStudents.length}
              onPageChange={setStudentPage}
              itemLabel="students"
            />
          </div>

          {/* Modal: Add Year */}
          {showAddYearModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 420, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)' }}>
                <h3 style={{ margin: '0 0 16px 0', fontSize: '1.2rem', color: '#FFF' }}>Add Academic Year</h3>
                
                {/* Quick Presets for 2026, 2021, etc. */}
                <div style={{ marginBottom: 14 }}>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: '#EAA812', fontWeight: 700, marginBottom: 6 }}>
                    Quick Dynamic Year Presets (Pre-Junior, 1st–4th, Previous, 2026–2032+):
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {[
                      '2025',
                      '2026',
                      '2027',
                      '2028',
                      '2029',
                      '2030',
                      '2031',
                      '2032',
                      '2025-2026',
                      '2026-2027',
                      '2027-2028',
                      'Pre-Junior',
                      'Previous Year',
                      'Previous-to-Previous Year',
                    ].map((yr) => (
                      <button
                        key={yr}
                        type="button"
                        onClick={() => setYearName(yr)}
                        style={{
                          padding: '5px 12px',
                          fontSize: '0.8rem',
                          borderRadius: 6,
                          background: yearName === yr ? '#002147' : '#1E293B',
                          color: yearName === yr ? '#FFFFFF' : '#CBD5E1',
                          border: yearName === yr ? '1.5px solid #EAA812' : '1px solid rgba(255,255,255,0.1)',
                          cursor: 'pointer',
                          fontWeight: yearName === yr ? 800 : 500,
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {yr}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>Year Name (Custom or Selected)</label>
                  <input
                    type="text"
                    value={yearName}
                    onChange={(e) => setYearName(e.target.value)}
                    placeholder="2026 or 2025-2026"
                    style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={() => setShowAddYearModal(false)} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Cancel</button>
                  <button onClick={handleCreateYear} className="btn btn-primary" style={{ padding: '8px 16px', background: '#002147', border: '1px solid #EAA812', color: '#FFF' }}>Save Year</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Add Cohort */}
          {showAddCohortModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 440, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)' }}>
                <h3 style={{ margin: '0 0 16px 0', fontSize: '1.2rem', color: '#FFF' }}>Add Cohort</h3>
                <div style={{ marginBottom: 14 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>Cohort Name</label>
                  <input
                    type="text"
                    value={cohortName}
                    onChange={(e) => setCohortName(e.target.value)}
                    placeholder={`${cohortDegree || 'B.Tech'} ${cohortBranch || 'CSE'} - ${cohortYop} Batch`}
                    style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.1fr 1.1fr', gap: 10, marginBottom: 16 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>YOP</label>
                    <input
                      type="number"
                      value={cohortYop}
                      onChange={(e) => setCohortYop(Number(e.target.value))}
                      style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>Course / Program</label>
                    <select
                      value={COURSE_OPTIONS.some((c) => c.value === cohortDegree) ? cohortDegree : 'CUSTOM'}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === 'CUSTOM') {
                          setCohortDegree('');
                          return;
                        }
                        setCohortDegree(val);
                        const matchingBranches = getBranchesForCourse(val);
                        const nextBranch = matchingBranches[0]?.code || 'CSE';
                        setCohortBranch(nextBranch);
                        if (!cohortName.trim() || COURSE_OPTIONS.some((c) => cohortName.startsWith(c.value))) {
                          setCohortName(`${val} ${nextBranch} - ${cohortYop} Batch`);
                        }
                      }}
                      style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    >
                      {COURSE_OPTIONS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label} — {c.fullName}
                        </option>
                      ))}
                      <option value="CUSTOM">Custom Course...</option>
                    </select>
                    {!COURSE_OPTIONS.some((c) => c.value === cohortDegree) && (
                      <input
                        type="text"
                        value={cohortDegree}
                        onChange={(e) => setCohortDegree(e.target.value)}
                        placeholder="Enter course (e.g. Ph.D)"
                        style={{ width: '100%', marginTop: 6, padding: '8px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)', fontSize: '0.82rem' }}
                      />
                    )}
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>Branch / Specialization</label>
                    {(() => {
                      const availableBranches = getBranchesForCourse(cohortDegree);
                      const isKnown = availableBranches.some((b) => b.code === cohortBranch);
                      return (
                        <>
                          <select
                            value={isKnown ? cohortBranch : 'CUSTOM'}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === 'CUSTOM') {
                                setCohortBranch('');
                                return;
                              }
                              setCohortBranch(val);
                              if (!cohortName.trim() || COURSE_OPTIONS.some((c) => cohortName.startsWith(c.value))) {
                                setCohortName(`${cohortDegree || 'B.Tech'} ${val} - ${cohortYop} Batch`);
                              }
                            }}
                            style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                          >
                            {availableBranches.map((b) => (
                              <option key={b.code} value={b.code}>
                                {b.code} — {b.label}
                              </option>
                            ))}
                            <option value="CUSTOM">Custom Branch...</option>
                          </select>
                          {!isKnown && (
                            <input
                              type="text"
                              value={cohortBranch}
                              onChange={(e) => setCohortBranch(e.target.value.toUpperCase())}
                              placeholder="Enter branch code"
                              style={{ width: '100%', marginTop: 6, padding: '8px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)', fontSize: '0.82rem' }}
                            />
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={() => setShowAddCohortModal(false)} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Cancel</button>
                  <button onClick={handleCreateCohort} className="btn btn-primary" style={{ padding: '8px 16px', background: '#002147', border: '1px solid #EAA812', color: '#FFF' }}>Save Cohort</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Add Section */}
          {showAddSectionModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 520, maxWidth: '94vw', padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)' }}>
                <h3 style={{ margin: '0 0 10px 0', fontSize: '1.2rem', color: '#FFF' }}>Add College Section(s)</h3>
                {(() => {
                  const activeCohort = cohorts.find((c) => c.id === selectedCohortId);
                  const presets = buildSectionChoices([], activeCohort?.branch);
                  const existingUpper = new Set(
                    sections.map((s) => String(s.section_name || s.name || '').trim().toUpperCase())
                  );
                  const currentTokens = sectionName
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean);
                  const selectedUpper = new Set(currentTokens.map((t) => t.toUpperCase()));
                  const togglePreset = (preset: string) => {
                    if (existingUpper.has(preset.toUpperCase())) return;
                    const existsInInput = selectedUpper.has(preset.toUpperCase());
                    const nextTokens = existsInInput
                      ? currentTokens.filter((t) => t.toUpperCase() !== preset.toUpperCase())
                      : [...currentTokens, preset];
                    setSectionName(nextTokens.join(', '));
                  };
                  return (
                    <>
                      {activeCohort && (
                        <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginBottom: 12 }}>
                          Cohort: <strong style={{ color: '#FDE68A' }}>{activeCohort.degree || 'B.Tech'} • {activeCohort.branch || 'CSE'}</strong> (YOP {activeCohort.yop})
                        </div>
                      )}
                      <div style={{ marginBottom: 14 }}>
                        <label style={{ display: 'block', fontSize: '0.78rem', color: '#EAA812', fontWeight: 700, marginBottom: 6 }}>
                          Quick Section Presets (click multiple to add in batch):
                        </label>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          {presets.map((s) => {
                            const alreadyExists = existingUpper.has(s.toUpperCase());
                            const isPicked = selectedUpper.has(s.toUpperCase());
                            return (
                              <button
                                key={s}
                                type="button"
                                disabled={alreadyExists}
                                onClick={() => togglePreset(s)}
                                title={alreadyExists ? `${s} already added` : `Click to toggle ${s}`}
                                style={{
                                  padding: '5px 12px',
                                  fontSize: '0.8rem',
                                  borderRadius: 6,
                                  background: alreadyExists ? 'rgba(16,185,129,0.12)' : isPicked ? '#002147' : '#1E293B',
                                  color: alreadyExists ? '#6EE7B7' : isPicked ? '#FFFFFF' : '#CBD5E1',
                                  border: alreadyExists
                                    ? '1px solid rgba(16,185,129,0.35)'
                                    : isPicked
                                      ? '1.5px solid #EAA812'
                                      : '1px solid rgba(255,255,255,0.1)',
                                  cursor: alreadyExists ? 'not-allowed' : 'pointer',
                                  fontWeight: isPicked || alreadyExists ? 700 : 500,
                                  opacity: alreadyExists ? 0.72 : 1,
                                  transition: 'all 0.15s ease',
                                }}
                              >
                                {alreadyExists ? `${s} ✓` : s}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  );
                })()}

                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>
                    Section Name(s) — comma-separated for multiple
                  </label>
                  <input
                    type="text"
                    value={sectionName}
                    onChange={(e) => setSectionName(e.target.value)}
                    placeholder="e.g. E, F, G, H or CSE-E"
                    style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={() => setShowAddSectionModal(false)} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Cancel</button>
                  <button onClick={handleCreateSection} className="btn btn-primary" style={{ padding: '8px 16px', background: '#002147', border: '1px solid #EAA812', color: '#FFF' }}>Save Section</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Add Batch */}
          {showAddBatchModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 400, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)' }}>
                <h3 style={{ margin: '0 0 16px 0', fontSize: '1.2rem', color: '#FFF' }}>Add Batch</h3>
                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>Batch Name (e.g. 1, 2, B1)</label>
                  <input
                    type="text"
                    value={batchName}
                    onChange={(e) => setBatchName(e.target.value)}
                    placeholder="1"
                    style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={() => setShowAddBatchModal(false)} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Cancel</button>
                  <button onClick={handleCreateBatch} className="btn btn-primary" style={{ padding: '8px 16px' }}>Save Batch</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Add Single Student */}
          {showAddStudentModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 460, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)' }}>
                <h3 style={{ margin: '0 0 10px 0', fontSize: '1.2rem', color: '#FFF' }}>Add Student</h3>
                {(() => {
                  const activeCohort = cohorts.find((c) => c.id === selectedCohortId);
                  return (
                    <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginBottom: 14, lineHeight: 1.5 }}>
                      {activeCohort && (
                        <div>
                          Course / Branch: <strong style={{ color: '#FDE68A' }}>{activeCohort.degree || 'B.Tech'} • {activeCohort.branch || 'CSE'}</strong> (YOP {activeCohort.yop})
                        </div>
                      )}
                      <div>
                        Section: <strong>{sections.find((s) => s.id === selectedSectionId)?.section_name}</strong> | Batch: <strong>{batches.find((b) => b.id === selectedBatchId)?.batch_name}</strong>
                      </div>
                    </div>
                  );
                })()}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 18 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Roll Number / Hall Ticket *</label>
                    <input
                      type="text"
                      value={studentForm.roll_number}
                      onChange={(e) => setStudentForm({ ...studentForm, roll_number: e.target.value })}
                      placeholder="2201A0599"
                      style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Full Name *</label>
                    <input
                      type="text"
                      value={studentForm.name}
                      onChange={(e) => setStudentForm({ ...studentForm, name: e.target.value })}
                      placeholder="Student Full Name"
                      style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Email Address *</label>
                    <input
                      type="email"
                      value={studentForm.email}
                      onChange={(e) => setStudentForm({ ...studentForm, email: e.target.value })}
                      placeholder="student@college.edu"
                      style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Mobile Number (Optional)</label>
                    <input
                      type="tel"
                      value={studentForm.phone}
                      onChange={(e) => setStudentForm({ ...studentForm, phone: e.target.value })}
                      placeholder="9876543210"
                      style={{ width: '100%', padding: '10px', borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={() => setShowAddStudentModal(false)} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Cancel</button>
                  <button onClick={handleCreateStudent} className="btn btn-primary" style={{ padding: '8px 16px' }}>Enroll & Send Welcome Email</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Bulk Import */}
          {showBulkImportModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 520, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)' }}>
                <h3 style={{ margin: '0 0 10px 0', fontSize: '1.25rem', color: '#FFF' }}>Bulk Import Students (Excel / CSV)</h3>
                <p style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)', margin: '0 0 16px 0', lineHeight: 1.5 }}>
                  Upload an Excel (.xlsx/.xls) or CSV spreadsheet containing columns: <code>roll_number</code>, <code>name</code>, <code>email</code>.
                  Each student will be enrolled in the active Section and Batch, assigned a temporary password, and sent a welcome email.
                </p>

                <div
                  style={{
                    border: '2px dashed var(--color-border)',
                    borderRadius: 10,
                    padding: 24,
                    textAlign: 'center',
                    marginBottom: 16,
                    cursor: 'pointer',
                    background: 'rgba(30, 41, 59, 0.4)',
                  }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <input
                    type="file"
                    ref={fileInputRef}
                    accept=".csv, .xlsx, .xls"
                    style={{ display: 'none' }}
                    onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                  />
                  <div style={{ display: 'inline-flex', padding: 12, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)', marginBottom: 8 }}><IconFileText size={32} color="#38BDF8" /></div>
                  <div style={{ fontSize: '0.9rem', color: '#FFF', fontWeight: 600 }}>
                    {importFile ? importFile.name : 'Click to select spreadsheet (.xlsx, .csv)'}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                  <button
                    type="button"
                    disabled={!importFile || previewing || importing}
                    onClick={handlePreview}
                    className="btn btn-secondary"
                    style={{ flex: 1, padding: '9px 14px' }}
                  >
                    {previewing ? 'Analyzing...' : 'Preview & Validate Spreadsheet'}
                  </button>
                </div>

                {/* Validation Preview & Duplicate Detection Report */}
                {previewData && (
                  <div style={{ padding: 14, background: 'rgba(30, 41, 59, 0.7)', border: '1px solid var(--color-border)', borderRadius: 10, marginBottom: 16 }}>
                    <div style={{ display: 'flex', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                      <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.15)', color: '#34D399', fontSize: '0.78rem', fontWeight: 700 }}>
                        {previewData.valid_count ?? previewData.preview?.length ?? 0} Valid Rows
                      </span>
                      <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.15)', color: '#FBBF24', fontSize: '0.78rem', fontWeight: 700 }}>
                        {previewData.duplicate_count ?? previewData.duplicates?.length ?? 0} Duplicates (Idempotent update)
                      </span>
                      {previewData.error_count > 0 && (
                        <span style={{ padding: '3px 8px', borderRadius: 4, background: 'rgba(239, 68, 68, 0.15)', color: '#F87171', fontSize: '0.78rem', fontWeight: 700 }}>
                          {previewData.error_count} Invalid
                        </span>
                      )}
                    </div>

                    <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginBottom: 8 }}>
                      <em>Roster rows will auto-link students to the right section without manual assignment.</em>
                    </div>

                    {previewData.duplicates?.length > 0 && (
                      <div style={{ fontSize: '0.74rem', color: '#FCD34D', marginBottom: 6 }}>
                        Duplicate notice: {previewData.duplicates.length} students already exist and will be idempotently updated.
                      </div>
                    )}

                    {previewData.errors?.length > 0 && (
                      <div style={{ maxHeight: 80, overflowY: 'auto', fontSize: '0.74rem', color: '#F87171', background: 'rgba(239, 68, 68, 0.08)', padding: 6, borderRadius: 6 }}>
                        Errors: {previewData.errors.map((e: any, i: number) => (
                          <div key={i}>Row {e.row}: {e.reason}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {importResult && (
                  <div style={{ padding: 12, background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: 8, marginBottom: 16 }}>
                    <div style={{ color: '#34D399', fontWeight: 700, fontSize: '0.86rem' }}>
                      Import Summary: {importResult.summary?.inserted} Inserted / {importResult.summary?.total} Total
                    </div>
                    {importResult.errors?.length > 0 && (
                      <div style={{ fontSize: '0.78rem', color: '#F87171', marginTop: 6 }}>
                        Errors: {importResult.errors.map((e: any) => `Row ${e.row}: ${e.reason}`).join('; ')}
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button onClick={() => { setShowBulkImportModal(false); setImportFile(null); setImportResult(null); setPreviewData(null); }} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Close</button>
                  <button disabled={!importFile || importing} onClick={handleBulkImportSubmit} className="btn btn-primary" style={{ padding: '8px 16px' }}>
                    {importing ? 'Processing & Dispatching...' : 'Execute Idempotent Import'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: 2FA TOTP Protection */}
          {show2faModal && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
              <div className="card" style={{ width: 440, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid var(--color-border)', textAlign: 'center' }}>
                <h3 style={{ margin: '0 0 10px 0', fontSize: '1.25rem', color: '#FFF', display: 'flex', alignItems: 'center', gap: 8 }}><IconShield size={20} color='#38BDF8' /><span>Two-Factor Authentication (TOTP)</span></h3>
                <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 16px 0' }}>
                  Protect your Admin/Inspector account using standard Google Authenticator or Microsoft Authenticator (RFC 6238).
                </p>

                {twoFaData?.qr_code_url ? (
                  <div style={{ margin: '16px auto', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    <img src={twoFaData.qr_code_url} alt="TOTP QR Code" style={{ width: 180, height: 180, borderRadius: 10, border: '2px solid var(--color-border)' }} />
                    <div style={{ marginTop: 10, fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                      Manual Secret Key: <code style={{ color: '#60A5FA', letterSpacing: '0.1em' }}>{twoFaData.secret}</code>
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: 20, color: 'var(--color-text-muted)' }}>Loading 2FA Key...</div>
                )}

                <div style={{ margin: '16px 0' }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 6 }}>
                    Enter 6-Digit Authenticator Code
                  </label>
                  <input
                    type="text"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="123456"
                    style={{
                      width: 180,
                      padding: '10px 14px',
                      borderRadius: 8,
                      background: '#1E293B',
                      color: '#FFF',
                      border: '1px solid var(--color-border)',
                      textAlign: 'center',
                      fontSize: '1.2rem',
                      letterSpacing: '0.2em',
                      fontWeight: 700,
                    }}
                  />
                </div>

                {twoFaStatus && (
                  <div style={{ fontSize: '0.82rem', marginBottom: 14, color: twoFaStatus.includes('Successfully') ? '#34D399' : '#F87171' }}>
                    {twoFaStatus}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'center', gap: 10 }}>
                  <button onClick={() => setShow2faModal(false)} className="btn btn-secondary" style={{ padding: '8px 16px' }}>Close</button>
                  <button onClick={handleVerify2fa} className="btn btn-primary" style={{ padding: '8px 16px' }}>Verify & Activate</button>
                  <button onClick={handleDisable2fa} style={{ padding: '8px 16px', borderRadius: 8, background: 'rgba(239, 68, 68, 0.2)', color: '#F87171', border: '1px solid rgba(239, 68, 68, 0.4)', cursor: 'pointer', fontSize: '0.84rem' }}>
                    Disable
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: View Hierarchy Node (Year / Department-Cohort / Section / Batch) */}
          {viewingNode && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }} onClick={() => setViewingNode(null)}>
              <div className="card" style={{ width: 440, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid rgba(56, 189, 248, 0.4)' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', marginBottom: 4 }}>
                  View {viewingNode.kind}
                </div>
                <h3 style={{ margin: '0 0 14px', fontSize: '1.15rem', color: '#FFF' }}>
                  {viewingNode.item.cohort_name || viewingNode.item.year_name || viewingNode.item.section_name || viewingNode.item.batch_name || viewingNode.item.name}
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.82rem', marginBottom: 16 }}>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}>
                    <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>ID</div>
                    <div style={{ color: '#F8FAFC', fontFamily: 'monospace', wordBreak: 'break-all' }}>{String(viewingNode.item.id)}</div>
                  </div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}>
                    <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Archive Status</div>
                    <div style={{ color: viewingNode.item.is_archived ? '#FBBF24' : '#34D399', fontWeight: 700 }}>{viewingNode.item.is_archived ? 'Archived' : 'Active'}</div>
                  </div>
                  {viewingNode.kind === 'department' && (
                    <>
                      <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}>
                        <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Course / Branch</div>
                        <div style={{ color: '#F8FAFC', fontWeight: 700 }}>{viewingNode.item.degree || 'B.Tech'} • {viewingNode.item.branch || 'CSE'}</div>
                      </div>
                      <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}>
                        <div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Passout Year (YOP)</div>
                        <div style={{ color: '#C4B5FD', fontWeight: 700 }}>{viewingNode.item.yop || '—'}</div>
                      </div>
                    </>
                  )}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setViewingNode(null)}>Close</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Edit Hierarchy Node (Year / Department-Cohort / Section / Batch) */}
          {editingNode && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }} onClick={() => setEditingNode(null)}>
              <div className="card" style={{ width: 440, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid rgba(234, 179, 8, 0.45)' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 14px', fontSize: '1.15rem', color: '#FFF' }}>Edit {editingNode.kind.toUpperCase()}</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 18 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Name *</label>
                    <input
                      type="text"
                      value={editingNode.name}
                      onChange={(e) => setEditingNode({ ...editingNode, name: e.target.value })}
                      style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                    />
                  </div>
                  {editingNode.kind === 'department' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 8 }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Course</label>
                        <input
                          type="text"
                          value={editingNode.degree || ''}
                          onChange={(e) => setEditingNode({ ...editingNode, degree: e.target.value })}
                          style={{ width: '100%', padding: 8, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Branch</label>
                        <input
                          type="text"
                          value={editingNode.branch || ''}
                          onChange={(e) => setEditingNode({ ...editingNode, branch: e.target.value })}
                          style={{ width: '100%', padding: 8, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>YOP</label>
                        <input
                          type="number"
                          value={editingNode.yop || 2026}
                          onChange={(e) => setEditingNode({ ...editingNode, yop: Number(e.target.value) })}
                          style={{ width: '100%', padding: 8, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                        />
                      </div>
                    </div>
                  )}
                  {editingNode.kind === 'section' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 0.8fr', gap: 8 }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Room / Lab Number</label>
                        <input
                          type="text"
                          value={editingNode.room_number || ''}
                          onChange={(e) => setEditingNode({ ...editingNode, room_number: e.target.value })}
                          placeholder="e.g. Block-A 204"
                          style={{ width: '100%', padding: 8, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Capacity</label>
                        <input
                          type="number"
                          min={1}
                          value={editingNode.capacity || 60}
                          onChange={(e) => setEditingNode({ ...editingNode, capacity: Number(e.target.value) })}
                          style={{ width: '100%', padding: 8, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                        />
                      </div>
                    </div>
                  )}
                  {editingNode.kind === 'batch' && (
                    <div>
                      <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>Capacity</label>
                      <input
                        type="number"
                        value={editingNode.capacity || 40}
                        onChange={(e) => setEditingNode({ ...editingNode, capacity: Number(e.target.value) })}
                        style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                      />
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setEditingNode(null)}>Cancel</button>
                  <button type="button" className="btn btn-primary" onClick={() => submitEditNode(false)}>Save Changes</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: View Student */}
          {viewingStudent && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }} onClick={() => setViewingStudent(null)}>
              <div className="card" style={{ width: 460, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid rgba(56, 189, 248, 0.4)' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 12px', fontSize: '1.15rem', color: '#FFF' }}>{viewingStudent.name}</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.82rem', marginBottom: 16 }}>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Roll / Hall Ticket</div><div style={{ color: '#60A5FA', fontWeight: 700, fontFamily: 'monospace' }}>{viewingStudent.roll_number || viewingStudent.hall_ticket}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Email</div><div style={{ color: '#F8FAFC', wordBreak: 'break-word' }}>{viewingStudent.email}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Phone</div><div style={{ color: '#F8FAFC' }}>{viewingStudent.phone || '—'}</div></div>
                  <div style={{ padding: 10, borderRadius: 8, background: 'rgba(30,41,59,0.5)' }}><div style={{ color: '#94A3B8', fontSize: '0.72rem' }}>Status</div><div style={{ color: viewingStudent.is_archived ? '#FBBF24' : '#34D399', fontWeight: 700 }}>{viewingStudent.is_archived ? 'Archived' : 'Active'}</div></div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setViewingStudent(null)}>Close</button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: Edit Student */}
          {editingStudent && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }} onClick={() => setEditingStudent(null)}>
              <div className="card" style={{ width: 460, padding: 24, borderRadius: 12, background: '#0F172A', border: '1px solid rgba(234, 179, 8, 0.45)' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 14px', fontSize: '1.15rem', color: '#FFF' }}>Edit Student</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
                  <input type="text" placeholder="Full Name" value={editingStudent.name} onChange={(e) => setEditingStudent({ ...editingStudent, name: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }} />
                  <input type="text" placeholder="Roll / Hall Ticket" value={editingStudent.roll_number} onChange={(e) => setEditingStudent({ ...editingStudent, roll_number: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }} />
                  <input type="email" placeholder="Email" value={editingStudent.email} onChange={(e) => setEditingStudent({ ...editingStudent, email: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }} />
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 8 }}>
                    <input type="text" placeholder="Phone" value={editingStudent.phone} onChange={(e) => setEditingStudent({ ...editingStudent, phone: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }} />
                    <input type="text" placeholder="Branch" value={editingStudent.branch} onChange={(e) => setEditingStudent({ ...editingStudent, branch: e.target.value.toUpperCase() })} style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }} />
                    <input type="number" placeholder="YOP" value={editingStudent.passout_year} onChange={(e) => setEditingStudent({ ...editingStudent, passout_year: Number(e.target.value) })} style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.74rem', color: '#94A3B8', marginBottom: 4 }}>Section</label>
                      <input
                        type="text"
                        placeholder="e.g. A, B, CSE-A"
                        value={editingStudent.section}
                        onChange={(e) => setEditingStudent({ ...editingStudent, section: e.target.value.toUpperCase() })}
                        style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.74rem', color: '#94A3B8', marginBottom: 4 }}>Batch</label>
                      <input
                        type="text"
                        placeholder="Batch 1"
                        value={editingStudent.batch}
                        onChange={(e) => setEditingStudent({ ...editingStudent, batch: e.target.value })}
                        style={{ width: '100%', padding: 10, borderRadius: 8, background: '#1E293B', color: '#FFF', border: '1px solid var(--color-border)' }}
                      />
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setEditingStudent(null)}>Cancel</button>
                  <button type="button" className="btn btn-primary" onClick={() => submitEditStudent(false)}>Save Student</button>
                </div>
              </div>
            </div>
          )}

          {deleteTarget && (
            <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(2, 6, 23, 0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1150, padding: 16 }} onClick={() => !deletingTarget && setDeleteTarget(null)}>
              <div className="card" data-testid="delete-hierarchy-confirm-modal" style={{ width: '100%', maxWidth: 460, padding: 24, borderRadius: 14, background: '#0B1226', border: '1.5px solid rgba(239, 68, 68, 0.5)', color: '#F8FAFC' }} onClick={(e) => e.stopPropagation()}>
                <h3 style={{ margin: '0 0 8px', fontSize: '1.12rem', fontWeight: 800, color: '#FCA5A5' }}>
                  {deleteTarget.hasLinkedRecords ? `Linked Records Found (${deleteTarget.kind})` : `Delete ${deleteTarget.kind.toUpperCase()} Permanently?`}
                </h3>
                <p style={{ margin: '0 0 16px', fontSize: '0.88rem', color: '#CBD5E1', lineHeight: 1.5 }}>
                  {deleteTarget.warning ||
                    (deleteTarget.kind === 'student'
                      ? `Permanently delete student "${deleteTarget.name}" and sever all connections? This cannot be undone.`
                      : `Permanently delete ${deleteTarget.kind} "${deleteTarget.name}"? This cannot be undone.`)}
                </p>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDeleteTarget(null)} disabled={deletingTarget}>Cancel</button>
                  <button
                    type="button"
                    data-testid="confirm-delete-hierarchy-btn"
                    className="btn btn-sm"
                    style={{ background: '#DC2626', color: '#FFFFFF', border: 'none', fontWeight: 700 }}
                    onClick={() => void handleConfirmDeleteTarget(Boolean(deleteTarget.hasLinkedRecords))}
                    disabled={deletingTarget}
                  >
                    {deletingTarget ? 'Deleting...' : deleteTarget.hasLinkedRecords ? 'Confirm Permanent Delete' : 'Delete Permanently'}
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
              } finally {
                setLiveConfirmLoading(false);
              }
            }}
          />
        </main>
      </div>
    </AnimatedPage>
  );
}

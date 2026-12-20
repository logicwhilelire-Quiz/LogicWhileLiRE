/**
 * academicYear.ts
 * LogicWhileLiRE — Dynamic Study Year Derivation & Section Targeting Engine
 *
 * Automatically derives student study year (1st, 2nd, 3rd, 4th Year)
 * from passout_year and the current academic calendar.
 * Contains ZERO hardcoded years.
 */

export interface DerivedStudyYear {
  studyYear: number;       // 1..4 for active UG, 0/-1 for Pre-Junior/Incoming, 5 = Previous Year, 6 = Previous-to-Previous Year, 7+ = Alumni
  label: string;           // e.g. "Pre-Junior", "1st Year".."4th Year", "Previous Year", "Previous-to-Previous Year"
  academicYear: string;    // e.g. "2026-27"
  isGraduated: boolean;
  isUpcoming: boolean;
}

/**
 * Derives the current academic year and study year from the candidate's graduation (passout) year.
 * Academic cycle in Indian & collegiate engineering institutions starts around July (month index >= 6).
 *
 * Dynamic labels support more than 4 years:
 * - rawStudyYear === 0       -> "Pre-Junior" (Incoming cohort)
 * - rawStudyYear < 0         -> "Incoming / Next Batch (YYYY)"
 * - rawStudyYear === 1..4    -> "1st Year" .. "4th Year"
 * - rawStudyYear === 5       -> "Previous Year (YYYY)"
 * - rawStudyYear === 6       -> "Previous-to-Previous Year (YYYY)"
 * - rawStudyYear > 6         -> "Alumni / Graduated (YYYY)"
 */
export function deriveStudyYear(passoutYear: number, currentDate: Date = new Date()): DerivedStudyYear {
  const currentCalYear = currentDate.getFullYear();
  const currentMonth = currentDate.getMonth(); // 0 = Jan, 6 = July

  // If current month is July or later (>= 6), academic year start is currentCalYear.
  // Otherwise (Jan-June), academic year start is currentCalYear - 1.
  const academicStartYear = currentMonth >= 6 ? currentCalYear : currentCalYear - 1;
  const academicEndYear = academicStartYear + 1;
  const academicYear = `${academicStartYear}-${String(academicEndYear).slice(-2)}`;

  const yr = Number(passoutYear);
  const rawStudyYear = 4 - (yr - academicEndYear);

  const isGraduated = rawStudyYear > 4;
  const isUpcoming = rawStudyYear < 1;

  let label: string;
  if (rawStudyYear === 0) {
    label = 'Pre-Junior';
  } else if (rawStudyYear < 0) {
    label = `Incoming / Next Batch (${yr})`;
  } else if (rawStudyYear === 1) {
    label = '1st Year';
  } else if (rawStudyYear === 2) {
    label = '2nd Year';
  } else if (rawStudyYear === 3) {
    label = '3rd Year';
  } else if (rawStudyYear === 4) {
    label = '4th Year';
  } else if (rawStudyYear === 5) {
    label = `Previous Year (${yr})`;
  } else if (rawStudyYear === 6) {
    label = `Previous-to-Previous Year (${yr})`;
  } else {
    label = `Alumni / Graduated (${yr})`;
  }

  return {
    studyYear: rawStudyYear,
    label,
    academicYear,
    isGraduated,
    isUpcoming,
  };
}

/**
 * Validates whether a candidate / student record matches an exam's targeting specifications.
 * Enforces:
 * 1. College Scope: Must match exam.college_id (if specified)
 * 2. Branch: Must match exam.branch (if specified)
 * 3. Passout Year: Must match exam.passout_year (if specified)
 * 4. Section: Must match exam.section_id or exam.section_ids (if specified)
 * 5. Batch: Must match exam.batch_id (if specified)
 *
 * Returns true if eligible; false otherwise.
 */
export function isStudentEligibleForExam(student: any, exam: any): boolean {
  if (!student || !exam) return false;

  // 1. College Targeting
  const examCollegeId = exam.college_id !== undefined && exam.college_id !== null ? String(exam.college_id).trim() : null;
  const studentCollegeId = student.college_id !== undefined && student.college_id !== null ? String(student.college_id).trim() : null;

  if (examCollegeId && examCollegeId !== 'ALL' && examCollegeId !== '0') {
    if (!studentCollegeId || studentCollegeId !== examCollegeId) {
      return false;
    }
  }

  // 2. Branch Targeting (with robust normalization for full names and acronyms)
  const examBranch = (exam.branch || exam.department || '').trim().toUpperCase();
  const studentBranch = (student.branch_code || student.branch || student.department || '').trim().toUpperCase();

  if (examBranch && examBranch !== 'ALL' && examBranch !== 'ANY') {
    const normalizeBranch = (b: string): string => {
      if (!b) return '';
      const u = b.toUpperCase().trim();
      const p = u.match(/\(([A-Z0-9]+)\)/);
      if (p) return p[1];
      if (u.includes('COMP') || u.includes('CSE')) return 'CSE';
      if (u.includes('AIML') || u.includes('CSM') || (u.includes('ARTIFICIAL') && u.includes('MACHINE'))) return 'CSM';
      if (u.includes('DATA SCIENCE') || u.includes('CSD')) return 'CSD';
      if (u.includes('BUSINESS') || u.includes('CSBS')) return 'CSBS';
      if (u.includes('INFO') || u === 'IT') return 'IT';
      if (u.includes('COMMUNICATION') || u === 'ECE') return 'ECE';
      if (u.includes('ELECTRICAL') || u === 'EEE') return 'EEE';
      if (u.includes('MECH')) return 'MECH';
      if (u.includes('CIVIL')) return 'CIVIL';
      return u.replace(/[^A-Z0-9]/g, '');
    };

    const branchMatch =
      studentBranch === examBranch ||
      normalizeBranch(studentBranch) === normalizeBranch(examBranch) ||
      studentBranch.includes(examBranch) ||
      examBranch.includes(studentBranch);

    if (!studentBranch || !branchMatch) {
      return false;
    }
  }

  // 3. Passout Year Targeting
  const examPassoutYear = exam.passout_year ? Number(exam.passout_year) : null;
  const studentPassoutYear = (student.year_of_passing || student.passout_year) ? Number(student.year_of_passing || student.passout_year) : null;

  if (examPassoutYear && examPassoutYear > 0) {
    if (!studentPassoutYear || studentPassoutYear !== examPassoutYear) {
      return false;
    }
  }

  // 4. Section Targeting (can be single section or array of sections)
  let targetedSections: string[] = [];
  if (Array.isArray(exam.section_ids) && exam.section_ids.length > 0) {
    targetedSections = exam.section_ids.map((s: any) => String(s).trim().toUpperCase());
  } else if (typeof exam.section_ids === 'string' && exam.section_ids.trim().length > 0) {
    try {
      const parsed = JSON.parse(exam.section_ids);
      if (Array.isArray(parsed)) {
        targetedSections = parsed.map((s: any) => String(s).trim().toUpperCase());
      } else {
        targetedSections = [String(exam.section_ids).trim().toUpperCase()];
      }
    } catch {
      targetedSections = [exam.section_ids.trim().toUpperCase()];
    }
  } else if (exam.section_id || exam.section) {
    targetedSections = [String(exam.section_id || exam.section).trim().toUpperCase()];
  }

  targetedSections = targetedSections.filter((s) => Boolean(s) && s !== 'ALL' && s !== 'ANY');

  if (targetedSections.length > 0) {
    const studentSection = String(student.section || student.section_id || student.section_name || '').trim().toUpperCase();
    const studentSectionId = String(student.section_id || '').trim().toUpperCase();

    const normalizeSec = (s: string): string => {
      if (!s) return '';
      const clean = s.toUpperCase().trim().replace(/^SECTION\s*/i, '').replace(/^SEC\s*[-_]?/i, '');
      const parts = clean.split(/[-_]/);
      return parts[parts.length - 1].trim();
    };

    const matchesSection = targetedSections.some((target) => {
      // Direct match on section name (e.g. "A" or "SECTION A") or section ID
      if (studentSection === target || studentSectionId === target) return true;
      if (studentSection.replace(/^SECTION\s*/i, '') === target.replace(/^SECTION\s*/i, '')) return true;
      if (studentSectionId && studentSectionId.endsWith(`-${target.toLowerCase()}`)) return true;
      if (studentSection && (target.endsWith(`-${studentSection}`) || target.endsWith(`-${studentSection.toLowerCase()}`))) return true;

      // Smart core section letter normalization (e.g. CSE-A, Section A, Sec_A -> A)
      const normStudent = normalizeSec(studentSection);
      const normTarget = normalizeSec(target);
      if (normStudent && normTarget && normStudent === normTarget) return true;

      const normStudentId = normalizeSec(studentSectionId);
      if (normStudentId && normTarget && normStudentId === normTarget) return true;

      return false;
    });

    if (!matchesSection) {
      return false;
    }
  }

  // 5. Batch Targeting (Optional)
  const examBatch = (exam.batch_id || exam.batch || '').trim().toUpperCase();
  const studentBatch = (student.batch_id || student.batch || student.batch_name || '').trim().toUpperCase();

  if (examBatch && examBatch !== 'ALL' && examBatch !== 'ANY') {
    if (!studentBatch || (studentBatch !== examBatch && !studentBatch.includes(examBatch))) {
      return false;
    }
  }

  return true;
}

/**
 * Enriches a student/candidate row with human-readable section, branch, batch, and passout_year
 * resolved from linked hierarchy tables (sections, cohorts, batches) and student_roster fallbacks.
 * Prevents targeted exams from being hidden when a DB student row only stores UUID/numeric FKs.
 */
export async function hydrateStudentTargeting(student: any, db: any): Promise<any> {
  if (!student || !db) return student;
  const enriched = { ...student };

  try {
    if (!enriched.section && enriched.section_id) {
      const { data: sec } = await db
        .from('sections')
        .select('id, section_name, name, cohort_id')
        .eq('id', enriched.section_id)
        .maybeSingle();
      if (sec) {
        enriched.section = sec.section_name || sec.name || enriched.section;
        if (!enriched.cohort_id && sec.cohort_id) enriched.cohort_id = sec.cohort_id;
      }
    }

    if ((!enriched.branch_code && !enriched.branch) || (!enriched.year_of_passing && !enriched.passout_year)) {
      if (enriched.cohort_id) {
        const { data: coh } = await db
          .from('cohorts')
          .select('id, branch, branch_code, yop, passout_year, name')
          .eq('id', enriched.cohort_id)
          .maybeSingle();
        if (coh) {
          enriched.branch_code = enriched.branch_code || coh.branch_code || coh.branch || null;
          enriched.branch = enriched.branch || coh.branch || coh.branch_code || null;
          enriched.year_of_passing = enriched.year_of_passing || coh.yop || coh.passout_year || null;
          enriched.passout_year = enriched.passout_year || coh.passout_year || coh.yop || null;
        }
      }
    }

    if (!enriched.batch && enriched.batch_id) {
      const { data: batch } = await db
        .from('batches')
        .select('id, name, batch_name')
        .eq('id', enriched.batch_id)
        .maybeSingle();
      if (batch) {
        enriched.batch = batch.name || batch.batch_name || enriched.batch;
      }
    }

    const roll = (enriched.roll_number || enriched.hall_ticket || '').trim();
    if (roll && (!enriched.section || (!enriched.branch_code && !enriched.branch) || (!enriched.year_of_passing && !enriched.passout_year))) {
      const { data: rosterRows } = await db
        .from('student_roster')
        .select('college_id, section, section_id, branch, branch_code, passout_year, year_of_passing, batch, cohort_id')
        .ilike('roll_number', roll)
        .limit(3);
      const rosterMatch = Array.isArray(rosterRows)
        ? rosterRows.find((r: any) => !enriched.college_id || !r.college_id || String(r.college_id) === String(enriched.college_id)) || rosterRows[0]
        : null;
      if (rosterMatch) {
        enriched.section = enriched.section || rosterMatch.section || null;
        enriched.section_id = enriched.section_id || rosterMatch.section_id || null;
        enriched.branch_code = enriched.branch_code || rosterMatch.branch_code || rosterMatch.branch || null;
        enriched.branch = enriched.branch || rosterMatch.branch || rosterMatch.branch_code || null;
        enriched.year_of_passing = enriched.year_of_passing || rosterMatch.year_of_passing || rosterMatch.passout_year || null;
        enriched.passout_year = enriched.passout_year || rosterMatch.passout_year || rosterMatch.year_of_passing || null;
        enriched.batch = enriched.batch || rosterMatch.batch || null;
        enriched.cohort_id = enriched.cohort_id || rosterMatch.cohort_id || null;
      }
    }
  } catch {
    // Non-fatal fallback: return best-effort targeting fields
  }

  return enriched;
}

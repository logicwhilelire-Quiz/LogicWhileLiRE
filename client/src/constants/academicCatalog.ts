export interface CourseOption {
  value: string;
  label: string;
  fullName: string;
  durationYears: number;
  defaultBranches: string[];
}

export interface BranchOption {
  code: string;
  label: string;
  courses: string[];
}

export const COURSE_OPTIONS: CourseOption[] = [
  {
    value: 'B.Tech',
    label: 'B.Tech',
    fullName: 'Bachelor of Technology',
    durationYears: 4,
    defaultBranches: ['CSE', 'CSM', 'CSD', 'CSC', 'CSBS', 'IT', 'ECE', 'EEE', 'MECH', 'CIVIL', 'AI&DS', 'AI&ML'],
  },
  {
    value: 'B.E.',
    label: 'B.E.',
    fullName: 'Bachelor of Engineering',
    durationYears: 4,
    defaultBranches: ['CSE', 'CSM', 'CSD', 'IT', 'ECE', 'EEE', 'MECH', 'CIVIL', 'AI&DS'],
  },
  {
    value: 'M.Tech',
    label: 'M.Tech',
    fullName: 'Master of Technology',
    durationYears: 2,
    defaultBranches: ['CSE', 'AI&ML', 'DS', 'VLSI', 'POWER', 'STRUCTURAL', 'ECE'],
  },
  {
    value: 'MCA',
    label: 'MCA',
    fullName: 'Master of Computer Applications',
    durationYears: 2,
    defaultBranches: ['MCA', 'CSE', 'AI&DS', 'CLOUD'],
  },
  {
    value: 'BCA',
    label: 'BCA',
    fullName: 'Bachelor of Computer Applications',
    durationYears: 3,
    defaultBranches: ['BCA', 'CS', 'AI&DS', 'CLOUD'],
  },
  {
    value: 'B.Sc',
    label: 'B.Sc',
    fullName: 'Bachelor of Science',
    durationYears: 3,
    defaultBranches: ['BSC-CS', 'BSC-DS', 'BSC-IT', 'BSC-MATH'],
  },
  {
    value: 'M.Sc',
    label: 'M.Sc',
    fullName: 'Master of Science',
    durationYears: 2,
    defaultBranches: ['MSC-CS', 'MSC-DS', 'MSC-IT'],
  },
  {
    value: 'MBA',
    label: 'MBA',
    fullName: 'Master of Business Administration',
    durationYears: 2,
    defaultBranches: ['MBA', 'FINANCE', 'HR', 'ANALYTICS', 'MARKETING'],
  },
  {
    value: 'BBA',
    label: 'BBA',
    fullName: 'Bachelor of Business Administration',
    durationYears: 3,
    defaultBranches: ['BBA', 'ANALYTICS', 'FINANCE'],
  },
  {
    value: 'B.Com',
    label: 'B.Com',
    fullName: 'Bachelor of Commerce',
    durationYears: 3,
    defaultBranches: ['BCOM', 'BCOM-CA'],
  },
  {
    value: 'Diploma',
    label: 'Diploma / Polytechnic',
    fullName: 'Diploma in Engineering',
    durationYears: 3,
    defaultBranches: ['DCSE', 'DECE', 'DEEE', 'DMECH', 'DCIVIL'],
  },
];

export const BRANCH_OPTIONS: BranchOption[] = [
  { code: 'CSE', label: 'CSE (Computer Science & Engineering)', courses: ['B.Tech', 'B.E.', 'M.Tech', 'MCA'] },
  { code: 'CSM', label: 'CSM (CSE - AI & Machine Learning)', courses: ['B.Tech', 'B.E.'] },
  { code: 'CSD', label: 'CSD (CSE - Data Science)', courses: ['B.Tech', 'B.E.'] },
  { code: 'CSC', label: 'CSC (CSE - Cyber Security)', courses: ['B.Tech', 'B.E.'] },
  { code: 'CSBS', label: 'CSBS (CS & Business Systems)', courses: ['B.Tech'] },
  { code: 'AI&DS', label: 'AI&DS (Artificial Intelligence & Data Science)', courses: ['B.Tech', 'B.E.', 'MCA', 'BCA'] },
  { code: 'AI&ML', label: 'AI&ML (Artificial Intelligence & ML)', courses: ['B.Tech', 'M.Tech'] },
  { code: 'IT', label: 'IT (Information Technology)', courses: ['B.Tech', 'B.E.'] },
  { code: 'ECE', label: 'ECE (Electronics & Communication)', courses: ['B.Tech', 'B.E.', 'M.Tech'] },
  { code: 'EEE', label: 'EEE (Electrical & Electronics)', courses: ['B.Tech', 'B.E.'] },
  { code: 'MECH', label: 'MECH (Mechanical Engineering)', courses: ['B.Tech', 'B.E.'] },
  { code: 'CIVIL', label: 'CIVIL (Civil Engineering)', courses: ['B.Tech', 'B.E.'] },
  { code: 'DS', label: 'DS (Data Science)', courses: ['M.Tech', 'MCA', 'B.Sc'] },
  { code: 'VLSI', label: 'VLSI & Embedded Systems', courses: ['M.Tech'] },
  { code: 'POWER', label: 'Power Electronics & Systems', courses: ['M.Tech'] },
  { code: 'STRUCTURAL', label: 'Structural Engineering', courses: ['M.Tech'] },
  { code: 'MCA', label: 'MCA (Computer Applications)', courses: ['MCA'] },
  { code: 'CLOUD', label: 'Cloud Computing & DevOps', courses: ['MCA', 'BCA'] },
  { code: 'BCA', label: 'BCA (Computer Applications)', courses: ['BCA'] },
  { code: 'CS', label: 'Computer Science (BCA Track)', courses: ['BCA'] },
  { code: 'MBA', label: 'MBA (Business Administration)', courses: ['MBA'] },
  { code: 'FINANCE', label: 'Finance & Accounting', courses: ['MBA', 'BBA'] },
  { code: 'HR', label: 'Human Resource Management', courses: ['MBA'] },
  { code: 'ANALYTICS', label: 'Business Analytics', courses: ['MBA', 'BBA'] },
  { code: 'MARKETING', label: 'Marketing Management', courses: ['MBA'] },
  { code: 'BBA', label: 'BBA (Business Administration)', courses: ['BBA'] },
  { code: 'BSC-CS', label: 'B.Sc Computer Science', courses: ['B.Sc'] },
  { code: 'BSC-DS', label: 'B.Sc Data Science', courses: ['B.Sc'] },
  { code: 'BSC-IT', label: 'B.Sc Information Technology', courses: ['B.Sc'] },
  { code: 'BSC-MATH', label: 'B.Sc Mathematics', courses: ['B.Sc'] },
  { code: 'MSC-CS', label: 'M.Sc Computer Science', courses: ['M.Sc'] },
  { code: 'MSC-DS', label: 'M.Sc Data Science', courses: ['M.Sc'] },
  { code: 'MSC-IT', label: 'M.Sc Information Technology', courses: ['M.Sc'] },
  { code: 'BCOM', label: 'B.Com (General)', courses: ['B.Com'] },
  { code: 'BCOM-CA', label: 'B.Com Computer Applications', courses: ['B.Com'] },
  { code: 'DCSE', label: 'Diploma CSE', courses: ['Diploma'] },
  { code: 'DECE', label: 'Diploma ECE', courses: ['Diploma'] },
  { code: 'DEEE', label: 'Diploma EEE', courses: ['Diploma'] },
  { code: 'DMECH', label: 'Diploma Mechanical', courses: ['Diploma'] },
  { code: 'DCIVIL', label: 'Diploma Civil', courses: ['Diploma'] },
];

export const DEFAULT_SECTION_PRESETS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

export function getActivePassoutYears(currentDate: Date = new Date()): number[] {
  const currentCalYear = currentDate.getFullYear();
  const years = new Set<number>([2026, 2027, 2028, 2029, 2030, 2031, 2032]);
  for (let y = currentCalYear; y <= currentCalYear + 5; y++) {
    years.add(y);
  }
  return Array.from(years).sort((a, b) => a - b);
}

export function getCourseOption(courseCode?: string | null): CourseOption | undefined {
  if (!courseCode) return undefined;
  const target = courseCode.trim().toLowerCase();
  return COURSE_OPTIONS.find((c) => c.value.toLowerCase() === target || c.label.toLowerCase() === target);
}

export function getCourseDurationYears(courseCode?: string | null): number {
  const opt = getCourseOption(courseCode);
  return opt?.durationYears || 4;
}

export function formatBatchRange(passingYear: number | string, courseCode?: string | null): string {
  const yr = Number(passingYear);
  if (!Number.isFinite(yr) || yr < 1990) return String(passingYear || '');
  const span = getCourseDurationYears(courseCode);
  return `${yr - span}–${yr}`;
}

export function getBranchesForCourse(courseCode?: string | null): BranchOption[] {
  if (!courseCode || courseCode === 'ALL' || courseCode === 'CUSTOM') {
    return BRANCH_OPTIONS;
  }
  const target = courseCode.trim().toLowerCase();
  const matched = BRANCH_OPTIONS.filter((b) =>
    b.courses.some((c) => c.toLowerCase() === target)
  );
  return matched.length > 0 ? matched : BRANCH_OPTIONS;
}

export function inferCourseFromBranch(branchCode?: string | null): string {
  if (!branchCode) return 'B.Tech';
  const upper = branchCode.trim().toUpperCase();
  if (upper.startsWith('MCA')) return 'MCA';
  if (upper.startsWith('BCA')) return 'BCA';
  if (upper.startsWith('MBA') || upper === 'FINANCE' || upper === 'HR' || upper === 'MARKETING') return 'MBA';
  if (upper.startsWith('BBA')) return 'BBA';
  if (upper.startsWith('BSC')) return 'B.Sc';
  if (upper.startsWith('MSC')) return 'M.Sc';
  if (upper.startsWith('BCOM')) return 'B.Com';
  if (upper.startsWith('D') && ['DCSE', 'DECE', 'DEEE', 'DMECH', 'DCIVIL'].includes(upper)) return 'Diploma';
  return 'B.Tech';
}

export function buildSectionChoices(
  liveSections: Array<{ id?: number | string; section_name?: string; name?: string; branch?: string }>,
  branch?: string | null
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const branchPrefix = branch && branch !== 'ALL' && branch !== 'ANY' ? branch.trim().toUpperCase() : '';

  const pushUnique = (val?: string | null) => {
    let clean = (val || '').trim().toUpperCase();
    if (!clean) return;
    // When a branch (e.g. CSE) is targeted, unify bare single-letter sections ("A") to "CSE-A"
    // so standard A-J and branch CSE-A-F never duplicate side by side.
    if (branchPrefix && /^[A-Z]$/.test(clean)) {
      clean = `${branchPrefix}-${clean}`;
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      ordered.push(clean);
    }
  };

  for (const sec of liveSections) {
    const rawName = (sec.section_name || sec.name || '').trim();
    if (!rawName) continue;
    const upper = rawName.toUpperCase();
    const secBranch = (sec.branch || '').trim().toUpperCase();
    if (branchPrefix) {
      if (secBranch && secBranch !== branchPrefix) continue;
      if (upper.includes('-') && !upper.startsWith(`${branchPrefix}-`)) continue;
    }
    pushUnique(rawName);
  }

  if (branchPrefix) {
    ['A', 'B', 'C', 'D', 'E', 'F'].forEach((letter) => pushUnique(`${branchPrefix}-${letter}`));
  } else {
    DEFAULT_SECTION_PRESETS.forEach((letter) => pushUnique(letter));
  }

  return ordered;
}

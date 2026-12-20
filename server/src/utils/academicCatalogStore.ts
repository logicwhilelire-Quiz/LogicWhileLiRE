import { supabase } from '../db/supabase';

export interface CatalogBranchOption {
  code: string;
  label: string;
  course: string;
}

export interface AcademicDropdownCatalog {
  courses: string[];
  branches: CatalogBranchOption[];
  sections: string[];
  batches?: string[];
  passing_years: number[];
  updated_at?: string;
  updated_by?: string;
}

const CATALOG_SETTINGS_KEY = 'academic_dropdown_catalog_v1';

export const DEFAULT_ACADEMIC_CATALOG: AcademicDropdownCatalog = {
  courses: ['B.Tech', 'B.E.', 'M.Tech', 'MCA', 'BCA', 'B.Sc', 'M.Sc', 'MBA', 'BBA', 'B.Com', 'Diploma'],
  branches: [
    { code: 'CSE', label: 'Computer Science & Engineering (CSE)', course: 'B.Tech' },
    { code: 'CSM', label: 'CSE — Artificial Intelligence & Machine Learning (CSM / AIML)', course: 'B.Tech' },
    { code: 'CSD', label: 'CSE — Data Science & Analytics (CSD / DS)', course: 'B.Tech' },
    { code: 'CSC', label: 'CSE — Cyber Security (CSC)', course: 'B.Tech' },
    { code: 'CSBS', label: 'Computer Science & Business Systems (CSBS)', course: 'B.Tech' },
    { code: 'IT', label: 'Information Technology (IT)', course: 'B.Tech' },
    { code: 'AI&DS', label: 'Artificial Intelligence & Data Science (AI & DS)', course: 'B.Tech' },
    { code: 'AI&ML', label: 'Artificial Intelligence & Machine Learning (AI & ML)', course: 'B.Tech' },
    { code: 'ECE', label: 'Electronics & Communication Engineering (ECE)', course: 'B.Tech' },
    { code: 'EEE', label: 'Electrical & Electronics Engineering (EEE)', course: 'B.Tech' },
    { code: 'MECH', label: 'Mechanical Engineering (MECH)', course: 'B.Tech' },
    { code: 'CIVIL', label: 'Civil Engineering (CIVIL)', course: 'B.Tech' },
    { code: 'MCA', label: 'Master of Computer Applications (MCA)', course: 'MCA' },
    { code: 'BCA', label: 'Bachelor of Computer Applications (BCA)', course: 'BCA' },
    { code: 'MBA', label: 'Master of Business Administration (MBA)', course: 'MBA' },
    { code: 'BBA', label: 'Bachelor of Business Administration (BBA)', course: 'BBA' },
    { code: 'BSC-CS', label: 'B.Sc Computer Science', course: 'B.Sc' },
    { code: 'MSC-CS', label: 'M.Sc Computer Science', course: 'M.Sc' },
    { code: 'BCOM-CA', label: 'B.Com Computer Applications', course: 'B.Com' },
    { code: 'DCSE', label: 'Diploma CSE', course: 'Diploma' },
    { code: 'M.TECH', label: 'Master of Technology (M.Tech)', course: 'M.Tech' },
  ],
  sections: ['CSE-A', 'CSE-B', 'CSE-C', 'CSE-D', 'CSM-A', 'CSD-A', 'ECE-A'],
  batches: ['Batch 2026', 'Batch 2027', 'Batch 2028', 'Batch 2029', 'Batch 2030', 'Batch 2031', 'Batch 2032'],
  passing_years: [2026, 2027, 2028, 2029, 2030, 2031, 2032],
};

let memoryCatalog: AcademicDropdownCatalog | null = null;
let catalogRevision = 1;

export function getAcademicCatalogRevision(): number {
  return catalogRevision;
}

function sanitizeCatalog(input: Partial<AcademicDropdownCatalog>): AcademicDropdownCatalog {
  const courses = Array.from(
    new Set(
      (Array.isArray(input.courses) ? input.courses : DEFAULT_ACADEMIC_CATALOG.courses)
        .map((c) => String(c || '').trim())
        .filter(Boolean)
    )
  );

  const rawBranches = Array.isArray(input.branches) ? input.branches : DEFAULT_ACADEMIC_CATALOG.branches;
  const branchSeen = new Set<string>();
  const branches: CatalogBranchOption[] = [];
  for (const b of rawBranches) {
    const code = String((b as any)?.code || b || '').trim().toUpperCase();
    if (!code || branchSeen.has(code)) continue;
    branchSeen.add(code);
    branches.push({
      code,
      label: String((b as any)?.label || code).trim(),
      course: String((b as any)?.course || 'B.Tech').trim() || 'B.Tech',
    });
  }

  const sections = Array.from(
    new Set(
      (Array.isArray(input.sections) ? input.sections : DEFAULT_ACADEMIC_CATALOG.sections)
        .map((s) => String(s || '').trim())
        .filter(Boolean)
    )
  );

  const passing_years = Array.from(
    new Set(
      (Array.isArray(input.passing_years) ? input.passing_years : DEFAULT_ACADEMIC_CATALOG.passing_years)
        .map((y) => Number(y))
        .filter((y) => Number.isInteger(y) && y >= 1990 && y <= 2050)
    )
  ).sort((a, b) => a - b);

  const batches = Array.from(
    new Set(
      (Array.isArray(input.batches) ? input.batches : (DEFAULT_ACADEMIC_CATALOG.batches || []))
        .map((b) => String(b || '').trim())
        .filter(Boolean)
    )
  );

  return {
    courses: courses.length > 0 ? courses : [...DEFAULT_ACADEMIC_CATALOG.courses],
    branches: branches.length > 0 ? branches : [...DEFAULT_ACADEMIC_CATALOG.branches],
    sections: sections.length > 0 ? sections : [...DEFAULT_ACADEMIC_CATALOG.sections],
    batches: batches.length > 0 ? batches : [...(DEFAULT_ACADEMIC_CATALOG.batches || [])],
    passing_years: passing_years.length > 0 ? passing_years : [...DEFAULT_ACADEMIC_CATALOG.passing_years],
    updated_at: input.updated_at || new Date().toISOString(),
    updated_by: input.updated_by,
  };
}

export async function getAcademicDropdownCatalog(): Promise<AcademicDropdownCatalog> {
  try {
    const { data: row } = await supabase
      .from('platform_settings')
      .select('setting_value, value')
      .eq('setting_key', CATALOG_SETTINGS_KEY)
      .maybeSingle();

    const stored = (row as any)?.setting_value || (row as any)?.value;
    if (stored && typeof stored === 'object') {
      memoryCatalog = sanitizeCatalog(stored);
      return memoryCatalog;
    }
  } catch {
    // fallback below
  }

  if (memoryCatalog) return memoryCatalog;
  memoryCatalog = sanitizeCatalog(DEFAULT_ACADEMIC_CATALOG);
  return memoryCatalog;
}

export async function saveAcademicDropdownCatalog(
  input: Partial<AcademicDropdownCatalog>,
  actor?: string
): Promise<AcademicDropdownCatalog> {
  const sanitized = sanitizeCatalog({
    ...input,
    updated_at: new Date().toISOString(),
    updated_by: actor || 'admin',
  });

  memoryCatalog = sanitized;
  catalogRevision += 1;

  try {
    const { data: existingRow } = await supabase
      .from('platform_settings')
      .select('setting_key')
      .eq('setting_key', CATALOG_SETTINGS_KEY)
      .maybeSingle();

    if (existingRow) {
      await supabase
        .from('platform_settings')
        .update({
          setting_value: sanitized,
          value: sanitized,
          updated_at: sanitized.updated_at,
        })
        .eq('setting_key', CATALOG_SETTINGS_KEY);
    } else {
      await supabase.from('platform_settings').insert({
        setting_key: CATALOG_SETTINGS_KEY,
        setting_value: sanitized,
        value: sanitized,
        updated_at: sanitized.updated_at,
      });
    }
  } catch {
    // fallback keeps memoryCatalog
  }

  return sanitized;
}

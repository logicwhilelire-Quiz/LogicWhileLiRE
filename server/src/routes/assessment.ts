import { Router } from 'express';
import {
  registerCandidate,
  getSystemCheck,
  getLobbyStatus,
} from '../controllers/candidateController';
import { verifyRegistrationOtp } from '../controllers/authController';
import { authRateLimit, otpRateLimit } from '../middleware/rateLimiter';
import { adminAuth, requireRole } from '../middleware/adminAuth';
import { validateBody, candidateRegisterSchema } from '../middleware/validate';
import { ALL_COLLEGES, TOP_CAMPUSES, BRANCH_CODES, VALID_YOP, VALID_SECTIONS } from '../constants/assessmentGateData';

const router = Router();

/**
 * POST /api/v1/assessment/register-candidate
 * Core Gate Module endpoint specified in AL-SPEC-2026-REG
 */
router.post(
  '/register-candidate',
  authRateLimit,
  validateBody(candidateRegisterSchema),
  registerCandidate
);

/**
 * POST /api/v1/assessment/verify-candidate-otp
 * Verify 6-digit OTP to activate candidate account
 */
router.post(
  '/verify-candidate-otp',
  otpRateLimit,
  verifyRegistrationOtp
);

/**
 * GET /api/v1/assessment/system-check
 * Visual entrance gate live check: WebSocket & Redis status
 */
router.get('/system-check', getSystemCheck);

/**
 * GET /api/v1/assessment/lobby-status
 * Contest waiting lobby real-time queue & connection status
 */
router.get('/lobby-status', adminAuth, requireRole('super_admin', 'admin', 'inspector'), getLobbyStatus);

/**
 * GET /api/v1/assessment/metadata
 * Form dropdowns and dictionary metadata - dynamically populated from Admin-created records
 */
router.get('/metadata', async (_req, res) => {
  try {
    const { supabase } = await import('../db/supabase');
    const { getAcademicDropdownCatalog } = await import('../utils/academicCatalogStore');
    const catalog = await getAcademicDropdownCatalog();

    // Fetch active colleges where registration is enabled
    const { data: colleges } = await supabase
      .from('colleges')
      .select('id, college_name, college_code, city, state, is_active, registration_enabled, is_archived')
      .eq('is_active', true)
      .eq('registration_enabled', true);

    // Fetch cohorts (branches)
    const { data: cohorts } = await supabase
      .from('cohorts')
      .select('id, college_id, name, degree, branch, year_of_passing, yop');

    // Fetch academic years
    const { data: academicYears } = await supabase
      .from('academic_years')
      .select('id, college_id, year, is_active');

    // Fetch sections
    const { data: sections } = await supabase
      .from('sections')
      .select('id, college_id, cohort_id, name, section_name');

    const formattedColleges = (colleges || [])
      .filter((c: any) => !c.is_archived)
      .map((c: any) => ({
        id: String(c.id),
        name: c.college_name,
        code: c.college_code,
      }));

    const standardBranches = (catalog.branches || []).map((b) => ({
      id: `branch-${b.code.toLowerCase()}`,
      code: b.code,
      label: b.label,
      degree: b.course,
    }));

    const cohortBranches = (cohorts || []).map((ch: any) => ({
      id: String(ch.id),
      code: (ch.branch || ch.name || 'CSE').toUpperCase().trim(),
      label: ch.branch && ch.name && ch.branch !== ch.name
        ? `${ch.branch} — ${ch.name}`
        : (ch.name || ch.branch || 'General'),
      degree: ch.degree || undefined,
      college_id: ch.college_id ? String(ch.college_id) : undefined,
      year_of_passing: ch.year_of_passing || ch.yop,
    }));

    // Return college-specific cohorts followed by admin-configured catalog branches
    const formattedBranches: any[] = [];
    const seen = new Set<string>();
    for (const b of cohortBranches) {
      const key = `${b.college_id || 'all'}-${b.code}`;
      if (!seen.has(key)) {
        seen.add(key);
        formattedBranches.push(b);
      }
    }
    for (const b of standardBranches) {
      const key = `all-${b.code}`;
      if (!seen.has(key)) {
        seen.add(key);
        formattedBranches.push(b);
      }
    }

    const formattedYears = Array.from(
      new Set(
        (catalog.passing_years || [])
          .concat((cohorts || []).map((ch: any) => Number(ch.year_of_passing || ch.yop)).filter(Boolean))
          .concat((academicYears || []).map((ay: any) => parseInt(ay.year || ay.year_name, 10)).filter(Boolean))
      )
    ).sort((a: number, b: number) => a - b);

    const dbSections = (sections || []).map((s: any) => ({
      id: s.id,
      college_id: s.college_id ? String(s.college_id) : undefined,
      cohort_id: s.cohort_id,
      name: s.section_name || s.name || 'Section A',
    }));
    const existingSecNames = new Set(dbSections.map((s: any) => String(s.name || '').toUpperCase()));
    for (const secName of catalog.sections || []) {
      if (!existingSecNames.has(secName.toUpperCase())) {
        dbSections.push({
          id: `cat-sec-${secName}`,
          college_id: undefined,
          cohort_id: undefined,
          name: secName,
        });
      }
    }

    res.json({
      success: true,
      colleges: formattedColleges,
      all_colleges: formattedColleges,
      top_campuses: formattedColleges.slice(0, 4),
      courses: catalog.courses,
      branches: formattedBranches,
      batches: formattedYears,
      sections: dbSections,
      catalog,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: 'Failed to load dynamic hierarchy metadata',
      colleges: [],
      courses: [],
      branches: [],
      batches: [],
      sections: [],
    });
  }
});

export default router;


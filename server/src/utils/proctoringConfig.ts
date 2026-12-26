export interface ExamProctoringConfig {
  proctoring_enabled: boolean;
  detect_no_face: boolean;
  detect_multiple_faces: boolean;
  detect_camera_off: boolean;
  max_violation_points: number;
  no_face_points: number;
  no_face_seconds: number;
  multi_face_points: number;
  look_away_warnings_per_violation: number;
  look_away_points: number;
  camera_off_suspend_seconds: number;
  grace_period_seconds: number;
  duration_type?: 'section_timers' | 'overall_timer';
}

export const DEFAULT_PROCTORING_CONFIG: ExamProctoringConfig = {
  proctoring_enabled: true,
  detect_no_face: true,
  detect_multiple_faces: true,
  detect_camera_off: true,
  max_violation_points: 3,
  no_face_points: 1,
  no_face_seconds: 3,
  multi_face_points: 2,
  look_away_warnings_per_violation: 3,
  look_away_points: 1,
  camera_off_suspend_seconds: 3,
  grace_period_seconds: 0,
};

function toPositiveInt(v: unknown, fallback: number, min = 1, max = 50): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function toNonNegInt(v: unknown, fallback: number, max = 3600): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(0, Math.round(n)));
}

/**
 * Strips internal metadata entries (e.g. __proctoring_config) from section_meta arrays.
 */
export function stripInternalSectionMeta<T extends Record<string, any>>(sectionMeta?: T[] | null): T[] {
  if (!Array.isArray(sectionMeta)) return [];
  return sectionMeta.filter((m) => m && m.type !== '__proctoring_config' && m.name !== '__proctoring_config');
}

/**
 * Reads per-exam proctoring config cleanly from top-level columns + optional section_meta config entry.
 */
export function resolveExamProctoringConfig(exam: Record<string, any> | null | undefined): ExamProctoringConfig {
  const metaCfg: Record<string, any> =
    (exam?.proctoring_config && typeof exam.proctoring_config === 'object' ? exam.proctoring_config : null) ||
    (Array.isArray(exam?.section_meta)
      ? (exam!.section_meta.find((m: any) => m && (m.type === '__proctoring_config' || m.name === '__proctoring_config'))?.config || {})
      : {});

  return {
    proctoring_enabled: exam?.proctoring_enabled !== false && metaCfg.proctoring_enabled !== false,
    detect_no_face: exam?.detect_no_face !== false && metaCfg.detect_no_face !== false,
    detect_multiple_faces: exam?.detect_multiple_faces !== false && metaCfg.detect_multiple_faces !== false,
    detect_camera_off: exam?.detect_camera_off !== false && metaCfg.detect_camera_off !== false,
    max_violation_points: toPositiveInt(
      exam?.max_violations ?? metaCfg.max_violation_points,
      DEFAULT_PROCTORING_CONFIG.max_violation_points,
      1,
      50,
    ),
    no_face_points: toNonNegInt(
      exam?.no_face_points ?? metaCfg.no_face_points,
      DEFAULT_PROCTORING_CONFIG.no_face_points,
      20,
    ),
    no_face_seconds: toPositiveInt(
      exam?.no_face_seconds ?? exam?.camera_persistence_seconds ?? metaCfg.no_face_seconds,
      DEFAULT_PROCTORING_CONFIG.no_face_seconds,
      1,
      30,
    ),
    multi_face_points: toNonNegInt(
      exam?.multi_face_points ?? metaCfg.multi_face_points,
      DEFAULT_PROCTORING_CONFIG.multi_face_points,
      20,
    ),
    look_away_warnings_per_violation: toPositiveInt(
      exam?.look_away_warnings_per_violation ?? metaCfg.look_away_warnings_per_violation,
      DEFAULT_PROCTORING_CONFIG.look_away_warnings_per_violation,
      1,
      20,
    ),
    look_away_points: toNonNegInt(
      exam?.look_away_points ?? metaCfg.look_away_points,
      DEFAULT_PROCTORING_CONFIG.look_away_points,
      20,
    ),
    camera_off_suspend_seconds: toPositiveInt(
      exam?.camera_off_suspend_seconds ?? metaCfg.camera_off_suspend_seconds,
      DEFAULT_PROCTORING_CONFIG.camera_off_suspend_seconds,
      1,
      30,
    ),
    grace_period_seconds: toNonNegInt(
      exam?.grace_period_seconds ?? metaCfg.grace_period_seconds,
      DEFAULT_PROCTORING_CONFIG.grace_period_seconds,
      600,
    ),
    duration_type: metaCfg.duration_type === 'overall_timer' ? 'overall_timer' : 'section_timers',
  };
}

/**
 * Preserves user-facing section_meta items while storing per-exam proctoring rule overrides safely in DB JSONB.
 */
export function mergeProctoringConfigIntoSectionMeta(
  existingSectionMeta: any[] | null | undefined,
  partialCfg: Partial<ExamProctoringConfig>,
): any[] {
  const cleanSections = stripInternalSectionMeta(existingSectionMeta);
  const existingCfg =
    Array.isArray(existingSectionMeta)
      ? (existingSectionMeta.find((m: any) => m && (m.type === '__proctoring_config' || m.name === '__proctoring_config'))?.config || {})
      : {};
  const merged = resolveExamProctoringConfig({
    proctoring_config: { ...existingCfg, ...partialCfg },
    proctoring_enabled: partialCfg.proctoring_enabled ?? existingCfg.proctoring_enabled,
    max_violations: partialCfg.max_violation_points ?? existingCfg.max_violation_points,
    grace_period_seconds: partialCfg.grace_period_seconds ?? existingCfg.grace_period_seconds,
  });
  return [
    ...cleanSections,
    {
      type: '__proctoring_config',
      name: '__proctoring_config',
      config: merged,
    },
  ];
}

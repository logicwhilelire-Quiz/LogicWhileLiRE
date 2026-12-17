import { supabase } from '../db/supabase';

export interface CollegeAccessOptions {
  college_id: string;
  direct_login_enabled: boolean;
  auto_verify_on_login: boolean;
  allow_roll_number_quick_login: boolean;
  allow_direct_exam_entry: boolean;
  skip_email_otp_gate: boolean;
  default_exam_code: string;
  updated_at: string;
}

const SETTING_KEY = 'college_access_options_map';
let memoryStore: Record<string, CollegeAccessOptions> = {};
let loadedFromDb = false;

export function buildDefaultCollegeAccessOptions(collegeId: string | number): CollegeAccessOptions {
  return {
    college_id: String(collegeId),
    direct_login_enabled: false,
    auto_verify_on_login: false,
    allow_roll_number_quick_login: false,
    allow_direct_exam_entry: false,
    skip_email_otp_gate: false,
    default_exam_code: '',
    updated_at: new Date().toISOString(),
  };
}

async function ensureLoaded(): Promise<void> {
  if (loadedFromDb) return;
  try {
    const { data, error } = await supabase
      .from('platform_settings')
      .select('setting_value')
      .eq('setting_key', SETTING_KEY)
      .maybeSingle();
    if (!error && data?.setting_value && typeof data.setting_value === 'object') {
      memoryStore = { ...(data.setting_value as Record<string, CollegeAccessOptions>) };
      loadedFromDb = true;
      return;
    }
  } catch {
    // fallback to audit_log
  }

  try {
    const { data: logRow, error: logErr } = await supabase
      .from('audit_log')
      .select('payload')
      .eq('action', 'COLLEGE_ACCESS_OPTIONS_STORE')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!logErr && (logRow as any)?.payload?.optionsMap && typeof (logRow as any).payload.optionsMap === 'object') {
      memoryStore = { ...((logRow as any).payload.optionsMap as Record<string, CollegeAccessOptions>) };
    }
  } catch {
    // ignore fallback errors
  }
  loadedFromDb = true;
}

async function persistStore(): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    const { error } = await supabase.from('platform_settings').upsert(
      {
        setting_key: SETTING_KEY,
        setting_value: memoryStore,
        updated_at: nowIso,
      },
      { onConflict: 'setting_key' }
    );
    if (!error) return;
  } catch {
    // fallback to audit_log
  }

  try {
    await supabase.from('audit_log').insert({
      action: 'COLLEGE_ACCESS_OPTIONS_STORE',
      entity_type: 'colleges',
      entity_id: 'all',
      payload: { optionsMap: memoryStore, updated_at: nowIso },
      created_at: nowIso,
    });
  } catch {
    // ignore if audit_log unavailable
  }
}

export async function getAllCollegeAccessOptions(): Promise<Record<string, CollegeAccessOptions>> {
  await ensureLoaded();
  const sanitized: Record<string, CollegeAccessOptions> = {};
  for (const [k, v] of Object.entries(memoryStore)) {
    sanitized[k] = {
      ...buildDefaultCollegeAccessOptions(k),
      ...v,
      allow_roll_number_quick_login: false,
      college_id: k,
    };
  }
  return sanitized;
}

export async function getCollegeAccessOptions(collegeId: string | number | null | undefined): Promise<CollegeAccessOptions> {
  await ensureLoaded();
  const key = String(collegeId ?? '').trim();
  if (!key) return buildDefaultCollegeAccessOptions('default');
  return {
    ...buildDefaultCollegeAccessOptions(key),
    ...(memoryStore[key] || {}),
    allow_roll_number_quick_login: false,
    college_id: key,
  };
}

export async function saveCollegeAccessOptions(
  collegeId: string | number,
  patch: Partial<CollegeAccessOptions>
): Promise<CollegeAccessOptions> {
  await ensureLoaded();
  const key = String(collegeId).trim();
  const current = await getCollegeAccessOptions(key);
  const next: CollegeAccessOptions = {
    ...current,
    ...(patch.direct_login_enabled !== undefined ? { direct_login_enabled: Boolean(patch.direct_login_enabled) } : {}),
    ...(patch.auto_verify_on_login !== undefined ? { auto_verify_on_login: Boolean(patch.auto_verify_on_login) } : {}),
    allow_roll_number_quick_login: false,
    ...(patch.allow_direct_exam_entry !== undefined
      ? { allow_direct_exam_entry: Boolean(patch.allow_direct_exam_entry) }
      : {}),
    ...(patch.skip_email_otp_gate !== undefined ? { skip_email_otp_gate: Boolean(patch.skip_email_otp_gate) } : {}),
    ...(patch.default_exam_code !== undefined
      ? { default_exam_code: String(patch.default_exam_code || '').trim().toUpperCase() }
      : {}),
    college_id: key,
    updated_at: new Date().toISOString(),
  };
  memoryStore[key] = next;
  await persistStore();
  return next;
}

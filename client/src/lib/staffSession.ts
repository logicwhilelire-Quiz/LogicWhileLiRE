export interface StaffSessionUser {
  id?: string;
  name?: string;
  email?: string;
  username?: string;
  role: string;
  college_id?: number | string | null;
  college_name?: string;
  permissions?: string[];
}

export function hasStaffToken(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    localStorage.getItem('admin_token') ||
    sessionStorage.getItem('admin_token') ||
    localStorage.getItem('inspector_token') ||
    sessionStorage.getItem('inspector_token') ||
    localStorage.getItem('faculty_token') ||
    sessionStorage.getItem('faculty_token')
  );
}

export type StaffPortalKind = 'admin' | 'inspector' | 'faculty';

const ACTIVE_PORTAL_KEY = 'lw_active_portal';

export function setActiveStaffPortal(portal: StaffPortalKind): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(ACTIVE_PORTAL_KEY, portal);
  } catch { }
}

export function getActiveStaffPortal(pathname = ''): StaffPortalKind | null {
  if (typeof window === 'undefined') return null;
  if (pathname.startsWith('/inspector') || pathname.startsWith('/admin/inspector')) return 'inspector';
  if (pathname.startsWith('/faculty')) return 'faculty';
  try {
    const saved = sessionStorage.getItem(ACTIVE_PORTAL_KEY);
    if (saved === 'admin' || saved === 'inspector' || saved === 'faculty') return saved;
  } catch { }
  return null;
}

/**
 * Resolves the bearer token for authenticated student or staff API calls.
 */
export function getActivePortalToken(preferStaff = false): string {
  if (typeof window === 'undefined') return '';
  const pathname = window.location.pathname || '';
  const activePortal = getActiveStaffPortal(pathname);
  const adminTok = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || '';
  const inspTok = localStorage.getItem('inspector_token') || sessionStorage.getItem('inspector_token') || '';
  const facTok = localStorage.getItem('faculty_token') || sessionStorage.getItem('faculty_token') || '';
  const staffTok =
    activePortal === 'inspector'
      ? inspTok
      : activePortal === 'faculty'
      ? facTok
      : activePortal === 'admin'
      ? adminTok
      : pathname.startsWith('/inspector') || pathname.startsWith('/admin/inspector')
      ? (inspTok || adminTok || facTok)
      : pathname.startsWith('/faculty')
      ? (facTok || adminTok || inspTok)
      : (adminTok || inspTok || facTok);
  const studentTok =
    localStorage.getItem('student_token') ||
    sessionStorage.getItem('student_token') ||
    '';
  return preferStaff ? (staffTok || studentTok) : (studentTok || staffTok);
}

/**
 * Resolves the authenticated staff user from web storage without falling back
 * to a privileged 'super_admin' role when no active session token exists.
 */
export function getStaffSessionUser(pathname = ''): StaffSessionUser {
  if (typeof window === 'undefined') return { role: 'unauthenticated' };
  try {
    const activePortal = getActiveStaffPortal(pathname);
    const storagePairs: Array<{ userKey: string; tokenKey: string }> =
      activePortal === 'inspector'
        ? [{ userKey: 'inspector_user', tokenKey: 'inspector_token' }]
        : activePortal === 'faculty'
        ? [{ userKey: 'faculty_user', tokenKey: 'faculty_token' }]
        : activePortal === 'admin'
        ? [{ userKey: 'admin_user', tokenKey: 'admin_token' }]
        : pathname.startsWith('/admin/inspector') || pathname.startsWith('/inspector')
        ? [
            { userKey: 'inspector_user', tokenKey: 'inspector_token' },
            { userKey: 'admin_user', tokenKey: 'admin_token' },
            { userKey: 'faculty_user', tokenKey: 'faculty_token' },
          ]
        : [
            { userKey: 'admin_user', tokenKey: 'admin_token' },
            { userKey: 'faculty_user', tokenKey: 'faculty_token' },
            { userKey: 'inspector_user', tokenKey: 'inspector_token' },
          ];

    for (const { userKey, tokenKey } of storagePairs) {
      const hasTok = Boolean(localStorage.getItem(tokenKey) || sessionStorage.getItem(tokenKey));
      if (!hasTok) continue;
      const raw = localStorage.getItem(userKey) || sessionStorage.getItem(userKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.role) {
          return parsed as StaffSessionUser;
        }
      }
    }

    // Fail closed: never escalate to super_admin when user metadata is missing
    return { role: 'unauthenticated' };
  } catch {
    // Ignore storage parse failure
  }
  return { role: 'unauthenticated' };
}

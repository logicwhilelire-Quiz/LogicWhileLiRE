/**
 * Persistent browser-profile device ID + per-tab ID helpers for single-device exam lock.
 * - deviceId lives in localStorage (identical across refreshes in one browser, unique per laptop/profile)
 * - tabId lives in sessionStorage (unique per open tab so multi-tab usage is also detected cleanly)
 */

let memoryDeviceId: string | null = null;
let memoryTabId: string | null = null;

function randomId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID()}`;
    }
  } catch { /* fallback below */ }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function getClientDeviceId(): string {
  if (typeof window === 'undefined') return 'srv_device';
  try {
    const existing = window.localStorage.getItem('lw_device_id');
    if (existing && existing.trim()) return existing.trim();
    const created = randomId('dev');
    window.localStorage.setItem('lw_device_id', created);
    return created;
  } catch {
    if (!memoryDeviceId) memoryDeviceId = randomId('dev');
    return memoryDeviceId;
  }
}

export function getClientTabId(): string {
  if (typeof window === 'undefined') return 'srv_tab';
  try {
    const existing = window.sessionStorage.getItem('lw_tab_id');
    if (existing && existing.trim()) return existing.trim();
    const created = randomId('tab');
    window.sessionStorage.setItem('lw_tab_id', created);
    return created;
  } catch {
    if (!memoryTabId) memoryTabId = randomId('tab');
    return memoryTabId;
  }
}

export function getStoredTabToken(examCode: string): string | undefined {
  if (typeof window === 'undefined' || !examCode) return undefined;
  try {
    return window.sessionStorage.getItem(`lw_tab_token_${examCode.toUpperCase()}`) || undefined;
  } catch {
    return undefined;
  }
}

export function setStoredTabToken(examCode: string, token?: string | null): void {
  if (typeof window === 'undefined' || !examCode || !token) return;
  try {
    window.sessionStorage.setItem(`lw_tab_token_${examCode.toUpperCase()}`, String(token));
  } catch { /* ignore storage restrictions */ }
}

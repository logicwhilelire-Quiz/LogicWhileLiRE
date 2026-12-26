/**
 * LogicWhileLiRE — Client Configuration Module
 * Single authoritative source of truth for API, WebSocket, and Environment settings.
 */

// Priority: VITE_API_URL or VITE_API_BASE_URL
const rawApiUrl = (import.meta as any).env?.VITE_API_URL || (import.meta as any).env?.VITE_API_BASE_URL;
const rawSocketUrl = (import.meta as any).env?.VITE_SOCKET_URL;

// Detect if running on localhost / loopback (e.g. local dev, vite preview, or local testing)
const isLocalhostHost = typeof window !== 'undefined' && (
  !window.location.hostname ||
  window.location.hostname === 'localhost' ||
  window.location.hostname === '127.0.0.1' ||
  window.location.hostname.endsWith('.local')
);

// On localhost, route through local reverse proxy (serve-live.ps1). On remote production, connect directly to Render API with verified CORS.
const defaultProductionApiUrl = 'https://logicwhilelire-api.onrender.com';
const resolvedApiUrl = isLocalhostHost
  ? (typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'http://localhost:5173')
  : (rawApiUrl || defaultProductionApiUrl);

const resolvedSocketUrl = isLocalhostHost
  ? (typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'http://localhost:5173')
  : (rawSocketUrl || resolvedApiUrl);

export const API_BASE_URL: string = resolvedApiUrl.replace(/\/+$/, '');
export const SOCKET_URL: string = resolvedSocketUrl.replace(/\/+$/, '');

export const SUPABASE_URL: string = (import.meta as any).env?.VITE_SUPABASE_URL || 'https://xhutjekdbyccscselzdy.supabase.co';
export const SUPABASE_ANON_KEY: string = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || 'sb_publishable_dNAfXpoQ-y4EAPF3RCh4dw_LnpRLEcw';

import axios from 'axios';

// Ensure all client axios requests support cross-origin credentials (HttpOnly cookies)
axios.defaults.withCredentials = true;
// 60-second timeout ensures Render free-tier cold starts (~25-35s) complete cleanly without premature timeout aborts
axios.defaults.timeout = 60000;

// Request interceptor to automatically attach the appropriate portal token without cross-portal leakage
axios.interceptors.request.use((reqConfig) => {
  const adminToken = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
  const inspectorToken = localStorage.getItem('inspector_token') || sessionStorage.getItem('inspector_token');
  const facultyToken = localStorage.getItem('faculty_token') || sessionStorage.getItem('faculty_token');
  const studentToken = localStorage.getItem('student_token') || sessionStorage.getItem('student_token');
  const sessionToken = localStorage.getItem('session_token') || sessionStorage.getItem('session_token');

  if (!reqConfig.headers) {
    reqConfig.headers = {} as any;
  }

  const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
  const reqUrl = String(reqConfig.url || '');

  const staffToken =
    pathname.startsWith('/inspector') || pathname.startsWith('/admin/inspector') || reqUrl.includes('/inspector')
      ? (inspectorToken || adminToken || facultyToken)
      : pathname.startsWith('/faculty')
      ? (facultyToken || adminToken || inspectorToken)
      : (adminToken || inspectorToken || facultyToken);

  const isStaffEndpoint =
    reqUrl.includes('/api/admin') ||
    reqUrl.includes('/api/inspector') ||
    reqUrl.includes('/api/v1/inspector') ||
    reqUrl.includes('/api/live-leaderboard');

  const isStudentEndpoint =
    reqUrl.includes('/api/student') ||
    reqUrl.includes('/api/exam-code') ||
    reqUrl.includes('/api/session') ||
    reqUrl.includes('/api/auth');

  const isStaffPath =
    pathname.startsWith('/admin') ||
    pathname.startsWith('/inspector') ||
    pathname.startsWith('/faculty') ||
    pathname.startsWith('/leaderboard');

  if (!reqConfig.headers.Authorization || reqConfig.headers.Authorization === 'Bearer ') {
    if (isStaffEndpoint) {
      if (staffToken) reqConfig.headers.Authorization = `Bearer ${staffToken}`;
    } else if (isStudentEndpoint) {
      const candidateTok = studentToken || sessionToken;
      if (candidateTok) reqConfig.headers.Authorization = `Bearer ${candidateTok}`;
    } else if (isStaffPath) {
      if (staffToken) reqConfig.headers.Authorization = `Bearer ${staffToken}`;
    } else {
      const fallbackTok = studentToken || sessionToken || staffToken;
      if (fallbackTok) reqConfig.headers.Authorization = `Bearer ${fallbackTok}`;
    }
  }
  return reqConfig;
});

export const config = {
  apiBaseUrl: API_BASE_URL,
  socketUrl: SOCKET_URL,
  supabaseUrl: SUPABASE_URL,
  supabaseAnonKey: SUPABASE_ANON_KEY,
  isProd: import.meta.env.PROD,
  isDev: import.meta.env.DEV,
};

export default config;


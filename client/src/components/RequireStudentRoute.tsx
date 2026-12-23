import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { hasStaffToken } from '../lib/staffSession';

interface RequireStudentRouteProps {
  children: React.ReactElement;
  allowStaff?: boolean;
  allowActiveAttempt?: boolean;
}

function hasStudentSessionToken(): boolean {
  try {
    return Boolean(
      localStorage.getItem('studentToken') ||
      localStorage.getItem('student_token')
    );
  } catch {
    return false;
  }
}

function hasActiveExamAttempt(): boolean {
  try {
    const raw =
      localStorage.getItem('logicwhilelire_attempt') ||
      localStorage.getItem('lw_attempt');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed?.attemptId && (parsed?.session_token || parsed?.hallTicket));
  } catch {
    return false;
  }
}

/**
 * Route guard for student-facing dashboards, scorecards, and institutional reports.
 * Redirects unauthenticated visitors cleanly to /login with the original return path.
 */
export default function RequireStudentRoute({
  children,
  allowStaff = false,
  allowActiveAttempt = false,
}: RequireStudentRouteProps) {
  const location = useLocation();
  const isStudent = hasStudentSessionToken();
  const isStaff = allowStaff && hasStaffToken();
  const isAttemptHolder = allowActiveAttempt && hasActiveExamAttempt();

  if (!isStudent && !isStaff && !isAttemptHolder) {
    const redirectParam = `${location.pathname}${location.search || ''}`;
    return <Navigate to={`/login?redirect=${encodeURIComponent(redirectParam)}`} replace state={{ from: location }} />;
  }

  return children;
}

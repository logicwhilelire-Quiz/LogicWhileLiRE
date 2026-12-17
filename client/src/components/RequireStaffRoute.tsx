import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { getStaffSessionUser, hasStaffToken } from '../lib/staffSession';

interface RequireStaffRouteProps {
  children: React.ReactElement;
  allowedRoles?: string[];
  loginPath?: string;
}

const DEFAULT_STAFF_ROLES = ['super_admin', 'admin', 'inspector', 'college_admin', 'faculty', 'paper_setter'];

export default function RequireStaffRoute({
  children,
  allowedRoles = DEFAULT_STAFF_ROLES,
  loginPath,
}: RequireStaffRouteProps) {
  const location = useLocation();
  const hasToken = hasStaffToken();
  const user = getStaffSessionUser(location.pathname);
  const role = String(user?.role || '').toLowerCase();

  const isAuthorized = hasToken && Boolean(role) && role !== 'student' && role !== 'unauthenticated' && allowedRoles.includes(role);

  if (!isAuthorized) {
    // If already signed in as faculty hitting an admin-only route, bounce safely to faculty workspace
    if (hasToken && role === 'faculty') {
      return <Navigate to="/admin/questions" replace state={{ from: location, accessDenied: true }} />;
    }

    const defaultLogin =
      loginPath ||
      (location.pathname.startsWith('/inspector')
        ? '/inspector/login'
        : location.pathname.startsWith('/faculty')
          ? '/faculty/login'
          : '/admin/login');
    const redirectParam = `${location.pathname}${location.search || ''}`;
    const target = `${defaultLogin}?redirect=${encodeURIComponent(redirectParam)}`;
    return <Navigate to={target} replace state={{ from: location }} />;
  }

  return children;
}

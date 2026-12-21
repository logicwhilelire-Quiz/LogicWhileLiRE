import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import BrandLogo from '../BrandLogo';
import ThemeToggle from '../ui/ThemeToggle';
import { getStaffSessionUser } from '../../lib/staffSession';
import {
  IconDashboard,
  IconBuilding,
  IconHierarchy,
  IconUsers,
  IconSettings,
  IconPlus,
  IconKey,
  IconBook,
  IconDownload,
  IconRadio,
  IconEye,
  IconAnalytics,
  IconCpu,
  IconFileText,
  IconMail,
  IconShield,
  IconLock,
  IconLogout,
  IconTrophy,
} from '../icons/HumanIcons';

interface AdminSidebarProps {
  activeTab?: string;
}

export default function AdminSidebar({ activeTab }: AdminSidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();

  const currentUser = getStaffSessionUser(location.pathname);

  const role = currentUser.role || 'unauthenticated';
  const isSuperAdmin = role === 'super_admin' || role === 'admin' || role === 'inspector';
  const isInspector = role === 'inspector' || role === 'college_admin';
  const isFaculty = role === 'faculty';

  const roleTitle = role === 'super_admin' || role === 'admin'
    ? 'Master Authority (Super Admin)'
    : role === 'inspector'
    ? 'Chief Exam Inspector (Full Admin Rights)'
    : isInspector
    ? `College Inspector (${currentUser.college_name || 'Active Institution'})`
    : isFaculty
    ? `Faculty Member (${currentUser.name || 'Trainer'})`
    : 'Authenticated Staff';

  const allNavItems = [
    // 0. Dashboard
    { id: 'dashboard', label: 'Admin Dashboard', path: '/admin/dashboard', icon: <IconDashboard size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },

    // Data Flow: 1. College -> 2. Branch/Year/Section -> 3. Students -> 4. Exams -> 5. Questions
    { id: 'colleges', label: '1. Colleges & Institutions', path: '/admin/colleges', icon: <IconBuilding size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'hierarchy', label: '2. Structure (Branch/Year/Sec)', path: '/admin/hierarchy', icon: <IconHierarchy size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'students', label: '3. Student Management', path: '/admin/students', icon: <IconUsers size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'exams', label: '4. Exam Control', path: '/admin/exams', icon: <IconSettings size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin', 'faculty'] },
    { id: 'create', label: 'Create Exam', path: '/admin/create-exam', icon: <IconPlus size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'exam-codes', label: 'Exam Codes', path: '/admin/exam-codes', icon: <IconKey size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'questions', label: '5. Question Bank', path: '/admin/questions', icon: <IconBook size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin', 'faculty'] },
    { id: 'import', label: 'Import Questions (Excel)', path: '/admin/import', icon: <IconDownload size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },

    // Telemetry & Invigilation
    { id: 'inspector', label: 'Inspector Live Console', path: '/admin/inspector', icon: <IconRadio size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'monitor', label: 'Live Monitor Console', path: '/admin/monitor', icon: <IconEye size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'leaderboard', label: 'Application Leaderboard', path: '/leaderboard', icon: <IconTrophy size={16} />, roles: ['super_admin', 'admin', 'inspector'] },

    // Results, Analytics & Audits
    { id: 'results', label: 'Results & Reports', path: '/admin/results', icon: <IconAnalytics size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin', 'faculty'] },
    { id: 'analytics', label: 'Exam Analytics', path: '/admin/analytics', icon: <IconCpu size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'activity', label: 'Activity & Audit Logs', path: '/admin/activity', icon: <IconFileText size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'mail-logs', label: 'Email Dispatch Logs', path: '/admin/mail-logs', icon: <IconMail size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },

    // Master Governance
    { id: 'staff', label: 'Staff & Permissions', path: '/admin/staff', icon: <IconShield size={16} />, roles: ['super_admin', 'admin'] },
    { id: 'health', label: 'System Health & Errors', path: '/admin/health', icon: <IconCpu size={16} />, roles: ['super_admin', 'admin', 'inspector', 'college_admin'] },
    { id: 'settings', label: 'System & Backups', path: '/admin/settings', icon: <IconLock size={16} />, roles: ['super_admin', 'admin'] },
  ];

  const navItems = allNavItems.filter((item) => item.roles.includes(role));

  const handleLogout = () => {
    const wasInspector = isInspector;
    const wasFaculty = isFaculty;
    localStorage.removeItem('admin_token');
    localStorage.removeItem('admin_user');
    localStorage.removeItem('inspector_token');
    localStorage.removeItem('inspector_user');
    localStorage.removeItem('faculty_token');
    localStorage.removeItem('faculty_user');
    sessionStorage.removeItem('admin_token');
    sessionStorage.removeItem('inspector_token');
    sessionStorage.removeItem('faculty_token');
    navigate(wasFaculty ? '/faculty/login' : wasInspector ? '/inspector' : '/admin');
  };

  return (
    <aside className="admin-sidebar" style={{ width: 260, flexShrink: 0 }}>
      {/* Brand & Theme Header */}
      <div style={{ marginBottom: 20, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <a
          href="https://logicwhile.com"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="LogicWhile — Visit logicwhile.com"
          title="Visit LogicWhile (logicwhile.com)"
          style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', filter: 'drop-shadow(0 0 6px rgba(255, 180, 0, 0.35))' }}
        >
          <BrandLogo size="xs" showTagline={false} />
        </a>
        <ThemeToggle compact />
      </div>

      {/* Admin / Inspector Identity Badge */}
      <div
        style={{
          padding: '11px 14px',
          borderRadius: 12,
          background: isSuperAdmin
            ? 'rgba(255, 180, 0, 0.08)'
            : isInspector
            ? 'rgba(255, 122, 0, 0.09)'
            : 'rgba(59, 130, 246, 0.09)',
          border: isSuperAdmin
            ? '1px solid rgba(255, 180, 0, 0.35)'
            : isInspector
            ? '1px solid rgba(255, 122, 0, 0.35)'
            : '1px solid rgba(59, 130, 246, 0.3)',
          marginBottom: 18,
        }}
      >
        <div style={{ fontSize: '0.7rem', color: '#94A3B8', fontWeight: 500, marginBottom: 4 }}>
          <span style={{ color: '#FF7A00', fontWeight: 700 }}>LogicWhile</span><span style={{ color: '#FDE047', fontWeight: 700 }}>LiRE</span> Platform
        </div>
        <div style={{ fontSize: '0.72rem', color: isSuperAdmin ? '#FFB400' : isInspector ? '#FB923C' : '#60A5FA', fontWeight: 600 }}>
          {isSuperAdmin ? 'Super Admin Access' : isInspector ? 'Inspector Console' : 'Faculty Portal'}
        </div>
        <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--color-text, #FFFFFF)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 2 }}>
          {currentUser.name || currentUser.email || (isInspector ? 'College Inspector' : 'Super Administrator')}
        </div>
        {(currentUser.username || currentUser.email || currentUser.id) && (
          <div style={{ fontSize: '0.7rem', fontFamily: 'monospace', color: '#94A3B8', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            Login ID: <span style={{ color: '#E2E8F0', fontWeight: 600 }}>{currentUser.username || currentUser.email || currentUser.id}</span>
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
          <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: isSuperAdmin ? '#FFB400' : isInspector ? '#FF7A00' : '#3B82F6' }} />
          <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted, #94A3B8)', fontWeight: 500 }}>{roleTitle}</span>
        </div>
      </div>

      {/* Navigation Links */}
      <div className="admin-sidebar-title" style={{ fontSize: '0.72rem', fontWeight: 500, color: 'var(--color-text-faint)', marginTop: 8, marginBottom: 8 }}>
        {isInspector ? 'Inspection center' : 'Control center'}
      </div>

      <nav style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
        {navItems.map((item) => {
          const isActive = activeTab === item.id || location.pathname === item.path || (item.id === 'dashboard' && location.pathname === '/admin/dashboard');
          return (
            <button
              key={item.id}
              onClick={() => navigate(item.path)}
              className={`admin-nav-item ${isActive ? 'active' : ''}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                height: 36,
                padding: '0 12px',
                borderRadius: 8,
                fontSize: '0.86rem',
                fontWeight: isActive ? 600 : 500,
                color: isActive ? '#FFFFFF' : 'var(--color-text-muted)',
                background: isActive ? 'rgba(255, 180, 0, 0.14)' : 'transparent',
                border: isActive ? '1px solid rgba(255, 180, 0, 0.35)' : '1px solid transparent',
                cursor: 'pointer',
                textAlign: 'left',
                width: '100%',
                transition: 'background-color 150ms cubic-bezier(0.22, 1, 0.36, 1), color 150ms cubic-bezier(0.22, 1, 0.36, 1), border-color 150ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <span style={{ color: isActive ? '#FFB400' : 'var(--color-text-faint)', display: 'inline-flex', width: 18, justifyContent: 'center', flexShrink: 0 }}>{item.icon}</span>
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Portal Home + Logout */}
      <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <button
          onClick={() => navigate('/')}
          className="admin-nav-item"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: '#FFB400',
            width: '100%',
            padding: '8px 14px',
            background: 'rgba(255, 180, 0, 0.08)',
            border: '1px solid rgba(255, 180, 0, 0.25)',
            borderRadius: 8,
            cursor: 'pointer',
            fontSize: '0.82rem',
            fontWeight: 700,
          }}
        >
          <span>← LogicWhile Home</span>
        </button>
        <button
          onClick={handleLogout}
          className="admin-nav-item"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: 'var(--color-danger, #EF4444)',
            width: '100%',
            padding: '10px 14px',
            background: 'transparent',
            border: 'none',
            borderRadius: 8,
            cursor: 'pointer',
            fontSize: '0.84rem',
            fontWeight: 600,
          }}
        >
          <IconLogout size={16} />
          <span>Logout Portal</span>
        </button>
        <div style={{ fontSize: '0.68rem', color: 'var(--color-text-faint, #64748b)', textAlign: 'center', marginTop: 10, lineHeight: 1.4 }}>
          <strong style={{ color: '#FF7A00' }}>LogicWhile</strong> · <em>LIRE Assessment Division</em><br />Official Institutional Sub-Branch
        </div>
      </div>
    </aside>
  );
}

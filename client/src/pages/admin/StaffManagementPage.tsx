import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  listStaff,
  createStaff,
  toggleStaffActive,
  resetStaffPassword,
  updateStaffPermissions,
  deleteStaff,
  getHierarchyOverview,
  type StaffMember,
} from '../../lib/api';
import AdminSidebar from '../../components/layout/AdminSidebar';
import AnimatedPage from '../../components/AnimatedPage';
import AnimatedCounter from '../../components/AnimatedCounter';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';
import { getStaffSessionUser, hasStaffToken } from '../../lib/staffSession';
import {
  IconShield,
  IconPlus,
  IconAlert,
  IconCheck,
  IconCross,
  IconBuilding,
  IconUsers,
  IconKey,
  IconSliders,
  IconTrash,
} from '../../components/icons/HumanIcons';

export const FACULTY_PERMISSIONS = [
  {
    key: 'create_questions',
    label: 'Author & Edit Questions',
    description: 'Create, update, and delete assessment questions and question banks.',
    badge: 'Questions',
  },
  {
    key: 'upload_excel',
    label: 'Upload Excel & Rosters',
    description: 'Bulk upload question spreadsheets (.xlsx) and candidate student rosters.',
    badge: 'Uploads',
  },
  {
    key: 'view_results',
    label: 'View Results & Analytics',
    description: 'Access exam sessions, participant history, and question/topic performance breakdown.',
    badge: 'Results',
  },
  {
    key: 'export_data',
    label: 'Export Data & Reports',
    description: 'Export official Excel grade sheets, PDF score reports, and student batches.',
    badge: 'Exports',
  },
  {
    key: 'manage_exams',
    label: 'Create & Manage Exams',
    description: 'Create new exams, toggle active status, and modify assessment parameters.',
    badge: 'Exams',
  },
  {
    key: 'manage_students',
    label: 'Manage Students & Resets',
    description: 'Create and update student profiles, reset passwords, and manage enrollments.',
    badge: 'Students',
  },
];

export default function StaffManagementPage() {
  const navigate = useNavigate();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [colleges, setColleges] = useState<Array<{ id: number; college_name: string; college_code?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  
  // Permission Matrix Modal State
  const [selectedStaffForPerms, setSelectedStaffForPerms] = useState<StaffMember | null>(null);
  const [activePermissions, setActivePermissions] = useState<string[]>([]);
  const [savingPerms, setSavingPerms] = useState(false);

  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'faculty' as 'faculty' | 'super_admin' | 'inspector',
    college_id: 1,
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [staffSearch, setStaffSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [page, setPage] = useState(1);
  const STAFF_PAGE_SIZE = 15;

  const currentUser = getStaffSessionUser();

  const isSuperAdmin = currentUser.role === 'super_admin' || currentUser.role === 'admin';

  useEffect(() => {
    if (!hasStaffToken()) {
      navigate('/admin/login', { replace: true });
      return;
    }
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    fetchStaff();
  }, [isSuperAdmin, navigate]);

  async function fetchStaff() {
    setLoading(true);
    try {
      const [res, hierRes] = await Promise.all([
        listStaff(),
        getHierarchyOverview().catch(() => null),
      ]);
      if (res.data?.staff) {
        setStaff(res.data.staff);
      }
      if (hierRes?.data?.success && Array.isArray(hierRes.data.colleges)) {
        setColleges(hierRes.data.colleges);
        if (hierRes.data.colleges.length > 0) {
          setForm((prev) => ({
            ...prev,
            college_id: hierRes.data.colleges.some((c: any) => c.id === prev.college_id)
              ? prev.college_id
              : hierRes.data.colleges[0].id,
          }));
        }
      }
    } catch (err: any) {
      if (err?.response?.status === 401) {
        setError('Admin session expired. Please re-authenticate.');
      } else {
        setError(err?.response?.data?.error || err?.message || 'Failed to load staff accounts from server.');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleToggleStatus(member: StaffMember) {
    setError('');
    setSuccessMsg('');
    try {
      const res = await toggleStaffActive(member.id, !member.is_active);
      setStaff((prev) =>
        prev.map((s) => (s.id === member.id ? { ...s, is_active: !member.is_active } : s))
      );
      setSuccessMsg(res.data?.message || 'Status updated successfully');
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to update staff status');
    }
  }

  async function handleResetPassword(member: StaffMember) {
    if (!confirm(`Reset password for ${member.name} (${member.email})? A new temporary password will be generated and emailed.`)) {
      return;
    }
    setError('');
    setSuccessMsg('');
    try {
      const res = await resetStaffPassword(member.id);
      setSuccessMsg(`Temporary password generated for ${member.name}: ${res.data.temporaryPassword} (Welcome/Reset email dispatched)`);
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to reset staff password');
    }
  }

  function openPermissionsModal(member: StaffMember) {
    setSelectedStaffForPerms(member);
    setActivePermissions(member.permissions || ['create_questions', 'view_results']);
    setError('');
    setSuccessMsg('');
  }

  function togglePermission(key: string) {
    setActivePermissions((prev) =>
      prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]
    );
  }

  async function handleSavePermissions() {
    if (!selectedStaffForPerms) return;
    setSavingPerms(true);
    setError('');
    setSuccessMsg('');
    try {
      await updateStaffPermissions(selectedStaffForPerms.id, activePermissions);
      setStaff((prev) =>
        prev.map((s) =>
          s.id === selectedStaffForPerms.id ? { ...s, permissions: activePermissions } : s
        )
      );
      setSuccessMsg(`Permissions updated successfully for ${selectedStaffForPerms.name}`);
      setSelectedStaffForPerms(null);
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to update permissions');
    } finally {
      setSavingPerms(false);
    }
  }

  async function handleDeleteStaff(member: StaffMember) {
    if (
      !confirm(
        `Are you sure you want to permanently delete staff account for ${member.name} (${member.email})?`
      )
    ) {
      return;
    }
    setError('');
    setSuccessMsg('');
    try {
      await deleteStaff(member.id);
      setStaff((prev) => prev.filter((s) => s.id !== member.id));
      setSuccessMsg(`Staff account for ${member.name} deleted successfully`);
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to delete staff account');
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    const cleanName = form.name.trim();
    const cleanEmail = form.email.trim();
    const cleanPass = form.password.trim();
    if (cleanName.length < 2) {
      setError('Full Name must be at least 2 characters.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid institutional email address.');
      return;
    }
    if (cleanPass) {
      if (['super_admin', 'inspector'].includes(form.role)) {
        if (cleanPass.length < 8 || !/[A-Z]/.test(cleanPass) || !/[a-z]/.test(cleanPass) || !/\d/.test(cleanPass) || !/[^A-Za-z0-9]/.test(cleanPass)) {
          setError('Admin/Inspector password must be at least 8 characters and include uppercase, lowercase, number, and symbol (or leave blank to auto-generate).');
          return;
        }
      } else if (cleanPass.length < 6) {
        setError('Temporary password must be at least 6 characters (or leave blank to auto-generate).');
        return;
      }
    }
    setSubmitting(true);
    try {
      const payload: any = {
        name: cleanName,
        email: cleanEmail,
        password: cleanPass || undefined,
        role: form.role,
      };
      if (form.role === 'inspector') {
        payload.college_id = Number(form.college_id) || 1;
      }
      const res = await createStaff(payload);
      if (res.data?.staff) {
        setStaff((prev) => [res.data.staff, ...prev]);
        setSuccessMsg(
          `Staff account created for ${res.data.staff.name}! Temporary password: ${res.data.temporaryPassword || 'Generated'} (Welcome email dispatched)`
        );
        setShowCreateModal(false);
        setForm({ name: '', email: '', password: '', role: 'faculty', college_id: colleges[0]?.id ?? 1 });
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Failed to create staff account');
    } finally {
      setSubmitting(false);
    }
  }

  if (!isSuperAdmin) {
    return (
      <AnimatedPage>
        <div className="page-center">
          <div className="card text-center" style={{ maxWidth: 440, padding: 36 }}>
            <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center' }}>
              <IconShield size={48} color="#2B7FFF" />
            </div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: 800, marginBottom: 8 }}>Access Restricted</h2>
            <p className="text-muted text-sm mb-3">
              Staff Management is restricted to Institutional Super Administrators.
            </p>
            <button className="btn btn-primary" onClick={() => navigate('/admin/dashboard')}>
              Return to My Assessments
            </button>
          </div>
        </div>
      </AnimatedPage>
    );
  }

  const facultyCount = staff.filter((s) => s.role === 'faculty').length;
  const inspectorCount = staff.filter((s) => s.role === 'inspector' || s.role === 'college_admin').length;
  const superAdminCount = staff.filter((s) => s.role === 'super_admin' || s.role === 'admin').length;
  const activeCount = staff.filter((s) => s.is_active).length;

  const filteredStaff = staff.filter((member) => {
    if (roleFilter === 'super_admin' && member.role !== 'super_admin' && member.role !== 'admin') return false;
    if (roleFilter === 'inspector' && member.role !== 'inspector' && member.role !== 'college_admin') return false;
    if (roleFilter === 'faculty' && member.role !== 'faculty') return false;
    if (statusFilter === 'ACTIVE' && !member.is_active) return false;
    if (statusFilter === 'INACTIVE' && member.is_active) return false;
    if (staffSearch.trim()) {
      const q = staffSearch.toLowerCase().trim();
      const hay = `${member.name || ''} ${member.email || ''} ${(member as any).username || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const staffTotalPages = Math.max(1, Math.ceil(filteredStaff.length / STAFF_PAGE_SIZE));
  const safeStaffPage = Math.min(page, staffTotalPages);
  const paginatedStaff = filteredStaff.slice((safeStaffPage - 1) * STAFF_PAGE_SIZE, safeStaffPage * STAFF_PAGE_SIZE);

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="staff" />

        {/* Main Content */}
        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h1 style={{ fontSize: '1.7rem', fontWeight: 800, marginBottom: 4 }}>Staff Governance & Role Hierarchy</h1>
              <p className="text-muted text-sm">
                Manage Super Admins, College Inspectors (Principals), and Faculty Trainers with server-side role enforcement.
              </p>
            </div>
            <button
              id="add-faculty-btn"
              className="btn btn-primary"
              onClick={() => setShowCreateModal(true)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <IconPlus size={14} /> Add Staff / Inspector / Faculty
            </button>
          </div>

          {error && (
            <div className="alert alert-error mb-2" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><IconAlert size={14} /> {error}</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={fetchStaff}>Retry</button>
            </div>
          )}
          {successMsg && <div className="alert alert-success mb-2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><IconCheck size={14} color="#10B981" /> {successMsg}</div>}

          {/* Super Admin 2FA Governance Policy Banner */}
          <div className="lw-glass" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, padding: '14px 18px', marginBottom: 20, borderRadius: 14, border: '1px solid rgba(99,102,241,0.35)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <IconShield size={18} color="#818cf8" />
              <div>
                <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--color-text)' }}>
                  Super Admin 2FA Policy: <span style={{ color: 'var(--lw-emerald-text, #34D399)' }}>Recommended &amp; Enforced via TOTP</span>
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                  Admin-only page (Inspector &amp; Faculty receive HTTP 403). Manage per-role permissions, active status, password resets, and audit trail below.
                </div>
              </div>
            </div>
            <Link to="/admin/activity" className="btn btn-sm btn-outline" style={{ textDecoration: 'none', fontSize: '0.76rem', fontWeight: 700 }}>
              Open Security Audit Log →
            </Link>
          </div>

          {/* Role Capabilities Summary Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12, marginBottom: 20 }}>
            <div className="card card-sm" style={{ borderLeft: '3px solid #6366f1', padding: '12px 14px' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--lw-blue-text, #60A5FA)', marginBottom: 4 }}>SUPER ADMIN / ADMIN</div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>Full access: Staff CRUD, Backups, Settings, Colleges, Hierarchy, Exams, Monitor, Leaderboard &amp; Mail Logs.</div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #EAB308', padding: '12px 14px' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--lw-gold-text, #FACC15)', marginBottom: 4 }}>INSPECTOR (OPS)</div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>Lobby, Start/Stop, Monitor, Leaderboard, Issues, Results Publish &amp; Restart. Blocked (403) from Staff, Settings &amp; Backups.</div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #10B981', padding: '12px 14px' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--lw-emerald-text, #34D399)', marginBottom: 4 }}>FACULTY (SCOPED)</div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>Question Bank, Assigned Exams &amp; Scoped Results. Blocked (403) from Leaderboard, Monitor, Mail, Staff &amp; Backups.</div>
            </div>
          </div>

          {/* Metric cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 28 }}>
            <div className="card card-sm">
              <div className="text-muted text-xs font-mono" style={{ textTransform: 'uppercase', marginBottom: 6 }}>
                Faculty Members
              </div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)' }}>
                <AnimatedCounter value={facultyCount} />
              </div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #EAB308' }}>
              <div className="text-muted text-xs font-mono" style={{ textTransform: 'uppercase', marginBottom: 6 }}>
                Inspectors (Principals)
              </div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: '#FACC15' }}>
                <AnimatedCounter value={inspectorCount} />
              </div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #6366f1' }}>
              <div className="text-muted text-xs font-mono" style={{ textTransform: 'uppercase', marginBottom: 6 }}>
                Super Admins
              </div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: '#818cf8' }}>
                <AnimatedCounter value={superAdminCount} />
              </div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid var(--color-success)' }}>
              <div className="text-muted text-xs font-mono" style={{ textTransform: 'uppercase', marginBottom: 6 }}>
                Active Accounts
              </div>
              <div style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-success)' }}>
                <AnimatedCounter value={activeCount} />
              </div>
            </div>
          </div>

          <PortalTableToolbar
            searchValue={staffSearch}
            onSearchChange={(val) => { setStaffSearch(val); setPage(1); }}
            searchPlaceholder="Search staff by name or email..."
            searchInputId="staff-search-input"
            totalItems={staff.length}
            filteredItems={filteredStaff.length}
            page={safeStaffPage}
            pageSize={STAFF_PAGE_SIZE}
            itemLabel="staff accounts"
            hasActiveFilters={roleFilter !== 'ALL' || statusFilter !== 'ALL'}
            onResetFilters={() => { setStaffSearch(''); setRoleFilter('ALL'); setStatusFilter('ALL'); setPage(1); }}
            filters={(
              <>
                <select
                  aria-label="Filter staff by role"
                  className="form-input form-input-sm"
                  value={roleFilter}
                  onChange={(e) => { setRoleFilter(e.target.value); setPage(1); }}
                  style={{ width: 'auto', minWidth: 150 }}
                >
                  <option value="ALL">All Roles</option>
                  <option value="super_admin">Super Admins</option>
                  <option value="inspector">Inspectors</option>
                  <option value="faculty">Faculty</option>
                </select>
                <select
                  aria-label="Filter staff by status"
                  className="form-input form-input-sm"
                  value={statusFilter}
                  onChange={(e) => { setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE'); setPage(1); }}
                  style={{ width: 'auto', minWidth: 135 }}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="ACTIVE">Active Only</option>
                  <option value="INACTIVE">Disabled Only</option>
                </select>
              </>
            )}
          />

          {/* Staff Table */}
          <div className="card lw-glass-strong" style={{ padding: '24px', borderRadius: 16 }}>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: 16, color: 'var(--color-text)' }}>
              Authorized Personnel Roster &amp; Security
            </h2>

            {loading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[1, 2, 3].map((i) => (
                  <div key={i} className="skeleton" style={{ height: 60, borderRadius: 10 }} />
                ))}
              </div>
            ) : filteredStaff.length === 0 ? (
              <p className="text-muted text-sm text-center py-4">
                {staff.length === 0 ? 'No staff members registered.' : 'No staff accounts match your current search/filter criteria.'}
              </p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
              <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left' }}>
                    <th style={{ padding: '12px' }}>Staff Name & Email</th>
                    <th style={{ padding: '12px' }}>Role &amp; Scope</th>
                    <th style={{ padding: '12px' }}>2FA Security</th>
                    <th style={{ padding: '12px' }}>Last Login / Device</th>
                    <th style={{ padding: '12px' }}>Status</th>
                    <th style={{ padding: '12px' }}>Created</th>
                    <th style={{ padding: '12px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedStaff.map((member) => {
                    const isSelf = member.id === currentUser.id;
                    const roleLabel =
                      member.role === 'super_admin' || member.role === 'admin'
                        ? 'Super Admin'
                        : member.role === 'inspector' || member.role === 'college_admin'
                        ? `Inspector (College #${member.college_id || 1})`
                        : 'Faculty Member';
                    const roleIcon =
                      member.role === 'super_admin' || member.role === 'admin' ? (
                        <IconShield size={12} color="#93C5FD" />
                      ) : member.role === 'inspector' || member.role === 'college_admin' ? (
                        <IconBuilding size={12} color="#FDE047" />
                      ) : (
                        <IconUsers size={12} color="#6EE7B7" />
                      );

                    return (
                      <tr key={member.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                        <td style={{ padding: '12px' }}>
                          <div style={{ fontWeight: 700, color: 'var(--color-text)' }}>{member.name}</div>
                          <div className="text-muted text-xs font-mono">{member.email}</div>
                        </td>
                        <td style={{ padding: '12px' }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 8,
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              background:
                                member.role === 'super_admin' || member.role === 'admin'
                                  ? 'rgba(59, 130, 246, 0.16)'
                                  : member.role === 'inspector' || member.role === 'college_admin'
                                  ? 'rgba(234, 179, 8, 0.16)'
                                  : 'rgba(16, 185, 129, 0.16)',
                              color:
                                member.role === 'super_admin' || member.role === 'admin'
                                  ? 'var(--lw-blue-text, #60A5FA)'
                                  : member.role === 'inspector' || member.role === 'college_admin'
                                  ? 'var(--lw-gold-text, #FACC15)'
                                  : 'var(--lw-emerald-text, #34D399)',
                            }}
                          >
                            {roleIcon}
                            {roleLabel}
                          </span>
                        </td>
                        <td style={{ padding: '12px' }}>
                          {member.two_factor_enabled ? (
                            <span style={{ fontSize: '0.74rem', color: 'var(--lw-emerald-text, #34D399)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconKey size={12} color="var(--lw-emerald-text, #34D399)" /> 2FA Active (TOTP)
                            </span>
                          ) : (member.role === 'super_admin' || member.role === 'admin') ? (
                            <span style={{ fontSize: '0.74rem', color: 'var(--lw-gold-text, #FBBF24)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconAlert size={12} color="var(--lw-gold-text, #FBBF24)" /> 2FA Required
                            </span>
                          ) : (
                            <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                              Standard Password
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '12px', fontSize: '0.76rem', color: 'var(--color-text)' }}>
                          <div>{(member as any).last_login_at ? new Date((member as any).last_login_at).toLocaleString() : 'Never logged in'}</div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                            {[(member as any).last_device, (member as any).last_ip].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </td>
                        <td style={{ padding: '12px' }}>
                          <span className={`badge ${member.is_active ? 'badge-success' : 'badge-danger'}`}>
                            {member.is_active ? '● Active' : '○ Deactivated'}
                          </span>
                        </td>
                        <td className="text-muted text-xs" style={{ padding: '12px' }}>
                          {member.created_at && !Number.isNaN(new Date(member.created_at).getTime())
                            ? new Date(member.created_at).toLocaleDateString()
                            : '—'}
                        </td>
                        <td style={{ padding: '12px', textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center' }}>
                            {member.role === 'faculty' && (
                              <button
                                id={`perms-btn-${member.id}`}
                                className="btn btn-sm btn-secondary"
                                style={{ padding: '3px 8px', fontSize: '0.74rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                onClick={() => openPermissionsModal(member)}
                                title="Configure Faculty Permission Matrix"
                              >
                                <IconSliders size={12} /> Matrix ({member.permissions?.length ?? 2})
                              </button>
                            )}
                            <button
                              className="btn btn-sm btn-ghost"
                              style={{ padding: '3px 8px', fontSize: '0.74rem' }}
                              onClick={() => handleResetPassword(member)}
                            >
                              Reset PW
                            </button>
                            {!isSelf && (
                              <>
                                <button
                                  id={`toggle-staff-${member.id}`}
                                  className={`btn btn-sm ${member.is_active ? 'btn-danger' : 'btn-primary'}`}
                                  style={{ padding: '3px 8px', fontSize: '0.74rem' }}
                                  onClick={() => handleToggleStatus(member)}
                                >
                                  {member.is_active ? 'Deactivate' : 'Reactivate'}
                                </button>
                                <button
                                  id={`delete-staff-${member.id}`}
                                  className="btn btn-sm btn-ghost text-danger"
                                  style={{ padding: '3px 8px', fontSize: '0.74rem', color: 'var(--color-danger)', display: 'inline-flex', alignItems: 'center' }}
                                  onClick={() => handleDeleteStaff(member)}
                                  title="Delete Staff Account"
                                >
                                  <IconTrash size={13} color="var(--color-danger)" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            )}
            <PaginationBar
              page={safeStaffPage}
              pageSize={STAFF_PAGE_SIZE}
              totalItems={filteredStaff.length}
              onPageChange={setPage}
              itemLabel="staff accounts"
            />
          </div>
        </main>

        {/* Create Staff Modal */}
        {showCreateModal && (
          <div className="modal-overlay" onClick={() => setShowCreateModal(false)}>
            <div
              className="modal animate-slide-up"
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: 480 }}
            >
              <h3 style={{ fontSize: '1.25rem', fontWeight: 800, marginBottom: 6 }}>
                Create Staff / Inspector Account
              </h3>
              <p className="text-muted text-sm mb-3">
                Account creation dispatches a welcome email with a temporary password and requires a password change on first login.
              </p>

              <form onSubmit={handleCreate}>
                <div className="form-group">
                  <label className="form-label" htmlFor="staff-name">Full Name *</label>
                  <input
                    id="staff-name"
                    className="form-input"
                    type="text"
                    required
                    placeholder="e.g. Dr. K. V. Rao / Faculty Trainer"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="staff-email">Institutional Email *</label>
                  <input
                    id="staff-email"
                    className="form-input"
                    type="email"
                    required
                    placeholder="e.g. faculty@logicwhilelire.com"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="staff-password">Temporary Password (Leave blank to auto-generate)</label>
                  <input
                    id="staff-password"
                    className="form-input"
                    type="password"
                    placeholder="Auto-generated if left blank"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="staff-role">Role Assignment *</label>
                  <select
                    id="staff-role"
                    className="form-input"
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value as any })}
                  >
                    <option value="faculty">Faculty / Trainer (Scoped to own assessments & questions)</option>
                    <option value="inspector">Inspector (College Principal Level - Scoped to college)</option>
                    <option value="super_admin">Super Administrator (Full platform control & backups)</option>
                  </select>
                </div>

                {form.role === 'inspector' && (
                  <div className="form-group">
                    <label className="form-label" htmlFor="staff-college">Assigned College Scope *</label>
                    <select
                      id="staff-college"
                      className="form-input"
                      value={form.college_id}
                      onChange={(e) => setForm({ ...form, college_id: Number(e.target.value) })}
                    >
                      {colleges.length > 0 ? (
                        colleges.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.college_name} {c.college_code ? `(${c.college_code})` : `(#${c.id})`}
                          </option>
                        ))
                      ) : (
                        <option value={form.college_id}>Default College (#{form.college_id})</option>
                      )}
                    </select>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 24 }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setShowCreateModal(false)}
                    disabled={submitting}
                  >
                    Cancel
                  </button>
                  <button
                    id="submit-create-staff-btn"
                    type="submit"
                    className="btn btn-primary"
                    disabled={submitting}
                  >
                    {submitting ? 'Creating...' : 'Enroll & Dispatch Welcome Email'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Permission Matrix Modal (Phase 1 RBAC) */}
        {selectedStaffForPerms && (
          <div className="modal-overlay" onClick={() => setSelectedStaffForPerms(null)}>
            <div
              className="modal animate-slide-up"
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: 580, background: 'var(--color-surface)', border: '1px solid var(--color-border-strong, rgba(59, 130, 246, 0.35))', color: 'var(--color-text)' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <IconSliders size={18} color="#60A5FA" /> Faculty Permission Matrix
                </h3>
                <span className="badge badge-primary font-mono text-xs">
                  {selectedStaffForPerms.name}
                </span>
              </div>
              <p className="text-muted text-xs mb-3">
                Tick which specific assessment capabilities this faculty member is permitted to execute. Unchecked actions will be blocked server-side on every route.
              </p>

              <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  onClick={() => setActivePermissions(FACULTY_PERMISSIONS.map((p) => p.key))}
                >
                  <IconCheck size={12} color="#10B981" /> Select All Permissions
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  onClick={() => setActivePermissions([])}
                >
                  <IconCross size={12} color="#EF4444" /> Clear All
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 360, overflowY: 'auto', paddingRight: 4 }}>
                {FACULTY_PERMISSIONS.map((perm) => {
                  const isChecked = activePermissions.includes(perm.key);
                  return (
                    <label
                      key={perm.key}
                      id={`perm-card-${perm.key}`}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 10,
                        background: isChecked ? 'rgba(59, 130, 246, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                        border: isChecked ? '1px solid rgba(59, 130, 246, 0.4)' : '1px solid rgba(255, 255, 255, 0.08)',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => togglePermission(perm.key)}
                        style={{ marginTop: 3, width: 18, height: 18, accentColor: 'var(--color-primary)' }}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                          <span style={{ fontWeight: 700, fontSize: '0.92rem', color: isChecked ? 'var(--lw-blue-text, #60A5FA)' : 'var(--color-text)' }}>
                            {perm.label}
                          </span>
                          <span className="badge badge-neutral text-xs" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                            {perm.badge}
                          </span>
                        </div>
                        <div className="text-muted text-xs" style={{ lineHeight: 1.4 }}>
                          {perm.description}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setSelectedStaffForPerms(null)}
                  disabled={savingPerms}
                >
                  Cancel
                </button>
                <button
                  id="save-permissions-btn"
                  type="button"
                  className="btn btn-primary"
                  onClick={handleSavePermissions}
                  disabled={savingPerms}
                >
                  {savingPerms ? 'Saving Matrix...' : 'Save Permission Matrix'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AnimatedPage>
  );
}

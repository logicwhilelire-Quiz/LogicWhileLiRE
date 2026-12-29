import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { adminLogin } from '../lib/api';
import { setActiveStaffPortal } from '../lib/staffSession';
import { collectClientLoginTelemetry } from '../lib/deviceTelemetry';
import { API_BASE_URL } from '../lib/config';
import PortalAuthShell from '../components/PortalAuthShell';
import ServerWakeupModal from '../components/ServerWakeupModal';
import { IconAlert, IconEye, IconFlash, IconShield, IconRadio, IconAward } from '../components/icons/HumanIcons';

export type StaffRoleOption = 'admin' | 'inspector' | 'faculty';

interface RoleMeta {
  key: StaffRoleOption;
  label: string;
  badgeText: string;
  title: string;
  subtitle: string;
  capabilities: string[];
  accentColor: string;
  accentGlow: string;
  placeholder: string;
  storageLastKey: string;
}

const ROLE_META: Record<StaffRoleOption, RoleMeta> = {
  admin: {
    key: 'admin',
    label: 'Admin',
    badgeText: 'Staff Portal · Master Governance',
    title: 'Staff Portal — Admin',
    subtitle: 'Full institutional control across LogicWhile LiRE assessment nodes',
    capabilities: ['College Governance', 'RBAC & Audit Ledger', 'Exam & Bank Control'],
    accentColor: '#FFB400',
    accentGlow: 'rgba(255, 180, 0, 0.25)',
    placeholder: 'admin',
    storageLastKey: 'last_admin_user',
  },
  inspector: {
    key: 'inspector',
    label: 'Inspector',
    badgeText: 'Staff Portal · Live Invigilation',
    title: 'Staff Portal — Inspector',
    subtitle: 'Synchronous lobby release, strike controls, proctor inbox & live leaderboard',
    capabilities: ['Live Leaderboard', 'Student Issue Inbox', 'Sync Clock Dispatch'],
    accentColor: '#A78BFA',
    accentGlow: 'rgba(139, 92, 246, 0.25)',
    placeholder: 'inspector',
    storageLastKey: 'last_inspector_user',
  },
  faculty: {
    key: 'faculty',
    label: 'Faculty',
    badgeText: 'Staff Portal · Faculty & Trainers',
    title: 'Staff Portal — Faculty',
    subtitle: 'Assigned sections, question bank authoring & department scorecards',
    capabilities: ['Section Scoping', 'Paper Authoring', 'Cohort Analytics'],
    accentColor: '#FF7A00',
    accentGlow: 'rgba(255, 122, 0, 0.25)',
    placeholder: 'faculty or faculty@logicwhilelire.com',
    storageLastKey: 'last_faculty_user',
  },
};

export interface StaffLoginPageProps {
  defaultRole?: StaffRoleOption;
}

export default function StaffLoginPage({ defaultRole = 'admin' }: StaffLoginPageProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const resolveInitialRole = (): StaffRoleOption => {
    const q = String(searchParams.get('role') || '').toLowerCase();
    if (q === 'admin' || q === 'inspector' || q === 'faculty') return q;
    return defaultRole;
  };

  const [selectedRole, setSelectedRole] = useState<StaffRoleOption>(resolveInitialRole);
  const meta = ROLE_META[selectedRole];

  const [username, setUsername] = useState<string>(() => localStorage.getItem(ROLE_META[resolveInitialRole()].storageLastKey) || '');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [requireTotp, setRequireTotp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [warmUpSeconds, setWarmUpSeconds] = useState(0);
  const [error, setError] = useState('');
  const [isWarmingUp, setIsWarmingUp] = useState(false);

  // Sync if prop or URL query role changes
  useEffect(() => {
    const q = String(searchParams.get('role') || '').toLowerCase();
    if (q === 'admin' || q === 'inspector' || q === 'faculty') {
      setSelectedRole(q);
    } else {
      setSelectedRole(defaultRole);
    }
  }, [defaultRole, searchParams]);

  // Proactive warm-up ping on mount
  useEffect(() => {
    fetch(`${API_BASE_URL}/api/health`, { method: 'GET', keepalive: true }).catch(() => {});
  }, []);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (loading) {
      interval = setInterval(() => setWarmUpSeconds((prev) => prev + 1), 1000);
      timer = setTimeout(() => setIsWarmingUp(true), 4500);
    } else {
      setWarmUpSeconds(0);
    }
    return () => {
      if (interval) clearInterval(interval);
      if (timer) clearTimeout(timer);
    };
  }, [loading]);

  function handleRoleSelect(role: StaffRoleOption) {
    setSelectedRole(role);
    setError('');
    setRequireTotp(false);
    setTotpCode('');
    const savedUser = localStorage.getItem(ROLE_META[role].storageLastKey) || '';
    setUsername(savedUser);
    if (window.location.pathname.startsWith('/staff')) {
      setSearchParams({ role }, { replace: true });
    }
  }

  async function handleSubmit(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!username.trim() || !password) {
      setError(`Please enter your ${meta.label.toLowerCase()} username and password.`);
      return;
    }

    setLoading(true);
    setError('');

    try {
      const res = await adminLogin({
        username: username.trim(),
        password,
        totp_code: totpCode ? totpCode.trim() : undefined,
        client_telemetry: collectClientLoginTelemetry(),
      } as any);

      if (res.data?.require_2fa && !totpCode) {
        setRequireTotp(true);
        setError('');
        setLoading(false);
        setIsWarmingUp(false);
        return;
      }

      const user = res.data?.user;
      const token = res.data?.token;
      const actualRole = String(user?.role || '').toLowerCase();

      if (selectedRole === 'admin') {
        if (actualRole !== 'super_admin' && actualRole !== 'admin') {
          setError(
            actualRole === 'inspector' || actualRole === 'college_admin'
              ? 'Access Denied: Please select the Inspector role tab to sign in.'
              : actualRole === 'faculty' || actualRole === 'paper_setter'
              ? 'Access Denied: Please select the Faculty role tab to sign in.'
              : 'Access Denied: Admin credentials required.'
          );
          setIsWarmingUp(false);
          return;
        }
      } else if (selectedRole === 'inspector') {
        if (actualRole !== 'inspector' && actualRole !== 'college_admin') {
          setError(
            actualRole === 'super_admin' || actualRole === 'admin'
              ? 'Super Admin accounts must sign in on the Admin tab. Inspector tab is strictly for Exam Inspectors.'
              : 'Access Denied: Inspector credentials required for Inspector access.'
          );
          setIsWarmingUp(false);
          return;
        }
      } else if (selectedRole === 'faculty') {
        if (actualRole !== 'faculty' && actualRole !== 'paper_setter') {
          setError(
            actualRole === 'super_admin' || actualRole === 'admin'
              ? 'Super Admin accounts must sign in on the Admin tab. Faculty tab is strictly for Faculty.'
              : 'Access Denied: Faculty credentials required for Faculty access.'
          );
          setIsWarmingUp(false);
          return;
        }
      }

      setActiveStaffPortal(selectedRole);
      if (token) {
        if (selectedRole === 'admin') localStorage.setItem('admin_token', token);
        if (selectedRole === 'inspector') localStorage.setItem('inspector_token', token);
        if (selectedRole === 'faculty') localStorage.setItem('faculty_token', token);
      }
      if (user) {
        if (selectedRole === 'admin') localStorage.setItem('admin_user', JSON.stringify(user));
        if (selectedRole === 'inspector') localStorage.setItem('inspector_user', JSON.stringify(user));
        if (selectedRole === 'faculty') localStorage.setItem('faculty_user', JSON.stringify(user));
      }
      if (username.trim()) {
        localStorage.setItem(meta.storageLastKey, username.trim());
      }

      setIsWarmingUp(false);
      if (selectedRole === 'inspector') {
        navigate('/admin/inspector');
      } else if (selectedRole === 'faculty') {
        navigate('/admin/questions');
      } else {
        navigate('/admin/dashboard');
      }
    } catch (err: any) {
      const isColdStart =
        err?.code === 'ECONNABORTED' ||
        err?.message?.includes('timeout') ||
        err?.message?.includes('Network Error') ||
        (err?.response && [502, 503, 504].includes(err.response.status));

      if (isColdStart) {
        setIsWarmingUp(true);
        setError('');
      } else {
        setIsWarmingUp(false);
        setError(err?.response?.data?.error || err?.response?.data?.message || 'Invalid staff username or password.');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <PortalAuthShell
      activePortal="Staff"
      badgeText={meta.badgeText}
      title={meta.title}
      subtitle={meta.subtitle}
      capabilities={meta.capabilities}
      accentColor={meta.accentColor}
      accentGlow={meta.accentGlow}
    >
      {/* Unified Staff Role Selector */}
      <div
        role="tablist"
        aria-label="Select Staff Role"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 6,
          padding: 4,
          borderRadius: 11,
          background: 'rgba(5, 11, 34, 0.72)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          marginBottom: 18,
        }}
      >
        {(['admin', 'inspector', 'faculty'] as StaffRoleOption[]).map((roleKey) => {
          const item = ROLE_META[roleKey];
          const isSelected = selectedRole === roleKey;
          return (
            <button
              key={roleKey}
              type="button"
              role="tab"
              aria-selected={isSelected}
              id={`staff-role-tab-${roleKey}`}
              onClick={() => handleRoleSelect(roleKey)}
              style={{
                padding: '9px 8px',
                borderRadius: 8,
                border: isSelected ? `1.5px solid ${item.accentColor}` : '1px solid transparent',
                background: isSelected ? `${item.accentColor}24` : 'transparent',
                color: isSelected ? item.accentColor : '#94A3B8',
                fontWeight: 800,
                fontSize: '0.8rem',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                transition: 'all 0.16s ease',
              }}
            >
              {roleKey === 'admin' && <IconShield size={14} color={isSelected ? item.accentColor : '#94A3B8'} />}
              {roleKey === 'inspector' && <IconRadio size={14} color={isSelected ? item.accentColor : '#94A3B8'} />}
              {roleKey === 'faculty' && <IconAward size={14} color={isSelected ? item.accentColor : '#94A3B8'} />}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {error && !isWarmingUp && (
        <div
          style={{
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.38)',
            color: '#FCA5A5',
            borderRadius: 10,
            padding: '11px 14px',
            fontSize: '0.82rem',
            marginBottom: 16,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <IconAlert size={16} color="#FCA5A5" />
          <span>{error}</span>
        </div>
      )}

      <ServerWakeupModal
        isOpen={isWarmingUp}
        onRetry={handleSubmit}
        onClose={() => setIsWarmingUp(false)}
      />

      <form onSubmit={handleSubmit}>
        <div style={{ marginBottom: 16 }}>
          <label
            htmlFor="staff-username-input"
            style={{
              display: 'block',
              fontSize: '0.74rem',
              fontWeight: 800,
              color: meta.accentColor,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              marginBottom: 6,
            }}
          >
            {meta.label} Username / Email
          </label>
          <input
            id="staff-username-input"
            type="text"
            required
            placeholder={meta.placeholder}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoFocus
            style={{
              width: '100%',
              padding: '11px 14px',
              fontSize: '0.92rem',
              borderRadius: 10,
              border: `1.5px solid ${meta.accentColor}47`,
              background: 'rgba(5, 11, 34, 0.78)',
              color: '#F8FAFC',
              outline: 'none',
              boxSizing: 'border-box',
              transition: 'all 0.2s ease',
            }}
          />
        </div>

        <div style={{ marginBottom: requireTotp ? 14 : 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <label
              htmlFor="staff-password-input"
              style={{
                display: 'block',
                fontSize: '0.74rem',
                fontWeight: 800,
                color: meta.accentColor,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                margin: 0,
              }}
            >
              Password
            </label>
            <Link
              to={`/forgot-password?portal=${selectedRole}`}
              style={{ fontSize: '0.74rem', color: meta.accentColor, textDecoration: 'none', fontWeight: 700 }}
            >
              Forgot ID / Password?
            </Link>
          </div>
          <div style={{ position: 'relative' }}>
            <input
              id="staff-password-input"
              type={showPassword ? 'text' : 'password'}
              required
              placeholder="Enter password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              style={{
                width: '100%',
                padding: '11px 42px 11px 14px',
                fontSize: '0.92rem',
                borderRadius: 10,
                border: `1.5px solid ${meta.accentColor}47`,
                background: 'rgba(5, 11, 34, 0.78)',
                color: '#F8FAFC',
                outline: 'none',
                boxSizing: 'border-box',
                transition: 'all 0.2s ease',
              }}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              style={{
                position: 'absolute',
                right: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'none',
                border: 'none',
                color: '#94A3B8',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 4,
              }}
            >
              <IconEye size={16} color={showPassword ? meta.accentColor : '#94A3B8'} />
            </button>
          </div>
        </div>

        {requireTotp && (
          <div style={{ marginBottom: 20 }}>
            <label
              htmlFor="staff-totp-input"
              style={{
                display: 'block',
                fontSize: '0.74rem',
                fontWeight: 800,
                color: meta.accentColor,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                marginBottom: 6,
              }}
            >
              Authenticator 2FA Code
            </label>
            <input
              id="staff-totp-input"
              type="text"
              required
              placeholder="6-digit code"
              maxLength={6}
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              style={{
                width: '100%',
                padding: '11px 14px',
                fontSize: '1rem',
                fontFamily: 'monospace',
                letterSpacing: '0.25em',
                borderRadius: 10,
                border: `1.5px solid ${meta.accentColor}`,
                background: `${meta.accentColor}1A`,
                color: meta.accentColor,
                outline: 'none',
                boxSizing: 'border-box',
                textAlign: 'center',
              }}
            />
          </div>
        )}

        {loading && warmUpSeconds >= 3 && (
          <div
            style={{
              background: `${meta.accentColor}1A`,
              border: `1px solid ${meta.accentColor}59`,
              borderRadius: 10,
              padding: '8px 12px',
              marginBottom: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: meta.accentColor, fontWeight: 600 }}>
              <IconFlash size={14} color={meta.accentColor} />
              <span>
                {warmUpSeconds < 8
                  ? 'Connecting to secure LogicWhile LiRE API...'
                  : `Server waking up (${warmUpSeconds}s)...`}
              </span>
            </div>
          </div>
        )}

        <button
          id="staff-login-btn"
          type="submit"
          disabled={loading}
          style={{
            width: '100%',
            padding: '13px 20px',
            borderRadius: 11,
            border: 'none',
            background: `linear-gradient(135deg, ${meta.accentColor} 0%, #FF7A00 100%)`,
            color: '#050B22',
            fontWeight: 900,
            fontSize: '0.94rem',
            cursor: loading ? 'not-allowed' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            boxShadow: `0 8px 24px ${meta.accentGlow}`,
            opacity: loading ? 0.78 : 1,
          }}
        >
          {selectedRole === 'admin' && <IconShield size={17} color="#050B22" />}
          {selectedRole === 'inspector' && <IconRadio size={17} color="#050B22" />}
          {selectedRole === 'faculty' && <IconAward size={17} color="#050B22" />}
          <span>{loading ? 'Authenticating...' : `Sign In as ${meta.label}`}</span>
        </button>

        <div
          style={{
            marginTop: 18,
            paddingTop: 14,
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: '0.78rem',
          }}
        >
          <Link to="/login" style={{ color: '#94A3B8', fontWeight: 600, textDecoration: 'none' }}>
            Candidate Portal →
          </Link>
        </div>
      </form>
    </PortalAuthShell>
  );
}

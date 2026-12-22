import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { API_BASE_URL } from '../lib/config';
import BrandLogo from './BrandLogo';
import ThemeToggle from './ui/ThemeToggle';
import { IconUsers, IconAward, IconShield, IconRadio, IconLaunch } from './icons/HumanIcons';

export type PortalKey = 'Student' | 'ExamGate' | 'Register' | 'Staff' | 'Faculty' | 'Inspector' | 'Admin';

interface PortalConfig {
  key: PortalKey;
  label: string;
  to: string;
  accent: string;
  glow: string;
  bg: string;
  border: string;
}

const PORTALS: PortalConfig[] = [
  {
    key: 'Student',
    label: 'Student',
    to: '/login',
    accent: '#60A5FA',
    glow: 'rgba(59, 130, 246, 0.32)',
    bg: 'rgba(37, 99, 235, 0.22)',
    border: 'rgba(96, 165, 250, 0.55)',
  },
  {
    key: 'ExamGate',
    label: 'Gate Pass',
    to: '/enter-exam',
    accent: '#34D399',
    glow: 'rgba(16, 185, 129, 0.30)',
    bg: 'rgba(16, 185, 129, 0.18)',
    border: 'rgba(52, 211, 153, 0.50)',
  },
  {
    key: 'Register',
    label: 'Register',
    to: '/register',
    accent: '#38BDF8',
    glow: 'rgba(56, 189, 248, 0.30)',
    bg: 'rgba(56, 189, 248, 0.18)',
    border: 'rgba(56, 189, 248, 0.50)',
  },
  {
    key: 'Staff',
    label: 'Staff Portal',
    to: '/staff',
    accent: '#FFD000',
    glow: 'rgba(255, 180, 0, 0.36)',
    bg: 'rgba(255, 180, 0, 0.20)',
    border: 'rgba(255, 180, 0, 0.60)',
  },
];

function PortalIcon({ portal, color }: { portal: PortalKey; color: string }) {
  switch (portal) {
    case 'Student':
    case 'Register':
      return <IconUsers size={13} color={color} />;
    case 'ExamGate':
      return <IconLaunch size={13} color={color} />;
    case 'Faculty':
      return <IconAward size={13} color={color} />;
    case 'Inspector':
      return <IconRadio size={13} color={color} />;
    case 'Staff':
    case 'Admin':
      return <IconShield size={13} color={color} />;
  }
}

export interface PortalAuthShellProps {
  activePortal: PortalKey;
  badgeText: string;
  title: string;
  subtitle: string;
  capabilities: string[];
  accentColor?: string;
  accentGlow?: string;
  maxWidth?: number;
  children: React.ReactNode;
}

/**
 * Shared LogicWhile › LiRE Sub-Branch Portal Authentication Shell.
 * Unifies all login gateways under the official Logo Color System (Navy #0A1C68 · Orange #FF7A00 · Gold #FFB400)
 * with corporate parent/sub-branch navigation and role capability telemetry.
 */
export default function PortalAuthShell({
  activePortal,
  badgeText,
  title,
  subtitle,
  capabilities,
  accentColor = '#FFB400',
  accentGlow = 'rgba(255, 180, 0, 0.25)',
  maxWidth = 450,
  children,
}: PortalAuthShellProps) {
  const navigate = useNavigate();
  const [hoveredTab, setHoveredTab] = useState<PortalKey | null>(null);
  const [serverStatus, setServerStatus] = useState<{ state: 'checking' | 'online' | 'offline'; latencyMs?: number }>({ state: 'checking' });

  const [activeSession, setActiveSession] = useState<{
    label: string;
    role: string;
    targetPath: string;
  } | null>(() => {
    try {
      const stuTok = localStorage.getItem('student_token');
      const stuUsrRaw = localStorage.getItem('student_user');
      if (stuTok && stuUsrRaw) {
        const u = JSON.parse(stuUsrRaw);
        return { label: u?.name || u?.email || u?.roll_number || 'Student', role: 'Student', targetPath: '/student/dashboard' };
      }
      const insTok = localStorage.getItem('inspector_token');
      const insUsrRaw = localStorage.getItem('inspector_user');
      if (insTok && insUsrRaw) {
        const u = JSON.parse(insUsrRaw);
        return { label: u?.name || u?.username || 'Inspector', role: u?.role || 'Inspector', targetPath: '/admin/inspector' };
      }
      const facTok = localStorage.getItem('faculty_token');
      const facUsrRaw = localStorage.getItem('faculty_user');
      if (facTok && facUsrRaw) {
        const u = JSON.parse(facUsrRaw);
        return { label: u?.name || u?.username || 'Faculty', role: u?.role || 'Faculty', targetPath: '/admin/questions' };
      }
      const admTok = localStorage.getItem('admin_token');
      const admUsrRaw = localStorage.getItem('admin_user');
      if (admTok && admUsrRaw) {
        const u = JSON.parse(admUsrRaw);
        const r = String(u?.role || 'admin');
        const targetPath = r === 'faculty' ? '/admin/questions' : (r === 'inspector' || r === 'college_admin') ? '/admin/inspector' : '/admin/dashboard';
        return { label: u?.name || u?.username || 'Administrator', role: r, targetPath };
      }
    } catch {}
    return null;
  });

  useEffect(() => {
    let active = true;
    const pingHealth = async () => {
      const t0 = performance.now();
      try {
        const resp = await fetch(`${API_BASE_URL}/api/health`, { method: 'GET', keepalive: true });
        if (!active) return;
        if (resp.ok) {
          setServerStatus({ state: 'online', latencyMs: Math.round(performance.now() - t0) });
        } else {
          setServerStatus({ state: 'offline' });
        }
      } catch {
        if (active) setServerStatus({ state: 'offline' });
      }
    };
    pingHealth();
    const timer = setInterval(pingHealth, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const handleSwitchAccount = () => {
    try {
      [
        'student_token',
        'student_user',
        'admin_token',
        'admin_user',
        'inspector_token',
        'inspector_user',
        'faculty_token',
        'faculty_user',
        'session_token',
      ].forEach((k) => {
        localStorage.removeItem(k);
        sessionStorage.removeItem(k);
      });
    } catch {}
    setActiveSession(null);
  };

  return (
    <div
      className="lw-auth-shell"
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
        position: 'relative',
        overflowX: 'hidden',
      }}
    >
      {/* Official Logo Circuit Backdrop */}
      <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 0, overflow: 'hidden' }}>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage:
              'linear-gradient(rgba(255, 180, 0, 0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 180, 0, 0.05) 1px, transparent 1px)',
            backgroundSize: '42px 42px',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: '-10%',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 760,
            height: 360,
            background: `radial-gradient(ellipse, ${accentGlow} 0%, transparent 70%)`,
            filter: 'blur(35px)',
          }}
        />
      </div>

      {/* Top Corporate Lineage Bar */}
      <div
        className="lw-auth-topbar"
        style={{
          position: 'relative',
          zIndex: 10,
          backdropFilter: 'blur(12px)',
          padding: '10px 20px',
        }}
      >
        <div
          style={{
            maxWidth: 1200,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <Link
            to="/"
            className="lw-glass-pill"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              color: 'var(--lw-gold-text, #FFD000)',
              fontSize: '0.78rem',
              fontWeight: 800,
              textDecoration: 'none',
              padding: '5px 12px',
              borderRadius: 8,
              border: '1px solid rgba(255, 180, 0, 0.35)',
            }}
          >
            <span>←</span>
            <span>LogicWhile Home</span>
          </Link>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: '0.72rem',
              fontWeight: 800,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#FF7A00', boxShadow: '0 0 8px #FF7A00' }} />
            <span style={{ color: 'var(--lw-orange-text, #FF7A00)' }}>LogicWhile</span>
            <span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>LiRE</span>
            <span style={{ color: 'var(--color-text-muted)' }}>Portal</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              data-testid="server-status-indicator"
              title="Live API backend health status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: '0.7rem',
                fontWeight: 800,
                padding: '4px 10px',
                borderRadius: 999,
                background:
                  serverStatus.state === 'online'
                    ? 'rgba(16, 185, 129, 0.14)'
                    : serverStatus.state === 'offline'
                      ? 'rgba(239, 68, 68, 0.14)'
                      : 'rgba(245, 158, 11, 0.14)',
                border: `1px solid ${
                  serverStatus.state === 'online'
                    ? 'rgba(16, 185, 129, 0.4)'
                    : serverStatus.state === 'offline'
                      ? 'rgba(239, 68, 68, 0.45)'
                      : 'rgba(245, 158, 11, 0.4)'
                }`,
                color:
                  serverStatus.state === 'online'
                    ? '#4ADE80'
                    : serverStatus.state === 'offline'
                      ? '#FCA5A5'
                      : '#FDE68A',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background:
                    serverStatus.state === 'online'
                      ? '#10B981'
                      : serverStatus.state === 'offline'
                        ? '#EF4444'
                        : '#F59E0B',
                }}
              />
              <span>
                {serverStatus.state === 'online'
                  ? `Server Online${typeof serverStatus.latencyMs === 'number' ? ` (${serverStatus.latencyMs}ms)` : ''}`
                  : serverStatus.state === 'offline'
                    ? 'Server Waking Up / Offline'
                    : 'Checking Server...'}
              </span>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </div>

      {/* Main Centered Portal Container */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '32px 16px 44px',
          position: 'relative',
          zIndex: 1,
        }}
      >
        <motion.div
          initial={{ opacity: 0, y: 22, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          style={{ width: '100%', maxWidth }}
        >
          {/* Brand Header */}
          <div style={{ textAlign: 'center', marginBottom: 20 }}>
            <a
              href="https://logicwhile.com"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="LogicWhile — Visit logicwhile.com"
              title="Visit LogicWhile (logicwhile.com)"
              style={{ textDecoration: 'none', display: 'inline-block', marginBottom: 14 }}
            >
              <div
                className="lw-glass"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '1.5px solid rgba(255, 180, 0, 0.38)',
                  borderRadius: 16,
                  padding: '10px 20px',
                }}
              >
                <BrandLogo size="sm" variant="standard" showTagline={true} />
              </div>
            </a>

            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  background: `${accentColor}1A`,
                  border: `1px solid ${accentColor}55`,
                  borderRadius: 999,
                  padding: '4px 14px',
                  fontSize: '0.71rem',
                  fontWeight: 800,
                  color: accentColor,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                }}
              >
                <span
                  style={{
                    display: 'inline-block',
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: accentColor,
                    boxShadow: `0 0 8px ${accentColor}`,
                  }}
                />
                {badgeText}
              </div>
            </div>

            <h1
              style={{
                fontSize: '1.65rem',
                fontWeight: 900,
                margin: '0 0 4px',
                color: 'var(--color-text)',
                letterSpacing: '-0.02em',
                fontFamily: "'Rajdhani', sans-serif",
              }}
            >
              {title}
            </h1>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.83rem', margin: 0 }}>{subtitle}</p>
          </div>

          {/* Unified Portal Switcher (Candidate & Staff) */}
          <div
            className="lw-auth-switcher"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              padding: 4,
              borderRadius: 12,
              marginBottom: 16,
              gap: 3,
              backdropFilter: 'blur(12px)',
            }}
          >
            {PORTALS.map((portal) => {
              const isStaffTab = portal.key === 'Staff' && (activePortal === 'Staff' || activePortal === 'Admin' || activePortal === 'Inspector' || activePortal === 'Faculty');
              const isActive = portal.key === activePortal || isStaffTab;
              const isHover = hoveredTab === portal.key;
              return (
                <Link
                  key={portal.key}
                  to={portal.to}
                  onMouseEnter={() => setHoveredTab(portal.key)}
                  onMouseLeave={() => setHoveredTab(null)}
                  style={{
                    textAlign: 'center',
                    padding: '7px 4px',
                    borderRadius: 8,
                    fontSize: '0.71rem',
                    fontWeight: 800,
                    color: isActive || isHover ? portal.accent : 'var(--color-text-muted)',
                    background: isActive ? portal.bg : isHover ? 'var(--glass-bg)' : 'transparent',
                    border: `1px solid ${isActive ? portal.border : 'transparent'}`,
                    boxShadow: isActive ? `0 0 12px ${portal.glow}` : 'none',
                    textDecoration: 'none',
                    transition: 'all 0.18s ease',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <PortalIcon portal={portal.key} color={isActive || isHover ? portal.accent : 'var(--color-text-muted)'} />
                  <span>{portal.label}</span>
                </Link>
              );
            })}
          </div>

          {/* Main Glass Portal Card */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.12, duration: 0.4 }}
            className="lw-auth-card"
            style={{
              border: `1.5px solid ${accentColor}55`,
              borderRadius: 20,
              padding: '26px 26px 24px',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: '12%',
                right: '12%',
                height: 2,
                background: `linear-gradient(90deg, transparent, ${accentColor}, #FF7A00, transparent)`,
              }}
            />

            {/* Continue or Switch Active Account Banner */}
            {activeSession && (
              <div
                data-testid="continue-switch-banner"
                style={{
                  marginBottom: 16,
                  padding: '10px 12px',
                  borderRadius: 12,
                  background: 'rgba(56, 189, 248, 0.10)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ fontSize: '0.78rem', color: '#E2E8F0', lineHeight: 1.35 }}>
                  <div style={{ fontWeight: 800, color: '#38BDF8' }}>Active Session Detected</div>
                  <div>
                    Signed in as <strong>{activeSession.label}</strong> ({activeSession.role})
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => navigate(activeSession.targetPath)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 7,
                      border: 'none',
                      background: '#38BDF8',
                      color: '#07134B',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Continue →
                  </button>
                  <button
                    type="button"
                    onClick={handleSwitchAccount}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 7,
                      border: '1px solid rgba(255,255,255,0.22)',
                      background: 'rgba(255,255,255,0.06)',
                      color: '#F8FAFC',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Switch Account
                  </button>
                </div>
              </div>
            )}

            {/* Role Capabilities Pill Strip */}
            {capabilities.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                  marginBottom: 18,
                  paddingBottom: 14,
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                }}
              >
                {capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="lw-glass-pill"
                    style={{
                      fontSize: '0.67rem',
                      fontWeight: 700,
                      color: 'var(--color-text)',
                      border: '1px solid rgba(255, 180, 0, 0.30)',
                      borderRadius: 999,
                      padding: '3px 9px',
                    }}
                  >
                    {cap}
                  </span>
                ))}
              </div>
            )}

            {children}
          </motion.div>

          {/* Corporate Hierarchy Footer */}
          <div style={{ marginTop: 18, textAlign: 'center', fontSize: '0.75rem', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--lw-orange-text, #FF7A00)' }}>LogicWhile</strong>{' '}
            <strong style={{ color: 'var(--lw-gold-text, #FFD000)' }}>LiRE</strong> &bull;{' '}
            <span>Live Rank Engine</span>
          </div>
        </motion.div>
      </div>
    </div>
  );
}

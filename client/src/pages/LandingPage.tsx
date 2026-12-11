import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import SiteHeader from '../components/SiteHeader';
import SiteFooter from '../components/SiteFooter';
import BrandLogo from '../components/BrandLogo';
import { API_BASE_URL } from '../lib/config';
import {
  IconLaunch,
  IconGraduation,
  IconBuilding,
  IconRadar,
  IconHierarchy,
  IconFlash,
} from '../components/icons/HumanIcons';

function InstitutionalGridBackdrop() {
  return (
    <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 0, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'linear-gradient(rgba(255,180,0,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,180,0,0.03) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '-12%',
          left: '50%',
          transform: 'translateX(-50%)',
          width: 'min(920px, 95vw)',
          height: 320,
          background:
            'radial-gradient(ellipse, rgba(255,180,0,0.12) 0%, rgba(43,127,255,0.08) 45%, transparent 72%)',
          filter: 'blur(42px)',
        }}
      />
    </div>
  );
}

interface PortalCardProps {
  icon: React.ReactNode;
  badge: string;
  badgeColor: string;
  badgeBg: string;
  title: string;
  desc: string;
  href: string;
  btnId: string;
  btnLabel: string;
  glowColor: string;
  delay?: number;
}

function PortalCard({
  icon,
  badge,
  badgeColor,
  badgeBg,
  title,
  desc,
  href,
  btnId,
  btnLabel,
  glowColor,
  delay = 0,
}: PortalCardProps) {
  const [hovered, setHovered] = useState(false);
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        background: hovered ? '#0D1942' : '#081232',
        border: `1px solid ${hovered ? `${glowColor}66` : 'rgba(255,255,255,0.09)'}`,
        borderRadius: 14,
        padding: '20px 18px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        transition: 'background-color 160ms ease, border-color 160ms ease, transform 160ms ease',
        transform: hovered ? 'translateY(-2px)' : 'translateY(0)',
        minHeight: 220,
      }}
    >
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{icon}</span>
          <span
            style={{
              background: badgeBg,
              color: badgeColor,
              fontSize: '0.72rem',
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: 6,
              border: `1px solid ${badgeColor}33`,
            }}
          >
            {badge}
          </span>
        </div>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 600, color: '#FFFFFF', margin: '0 0 8px', fontFamily: "'Rajdhani',sans-serif" }}>
          {title}
        </h3>
        <p style={{ color: '#A1A9BC', fontSize: '0.84rem', lineHeight: 1.55, margin: '0 0 16px' }}>{desc}</p>
      </div>
      <Link
        to={href}
        id={btnId}
        style={{
          textAlign: 'center',
          background: hovered ? '#FFB400' : 'rgba(255,255,255,0.06)',
          color: hovered ? '#050B22' : '#E2E8F0',
          fontWeight: 600,
          fontSize: '0.86rem',
          padding: '10px 16px',
          borderRadius: 8,
          textDecoration: 'none',
          border: `1px solid ${hovered ? '#FFB400' : 'rgba(255,255,255,0.1)'}`,
          display: 'block',
        }}
      >
        {btnLabel} →
      </Link>
    </motion.div>
  );
}

export default function LandingPage() {
  const navigate = useNavigate();
  const [quickExamCode, setQuickExamCode] = useState('');
  const [quickHallTicket, setQuickHallTicket] = useState('');
  const [engineHealth, setEngineHealth] = useState<'checking' | 'online' | 'standby'>('checking');

  useEffect(() => {
    const controller = new AbortController();
    const standbyTimer = setTimeout(() => {
      setEngineHealth((prev) => (prev === 'checking' ? 'standby' : prev));
    }, 5000);
    const abortTimer = setTimeout(() => controller.abort(), 30000);

    fetch(`${API_BASE_URL}/api/health`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Health check failed'))))
      .then(() => setEngineHealth('online'))
      .catch(() => setEngineHealth('standby'))
      .finally(() => {
        clearTimeout(standbyTimer);
        clearTimeout(abortTimer);
      });

    return () => {
      clearTimeout(standbyTimer);
      clearTimeout(abortTimer);
      controller.abort();
    };
  }, []);

  const handleQuickEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const code = quickExamCode.trim().toUpperCase();
    const ht = quickHallTicket.trim().toUpperCase();
    if (code && ht) {
      navigate(`/enter-exam?code=${encodeURIComponent(code)}&hallTicket=${encodeURIComponent(ht)}`);
    } else if (code) {
      navigate(`/enter-exam?code=${encodeURIComponent(code)}`);
    } else {
      navigate('/enter-exam');
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#050B22',
        color: '#F8FAFC',
        fontFamily: "'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,sans-serif",
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
      }}
    >
      <style>{`
        .landing-grid-bg {
          background-image: linear-gradient(rgba(255,180,0,0.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,180,0,0.035) 1px,transparent 1px);
          background-size: 48px 48px;
        }
      `}</style>

      <InstitutionalGridBackdrop />
      <SiteHeader />

      {/* ── HERO & QUICK EXAM ENTRY ── */}
      <section className="landing-grid-bg" style={{ position: 'relative', padding: '44px 20px 36px', textAlign: 'center', zIndex: 1 }}>
        <div style={{ maxWidth: 820, margin: '0 auto' }}>
          <div style={{ marginBottom: 18, display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                background: '#0A1332',
                border: `1px solid ${engineHealth === 'standby' ? 'rgba(245, 158, 11, 0.32)' : 'rgba(16, 185, 129, 0.32)'}`,
                borderRadius: 8,
                padding: '5px 12px',
                fontSize: '0.76rem',
                fontWeight: 600,
                color: engineHealth === 'standby' ? '#FBBF24' : '#34D399',
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: engineHealth === 'standby' ? '#F59E0B' : '#10B981' }} />
              <span>
                {engineHealth === 'online'
                  ? 'Examination Portal Online'
                  : engineHealth === 'standby'
                  ? 'Exam Gateway Ready'
                  : 'Connecting to Portal...'}
              </span>
            </div>
          </div>

          <div style={{ marginBottom: 18 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                background: '#081232',
                border: '1px solid rgba(255, 180, 0, 0.3)',
                borderRadius: 12,
                padding: '12px 20px',
              }}
            >
              <BrandLogo size="md" variant="standard" showTagline={true} themeOverride="dark" />
            </div>
          </div>

          <h1
            style={{
              fontSize: 'clamp(2rem, 5vw, 3.2rem)',
              fontWeight: 600,
              lineHeight: 1.1,
              margin: '0 0 12px',
              letterSpacing: '-0.02em',
              fontFamily: "'Rajdhani',sans-serif",
              color: '#FFFFFF',
            }}
          >
            <span style={{ color: '#FF7A00' }}>Logic</span>
            <span style={{ color: '#FFFFFF' }}>While</span>{' '}
            <span style={{ color: '#FFB400' }}>LIRE Examination Portal</span>
          </h1>

          {/* LIRE Acronym Triad Pill Strip */}
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px', borderRadius: 999, background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.35)', fontSize: '0.78rem', fontWeight: 700, color: '#6EE7B7' }}>
              <strong>LI</strong> <span style={{ color: '#CBD5E1', fontWeight: 500 }}>Live Proctoring</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px', borderRadius: 999, background: 'rgba(255, 180, 0, 0.12)', border: '1px solid rgba(255, 180, 0, 0.35)', fontSize: '0.78rem', fontWeight: 700, color: '#FDE047' }}>
              <strong>R</strong> <span style={{ color: '#CBD5E1', fontWeight: 500 }}>Rank Standing</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px', borderRadius: 999, background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.35)', fontSize: '0.78rem', fontWeight: 700, color: '#7DD3FC' }}>
              <strong>E</strong> <span style={{ color: '#CBD5E1', fontWeight: 500 }}>Evaluation Engine</span>
            </span>
          </div>

          <p style={{ fontSize: '0.98rem', color: '#A3A9B8', maxWidth: 580, margin: '0 auto 22px', lineHeight: 1.6 }}>
            Live, proctored institutional examinations for students, faculty, inspectors, and administrators.
          </p>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap', marginBottom: 26 }}>
            <Link
              to="/enter-exam"
              id="hero-enter-exam-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 44,
                background: '#FFB400',
                color: '#050B22',
                fontWeight: 700,
                fontSize: '0.94rem',
                padding: '0 22px',
                borderRadius: 8,
                textDecoration: 'none',
              }}
            >
              <IconLaunch size={18} color="#050B22" /> Enter Exam Code
            </Link>
            <Link
              to="/login"
              id="hero-student-gate-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 44,
                background: '#0D1942',
                color: '#FFFFFF',
                fontWeight: 600,
                fontSize: '0.94rem',
                padding: '0 22px',
                borderRadius: 8,
                textDecoration: 'none',
                border: '1px solid rgba(255,255,255,0.16)',
              }}
            >
              <IconGraduation size={18} color="#FFB400" /> Student Login
            </Link>
          </div>

          {/* Quick Exam Entry Form */}
          <div
            style={{
              maxWidth: 720,
              margin: '0 auto',
              background: '#081232',
              border: '1px solid rgba(255, 180, 0, 0.28)',
              borderRadius: 14,
              padding: '16px 18px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconFlash size={16} color="#FFB400" />
                <span style={{ fontSize: '0.84rem', fontWeight: 600, color: '#FFB400' }}>Quick Exam Entry</span>
              </div>
              <span style={{ fontSize: '0.76rem', color: '#94A3B8', fontWeight: 500 }}>Exam Code &amp; Hall Ticket</span>
            </div>

            <form onSubmit={handleQuickEntry} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <input
                type="text"
                placeholder="Exam code"
                value={quickExamCode}
                onChange={(e) => setQuickExamCode(e.target.value.toUpperCase())}
                style={{
                  flex: '1 1 170px',
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 8,
                  background: '#050B22',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color: '#F8FAFC',
                  fontSize: '0.86rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <input
                type="text"
                placeholder="Hall ticket / Roll number"
                value={quickHallTicket}
                onChange={(e) => setQuickHallTicket(e.target.value)}
                style={{
                  flex: '1 1 170px',
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 8,
                  background: '#050B22',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color: '#F8FAFC',
                  fontSize: '0.86rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <button
                type="submit"
                style={{
                  height: 40,
                  padding: '0 20px',
                  borderRadius: 8,
                  background: '#FF7A00',
                  color: '#050B22',
                  fontWeight: 700,
                  fontSize: '0.86rem',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  whiteSpace: 'nowrap',
                }}
              >
                <IconLaunch size={16} color="#050B22" /> Start Exam
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* ── PORTAL LOGINS ── */}
      <section style={{ position: 'relative', zIndex: 1, padding: '12px 20px 56px', flex: 1 }}>
        <div style={{ maxWidth: 1120, margin: '0 auto' }}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <h2 style={{ fontSize: 'clamp(1.4rem,3vw,1.9rem)', fontWeight: 600, margin: '0 0 6px', color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>
              Portal Logins
            </h2>
            <p style={{ color: '#94A3B8', fontSize: '0.88rem', margin: 0 }}>Choose your portal to sign in or enter an exam</p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 14 }}>
            <PortalCard
              icon={<IconLaunch size={26} color="#10B981" />}
              badge="Exam Gate"
              badgeColor="#34D399"
              badgeBg="rgba(16,185,129,0.12)"
              title="Enter Exam"
              desc="Join an active exam waiting lobby with your Exam Code and Hall Ticket."
              href="/enter-exam"
              btnId="landing-enter-exam-btn"
              btnLabel="Enter Exam"
              glowColor="#10B981"
              delay={0.02}
            />
            <PortalCard
              icon={<IconGraduation size={26} color="#60A5FA" />}
              badge="Student"
              badgeColor="#60A5FA"
              badgeBg="rgba(37,99,235,0.14)"
              title="Student Portal"
              desc="Log in or verify your email via OTP to view your section exams and results."
              href="/login"
              btnId="landing-student-login-btn"
              btnLabel="Student Login"
              glowColor="#3B82F6"
              delay={0.04}
            />
            <PortalCard
              icon={<IconBuilding size={26} color="#FF7A00" />}
              badge="Faculty"
              badgeColor="#FB923C"
              badgeBg="rgba(255,122,0,0.14)"
              title="Faculty Portal"
              desc="View your allotted sections, assigned question papers, and section results."
              href="/faculty/login"
              btnId="landing-faculty-login-btn"
              btnLabel="Faculty Login"
              glowColor="#FF7A00"
              delay={0.06}
            />
            <PortalCard
              icon={<IconRadar size={26} color="#A78BFA" />}
              badge="Inspector"
              badgeColor="#C4B5FD"
              badgeBg="rgba(139,92,246,0.14)"
              title="Inspector Portal"
              desc="Control exams, monitor the waiting/writing/submitted lobby, violations, and leaderboard."
              href="/inspector"
              btnId="landing-inspector-login-btn"
              btnLabel="Inspector Login"
              glowColor="#8B5CF6"
              delay={0.08}
            />
            <PortalCard
              icon={<IconHierarchy size={26} color="#FFB400" />}
              badge="Admin"
              badgeColor="#FFB400"
              badgeBg="rgba(255,180,0,0.14)"
              title="Admin Portal"
              desc="Manage colleges, departments, years, sections, students, staff, exams, exports, and backups."
              href="/admin"
              btnId="landing-admin-login-btn"
              btnLabel="Admin Login"
              glowColor="#FFB400"
              delay={0.1}
            />
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader';
import SiteFooter from '../components/SiteFooter';
import BrandLogo from '../components/BrandLogo';
import { API_BASE_URL } from '../lib/config';
import {
  IconLaunch,
  IconGraduation,
  IconRadar,
  IconHierarchy,
  IconFlash,
  IconShield,
  IconCode,
  IconAnalytics,
} from '../components/icons/HumanIcons';

function InstitutionalGridBackdrop() {
  return (
    <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 0, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'linear-gradient(rgba(255,180,0,0.032) 1px, transparent 1px), linear-gradient(90deg, rgba(255,180,0,0.032) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '-10%',
          left: '18%',
          width: 'min(620px, 70vw)',
          height: 360,
          background: 'radial-gradient(ellipse, rgba(255,180,0,0.16) 0%, rgba(255,122,0,0.09) 45%, transparent 72%)',
          filter: 'blur(54px)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '36%',
          right: '8%',
          width: 'min(520px, 65vw)',
          height: 360,
          background: 'radial-gradient(ellipse, rgba(255,122,0,0.12) 0%, rgba(29,78,216,0.14) 50%, transparent 75%)',
          filter: 'blur(60px)',
        }}
      />
    </div>
  );
}

const STAFF_ROLES = [
  {
    id: 'admin' as const,
    label: 'Admin',
    title: 'Admin Portal',
    href: '/admin',
    btnId: 'landing-admin-login-btn',
    desc: 'Configure colleges, departments, passing years, sections; bulk-enroll students, author multi-section exams, import question banks, and export backups.',
    icon: <IconHierarchy size={20} color="#FFB400" />,
    accent: '#FFB400',
    accentVar: 'var(--lw-gold-text, #FFB400)',
  },
  {
    id: 'inspector' as const,
    label: 'Inspector',
    title: 'Instructor & Inspector Portal',
    href: '/inspector',
    btnId: 'landing-inspector-login-btn',
    desc: 'Control live examination sessions, release waiting lobbies in unison, monitor candidate feeds, inspect live leaderboards, and resolve support tickets.',
    icon: <IconRadar size={20} color="#8B5CF6" />,
    accent: '#8B5CF6',
    accentVar: '#8B5CF6',
  },
  {
    id: 'faculty' as const,
    label: 'Faculty',
    title: 'Faculty Portal',
    href: '/faculty',
    btnId: 'landing-faculty-login-btn',
    desc: 'Author section-wise question banks, upload validated Excel/Word papers, manage allocated sections, and review candidate performance reports.',
    icon: <IconShield size={20} color="#FF7A00" />,
    accent: '#FF7A00',
    accentVar: 'var(--lw-orange-text, #FF7A00)',
  },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const [quickExamCode, setQuickExamCode] = useState('');
  const [quickHallTicket, setQuickHallTicket] = useState('');
  const [selectedStaffRole, setSelectedStaffRole] = useState<'admin' | 'inspector' | 'faculty'>('admin');
  const [engineHealth, setEngineHealth] = useState<'checking' | 'online' | 'standby'>('checking');
  const [isStudentSession] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem('student_token') && localStorage.getItem('student_user'));
    } catch {
      return false;
    }
  });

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
        background: 'transparent',
        color: 'var(--color-text)',
        fontFamily: "'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,sans-serif",
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
      }}
    >
      <style>{`
        .landing-grid-bg {
          background-image: linear-gradient(rgba(255,180,0,0.032) 1px,transparent 1px),linear-gradient(90deg,rgba(255,180,0,0.032) 1px,transparent 1px);
          background-size: 48px 48px;
        }
      `}</style>

      <InstitutionalGridBackdrop />
      <SiteHeader />

      {/* ── HERO & QUICK EXAM ENTRY ── */}
      <section className="landing-grid-bg" style={{ position: 'relative', padding: '44px 20px 32px', textAlign: 'center', zIndex: 1 }}>
        <div style={{ maxWidth: 840, margin: '0 auto' }}>
          <div style={{ marginBottom: 18, display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div
              className="lw-glass-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                border: `1px solid ${engineHealth === 'standby' ? 'rgba(245, 158, 11, 0.36)' : 'rgba(16, 185, 129, 0.36)'}`,
                borderRadius: 999,
                padding: '6px 14px',
                fontSize: '0.76rem',
                fontWeight: 700,
                color: engineHealth === 'standby' ? 'var(--lw-gold-text, #FBBF24)' : 'var(--lw-emerald-text, #34D399)',
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: engineHealth === 'standby' ? '#F59E0B' : '#10B981',
                  boxShadow: engineHealth === 'standby' ? '0 0 8px rgba(245, 158, 11, 0.6)' : '0 0 8px rgba(16, 185, 129, 0.6)',
                }}
              />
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
            <a
              href="https://logicwhile.com"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="LogicWhile — Visit logicwhile.com"
              title="Visit LogicWhile (logicwhile.com)"
              className="lw-glass"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: 18,
                padding: '12px 24px',
                textDecoration: 'none',
              }}
            >
              <BrandLogo size="md" variant="standard" showTagline={true} />
            </a>
          </div>

          <h1
            style={{
              fontSize: 'clamp(2.05rem, 5vw, 3.25rem)',
              fontWeight: 700,
              lineHeight: 1.1,
              margin: '0 0 14px',
              letterSpacing: '-0.02em',
              fontFamily: "'Rajdhani',sans-serif",
              color: 'var(--color-text)',
            }}
          >
            <span style={{ whiteSpace: 'nowrap' }}>
              <span style={{ color: 'var(--lw-orange-text, #FF7A00)' }}>Logic</span>
              <span>While</span>{' '}
              <span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>LiRE</span>
            </span>{' '}
            <span>Examination Portal</span>
          </h1>

          {/* Cohesive Logo-Colored Li / R / E Glass Pill Strip */}
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
            <span className="lw-glass-pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 14px', borderRadius: 999, borderColor: 'rgba(255, 180, 0, 0.36)', fontSize: '0.78rem', fontWeight: 700, color: 'var(--lw-gold-text, #FFB400)' }}>
              <strong>Li</strong> <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>Live Proctoring</span>
            </span>
            <span className="lw-glass-pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 14px', borderRadius: 999, borderColor: 'rgba(255, 122, 0, 0.36)', fontSize: '0.78rem', fontWeight: 700, color: 'var(--lw-orange-text, #FF7A00)' }}>
              <strong>R</strong> <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>Rank Standing</span>
            </span>
            <span className="lw-glass-pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 14px', borderRadius: 999, borderColor: 'rgba(59, 130, 246, 0.36)', fontSize: '0.78rem', fontWeight: 700, color: 'var(--lw-blue-text, #3B82F6)' }}>
              <strong>E</strong> <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>Evaluation Engine</span>
            </span>
          </div>

          <p style={{ fontSize: '1.02rem', color: 'var(--color-text-muted)', maxWidth: 640, margin: '0 auto 26px', lineHeight: 1.65 }}>
            Secure, section-timed institutional examinations with live server clocks, deterministic shuffling, and verified scorecards.
          </p>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap', marginBottom: 28 }}>
            <Link
              to="/enter-exam"
              id="hero-enter-exam-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 46,
                background: 'linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)',
                color: '#050B22',
                fontWeight: 800,
                fontSize: '0.95rem',
                padding: '0 24px',
                borderRadius: 12,
                textDecoration: 'none',
                boxShadow: '0 8px 24px rgba(255, 122, 0, 0.30)',
              }}
            >
              <IconLaunch size={18} color="#050B22" /> Enter Exam Code
            </Link>
            <Link
              to="/login"
              id="hero-student-gate-btn"
              className="lw-glass"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 46,
                color: 'var(--color-text)',
                fontWeight: 700,
                fontSize: '0.95rem',
                padding: '0 22px',
                borderRadius: 12,
                textDecoration: 'none',
              }}
            >
              <IconGraduation size={18} color="#FFB400" /> Student Sign In
            </Link>
            <a
              href="#select-portal"
              id="hero-staff-portal-btn"
              className="lw-glass"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 46,
                color: 'var(--color-text-muted)',
                fontWeight: 600,
                fontSize: '0.92rem',
                padding: '0 20px',
                borderRadius: 12,
                textDecoration: 'none',
              }}
            >
              <IconShield size={16} color="#FF7A00" /> Explore Portals ↓
            </a>
          </div>

          {/* Frosted Glass Quick Exam Entry Dock */}
          <div
            className="lw-glass-strong"
            style={{
              maxWidth: 740,
              margin: '0 auto',
              borderRadius: 18,
              padding: '18px 20px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconFlash size={16} color="#FFB400" />
                <span style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--lw-gold-text, #FFB400)' }}>Quick Exam Entry</span>
              </div>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 500 }}>Exam Code &amp; Hall Ticket</span>
            </div>

            <form onSubmit={handleQuickEntry} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <input
                type="text"
                placeholder="Exam code"
                aria-label="Exam code"
                value={quickExamCode}
                onChange={(e) => setQuickExamCode(e.target.value.toUpperCase())}
                style={{
                  flex: '1 1 170px',
                  height: 44,
                  padding: '0 14px',
                  borderRadius: 11,
                  background: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                  color: 'var(--color-text)',
                  fontSize: '0.88rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <input
                type="text"
                placeholder="Hall ticket / Roll number"
                aria-label="Hall ticket or roll number"
                value={quickHallTicket}
                onChange={(e) => setQuickHallTicket(e.target.value)}
                style={{
                  flex: '1 1 170px',
                  height: 44,
                  padding: '0 14px',
                  borderRadius: 11,
                  background: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                  color: 'var(--color-text)',
                  fontSize: '0.88rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <button
                type="submit"
                style={{
                  height: 44,
                  padding: '0 24px',
                  borderRadius: 11,
                  background: 'linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)',
                  color: '#050B22',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  whiteSpace: 'nowrap',
                  flex: '0 1 auto',
                  boxShadow: '0 6px 18px rgba(255, 122, 0, 0.28)',
                }}
              >
                <IconLaunch size={16} color="#050B22" /> Start Exam
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* ── ENGINE CAPABILITIES BAND (Frosted Glass Trio) ── */}
      <section
        style={{
          position: 'relative',
          zIndex: 1,
          padding: '20px 20px 28px',
        }}
      >
        <div style={{ maxWidth: 1080, margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
          {[
            {
              tag: 'Proctoring Shield',
              icon: <IconShield size={22} color="#FFB400" />,
              title: 'Zero-Trust Proctoring',
              color: '#FFB400',
              desc: 'Fullscreen lock, camera-cover blocking, single-session eviction, and Inspector Restart Exam.',
            },
            {
              tag: 'Compiler & Essay',
              icon: <IconCode size={22} color="#FF7A00" />,
              title: '5-Language Sandbox',
              color: '#FF7A00',
              desc: 'Python, Java, C, C++, and JavaScript runner alongside diagram and timed essay sections.',
            },
            {
              tag: 'Rank & Exports',
              icon: <IconAnalytics size={22} color="#3B82F6" />,
              title: 'Live Rank & Analytics',
              color: '#3B82F6',
              desc: 'Within-section shuffling, live scorecards, and Excel, PDF & Word paper downloads.',
            },
          ].map((feat) => (
            <div
              key={feat.tag}
              className="lw-glass"
              style={{
                borderRadius: 18,
                padding: '18px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                borderTop: `2px solid ${feat.color}70`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ display: 'inline-flex', padding: 8, borderRadius: 10, background: `${feat.color}1C`, border: `1px solid ${feat.color}40` }}>
                  {feat.icon}
                </span>
                <strong style={{ fontSize: '1.04rem', color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif", letterSpacing: '0.01em' }}>{feat.title}</strong>
              </div>
              <p style={{ margin: 0, fontSize: '0.84rem', lineHeight: 1.55, color: 'var(--color-text-muted)' }}>{feat.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── SELECT THE PORTAL (Student + Staff Glassmorphic Modules) ── */}
      <section
        id="select-portal"
        style={{ position: 'relative', zIndex: 1, padding: '20px 20px 64px', flex: 1 }}
      >
        <div style={{ maxWidth: 1020, margin: '0 auto' }}>
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <span
              className="lw-glass-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 14px',
                borderRadius: 999,
                fontSize: '0.72rem',
                fontWeight: 800,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: 'var(--lw-gold-text, #FFB400)',
                marginBottom: 10,
              }}
            >
              Student &amp; Staff Access
            </span>
            <h2 style={{ fontSize: 'clamp(1.65rem,3.4vw,2.25rem)', fontWeight: 700, margin: '0 0 8px', color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif" }}>
              Select the <span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>Portal</span>
            </h2>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.92rem', margin: '0 auto', maxWidth: 560, lineHeight: 1.55 }}>
              Dedicated iOS frosted-glass gateways for Students and Institutional Staff on LogicWhile LiRE.
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
              gap: 20,
              alignItems: 'stretch',
            }}
          >
            {/* LEFT GLASS MODULE: STUDENT PORTAL */}
            <div
              className="lw-portal-card"
              style={{
                '--portal-accent': '#3B82F6',
                borderTop: '2px solid rgba(59, 130, 246, 0.72)',
              } as React.CSSProperties}
            >
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: -40,
                  right: -40,
                  width: 160,
                  height: 160,
                  borderRadius: '50%',
                  background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.22) 0%, rgba(255, 180, 0, 0.10) 100%)',
                  filter: 'blur(26px)',
                  pointerEvents: 'none',
                }}
              />

              <div style={{ position: 'relative', zIndex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 16 }}>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 48,
                      height: 48,
                      borderRadius: 14,
                      background: 'rgba(59, 130, 246, 0.16)',
                      border: '1px solid rgba(59, 130, 246, 0.42)',
                    }}
                  >
                    <IconGraduation size={24} color="#3B82F6" />
                  </div>
                  <span
                    style={{
                      padding: '4px 12px',
                      borderRadius: 999,
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      background: 'rgba(59, 130, 246, 0.16)',
                      border: '1px solid rgba(59, 130, 246, 0.42)',
                      color: 'var(--lw-blue-text, #60A5FA)',
                    }}
                  >
                    Candidate Access
                  </span>
                </div>

                <h3 style={{ margin: '0 0 8px', fontSize: '1.45rem', fontWeight: 700, color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif" }}>
                  Student Portal
                </h3>
                <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.6, color: 'var(--color-text-muted)' }}>
                  Sign in with your Roll Number &amp; password to view allocated exams, enter the synchronized waiting lobby, complete section-timed papers, and review verified scores.
                </p>
              </div>

              <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', gap: 10, marginTop: 22 }}>
                <Link
                  to={isStudentSession ? '/student/dashboard' : '/login'}
                  id="landing-student-login-btn"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    height: 46,
                    borderRadius: 12,
                    background: 'linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)',
                    color: '#050B22',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    textDecoration: 'none',
                    boxShadow: '0 8px 22px rgba(255, 122, 0, 0.28)',
                  }}
                >
                  {isStudentSession ? 'Open Student Dashboard →' : 'Student Sign In →'}
                </Link>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <Link
                    to="/enter-exam"
                    id="landing-enter-exam-btn"
                    className="lw-glass"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: 40,
                      borderRadius: 10,
                      color: 'var(--color-text)',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    Enter Exam Code
                  </Link>
                  <Link
                    to="/register"
                    id="landing-register-btn"
                    className="lw-glass"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: 40,
                      borderRadius: 10,
                      color: 'var(--color-text-muted)',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    Register Student
                  </Link>
                </div>
              </div>
            </div>

            {/* RIGHT GLASS MODULE: UNIFIED STAFF PORTAL (hidden when student session is active) */}
            {!isStudentSession && (() => {
              const activeRole = STAFF_ROLES.find((r) => r.id === selectedStaffRole) || STAFF_ROLES[0];
              return (
                <div
                  className="lw-portal-card"
                  style={{
                    '--portal-accent': activeRole.accent,
                    borderTop: `2px solid ${activeRole.accent}B0`,
                  } as React.CSSProperties}
                >
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: -40,
                      right: -40,
                      width: 160,
                      height: 160,
                      borderRadius: '50%',
                      background: `linear-gradient(135deg, ${activeRole.accent}33 0%, rgba(255, 122, 0, 0.08) 100%)`,
                      filter: 'blur(26px)',
                      pointerEvents: 'none',
                    }}
                  />

                  <div style={{ position: 'relative', zIndex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 16 }}>
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 48,
                          height: 48,
                          borderRadius: 14,
                          background: 'rgba(255, 122, 0, 0.16)',
                          border: '1px solid rgba(255, 122, 0, 0.40)',
                        }}
                      >
                        <IconShield size={24} color="#FF7A00" />
                      </div>
                      <span
                        style={{
                          padding: '4px 12px',
                          borderRadius: 999,
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          background: 'rgba(255, 122, 0, 0.16)',
                          border: '1px solid rgba(255, 122, 0, 0.40)',
                          color: 'var(--lw-orange-text, #FF7A00)',
                        }}
                      >
                        Staff &amp; Invigilation
                      </span>
                    </div>

                    <h3 style={{ margin: '0 0 12px', fontSize: '1.45rem', fontWeight: 700, color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif" }}>
                      Staff Portal
                    </h3>

                    {/* Segmented Role Switcher */}
                    <div
                      role="tablist"
                      aria-label="Select staff role"
                      className="lw-glass"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, 1fr)',
                        gap: 6,
                        padding: 4,
                        borderRadius: 12,
                        marginBottom: 14,
                      }}
                    >
                      {STAFF_ROLES.map((role) => {
                        const active = role.id === selectedStaffRole;
                        return (
                          <button
                            key={role.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setSelectedStaffRole(role.id)}
                            style={{
                              height: 36,
                              borderRadius: 8,
                              fontSize: '0.82rem',
                              fontWeight: active ? 800 : 600,
                              color: active ? '#050B22' : 'var(--color-text-muted)',
                              background: active ? `linear-gradient(135deg, ${role.accent} 0%, #FFB400 100%)` : 'transparent',
                              border: 'none',
                              cursor: 'pointer',
                              transition: 'all 0.18s ease',
                            }}
                          >
                            {role.label}
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                      {activeRole.icon}
                      <strong style={{ fontSize: '1.05rem', color: 'var(--color-text)' }}>{activeRole.title}</strong>
                    </div>
                    <p style={{ margin: 0, fontSize: '0.86rem', lineHeight: 1.6, color: 'var(--color-text-muted)' }}>
                      {activeRole.desc}
                    </p>
                  </div>

                  <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', gap: 10, marginTop: 22 }}>
                    <Link
                      to={activeRole.href}
                      id={activeRole.btnId}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        height: 46,
                        borderRadius: 12,
                        background: `linear-gradient(135deg, ${activeRole.accent} 0%, #FFB400 100%)`,
                        color: '#050B22',
                        fontWeight: 800,
                        fontSize: '0.92rem',
                        textDecoration: 'none',
                        boxShadow: '0 8px 22px rgba(255, 180, 0, 0.24)',
                      }}
                    >
                      Continue to {activeRole.label} Login →
                    </Link>
                    <Link
                      to="/staff"
                      id="landing-unified-staff-btn"
                      className="lw-glass"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        height: 40,
                        borderRadius: 10,
                        color: 'var(--color-text)',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        textDecoration: 'none',
                      }}
                    >
                      Unified Staff Gateway →
                    </Link>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Sleek iOS Frosted Glass 3-Step Exam Flow Strip */}
          <div
            className="lw-glass"
            style={{
              marginTop: 24,
              borderRadius: 18,
              padding: '18px 22px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 16,
              alignItems: 'center',
            }}
          >
            {[
              { step: '01', color: '#FFB400', textVar: 'var(--lw-gold-text, #FFB400)', title: 'Single Waiting Lobby', desc: 'Join once, pass camera check, and wait for unified inspector start.' },
              { step: '02', color: '#FF7A00', textVar: 'var(--lw-orange-text, #FF7A00)', title: 'Section-Timed Paper', desc: 'Shuffled questions & options inside each server-locked section.' },
              { step: '03', color: '#3B82F6', textVar: 'var(--lw-blue-text, #3B82F6)', title: 'Verified Scorecard', desc: 'Instant auto-grading, AI essay rubric & downloadable reports.' },
            ].map((item) => (
              <div key={item.step} style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <span
                  style={{
                    flexShrink: 0,
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: '0.8rem',
                    fontWeight: 800,
                    color: item.textVar,
                    background: `${item.color}1F`,
                    border: `1px solid ${item.color}4A`,
                  }}
                >
                  {item.step}
                </span>
                <div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: 2 }}>{item.title}</div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>{item.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}

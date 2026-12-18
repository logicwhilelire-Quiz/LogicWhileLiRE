import { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import SiteHeader from '../components/SiteHeader';
import SiteFooter from '../components/SiteFooter';
import BrandLogo from '../components/BrandLogo';
import { API_BASE_URL } from '../lib/config';
import { getStaffSessionUser, hasStaffToken } from '../lib/staffSession';
import {
  IconLaunch,
  IconGraduation,
  IconHierarchy,
  IconFlash,
  IconShield,
  IconCode,
  IconAnalytics,
  IconTrophy,
  IconChat,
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

export default function LandingPage() {
  const navigate = useNavigate();
  const [quickExamCode, setQuickExamCode] = useState('');
  const [quickHallTicket, setQuickHallTicket] = useState('');
  const [engineHealth, setEngineHealth] = useState<'checking' | 'online' | 'standby'>('checking');

  // Lightweight check for published leaderboard count & staff open issues summary
  const [lbExams, setLbExams] = useState<Array<{ exam_code: string; exam_name: string }>>([]);
  const [selectedLbCode, setSelectedLbCode] = useState<string>('');
  const [openIssues, setOpenIssues] = useState<Array<{ id: string; exam_code?: string; hall_ticket?: string; details?: string; status?: string; created_at?: string }>>([]);
  const staffUser = getStaffSessionUser();
  const isStaffLoggedIn = hasStaffToken() && staffUser.role !== 'unauthenticated';

  const fetchLiveLeaderboardMeta = useCallback(async () => {
    try {
      const url = `${API_BASE_URL}/api/live-leaderboard`;
      const staffTok =
        localStorage.getItem('inspector_token') ||
        localStorage.getItem('admin_token') ||
        localStorage.getItem('faculty_token') ||
        '';
      const res = await fetch(url, {
        credentials: 'include',
        headers: staffTok ? { Authorization: `Bearer ${staffTok}` } : undefined,
      });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        if (Array.isArray(json.exams)) setLbExams(json.exams);
        if (json.selected_exam?.exam_code) {
          setSelectedLbCode(json.selected_exam.exam_code);
        }
        if (Array.isArray(json.open_issues)) {
          setOpenIssues(json.open_issues);
        }
      }
    } catch {
      // Non-fatal homepage fetch failure
    }
  }, []);

  useEffect(() => {
    fetchLiveLeaderboardMeta();
  }, [fetchLiveLeaderboardMeta]);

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
            <span style={{ color: '#FFB400' }}>LiRE Examination Portal</span>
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

      {/* ── ENGINE CAPABILITIES BAND (Scroll-Reveal) ── */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        style={{
          position: 'relative',
          zIndex: 1,
          padding: '18px 20px 26px',
          borderTop: '1px solid rgba(255, 180, 0, 0.14)',
          borderBottom: '1px solid rgba(255, 180, 0, 0.12)',
          background: 'linear-gradient(180deg, rgba(8,18,50,0.45) 0%, rgba(5,11,34,0.65) 100%)',
        }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 14 }}>
          {[
            {
              tag: 'Proctoring Shield',
              icon: <IconShield size={22} color="#10B981" />,
              title: 'Zero-Trust Proctoring',
              color: '#10B981',
              desc: 'Fullscreen lock, camera-cover blocking, single-session eviction, and Inspector Restart Exam.',
            },
            {
              tag: 'Compiler & Essay',
              icon: <IconCode size={22} color="#38BDF8" />,
              title: '5-Language Sandbox',
              color: '#38BDF8',
              desc: 'Python, Java, C, C++, and JavaScript runner alongside diagram and timed essay sections.',
            },
            {
              tag: 'Rank & Exports',
              icon: <IconAnalytics size={22} color="#FFB400" />,
              title: 'Live Rank & Analytics',
              color: '#FFB400',
              desc: 'Deterministic shuffling, live cohort rank standings, answer sheets, and Excel/Drive backups.',
            },
          ].map((feat) => (
            <div
              key={feat.tag}
              style={{
                background: 'rgba(8, 18, 50, 0.85)',
                border: `1px solid ${feat.color}33`,
                borderRadius: 12,
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {feat.icon}
                <strong style={{ fontSize: '0.96rem', color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>{feat.title}</strong>
              </div>
              <p style={{ margin: 0, fontSize: '0.8rem', lineHeight: 1.5, color: '#A1A9BC' }}>{feat.desc}</p>
            </div>
          ))}
        </div>
      </motion.section>

      {/* ── STANDALONE LEADERBOARD PORTAL BANNER (Live Ranks & Staff Bridge) ── */}
      <motion.section
        initial={{ opacity: 0, y: 14 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.1 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        style={{ position: 'relative', zIndex: 1, padding: '22px 20px 10px' }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {isStaffLoggedIn && (
            <div
              style={{
                padding: '14px 18px',
                borderRadius: 12,
                background: 'linear-gradient(135deg, rgba(139, 92, 246, 0.16) 0%, rgba(15, 23, 42, 0.92) 100%)',
                border: '1px solid rgba(167, 139, 250, 0.38)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: 'rgba(139,92,246,0.28)', color: '#DDD6FE', textTransform: 'uppercase' }}>
                    {staffUser.role === 'inspector' ? 'Chief Inspector Signed In' : `${staffUser.role} Signed In`}
                  </span>
                  <strong style={{ fontSize: '0.94rem', color: '#FFFFFF' }}>{staffUser.name || staffUser.email || 'Staff Console'}</strong>
                  <span style={{ fontSize: '0.76rem', padding: '2px 8px', borderRadius: 999, background: openIssues.filter(i => i.status !== 'resolved').length > 0 ? 'rgba(245,158,11,0.22)' : 'rgba(16,185,129,0.16)', color: openIssues.filter(i => i.status !== 'resolved').length > 0 ? '#FBBF24' : '#34D399', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconChat size={12} />
                    {openIssues.filter(i => i.status !== 'resolved').length} Open Student Messages
                  </span>
                </div>
                {openIssues.length > 0 && (
                  <div style={{ fontSize: '0.76rem', color: '#CBD5E1', marginTop: 6 }}>
                    Latest ticket: <strong style={{ color: '#38BDF8', fontFamily: 'monospace' }}>{openIssues[0].hall_ticket}</strong> — {openIssues[0].details}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Link
                  to="/admin/inspector"
                  style={{ padding: '7px 14px', borderRadius: 8, background: '#7C3AED', color: '#FFFFFF', fontWeight: 700, fontSize: '0.8rem', textDecoration: 'none' }}
                >
                  Open Inspector Console →
                </Link>
                <Link
                  to="/inspector/monitor"
                  style={{ padding: '7px 14px', borderRadius: 8, background: 'rgba(56, 189, 248, 0.16)', border: '1px solid rgba(56, 189, 248, 0.35)', color: '#38BDF8', fontWeight: 700, fontSize: '0.8rem', textDecoration: 'none' }}
                >
                  Live Monitor &amp; Messages
                </Link>
              </div>
            </div>
          )}

          {/* Dedicated Leaderboard Portal Card */}
          <div
            style={{
              background: 'rgba(8, 18, 50, 0.92)',
              border: '1px solid rgba(255, 180, 0, 0.28)',
              borderRadius: 14,
              padding: '16px 20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 14,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255, 180, 0, 0.14)', border: '1px solid rgba(255, 180, 0, 0.32)' }}>
                <IconTrophy size={22} color="#FFB400" />
              </div>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 700, color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>
                  LogicWhile LiRE Live Leaderboard Portal
                </h2>
                <div style={{ fontSize: '0.8rem', color: '#94A3B8' }}>
                  Real-time standings synced with Admin &amp; Inspector panels · Visible to students once published
                  {lbExams.length > 0 ? ` · ${lbExams.length} published exam${lbExams.length === 1 ? '' : 's'} active` : ''}
                </div>
              </div>
            </div>

            <Link
              to={selectedLbCode ? `/leaderboard/${encodeURIComponent(selectedLbCode)}` : '/leaderboard'}
              id="landing-leaderboard-portal-btn"
              style={{
                padding: '9px 18px',
                borderRadius: 9,
                background: 'linear-gradient(135deg, #FFB400 0%, #D97706 100%)',
                color: '#050B22',
                fontSize: '0.84rem',
                fontWeight: 800,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                whiteSpace: 'nowrap',
              }}
            >
              <IconTrophy size={15} color="#050B22" />
              <span>Open Live Leaderboard →</span>
            </Link>
          </div>
        </div>
      </motion.section>

      {/* ── TWO PORTAL LOGINS: CANDIDATE PORTAL & STAFF PORTAL ── */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        style={{ position: 'relative', zIndex: 1, padding: '14px 20px 56px', flex: 1 }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto' }}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <h2 style={{ fontSize: 'clamp(1.4rem,3vw,1.9rem)', fontWeight: 600, margin: '0 0 6px', color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>
              Select Portal
            </h2>
            <p style={{ color: '#94A3B8', fontSize: '0.88rem', margin: 0 }}>
              Choose Candidate Portal or Staff Portal to sign in to LogicWhile LiRE
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 18 }}>
            {/* 1. Candidate Portal Group: Student Login + Gate Pass + Registration */}
            <div
              style={{
                background: '#081232',
                border: '1px solid rgba(59, 130, 246, 0.32)',
                borderRadius: 16,
                padding: '22px 20px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 16,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                  <IconGraduation size={28} color="#60A5FA" />
                  <span style={{ background: 'rgba(37,99,235,0.16)', color: '#60A5FA', fontSize: '0.72rem', fontWeight: 700, padding: '4px 10px', borderRadius: 6, border: '1px solid rgba(96,165,250,0.35)' }}>
                    Candidate Portal
                  </span>
                </div>
                <h3 style={{ fontSize: '1.3rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 8px', fontFamily: "'Rajdhani',sans-serif" }}>
                  Candidate Portal
                </h3>
                <p style={{ color: '#A1A9BC', fontSize: '0.85rem', lineHeight: 1.55, margin: 0 }}>
                  Student dashboard login, live exam Gate Pass entry, and new candidate registration.
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                <Link
                  to="/login"
                  id="landing-student-login-btn"
                  style={{
                    textAlign: 'center',
                    background: '#2563EB',
                    color: '#FFFFFF',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    padding: '10px 8px',
                    borderRadius: 8,
                    textDecoration: 'none',
                  }}
                >
                  Student Login
                </Link>
                <Link
                  to="/enter-exam"
                  id="landing-gate-pass-btn"
                  style={{
                    textAlign: 'center',
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#34D399',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    padding: '10px 8px',
                    borderRadius: 8,
                    textDecoration: 'none',
                    border: '1px solid rgba(16, 185, 129, 0.38)',
                  }}
                >
                  Gate Pass
                </Link>
                <Link
                  to="/register"
                  id="landing-candidate-register-btn"
                  style={{
                    textAlign: 'center',
                    background: 'rgba(255, 255, 255, 0.06)',
                    color: '#E2E8F0',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    padding: '10px 8px',
                    borderRadius: 8,
                    textDecoration: 'none',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                  }}
                >
                  Registration
                </Link>
              </div>
            </div>

            {/* 2. Staff Portal Group: Admin + Inspector + Faculty (Unified Role Selector) */}
            <div
              style={{
                background: '#081232',
                border: '1px solid rgba(255, 180, 0, 0.35)',
                borderRadius: 16,
                padding: '22px 20px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 16,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                  <IconHierarchy size={28} color="#FFB400" />
                  <span style={{ background: 'rgba(255,180,0,0.16)', color: '#FFB400', fontSize: '0.72rem', fontWeight: 700, padding: '4px 10px', borderRadius: 6, border: '1px solid rgba(255,180,0,0.35)' }}>
                    Staff Portal
                  </span>
                </div>
                <h3 style={{ fontSize: '1.3rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 8px', fontFamily: "'Rajdhani',sans-serif" }}>
                  Staff Portal
                </h3>
                <p style={{ color: '#A1A9BC', fontSize: '0.85rem', lineHeight: 1.55, margin: '0 0 12px' }}>
                  Unified institutional login for Admin, Inspector, and Faculty with role selection.
                </p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Link to="/staff?role=admin" style={{ fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', color: '#FFB400', border: '1px solid rgba(255,180,0,0.3)', textDecoration: 'none' }}>
                    Admin
                  </Link>
                  <Link to="/staff?role=inspector" style={{ fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 999, background: 'rgba(139,92,246,0.16)', color: '#C4B5FD', border: '1px solid rgba(167,139,250,0.35)', textDecoration: 'none' }}>
                    Inspector
                  </Link>
                  <Link to="/staff?role=faculty" style={{ fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 999, background: 'rgba(255,122,0,0.16)', color: '#FB923C', border: '1px solid rgba(255,122,0,0.35)', textDecoration: 'none' }}>
                    Faculty
                  </Link>
                </div>
              </div>

              <Link
                to="/staff"
                id="landing-staff-login-btn"
                style={{
                  textAlign: 'center',
                  background: 'linear-gradient(135deg, #FFB400 0%, #FF7A00 100%)',
                  color: '#050B22',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  padding: '10px 16px',
                  borderRadius: 8,
                  textDecoration: 'none',
                  display: 'block',
                }}
              >
                Staff Portal Login (Admin · Inspector · Faculty) →
              </Link>
            </div>
          </div>
        </div>
      </motion.section>

      <div style={{ borderTop: '1px solid rgba(255, 180, 0, 0.16)' }}>
        <SiteFooter />
      </div>
    </div>
  );
}

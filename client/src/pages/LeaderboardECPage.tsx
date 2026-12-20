import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import axios from 'axios';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { API_BASE_URL, SOCKET_URL } from '../lib/config';
import { getStaffSessionUser, hasStaffToken } from '../lib/staffSession';
import BrandLogo from '../components/BrandLogo';
import ThemeToggle from '../components/ui/ThemeToggle';
import SiteFooter from '../components/SiteFooter';
import LeaderboardPodium from '../components/3d/LeaderboardPodium';
import PageTransition from '../components/3d/PageTransition';
import FlightPathLines from '../components/3d/FlightPathLines';
import LogicWhileLiRELoader from '../components/LogicWhileLiRELoader';
import { supabase } from '../lib/supabaseClient';
import { IconTrophy, IconAward, IconLock, IconShield } from '../components/icons/HumanIcons';
import PortalTableToolbar from '../components/ui/PortalTableToolbar';
import PaginationBar from '../components/ui/PaginationBar';

const BASE_URL = API_BASE_URL;

interface LeaderboardRow {
  rank: number;
  hall_ticket: string;
  name: string;
  score: number;
  max_score: number;
  percentage: number;
  department?: string;
  correct_count?: number;
  wrong_count?: number;
  time_taken_seconds?: number;
  status?: string;
  delta?: number; // rank change
}

function formatTime(secs?: number) {
  if (!secs) return '0s';
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

const MEDAL: Record<number, { bg: string; text: string; label: string }> = {
  1: { bg: 'linear-gradient(135deg, rgba(234, 179, 8, 0.25), rgba(234, 179, 8, 0.08))', text: '#FACC15', label: '1st' },
  2: { bg: 'linear-gradient(135deg, rgba(148, 163, 184, 0.25), rgba(148, 163, 184, 0.08))', text: '#E2E8F0', label: '2nd' },
  3: { bg: 'linear-gradient(135deg, rgba(217, 119, 6, 0.25), rgba(217, 119, 6, 0.08))', text: '#F59E0B', label: '3rd' },
};

export default function LeaderboardECPage() {
  const { examCode } = useParams<{ examCode?: string }>();
  const navigate = useNavigate();

  const staffUser = getStaffSessionUser();
  const staffToken =
    typeof window !== 'undefined'
      ? localStorage.getItem('inspector_token') ||
        localStorage.getItem('admin_token') ||
        localStorage.getItem('faculty_token') ||
        ''
      : '';
  const isStaff = hasStaffToken() && staffUser.role !== 'unauthenticated';
  const canTogglePublish =
    isStaff &&
    ['super_admin', 'admin', 'inspector', 'college_admin'].includes(String(staffUser.role || '').toLowerCase());

  const [examList, setExamList] = useState<Array<{ exam_code: string; exam_name: string; is_leaderboard_public?: boolean }>>([]);
  const [selectedCode, setSelectedCode] = useState<string>(() => {
    if (examCode) return examCode.toUpperCase();
    try {
      const saved = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || '{}');
      return saved?.examCode ? String(saved.examCode).toUpperCase() : '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    if (examCode) {
      setSelectedCode(examCode.toUpperCase());
    }
  }, [examCode]);

  const activeCode = selectedCode;

  const [rows, setRows] = useState<LeaderboardRow[]>([]);
  const [isPublished, setIsPublished] = useState<boolean>(true);
  const [unpublishedBlocked, setUnpublishedBlocked] = useState<boolean>(false);
  const [togglingPublish, setTogglingPublish] = useState<boolean>(false);
  const [publishNotice, setPublishNotice] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [filterBranch, setFilterBranch] = useState('');
  const [page, setPage] = useState(1);
  const LB_PAGE_SIZE = 25;
  const [isRankUpdating, setIsRankUpdating] = useState(false);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [liveEventLog, setLiveEventLog] = useState<string | null>(null);

  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const socketRef = useRef<Socket | null>(null);

  // Fetch available exam selector list for the standalone Leaderboard Portal
  const loadExamOptions = useCallback(async () => {
    try {
      const res = await axios.get(`${BASE_URL}/api/live-leaderboard${activeCode ? `?examCode=${encodeURIComponent(activeCode)}` : ''}`, {
        withCredentials: true,
        headers: staffToken ? { Authorization: `Bearer ${staffToken}` } : undefined,
      });
      if (res.data?.success && Array.isArray(res.data.exams)) {
        setExamList(res.data.exams);
        if (!activeCode && res.data.selected_exam?.exam_code) {
          setSelectedCode(String(res.data.selected_exam.exam_code).toUpperCase());
        } else if (!activeCode && res.data.exams.length === 0) {
          setLoading(false);
        }
      }
    } catch {
      if (!activeCode) setLoading(false);
    }
  }, [activeCode, staffToken]);

  useEffect(() => {
    loadExamOptions();
  }, [loadExamOptions]);

  // Load Leaderboard data
  const load = useCallback(async (silent = false) => {
    if (!activeCode) {
      setRows([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!silent) setLoading(true);
    else {
      setRefreshing(true);
      setIsRankUpdating(true);
    }

    try {
      const res = await axios.get(`${BASE_URL}/api/exam-code/${encodeURIComponent(activeCode)}/leaderboard`, {
        withCredentials: true,
        headers: staffToken ? { Authorization: `Bearer ${staffToken}` } : undefined,
      });
      const rawRows: LeaderboardRow[] = res.data.leaderboard || res.data.data || [];
      setRows(rawRows);
      setIsPublished(res.data?.is_leaderboard_public !== false);
      setUnpublishedBlocked(false);
      setLastUpdated(new Date());
    } catch (err: any) {
      if (err?.response?.status === 403) {
        setIsPublished(false);
        setUnpublishedBlocked(true);
        setRows([]);
      } else {
        setRows([]);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [activeCode, staffToken]);

  const handleTogglePublish = async () => {
    if (!activeCode || !canTogglePublish) return;
    setTogglingPublish(true);
    setPublishNotice('');
    try {
      const nextState = !isPublished;
      const res = await axios.patch(
        `${BASE_URL}/api/admin/exam-codes/${encodeURIComponent(activeCode)}/leaderboard-publish`,
        { publish: nextState },
        {
          withCredentials: true,
          headers: staffToken ? { Authorization: `Bearer ${staffToken}` } : undefined,
        }
      );
      if (res.data?.success) {
        setIsPublished(Boolean(res.data.is_leaderboard_public));
        setPublishNotice(res.data.message || (nextState ? 'Leaderboard published to students.' : 'Leaderboard unpublished (hidden from students).'));
        setExamList((prev) =>
          prev.map((ex) => (ex.exam_code === activeCode ? { ...ex, is_leaderboard_public: Boolean(res.data.is_leaderboard_public) } : ex))
        );
      }
    } catch (err: any) {
      setPublishNotice(err?.response?.data?.error || 'Failed to update leaderboard visibility.');
    } finally {
      setTogglingPublish(false);
    }
  };

  // Supabase Realtime + Socket.IO Live Subscription
  useEffect(() => {
    load();
    if (!activeCode) return;

    const channelName = `realtime:leaderboard-${activeCode}`;
    const channel = supabase.channel(channelName)
      .on('broadcast', { event: 'leaderboard_update' }, (payload) => {
        setLiveEventLog(`Submission recorded for ${payload.payload?.hall_ticket || 'candidate'}`);
        setTimeout(() => setLiveEventLog(null), 4000);
        load(true);
      })
      .on('broadcast', { event: 'score_submitted' }, (payload) => {
        setLiveEventLog(`${payload.payload?.name || 'Candidate'} scored ${payload.payload?.score || 0}`);
        setTimeout(() => setLiveEventLog(null), 4000);
        load(true);
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'exam_code_attempts',
        filter: `exam_code=eq.${activeCode}`,
      }, () => {
        load(true);
      })
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });

    channelRef.current = channel;

    const sock = connectSocket(SOCKET_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
    });
    socketRef.current = sock;
    sock.on('connect', () => {
      setRealtimeConnected(true);
      const staffTok =
        localStorage.getItem('inspector_token') ||
        sessionStorage.getItem('inspector_token') ||
        localStorage.getItem('admin_token') ||
        sessionStorage.getItem('admin_token') ||
        undefined;
      sock.emit('leaderboard:join', { examCode: activeCode, token: staffTok });
    });
    sock.on('LEADERBOARD_SNAPSHOT', (snap: any) => {
      if (String(snap?.exam_code || '').toUpperCase() === activeCode && Array.isArray(snap?.top_ranks)) {
        load(true);
      }
    });
    sock.on('LEADERBOARD_PUBLISH_CHANGED', (evt: any) => {
      if (String(evt?.exam_code || '').toUpperCase() === activeCode) {
        const nextPub = Boolean(evt?.is_leaderboard_public);
        setIsPublished(nextPub);
        setLiveEventLog(nextPub ? 'Leaderboard published live!' : 'Leaderboard set to staff-only.');
        setTimeout(() => setLiveEventLog(null), 4000);
        load(true);
      }
    });

    // Polling fallback every 20s
    const timer = setInterval(() => load(true), 20000);

    return () => {
      clearInterval(timer);
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
      }
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
    };
  }, [activeCode, load]);



  const displayRows = useMemo(() => {
    if (!filterBranch.trim()) return rows;
    const q = filterBranch.toLowerCase().trim();
    return rows.filter(
      r =>
        r.hall_ticket.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        (r.department && r.department.toLowerCase().includes(q))
    );
  }, [rows, filterBranch]);

  useEffect(() => {
    setPage(1);
  }, [filterBranch, activeCode]);

  const paginatedRows = useMemo(
    () => displayRows.slice((page - 1) * LB_PAGE_SIZE, page * LB_PAGE_SIZE),
    [displayRows, page]
  );

  const myHT = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('lw_attempt') || '{}').hallTicket || '';
    } catch {
      return '';
    }
  }, []);

  const top3Entries = useMemo(() => {
    return rows.slice(0, 3).map((r, i) => ({
      rank: i + 1,
      name: r.name,
      score: r.score,
      hall_ticket: r.hall_ticket,
      department: r.department || 'Engineering',
    }));
  }, [rows]);

  return (
    <div style={{
      minHeight: '100vh',
      background: 'radial-gradient(ellipse 90% 60% at 50% -10%, #0d1b3e 0%, #050814 100%)',
      fontFamily: "'Inter', sans-serif",
      color: '#F0F4FF',
      position: 'relative',
    }}>
      {/* Flight Path Lines Background */}
      <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 0, opacity: 0.5 }}>
        <FlightPathLines />
      </div>

      <PageTransition isActive={isRankUpdating} onTransitionComplete={() => setIsRankUpdating(false)} />

      {/* Top Navbar */}
      <nav style={{
        position: 'sticky',
        top: 0,
        zIndex: 50,
        background: 'rgba(5, 8, 20, 0.85)',
        backdropFilter: 'blur(20px)',
        borderBottom: '1px solid rgba(43, 127, 255, 0.15)',
        padding: '0 24px',
        height: 60,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}>
        <div style={{ cursor: 'pointer' }} onClick={() => navigate('/')}>
          <BrandLogo size="sm" />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {/* Exam Selector for Standalone Leaderboard Portal */}
          {examList.length > 0 && (
            <select
              aria-label="Select examination leaderboard"
              value={activeCode}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedCode(next);
                navigate(`/leaderboard/${encodeURIComponent(next)}`);
              }}
              style={{
                background: 'rgba(15, 23, 42, 0.9)',
                border: '1px solid rgba(255, 180, 0, 0.35)',
                color: '#F8FAFC',
                borderRadius: 8,
                padding: '6px 10px',
                fontSize: '0.78rem',
                fontWeight: 700,
                maxWidth: 220,
              }}
            >
              {examList.map((ex) => (
                <option key={ex.exam_code} value={ex.exam_code} style={{ background: '#050B22', color: '#F8FAFC' }}>
                  {ex.exam_code} — {ex.exam_name}{ex.is_leaderboard_public === false ? ' (Hidden)' : ''}
                </option>
              ))}
            </select>
          )}

          {/* Realtime Status Indicator */}
          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
            background: realtimeConnected ? 'rgba(16, 185, 129, 0.12)' : 'rgba(43, 127, 255, 0.12)',
            border: `1px solid ${realtimeConnected ? 'rgba(16, 185, 129, 0.4)' : 'rgba(43, 127, 255, 0.3)'}`,
            borderRadius: 999,
            padding: '4px 12px',
            fontSize: '0.75rem',
            color: realtimeConnected ? '#34D399' : '#60A5FA',
            fontFamily: "'Space Grotesk', sans-serif",
            fontWeight: 700,
          }}>
            <span style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: realtimeConnected ? '#34D399' : '#60A5FA',
              boxShadow: `0 0 8px ${realtimeConnected ? '#34D399' : '#60A5FA'}`,
            }} />
            {realtimeConnected ? 'REALTIME LIVE' : 'SYNC CONNECTED'}
          </div>

          {activeCode && (
            <div style={{
              fontFamily: 'monospace',
              fontSize: '0.8rem',
              background: 'rgba(43, 127, 255, 0.15)',
              color: '#93C5FD',
              border: '1px solid rgba(43, 127, 255, 0.3)',
              padding: '4px 12px',
              borderRadius: 6,
              fontWeight: 700,
            }}>
              {activeCode}
            </div>
          )}

          {canTogglePublish && activeCode && (
            <button
              type="button"
              id="leaderboard-publish-toggle-btn"
              onClick={handleTogglePublish}
              disabled={togglingPublish}
              style={{
                background: isPublished ? 'rgba(16, 185, 129, 0.18)' : 'rgba(245, 158, 11, 0.18)',
                border: `1px solid ${isPublished ? 'rgba(16, 185, 129, 0.45)' : 'rgba(245, 158, 11, 0.45)'}`,
                color: isPublished ? '#34D399' : '#FBBF24',
                borderRadius: 8,
                padding: '6px 12px',
                fontSize: '0.78rem',
                fontWeight: 800,
                cursor: togglingPublish ? 'wait' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <IconShield size={13} color={isPublished ? '#34D399' : '#FBBF24'} />
              <span>{togglingPublish ? 'Updating...' : isPublished ? 'Published (Click to Unpublish)' : 'Hidden (Click to Publish)'}</span>
            </button>
          )}

          <ThemeToggle />
          <button
            onClick={() => load(true)}
            disabled={refreshing}
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.15)',
              color: '#fff',
              borderRadius: 8,
              padding: '6px 14px',
              fontSize: '0.8rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {refreshing ? 'Syncing...' : 'Refresh'}
          </button>
        </div>
      </nav>

      {/* Main Container */}
      <div style={{ maxWidth: 960, margin: '0 auto', padding: '36px 20px 80px', position: 'relative', zIndex: 1 }}>

        {/* Live Broadcast Alert Banner */}
        <AnimatePresence>
          {liveEventLog && (
            <motion.div
              initial={{ opacity: 0, y: -10, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.96 }}
              style={{
                background: 'linear-gradient(90deg, rgba(43, 127, 255, 0.2), rgba(16, 185, 129, 0.2))',
                border: '1px solid rgba(52, 211, 153, 0.4)',
                borderRadius: 10,
                padding: '10px 18px',
                textAlign: 'center',
                fontSize: '0.88rem',
                color: '#34D399',
                fontWeight: 700,
                fontFamily: "'Space Grotesk', sans-serif",
                marginBottom: 24,
                boxShadow: '0 0 20px rgba(52, 211, 153, 0.15)',
              }}
            >
              {liveEventLog}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Header */}
        <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} style={{ textAlign: 'center', marginBottom: 28 }}>
          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: '0.8rem',
            color: '#60A5FA',
            letterSpacing: '0.12em',
            textTransform: 'uppercase',
            fontWeight: 700,
            marginBottom: 8,
            fontFamily: "'Space Grotesk', sans-serif",
          }}>
            <IconTrophy size={16} color="#EAA812" />
            <span>OFFICIAL TOURNAMENT STANDINGS</span>
          </div>

          <h1 style={{
            fontSize: 'clamp(2rem, 4.5vw, 3rem)',
            fontWeight: 800,
            color: '#fff',
            fontFamily: "'Space Grotesk', sans-serif",
            letterSpacing: '-0.02em',
            margin: '0 0 12px',
            background: 'linear-gradient(135deg, #FFFFFF 40%, #2B7FFF 100%)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}>
            Real-Time Podium
          </h1>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ padding: '5px 14px', background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: 999, fontSize: '0.82rem', color: '#34D399', fontWeight: 600 }}>
              {rows.length} Competitors Live
            </span>
            <span style={{ padding: '5px 14px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: 999, fontSize: '0.82rem', color: 'rgba(255, 255, 255, 0.6)' }}>
              Updated {lastUpdated.toLocaleTimeString()}
            </span>

          </div>
        </motion.div>

        {/* 3D HOLOGRAPHIC LEADERBOARD PODIUM WITH PLASMABALL */}
        {!loading && top3Entries.length >= 3 && (
          <div style={{ marginBottom: 36, position: 'relative' }}>
            <LeaderboardPodium entries={top3Entries} examName={activeCode} />
          </div>
        )}

        {/* Search & Real-Count Toolbar */}
        <PortalTableToolbar
          searchValue={filterBranch}
          onSearchChange={setFilterBranch}
          searchPlaceholder="Search candidate name, hall ticket, or department..."
          totalItems={rows.length}
          filteredItems={displayRows.length}
          page={page}
          pageSize={LB_PAGE_SIZE}
          itemLabel="competitors"
          hasActiveFilters={Boolean(filterBranch.trim())}
          onResetFilters={() => setFilterBranch('')}
          onRefresh={() => load(true)}
          refreshing={refreshing}
        />

        {publishNotice && (
          <div style={{
            background: 'rgba(56, 189, 248, 0.12)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            borderRadius: 10,
            padding: '10px 16px',
            marginBottom: 18,
            textAlign: 'center',
            color: '#7DD3FC',
            fontSize: '0.84rem',
            fontWeight: 700,
          }}>
            {publishNotice}
          </div>
        )}

        {/* Full Table or Unpublished Notice */}
        {loading ? (
          <div style={{ padding: '60px 0', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <LogicWhileLiRELoader size="md" message="Synchronizing live LogicWhile LiRE leaderboard standings..." />
          </div>
        ) : unpublishedBlocked ? (
          <div style={{ textAlign: 'center', padding: '56px 24px', background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: 16 }}>
            <div style={{ display: 'inline-flex', padding: 14, borderRadius: 12, background: 'rgba(245, 158, 11, 0.14)', marginBottom: 14 }}>
              <IconLock size={34} color="#FBBF24" />
            </div>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.25rem', fontWeight: 800, color: '#FDE68A' }}>
              Leaderboard Not Published Yet
            </h3>
            <p style={{ margin: 0, color: '#94A3B8', fontSize: '0.9rem' }}>
              Standings for <strong style={{ color: '#FFFFFF' }}>{activeCode}</strong> are currently hidden and will appear live once published by Admin or Inspector.
            </p>
          </div>
        ) : displayRows.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '64px 24px', color: 'rgba(255,255,255,0.4)' }}>
            <div style={{ display: 'inline-flex', padding: 14, borderRadius: 12, background: 'rgba(255,255,255,0.03)', marginBottom: 12 }}>
              <IconTrophy size={36} color="#64748B" />
            </div>
            <p>{!activeCode ? 'No published leaderboards available yet.' : rows.length === 0 ? 'Awaiting candidate submissions for this examination.' : 'No results match your search filter.'}</p>
          </div>
        ) : (
          <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {paginatedRows.map((row) => {
              const isMe = row.hall_ticket === myHT;
              const medal = MEDAL[row.rank];
              return (
                <motion.div
                  key={`${row.rank}-${row.hall_ticket}`}
                  layout
                  transition={{ type: 'spring', stiffness: 350, damping: 28 }}
                  initial={{ opacity: 0, y: 30 }}
                  animate={{ opacity: 1, y: 0 }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 16,
                    padding: '14px 20px',
                    background: isMe ? 'rgba(43, 127, 255, 0.15)' : 'rgba(15, 23, 42, 0.6)',
                    backdropFilter: 'blur(12px)',
                    border: `1px solid ${isMe ? 'rgba(43, 127, 255, 0.5)' : 'rgba(255, 255, 255, 0.08)'}`,
                    borderRadius: 14,
                    boxShadow: isMe ? '0 0 24px rgba(43, 127, 255, 0.2)' : 'none',
                  }}
                >
                  {/* Rank Badge */}
                  <div style={{
                    width: 42,
                    height: 42,
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    background: medal ? medal.bg : 'rgba(255, 255, 255, 0.08)',
                    border: medal ? `1px solid ${medal.text}` : '1px solid rgba(255,255,255,0.1)',
                    fontSize: '0.85rem',
                    fontWeight: 800,
                    color: medal ? medal.text : 'rgba(255, 255, 255, 0.8)',
                    fontFamily: "'Space Grotesk', sans-serif",
                    boxShadow: medal ? '0 4px 12px rgba(0, 0, 0, 0.3)' : 'none',
                  }}>
                    {medal ? medal.label : `#${row.rank}`}
                  </div>

                  {/* Candidate Identity */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{
                      fontWeight: 700,
                      color: isMe ? '#93C5FD' : '#FFFFFF',
                      fontSize: '1rem',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}>
                      {row.name}
                      {isMe && (
                        <span style={{ fontSize: '0.68rem', background: '#2B7FFF', color: '#fff', padding: '2px 8px', borderRadius: 999, fontWeight: 700 }}>
                          YOU
                        </span>
                      )}
                      {row.delta !== undefined && row.delta !== 0 && (
                        <span style={{
                          fontSize: '0.72rem',
                          color: row.delta > 0 ? '#34D399' : '#F87171',
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 2,
                        }}>
                          {row.delta > 0 ? `+${row.delta}` : `${row.delta}`}
                        </span>
                      )}
                      {row.department && (
                        <span style={{
                          fontSize: '0.72rem',
                          background: 'rgba(255, 255, 255, 0.06)',
                          color: '#94A3B8',
                          padding: '2px 8px',
                          borderRadius: 6,
                          fontWeight: 500,
                        }}>
                          {row.department}
                        </span>
                      )}
                    </div>
                    <div style={{ fontFamily: 'monospace', fontSize: '0.78rem', color: '#64748B', marginTop: 2 }}>
                      HT: {row.hall_ticket}
                    </div>
                  </div>

                  {/* Percentage & Score */}
                  <div style={{ display: 'flex', gap: 20, alignItems: 'center', flexShrink: 0 }}>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{
                        fontSize: '1.3rem',
                        fontWeight: 800,
                        color: row.percentage >= 80 ? '#34D399' : row.percentage >= 60 ? '#FBBF24' : '#F87171',
                        fontFamily: "'Space Grotesk', sans-serif",
                      }}>
                        {row.percentage}%
                      </div>
                      <div style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 600 }}>
                        {row.score}/{row.max_score} marks
                      </div>
                    </div>

                    {row.time_taken_seconds && (
                      <div style={{ textAlign: 'right', display: 'none' }} className="hide-mobile">
                        <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#94A3B8' }}>
                          {formatTime(row.time_taken_seconds)}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: '#64748B' }}>Duration</div>
                      </div>
                    )}
                  </div>
                </motion.div>
              );
            })}
          </div>
          <PaginationBar
            page={page}
            pageSize={LB_PAGE_SIZE}
            totalItems={displayRows.length}
            onPageChange={setPage}
            itemLabel="competitors"
          />
          </>
        )}

        {/* Back Link */}
        <div style={{ textAlign: 'center', marginTop: 40 }}>
          <button
            onClick={() => navigate('/')}
            style={{
              background: 'transparent',
              border: '1px solid rgba(255, 255, 255, 0.15)',
              color: 'rgba(255, 255, 255, 0.6)',
              borderRadius: 8,
              padding: '10px 24px',
              fontSize: '0.88rem',
              fontWeight: 600,
              cursor: 'pointer',
              transition: 'all 0.2s ease',
            }}
          >
            Back to Portal Home
          </button>
        </div>
      </div>
      <SiteFooter />
    </div>
  );
}

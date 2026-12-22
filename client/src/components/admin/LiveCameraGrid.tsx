import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../../lib/config';
import { extractErrorMessage } from '../../lib/api';

export interface CamSnapshotItem {
  hallTicket: string;
  studentName: string;
  attemptId?: string;
  currentSection?: string;
  faceStatus: string;
  hasCamera?: boolean;
  violationCount: number;
  dataUrl: string;
  updatedAt: number;
}

export interface CamGridCandidate {
  id: string;
  attemptId?: string;
  hallTicket: string;
  name: string;
  section?: string;
  currentSection?: string;
  currentQuestion?: number;
  totalQuestions?: number;
  status?: string;
  flagCount?: number;
}

export type CameraTileState = 'live' | 'stale' | 'no_camera' | 'offline';

interface ViolationTimelineRow {
  id: string;
  type: string;
  message: string;
  timestamp: string;
  is_false_positive?: boolean;
}

interface LiveCameraGridProps {
  examCode: string;
  candidates: CamGridCandidate[];
  camSnapshots: Record<string, CamSnapshotItem>;
  onWarn?: (candidate: CamGridCandidate) => void;
  onTerminate?: (candidate: CamGridCandidate) => void;
  onDismissStrike?: (candidate: CamGridCandidate) => void;
  onOpenAudit?: (candidate: CamGridCandidate) => void;
  adminToken?: string;
}

function formatAgeSeconds(updatedAt: number | undefined, nowMs: number): string {
  if (!updatedAt) return 'No frames yet';
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  return `${mins}m ${diffSec % 60}s ago`;
}

export function classifyCameraState(
  candidate: CamGridCandidate | undefined,
  snap: CamSnapshotItem | undefined,
  nowMs: number
): CameraTileState {
  const stuStatus = String(candidate?.status || '').toLowerCase();
  const isTerminated = stuStatus === 'offline' || stuStatus === 'terminated' || stuStatus === 'cheating' || stuStatus === 'completed' || stuStatus === 'submitted';
  if (isTerminated && !snap) return 'offline';

  if (snap) {
    const ageMs = nowMs - snap.updatedAt;
    const camDisabled = snap.hasCamera === false || snap.faceStatus === 'camera_disabled' || !snap.dataUrl;
    if (isTerminated) return 'offline';
    if (camDisabled) return ageMs > 90_000 ? 'offline' : 'no_camera';
    if (ageMs <= 22_000) return 'live';
    if (ageMs <= 120_000) return 'stale';
    return 'offline';
  }

  return stuStatus === 'active' || stuStatus === 'flagged' || stuStatus === 'waiting' ? 'no_camera' : 'offline';
}

const STATE_BADGE: Record<CameraTileState, { label: string; color: string; bg: string; border: string }> = {
  live: { label: 'LIVE', color: '#34D399', bg: 'rgba(16,185,129,0.16)', border: 'rgba(16,185,129,0.45)' },
  stale: { label: 'STALE', color: '#FBBF24', bg: 'rgba(245,158,11,0.16)', border: 'rgba(245,158,11,0.45)' },
  no_camera: { label: 'NO CAMERA', color: '#F87171', bg: 'rgba(239,68,68,0.16)', border: 'rgba(239,68,68,0.45)' },
  offline: { label: 'OFFLINE', color: '#94A3B8', bg: 'rgba(100,116,139,0.18)', border: 'rgba(148,163,184,0.3)' },
};

/**
 * Ephemeral Admin/Inspector camera wall merged across live student roster + cam:snapshot frames.
 * Zero video recording and zero DB image persistence: snapshots stay strictly in browser RAM.
 */
export default function LiveCameraGrid({
  examCode,
  candidates,
  camSnapshots,
  onWarn,
  onTerminate,
  onDismissStrike,
  onOpenAudit,
  adminToken,
}: LiveCameraGridProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selectedHt, setSelectedHt] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<ViolationTimelineRow[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [modalNotice, setModalNotice] = useState('');

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const tiles = useMemo(() => {
    const byHt = new Map<string, { candidate?: CamGridCandidate; snap?: CamSnapshotItem; hallTicket: string }>();
    for (const c of candidates) {
      const ht = String(c.hallTicket || c.id || '').toUpperCase().trim();
      if (!ht) continue;
      byHt.set(ht, { candidate: c, snap: camSnapshots[ht], hallTicket: ht });
    }
    for (const [htRaw, snap] of Object.entries(camSnapshots)) {
      const ht = String(htRaw || snap.hallTicket || '').toUpperCase().trim();
      if (!ht) continue;
      const existing = byHt.get(ht);
      if (existing) {
        existing.snap = snap;
      } else {
        byHt.set(ht, {
          hallTicket: ht,
          snap,
          candidate: {
            id: ht,
            attemptId: snap.attemptId,
            hallTicket: ht,
            name: snap.studentName || ht,
            currentSection: snap.currentSection,
            flagCount: snap.violationCount,
            status: snap.faceStatus === 'camera_disabled' ? 'flagged' : 'active',
          },
        });
      }
    }

    const order: Record<CameraTileState, number> = { live: 0, no_camera: 1, stale: 2, offline: 3 };
    return Array.from(byHt.values())
      .map((entry) => ({
        ...entry,
        state: classifyCameraState(entry.candidate, entry.snap, nowMs),
      }))
      .sort((a, b) => {
        const sDiff = order[a.state] - order[b.state];
        if (sDiff !== 0) return sDiff;
        return a.hallTicket.localeCompare(b.hallTicket);
      });
  }, [candidates, camSnapshots, nowMs]);

  const counts = useMemo(() => {
    let live = 0;
    let stale = 0;
    let noCam = 0;
    let offline = 0;
    for (const t of tiles) {
      if (t.state === 'live') live++;
      else if (t.state === 'stale') stale++;
      else if (t.state === 'no_camera') noCam++;
      else offline++;
    }
    return { live, stale, noCam, offline };
  }, [tiles]);

  const selectedTile = selectedHt ? tiles.find((t) => t.hallTicket === selectedHt) || null : null;

  useEffect(() => {
    if (!selectedTile) {
      setTimeline([]);
      setModalNotice('');
      return;
    }
    const targetId = selectedTile.candidate?.attemptId || selectedTile.candidate?.id || selectedTile.hallTicket;
    if (!targetId) return;
    let active = true;
    setTimelineLoading(true);
    const tok =
      adminToken ||
      localStorage.getItem('admin_token') ||
      localStorage.getItem('inspector_token') ||
      sessionStorage.getItem('admin_token') ||
      '';
    axios
      .get(`${API_BASE_URL}/api/admin/attempts/${encodeURIComponent(targetId)}/violations`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
        withCredentials: true,
      })
      .then((res) => {
        if (!active) return;
        const rows = Array.isArray(res.data?.attempt?.timeline) ? res.data.attempt.timeline : [];
        setTimeline(rows);
      })
      .catch(() => {
        if (active) setTimeline([]);
      })
      .finally(() => {
        if (active) setTimelineLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedHt, selectedTile?.candidate?.attemptId, adminToken]);

  const handleDismissLatestStrike = async () => {
    if (!selectedTile) return;
    const targetId = selectedTile.candidate?.attemptId || selectedTile.candidate?.id;
    const latestStrike = timeline.find((v) => !v.is_false_positive);
    if (targetId && latestStrike?.id) {
      try {
        const tok =
          adminToken ||
          localStorage.getItem('admin_token') ||
          localStorage.getItem('inspector_token') ||
          '';
        await axios.patch(
          `${API_BASE_URL}/api/admin/attempts/${encodeURIComponent(targetId)}/violations/${encodeURIComponent(latestStrike.id)}/review`,
          { is_false_positive: true, review_notes: 'Dismissed from live camera monitor' },
          { headers: tok ? { Authorization: `Bearer ${tok}` } : {}, withCredentials: true }
        );
        setTimeline((prev) =>
          prev.map((v) => (v.id === latestStrike.id ? { ...v, is_false_positive: true } : v))
        );
        setModalNotice(`Dismissed strike (${latestStrike.type}) for ${selectedTile.hallTicket}.`);
        if (onDismissStrike && selectedTile.candidate) onDismissStrike(selectedTile.candidate);
      } catch (err) {
        setModalNotice(extractErrorMessage(err, 'Could not dismiss strike right now.'));
      }
      return;
    }
    if (onOpenAudit && selectedTile.candidate) {
      onOpenAudit(selectedTile.candidate);
    } else {
      setModalNotice('No active unreviewed violation strike found for this candidate.');
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 800, color: '#F8FAFC' }}>
            Live Candidate Camera Grid (By Roll Number)
          </h3>
          <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginTop: 2 }}>
            Ephemeral JPEG snapshots (~8s refresh, RAM only &bull; zero recording saved to DB) &bull; Cleared on exit
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.72rem', fontWeight: 800 }}>
          <span style={{ color: '#34D399' }}>{counts.live} live</span>
          <span style={{ color: '#64748B' }}>&bull;</span>
          <span style={{ color: '#FBBF24' }}>{counts.stale} stale</span>
          <span style={{ color: '#64748B' }}>&bull;</span>
          <span style={{ color: '#F87171' }}>{counts.noCam} no camera</span>
          <span style={{ color: '#64748B' }}>&bull;</span>
          <span style={{ color: '#94A3B8' }}>{counts.offline} offline</span>
        </div>
      </div>

      {tiles.length === 0 ? (
        <div style={{ padding: 36, textAlign: 'center', color: '#94A3B8', fontSize: '0.84rem', border: '1px dashed rgba(255,255,255,0.14)', borderRadius: 10 }}>
          No candidates joined {examCode} yet. Tiles appear by roll number as candidates enter the lobby or exam.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 10 }}>
          {tiles.map(({ hallTicket, candidate, snap, state }) => {
            const badge = STATE_BADGE[state];
            const vCount = Math.max(Number(candidate?.flagCount || 0), Number(snap?.violationCount || 0));
            const sectionLabel = snap?.currentSection || candidate?.currentSection || candidate?.section || 'In Exam';
            return (
              <button
                key={hallTicket}
                type="button"
                onClick={() => setSelectedHt(hallTicket)}
                style={{
                  padding: 8,
                  borderRadius: 10,
                  border: `1.5px solid ${badge.border}`,
                  background: 'rgba(8, 16, 34, 0.9)',
                  color: '#F8FAFC',
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ position: 'relative', width: '100%', height: 96, borderRadius: 6, overflow: 'hidden', background: '#050814', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {snap?.dataUrl ? (
                    <img
                      src={snap.dataUrl}
                      alt={`Camera ${hallTicket}`}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        opacity: state === 'stale' ? 0.58 : state === 'offline' ? 0.4 : 1,
                        display: 'block',
                      }}
                    />
                  ) : (
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: badge.color, textAlign: 'center', padding: '0 8px' }}>
                      {state === 'no_camera' ? 'Camera Unavailable' : 'Disconnected / Ended'}
                    </span>
                  )}
                  <span
                    style={{
                      position: 'absolute',
                      top: 5,
                      left: 5,
                      padding: '1px 6px',
                      borderRadius: 999,
                      fontSize: '0.62rem',
                      fontWeight: 800,
                      background: 'rgba(5, 8, 20, 0.85)',
                      color: badge.color,
                      border: `1px solid ${badge.border}`,
                    }}
                  >
                    {badge.label}
                  </span>
                  {vCount > 0 && (
                    <span
                      style={{
                        position: 'absolute',
                        top: 5,
                        right: 5,
                        padding: '1px 6px',
                        borderRadius: 999,
                        fontSize: '0.64rem',
                        fontWeight: 800,
                        background: 'rgba(239, 68, 68, 0.9)',
                        color: '#FFFFFF',
                      }}
                    >
                      {vCount} strike{vCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontFamily: 'monospace', fontSize: '0.75rem', fontWeight: 800, color: '#38BDF8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {hallTicket}
                  </span>
                  <span style={{ fontSize: '0.64rem', color: '#94A3B8', whiteSpace: 'nowrap' }}>
                    {formatAgeSeconds(snap?.updatedAt, nowMs)}
                  </span>
                </div>

                <div style={{ fontSize: '0.7rem', color: '#E2E8F0', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {candidate?.name || snap?.studentName || hallTicket}
                </div>
                <div style={{ fontSize: '0.64rem', color: '#94A3B8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {sectionLabel}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Enlarged Candidate Camera & Controls Modal */}
      {selectedTile && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9998,
            background: 'rgba(5, 8, 20, 0.82)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setSelectedHt(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 680,
              maxHeight: '90vh',
              overflowY: 'auto',
              background: '#0B1226',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              borderRadius: 14,
              padding: 20,
              color: '#F8FAFC',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
              <div>
                <div style={{ fontFamily: 'monospace', fontSize: '0.82rem', fontWeight: 800, color: '#38BDF8' }}>
                  {selectedTile.hallTicket} &bull; {STATE_BADGE[selectedTile.state].label}
                </div>
                <h4 style={{ margin: '2px 0 4px', fontSize: '1.1rem', fontWeight: 800 }}>
                  {selectedTile.candidate?.name || selectedTile.snap?.studentName || selectedTile.hallTicket}
                </h4>
                <div style={{ fontSize: '0.76rem', color: '#94A3B8' }}>
                  Section: <strong style={{ color: '#E2E8F0' }}>{selectedTile.snap?.currentSection || selectedTile.candidate?.currentSection || selectedTile.candidate?.section || 'General'}</strong>
                  {' '}&bull; Violations: <strong style={{ color: '#FCA5A5' }}>{Math.max(Number(selectedTile.candidate?.flagCount || 0), Number(selectedTile.snap?.violationCount || 0))}</strong>
                  {' '}&bull; Updated: <strong>{formatAgeSeconds(selectedTile.snap?.updatedAt, nowMs)}</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedHt(null)}
                className="btn btn-ghost btn-sm"
                style={{ padding: '4px 10px' }}
              >
                Close
              </button>
            </div>

            <div style={{ width: '100%', height: 240, borderRadius: 10, overflow: 'hidden', background: '#050814', border: '1px solid rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
              {selectedTile.snap?.dataUrl ? (
                <img
                  src={selectedTile.snap.dataUrl}
                  alt={`Enlarged camera ${selectedTile.hallTicket}`}
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                />
              ) : (
                <div style={{ color: '#94A3B8', fontSize: '0.86rem' }}>
                  No active webcam frame ({STATE_BADGE[selectedTile.state].label}).
                </div>
              )}
            </div>

            {modalNotice && (
              <div style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 8, background: 'rgba(16,185,129,0.15)', border: '1px solid rgba(16,185,129,0.4)', color: '#34D399', fontSize: '0.8rem', fontWeight: 700 }}>
                {modalNotice}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
              {onWarn && selectedTile.candidate && (
                <button
                  type="button"
                  onClick={() => {
                    onWarn(selectedTile.candidate!);
                    setModalNotice(`Warning sent to ${selectedTile.hallTicket}.`);
                  }}
                  className="btn btn-sm"
                  style={{ background: 'rgba(245,158,11,0.18)', border: '1px solid rgba(245,158,11,0.45)', color: '#FDE68A', fontWeight: 700 }}
                >
                  Send Warning
                </button>
              )}
              <button
                type="button"
                onClick={handleDismissLatestStrike}
                className="btn btn-sm"
                style={{ background: 'rgba(56,189,248,0.16)', border: '1px solid rgba(56,189,248,0.45)', color: '#7DD3FC', fontWeight: 700 }}
              >
                Dismiss Latest Strike
              </button>
              {onTerminate && selectedTile.candidate && (
                <button
                  type="button"
                  onClick={() => {
                    onTerminate(selectedTile.candidate!);
                    setModalNotice(`Termination signal sent for ${selectedTile.hallTicket}.`);
                  }}
                  className="btn btn-sm"
                  style={{ background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(239,68,68,0.5)', color: '#FCA5A5', fontWeight: 700 }}
                >
                  Terminate Session
                </button>
              )}
              {onOpenAudit && selectedTile.candidate && (
                <button
                  type="button"
                  onClick={() => {
                    const c = selectedTile.candidate!;
                    setSelectedHt(null);
                    onOpenAudit(c);
                  }}
                  className="btn btn-outline btn-sm"
                >
                  Open Full Strike Dossier
                </button>
              )}
            </div>

            <div>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#CBD5E1', marginBottom: 8, textTransform: 'uppercase' }}>
                Violation Timeline ({timeline.length})
              </div>
              {timelineLoading ? (
                <div style={{ fontSize: '0.78rem', color: '#94A3B8' }}>Loading violation log...</div>
              ) : timeline.length === 0 ? (
                <div style={{ fontSize: '0.78rem', color: '#94A3B8', padding: 12, borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                  No recorded violations for {selectedTile.hallTicket}.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
                  {timeline.map((v) => (
                    <div
                      key={v.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: v.is_false_positive ? 'rgba(100,116,139,0.12)' : 'rgba(239,68,68,0.1)',
                        border: `1px solid ${v.is_false_positive ? 'rgba(148,163,184,0.25)' : 'rgba(239,68,68,0.35)'}`,
                        fontSize: '0.75rem',
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div>
                        <strong style={{ color: v.is_false_positive ? '#94A3B8' : '#FCA5A5' }}>
                          {String(v.type || 'violation').replace(/_/g, ' ').toUpperCase()}
                        </strong>
                        {v.is_false_positive && <span style={{ marginLeft: 6, color: '#34D399' }}>(Dismissed)</span>}
                        <div style={{ color: '#CBD5E1' }}>{v.message}</div>
                      </div>
                      <span style={{ color: '#94A3B8', whiteSpace: 'nowrap' }}>
                        {v.timestamp ? new Date(v.timestamp).toLocaleTimeString() : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

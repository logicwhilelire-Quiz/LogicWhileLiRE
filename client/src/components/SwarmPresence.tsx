import { useEffect, useRef, useState, useCallback } from 'react';
import { sound } from '../lib/soundService';

type CursorShape = 'arrow' | 'cross' | 'pen' | 'ibeam' | 'dup';

interface SwarmAgent {
  id: string;
  name: string;
  badge: string;
  color: string;
  shape: CursorShape;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  orbitRadius: number;
  isPressing: boolean;
}

interface TraceRect {
  id: string;
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
  color: string;
}

const SWARM_ROLES: Array<{ name: string; badge: string; color: string; shape: CursorShape }> = [
  { name: 'Rank Engine', badge: 'LiRE · Live', color: '#FFB400', shape: 'arrow' },
  { name: 'Candidate Hub', badge: 'Lobby Sync', color: '#3B82F6', shape: 'dup' },
  { name: 'Inspector Sync', badge: 'Proctor Guard', color: '#8B5CF6', shape: 'cross' },
  { name: 'Compiler', badge: 'Multi-Lang', color: '#10B981', shape: 'pen' },
  { name: 'Security', badge: 'RLS · JWT', color: '#FF7A00', shape: 'arrow' },
  { name: 'Analytics', badge: 'Rank Metrics', color: '#00B5CE', shape: 'ibeam' },
  { name: 'Section Grid', badge: 'Per-Section', color: '#E8467C', shape: 'cross' },
  { name: 'Vault Sync', badge: 'Auto-Save', color: '#14AE5C', shape: 'arrow' },
];

function CursorGlyph({ shape, color }: { shape: CursorShape; color: string }) {
  if (shape === 'cross') {
    return (
      <g strokeLinecap="round">
        <path d="M12 3.5 V20.5 M3.5 12 H20.5" stroke="#FFFFFF" strokeWidth="3.6" />
        <path d="M12 3.5 V20.5 M3.5 12 H20.5" stroke={color} strokeWidth="1.7" />
      </g>
    );
  }
  if (shape === 'ibeam') {
    const d =
      'M8.5 4.5 H10.5 Q12 4.5 12 6 Q12 4.5 13.5 4.5 H15.5 M12 6 V18 M8.5 19.5 H10.5 Q12 19.5 12 18 Q12 19.5 13.5 19.5 H15.5';
    return (
      <g fill="none" strokeLinecap="round">
        <path d={d} stroke="#FFFFFF" strokeWidth="3.4" />
        <path d={d} stroke={color} strokeWidth="1.6" />
      </g>
    );
  }
  if (shape === 'pen') {
    return (
      <g strokeLinejoin="round">
        <path d="M17.4 10.6 L20.6 13.8 L13.8 20.6 L10.6 17.4 Z" fill={color} stroke="#FFFFFF" strokeWidth="1.4" />
        <path d="M3 3 L13.1 6.3 L17.4 10.6 L10.6 17.4 L6.3 13.1 Z" fill={color} stroke="#FFFFFF" strokeWidth="1.4" />
        <circle cx="10.2" cy="10.2" r="1.7" fill="none" stroke="#FFFFFF" strokeWidth="1.2" />
      </g>
    );
  }
  const arrowPath =
    'M4.6 3.9 C4.2 3.1 4.9 2.4 5.7 2.8 L20.6 9.4 C21.5 9.8 21.4 11.1 20.4 11.3 L13.9 12.9 C13.4 13 13 13.4 12.9 13.9 L11.3 20.4 C11.1 21.4 9.8 21.5 9.4 20.6 Z';
  if (shape === 'dup') {
    return (
      <g strokeLinejoin="round">
        <path d={arrowPath} transform="translate(3.5 3)" fill="#FFFFFF" stroke={color} strokeWidth="1.2" />
        <path d={arrowPath} fill={color} stroke="#FFFFFF" strokeWidth="1.5" />
      </g>
    );
  }
  return <path d={arrowPath} fill={color} stroke="#FFFFFF" strokeWidth="1.5" strokeLinejoin="round" />;
}

/**
 * Clean-room Swarm Cursors + Blueprint Ruler & Trace visual engine for the Homepage (/) ONLY.
 * Traces sections dynamically from top (Hero) to bottom (Footer) on load, scroll, or Tour.
 */
export default function SwarmPresence({
  active = true,
  maxAgents = 6,
}: {
  active?: boolean;
  maxAgents?: number;
}) {
  const isHomepage =
    typeof window !== 'undefined' && (window.location.pathname === '/' || window.location.pathname === '');

  const [enabled, setEnabled] = useState(active);
  const [soundMuted, setSoundMuted] = useState(true);
  const [touring, setTouring] = useState(false);
  const [renderedAgents, setRenderedAgents] = useState<SwarmAgent[]>([]);
  const [traceBoxes, setTraceBoxes] = useState<TraceRect[]>([]);
  const [rulerGuides, setRulerGuides] = useState<{ x: number; y: number } | null>(null);

  const agentsRef = useRef<SwarmAgent[]>([]);
  const animFrameRef = useRef<number>(0);
  const traceTimersRef = useRef<number[]>([]);
  const tracedKeysRef = useRef<Set<string>>(new Set());
  const tourCancelRef = useRef<boolean>(false);
  const pointerRef = useRef({
    x: -9999,
    y: -9999,
    active: false,
  });

  const runVisibleTrace = useCallback(
    (forceAll = false) => {
      if (!isHomepage || typeof document === 'undefined') return;
      traceTimersRef.current.forEach((id) => window.clearTimeout(id));
      traceTimersRef.current = [];

      const els = Array.from(document.querySelectorAll<HTMLElement>('[data-swarm-box]'));
      const picked: TraceRect[] = [];

      els.forEach((el, idx) => {
        const r = el.getBoundingClientRect();
        const inView = r.bottom > 40 && r.top < window.innerHeight - 30;
        if (!inView || r.width <= 0 || r.height <= 0) return;

        const key = `${el.dataset.swarmBox || 'section'}-${idx}`;
        if (!forceAll && tracedKeysRef.current.has(key)) return;
        tracedKeysRef.current.add(key);

        const role = SWARM_ROLES[idx % SWARM_ROLES.length];
        picked.push({
          id: `trace-${idx}-${Math.round(r.top)}`,
          label: `${el.dataset.swarmBox || role.name} · ${Math.round(r.width)} × ${Math.round(r.height)}`,
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          color: role.color,
        });

        const ag = agentsRef.current[idx % Math.max(1, agentsRef.current.length)];
        if (ag) {
          ag.x = Math.max(24, r.right - 34);
          ag.y = Math.max(76, Math.min(window.innerHeight - 70, r.top + 14));
          ag.isPressing = true;
        }
      });

      if (picked.length === 0) return;
      setTraceBoxes(picked);
      setRulerGuides({ x: Math.round(picked[0].left), y: Math.round(picked[0].top) });

      if (!soundMuted) {
        try {
          sound.playClick(1.2);
        } catch {}
      }

      const t1 = window.setTimeout(() => {
        agentsRef.current.forEach((a) => {
          a.isPressing = false;
        });
      }, 520);
      const t2 = window.setTimeout(() => {
        setTraceBoxes([]);
        setRulerGuides(null);
      }, 2100);
      traceTimersRef.current.push(t1, t2);
    },
    [isHomepage, soundMuted]
  );

  const handleReplay = useCallback(() => {
    tracedKeysRef.current.clear();
    runVisibleTrace(true);
  }, [runVisibleTrace]);

  const handleTour = useCallback(() => {
    if (!isHomepage) return;
    if (touring) {
      tourCancelRef.current = true;
      setTouring(false);
      return;
    }
    tracedKeysRef.current.clear();
    tourCancelRef.current = false;
    setEnabled(true);
    setTouring(true);
    window.scrollTo({ top: 0, behavior: 'auto' });

    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    let currentY = 0;

    const stepTour = () => {
      if (tourCancelRef.current) {
        setTouring(false);
        return;
      }
      currentY += Math.max(3, Math.round(maxScroll / 190));
      if (currentY >= maxScroll) {
        window.scrollTo({ top: maxScroll, behavior: 'auto' });
        runVisibleTrace(false);
        setTouring(false);
        return;
      }
      window.scrollTo({ top: currentY, behavior: 'auto' });
      window.requestAnimationFrame(stepTour);
    };

    window.setTimeout(() => {
      runVisibleTrace(true);
      window.requestAnimationFrame(stepTour);
    }, 150);
  }, [isHomepage, runVisibleTrace, touring]);

  useEffect(() => {
    if (!isHomepage) return;

    const w = window.innerWidth;
    const h = window.innerHeight;
    const count = Math.min(maxAgents, SWARM_ROLES.length);
    const created: SwarmAgent[] = [];

    for (let i = 0; i < count; i++) {
      const tpl = SWARM_ROLES[i];
      const angle = (i / count) * Math.PI * 2;
      const rx = Math.max(220, w * 0.34);
      const ry = Math.max(150, h * 0.32);
      created.push({
        id: `swarm-cursor-${i}`,
        name: tpl.name,
        badge: tpl.badge,
        color: tpl.color,
        shape: tpl.shape,
        x: Math.max(40, Math.min(w - 190, w * 0.5 + Math.cos(angle) * rx)),
        y: Math.max(84, Math.min(h - 90, h * 0.5 + Math.sin(angle) * ry)),
        vx: Math.cos(angle + 1.2) * 0.9,
        vy: Math.sin(angle + 1.2) * 0.9,
        phase: angle,
        orbitRadius: 240 + (i % 3) * 75,
        isPressing: false,
      });
    }

    agentsRef.current = created;
    setRenderedAgents(created);

    const startupTimer = window.setTimeout(() => {
      if (active) runVisibleTrace(true);
    }, 400);

    return () => {
      window.clearTimeout(startupTimer);
      traceTimersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, [active, isHomepage, maxAgents, runVisibleTrace]);

  useEffect(() => {
    if (!isHomepage) return;
    let scrollDebounce: number | undefined;
    const onScroll = () => {
      if (!enabled) return;
      window.clearTimeout(scrollDebounce);
      scrollDebounce = window.setTimeout(() => {
        runVisibleTrace(false);
      }, 120);
    };
    const stopTour = () => {
      tourCancelRef.current = true;
      setTouring(false);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', stopTour, { passive: true });
    window.addEventListener('touchstart', stopTour, { passive: true });
    return () => {
      window.clearTimeout(scrollDebounce);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', stopTour);
      window.removeEventListener('touchstart', stopTour);
    };
  }, [enabled, isHomepage, runVisibleTrace]);

  useEffect(() => {
    if (!isHomepage) return;
    const onMove = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY, active: true };
    };
    const onLeave = () => {
      pointerRef.current.active = false;
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('mouseleave', onLeave);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseleave', onLeave);
    };
  }, [isHomepage]);

  useEffect(() => {
    if (!enabled || !isHomepage) return;

    let last = performance.now();
    let pulseTimer = 0;

    const frame = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      pulseTimer += dt;

      const agents = agentsRef.current;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const cx = w * 0.5;
      const cy = h * 0.5;

      if (pulseTimer > 2.6 && agents.length > 0) {
        pulseTimer = 0;
        const pick = agents[Math.floor(Math.random() * agents.length)];
        pick.isPressing = true;
        window.setTimeout(() => {
          pick.isPressing = false;
        }, 190);
      }

      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];

        const theta = now * 0.00044 + a.phase;
        const targetX = cx + Math.cos(theta) * Math.min(w * 0.43, a.orbitRadius + 145);
        const targetY = cy + Math.sin(theta * 1.15) * Math.min(h * 0.39, a.orbitRadius * 0.85);

        let ax = (targetX - a.x) * 1.35;
        let ay = (targetY - a.y) * 1.35;

        for (let j = 0; j < agents.length; j++) {
          if (i === j) continue;
          const b = agents[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d = Math.hypot(dx, dy);
          if (d > 0 && d < 150) {
            const force = (150 - d) / 150;
            ax += (dx / d) * force * 240;
            ay += (dy / d) * force * 240;
          } else if (d > 0 && d < 280) {
            ax += (b.vx - a.vx) * 0.25;
            ay += (b.vy - a.vy) * 0.25;
          }
        }

        if (pointerRef.current.active) {
          const mx = a.x - pointerRef.current.x;
          const my = a.y - pointerRef.current.y;
          const md = Math.hypot(mx, my);
          if (md > 0 && md < 145) {
            const repel = ((145 - md) / 145) * 480;
            ax += (mx / md) * repel;
            ay += (my / md) * repel;
          }
        }

        a.vx = (a.vx + ax * dt) * 0.9;
        a.vy = (a.vy + ay * dt) * 0.9;

        const speed = Math.hypot(a.vx, a.vy);
        if (speed > 265) {
          a.vx = (a.vx / speed) * 265;
          a.vy = (a.vy / speed) * 265;
        }

        a.x = Math.max(20, Math.min(w - 190, a.x + a.vx * dt));
        a.y = Math.max(76, Math.min(h - 90, a.y + a.vy * dt));

        const el = document.getElementById(a.id);
        if (el) {
          const tilt = Math.max(-14, Math.min(14, a.vx * 0.06));
          el.style.transform = `translate3d(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px, 0) rotate(${tilt.toFixed(1)}deg)`;
          const svg = el.querySelector('svg');
          if (svg) {
            svg.style.transform = a.isPressing ? 'scale(0.84)' : 'scale(1)';
          }
        }
      }

      animFrameRef.current = requestAnimationFrame(frame);
    };

    animFrameRef.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(animFrameRef.current);
  }, [enabled, isHomepage]);

  if (!isHomepage) return null;

  return (
    <>
      {/* Figma-style Blueprint Ruler Guides & Section Trace Pass */}
      {enabled && (traceBoxes.length > 0 || rulerGuides) && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 9996,
            overflow: 'hidden',
          }}
        >
          {rulerGuides && (
            <>
              <div
                style={{
                  position: 'fixed',
                  left: rulerGuides.x,
                  top: 0,
                  bottom: 0,
                  width: 1,
                  borderLeft: '1px dashed rgba(242, 72, 34, 0.55)',
                }}
              />
              <div
                style={{
                  position: 'fixed',
                  top: rulerGuides.y,
                  left: 0,
                  right: 0,
                  height: 1,
                  borderTop: '1px dashed rgba(242, 72, 34, 0.55)',
                }}
              />
            </>
          )}

          {traceBoxes.map((b) => (
            <div
              key={b.id}
              style={{
                position: 'fixed',
                left: b.left,
                top: b.top,
                width: b.width,
                height: b.height,
                border: `1.5px solid ${b.color}`,
                borderRadius: 12,
                boxShadow: `0 0 18px ${b.color}33`,
                pointerEvents: 'none',
                transition: 'opacity 0.35s ease',
              }}
            >
              {[
                { top: -4, left: -4 },
                { top: -4, right: -4 },
                { bottom: -4, left: -4 },
                { bottom: -4, right: -4 },
              ].map((pos, idx) => (
                <span
                  key={idx}
                  style={{
                    position: 'absolute',
                    ...pos,
                    width: 7,
                    height: 7,
                    background: '#FFFFFF',
                    border: `1.5px solid ${b.color}`,
                    borderRadius: 1.5,
                  }}
                />
              ))}
              <div
                style={{
                  position: 'absolute',
                  top: -22,
                  left: 0,
                  background: b.color,
                  color: b.color === '#FFB400' ? '#050B22' : '#FFFFFF',
                  fontSize: '10px',
                  fontWeight: 800,
                  padding: '2px 7px',
                  borderRadius: 5,
                  whiteSpace: 'nowrap',
                  letterSpacing: '0.02em',
                }}
              >
                {b.label}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Multi-cursor Flocking Overlay */}
      {enabled && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            opacity: 0.86,
            zIndex: 9997,
            overflow: 'hidden',
          }}
        >
          {renderedAgents.map((ag) => (
            <div
              key={ag.id}
              id={ag.id}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                willChange: 'transform',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                pointerEvents: 'none',
              }}
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                style={{
                  filter: `drop-shadow(0 2px 6px ${ag.color}55)`,
                  transition: 'transform 0.14s cubic-bezier(0.34, 1.56, 0.64, 1)',
                  transformOrigin: 'top left',
                }}
              >
                <CursorGlyph shape={ag.shape} color={ag.color} />
              </svg>
              <div
                style={{
                  marginLeft: 13,
                  marginTop: -4,
                  background: ag.color,
                  color: ag.color === '#FFB400' ? '#050B22' : '#FFFFFF',
                  padding: '2px 7px',
                  borderRadius: 6,
                  fontSize: '10.5px',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <span>{ag.name}</span>
                <span
                  style={{
                    background: ag.color === '#FFB400' ? 'rgba(5,11,34,0.16)' : 'rgba(0,0,0,0.22)',
                    padding: '1px 5px',
                    borderRadius: 4,
                    fontSize: '9px',
                    fontWeight: 700,
                  }}
                >
                  {ag.badge}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Homepage Floating Swarm Controls */}
      <div
        style={{
          position: 'fixed',
          bottom: 18,
          right: 18,
          zIndex: 9998,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          background: 'rgba(8, 18, 50, 0.92)',
          backdropFilter: 'blur(12px)',
          border: '1px solid rgba(255, 180, 0, 0.32)',
          borderRadius: 999,
          padding: '5px 10px',
          boxShadow: '0 8px 26px rgba(0, 0, 0, 0.5)',
          fontSize: '11.5px',
          color: '#F8FAFC',
          userSelect: 'none',
        }}
      >
        <button
          type="button"
          onClick={() => {
            const next = !enabled;
            setEnabled(next);
            if (!soundMuted) sound.playClick();
            if (next) window.setTimeout(() => handleReplay(), 80);
          }}
          style={{
            background: enabled ? 'rgba(255, 180, 0, 0.16)' : 'rgba(255, 255, 255, 0.05)',
            border: enabled ? '1px solid rgba(255, 180, 0, 0.45)' : '1px solid rgba(255, 255, 255, 0.1)',
            color: enabled ? '#FDE047' : '#94A3B8',
            borderRadius: 999,
            padding: '3px 10px',
            fontSize: '11px',
            fontWeight: 800,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
          title="Toggle Swarm Cursors effect on homepage"
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: enabled ? '#10B981' : '#64748B',
              boxShadow: enabled ? '0 0 8px #10B981' : 'none',
            }}
          />
          Swarm: {enabled ? 'Live' : 'Paused'}
        </button>

        {enabled && (
          <>
            <button
              type="button"
              onClick={() => {
                if (!soundMuted) sound.playClick(1.25);
                handleReplay();
              }}
              style={{
                background: 'rgba(59, 130, 246, 0.16)',
                border: '1px solid rgba(59, 130, 246, 0.4)',
                color: '#93C5FD',
                borderRadius: 999,
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Replay blueprint trace on visible homepage sections"
            >
              Replay
            </button>

            <button
              type="button"
              onClick={handleTour}
              style={{
                background: touring ? 'rgba(255, 122, 0, 0.25)' : 'rgba(16, 185, 129, 0.14)',
                border: touring ? '1px solid #FF7A00' : '1px solid rgba(16, 185, 129, 0.35)',
                color: touring ? '#FDBA74' : '#6EE7B7',
                borderRadius: 999,
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Auto-scroll the homepage top-to-bottom while Swarm traces every section"
            >
              {touring ? 'Stop Tour' : 'Tour'}
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => {
            if (soundMuted) {
              if (sound.getMuted()) sound.toggleMute();
              setSoundMuted(false);
              sound.playClick(1.1);
            } else {
              if (!sound.getMuted()) sound.toggleMute();
              setSoundMuted(true);
            }
          }}
          style={{
            background: 'transparent',
            border: 'none',
            color: soundMuted ? '#94A3B8' : '#FFB400',
            cursor: 'pointer',
            fontSize: '10.5px',
            fontWeight: 800,
            padding: '2px 5px',
          }}
          title={soundMuted ? 'Enable subtle Swarm UI click sound' : 'Mute Swarm UI click sound'}
        >
          {soundMuted ? 'MUTE' : 'AUDIO'}
        </button>
      </div>
    </>
  );
}

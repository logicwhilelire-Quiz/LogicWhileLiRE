import { useState } from 'react';
import { IconBook } from '../icons/HumanIcons';

interface PortalGuideBannerProps {
  portal: 'student' | 'admin' | 'inspector' | 'faculty';
  steps: string[];
}

const PORTAL_TITLES: Record<PortalGuideBannerProps['portal'], string> = {
  student: 'Student Portal Quick Guide',
  admin: 'Admin Control Quick Guide',
  inspector: 'Inspector Live Operations Guide',
  faculty: 'Faculty Workspace Guide (Assigned Groups)',
};

export default function PortalGuideBanner({ portal, steps }: PortalGuideBannerProps) {
  const [open, setOpen] = useState(false);

  return (
    <div
      style={{
        marginBottom: 18,
        borderRadius: 10,
        border: '1px solid rgba(56, 189, 248, 0.28)',
        background: 'rgba(15, 23, 42, 0.72)',
        padding: '10px 14px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', fontWeight: 700, color: '#7DD3FC' }}>
          <IconBook size={15} color="#38BDF8" />
          <span>{PORTAL_TITLES[portal]}</span>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          style={{
            background: 'rgba(56, 189, 248, 0.14)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            color: '#BAE6FD',
            borderRadius: 6,
            padding: '3px 10px',
            fontSize: '0.72rem',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {open ? 'Hide Guide' : 'Show Guide'}
        </button>
      </div>
      {open && (
        <ol style={{ margin: '10px 0 2px', paddingLeft: 18, color: '#CBD5E1', fontSize: '0.78rem', lineHeight: 1.55 }}>
          {steps.map((s, idx) => (
            <li key={idx} style={{ marginBottom: 3 }}>
              {s}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

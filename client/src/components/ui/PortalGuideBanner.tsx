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
      className="lw-glass"
      style={{
        marginBottom: 18,
        borderRadius: 10,
        border: '1px solid var(--color-border-strong, rgba(56, 189, 248, 0.3))',
        background: 'var(--color-surface)',
        padding: '10px 14px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', fontWeight: 700, color: 'var(--lw-blue-text, #60A5FA)' }}>
          <IconBook size={15} color="var(--lw-blue-text, #38BDF8)" />
          <span>{PORTAL_TITLES[portal]}</span>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="btn btn-sm btn-outline"
          style={{
            background: 'var(--color-surface-3)',
            border: '1px solid var(--color-border-strong, rgba(56, 189, 248, 0.45))',
            color: 'var(--lw-blue-text, #60A5FA)',
            borderRadius: 6,
            padding: '4px 10px',
            fontSize: '0.72rem',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {open ? 'Hide Guide' : 'Show Guide'}
        </button>
      </div>
      {open && (
        <ol style={{ margin: '10px 0 2px', paddingLeft: 18, color: 'var(--color-text-muted)', fontSize: '0.78rem', lineHeight: 1.55 }}>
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

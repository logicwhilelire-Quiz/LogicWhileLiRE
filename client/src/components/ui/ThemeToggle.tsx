import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { sound } from '../../lib/soundService';
import { IconMoon, IconBuilding, IconSun, IconShield, IconCheck } from '../icons/HumanIcons';

export type ThemeMode = 'dark' | 'swarm' | 'emerald' | 'light';

interface ThemeOption {
  id: ThemeMode;
  label: string;
  icon: React.ReactNode;
  color: string;
  desc: string;
}

const THEMES: ThemeOption[] = [
  { id: 'dark', label: 'Circuit Midnight', icon: <IconMoon size={15} color="#FFB400" />, color: '#FFB400', desc: 'Logo Navy, Gold & Orange' },
  { id: 'swarm', label: 'Royal Navy', icon: <IconBuilding size={15} color="#3B82F6" />, color: '#3B82F6', desc: 'Deep Navy & Flame Orange' },
  { id: 'emerald', label: 'Pearl Daylight', icon: <IconSun size={15} color="#0A1C68" />, color: '#1D4ED8', desc: 'Crisp Light Navy & Orange' },
  { id: 'light', label: 'Gold & Ivory', icon: <IconShield size={15} color="#FF7A00" />, color: '#FF7A00', desc: 'Warm Circuit Gold & Navy' },
];

export default function ThemeToggle({
  className = '',
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = (localStorage.getItem('logicwhilelire_theme') ||
      localStorage.getItem('lw_theme') ||
      localStorage.getItem('LOGICWHILELIRE_theme') ||
      'dark') as ThemeMode;

    const validTheme = THEMES.some((t) => t.id === saved) ? saved : 'dark';
    setTheme(validTheme);
    document.documentElement.setAttribute('data-theme', validTheme);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) {
      document.addEventListener('mousedown', onDocClick);
    }
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const selectTheme = (nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
    localStorage.setItem('logicwhilelire_theme', nextTheme);
    localStorage.setItem('LOGICWHILELIRE_theme', nextTheme);
    sound.playClick(1.2);
    sound.playSwell();
    setMenuOpen(false);
  };

  const currentOption = THEMES.find((t) => t.id === theme) || THEMES[0];

  const isLightMode = theme === 'light' || theme === 'emerald';

  return (
    <div ref={containerRef} style={{ position: 'relative', display: 'inline-block', flexShrink: 0 }}>
      <motion.button
        type="button"
        whileTap={{ scale: 0.94 }}
        whileHover={{ scale: 1.04 }}
        onClick={() => {
          setMenuOpen(!menuOpen);
          sound.playClick();
        }}
        title={`Current Theme: ${currentOption.label}. Click to customize.`}
        aria-label="Customize platform theme"
        className={className}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: compact ? 4 : 6,
          padding: compact ? '5px 8px' : '6px 11px',
          borderRadius: 10,
          border: isLightMode ? '1px solid rgba(15, 23, 42, 0.16)' : '1px solid rgba(148, 163, 184, 0.3)',
          background: isLightMode ? 'rgba(255, 255, 255, 0.94)' : 'rgba(15, 23, 42, 0.88)',
          color: isLightMode ? '#0F172A' : '#E2E8F0',
          fontSize: 12,
          fontWeight: 700,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          flexShrink: 0,
          cursor: 'pointer',
          boxShadow: `0 0 12px ${currentOption.color}25`,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>{currentOption.icon}</span>
        {!compact && (
          <span style={{ fontFamily: 'monospace', letterSpacing: '-0.02em', color: currentOption.color }}>
            {currentOption.label.split(' ')[0]}
          </span>
        )}
        <span style={{ fontSize: 10, opacity: 0.7, lineHeight: 1 }}>▾</span>
      </motion.button>

      {/* Popover Menu */}
      <AnimatePresence>
        {menuOpen && (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
            style={{
              position: 'absolute',
              top: 'calc(100% + 8px)',
              right: 0,
              zIndex: 9999,
              minWidth: 200,
              background: isLightMode ? 'rgba(255, 255, 255, 0.88)' : 'rgba(8, 16, 44, 0.82)',
              backdropFilter: 'blur(22px) saturate(165%)',
              WebkitBackdropFilter: 'blur(22px) saturate(165%)',
              border: isLightMode ? '1px solid rgba(10, 28, 104, 0.16)' : '1px solid rgba(255, 180, 0, 0.25)',
              borderRadius: 14,
              padding: '6px',
              boxShadow: isLightMode
                ? '0 16px 38px rgba(10, 28, 104, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.95)'
                : '0 18px 40px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
            }}
          >
            <div
              style={{
                fontSize: '10.5px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: '#64748B',
                padding: '6px 10px 4px',
              }}
            >
              Select Interface Theme
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {THEMES.map((opt) => {
                const isSelected = opt.id === theme;
                return (
                  <button
                    key={opt.id}
                    onClick={() => selectTheme(opt.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: 'none',
                      background: isSelected ? 'rgba(255, 255, 255, 0.08)' : 'transparent',
                      color: isSelected ? '#FFFFFF' : '#94A3B8',
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'all 0.15s',
                    }}
                    onMouseEnter={(e) => {
                      if (!isSelected) {
                        e.currentTarget.style.background = 'rgba(255, 255, 255, 0.04)';
                        e.currentTarget.style.color = '#FFFFFF';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (!isSelected) {
                        e.currentTarget.style.background = 'transparent';
                        e.currentTarget.style.color = '#94A3B8';
                      }
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>{opt.icon}</span>
                    <div style={{ flex: 1 }}>
                      <div
                        style={{
                          fontSize: '12px',
                          fontWeight: 700,
                          color: isSelected ? opt.color : '#E2E8F0',
                        }}
                      >
                        {opt.label}
                      </div>
                      <div style={{ fontSize: '10px', color: '#64748B' }}>{opt.desc}</div>
                    </div>
                    {isSelected && (
                      <IconCheck size={14} color={opt.color} strokeWidth={2.5} />
                    )}
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

import { useState, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import * as XLSX from 'xlsx'
import axios from 'axios'
import GlowCard from '../../components/3d/GlowCard'
import MagneticButton from '../../components/3d/MagneticButton'
import ShimmerText from '../../components/3d/ShimmerText'
import FlightPathLines from '../../components/3d/FlightPathLines'
import TypingDots from '../../components/3d/TypingDots'
import AdminSidebar from '../../components/layout/AdminSidebar'
import { API_BASE_URL } from '../../lib/config'
import { getHierarchyOverview, validateAndPreviewQuestions, startExam } from '../../lib/api'
import {
  COURSE_OPTIONS,
  getBranchesForCourse,
  inferCourseFromBranch,
  buildSectionChoices,
} from '../../constants/academicCatalog'
import {
  INFOSYS_SECTIONS,
  INFOSYS_CODING_SECTION,
  INFOSYS_PDF_60_QUESTIONS,
  INFOSYS_ALL_QUESTIONS,
} from '../../constants/infosysPaperPreset'
import {
  IconBuilding,
  IconGraduation,
  IconCalendar,
  IconUsers,
  IconFileText,
  IconRocket,
  IconCode,
  IconCpu,
  IconChart,
  IconGlobe,
  IconRadio,
  IconFlash,
  IconSliders,
  IconCheck,
  IconCross,
  IconAlert,
  IconDownload,
  IconEye,
  IconKey,
  IconPlus,
  IconShield,
  IconTarget,
} from '../../components/icons/HumanIcons';


const BASE = API_BASE_URL

/* ── Dynamic Study Year Derivation (Zero Hardcoding, supports > 4th year & Pre-Junior) ── */
export function deriveStudyYearClient(passoutYear: number, currentDate: Date = new Date()) {
  const currentMonth = currentDate.getMonth() // 0-11
  const currentCalYear = currentDate.getFullYear()
  const academicStartYear = currentMonth >= 6 ? currentCalYear : currentCalYear - 1
  const academicEndYear = academicStartYear + 1
  const academicYearStr = `${academicStartYear}-${String(academicEndYear).slice(-2)}`

  const yearsRemaining = passoutYear - academicEndYear
  const rawStudyYear = 4 - yearsRemaining

  if (rawStudyYear === 5) {
    return { studyYear: 5, academicYearStr, label: `Previous Year (${passoutYear})`, yearsRemaining }
  }
  if (rawStudyYear === 6) {
    return { studyYear: 6, academicYearStr, label: `Previous-to-Previous Year (${passoutYear})`, yearsRemaining }
  }
  if (rawStudyYear > 6) {
    return { studyYear: rawStudyYear, academicYearStr, label: `Alumni / Graduated (${passoutYear})`, yearsRemaining }
  }
  if (rawStudyYear === 0) {
    return { studyYear: 0, academicYearStr, label: `Pre-Junior (${passoutYear})`, yearsRemaining }
  }
  if (rawStudyYear < 0) {
    return { studyYear: rawStudyYear, academicYearStr, label: `Incoming / Next Batch (${passoutYear})`, yearsRemaining }
  }

  const labels: Record<number, string> = {
    1: '1st Year (Freshman)',
    2: '2nd Year (Sophomore)',
    3: '3rd Year (Junior)',
    4: '4th Year (Final / Senior)',
  }
  const label = labels[rawStudyYear] || `Year ${rawStudyYear}`

  return { studyYear: rawStudyYear, academicYearStr, label, yearsRemaining }
}

/* ── Types ─────────────────────────────────────────── */
export interface ExamSectionMeta {
  name: string
  type: 'mcq' | 'coding' | 'hybrid' | 'aptitude' | 'essay'
  marks: number
  duration_minutes?: number
  question_timer_seconds?: number
  instructions: string
}

export interface ExamMeta {
  college_id: string | number
  branch: string
  passout_year: number
  section_ids: string[]
  section_id: string
  batch_id: string
  assigned_faculty_id: string
  assigned_inspector_id: string
  exam_name: string
  code: string
  subject: string
  duration_minutes: number
  duration_type?: 'section_timers' | 'overall_timer'
  total_marks: number
  passing_marks: number
  start_time: string
  end_time: string
  instructions: string
  is_proctored: boolean
  fullscreen_lock: boolean
  tab_switch_detection: boolean
  detect_no_face: boolean
  detect_multiple_faces: boolean
  detect_camera_off: boolean
  is_randomized: boolean
  shuffle_options: boolean
  allow_reentry: boolean
  watermark_show_exam_code: boolean
  watermark_opacity: number
  is_leaderboard_public: boolean
  max_violations: number
  grace_period_seconds: number
  no_face_points: number
  multi_face_points: number
  look_away_warnings_per_violation: number
  look_away_points: number
  camera_off_suspend_seconds: number
  section_meta?: ExamSectionMeta[]
}

export interface ParsedQuestion {
  question_text: string
  option_a: string
  option_b: string
  option_c: string
  option_d: string
  correct_answer: string
  marks: number
  difficulty: string
  topic: string
  section?: string
  question_type: string
  explanation?: string
  word_limit_min?: number
  word_limit_max?: number
  starter_code?: string
  diagram_url?: string
  pinned_options?: string[]
  row_number?: number
  valid?: boolean
  duplicate?: boolean
  errors?: string[]
  test_cases?: Array<{ id: string; input_text: string; expected_output: string; is_hidden: boolean; marks: number }>
}

interface CollegeOption {
  id: number | string
  college_name: string
  college_code: string
  city?: string
}

interface StaffOption {
  id: string
  name: string
  email: string
  role: string
  department?: string
}

/* ── Wizard Steps (Strict Flow: College > Branch > Passout Year > Section/Batch > Question Paper) ── */
const STEPS = [
  { id: 1, label: 'Target College', icon: <IconBuilding size={16} /> },
  { id: 2, label: 'Target Branch',  icon: <IconGraduation size={16} /> },
  { id: 3, label: 'Passout Year',   icon: <IconCalendar size={16} /> },
  { id: 4, label: 'Section & Batch',icon: <IconUsers size={16} /> },
  { id: 5, label: 'Question Paper', icon: <IconFileText size={16} /> },
  { id: 6, label: 'Review & Launch',icon: <IconRocket size={16} /> },
]

const STANDARD_BRANCHES = [
  { code: 'CSE', name: 'Computer Science & Engineering', icon: <IconCode size={18} color="#38BDF8" /> },
  { code: 'CSM', name: 'Artificial Intelligence & Machine Learning', icon: <IconCpu size={18} color="#A855F7" /> },
  { code: 'CSD', name: 'Data Science & Analytics', icon: <IconChart size={18} color="#10B981" /> },
  { code: 'CSBS', name: 'Computer Science & Business Systems', icon: <IconBuilding size={18} color="#6366F1" /> },
  { code: 'IT',  name: 'Information Technology', icon: <IconGlobe size={18} color="#06B6D4" /> },
  { code: 'AIDS', name: 'Artificial Intelligence & Data Science', icon: <IconCpu size={18} color="#EC4899" /> },
  { code: 'ECE', name: 'Electronics & Communication', icon: <IconRadio size={18} color="#F59E0B" /> },
  { code: 'EEE', name: 'Electrical & Electronics', icon: <IconFlash size={18} color="#EAB308" /> },
  { code: 'MECH', name: 'Mechanical Engineering', icon: <IconSliders size={18} color="#64748B" /> },
  { code: 'CIVIL', name: 'Civil Engineering', icon: <IconBuilding size={18} color="#D97706" /> },
  { code: 'CSIT', name: 'Computer Science & Info Tech', icon: <IconCode size={18} color="#0284C7" /> },
  { code: 'MCA', name: 'Master of Computer Applications', icon: <IconGraduation size={18} color="#8B5CF6" /> },
  { code: 'MBA', name: 'Master of Business Administration', icon: <IconChart size={18} color="#14B8A6" /> },
]

const STANDARD_SECTIONS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P']
const STANDARD_BATCHES = ['All Batches', 'Batch 1', 'Batch 2', 'Batch 3', 'Batch 4']

/* ── Step Indicator ───────────────────────────────── */
function WizardSteps({ current }: { current: number }) {
  return (
    <div
      className="wizard-steps"
      style={{
        marginBottom: 28,
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
        gap: 8,
      }}
    >
      {STEPS.map((step) => {
        const isDone = current > step.id
        const isCurrent = current === step.id
        return (
          <div
            key={step.id}
            className="wizard-step"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '9px 10px',
              borderRadius: 12,
              background: isCurrent
                ? 'rgba(43, 127, 255, 0.14)'
                : isDone
                ? 'rgba(16, 185, 129, 0.08)'
                : 'rgba(15, 23, 42, 0.45)',
              border: isCurrent
                ? '1px solid rgba(43, 127, 255, 0.55)'
                : isDone
                ? '1px solid rgba(16, 185, 129, 0.35)'
                : '1px solid rgba(148, 163, 184, 0.16)',
            }}
          >
            <motion.div
              className={`wizard-step-num ${isCurrent ? 'active' : isDone ? 'done' : ''}`}
              animate={isCurrent ? {
                boxShadow: ['0 0 0 0 rgba(43,127,255,0)', '0 0 0 6px rgba(43,127,255,0.22)', '0 0 0 0 rgba(43,127,255,0)'],
              } : {}}
              transition={{ repeat: Infinity, duration: 2 }}
              style={{
                width: 30, height: 30, borderRadius: '50%',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontFamily: 'var(--font-display, sans-serif)', fontSize: '0.8rem', fontWeight: 700,
                border: '2px solid',
                borderColor: isDone ? '#10B981' : isCurrent ? 'var(--color-primary, #2b7fff)' : 'var(--color-border, #334155)',
                background: isDone ? 'rgba(16,185,129,0.18)' : isCurrent ? 'var(--color-primary, #2b7fff)' : 'transparent',
                color: isDone ? '#10B981' : isCurrent ? '#fff' : 'var(--color-text-faint, #64748b)',
                flexShrink: 0,
              }}
            >
              {isDone ? <IconCheck size={13} color="#10B981" /> : step.icon}
            </motion.div>
            <div style={{ minWidth: 0 }}>
              <div style={{
                fontSize: '0.73rem', fontWeight: 700,
                color: current >= step.id ? '#f8fafc' : '#94a3b8',
                whiteSpace: 'nowrap',
              }}>
                {step.label}
              </div>
              <div style={{ fontSize: '0.67rem', color: isCurrent ? '#60A5FA' : isDone ? '#34D399' : '#64748b' }}>
                Step {step.id}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/* ── Step 1: Target College ───────────────────────── */
function Step1College({
  colleges,
  selectedCollegeId,
  onSelect,
}: {
  colleges: CollegeOption[]
  selectedCollegeId: string | number
  onSelect: (id: string | number) => void
}) {
  const [search, setSearch] = useState('')
  const filtered = colleges.filter(c =>
    c.college_name.toLowerCase().includes(search.toLowerCase()) ||
    c.college_code.toLowerCase().includes(search.toLowerCase())
  )

  return (
    <div>
      <div style={{ marginBottom: 18 }}>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
          Step 1: Select Target College
        </h3>
        <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.86rem', margin: 0 }}>
          This assessment will only be visible to verified students enrolled in the selected institution.
        </p>
      </div>

      <div style={{ marginBottom: 16 }}>
        <input
          type="text"
          placeholder="Search college by name or code..."
          className="form-input"
          value={search}
          onChange={e => setSearch(e.target.value)}
          style={{ width: '100%', padding: '10px 14px', borderRadius: 8 }}
        />
      </div>

      {colleges.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '48px 24px', background: 'rgba(30,41,59,0.3)', border: '1px dashed rgba(255,255,255,0.15)', borderRadius: 12 }}>
          <div style={{ display: 'inline-flex', padding: 14, borderRadius: '50%', background: 'rgba(56, 189, 248, 0.1)', marginBottom: 12 }}><IconBuilding size={36} color="#38BDF8" /></div>
          <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#f8fafc', marginBottom: 6 }}>No Colleges Found in Database</div>
          <p style={{ color: '#94a3b8', fontSize: '0.86rem', maxWidth: 440, margin: '0 auto 20px', lineHeight: 1.5 }}>
            The exam targeting wizard requires at least one registered institutional campus. No colleges have been created yet. Please create your college in the Colleges portal first.
          </p>
          <a
            href="/admin/colleges"
            style={{
              display: 'inline-block',
              padding: '10px 22px',
              borderRadius: 8,
              background: 'var(--color-primary, #2b7fff)',
              color: '#fff',
              textDecoration: 'none',
              fontWeight: 700,
              fontSize: '0.88rem',
            }}
          >
            Go to Colleges &amp; Institutions &rarr;
          </a>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 14 }}>
          {filtered.map(c => {
            const isSelected = String(c.id) === String(selectedCollegeId)
            return (
              <motion.div
                key={c.id}
                whileHover={{ scale: 1.01 }}
                whileTap={{ scale: 0.99 }}
                onClick={() => onSelect(c.id)}
                style={{
                  padding: '16px 20px',
                  borderRadius: 12,
                  cursor: 'pointer',
                  border: isSelected ? '2px solid var(--color-primary, #2b7fff)' : '1px solid var(--color-border, #334155)',
                  background: isSelected ? 'rgba(43,127,255,0.12)' : 'rgba(30,41,59,0.4)',
                  boxShadow: isSelected ? '0 0 20px rgba(43,127,255,0.2)' : 'none',
                  transition: 'all 0.2s ease',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                  <span style={{
                    fontSize: '0.74rem', fontWeight: 800, padding: '2px 8px', borderRadius: 4,
                    background: isSelected ? 'var(--color-primary, #2b7fff)' : 'rgba(255,255,255,0.08)',
                    color: isSelected ? '#fff' : 'var(--color-text-muted, #94a3b8)',
                    fontFamily: 'monospace'
                  }}>
                    {c.college_code}
                  </span>
                  {isSelected && <span style={{ color: '#10B981', fontWeight: 800, fontSize: '0.85rem' }}>Selected</span>}
                </div>
                <div style={{ fontSize: '0.98rem', fontWeight: 700, color: '#f8fafc', marginBottom: 4 }}>
                  {c.college_name}
                </div>
                {c.city && (
                  <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint, #64748b)' }}>
                    {c.city}
                  </div>
                )}
              </motion.div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/* ── Step 2: Target Course & Branch ───────────────── */
function Step2Branch({
  selectedBranch,
  onSelect,
}: {
  selectedBranch: string
  onSelect: (branch: string) => void
}) {
  const [selectedCourse, setSelectedCourse] = useState<string>(() => inferCourseFromBranch(selectedBranch))
  const [customBranch, setCustomBranch] = useState('')
  const allowedCodes = new Set(getBranchesForCourse(selectedCourse).map(b => b.code.toUpperCase()))
  const visibleBranches = selectedCourse === 'ALL'
    ? STANDARD_BRANCHES
    : [
        ...STANDARD_BRANCHES.filter(b => allowedCodes.has(b.code.toUpperCase())),
        ...getBranchesForCourse(selectedCourse)
          .filter(cat => !STANDARD_BRANCHES.some(sb => sb.code.toUpperCase() === cat.code.toUpperCase()))
          .map(cat => ({ code: cat.code, name: cat.label, icon: <IconGraduation size={18} color="#EAA812" /> })),
      ]

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
          Step 2: Select Course &amp; Academic Branch
        </h3>
        <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.86rem', margin: 0 }}>
          Choose the degree program (Course) and branch. Only enrolled students in this branch can discover or access this assessment.
        </p>
      </div>

      {/* Course / Program Selector */}
      <div style={{ marginBottom: 18 }}>
        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#FDE68A', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>
          Course / Degree Program
        </label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            onClick={() => setSelectedCourse('ALL')}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: selectedCourse === 'ALL' ? '1.5px solid #EAA812' : '1px solid var(--color-border, #334155)',
              background: selectedCourse === 'ALL' ? 'rgba(234, 168, 18, 0.16)' : 'rgba(30,41,59,0.4)',
              color: selectedCourse === 'ALL' ? '#FDE68A' : '#cbd5e1',
              fontSize: '0.8rem',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            All Courses
          </button>
          {COURSE_OPTIONS.map(c => {
            const active = selectedCourse === c.value
            return (
              <button
                key={c.value}
                type="button"
                onClick={() => {
                  setSelectedCourse(c.value)
                  const matching = getBranchesForCourse(c.value)
                  if (matching.length > 0 && !matching.some(b => b.code.toUpperCase() === selectedBranch.toUpperCase())) {
                    onSelect(matching[0].code)
                  }
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: active ? '1.5px solid #EAA812' : '1px solid var(--color-border, #334155)',
                  background: active ? '#002147' : 'rgba(30,41,59,0.4)',
                  color: active ? '#FFFFFF' : '#cbd5e1',
                  fontSize: '0.8rem',
                  fontWeight: active ? 800 : 600,
                  cursor: 'pointer',
                }}
              >
                {c.label}
              </button>
            )
          })}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 14, marginBottom: 20 }}>
        {visibleBranches.map(b => {
          const isSelected = selectedBranch.toUpperCase() === b.code.toUpperCase()
          return (
            <motion.div
              key={b.code}
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.99 }}
              onClick={() => onSelect(b.code)}
              style={{
                padding: '16px 18px',
                borderRadius: 12,
                cursor: 'pointer',
                border: isSelected ? '2px solid var(--color-primary, #2b7fff)' : '1px solid var(--color-border, #334155)',
                background: isSelected ? 'rgba(43,127,255,0.12)' : 'rgba(30,41,59,0.4)',
                boxShadow: isSelected ? '0 0 16px rgba(43,127,255,0.2)' : 'none',
                transition: 'all 0.2s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                <span style={{ fontSize: '1.4rem' }}>{b.icon}</span>
                <span style={{
                  fontFamily: 'monospace', fontSize: '1.1rem', fontWeight: 800,
                  color: isSelected ? 'var(--color-primary, #2b7fff)' : '#f8fafc'
                }}>
                  {b.code}
                </span>
                {isSelected && <span style={{ marginLeft: 'auto', color: '#10B981', display: 'inline-flex' }}><IconCheck size={16} color="#10B981" /></span>}
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted, #94a3b8)', lineHeight: 1.4 }}>
                {b.name}
              </div>
            </motion.div>
          )
        })}
      </div>

      {/* Custom Branch Input */}
      <div style={{ padding: '14px 18px', background: 'rgba(15,23,42,0.6)', border: '1px dashed var(--color-border, #334155)', borderRadius: 10 }}>
        <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: '#f8fafc', marginBottom: 6 }}>
          Or Enter Custom Branch Code:
        </label>
        <div style={{ display: 'flex', gap: 10 }}>
          <input
            type="text"
            placeholder="e.g. AIDS, CSIT, ROBOTICS"
            className="form-input"
            value={customBranch}
            onChange={e => setCustomBranch(e.target.value.toUpperCase())}
            style={{ textTransform: 'uppercase', fontFamily: 'monospace', maxWidth: 260 }}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              if (customBranch.trim()) onSelect(customBranch.trim())
            }}
          >
            Apply Custom Branch
          </button>
        </div>
      </div>
    </div>
  )
}

/* ── Step 3: Passout Year & Dynamic Study Year Preview ─ */
function Step3PassoutYear({
  passoutYear,
  onSelect,
}: {
  passoutYear: number
  onSelect: (year: number) => void
}) {
  const currentCalYear = new Date().getFullYear()
  const currentMonth = new Date().getMonth()
  const active4thYearPassout = currentMonth >= 6 ? currentCalYear + 1 : currentCalYear
  // Dynamic cohorts: Previous-to-Previous, Previous Year, 4th–1st Year, Pre-Junior, and Next Batch
  const candidateYears = [
    active4thYearPassout - 2,
    active4thYearPassout - 1,
    active4thYearPassout,
    active4thYearPassout + 1,
    active4thYearPassout + 2,
    active4thYearPassout + 3,
    active4thYearPassout + 4,
    active4thYearPassout + 5,
  ]
  const derived = deriveStudyYearClient(passoutYear)

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
          Step 3: Passout Year &amp; Dynamic Study Year
        </h3>
        <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.86rem', margin: 0 }}>
          The study year is derived automatically from passout_year and the current date. Nothing is stored hard-coded.
        </p>
      </div>

      {/* Year Selection Buttons */}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 24 }}>
        {candidateYears.map(yr => {
          const isSelected = yr === passoutYear
          const yrDerived = deriveStudyYearClient(yr)
          return (
            <motion.div
              key={yr}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => onSelect(yr)}
              style={{
                flex: '1 1 140px',
                padding: '16px 14px',
                borderRadius: 12,
                cursor: 'pointer',
                textAlign: 'center',
                border: isSelected ? '2px solid #10B981' : '1px solid var(--color-border, #334155)',
                background: isSelected ? 'rgba(16,185,129,0.12)' : 'rgba(30,41,59,0.4)',
                boxShadow: isSelected ? '0 0 20px rgba(16,185,129,0.2)' : 'none',
                transition: 'all 0.2s ease',
              }}
            >
              <div style={{ fontSize: '1.6rem', fontWeight: 900, fontFamily: 'monospace', color: isSelected ? '#10B981' : '#f8fafc' }}>
                {yr}
              </div>
              <div style={{ fontSize: '0.74rem', color: isSelected ? '#10B981' : 'var(--color-text-muted, #94a3b8)', fontWeight: 600, marginTop: 4 }}>
                {yrDerived.label}
              </div>
            </motion.div>
          )
        })}
      </div>

      {/* Live Academic Calculation Badge */}
      <div style={{
        padding: '20px 24px',
        background: 'linear-gradient(135deg, rgba(16,185,129,0.08) 0%, rgba(15,23,42,0.85) 100%)',
        border: '1px solid rgba(16,185,129,0.3)',
        borderRadius: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <IconFlash size={20} color="#F59E0B" />
          <span style={{ fontSize: '0.82rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#10B981' }}>
            Automated Academic Year Derivation Engine
          </span>
        </div>
        <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#f8fafc', marginBottom: 6 }}>
          Passout {passoutYear} → <span style={{ color: '#10B981' }}>{derived.label}</span> in Academic Session {derived.academicYearStr}
        </div>
        <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted, #94a3b8)', margin: 0, lineHeight: 1.5 }}>
          Formula: <code>4 - (passout_year - academic_end_year)</code>. Because collegiate academic calendars run July to June, passout {passoutYear} maps directly to Year {derived.studyYear} in session {derived.academicYearStr}.
          This ensures zero hardcoded year tables and perpetual freshness across calendar transitions.
        </p>
      </div>
    </div>
  )
}

/* ── Step 4: Section & Batch Targeting ────────────── */
function Step4SectionBatch({
  availableSections,
  selectedSections,
  selectedBatch,
  onToggleSection,
  onSelectAllSections,
  onSelectBatch,
}: {
  availableSections: string[]
  selectedSections: string[]
  selectedBatch: string
  onToggleSection: (sec: string) => void
  onSelectAllSections: () => void
  onSelectBatch: (batch: string) => void
}) {
  const sectionChoices = availableSections.length > 0 ? availableSections : STANDARD_SECTIONS
  const isAllSelected = sectionChoices.every(s => selectedSections.includes(s))
  const standardGroup = sectionChoices.filter(s => /^[A-Z]$/i.test(s.trim()))
  const customOrBranchGroup = sectionChoices.filter(s => !/^[A-Z]$/i.test(s.trim()))

  const renderSectionButton = (sec: string) => {
    const isSelected = selectedSections.includes(sec)
    return (
      <motion.button
        key={sec}
        type="button"
        whileHover={{ scale: 1.03 }}
        whileTap={{ scale: 0.97 }}
        onClick={() => onToggleSection(sec)}
        style={{
          height: 58,
          padding: '0 12px',
          borderRadius: 12,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          border: isSelected ? '2px solid #38BDF8' : '1px solid var(--color-border, #334155)',
          background: isSelected ? 'rgba(43,127,255,0.22)' : 'rgba(15,23,42,0.55)',
          color: isSelected ? '#F8FAFC' : '#CBD5E1',
          fontWeight: 800,
          fontSize: sec.length > 3 ? '0.86rem' : '1.05rem',
          cursor: 'pointer',
          boxShadow: isSelected ? '0 0 16px rgba(56,189,248,0.22)' : 'none',
          transition: 'all 0.2s ease',
        }}
      >
        <span>{sec}</span>
        <span style={{ fontSize: '0.62rem', fontWeight: 600, color: isSelected ? '#7DD3FC' : '#64748B' }}>
          Section
        </span>
      </motion.button>
    )
  }

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
          Step 4: College Section &amp; Batch Eligibility
        </h3>
        <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.86rem', margin: 0 }}>
          Target specific college sections or batches. Students outside this target will receive an HTTP 404 Not Found response and cannot tell this exam exists.
        </p>
      </div>

      {/* Section Selection */}
      <div style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <label style={{ fontSize: '0.9rem', fontWeight: 700, color: '#f8fafc' }}>
            Target College Sections *
          </label>
          <button
            type="button"
            onClick={onSelectAllSections}
            style={{
              background: 'none', border: 'none', color: '#38BDF8',
              fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer'
            }}
          >
            {isAllSelected ? 'Deselect All' : 'Select All Sections'}
          </button>
        </div>

        {standardGroup.length > 0 && (
          <div style={{ marginBottom: customOrBranchGroup.length > 0 ? 16 : 0 }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#64748B', marginBottom: 8 }}>
              Standard Sections
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 10 }}>
              {standardGroup.map(renderSectionButton)}
            </div>
          </div>
        )}

        {customOrBranchGroup.length > 0 && (
          <div>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#64748B', marginBottom: 8 }}>
              Branch / Campus Sections
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 10 }}>
              {customOrBranchGroup.map(renderSectionButton)}
            </div>
          </div>
        )}
      </div>

      {/* Batch Selection */}
      <div style={{ marginBottom: 24 }}>
        <label style={{ display: 'block', fontSize: '0.9rem', fontWeight: 700, color: '#f8fafc', marginBottom: 10 }}>
          Target Batch (Optional Filter)
        </label>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {STANDARD_BATCHES.map(b => {
            const isSelected = selectedBatch === b || (b === 'All Batches' && !selectedBatch)
            return (
              <button
                key={b}
                type="button"
                onClick={() => onSelectBatch(b === 'All Batches' ? '' : b)}
                style={{
                  padding: '8px 16px', borderRadius: 8,
                  border: isSelected ? '1px solid #10B981' : '1px solid var(--color-border, #334155)',
                  background: isSelected ? 'rgba(16,185,129,0.15)' : 'rgba(30,41,59,0.3)',
                  color: isSelected ? '#10B981' : 'var(--color-text-muted, #94a3b8)',
                  fontSize: '0.84rem', fontWeight: 700, cursor: 'pointer',
                  transition: 'all 0.2s ease',
                }}
              >
                {isSelected && <IconCheck size={12} color="#38BDF8" style={{ marginRight: 4 }} />}{b}
              </button>
            )
          })}
        </div>
      </div>

      {/* Security Privacy Callout */}
      <div style={{
        padding: '14px 18px',
        background: 'rgba(239,68,68,0.06)',
        border: '1px solid rgba(239,68,68,0.25)',
        borderRadius: 10,
        fontSize: '0.82rem',
        color: '#f8fafc',
        lineHeight: 1.5,
      }}>
        <IconShield size={16} color="#38BDF8" style={{ marginRight: 6 }} /><strong>Zero-Leakage Secrecy Rule:</strong> Students outside Sections [{selectedSections.join(', ')}] will see an empty state (<em>"No exam available"</em>). Any attempt to probe this exam code directly via REST or Socket will return an indistinguishable <strong>HTTP 404 Not Found</strong>.
      </div>
    </div>
  )
}

/* ── Step 5: Question Paper, Details & Allocation ─── */
function Step5QuestionPaper({
  form,
  setForm,
  questions,
  setQuestions,
  staffList,
  colleges,
}: {
  form: ExamMeta
  setForm: React.Dispatch<React.SetStateAction<ExamMeta>>
  questions: ParsedQuestion[]
  setQuestions: React.Dispatch<React.SetStateAction<ParsedQuestion[]>>
  staffList: StaffOption[]
  colleges: CollegeOption[]
}) {
  const [dragging, setDragging] = useState(false)
  const [uploadMode, setUploadMode] = useState<'replace' | 'append'>('replace')
  const [previewFilter, setPreviewFilter] = useState<'all' | 'flagged'>('all')
  const [parsingFile, setParsingFile] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [savedPapers, setSavedPapers] = useState<Array<{ id: string; title: string; total_questions: number; total_marks: number; department?: string }>>([])
  const [selectedPaperId, setSelectedPaperId] = useState('')
  const [showManualBuilder, setShowManualBuilder] = useState(false)

  useEffect(() => {
    const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || ''
    axios.get(`${API_BASE_URL}/api/admin/question-papers?archived=active`, {
      withCredentials: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }).then((res) => {
      if (Array.isArray(res.data?.papers)) setSavedPapers(res.data.papers)
    }).catch(() => {})
    const preselectedPaperId = new URLSearchParams(window.location.search).get('paperId')
    if (preselectedPaperId) {
      void handleLoadSavedPaper(preselectedPaperId)
    }
  }, [])

  const handleLoadSavedPaper = async (paperId: string) => {
    setSelectedPaperId(paperId)
    if (!paperId) return
    const token = localStorage.getItem('admin_token') || localStorage.getItem('faculty_token') || ''
    try {
      const res = await axios.get(`${API_BASE_URL}/api/admin/question-papers/${paperId}`, {
        withCredentials: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      const items = res.data?.items || []
      const paper = res.data?.paper
      if (items.length > 0) {
        setQuestions(items.map((it: any) => ({
          question_text: it.question_text,
          option_a: it.option_a || '',
          option_b: it.option_b || '',
          option_c: it.option_c || '',
          option_d: it.option_d || '',
          correct_answer: it.correct_answer || 'A',
          marks: Number(it.marks || 1),
          difficulty: it.difficulty || 'Medium',
          topic: it.topic || 'General',
          section: it.section || 'General',
          question_type: it.question_type || 'mcq',
          diagram_url: it.diagram_url || '',
          pinned_options: Array.isArray(it.pinned_options) ? it.pinned_options : [],
          explanation: it.explanation || '',
          word_limit_min: it.word_limit_min,
          word_limit_max: it.word_limit_max,
          starter_code: it.starter_code || '',
          test_cases: it.test_cases || [],
          valid: true,
          errors: [],
        })))
        if (paper) {
          setForm(p => ({
            ...p,
            duration_minutes: Number(paper.duration_minutes || p.duration_minutes),
            total_marks: Number(paper.total_marks || p.total_marks),
            section_meta: Array.isArray(paper.section_meta) && paper.section_meta.length > 0 ? paper.section_meta : p.section_meta,
          }))
        }
      }
    } catch { }
  }
  const [newSecName, setNewSecName] = useState('')
  const [newSecType, setNewSecType] = useState<'mcq' | 'coding' | 'hybrid' | 'aptitude' | 'essay'>('mcq')
  const [newSecMarks, setNewSecMarks] = useState(20)
  const [newSecInstr, setNewSecInstr] = useState('')
  const [manualQ, setManualQ] = useState({
    section: form.section_meta?.[0]?.name || 'Section 1 · Technical MCQ',
    question_type: 'mcq' as 'mcq' | 'coding' | 'aptitude' | 'essay',
    question_text: '',
    option_a: '',
    option_b: '',
    option_c: '',
    option_d: '',
    correct_answer: 'A',
    marks: 2,
    difficulty: 'Medium',
    topic: form.subject || 'DSA',
    starter_code: '',
    sample_input: '',
    sample_output: '',
    pinned_options: [] as string[],
    word_limit_min: 150,
    word_limit_max: 200,
  })
  const fileRef = useRef<HTMLInputElement>(null)

  const selectedCollege = colleges.find(c => String(c.id) === String(form.college_id))
  const collegeCode = (selectedCollege?.college_code || form.branch || 'CAMPUS').toUpperCase().replace(/[^A-Z0-9]/g, '')

  const generateRandomCode = () => {
    const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
    let rand = ''
    for (let i = 0; i < 6; i++) {
      rand += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    setForm(prev => ({ ...prev, code: `GR-${collegeCode}-${rand}` }))
  }

  useEffect(() => {
    if (!form.code) {
      generateRandomCode()
    }
  }, [form.college_id])

  const downloadInfosysExcelTemplate = () => {
    const rows = INFOSYS_ALL_QUESTIONS.map((item) => ({
      Section: item.section,
      Topic: item.topic,
      'Question Type': item.question_type,
      Question: item.question_text,
      'Option A': item.option_a,
      'Option B': item.option_b,
      'Option C': item.option_c,
      'Option D': item.option_d,
      'Correct Answer': item.correct_answer,
      Marks: item.marks,
      Difficulty: item.difficulty,
      Explanation: item.explanation || '',
      Diagram_URL: item.diagram_url || '',
      Starter_Code: item.starter_code || '',
      Test_Cases: item.test_cases ? JSON.stringify(item.test_cases) : '',
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Infosys_Paper_Bank')
    XLSX.writeFile(wb, 'infosys_pattern_exam_template.xlsx')
  }

  const loadInfosysPreset = (includeCoding: boolean) => {
    const chosenSections = includeCoding
      ? [...INFOSYS_SECTIONS, INFOSYS_CODING_SECTION]
      : INFOSYS_SECTIONS
    // Load section timer structure ONLY — never inject built-in demo/sample questions (upload your own XLSX/DOCX/PDF paper).
    const totalDur = chosenSections.reduce((acc, s) => acc + (Number(s.duration_minutes) || 0), 0) || (includeCoding ? 150 : 120)
    const totalMarksCalc = chosenSections.reduce((acc, s) => acc + (s.type === 'essay' ? 0 : (Number(s.marks) || 0)), 0)
    setForm((p) => ({
      ...p,
      duration_minutes: totalDur,
      total_marks: totalMarksCalc,
      passing_marks: Math.round(totalMarksCalc * 0.4),
      instructions:
        'Section-wise assessment with per-section server timers. Upload your Excel, Word (.docx), or PDF paper to populate questions.' +
        (includeCoding ? ' Includes optional Coding Assessment section.' : ''),
      section_meta: chosenSections.map((s) => ({
        name: s.name,
        type: s.type,
        marks: s.marks,
        duration_minutes: s.duration_minutes,
        instructions: s.instructions,
      })),
    }))
  }

  const downloadSampleTemplate = () => {
    downloadInfosysExcelTemplate()
  }

  const parseCSVText = (text: string): ParsedQuestion[] => {
    const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0)
    if (lines.length < 2) return []
    const parsed: ParsedQuestion[] = []
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      const parts = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(p => p.replace(/^"|"$/g, '').trim())
      if (parts.length >= 2) {
        const [qText, qType, optionsRaw = '', correctIdx = '0', marks = '2'] = parts
        const opts = optionsRaw.split('|').map(o => o.trim())
        const cIdx = parseInt(correctIdx, 10) || 0
        const correctLetter = ['A', 'B', 'C', 'D'][cIdx] || 'A'
        parsed.push({
          question_text: qText,
          option_a: opts[0] || 'Option A',
          option_b: opts[1] || 'Option B',
          option_c: opts[2] || 'Option C',
          option_d: opts[3] || 'Option D',
          correct_answer: correctLetter,
          marks: Number(marks) || 2,
          difficulty: 'Medium',
          topic: form.subject || 'Engineering',
          section: form.section_meta?.[0]?.name || form.subject || 'Section 1 · Technical MCQ',
          question_type: qType === 'code' || qType === 'coding' ? 'coding' : 'mcq',
        })
      }
    }
    return parsed
  }

  const handleFileUpload = async (file: File) => {
    setUploadError('')
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv') || lower.endsWith('.docx') || lower.endsWith('.pdf')) {
      setParsingFile(true)
      try {
        const res = await validateAndPreviewQuestions(file, form.code)
        if (res.data?.success && Array.isArray(res.data.preview)) {
          const mapped: ParsedQuestion[] = res.data.preview.map((row: any) => {
            const rawDiff = String(row.difficulty || 'Medium').trim().toLowerCase();
            const canonicalDiff = rawDiff === 'easy' ? 'Easy' : rawDiff === 'hard' ? 'Hard' : 'Medium';
            const rawType = String(row.type || 'mcq').trim().toLowerCase();
            const canonicalType =
              rawType === 'coding' || rawType === 'code'
                ? 'coding'
                : rawType === 'essay' || rawType === 'writing' || rawType === 'english_writing'
                ? 'essay'
                : rawType === 'pseudocode'
                ? 'pseudocode'
                : rawType === 'aptitude'
                ? 'aptitude'
                : rawType === 'diagram'
                ? 'diagram'
                : 'mcq';
            const canonicalCorrect = String(row.correct_answer || '').trim().toUpperCase();
            const isChoiceType = canonicalType !== 'coding' && canonicalType !== 'essay';
            const extraChoiceErrors: string[] = [];
            if (isChoiceType && !['A', 'B', 'C', 'D'].includes(canonicalCorrect)) {
              extraChoiceErrors.push(`Correct Answer must be A, B, C, or D (got "${row.correct_answer || 'empty'}")`);
            }
            const combinedErrors = Array.from(new Set([...(Array.isArray(row.errors) ? row.errors : []), ...extraChoiceErrors]));
            return {
              question_text: row.question || '',
              option_a: row.option_a || '',
              option_b: row.option_b || '',
              option_c: row.option_c || '',
              option_d: row.option_d || '',
              correct_answer: canonicalCorrect || 'A',
              marks: canonicalType === 'essay' ? 0 : Number(row.marks || 1),
              difficulty: canonicalDiff,
              topic: row.topic || form.subject || 'General',
              section: row.section || row.module_name || row.topic || form.section_meta?.[0]?.name || 'General',
              question_type: canonicalType,
              word_limit_min: row.word_limit_min,
              word_limit_max: row.word_limit_max,
              explanation: row.explanation || undefined,
              starter_code: row.starter_code || undefined,
              diagram_url: row.diagram_url || undefined,
              test_cases: row.test_cases || undefined,
              row_number: row.row_number,
              valid: row.valid !== false && combinedErrors.length === 0,
              duplicate: row.duplicate,
              errors: combinedErrors,
            };
          })
          const inferSecMins = (secLabel: string, qCount: number): number => {
            const lowerSec = secLabel.toLowerCase();
            if (lowerSec.includes('reasoning')) return 25;
            if (lowerSec.includes('technical')) return 35;
            if (lowerSec.includes('verbal')) return 20;
            if (lowerSec.includes('pseudocode')) return 10;
            if (lowerSec.includes('numerical') || lowerSec.includes('puzzle')) return 10;
            if (lowerSec.includes('grammar')) return 10;
            if (lowerSec.includes('essay') || lowerSec.includes('writing')) return 10;
            if (lowerSec.includes('coding')) return 30;
            return Math.max(5, qCount || 10);
          };

          if (Array.isArray(res.data.section_durations) && res.data.section_durations.length > 0) {
            setForm((p) => {
              const map = new Map<string, ExamSectionMeta>()
              // In 'replace' mode (default), rebuild sections strictly from the uploaded sheet (zero duplicates)
              if (uploadMode === 'append') {
                (p.section_meta || []).forEach((m) => map.set(m.name.toLowerCase(), { ...m }))
              }
              let totalDur = 0
              for (const sd of res.data.section_durations) {
                const key = String(sd.section || '').toLowerCase()
                if (!key) continue
                const prev = map.get(key)
                const secDur = sd.duration_minutes ? Number(sd.duration_minutes) : inferSecMins(String(sd.section || ''), Number(sd.question_count || 10))
                const secQTimer = (sd.question_timer_seconds || sd.avg_question_seconds) ? Number(sd.question_timer_seconds || sd.avg_question_seconds) : undefined
                if (!prev) {
                  map.set(key, {
                    name: sd.section,
                    type: key.includes('coding') ? 'coding' : key.includes('writing') || key.includes('essay') ? 'essay' : 'mcq',
                    marks: Number(sd.total_marks ?? (key.includes('writing') || key.includes('essay') ? 0 : 10)),
                    duration_minutes: secDur,
                    ...(secQTimer ? { question_timer_seconds: secQTimer } : {}),
                    instructions: `${sd.section} (${sd.question_count} questions)`,
                  })
                  totalDur += secDur
                } else {
                  if (secDur) prev.duration_minutes = secDur
                  if (secQTimer) prev.question_timer_seconds = secQTimer
                }
              }
              const nextQuestions = uploadMode === 'replace' ? mapped : [...questions, ...mapped]
              const validNext = nextQuestions.filter((q) => q.valid !== false)
              const calcTotalMarks = validNext.reduce((sum, q) => sum + (q.question_type === 'essay' ? 0 : Number(q.marks || 0)), 0)
              return {
                ...p,
                section_meta: Array.from(map.values()),
                ...(uploadMode === 'replace' && totalDur > 0 ? { duration_minutes: totalDur } : {}),
                ...(calcTotalMarks > 0 ? { total_marks: calcTotalMarks, passing_marks: Math.round(calcTotalMarks * 0.4) } : {}),
              }
            })
          } else if (uploadMode === 'replace') {
            const calcTotalMarks = mapped.filter((q) => q.valid !== false).reduce((sum, q) => sum + (q.question_type === 'essay' ? 0 : Number(q.marks || 0)), 0)
            if (calcTotalMarks > 0) {
              setForm((p) => ({ ...p, total_marks: calcTotalMarks, passing_marks: Math.round(calcTotalMarks * 0.4) }))
            }
          }
          setQuestions(prev => uploadMode === 'replace' ? mapped : [...prev, ...mapped])
          return
        }
      } catch (err: any) {
        if (!file.name.endsWith('.csv')) {
          setUploadError(err?.response?.data?.error || err?.message || 'Failed to parse Excel file.')
          return
        }
      } finally {
        setParsingFile(false)
      }
    }

    const reader = new FileReader()
    reader.onload = e => {
      const text = e.target?.result as string
      if (text) {
        const parsed = parseCSVText(text)
        if (parsed.length > 0) {
          const normalized = parsed.map((q, idx) => ({ ...q, row_number: idx + 2, valid: true, errors: [] }))
          setQuestions(prev => uploadMode === 'replace' ? normalized : [...prev, ...normalized])
          const calcMarks = (uploadMode === 'replace' ? normalized : [...questions, ...normalized])
            .reduce((sum, q) => sum + (q.question_type === 'essay' ? 0 : Number(q.marks || 0)), 0)
          if (calcMarks > 0) {
            setForm(p => ({ ...p, total_marks: calcMarks, passing_marks: Math.round(calcMarks * 0.4) }))
          }
        }
      }
    }
    reader.readAsText(file)
  }

  const facultyStaff = staffList.filter(s => s.role === 'faculty' || s.role === 'super_admin' || s.role === 'admin')
  const inspectorStaff = staffList.filter(s => s.role === 'inspector' || s.role === 'super_admin' || s.role === 'admin')

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
          Step 5: Question Paper &amp; Staff Allocation
        </h3>
        <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.86rem', margin: 0 }}>
          Configure assessment parameters, allocate question paper to section faculty, assign an inspector, and prepare questions.
        </p>
      </div>

      {/* Exam Identity Meta Glass Card (Symmetrical 2×2 — Zero Orphan Wrapping) */}
      <div className="lw-glass" style={{ padding: '20px 22px', borderRadius: 18, marginBottom: 18, borderTop: '2px solid rgba(255, 180, 0, 0.55)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <h4 style={{ fontSize: '0.96rem', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>
            Exam Details &amp; Timing
          </h4>
          <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#FFB400', padding: '2px 10px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', border: '1px solid rgba(255,180,0,0.32)' }}>
            Logo-Glass Studio
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">Exam Title *</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. LogicWhileLiRE Section A Engineering Qualifier"
              value={form.exam_name}
              onChange={e => setForm(p => ({ ...p, exam_name: e.target.value }))}
              required
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="form-label" style={{ margin: 0 }}>Exam Code *</label>
              <button
                type="button"
                onClick={generateRandomCode}
                style={{ background: 'none', border: 'none', color: '#FFB400', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer' }}
              >
                Auto Generate
              </button>
            </div>
            <input
              type="text"
              className="form-input"
              value={form.code}
              onChange={e => setForm(p => ({ ...p, code: e.target.value.toUpperCase() }))}
              placeholder="e.g. GR-CRT-2026"
              style={{ fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.08em' }}
              required
            />
          </div>

          <div>
            <label className="form-label">Subject / Domain</label>
            <input
              type="text"
              className="form-input"
              value={form.subject}
              onChange={e => setForm(p => ({ ...p, subject: e.target.value }))}
              placeholder="e.g. Data Structures & Algorithms"
            />
          </div>

          <div>
            <label className="form-label">Duration Type</label>
            <select
              className="form-input"
              value={form.duration_type || 'section_timers'}
              onChange={(e) => {
                const nextType = e.target.value as 'section_timers' | 'overall_timer';
                setForm((p) => {
                  if (nextType === 'section_timers' && (p.section_meta || []).length > 0) {
                    const secSum = (p.section_meta || []).reduce((acc, s) => acc + Math.max(1, Number(s.duration_minutes || 10)), 0);
                    return { ...p, duration_type: nextType, duration_minutes: secSum };
                  }
                  return { ...p, duration_type: nextType };
                });
              }}
            >
              <option value="section_timers">Section-Wise Timers (Auto-Advance)</option>
              <option value="overall_timer">Overall Duration (Single Exam Timer)</option>
            </select>
          </div>

          <div>
            <label className="form-label">Total Duration (Minutes)</label>
            <input
              type="number"
              className="form-input"
              value={form.duration_minutes}
              onChange={e => {
                const nextTotal = Math.max(1, Number(e.target.value) || 1);
                setForm(p => {
                  const secs = p.section_meta || [];
                  if ((p.duration_type || 'section_timers') === 'section_timers' && secs.length === 1) {
                    return {
                      ...p,
                      duration_minutes: nextTotal,
                      section_meta: [{ ...secs[0], duration_minutes: nextTotal }],
                    };
                  }
                  if ((p.duration_type || 'section_timers') === 'section_timers' && secs.length > 1) {
                    const prevSum = secs.reduce((acc, s) => acc + Math.max(1, Number(s.duration_minutes || 10)), 0) || secs.length * 10;
                    const scaled = secs.map((s, idx) => {
                      const ratio = Math.max(1, Number(s.duration_minutes || 10)) / prevSum;
                      const m = Math.max(1, Math.round(nextTotal * ratio));
                      return idx === secs.length - 1 ? { ...s, duration_minutes: m } : { ...s, duration_minutes: m };
                    });
                    const scaledSum = scaled.reduce((acc, s) => acc + s.duration_minutes, 0);
                    if (scaled.length > 0 && scaledSum !== nextTotal) {
                      const diff = nextTotal - scaledSum;
                      scaled[0] = { ...scaled[0], duration_minutes: Math.max(1, scaled[0].duration_minutes + diff) };
                    }
                    return { ...p, duration_minutes: nextTotal, section_meta: scaled };
                  }
                  return { ...p, duration_minutes: nextTotal };
                });
              }}
              min={1}
              max={360}
            />
            <div style={{ fontSize: '0.68rem', color: '#94A3B8', marginTop: 4 }}>
              {(form.duration_type || 'section_timers') === 'overall_timer'
                ? 'Overall mode: This total duration governs the entire exam clock.'
                : 'Section mode: Syncs cleanly with section timings below.'}
            </div>
          </div>

          <div>
            <label className="form-label">Schedule Start Time (Past / Immediate Allowed)</label>
            <input
              type="datetime-local"
              className="form-input"
              value={form.start_time}
              onChange={(e) => setForm((p) => ({ ...p, start_time: e.target.value }))}
            />
          </div>

          <div>
            <label className="form-label">Window Closes (End Time)</label>
            <input
              type="datetime-local"
              className="form-input"
              value={form.end_time}
              onChange={(e) => setForm((p) => ({ ...p, end_time: e.target.value }))}
            />
          </div>

          <div>
            <label className="form-label">Total / Passing Marks</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <input
                type="number"
                className="form-input"
                value={form.total_marks}
                onChange={e => setForm(p => ({ ...p, total_marks: Number(e.target.value) }))}
                placeholder="Total"
              />
              <input
                type="number"
                className="form-input"
                value={form.passing_marks}
                onChange={e => setForm(p => ({ ...p, passing_marks: Number(e.target.value) }))}
                placeholder="Pass"
              />
            </div>
          </div>

          <div style={{ gridColumn: '1 / -1', padding: '10px 12px', borderRadius: 10, background: 'rgba(56,189,248,0.1)', border: '1px solid rgba(56,189,248,0.28)', fontSize: '0.78rem', color: '#BAE6FD' }}>
            <strong>Scheduling &amp; Live Control:</strong> Leave Start Time empty (or set it in the past) to open the waiting lobby immediately — the live exam starts and stops only when an Administrator or Inspector clicks Start / Stop.
          </div>
        </div>
      </div>

      {/* Staff Allocation Frosted Glass Card */}
      <div className="lw-glass" style={{
        padding: '20px 22px',
        borderRadius: 18,
        marginBottom: 18,
        borderTop: '2px solid rgba(255, 122, 0, 0.5)',
      }}>
        <h4 style={{ fontSize: '0.96rem', fontWeight: 700, margin: '0 0 12px 0', color: 'var(--color-text)' }}>
          Role &amp; Permission Allocation (RBAC Scoped)
        </h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
          <div>
            <label className="form-label">Allocate Question Paper to Faculty Member</label>
            <select
              className="form-input"
              value={form.assigned_faculty_id}
              onChange={e => setForm(p => ({ ...p, assigned_faculty_id: e.target.value }))}
            >
              <option value="">Unassigned (Admin Managed)</option>
              {facultyStaff.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.email}) {s.department ? `· ${s.department}` : ''}
                </option>
              ))}
            </select>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-faint, #64748b)', marginTop: 4 }}>
              Faculty member can only view and manage papers allocated to their section.
            </div>
          </div>

          <div>
            <label className="form-label">Assign Exam Inspector</label>
            <select
              className="form-input"
              value={form.assigned_inspector_id}
              onChange={e => setForm(p => ({ ...p, assigned_inspector_id: e.target.value }))}
            >
              <option value="">Unassigned (Super Admin)</option>
              {inspectorStaff.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.email})
                </option>
              ))}
            </select>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-faint, #64748b)', marginTop: 4 }}>
              Inspector will land straight on the live leaderboard with start/stop controls for this exam.
            </div>
          </div>
        </div>
      </div>

      {/* Exam Sections Blueprint Frosted Glass Card */}
      <div className="lw-glass" style={{
        padding: '20px 22px',
        borderRadius: 18,
        marginBottom: 18,
        borderTop: '2px solid rgba(59, 130, 246, 0.55)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h4 style={{ fontSize: '0.96rem', fontWeight: 800, margin: 0, color: '#f8fafc' }}>
              Exam Sections Blueprint (Coding &amp; MCQ Structure)
            </h4>
            <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>
              Define section names, focus type, marks, and instructions visible to candidates during the exam.
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => loadInfosysPreset(false)}
              style={{
                background: 'linear-gradient(135deg, rgba(234, 168, 18, 0.22), rgba(56, 189, 248, 0.18))',
                border: '1px solid rgba(234, 168, 18, 0.5)',
                color: '#FDE047',
                borderRadius: 7,
                padding: '5px 11px',
                fontSize: '0.73rem',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              ⚡ Load 7-Section Blueprint (0 Qs — Upload Paper)
            </button>
            <button
              type="button"
              onClick={() => loadInfosysPreset(true)}
              style={{
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.18)',
                color: '#CBD5E1',
                borderRadius: 7,
                padding: '5px 10px',
                fontSize: '0.72rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              + Add Coding Section Timer (150m)
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedPaperId('')
                setForm((p) => ({
                  ...p,
                  duration_minutes: 60,
                  total_marks: 0,
                  passing_marks: 0,
                  section_meta: [],
                }))
                setQuestions([])
              }}
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.32)',
                color: '#FCA5A5',
                borderRadius: 7,
                padding: '5px 10px',
                fontSize: '0.72rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Clear All Sections &amp; Questions
            </button>
            <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#38BDF8', background: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)', padding: '3px 9px', borderRadius: 999 }}>
              {(form.section_meta || []).length} Configured
            </span>
          </div>
        </div>

        {(form.section_meta || []).length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10, marginBottom: 12 }}>
            {(form.section_meta || []).map((sec, idx) => (
              <div key={idx} style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <input
                    type="text"
                    className="form-input"
                    value={sec.name}
                    onChange={(e) => {
                      const prevName = sec.name
                      const val = e.target.value
                      setForm(p => ({
                        ...p,
                        section_meta: (p.section_meta || []).map((item, i) => i === idx ? { ...item, name: val } : item),
                      }))
                      if (prevName && val.trim() && prevName !== val) {
                        setQuestions(qs => qs.map(q => ((q.section || '').trim() === prevName.trim() ? { ...q, section: val } : q)))
                      }
                    }}
                    style={{ fontSize: '0.78rem', fontWeight: 800, padding: '3px 7px', flex: 1 }}
                  />
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      disabled={idx === 0}
                      title="Move section up"
                      onClick={() => setForm(p => {
                        const arr = [...(p.section_meta || [])]
                        if (idx <= 0) return p
                        ;[arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]]
                        return { ...p, section_meta: arr }
                      })}
                      style={{ background: 'rgba(255,255,255,0.06)', border: 'none', color: '#CBD5E1', fontSize: '0.68rem', padding: '2px 5px', borderRadius: 4, cursor: idx === 0 ? 'default' : 'pointer', opacity: idx === 0 ? 0.4 : 1 }}
                    >↑</button>
                    <button
                      type="button"
                      disabled={idx === (form.section_meta || []).length - 1}
                      title="Move section down"
                      onClick={() => setForm(p => {
                        const arr = [...(p.section_meta || [])]
                        if (idx >= arr.length - 1) return p
                        ;[arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]]
                        return { ...p, section_meta: arr }
                      })}
                      style={{ background: 'rgba(255,255,255,0.06)', border: 'none', color: '#CBD5E1', fontSize: '0.68rem', padding: '2px 5px', borderRadius: 4, cursor: idx === (form.section_meta || []).length - 1 ? 'default' : 'pointer', opacity: idx === (form.section_meta || []).length - 1 ? 0.4 : 1 }}
                    >↓</button>
                    <button
                      type="button"
                      onClick={() => setForm(p => ({ ...p, section_meta: (p.section_meta || []).filter((_, i) => i !== idx) }))}
                      style={{ background: 'none', border: 'none', color: '#f87171', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
                    >✕</button>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 70px 70px', gap: 6, alignItems: 'center', fontSize: '0.7rem' }}>
                  <span style={{ color: sec.type === 'coding' ? '#38BDF8' : sec.type === 'essay' ? '#FBBF24' : '#34D399', fontWeight: 700 }}>
                    {sec.type.toUpperCase()}
                  </span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 3, color: '#CBD5E1' }}>
                    M:
                    <input
                      type="number"
                      min={0}
                      className="form-input"
                      value={sec.type === 'essay' ? 0 : sec.marks}
                      disabled={sec.type === 'essay'}
                      title={sec.type === 'essay' ? 'Essay marks are NA (5-level AI/rubric evaluation)' : 'Section marks'}
                      onChange={(e) => {
                        const mVal = Math.max(0, Number(e.target.value) || 0)
                        setForm(p => ({
                          ...p,
                          section_meta: (p.section_meta || []).map((item, i) => i === idx ? { ...item, marks: mVal } : item),
                        }))
                      }}
                      style={{ width: 46, padding: '2px 4px', fontSize: '0.72rem' }}
                    />
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 3, color: '#CBD5E1' }}>
                    Min:
                    <input
                      type="number"
                      min={1}
                      className="form-input"
                      value={sec.duration_minutes ?? 10}
                      onChange={(e) => {
                        const dVal = Math.max(1, Number(e.target.value) || 1)
                        setForm(p => {
                          const nextMeta = (p.section_meta || []).map((item, i) => i === idx ? { ...item, duration_minutes: dVal } : item)
                          const nextSum = nextMeta.reduce((acc, m) => acc + Math.max(1, Number(m.duration_minutes || 10)), 0)
                          return {
                            ...p,
                            section_meta: nextMeta,
                            ...((p.duration_type || 'section_timers') === 'section_timers' ? { duration_minutes: nextSum } : {}),
                          }
                        })
                      }}
                      style={{ width: 46, padding: '2px 4px', fontSize: '0.72rem' }}
                    />
                  </label>
                </div>
                {sec.instructions && (
                  <div style={{ fontSize: '0.7rem', color: '#94A3B8', lineHeight: 1.35 }}>
                    {sec.instructions}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Compact Section Timer Control Box (Section Timers Only) */}
        {(form.section_meta || []).length > 0 && (
          <div
            id="section-timer-panel"
            style={{
              marginBottom: 14,
              padding: '12px 14px',
              borderRadius: 10,
              background: 'rgba(10, 20, 40, 0.72)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#38BDF8', letterSpacing: '0.03em' }}>
                Section Timer Control
                <span style={{ marginLeft: 8, fontWeight: 500, color: '#94A3B8', fontSize: '0.72rem' }}>
                  {(form.duration_type || 'section_timers') === 'overall_timer'
                    ? `(Overall Single-Exam Timer = ${form.duration_minutes}m governs the entire exam)`
                    : '(Section timers only • auto-advances at 00:00)'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const totalMin = (form.section_meta || []).reduce((acc, m) => acc + Math.max(1, Number(m.duration_minutes || 10)), 0)
                  setForm(p => ({ ...p, duration_minutes: totalMin }))
                }}
                style={{
                  background: 'rgba(56, 189, 248, 0.14)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  color: '#7DD3FC',
                  borderRadius: 6,
                  padding: '3px 9px',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Sync Total ({(form.section_meta || []).reduce((acc, m) => acc + Math.max(1, Number(m.duration_minutes || 10)), 0)}m)
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.74rem' }}>
                <thead>
                  <tr style={{ color: '#94A3B8', textAlign: 'left', borderBottom: '1px solid rgba(148,163,184,0.18)' }}>
                    <th style={{ padding: '4px 6px' }}>Section</th>
                    <th style={{ padding: '4px 6px', width: 64 }}>Qs</th>
                    <th style={{ padding: '4px 6px', width: 150 }}>Section Time (Min)</th>
                  </tr>
                </thead>
                <tbody>
                  {(form.section_meta || []).map((sec, idx) => {
                    const secNameLow = sec.name.trim().toLowerCase()
                    const qCount = Math.max(
                      1,
                      questions.filter(q => String(q.section || q.topic || 'General').trim().toLowerCase() === secNameLow).length ||
                        Number((sec.instructions.match(/(\d+)\s+question/i) || [])[1]) ||
                        1
                    )
                    const secMin = Math.max(1, Number(sec.duration_minutes ?? 10))
                    return (
                      <tr key={`${sec.name}-timer-${idx}`} style={{ borderBottom: '1px solid rgba(148,163,184,0.08)' }}>
                        <td style={{ padding: '5px 6px', color: '#E2E8F0', fontWeight: 600 }}>{sec.name}</td>
                        <td style={{ padding: '5px 6px', color: '#CBD5E1', fontFamily: 'monospace' }}>{qCount}</td>
                        <td style={{ padding: '5px 6px' }}>
                          <input
                            type="number"
                            min={1}
                            className="form-input"
                            value={secMin}
                            aria-label={`Section timer minutes for ${sec.name}`}
                            onChange={(e) => {
                              const newMin = Math.max(1, Number(e.target.value) || 1)
                              setForm(p => {
                                const nextMeta = (p.section_meta || []).map((item, i) =>
                                  i === idx ? { ...item, duration_minutes: newMin } : item
                                )
                                const nextSum = nextMeta.reduce((acc, m) => acc + Math.max(1, Number(m.duration_minutes || 10)), 0)
                                return {
                                  ...p,
                                  section_meta: nextMeta,
                                  ...((p.duration_type || 'section_timers') === 'section_timers' ? { duration_minutes: nextSum } : {}),
                                }
                              })
                            }}
                            style={{ width: 76, padding: '2px 6px', fontSize: '0.73rem' }}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 1.4fr) 110px 90px minmax(180px, 1.6fr) auto', gap: 8, alignItems: 'center' }}>
          <input
            type="text"
            className="form-input"
            placeholder="Section name (e.g. Section 3 · Coding Lab)"
            value={newSecName}
            onChange={e => setNewSecName(e.target.value)}
            style={{ fontSize: '0.8rem', padding: '7px 10px' }}
          />
          <select
            className="form-input"
            value={newSecType}
            onChange={e => setNewSecType(e.target.value as any)}
            style={{ fontSize: '0.8rem', padding: '7px 8px' }}
          >
            <option value="mcq">MCQ</option>
            <option value="coding">Coding</option>
            <option value="aptitude">Aptitude</option>
            <option value="essay">Essay Writing</option>
            <option value="hybrid">Hybrid</option>
          </select>
          <input
            type="number"
            className="form-input"
            min={1}
            value={newSecMarks}
            onChange={e => setNewSecMarks(Math.max(1, Number(e.target.value) || 10))}
            placeholder="Marks"
            style={{ fontSize: '0.8rem', padding: '7px 8px' }}
          />
          <input
            type="text"
            className="form-input"
            placeholder="Section instructions / note"
            value={newSecInstr}
            onChange={e => setNewSecInstr(e.target.value)}
            style={{ fontSize: '0.8rem', padding: '7px 10px' }}
          />
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => {
              const trimmed = newSecName.trim()
              if (!trimmed) return
              setForm(p => ({
                ...p,
                section_meta: [
                  ...(p.section_meta || []),
                  { name: trimmed, type: newSecType, marks: newSecMarks, instructions: newSecInstr.trim() },
                ],
              }))
              setNewSecName('')
              setNewSecInstr('')
            }}
            style={{ whiteSpace: 'nowrap', fontSize: '0.76rem', fontWeight: 700 }}
          >
            + Add Section
          </button>
        </div>

        <div style={{ marginTop: 12 }}>
          <label className="form-label" style={{ fontSize: '0.76rem' }}>Candidate Instructions (Shown Before &amp; During Exam)</label>
          <textarea
            className="form-input"
            rows={2}
            value={form.instructions}
            onChange={e => setForm(p => ({ ...p, instructions: e.target.value }))}
            placeholder="Clear exam rules, coding runtime details, and section guidelines..."
            style={{ fontSize: '0.82rem', resize: 'vertical' }}
          />
        </div>
      </div>

      {/* Question Upload Dropzone */}
      <div style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
          <label className="form-label" style={{ margin: 0 }}>
            Question Paper Questions ({questions.length} prepared)
          </label>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', borderRadius: 6, overflow: 'hidden', border: '1px solid rgba(148,163,184,0.3)', fontSize: '0.72rem' }}>
              <button
                type="button"
                onClick={() => setUploadMode('replace')}
                style={{ padding: '4px 8px', border: 'none', cursor: 'pointer', fontWeight: 700, background: uploadMode === 'replace' ? 'rgba(56,189,248,0.25)' : 'transparent', color: uploadMode === 'replace' ? '#38BDF8' : '#94A3B8' }}
              >
                Replace on Upload
              </button>
              <button
                type="button"
                onClick={() => setUploadMode('append')}
                style={{ padding: '4px 8px', border: 'none', cursor: 'pointer', fontWeight: 700, background: uploadMode === 'append' ? 'rgba(234,179,8,0.22)' : 'transparent', color: uploadMode === 'append' ? '#FDE047' : '#94A3B8' }}
              >
                Append
              </button>
            </div>
            {questions.length > 0 && (
              <button
                type="button"
                onClick={() => { setQuestions([]); setSelectedPaperId(''); setForm(p => ({ ...p, section_meta: [], total_marks: 0, passing_marks: 0 })) }}
                style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: 6, padding: '4px 9px', color: '#FCA5A5', fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer' }}
              >
                Clear All
              </button>
            )}
            <select
              className="form-input"
              value={selectedPaperId}
              onChange={e => handleLoadSavedPaper(e.target.value)}
              disabled={savedPapers.length === 0}
              style={{ width: 'auto', minWidth: 215, fontSize: '0.76rem', padding: '4px 10px' }}
            >
              <option value="">{savedPapers.length > 0 ? 'Reuse Saved Paper...' : 'No Saved Papers Yet (Upload or Save from Exam Codes)'}</option>
              {savedPapers.map(sp => (
                <option key={sp.id} value={sp.id}>
                  {sp.title} ({sp.total_questions} Qs · {sp.total_marks}M)
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowManualBuilder(v => !v)}
              style={{ background: 'rgba(56, 189, 248, 0.14)', border: '1px solid rgba(56, 189, 248, 0.35)', borderRadius: 6, padding: '4px 10px', color: '#38BDF8', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer' }}
            >
              {showManualBuilder ? 'Close Question Builder' : '+ Add MCQ / Coding Question'}
            </button>
            <div style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                onClick={downloadSampleTemplate}
                style={{ background: 'rgba(255,180,0,0.12)', border: '1px solid rgba(255,180,0,0.35)', borderRadius: 6, padding: '3px 8px', color: '#FFB400', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
              >
                ↓ Excel Template (.xlsx)
              </button>
              <a
                href="/templates/LogicWhileLiRE_Master_Question_Bank.docx"
                download="LogicWhileLiRE_Master_Question_Bank.docx"
                style={{ background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.35)', borderRadius: 6, padding: '3px 8px', color: '#60A5FA', fontSize: '0.72rem', fontWeight: 700, textDecoration: 'none' }}
              >
                ↓ Word Template (.docx)
              </a>
              <a
                href="/templates/LogicWhileLiRE_PDF_Question_Format_Guide.pdf"
                download="LogicWhileLiRE_PDF_Question_Format_Guide.pdf"
                style={{ background: 'rgba(255,122,0,0.12)', border: '1px solid rgba(255,122,0,0.35)', borderRadius: 6, padding: '3px 8px', color: '#FF7A00', fontSize: '0.72rem', fontWeight: 700, textDecoration: 'none' }}
              >
                ↓ PDF Guide (.pdf)
              </a>
            </div>
          </div>
        </div>

        {showManualBuilder && (
          <div style={{ padding: 14, marginBottom: 12, borderRadius: 10, background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(56, 189, 248, 0.35)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 10 }}>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Exam Section</label>
                <select
                  className="form-input"
                  value={manualQ.section}
                  onChange={e => setManualQ(p => ({ ...p, section: e.target.value }))}
                  style={{ fontSize: '0.8rem', padding: '6px 8px' }}
                >
                  {((form.section_meta && form.section_meta.length > 0)
                    ? form.section_meta.map(s => s.name)
                    : ['Section 1 · Technical MCQ', 'Section 2 · Coding Challenge']
                  ).map(name => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Question Type</label>
                <select
                  className="form-input"
                  value={manualQ.question_type}
                  onChange={e => setManualQ(p => ({ ...p, question_type: e.target.value as any, marks: e.target.value === 'coding' ? 10 : 2 }))}
                  style={{ fontSize: '0.8rem', padding: '6px 8px' }}
                >
                  <option value="mcq">MCQ</option>
                  <option value="coding">Coding</option>
                  <option value="aptitude">Aptitude</option>
                  <option value="essay">Essay Writing</option>
                </select>
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Topic</label>
                <input
                  type="text"
                  className="form-input"
                  value={manualQ.topic}
                  onChange={e => setManualQ(p => ({ ...p, topic: e.target.value }))}
                  style={{ fontSize: '0.8rem', padding: '6px 8px' }}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.72rem' }}>Marks</label>
                <input
                  type="number"
                  min={1}
                  className="form-input"
                  value={manualQ.marks}
                  onChange={e => setManualQ(p => ({ ...p, marks: Math.max(1, Number(e.target.value) || 1) }))}
                  style={{ fontSize: '0.8rem', padding: '6px 8px' }}
                />
              </div>
            </div>
            <div style={{ marginBottom: 8 }}>
              <textarea
                rows={2}
                className="form-input"
                placeholder={manualQ.question_type === 'coding' ? 'Describe coding problem, stdin input format, and stdout output format...' : 'Enter question text...'}
                value={manualQ.question_text}
                onChange={e => setManualQ(p => ({ ...p, question_text: e.target.value }))}
                style={{ fontSize: '0.82rem' }}
              />
            </div>
            {manualQ.question_type === 'coding' ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                <textarea
                  rows={2}
                  className="form-input"
                  placeholder="Starter code (optional)"
                  value={manualQ.starter_code}
                  onChange={e => setManualQ(p => ({ ...p, starter_code: e.target.value }))}
                  style={{ fontSize: '0.78rem', fontFamily: 'monospace' }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Sample stdin (e.g. 2 3)"
                    value={manualQ.sample_input}
                    onChange={e => setManualQ(p => ({ ...p, sample_input: e.target.value }))}
                    style={{ fontSize: '0.78rem' }}
                  />
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Expected stdout (e.g. 5)"
                    value={manualQ.sample_output}
                    onChange={e => setManualQ(p => ({ ...p, sample_output: e.target.value }))}
                    style={{ fontSize: '0.78rem' }}
                  />
                </div>
              </div>
            ) : manualQ.question_type === 'essay' ? (
              <div style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 8, background: 'rgba(236, 72, 153, 0.08)', border: '1px solid rgba(236, 72, 153, 0.25)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <span style={{ fontSize: '0.76rem', color: '#F9A8D4' }}>
                  Essay Writing subjective response (marks excluded from objective total; AI rubric + admin review).
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <label style={{ fontSize: '0.72rem', color: '#CBD5E1' }}>Min Words:</label>
                  <input type="number" min={20} max={2000} className="form-input" value={manualQ.word_limit_min} onChange={e => setManualQ(p => ({ ...p, word_limit_min: Math.max(20, Number(e.target.value) || 150) }))} style={{ width: 70, fontSize: '0.76rem', padding: '4px 6px' }} />
                  <label style={{ fontSize: '0.72rem', color: '#CBD5E1' }}>Max Words:</label>
                  <input type="number" min={50} max={5000} className="form-input" value={manualQ.word_limit_max} onChange={e => setManualQ(p => ({ ...p, word_limit_max: Math.max(50, Number(e.target.value) || 200) }))} style={{ width: 70, fontSize: '0.76rem', padding: '4px 6px' }} />
                </div>
              </div>
            ) : (
              <div style={{ marginBottom: 10 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr 90px', gap: 8, marginBottom: 8 }}>
                  <input type="text" className="form-input" placeholder="Option A *" value={manualQ.option_a} onChange={e => setManualQ(p => ({ ...p, option_a: e.target.value }))} style={{ fontSize: '0.78rem' }} />
                  <input type="text" className="form-input" placeholder="Option B *" value={manualQ.option_b} onChange={e => setManualQ(p => ({ ...p, option_b: e.target.value }))} style={{ fontSize: '0.78rem' }} />
                  <input type="text" className="form-input" placeholder="Option C" value={manualQ.option_c} onChange={e => setManualQ(p => ({ ...p, option_c: e.target.value }))} style={{ fontSize: '0.78rem' }} />
                  <input type="text" className="form-input" placeholder="Option D" value={manualQ.option_d} onChange={e => setManualQ(p => ({ ...p, option_d: e.target.value }))} style={{ fontSize: '0.78rem' }} />
                  <select className="form-input" value={manualQ.correct_answer} onChange={e => setManualQ(p => ({ ...p, correct_answer: e.target.value }))} style={{ fontSize: '0.78rem' }}>
                    <option value="A">Ans: A</option>
                    <option value="B">Ans: B</option>
                    <option value="C">Ans: C</option>
                    <option value="D">Ans: D</option>
                  </select>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: '0.74rem', color: '#CBD5E1' }}>
                  <span style={{ color: '#94A3B8', fontWeight: 700 }}>Pin Option Position During Swap (e.g. &quot;All of the above&quot;):</span>
                  {(['A', 'B', 'C', 'D'] as const).map(optKey => {
                    const checked = manualQ.pinned_options.includes(optKey);
                    return (
                      <label key={optKey} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', padding: '2px 8px', borderRadius: 6, background: checked ? 'rgba(234, 168, 18, 0.16)' : 'rgba(255,255,255,0.04)', border: checked ? '1px solid #EAA812' : '1px solid rgba(255,255,255,0.08)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e => setManualQ(p => ({
                            ...p,
                            pinned_options: e.target.checked
                              ? Array.from(new Set([...p.pinned_options, optKey]))
                              : p.pinned_options.filter(k => k !== optKey),
                          }))}
                        />
                        <span>Pin {optKey}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const qt = manualQ.question_text.trim()
                  if (!qt) return
                  const isC = manualQ.question_type === 'coding'
                  const isE = manualQ.question_type === 'essay'
                  const newItem: ParsedQuestion = {
                    question_text: qt,
                    option_a: isC ? 'Code Submission' : isE ? 'Essay Response' : (manualQ.option_a.trim() || 'Option A'),
                    option_b: isC || isE ? '-' : (manualQ.option_b.trim() || 'Option B'),
                    option_c: isC || isE ? '-' : manualQ.option_c.trim(),
                    option_d: isC || isE ? '-' : manualQ.option_d.trim(),
                    correct_answer: isC ? (manualQ.starter_code || 'solve()') : isE ? 'A' : manualQ.correct_answer,
                    marks: isE ? 0 : manualQ.marks,
                    difficulty: manualQ.difficulty,
                    topic: manualQ.topic.trim() || 'General',
                    section: manualQ.section || 'General',
                    question_type: manualQ.question_type,
                    word_limit_min: isE ? manualQ.word_limit_min : undefined,
                    word_limit_max: isE ? manualQ.word_limit_max : undefined,
                    pinned_options: isC || isE ? undefined : (manualQ.pinned_options.length > 0 ? manualQ.pinned_options : undefined),
                    starter_code: isC ? manualQ.starter_code : undefined,
                    test_cases: isC && (manualQ.sample_input || manualQ.sample_output)
                      ? [{ id: `tc-${Date.now()}`, input_text: manualQ.sample_input, expected_output: manualQ.sample_output, is_hidden: false, marks: manualQ.marks }]
                      : undefined,
                    valid: true,
                    errors: [],
                  }
                  setQuestions(prev => [...prev, newItem])
                  setManualQ(p => ({ ...p, question_text: '', option_a: '', option_b: '', option_c: '', option_d: '', starter_code: '', sample_input: '', sample_output: '', pinned_options: [] }))
                }}
                style={{ fontWeight: 700, fontSize: '0.76rem' }}
              >
                Save to Question List
              </button>
            </div>
          </div>
        )}

        <div
          className="lw-glass"
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => {
            e.preventDefault()
            setDragging(false)
            if (e.dataTransfer.files?.[0]) handleFileUpload(e.dataTransfer.files[0])
          }}
          onClick={() => fileRef.current?.click()}
          style={{
            border: dragging ? '2px dashed #FFB400' : '1.5px dashed rgba(255, 180, 0, 0.42)',
            borderRadius: 18,
            padding: '28px 22px',
            textAlign: 'center',
            cursor: 'pointer',
            background: dragging ? 'rgba(255, 180, 0, 0.10)' : undefined,
            transition: 'border-color 0.2s ease, background 0.2s ease',
          }}
        >
          <input
            type="file"
            ref={fileRef}
            accept=".csv, .xlsx, .xls, .docx, .pdf"
            style={{ display: 'none' }}
            onChange={e => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) handleFileUpload(f)
            }}
          />
          <div style={{ display: 'inline-flex', padding: 12, borderRadius: 14, background: 'linear-gradient(135deg, rgba(255,122,0,0.22), rgba(255,180,0,0.18))', border: '1px solid rgba(255,180,0,0.38)', marginBottom: 10 }}>
            <IconDownload size={24} color="#FFB400" />
          </div>
          <div style={{ fontSize: '0.96rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: 6 }}>
            Click or drag &amp; drop Question Paper — Excel, Word, or PDF
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {[
              { label: 'EXCEL (.xlsx / .xls / .csv)', color: '#FFB400' },
              { label: 'WORD (.docx)', color: '#3B82F6' },
              { label: 'PDF (.pdf text)', color: '#FF7A00' },
            ].map(fmt => (
              <span
                key={fmt.label}
                style={{
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  padding: '2px 9px',
                  borderRadius: 999,
                  background: `${fmt.color}1C`,
                  border: `1px solid ${fmt.color}48`,
                  color: fmt.color,
                }}
              >
                {fmt.label}
              </span>
            ))}
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
            {parsingFile ? 'Parsing & validating rows...' : 'Supports MCQs (4 options), Diagrams (embedded images auto-extracted), Pseudocode, Essay, and Coding (Starter Code + Test Cases).'}
          </div>
          <div style={{ fontSize: '0.71rem', color: '#94A3B8', marginTop: 4 }}>
            Excel tips: keep Question Type, Question, Option A–D, Correct Answer(s) [A–D or 1–4], and optional Diagram URL / Starter Code / Test Cases.
          </div>
        </div>
        {uploadError && (
          <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: '#fca5a5', fontSize: '0.8rem' }}>
            {uploadError}
          </div>
        )}
        {questions.length > 0 && (
          <div style={{ marginTop: 14, padding: 14, borderRadius: 10, background: 'rgba(15, 23, 42, 0.75)', border: '1px solid rgba(56, 189, 248, 0.25)', maxHeight: 380, overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, fontSize: '0.82rem', flexWrap: 'wrap', gap: 8 }}>
              <strong style={{ color: '#e2e8f0' }}>
                Parsed Question Preview ({questions.filter(q => q.valid !== false).length} valid / {questions.filter(q => q.valid === false).length} flagged)
              </strong>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {questions.some(q => q.valid === false) && (
                  <button
                    type="button"
                    onClick={() => setPreviewFilter((f) => (f === 'flagged' ? 'all' : 'flagged'))}
                    className="btn btn-outline btn-sm"
                    style={{ fontSize: '0.72rem', padding: '3px 8px', borderColor: 'rgba(248,113,113,0.5)', color: previewFilter === 'flagged' ? '#FBBF24' : '#FCA5A5' }}
                  >
                    {previewFilter === 'flagged' ? 'Show All Questions' : `Show Flagged Only (${questions.filter(q => q.valid === false).length})`}
                  </button>
                )}
                {questions.some(q => q.valid === false && q.duplicate) && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextQs = questions.map((item) => {
                        if (!item.duplicate) return item;
                        const remainingErrors = (item.errors || []).filter((err) => !/duplicate question/i.test(err));
                        return { ...item, duplicate: false, errors: remainingErrors, valid: remainingErrors.length === 0 };
                      });
                      setQuestions(nextQs);
                      const nextMarks = nextQs.filter(q => q.valid !== false).reduce((s, q) => s + (q.question_type === 'essay' ? 0 : Number(q.marks || 0)), 0);
                      setForm((p) => ({ ...p, total_marks: nextMarks, passing_marks: Math.round(nextMarks * 0.4) }));
                    }}
                    className="btn btn-outline btn-sm"
                    style={{ fontSize: '0.72rem', padding: '3px 8px', borderColor: 'rgba(74,222,128,0.45)', color: '#4ade80' }}
                  >
                    Include Duplicates Anyway
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const nextQs = questions.filter(q => q.valid !== false);
                    setQuestions(nextQs);
                    const nextMarks = nextQs.reduce((s, q) => s + (q.question_type === 'essay' ? 0 : Number(q.marks || 0)), 0);
                    setForm((p) => ({ ...p, total_marks: nextMarks, passing_marks: Math.round(nextMarks * 0.4) }));
                  }}
                  className="btn btn-outline btn-sm"
                  style={{ fontSize: '0.72rem', padding: '3px 8px' }}
                >
                  Remove All Flagged
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {questions
                .map((q, idx) => ({ q, idx }))
                .filter(({ q }) => previewFilter === 'all' || q.valid === false)
                .map(({ q, idx }) => {
                  const ansUpper = String(q.correct_answer || '').trim().toUpperCase();
                  const isChoice = q.question_type !== 'coding' && q.question_type !== 'essay';
                  const hasBadKey = isChoice && !['A', 'B', 'C', 'D'].includes(ansUpper);
                  const isFlagged = q.valid === false || hasBadKey;
                  return (
                <div key={idx} style={{ padding: 10, borderRadius: 8, background: isFlagged ? 'rgba(239,68,68,0.09)' : 'rgba(34,197,94,0.05)', border: `1px solid ${isFlagged ? 'rgba(239,68,68,0.45)' : 'rgba(34,197,94,0.25)'}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 8 }}>
                    <span style={{ fontSize: '0.72rem', fontWeight: 800, color: isFlagged ? '#fca5a5' : '#4ade80' }}>
                      Q#{idx + 1}{q.row_number ? ` (Row #${q.row_number})` : ''} &bull; {q.question_type.toUpperCase()} &bull; {q.marks}m &bull; {q.section || q.topic} &bull; {isFlagged ? (q.duplicate ? 'DUPLICATE' : 'INVALID KEY / FLAGGED') : 'VALID'}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      {isFlagged && q.duplicate && !hasBadKey && (
                        <button
                          type="button"
                          onClick={() => {
                            const nextQs = questions.map((item, i) => {
                              if (i !== idx) return item;
                              const remainingErrors = (item.errors || []).filter((err) => !/duplicate question/i.test(err));
                              return { ...item, duplicate: false, errors: remainingErrors, valid: remainingErrors.length === 0 };
                            });
                            setQuestions(nextQs);
                            const nextMarks = nextQs.filter(item => item.valid !== false).reduce((s, item) => s + (item.question_type === 'essay' ? 0 : Number(item.marks || 0)), 0);
                            setForm((p) => ({ ...p, total_marks: nextMarks, passing_marks: Math.round(nextMarks * 0.4) }));
                          }}
                          style={{ background: 'rgba(34,197,94,0.14)', border: '1px solid rgba(34,197,94,0.45)', borderRadius: 4, padding: '1px 7px', color: '#4ade80', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
                        >
                          Include Anyway
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const nextQs = questions.filter((_, i) => i !== idx);
                          setQuestions(nextQs);
                          const nextMarks = nextQs.filter(item => item.valid !== false).reduce((s, item) => s + (item.question_type === 'essay' ? 0 : Number(item.marks || 0)), 0);
                          setForm((p) => ({ ...p, total_marks: nextMarks, passing_marks: Math.round(nextMarks * 0.4) }));
                        }}
                        style={{ background: 'none', border: 'none', color: '#f87171', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#f8fafc', marginBottom: 4 }}>{q.question_text}</div>
                  {q.starter_code && (
                    <pre style={{ margin: '4px 0', padding: 6, borderRadius: 4, background: '#070b14', fontSize: '0.72rem', color: '#38BDF8', overflowX: 'auto' }}>{q.starter_code}</pre>
                  )}
                  {q.question_type === 'coding' && q.test_cases && (
                    <div style={{ margin: '4px 0', padding: '4px 8px', borderRadius: 4, background: 'rgba(192,132,252,0.08)', border: '1px solid rgba(192,132,252,0.25)', fontSize: '0.71rem', color: '#E9D5FF', fontFamily: 'monospace' }}>
                      Test Cases: {typeof q.test_cases === 'string' ? q.test_cases : JSON.stringify(q.test_cases)}
                    </div>
                  )}
                  {q.diagram_url && (
                    <div style={{ display: 'inline-block', background: '#FFFFFF', padding: 4, borderRadius: 6, marginBottom: 6 }}>
                      <img src={q.diagram_url} alt={`Diagram Q${idx + 1}`} style={{ maxHeight: 84, maxWidth: 260, objectFit: 'contain', borderRadius: 4, display: 'block' }} />
                    </div>
                  )}
                  <div style={{ fontSize: '0.74rem', color: '#cbd5e1', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    {q.question_type === 'coding' ? (
                      <span style={{ color: '#93C5FD' }}>Coding Challenge &bull; Graded via Test Cases</span>
                    ) : q.question_type === 'essay' ? (
                      <span style={{ color: '#93C5FD' }}>Essay Response &bull; {q.word_limit_min || 150}–{q.word_limit_max || 200} words &bull; AI Rubric</span>
                    ) : (
                      <span>A: {q.option_a || '-'} | B: {q.option_b || '-'} | C: {q.option_c || '-'} | D: {q.option_d || '-'}</span>
                    )}
                    <label
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#38BDF8', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer', padding: '2px 7px', borderRadius: 4, border: '1px solid rgba(56,189,248,0.35)', background: 'rgba(56,189,248,0.08)' }}
                      title="Attach or replace question image/diagram across any section"
                    >
                      <span>{q.diagram_url ? 'Replace Image' : '+ Attach Image'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const imgFile = e.target.files?.[0]
                          e.target.value = ''
                          if (!imgFile || imgFile.size > 1_500_000) return
                          const reader = new FileReader()
                          reader.onload = () => {
                            if (typeof reader.result === 'string') {
                              const nextUrl = reader.result
                              setQuestions((prev) => prev.map((item, i) => {
                                if (i !== idx) return item
                                const remainingErrors = (item.errors || []).filter((err) => !/diagram|image/i.test(err))
                                return { ...item, diagram_url: nextUrl, errors: remainingErrors, valid: remainingErrors.length === 0 }
                              }))
                            }
                          }
                          reader.readAsDataURL(imgFile)
                        }}
                      />
                    </label>
                    {q.diagram_url && (
                      <button
                        type="button"
                        onClick={() => setQuestions((prev) => prev.map((item, i) => i === idx ? { ...item, diagram_url: '' } : item))}
                        style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.38)', borderRadius: 4, padding: '2px 7px', color: '#FCA5A5', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
                      >
                        Remove Image
                      </button>
                    )}
                    <input
                      type="text"
                      aria-label={`Diagram URL or paste image for Q#${idx + 1}`}
                      value={q.diagram_url && q.diagram_url.startsWith('data:image/') ? '' : (q.diagram_url || '')}
                      onChange={(e) => {
                        const val = e.target.value
                        setQuestions((prev) => prev.map((item, i) => i === idx ? { ...item, diagram_url: val } : item))
                      }}
                      onPaste={(e) => {
                        const imgItem = Array.from(e.clipboardData?.items || []).find((it) => it.type.startsWith('image/'))
                        if (!imgItem) return
                        const pasted = imgItem.getAsFile()
                        if (!pasted || pasted.size > 1_500_000) return
                        e.preventDefault()
                        const reader = new FileReader()
                        reader.onload = () => {
                          if (typeof reader.result === 'string') {
                            const nextUrl = reader.result
                            setQuestions((prev) => prev.map((item, i) => i === idx ? { ...item, diagram_url: nextUrl } : item))
                          }
                        }
                        reader.readAsDataURL(pasted)
                      }}
                      placeholder="Paste screenshot (Ctrl+V) or Image URL"
                      style={{ fontSize: '0.69rem', padding: '2px 7px', borderRadius: 4, background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(148,163,184,0.28)', color: '#E2E8F0', minWidth: 185 }}
                    />
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.69rem', color: '#CBD5E1' }}>
                      <span>Section:</span>
                      <input
                        type="text"
                        aria-label={`Section for Q#${idx + 1}`}
                        value={q.section || q.topic || ''}
                        onChange={(e) => {
                          const nextSec = e.target.value
                          setQuestions((prev) => prev.map((item, i) => i === idx ? { ...item, section: nextSec } : item))
                        }}
                        placeholder="Section"
                        style={{ fontSize: '0.69rem', padding: '2px 6px', borderRadius: 4, background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(148,163,184,0.28)', color: '#F8FAFC', width: 130 }}
                      />
                    </label>
                    {hasBadKey && isChoice ? (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#fde047', fontWeight: 700 }}>
                        <span>Set Key:</span>
                        <select
                          aria-label={`Set correct answer for Q#${idx + 1}`}
                          value={['A', 'B', 'C', 'D'].includes(ansUpper) ? ansUpper : ''}
                          onChange={(e) => {
                            const nextAns = e.target.value;
                            if (!nextAns) return;
                            setQuestions((prev) =>
                              prev.map((item, i) => {
                                if (i !== idx) return item;
                                const remainingErrors = (item.errors || []).filter((err) => !/correct answer|5 options|must be A, B, C, or D/i.test(err));
                                return {
                                  ...item,
                                  correct_answer: nextAns,
                                  errors: remainingErrors,
                                  valid: remainingErrors.length === 0,
                                };
                              })
                            );
                          }}
                          style={{ background: '#0f172a', color: '#fde047', border: '1px solid rgba(250,204,21,0.5)', borderRadius: 4, padding: '1px 6px', fontSize: '0.72rem', fontWeight: 700 }}
                        >
                          <option value="">Pick A–D (got {q.correct_answer || '?'})</option>
                          <option value="A">A</option>
                          <option value="B">B</option>
                          <option value="C">C</option>
                          <option value="D">D</option>
                        </select>
                      </label>
                    ) : isChoice ? (
                      <strong style={{ color: '#4ade80' }}>&bull; Ans: {q.correct_answer}</strong>
                    ) : null}
                  </div>
                  {(q.errors && q.errors.length > 0) || hasBadKey ? (
                    <div style={{ marginTop: 4, fontSize: '0.72rem', color: '#fecaca', fontFamily: 'monospace' }}>
                      {q.errors?.map((e, ei) => <div key={ei}>&bull; {e}</div>)}
                      {hasBadKey && !(q.errors || []).some(e => /must be A, B, C, or D|5 options/i.test(e)) && (
                        <div>&bull; Correct Answer must be A, B, C, or D (got "{q.correct_answer}"). Select A–D above or Remove this question.</div>
                      )}
                    </div>
                  ) : null}
                </div>
                  );
                })}
            </div>
          </div>
        )}
      </div>

      {/* Exam Security, Swapping & Watermark Frosted Glass Toggles */}
      <div className="lw-glass" style={{ padding: '16px 18px', borderRadius: 18, marginTop: 14 }}>
        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#FFB400', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 10 }}>
          Proctoring, Shuffling &amp; Security Controls
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {[
            { key: 'is_proctored', label: 'AI Face & Camera Proctoring Required' },
            { key: 'detect_no_face', label: 'No Person Detection (Violation)' },
            { key: 'detect_multiple_faces', label: 'Multi-Face Detection (Violation)' },
            { key: 'detect_camera_off', label: 'Camera Off / Covered Detection' },
            { key: 'fullscreen_lock', label: 'Out-of-Screen / Fullscreen Exit Lock' },
            { key: 'tab_switch_detection', label: 'Tab / Window Switch Detection' },
            { key: 'is_randomized', label: 'Shuffle question order per student' },
            { key: 'shuffle_options', label: 'Shuffle answer options per student' },
            { key: 'allow_reentry', label: 'Allow Terminated Student Re-Entry' },
            { key: 'watermark_show_exam_code', label: 'Show Exam Code in Watermark' },
          ].map(t => {
            const on = Boolean(form[t.key as keyof ExamMeta])
            return (
              <label
                key={t.key}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem',
                  fontWeight: 600, color: on ? 'var(--color-text)' : 'var(--color-text-muted)', cursor: 'pointer',
                  padding: '9px 14px', borderRadius: 999,
                  background: on ? 'linear-gradient(135deg, rgba(255,180,0,0.20), rgba(255,122,0,0.16))' : 'rgba(255,255,255,0.04)',
                  border: on ? '1px solid rgba(255, 180, 0, 0.50)' : '1px solid var(--glass-border)',
                  transition: 'all 140ms ease',
                }}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={e => setForm(p => ({ ...p, [t.key]: e.target.checked }))}
                  style={{ accentColor: '#FF7A00' }}
                />
                <span>{t.label}</span>
              </label>
            )
          })}
        </div>

        {/* Configurable Per-Exam Proctoring Points, Warnings & Grace Time */}
        <div style={{ marginTop: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div style={{ padding: '12px 14px', background: 'rgba(10, 20, 52, 0.36)', border: '1px solid var(--glass-border)', borderRadius: 14 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: '#FF7A00', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Maximum Violation Points (Default: 3)
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={form.max_violations || 3}
              onChange={e => setForm(p => ({ ...p, max_violations: Math.max(1, parseInt(e.target.value) || 3) }))}
              style={{
                width: 90,
                padding: '7px 10px',
                borderRadius: 10,
                background: 'var(--glass-bg-strong)',
                border: '1px solid rgba(255, 122, 0, 0.45)',
                color: 'var(--color-text)',
                fontSize: '0.92rem',
                fontWeight: 800,
                textAlign: 'center',
              }}
            />
          </div>

          <div style={{ padding: '12px 14px', background: 'rgba(10, 20, 52, 0.36)', border: '1px solid var(--glass-border)', borderRadius: 14 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: '#38BDF8', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              No-Face Points (&gt;3s)
            </label>
            <input
              type="number"
              min={0}
              max={10}
              value={form.no_face_points ?? 0}
              onChange={e => setForm(p => ({ ...p, no_face_points: Math.max(0, parseInt(e.target.value) || 0) }))}
              style={{ width: 90, padding: '7px 10px', borderRadius: 10, background: 'var(--glass-bg-strong)', border: '1px solid var(--glass-border)', color: 'var(--color-text)', fontSize: '0.92rem', fontWeight: 800, textAlign: 'center' }}
            />
          </div>

          <div style={{ padding: '12px 14px', background: 'rgba(10, 20, 52, 0.36)', border: '1px solid var(--glass-border)', borderRadius: 14 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: '#EF4444', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Multi-Face Points (2+ Faces)
            </label>
            <input
              type="number"
              min={0}
              max={10}
              value={form.multi_face_points ?? 1}
              onChange={e => setForm(p => ({ ...p, multi_face_points: Math.max(0, parseInt(e.target.value) || 0) }))}
              style={{ width: 90, padding: '7px 10px', borderRadius: 10, background: 'var(--glass-bg-strong)', border: '1px solid var(--glass-border)', color: 'var(--color-text)', fontSize: '0.92rem', fontWeight: 800, textAlign: 'center' }}
            />
          </div>

          <div style={{ padding: '12px 14px', background: 'rgba(10, 20, 52, 0.36)', border: '1px solid var(--glass-border)', borderRadius: 14 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: '#F59E0B', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Look-Away Warnings / Violation
            </label>
            <input
              type="number"
              min={1}
              max={10}
              value={form.look_away_warnings_per_violation || 3}
              onChange={e => setForm(p => ({ ...p, look_away_warnings_per_violation: Math.max(1, parseInt(e.target.value) || 3) }))}
              style={{ width: 90, padding: '7px 10px', borderRadius: 10, background: 'var(--glass-bg-strong)', border: '1px solid var(--glass-border)', color: 'var(--color-text)', fontSize: '0.92rem', fontWeight: 800, textAlign: 'center' }}
            />
          </div>

          <div style={{ padding: '12px 14px', background: 'rgba(10, 20, 52, 0.36)', border: '1px solid var(--glass-border)', borderRadius: 14 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: '#10B981', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Grace Time (Seconds)
            </label>
            <input
              type="number"
              min={0}
              max={600}
              value={form.grace_period_seconds ?? 0}
              onChange={e => setForm(p => ({ ...p, grace_period_seconds: Math.max(0, parseInt(e.target.value) || 0) }))}
              style={{ width: 90, padding: '7px 10px', borderRadius: 10, background: 'var(--glass-bg-strong)', border: '1px solid var(--glass-border)', color: 'var(--color-text)', fontSize: '0.92rem', fontWeight: 800, textAlign: 'center' }}
            />
          </div>

          <div style={{ padding: '12px 14px', background: 'rgba(10, 20, 52, 0.36)', border: '1px solid var(--glass-border)', borderRadius: 14 }}>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: '#FFB400', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Diagonal Watermark Visibility ({Math.round((form.watermark_opacity || 0.1) * 100)}%)
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="range"
                min={5}
                max={25}
                step={1}
              value={Math.round((form.watermark_opacity || 0.1) * 100)}
              onChange={e => setForm(p => ({ ...p, watermark_opacity: Math.max(0.05, Math.min(0.25, Number(e.target.value) / 100)) }))}
              style={{ flex: 1, accentColor: '#FFB400' }}
            />
            <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
              Name + Hall Ticket {form.watermark_show_exam_code ? '+ Exam Code' : '(Code hidden)'}
            </span>
          </div>
        </div>
        </div>
      </div>
    </div>
  )
}

/* ── Step 6: Review & Launch ──────────────────────── */
function Step6Review({
  form,
  colleges,
  questions,
  staffList,
}: {
  form: ExamMeta
  colleges: CollegeOption[]
  questions: ParsedQuestion[]
  staffList: StaffOption[]
}) {
  const selectedCollege = colleges.find(c => String(c.id) === String(form.college_id))
  const derived = deriveStudyYearClient(form.passout_year)
  const allocatedFaculty = staffList.find(s => String(s.id) === String(form.assigned_faculty_id))
  const assignedInspector = staffList.find(s => String(s.id) === String(form.assigned_inspector_id))

  const checks = [
    { ok: !!form.college_id, label: `College selected: ${selectedCollege?.college_code || 'Yes'}` },
    { ok: !!form.branch, label: `Branch targeted: ${form.branch}` },
    { ok: form.passout_year > 2000, label: `Passout Year ${form.passout_year} (${derived.label})` },
    { ok: form.section_ids.length > 0, label: `Targeted Sections: ${form.section_ids.join(', ')}` },
    { ok: !!form.exam_name, label: `Exam Name: ${form.exam_name}` },
    { ok: !!form.code, label: `Exam Code: ${form.code}` },
    { ok: form.is_randomized, label: `Question Order: ${form.is_randomized ? 'Shuffled per student (deterministic seed)' : 'Fixed order'}` },
    { ok: form.shuffle_options, label: `Answer Options: ${form.shuffle_options ? 'Shuffled per student (Option ID graded)' : 'Fixed A–D order'}` },
    { ok: form.allow_reentry, label: `Terminated Re-Entry: ${form.allow_reentry ? 'Allowed (Admin/Inspector)' : 'Disabled'}` },
  ]

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: '0 0 6px 0', color: '#f8fafc' }}>
          Step 6: Review &amp; Launch Section-Targeted Exam
        </h3>
        <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.86rem', margin: 0 }}>
          Verify the hierarchy targeting and security parameters before publishing.
        </p>
      </div>

      {/* Comprehensive Targeting Overview Card */}
      <div style={{
        padding: '22px 24px',
        background: 'linear-gradient(135deg, rgba(30,41,59,0.8) 0%, rgba(15,23,42,0.95) 100%)',
        border: '1px solid rgba(43,127,255,0.3)',
        borderRadius: 14,
        marginBottom: 20,
      }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-faint, #64748b)', fontWeight: 700 }}>
              Target College
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#f8fafc', marginTop: 2 }}>
              <IconBuilding size={14} color="#38BDF8" style={{ marginRight: 6 }} />{selectedCollege?.college_name || 'All Institutional Units'} ({selectedCollege?.college_code || 'ALL'})
            </div>
          </div>

          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-faint, #64748b)', fontWeight: 700 }}>
              Academic Target
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#38BDF8', marginTop: 2 }}>
              <IconGraduation size={14} color="#A855F7" style={{ marginRight: 6 }} />{form.branch} · Passout {form.passout_year}
            </div>
            <div style={{ fontSize: '0.72rem', color: '#10B981', fontWeight: 600 }}>
              Derived Study Year: {derived.label}
            </div>
          </div>

          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-faint, #64748b)', fontWeight: 700 }}>
              Sections &amp; Batches
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#F59E0B', marginTop: 2 }}>
              <IconUsers size={14} color="#F59E0B" style={{ marginRight: 6 }} />Section(s): {form.section_ids.join(', ') || 'A'}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted, #94a3b8)' }}>
              Batch: {form.batch_id || 'All Batches'}
            </div>
          </div>

          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-faint, #64748b)', fontWeight: 700 }}>
              Staff Allocation
            </div>
            <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#f8fafc', marginTop: 2 }}>
              Faculty: {allocatedFaculty?.name || 'Unallocated'}
            </div>
            <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#f8fafc' }}>
              Inspector: {assignedInspector?.name || 'Super Admin'}
            </div>
          </div>

          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-faint, #64748b)', fontWeight: 700 }}>
              Exam Details
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#f8fafc', marginTop: 2 }}>
              {form.exam_name}
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted, #94a3b8)' }}>
              {form.duration_minutes} mins · {questions.length} questions · {form.total_marks} marks
            </div>
          </div>

          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--color-text-faint, #64748b)', fontWeight: 700 }}>
              Join Passcode
            </div>
            <div style={{ fontSize: '1.4rem', fontWeight: 900, fontFamily: 'monospace', color: '#60a5fa' }}>
              {form.code}
            </div>
          </div>
        </div>
      </div>

      {/* Sections Breakdown Overview */}
      {(() => {
        const grouped = new Map<string, { count: number; marks: number; coding: number; essay: number; mcq: number }>()
        questions.filter(q => q.valid !== false).forEach(q => {
          const secName = (q.section || q.topic || 'General').trim() || 'General'
          const cur = grouped.get(secName) || { count: 0, marks: 0, coding: 0, essay: 0, mcq: 0 }
          const qt = String(q.question_type || 'mcq').toLowerCase()
          cur.count += 1
          cur.marks += qt === 'essay' ? 0 : Number(q.marks || 1)
          if (qt === 'coding' || qt === 'code') cur.coding += 1
          else if (qt === 'essay' || qt === 'writing') cur.essay += 1
          else cur.mcq += 1
          grouped.set(secName, cur)
        })
        const secEntries = Array.from(grouped.entries())
        if (secEntries.length === 0 && !(form.section_meta && form.section_meta.length > 0)) return null
        return (
          <div style={{ padding: '14px 18px', borderRadius: 12, background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(56, 189, 248, 0.25)', marginBottom: 16 }}>
            <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>
              Exam Sections &amp; Question Distribution ({secEntries.length || form.section_meta?.length || 0})
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {secEntries.length > 0
                ? secEntries.map(([name, info]) => (
                    <div key={name} style={{ padding: '6px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)', fontSize: '0.76rem', color: '#E2E8F0' }}>
                      <strong style={{ color: '#FBBF24' }}>{name}</strong>: {info.count} Qs ({info.mcq} MCQ / {info.coding} Code / {info.essay} Essay) • {info.marks > 0 ? `${info.marks} Marks` : 'NA (AI Rubric)'}
                    </div>
                  ))
                : (form.section_meta || []).map((s, i) => (
                    <div key={`${s.name}-${i}`} style={{ padding: '6px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)', fontSize: '0.76rem', color: '#E2E8F0' }}>
                      <strong style={{ color: '#FBBF24' }}>{s.name}</strong> ({s.type.toUpperCase()}) • {s.marks} Marks
                    </div>
                  ))}
            </div>
          </div>
        )
      })()}

      {/* Pre-flight Checklist */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8, marginBottom: 20 }}>
        {checks.map(({ ok, label }) => (
          <div
            key={label}
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              fontSize: '0.82rem',
              display: 'flex', alignItems: 'center', gap: 8,
              background: ok ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.08)',
              border: `1px solid ${ok ? 'rgba(16,185,129,0.25)' : 'rgba(239,68,68,0.25)'}`,
            }}
          >
            <span>{ok ? <IconCheck size={16} color="#10B981" /> : <IconCross size={16} color="#EF4444" />}</span>
            <span style={{ color: ok ? '#f8fafc' : '#f87171', fontWeight: 600 }}>{label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ── Main Wizard Component ────────────────────────── */
export default function CreateExamPage() {
  const navigate = useNavigate()
  const [step, setStep] = useState(1)
  const [submitting, setSubmitting] = useState(false)
  const [startingNow, setStartingNow] = useState(false)
  const [startedNotice, setStartedNotice] = useState('')
  const [success, setSuccess] = useState<{ code: string; examId: string; questionsCount: number } | null>(null)
  const [error, setError] = useState('')

  // Hierarchy reference data
  const [colleges, setColleges] = useState<CollegeOption[]>([])
  const [staffList, setStaffList] = useState<StaffOption[]>([])
  const [hierarchySections, setHierarchySections] = useState<any[]>([])

  const defaultPassoutYear = (() => {
    const d = new Date()
    return d.getMonth() >= 6 ? d.getFullYear() + 1 : d.getFullYear()
  })()

  const [form, setForm] = useState<ExamMeta>({
    college_id: (() => {
      try {
        const q = new URLSearchParams(window.location.search).get('college');
        return q ? (Number(q) || q) : 0;
      } catch {
        return 0;
      }
    })(),
    branch: 'CSE',
    passout_year: defaultPassoutYear,
    section_ids: ['CSE-A'],
    section_id: 'CSE-A',
    batch_id: '',
    assigned_faculty_id: '',
    assigned_inspector_id: '',
    exam_name: '',
    code: '',
    subject: '',
    duration_minutes: 60,
    duration_type: 'section_timers',
    total_marks: 0,
    passing_marks: 0,
    start_time: (() => {
      const d = new Date(Date.now() - 5 * 60000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    })(),
    end_time: '',
    instructions: 'Read all questions carefully. Do not switch tabs or exit fullscreen during the assessment.',
    is_proctored: true,
    fullscreen_lock: true,
    tab_switch_detection: true,
    detect_no_face: true,
    detect_multiple_faces: true,
    detect_camera_off: true,
    is_randomized: true,
    shuffle_options: true,
    allow_reentry: true,
    watermark_show_exam_code: true,
    watermark_opacity: 0.1,
    is_leaderboard_public: false,
    max_violations: 3,
    grace_period_seconds: 0,
    no_face_points: 0,
    multi_face_points: 1,
    look_away_warnings_per_violation: 3,
    look_away_points: 1,
    camera_off_suspend_seconds: 3,
    section_meta: [],
  })

  const [questions, setQuestions] = useState<ParsedQuestion[]>([])

  // Load institutional colleges and staff on mount
  useEffect(() => {
    async function loadData() {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || ''
      try {
        const colRes = await axios.get(`${BASE}/api/colleges`)
        if (colRes.data?.colleges && colRes.data.colleges.length > 0) {
          setColleges(colRes.data.colleges)
          setForm(p => ({
            ...p,
            college_id: colRes.data.colleges[0].id
          }))
        } else {
          setColleges([])
          setForm(p => ({ ...p, college_id: 0 }))
        }
      } catch {
        setColleges([])
      }

      try {
        const staffRes = await axios.get(`${BASE}/api/admin/staff`, {
          headers: { Authorization: `Bearer ${token}` }
        })
        if (staffRes.data?.staff && staffRes.data.staff.length > 0) {
          setStaffList(staffRes.data.staff)
        } else {
          setStaffList([])
        }
      } catch {
        setStaffList([])
      }

      try {
        const hierRes = await getHierarchyOverview()
        if (hierRes.data?.success && Array.isArray(hierRes.data.sections)) {
          setHierarchySections(hierRes.data.sections)
        }
      } catch {
        // Preset fallback still active
      }
    }
    loadData()
  }, [])

  const canNext = () => {
    if (step === 1) return colleges.length > 0 && !!form.college_id
    if (step === 2) return !!form.branch
    if (step === 3) return form.passout_year > 2000
    if (step === 4) return form.section_ids.length > 0
    if (step === 5) return !!form.exam_name.trim() && !!form.code.trim() && form.duration_minutes > 0
    return true
  }

  const handleLaunch = async () => {
    if (!form.exam_name || !form.code) {
      setError('Exam title and code are required')
      return
    }
    const launchQuestions = questions.filter((q) => {
      if (q.valid === false) return false
      const isChoice = q.question_type !== 'coding' && q.question_type !== 'essay'
      return !isChoice || ['A', 'B', 'C', 'D'].includes(String(q.correct_answer || '').trim().toUpperCase())
    })
    const invalidActive = questions.filter((q) => {
      const isChoice = q.question_type !== 'coding' && q.question_type !== 'essay'
      return q.valid !== false && isChoice && !['A', 'B', 'C', 'D'].includes(String(q.correct_answer || '').trim().toUpperCase())
    })
    if (invalidActive.length > 0) {
      const firstBadIdx = questions.indexOf(invalidActive[0]) + 1
      setError(`Question #${firstBadIdx}${invalidActive[0].row_number ? ` (Row #${invalidActive[0].row_number})` : ''} has invalid answer key "${invalidActive[0].correct_answer}". Return to Step 5 and pick A–D or remove it.`)
      return
    }
    const missingDiagrams = launchQuestions.filter((q) => {
      const diag = String(q.diagram_url || '').trim()
      const hasValidDiag = Boolean(diag) && diag.toLowerCase() !== 'null' && diag.toLowerCase() !== 'undefined' && (/^(https?:\/\/\S+|data:image\/|\/[^\s]+)/i.test(diag))
      if (diag && !hasValidDiag) return true
      const qTxt = String(q.question_text || '')
      const needsDiag = String(q.question_type || '').toLowerCase() === 'diagram' ||
        /(\b(?:third|lower)\s+circle\b|\bmissing\s+(?:diagram|figure|image)\b|\b(?:refer\s+to|look\s+at|study|observe|from|in|based\s+on)\s+(?:the\s+)?(?:given\s+|following\s+|below\s+|above\s+|attached\s+)?(?:figure|diagram|fig\.?|image|picture|chart|graph|venn\s+diagram|pie\s+chart|bar\s+graph|circle\s+diagram)\b|\b(?:figure|diagram|image|chart|graph|venn\s+diagram|pie\s+chart|bar\s+graph)\s+(?:shown|given|provided|attached)\s+(?:below|above|here)\b)/i.test(qTxt)
      return needsDiag && !hasValidDiag
    })
    if (missingDiagrams.length > 0) {
      const badIdx = questions.indexOf(missingDiagrams[0]) + 1
      setError(`Question #${badIdx}${missingDiagrams[0].row_number ? ` (Row #${missingDiagrams[0].row_number})` : ''} references a diagram/image that is missing or invalid. Attach a valid diagram image in Step 5 before launching.`)
      return
    }
    setSubmitting(true)
    setError('')

    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || ''
      const resolvedStartIso = form.start_time ? new Date(form.start_time).toISOString() : new Date(Date.now() - 60000).toISOString()
      const resolvedEndIso = form.end_time ? new Date(form.end_time).toISOString() : new Date(Date.now() + 86400000 * 30).toISOString()
      const payload = {
        ...form,
        start_time: resolvedStartIso,
        end_time: resolvedEndIso,
        code: form.code.toUpperCase(),
        college_id: Number(form.college_id),
        branch: form.branch.toUpperCase(),
        passout_year: Number(form.passout_year),
        section_id: form.section_ids[0] || 'A',
        section_ids: form.section_ids,
        batch_id: form.batch_id || null,
        assigned_faculty_id: form.assigned_faculty_id || null,
        assigned_inspector_id: form.assigned_inspector_id || null,
        shuffle_questions: Boolean(form.is_randomized),
        shuffle_options: Boolean(form.shuffle_options),
        allow_reentry: Boolean(form.allow_reentry),
        watermark_show_exam_code: Boolean(form.watermark_show_exam_code),
        watermark_opacity: Number(form.watermark_opacity || 0.1),
        fullscreen_lock: Boolean(form.fullscreen_lock),
        tab_switch_detection: Boolean(form.tab_switch_detection),
        results_published: true,
        grace_period_seconds: Math.max(0, Number(form.grace_period_seconds || 0)),
        no_face_points: Math.max(0, Number(form.no_face_points ?? 0)),
        multi_face_points: Math.max(0, Number(form.multi_face_points ?? 1)),
        look_away_warnings_per_violation: Math.max(1, Number(form.look_away_warnings_per_violation || 3)),
        look_away_points: Math.max(0, Number(form.look_away_points ?? 1)),
        camera_off_suspend_seconds: Math.max(1, Number(form.camera_off_suspend_seconds || 3)),
        section_meta: form.section_meta || [],
        questions: launchQuestions,
      }

      // Submit to unified create-exam-wizard route
      const { data } = await axios.post(`${BASE}/api/admin/create-exam-wizard`, payload, {
        headers: { Authorization: `Bearer ${token}` }
      })

      setSuccess({
        code: form.code.toUpperCase(),
        examId: data.examId || data.examCode || form.code.toUpperCase(),
        questionsCount: data.questionsCount || questions.length,
      })
    } catch (err: any) {
      const msg = err.response?.data?.error || err.message || 'Failed to launch section-targeted exam'
      setError(msg)
    } finally {
      setSubmitting(false)
    }
  }

  /* ── Success Screen ── */
  if (success) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--color-bg, #050814)', position: 'relative' }}>
        <div style={{ position: 'fixed', inset: 0, zIndex: 0, pointerEvents: 'none', opacity: 0.05 }}>
          <FlightPathLines color="#10B981" opacity={1} count={12} className="" />
        </div>
        <div className="page-center" style={{ position: 'relative', zIndex: 1, padding: '40px 20px' }}>
          <motion.div
            initial={{ opacity: 0, scale: 0.88, y: 24 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            style={{ maxWidth: 540, width: '100%', margin: '0 auto' }}
          >
            <GlowCard glowColor="rgba(16,185,129,0.4)" style={{ textAlign: 'center', padding: 40 }}>
              <div style={{ display: 'inline-flex', padding: 18, borderRadius: '50%', background: 'rgba(16, 185, 129, 0.1)', marginBottom: 16 }}><IconRocket size={48} color="#10B981" /></div>
              <h2 style={{ fontFamily: 'var(--font-display, sans-serif)', fontSize: '1.8rem', fontWeight: 800, marginBottom: 6, color: '#f8fafc' }}>
                {startedNotice ? 'Exam Started & Live!' : 'Exam Published to Waiting Lobby!'}
              </h2>
              <p style={{ color: 'var(--color-text-muted, #94a3b8)', marginBottom: 20, fontSize: '0.88rem' }}>
                {startedNotice
                  ? startedNotice
                  : <><strong>{form.exam_name}</strong> is ready for Section(s) [{form.section_ids.join(', ')}] with {success.questionsCount} questions. Students can join the Waiting Lobby now; click <strong>Start Exam Now</strong> when ready to unlock timers.</>}
              </p>

              <div style={{
                padding: '20px', background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.3)',
                borderRadius: 12, marginBottom: 24,
              }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-faint, #64748b)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                  Targeted Candidate Code
                </div>
                <div style={{ fontFamily: 'monospace', fontSize: '2.4rem', fontWeight: 900, color: '#10B981', letterSpacing: '0.12em' }}>
                  {success.code}
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted, #94a3b8)', marginTop: 6 }}>
                  Target: <strong>{form.branch}</strong> · Passout <strong>{form.passout_year}</strong> · Section <strong>{form.section_ids.join(', ')}</strong>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                {!startedNotice && (
                  <MagneticButton
                    className="btn btn-success"
                    disabled={startingNow}
                    onClick={async () => {
                      setStartingNow(true)
                      setError('')
                      try {
                        await startExam(success.code, { allow_late_join: true })
                        setStartedNotice(`Start signal dispatched for ${success.code}! All waiting candidates are unlocked.`)
                      } catch (e: any) {
                        setError(e?.response?.data?.error || 'Could not start exam right now. Open Monitor Live to start.')
                      } finally {
                        setStartingNow(false)
                      }
                    }}
                  >
                    {startingNow ? 'Starting...' : 'Start Exam Now'}
                  </MagneticButton>
                )}
                <MagneticButton
                  className="btn btn-primary"
                  onClick={() => navigate(`/admin/monitor/${success.code}`)}
                >
                  Monitor Live
                </MagneticButton>
                <MagneticButton
                  className="btn btn-secondary"
                  onClick={() => navigate('/admin/exam-codes')}
                >
                  All Exam Codes
                </MagneticButton>
                <MagneticButton
                  className="btn btn-ghost"
                  onClick={() => {
                    setSuccess(null)
                    setStep(1)
                    setQuestions([])
                    setForm(p => ({ ...p, exam_name: '', code: '' }))
                  }}
                >
                  Create Another
                </MagneticButton>
              </div>
            </GlowCard>
          </motion.div>
        </div>
      </div>
    )
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-bg, #050814)', position: 'relative' }}>
      <div style={{ position: 'fixed', inset: 0, zIndex: 0, pointerEvents: 'none', opacity: 0.04 }}>
        <FlightPathLines color="#2B7FFF" opacity={1} count={8} className="" />
      </div>

      <div style={{ display: 'flex', minHeight: '100vh' }}>
        {/* Sidebar */}
        <AdminSidebar activeTab="create" />


        {/* Main Wizard Area */}
        <main className="admin-content" style={{ position: 'relative', zIndex: 1, maxWidth: 1080, width: '100%', padding: '32px 24px' }}>
          <div style={{ marginBottom: 24 }}>
            <h1 style={{ fontFamily: 'var(--font-display, sans-serif)', fontSize: '1.8rem', fontWeight: 800, marginBottom: 4, color: '#f8fafc' }}>
              <ShimmerText text="Create Section-Targeted Exam" shimmer={false} />
            </h1>
            <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.88rem', margin: 0 }}>
              Step-by-step targeting wizard: College → Branch → Passout Year → Section/Batch → Question Paper &amp; Staff Allocation
            </p>
          </div>

          <WizardSteps current={step} />

          <AnimatePresence>
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                className="alert alert-error" style={{ marginBottom: 16 }}
              >
                {error}
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              transition={{ duration: 0.25 }}
            >
              <GlowCard glowColor="rgba(43,127,255,0.2)" style={{ marginBottom: 24, padding: 28 }}>
                {step === 1 && (
                  <Step1College
                    colleges={colleges}
                    selectedCollegeId={form.college_id}
                    onSelect={id => setForm(p => ({ ...p, college_id: id }))}
                  />
                )}
                {step === 2 && (
                  <Step2Branch
                    selectedBranch={form.branch}
                    onSelect={branch => {
                      const cleanBranch = branch.trim().toUpperCase()
                      setForm(p => {
                        const remapped = cleanBranch && cleanBranch !== 'ALL'
                          ? [`${cleanBranch}-A`]
                          : ['A']
                        return {
                          ...p,
                          branch,
                          section_ids: remapped,
                          section_id: remapped[0],
                        }
                      })
                    }}
                  />
                )}
                {step === 3 && (
                  <Step3PassoutYear
                    passoutYear={form.passout_year}
                    onSelect={passout_year => setForm(p => ({ ...p, passout_year }))}
                  />
                )}
                {step === 4 && (() => {
                  const collegeScopedSecs = hierarchySections.filter(
                    s => Number(s.college_id) === Number(form.college_id)
                  )
                  const sectionChoices = buildSectionChoices(collegeScopedSecs, form.branch)
                  return (
                    <Step4SectionBatch
                      availableSections={sectionChoices}
                      selectedSections={form.section_ids}
                      selectedBatch={form.batch_id}
                      onToggleSection={sec => {
                        setForm(p => {
                          const exists = p.section_ids.includes(sec)
                          const nextSecs = exists
                            ? p.section_ids.filter(s => s !== sec)
                            : [...p.section_ids, sec]
                          return { ...p, section_ids: nextSecs, section_id: nextSecs[0] || sectionChoices[0] || 'A' }
                        })
                      }}
                      onSelectAllSections={() => {
                        const allSelected = sectionChoices.every(s => form.section_ids.includes(s))
                        const firstSec = sectionChoices[0] || 'A'
                        setForm(p => ({
                          ...p,
                          section_ids: allSelected ? [firstSec] : [...sectionChoices],
                          section_id: firstSec,
                        }))
                      }}
                      onSelectBatch={batch_id => setForm(p => ({ ...p, batch_id }))}
                    />
                  )
                })()}
                {step === 5 && (
                  <Step5QuestionPaper
                    form={form}
                    setForm={setForm}
                    questions={questions}
                    setQuestions={setQuestions}
                    staffList={staffList}
                    colleges={colleges}
                  />
                )}
                {step === 6 && (
                  <Step6Review
                    form={form}
                    colleges={colleges}
                    questions={questions}
                    staffList={staffList}
                  />
                )}
              </GlowCard>
            </motion.div>
          </AnimatePresence>

          {/* Navigation Controls */}
          <div style={{ display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
            <MagneticButton
              className="btn btn-ghost"
              onClick={() => step > 1 ? setStep(s => s - 1) : navigate('/admin/dashboard')}
            >
              {step > 1 ? '← Back' : 'Cancel'}
            </MagneticButton>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              {step === 6 && questions.filter(q => q.valid !== false).length === 0 && (
                <span style={{ fontSize: '0.78rem', color: '#fca5a5', fontWeight: 700 }}>
                  Add at least 1 valid question before launching this exam.
                </span>
              )}
              {step < 6 ? (
                <MagneticButton
                  className="btn btn-primary"
                  onClick={() => setStep(s => s + 1)}
                  disabled={!canNext()}
                >
                  Next Step →
                </MagneticButton>
              ) : (
                <MagneticButton
                  className="btn btn-success btn-lg"
                  onClick={handleLaunch}
                  disabled={submitting || !form.exam_name || !form.code || questions.filter(q => q.valid !== false).length === 0}
                  title={questions.filter(q => q.valid !== false).length === 0 ? 'Add at least 1 valid question before launching' : undefined}
                >
                  {submitting
                    ? <><span className="btn-spinner" /> Launching Exam<TypingDots /></>
                    : 'Launch Section-Targeted Exam'}
                </MagneticButton>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}

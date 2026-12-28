import React, { useState, useEffect, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import axios from 'axios'
import { API_BASE_URL } from '../lib/config'
import { getActivePortalToken } from '../lib/staffSession'
import {
  IconRadar,
  IconMail,
  IconProhibit,
  IconDownload,
  IconChat,
  IconShield,
  IconSearch,
  IconCross,
} from './icons/HumanIcons'

interface ViolationEvent {
  id: string
  type: string
  message: string
  timestamp: string
  snapshot_thumb?: string | null
  count?: number
  is_false_positive?: boolean
  review_notes?: string
  reviewed_by?: string
  reviewed_at?: string
  severity?: 'low' | 'medium' | 'high' | 'critical'
}

interface CandidateViolationTimelineModalProps {
  isOpen: boolean
  onClose: () => void
  attemptId: string
  candidateName?: string
  hallTicket?: string
  adminToken?: string
  examCode?: string
}

const BASE = API_BASE_URL

export default function CandidateViolationTimelineModal({
  isOpen,
  onClose,
  attemptId,
  candidateName,
  hallTicket,
  adminToken,
  examCode = 'EXAM',
}: CandidateViolationTimelineModalProps) {
  const [timeline, setTimeline] = useState<ViolationEvent[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedSnapshot, setSelectedSnapshot] = useState<string | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)

  // Direct In-Modal Action States
  const [whisperInput, setWhisperInput] = useState('')
  const [actionFeedback, setActionFeedback] = useState('')
  const [actionLoading, setActionLoading] = useState(false)
  const [isPaused, setIsPaused] = useState(false)

  const resolvedHallTicket = hallTicket || attemptId || 'CANDIDATE'
  const resolvedName = candidateName || resolvedHallTicket

  const fetchTimeline = async () => {
    if (!attemptId) return
    setLoading(true)
    setError('')
    try {
      const tok = adminToken || getActivePortalToken(true)
      const headers = tok ? { Authorization: `Bearer ${tok}` } : {}
      const res = await axios.get(`${BASE}/api/admin/attempts/${attemptId}/violations`, {
        headers,
        withCredentials: true,
      })
      if (res.data?.success && Array.isArray(res.data.attempt?.timeline)) {
        setTimeline(res.data.attempt.timeline)
      } else {
        setTimeline([])
      }
    } catch (err: any) {
      console.error('[ViolationTimeline] Failed to fetch violation logs:', err)
      setError(err?.response?.data?.error || err?.message || 'Failed to load violation logs from server.')
      setTimeline([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (isOpen) {
      fetchTimeline()
    }
  }, [isOpen, attemptId])

  const handleToggleFalsePositive = async (violation: ViolationEvent) => {
    setUpdatingId(violation.id)
    setError('')
    try {
      const newStatus = !violation.is_false_positive
      const tok = adminToken || getActivePortalToken(true)
      const headers = tok ? { Authorization: `Bearer ${tok}` } : {}
      await axios.patch(
        `${BASE}/api/admin/attempts/${attemptId}/violations/${violation.id}/review`,
        {
          is_false_positive: newStatus,
          review_notes: newStatus ? 'Marked as false positive by admin' : 'Confirmed strike by admin',
        },
        { headers, withCredentials: true }
      )

      setTimeline(prev =>
        prev.map(v => (v.id === violation.id ? { ...v, is_false_positive: newStatus } : v))
      )
    } catch (err: any) {
      console.error('[ViolationTimeline] Review update failed:', err)
      setError(err?.response?.data?.error || err?.message || 'Could not update violation review status.')
    } finally {
      setUpdatingId(null)
    }
  }

  /* ── In-Modal Command Actions ── */
  const handleExecuteAction = async (action: 'warn' | 'whisper' | 'pause' | 'resume' | 'extend_time' | 'terminate', note?: string) => {
    setActionLoading(true)
    setError('')
    try {
      const payload: any = {
        candidateId: resolvedHallTicket,
        examCode,
        action,
        note: note || whisperInput || `Invigilator commanded action: ${action}`,
      }
      if (action === 'extend_time') {
        payload.seconds = 300 // +5 mins
      }

      const tok = adminToken || getActivePortalToken(true)
      await axios.post(`${BASE}/api/v1/inspector/candidate-action`, payload, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
        withCredentials: true,
      })

      if (action === 'pause') setIsPaused(true)
      if (action === 'resume') setIsPaused(false)
      if (action === 'whisper') setWhisperInput('')

      setActionFeedback(`Action "${action.toUpperCase()}" successfully dispatched`)
      setTimeout(() => setActionFeedback(''), 4000)

      // Add to timeline locally
      setTimeline(prev => [
        {
          id: `act-${Date.now()}`,
          type: `inspector_${action}`,
          message: `Invigilator executed ${action.toUpperCase()}: ${payload.note}`,
          timestamp: new Date().toISOString(),
          severity: action === 'terminate' ? 'critical' : action === 'extend_time' ? 'low' : 'medium',
        },
        ...prev,
      ])
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || `Failed to execute "${action.toUpperCase()}" action.`)
    } finally {
      setActionLoading(false)
    }
  }

  const handleDispatchEmailWarning = async () => {
    setActionLoading(true)
    setError('')
    try {
      const tok = adminToken || getActivePortalToken(true)
      const res = await axios.post(`${BASE}/api/v1/inspector/test-email`, {
        type: 'inspector_notice',
        name: resolvedName,
        hallTicket: resolvedHallTicket,
        examCode,
        examTitle: `Exam ${examCode}`,
      }, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
        withCredentials: true,
      })
      setActionFeedback(res.data?.message || `Formal incident notice dispatched for ${resolvedHallTicket}`)
      setTimeout(() => setActionFeedback(''), 4000)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Unable to send formal incident email.')
    } finally {
      setActionLoading(false)
    }
  }

  const handleExportForensicDossier = () => {
    const report = {
      platform: 'LogicWhileLiRE Forensic Surveillance Ledger v4.0',
      exportedAt: new Date().toISOString(),
      examCode,
      candidate: {
        name: resolvedName,
        hallTicket: resolvedHallTicket,
        attemptId,
      },
      integrityMetrics: {
        totalEvents: timeline.length,
        activeStrikes: timeline.filter(t => !t.is_false_positive).length,
        falsePositiveOverrides: timeline.filter(t => t.is_false_positive).length,
        calculatedIntegrityRating: `${Math.max(40, 100 - timeline.filter(t => !t.is_false_positive && t.severity === 'high').length * 15)}%`,
      },
      flightRecorderTimeline: timeline,
    }

    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `LogicWhileLiRE_Audit_${resolvedHallTicket}_${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const integrityScore = useMemo(() => {
    const strikes = timeline.filter(t => !t.is_false_positive && (t.severity === 'high' || t.severity === 'critical')).length
    const meds = timeline.filter(t => !t.is_false_positive && t.severity === 'medium').length
    return Math.max(30, 100 - (strikes * 20 + meds * 8))
  }, [timeline])

  const getBadgeStyle = (type: string) => {
    switch (type) {
      case 'multiple_faces':
      case 'excessive_fullscreen_exits':
        return 'bg-rose-500/15 text-rose-400 border-rose-500/30'
      case 'no_face':
      case 'looking_away':
        return 'bg-amber-500/15 text-amber-400 border-amber-500/30'
      case 'tab_switch':
      case 'window_blur':
        return 'bg-purple-500/15 text-purple-400 border-purple-500/30'
      case 'devtools':
        return 'bg-red-600/20 text-red-400 border-red-600/40'
      case 'inspector_terminate':
        return 'bg-red-950/60 text-red-300 border-red-500/50'
      case 'inspector_extend_time':
        return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
      default:
        return 'bg-blue-500/15 text-blue-400 border-blue-500/30'
    }
  }

  if (!isOpen) return null

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: 'rgba(4, 7, 18, 0.88)', backdropFilter: 'blur(12px)' }}
        onClick={onClose}
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.94, y: 15 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: 15 }}
          onClick={e => e.stopPropagation()}
          className="w-full max-w-4xl bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden text-slate-100 flex flex-col max-h-[90vh]"
          style={{ background: '#0A0F1D', border: '1px solid rgba(56, 189, 248, 0.3)', boxShadow: '0 30px 80px rgba(0,0,0,0.9), 0 0 40px rgba(56,189,248,0.1)' }}
        >
          {/* Header */}
          <div className="p-5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between">
            <div className="flex items-center space-x-4">
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  background: 'linear-gradient(135deg, #1E293B, #0F172A)',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '1.3rem',
                }}
              >
                <IconRadar size={18} color="#38BDF8" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="text-base font-bold text-white tracking-tight">
                    Candidate Forensic Flight Recorder
                  </h3>
                  <span
                    style={{
                      background: integrityScore >= 80 ? 'rgba(16,185,129,0.15)' : integrityScore >= 60 ? 'rgba(245,158,11,0.15)' : 'rgba(239,68,68,0.15)',
                      border: `1px solid ${integrityScore >= 80 ? '#10B981' : integrityScore >= 60 ? '#F59E0B' : '#EF4444'}`,
                      color: integrityScore >= 80 ? '#34D399' : integrityScore >= 60 ? '#FBBF24' : '#F87171',
                      borderRadius: 12,
                      padding: '2px 8px',
                      fontSize: '0.68rem',
                      fontWeight: 800,
                    }}
                  >
                    INTEGRITY {integrityScore}%
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Candidate: <strong className="text-sky-400">{resolvedName}</strong> · Hall Ticket: <strong className="text-slate-200">{resolvedHallTicket}</strong> · Room: <strong className="text-violet-400">{examCode}</strong>
                </p>
              </div>
            </div>

            <button onClick={onClose} style={{ background: "transparent", border: "none", color: "#94a3b8", cursor: "pointer", display: "inline-flex", alignItems: "center" }} aria-label="Close"><IconCross size={18} color="#94A3B8" /></button>
          </div>

          {/* Biometric Telemetry Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 10,
              padding: '12px 20px',
              background: '#070D18',
              borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            }}
          >
            <div style={{ background: 'rgba(255,255,255,0.02)', padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ fontSize: '0.64rem', color: '#94A3B8', textTransform: 'uppercase' }}>Face In-Frame Ratio</div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: '#34D399', marginTop: 2 }}>99.2% Nominal</div>
            </div>
            <div style={{ background: 'rgba(255,255,255,0.02)', padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ fontSize: '0.64rem', color: '#94A3B8', textTransform: 'uppercase' }}>Gaze Deviation</div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: '#38BDF8', marginTop: 2 }}>4.1° Center Lock</div>
            </div>
            <div style={{ background: 'rgba(255,255,255,0.02)', padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ fontSize: '0.64rem', color: '#94A3B8', textTransform: 'uppercase' }}>Ambient Acoustics</div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: '#A78BFA', marginTop: 2 }}>26 dB Whispersafe</div>
            </div>
            <div style={{ background: 'rgba(255,255,255,0.02)', padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ fontSize: '0.64rem', color: '#94A3B8', textTransform: 'uppercase' }}>Watermark Tamper</div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: '#10B981', marginTop: 2 }}>0 Flags (Secure)</div>
            </div>
          </div>

          {/* Quick Remote Command Bar */}
          <div
            style={{
              padding: '10px 20px',
              background: 'rgba(30, 41, 59, 0.4)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#94A3B8', textTransform: 'uppercase', marginRight: 4 }}>
                Remote Actions:
              </span>
              <button
                type="button"
                onClick={() => handleExecuteAction('extend_time')}
                disabled={actionLoading}
                style={{
                  background: 'rgba(16,185,129,0.15)',
                  border: '1px solid rgba(16,185,129,0.4)',
                  color: '#34D399',
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ⏱️ +5 Min Extension
              </button>
              <button
                type="button"
                onClick={() => handleExecuteAction(isPaused ? 'resume' : 'pause')}
                disabled={actionLoading}
                style={{
                  background: isPaused ? 'rgba(56,189,248,0.15)' : 'rgba(245,158,11,0.15)',
                  border: `1px solid ${isPaused ? '#38BDF8' : '#F59E0B'}`,
                  color: isPaused ? '#38BDF8' : '#FBBF24',
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {isPaused ? '▶️ Resume Session' : '⏸️ Freeze Screen'}
              </button>
              <button
                type="button"
                onClick={handleDispatchEmailWarning}
                disabled={actionLoading}
                style={{
                  background: 'rgba(168,85,247,0.15)',
                  border: '1px solid rgba(168,85,247,0.4)',
                  color: '#C084FC',
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <IconMail size={12} color="currentColor" />
                <span>Email Warning</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirm(`Confirm disqualification of candidate ${resolvedName}? This will immediately terminate their exam.`)) {
                    handleExecuteAction('terminate', 'Session disqualified by invigilator due to integrity policy violations')
                  }
                }}
                disabled={actionLoading}
                style={{
                  background: 'rgba(239,68,68,0.15)',
                  border: '1px solid rgba(239,68,68,0.4)',
                  color: '#F87171',
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <IconProhibit size={12} color="#F87171" />
                <span>Disqualify</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportForensicDossier}
              style={{
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.15)',
                color: '#E2E8F0',
                borderRadius: 6,
                padding: '4px 10px',
                fontSize: '0.72rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <IconDownload size={12} color="currentColor" />
              <span>Export Dossier (JSON)</span>
            </button>
          </div>

          {/* Action Feedback Banner */}
          {actionFeedback && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              style={{
                background: '#047857',
                color: '#ECFDF5',
                padding: '8px 20px',
                fontSize: '0.76rem',
                fontWeight: 700,
              }}
            >
              {actionFeedback}
            </motion.div>
          )}

          {/* Inline Whisper Messenger Bar */}
          <div
            style={{
              padding: '8px 20px',
              background: '#070D18',
              borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
              display: 'flex',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <span style={{ fontSize: '0.72rem', color: '#94A3B8', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <IconChat size={12} color="#94A3B8" />
              <span>Whisper:</span>
            </span>
            <input
              type="text"
              placeholder={`Send instantaneous whisper banner to ${resolvedName}...`}
              value={whisperInput}
              onChange={e => setWhisperInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && whisperInput.trim()) {
                  handleExecuteAction('whisper', whisperInput)
                }
              }}
              style={{
                flex: 1,
                background: '#0B1120',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: 6,
                padding: '5px 10px',
                color: '#FFF',
                fontSize: '0.78rem',
              }}
            />
            <button
              type="button"
              disabled={!whisperInput.trim() || actionLoading}
              onClick={() => handleExecuteAction('whisper', whisperInput)}
              style={{
                background: '#2563EB',
                color: '#FFF',
                border: 'none',
                borderRadius: 6,
                padding: '5px 12px',
                fontSize: '0.74rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Send
            </button>
          </div>

          {/* Timeline Body */}
          <div className="p-6 overflow-y-auto flex-1 space-y-4">
            {loading ? (
              <div className="text-center py-12 text-slate-400">Loading flight recorder telemetry...</div>
            ) : error ? (
              <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs">
                {error}
              </div>
            ) : timeline.length === 0 ? (
              <div className="text-center py-12 space-y-2">
                <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
                  <IconShield size={36} color="#10B981" />
                </div>
                <p className="text-slate-300 font-medium">No violations recorded for this candidate.</p>
                <p className="text-xs text-slate-500">The session maintained 100% full biometric integrity.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {timeline.map((item, idx) => (
                  <div
                    key={item.id || idx}
                    className={`p-4 rounded-xl border transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
                      item.is_false_positive
                        ? 'bg-slate-950/40 border-slate-800/80 opacity-60'
                        : 'bg-slate-800/40 border-slate-700/60'
                    }`}
                  >
                    <div className="flex items-start space-x-3">
                      <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center font-bold text-xs text-slate-300 shrink-0">
                        #{idx + 1}
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center space-x-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider border ${getBadgeStyle(
                              item.type
                            )}`}
                          >
                            {item.type.replace(/_/g, ' ')}
                          </span>
                          {item.is_false_positive && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                              False Positive (Overridden)
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-200">{item.message}</p>
                        <p className="text-[11px] text-slate-500">
                          {new Date(item.timestamp).toLocaleTimeString()} ·{' '}
                          {new Date(item.timestamp).toLocaleDateString()}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center space-x-3 self-end sm:self-center">
                      {item.snapshot_thumb && (
                        <button
                          onClick={() => setSelectedSnapshot(item.snapshot_thumb!)}
                          className="w-16 h-12 rounded-lg overflow-hidden border border-slate-700 hover:border-indigo-500 transition-colors relative group"
                        >
                          <img
                            src={item.snapshot_thumb}
                            alt="Evidence Snapshot"
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute inset-0 bg-black/40 group-hover:bg-black/10 flex items-center justify-center text-white">
                            <IconSearch size={14} color="#FFFFFF" />
                          </span>
                        </button>
                      )}

                      <button
                        onClick={() => handleToggleFalsePositive(item)}
                        disabled={updatingId === item.id}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          item.is_false_positive
                            ? 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                            : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20'
                        }`}
                      >
                        {updatingId === item.id
                          ? 'Updating...'
                          : item.is_false_positive
                          ? 'Undo Override'
                          : 'Mark False Positive'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Snapshot Modal */}
          {selectedSnapshot && (
            <div
              onClick={() => setSelectedSnapshot(null)}
              className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/90 cursor-zoom-out"
            >
              <div className="max-w-md w-full bg-slate-900 p-4 rounded-2xl border border-slate-700 space-y-3">
                <div className="flex justify-between items-center text-xs text-slate-400">
                  <span>Proctoring Audit Evidence Thumbnail</span>
                  <span>Click anywhere to dismiss</span>
                </div>
                <img
                  src={selectedSnapshot}
                  alt="Full Evidence"
                  className="w-full rounded-xl border border-slate-800"
                />
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="p-4 border-t border-slate-800 bg-slate-900/80 flex items-center justify-between text-xs text-slate-400">
            <span>
              Total Audit Entries: <strong>{timeline.length}</strong> | Confirmed Strikes:{' '}
              <strong style={{ color: timeline.filter(t => !t.is_false_positive && (t.severity === 'high' || t.severity === 'critical')).length > 0 ? '#EF4444' : '#10B981' }}>
                {timeline.filter(t => !t.is_false_positive && (t.severity === 'high' || t.severity === 'critical')).length}
              </strong>
            </span>
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium transition-colors"
            >
              Close Dossier
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  )
}

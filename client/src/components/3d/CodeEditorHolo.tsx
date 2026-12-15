import { useRef, useState, useCallback, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import axios from 'axios'
import { API_BASE_URL } from '../../lib/config'
import HoloScan from './HoloScan'
import MagneticButton from './MagneticButton'
import TypingDots from './TypingDots'
import { IconClipboard, IconCheck, IconCross, IconFlash } from '../icons/HumanIcons'

const BASE = API_BASE_URL

const LANGUAGES = [
  { id: 'python',     label: 'Python 3',   ext: '.py',   comment: '# Write your solution in Python 3\nimport sys\n\ndef solve():\n    lines = sys.stdin.read().splitlines()\n    if not lines: return\n    # Implement logic and print expected output\n    print("True")\n\nif __name__ == "__main__":\n    solve()\n' },
  { id: 'javascript', label: 'JavaScript', ext: '.js',   comment: '// Write your solution in JavaScript (Node.js)\nconst fs = require("fs");\nconst input = fs.readFileSync(0, "utf-8").trim();\n\nconsole.log("True");\n' },
  { id: 'c++',        label: 'C++',        ext: '.cpp',  comment: '#include <iostream>\n#include <string>\nusing namespace std;\n\nint main() {\n    string s;\n    if (cin >> s) {\n        cout << "True" << endl;\n    }\n    return 0;\n}\n' },
  { id: 'java',       label: 'Java',       ext: '.java', comment: 'import java.util.Scanner;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        System.out.println("True");\n    }\n}\n' },
  { id: 'c',          label: 'C',          ext: '.c',    comment: '#include <stdio.h>\n\nint main() {\n    printf("True\\n");\n    return 0;\n}\n' },
  { id: 'go',         label: 'Go',         ext: '.go',   comment: 'package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("True")\n}\n' },
  { id: 'rust',       label: 'Rust',       ext: '.rs',   comment: 'fn main() {\n    println!("True");\n}\n' },
]

interface TestResult {
  id?: string
  passed: boolean
  input?: string
  expected?: string
  actual?: string
  stderr?: string
  error_type?: 'compile_error' | 'runtime_error' | 'timeout' | 'memory_limit' | null
  marks?: number
}

interface RunResult {
  output: string
  stderr?: string
  hasError?: boolean
  errorType?: 'compile_error' | 'runtime_error' | 'timeout' | 'memory_limit' | null
  verdict?: string
  results?: TestResult[]
  passed?: number
  total?: number
  score?: number
  maxScore?: number
}

interface CodeEditorHoloProps {
  value?: string
  starterCode?: string
  challengeTitle?: string
  onChange?: (val: string) => void
  language?: string
  readOnly?: boolean
  height?: number
  placeholder?: string
  questionId?: string
  testCases?: Array<{ id: string; input_text: string; is_hidden: boolean; expected_output?: string; marks?: number }>
  onRunComplete?: (result: RunResult) => void
  onTestPass?: (earnedScore: number, maxScore: number) => void
  showRunButton?: boolean
}

/* ── Syntax token highlight colours (simple) ─────── */
const KEYWORDS: Record<string, string[]> = {
  python:     ['def', 'class', 'return', 'import', 'from', 'if', 'else', 'elif', 'for', 'while', 'in', 'not', 'and', 'or', 'True', 'False', 'None', 'print', 'len', 'range'],
  javascript: ['function', 'const', 'let', 'var', 'return', 'if', 'else', 'for', 'while', 'class', 'import', 'export', 'default', 'new', 'this', 'console'],
  'c++':      ['int', 'void', 'return', 'include', 'using', 'namespace', 'std', 'cout', 'cin', 'endl', 'class', 'public', 'private', 'if', 'else', 'for', 'while'],
}

export default function CodeEditorHolo({
  value: controlledValue,
  starterCode = '',
  challengeTitle,
  onChange,
  language: initialLang = 'python',
  readOnly = false,
  height = 360,
  placeholder,
  questionId,
  testCases = [],
  onRunComplete,
  onTestPass,
  showRunButton = true,
}: CodeEditorHoloProps) {
  const [internalCode, setInternalCode] = useState(starterCode || controlledValue || '')

  useEffect(() => {
    if (starterCode) {
      setInternalCode(starterCode)
    }
  }, [starterCode])

  const value = controlledValue !== undefined ? controlledValue : internalCode
  const [selectedLang, setSelectedLang] = useState(initialLang)
  const [lineCount, setLineCount] = useState(value.split('\n').length || 1)
  const [cursorLine, setCursorLine] = useState(1)
  const [runResult, setRunResult] = useState<RunResult | null>(null)
  const [running, setRunning] = useState(false)
  const [outputVisible, setOutputVisible] = useState(false)
  const [showCustomStdin, setShowCustomStdin] = useState(false)
  const [customStdin, setCustomStdin] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const lineNumRef  = useRef<HTMLDivElement>(null)

  const lang = LANGUAGES.find(l => l.id === selectedLang) || LANGUAGES[0]

  /* ── Sync line numbers scroll ── */
  const syncScroll = () => {
    if (textareaRef.current && lineNumRef.current) {
      lineNumRef.current.scrollTop = textareaRef.current.scrollTop
    }
  }

  /* ── Handle code change ── */
  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    if (controlledValue === undefined) {
      setInternalCode(val)
    }
    onChange?.(val)
    const lines = val.split('\n').length
    setLineCount(lines)
    setCursorLine(val.slice(0, e.target.selectionStart).split('\n').length)
  }, [onChange, controlledValue])

  /* ── Handle special keys ── */
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = textareaRef.current!
    const start = ta.selectionStart
    const end   = ta.selectionEnd

    if (e.key === 'Tab') {
      e.preventDefault()
      const indent = '  '
      const newVal = value.slice(0, start) + indent + value.slice(end)
      onChange?.(newVal)
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + indent.length
      })
    }

    // Auto-close brackets
    const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" }
    if (PAIRS[e.key] && start === end) {
      e.preventDefault()
      const newVal = value.slice(0, start) + e.key + PAIRS[e.key] + value.slice(end)
      onChange?.(newVal)
      requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = start + 1 })
    }
  }, [value, onChange])

  /* ── Switch language — inject boilerplate ── */
  const switchLanguage = (langId: string) => {
    setSelectedLang(langId)
    const l = LANGUAGES.find(l => l.id === langId)
    if (l && (!value || value.trim() === '' || value === lang.comment)) {
      onChange?.(l.comment)
      setLineCount(l.comment.split('\n').length)
    }
  }

  /* ── Run code via /api/execute ── */
  const runExecution = useCallback(async (mode: 'tests' | 'stdin') => {
    if (!value.trim() || running) return
    setRunning(true)
    setRunResult(null)
    setOutputVisible(true)

    try {
      const authToken =
        localStorage.getItem('student_token') ||
        sessionStorage.getItem('student_token') ||
        localStorage.getItem('admin_token') ||
        sessionStorage.getItem('admin_token') ||
        ''
      const payload =
        mode === 'stdin'
          ? { language: selectedLang, code: value, testCases: [], stdin: customStdin, questionId }
          : { language: selectedLang, code: value, testCases: testCases || [], questionId }
      const { data } = await axios.post(
        `${BASE}/api/execute`,
        payload,
        authToken ? { headers: { Authorization: `Bearer ${authToken}` } } : undefined
      )

      const result: RunResult = {
        output:  data.output || data.stdout || '',
        stderr:  data.stderr || data.error || '',
        hasError: data.hasError || !!data.stderr,
        errorType: data.error_type || null,
        verdict:  data.verdict || (mode === 'stdin' ? 'Executed' : 'Accepted'),
        results:  data.results || [],
        passed:   data.passed,
        total:    data.total,
        score:    data.score,
        maxScore: data.maxScore,
      }
      setRunResult(result)
      onRunComplete?.(result)
      if (mode === 'tests' && result.passed && result.passed > 0) {
        onTestPass?.(result.score || result.passed * 10, result.maxScore || (result.total || 1) * 10)
      }
    } catch (err) {
      const msg = axios.isAxiosError(err)
        ? err.response?.data?.error || err.response?.data?.message || err.message
        : 'Compiler execution failed on server'
      const result: RunResult = { output: '', stderr: String(msg), hasError: true, verdict: 'Error' }
      setRunResult(result)
      onRunComplete?.(result)
    } finally {
      setRunning(false)
    }
  }, [value, selectedLang, testCases, customStdin, questionId, running, onRunComplete, onTestPass])

  const handleRun = useCallback(() => {
    void runExecution(showCustomStdin && !(testCases && testCases.length > 0) ? 'stdin' : 'tests')
  }, [runExecution, showCustomStdin, testCases])

  /* ── Keyboard shortcut: Ctrl+Enter ── */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && showRunButton) {
        handleRun()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleRun, showRunButton])

  const verdictColor = (v?: string) => {
    if (!v || v === 'Accepted') return '#10B981'
    if (v === 'Partial') return '#F59E0B'
    return '#EF4444'
  }

  const lines = Math.max(lineCount, Math.ceil((height - 40) / 21))

  return (
    <div className="code-editor-holo" style={{ height: outputVisible && runResult ? 'auto' : height }}>
      <HoloScan color="#2B7FFF" />

      {/* ─── Top bar ─── */}
      <div className="code-editor-topbar">
        {/* Traffic lights */}
        <div className="code-editor-dot" style={{ background: '#EF4444' }} />
        <div className="code-editor-dot" style={{ background: '#F59E0B' }} />
        <div className="code-editor-dot" style={{ background: '#10B981' }} />

        {/* Optional Challenge Title Badge */}
        {challengeTitle && (
          <div style={{ marginLeft: 10, fontSize: '0.74rem', fontWeight: 700, color: '#93C5FD', display: 'flex', alignItems: 'center', gap: 6 }}>
            <IconFlash size={13} color="#93C5FD" />
            <span>{challengeTitle}</span>
          </div>
        )}

        {/* Language tabs */}
        <div style={{ flex: 1, display: 'flex', gap: 2, marginLeft: 12 }}>
          {LANGUAGES.map(l => (
            <motion.button
              key={l.id}
              onClick={() => switchLanguage(l.id)}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              style={{
                padding: '3px 10px', borderRadius: 4,
                fontSize: '0.72rem', fontWeight: 600,
                border: '1px solid',
                borderColor: selectedLang === l.id ? 'rgba(43,127,255,0.5)' : 'transparent',
                background: selectedLang === l.id ? 'rgba(43,127,255,0.15)' : 'transparent',
                color: selectedLang === l.id ? '#60a5fa' : 'var(--color-text-faint)',
                cursor: 'pointer', transition: 'all 0.2s ease',
              }}
            >
              {l.label}
            </motion.button>
          ))}
        </div>

        {/* Cursor position */}
        <span style={{ fontSize: '0.68rem', color: 'var(--color-text-faint)', fontFamily: 'var(--font-mono)', marginLeft: 8 }}>
          Ln {cursorLine}
        </span>

        {/* Run shortcut hint */}
        {showRunButton && (
          <span style={{ fontSize: '0.65rem', color: 'var(--color-text-faint)', marginLeft: 8 }}>
            Ctrl+↵
          </span>
        )}
      </div>

      {/* ─── Editor body ─── */}
      <div style={{ display: 'flex', height: height - 40, overflow: 'hidden' }}>

        {/* Line numbers */}
        <div
          ref={lineNumRef}
          style={{
            width: 48, flexShrink: 0,
            background: 'rgba(0,0,0,0.25)',
            borderRight: '1px solid rgba(255,255,255,0.06)',
            overflowY: 'hidden',
            paddingTop: 12,
            userSelect: 'none',
          }}
        >
          {Array.from({ length: lines }, (_, i) => i + 1).map(n => (
            <div
              key={n}
              style={{
                height: 21, lineHeight: '21px',
                paddingRight: 12, textAlign: 'right',
                fontSize: '0.72rem', fontFamily: 'var(--font-mono)',
                color: n === cursorLine
                  ? '#60a5fa' : 'rgba(255,255,255,0.18)',
                transition: 'color 0.1s',
              }}
            >
              {n}
            </div>
          ))}
        </div>

        {/* Textarea */}
        <div style={{ flex: 1, position: 'relative', overflow: 'auto' }}>
          <textarea
            ref={textareaRef}
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onScroll={syncScroll}
            onClick={() => {
              if (textareaRef.current)
                setCursorLine(value.slice(0, textareaRef.current.selectionStart).split('\n').length)
            }}
            onKeyUp={() => {
              if (textareaRef.current)
                setCursorLine(value.slice(0, textareaRef.current.selectionStart).split('\n').length)
            }}
            readOnly={readOnly}
            placeholder={placeholder || lang.comment}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            style={{
              width: '100%', minHeight: '100%',
              padding: '12px 16px',
              background: 'transparent', border: 'none', outline: 'none',
              resize: 'none',
              fontFamily: 'var(--font-mono)', fontSize: '0.88rem', lineHeight: '21px',
              color: '#e2e8f0', caretColor: '#2B7FFF',
              tabSize: 2,
            }}
          />
        </div>
      </div>

      {/* ─── Custom Stdin Input Drawer ─── */}
      {showRunButton && showCustomStdin && (
        <div style={{
          borderTop: '1px solid rgba(56, 189, 248, 0.22)',
          padding: '8px 12px',
          background: 'rgba(15, 23, 42, 0.85)',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Custom Input (stdin)
            </span>
            <button
              type="button"
              onClick={() => { void runExecution('stdin') }}
              disabled={running || !value.trim()}
              style={{
                background: 'rgba(56, 189, 248, 0.16)',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                color: '#7DD3FC',
                borderRadius: 6,
                padding: '3px 10px',
                fontSize: '0.72rem',
                fontWeight: 700,
                cursor: running ? 'not-allowed' : 'pointer',
              }}
            >
              ▶ Run Custom Stdin
            </button>
          </div>
          <textarea
            value={customStdin}
            onChange={e => setCustomStdin(e.target.value)}
            rows={2}
            placeholder="Enter sample stdin input lines here (e.g. test input for manual compiler testing)..."
            style={{
              width: '100%',
              background: '#090d16',
              color: '#e2e8f0',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 6,
              padding: '6px 9px',
              fontFamily: 'var(--font-mono)',
              fontSize: '0.78rem',
              resize: 'vertical',
            }}
          />
        </div>
      )}

      {/* ─── Run bar ─── */}
      {showRunButton && (
        <div style={{
          borderTop: '1px solid rgba(255,255,255,0.06)',
          padding: '8px 12px',
          display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
          background: 'rgba(0,0,0,0.2)',
        }}>
          <MagneticButton
            className="btn btn-success btn-sm"
            onClick={handleRun}
            disabled={running || !value.trim()}
            style={{ minWidth: 110 }}
          >
            {running
              ? <><span className="btn-spinner" style={{ width: 12, height: 12, borderWidth: 1.5 }} /> Running<TypingDots /></>
              : (testCases.length > 0 ? '▶ Run Test Cases' : '▶ Run Code')}
          </MagneticButton>

          <button
            type="button"
            onClick={() => setShowCustomStdin(s => !s)}
            style={{
              background: showCustomStdin ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              color: showCustomStdin ? '#7DD3FC' : '#94A3B8',
              borderRadius: 6,
              padding: '4px 10px',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {showCustomStdin ? 'Hide Stdin' : '+ Custom Stdin'}
          </button>

          {testCases.length > 0 && (
            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)' }}>
              {testCases.filter(t => !t.is_hidden).length} public · {testCases.filter(t => t.is_hidden).length} hidden test cases
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              if (starterCode) {
                setInternalCode(starterCode)
                onChange?.(starterCode)
              }
            }}
            title="Reset to starter boilerplate"
            style={{
              background: 'transparent',
              border: '1px solid rgba(255,255,255,0.12)',
              color: 'var(--color-text-faint)',
              borderRadius: 6,
              padding: '4px 10px',
              fontSize: '0.72rem',
              cursor: 'pointer',
            }}
          >
            ↺ Reset
          </button>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(value)
            }}
            title="Copy code to clipboard"
            style={{
              background: 'transparent',
              border: '1px solid rgba(255,255,255,0.12)',
              color: 'var(--color-text-faint)',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 10px',
              fontSize: '0.72rem',
              cursor: 'pointer',
            }}
          >
            <IconClipboard size={12} color="currentColor" />
            <span>Copy</span>
          </button>

          <div style={{ flex: 1 }} />

          {runResult?.verdict && (
            <motion.div
              key={runResult.verdict}
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              style={{
                padding: '3px 12px', borderRadius: 999,
                background: verdictColor(runResult.verdict) + '18',
                border: `1px solid ${verdictColor(runResult.verdict)}44`,
                color: verdictColor(runResult.verdict),
                fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.04em',
                display: 'inline-flex', alignItems: 'center', gap: 6,
              }}
            >
              {runResult.verdict === 'Accepted' ? (
                <IconCheck size={12} color="#10B981" />
              ) : runResult.verdict === 'Partial' ? (
                <IconFlash size={12} color="#F59E0B" />
              ) : (
                <IconCross size={12} color="#EF4444" />
              )}
              <span>{runResult.verdict}</span>
            </motion.div>
          )}
        </div>
      )}

      {/* ─── Output panel ─── */}
      <AnimatePresence>
        {outputVisible && runResult && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            style={{ overflow: 'hidden', borderTop: '1px solid rgba(255,255,255,0.06)' }}
          >
            <div style={{
              background: '#0d1117', padding: '12px 16px',
              fontFamily: 'var(--font-mono)', fontSize: '0.82rem',
              maxHeight: 240, overflowY: 'auto',
            }}>
              {/* Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                  Output
                </span>
                <button
                  onClick={() => { setOutputVisible(false); setRunResult(null) }}
                  style={{ background: 'none', border: 'none', color: 'var(--color-text-faint)', cursor: 'pointer', fontSize: '0.9rem', padding: '0 4px' }}
                >
                  ×
                </button>
              </div>

              {/* Test case results */}
              {runResult.results && runResult.results.length > 0 ? (
                <div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, color: verdictColor(runResult.verdict) }}>
                      {runResult.passed}/{runResult.total} passed
                    </span>
                    {runResult.maxScore !== undefined && (
                      <span style={{ color: 'var(--color-text-faint)', fontSize: '0.75rem' }}>
                        · {runResult.score}/{runResult.maxScore} marks
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {runResult.results.map((r, i) => (
                      <motion.div
                        key={i}
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: i * 0.05 }}
                        style={{
                          padding: '8px 10px', borderRadius: 6,
                          background: r.passed ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.08)',
                          border: `1px solid ${r.passed ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)'}`,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: r.input ? 4 : 0 }}>
                          <span style={{ color: r.passed ? '#10B981' : '#EF4444', fontWeight: 700 }}>
                            {r.passed ? 'Passed' : 'Failed'} · Test {i + 1}
                          </span>
                          {r.marks !== undefined && (
                            <span style={{ color: r.passed ? '#10B981' : 'var(--color-text-faint)', fontSize: '0.72rem' }}>
                              {r.passed ? r.marks : 0}/{r.marks}m
                            </span>
                          )}
                        </div>
                        {r.input && r.input !== '[hidden]' && (
                          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8, fontSize: '0.74rem' }}>
                              <div style={{ background: 'rgba(0,0,0,0.35)', padding: '6px 8px', borderRadius: 5, border: '1px solid rgba(255,255,255,0.08)' }}>
                                <span style={{ color: 'var(--color-text-faint)', fontSize: '0.68rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Standard Input</span>
                                <code style={{ color: '#93c5fd', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>{r.input}</code>
                              </div>
                              <div style={{ background: 'rgba(0,0,0,0.35)', padding: '6px 8px', borderRadius: 5, border: '1px solid rgba(16,185,129,0.2)' }}>
                                <span style={{ color: '#86efac', fontSize: '0.68rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700 }}>Expected Ground Truth</span>
                                <code style={{ color: '#86efac', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>{r.expected}</code>
                              </div>
                            </div>
                            {!r.passed && (
                              <div style={{ background: 'rgba(239,68,68,0.12)', padding: '6px 8px', borderRadius: 5, border: '1px solid rgba(239,68,68,0.35)', fontSize: '0.74rem' }}>
                                <span style={{ color: '#fca5a5', fontSize: '0.68rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700 }}>Actual Execution Output (Diff Mismatch)</span>
                                <code style={{ color: '#f87171', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>{r.actual || '(no output)'}</code>
                              </div>
                            )}
                          </div>
                        )}
                      </motion.div>
                    ))}
                  </div>
                </div>
              ) : (
                /* Plain output */
                <pre style={{
                  margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                  color: runResult.hasError ? '#fca5a5' : '#86efac',
                  lineHeight: 1.6,
                }}>
                  {runResult.stderr || runResult.output || '(no output)'}
                </pre>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

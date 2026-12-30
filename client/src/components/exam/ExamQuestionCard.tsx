import React, { useEffect, useState, useMemo } from 'react'
import { motion } from 'framer-motion'
import { IconCode, IconLock, IconTarget, IconCross, IconCheck } from '../icons/HumanIcons'

interface Question {
  id: string | number
  text: string
  options?: string[]
  type?: 'mcq' | 'code' | 'aptitude' | 'essay' | 'diagram'
  topic?: string
  starter_code?: string
  code?: string
  diagram_url?: string | null
  image_url?: string | null
  word_limit_min?: number
  word_limit_max?: number
}

interface ExamQuestionCardProps {
  question: Question
  onOptionSelect?: (optionIdx: number) => void
  onClearSelection?: () => void
  selectedOption?: number | null
  essayValue?: string
  onEssayChange?: (val: string) => void
  questionIndex: number
  sector?: { name: string; color: string }
  fontSizeScale?: 'normal' | 'large' | 'xl'
}

function detectLanguage(code: string): string {
  if (/(?:^|\n)\s*(?:Set\s+[a-zA-Z_]\w*\s*=|Declare\s+[a-zA-Z_]|Integer\s+[a-zA-Z_]|Function\s+[a-zA-Z_]\w*\s*\(|Procedure\s+[a-zA-Z_]|End\s+(?:If|For|While|Function|Procedure))\b/i.test(code)) return 'Pseudocode'
  if (/\b(def\s+[a-zA-Z_]\w*\s*\(|elif\b|print\s*\(|range\s*\(|__init__|import\s+numpy)\b/.test(code)) return 'Python'
  if (/\b(console\.log|const\s+|let\s+|function\s*\(|=>)\b/.test(code)) return 'JavaScript'
  if (/\b(public\s+static|System\.out\.println)\b/.test(code)) return 'Java'
  if (/\b(#include|<iostream>|std::cout)\b/.test(code)) return 'C++'
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*\b(FROM|INTO|SET|WHERE)\b/im.test(code)) return 'SQL'
  return 'Code'
}

function isPseudocodeStartLine(line: string): boolean {
  const t = line.trim()
  if (/^(?:Function|Procedure|Algorithm|Subroutine)\s+[a-zA-Z_]\w*\s*\(/i.test(t)) return true
  if (/^Set\s+[a-zA-Z_]\w*(?:\s*\[[^\]]+\])?\s*(?:,\s*[a-zA-Z_]\w*\s*)*=/i.test(t)) return true
  if (/^(?:Declare|Integer|Float|Boolean|String)\s+[a-zA-Z_]\w*(?:\s*[,=]|$)/i.test(t)) return true
  if (/^(?:For|While)\s+[a-zA-Z_]\w*\s*=|\bEnd\s+(?:Function|Procedure|If|For|While)\b/i.test(t)) return true
  if (/^(?:Print|Display|Output|Return)\s+[a-zA-Z_"\d(']/i.test(t) && !/^(?:Display|Print|Output|Return)\s+(?:the|a|an|this|that|your|all|each|how|what)\b/i.test(t) && !/[.!?]$/.test(t)) return true
  return false
}

function looksLikeCode(str: string): boolean {
  if (!str || str.trim().length < 6) return false
  const firstLine = str.split('\n')[0] || ''
  if (isPseudocodeStartLine(firstLine)) return true
  const codePatterns = [
    /(?:^|\n)\s*(?:def|class|function)\s+[a-zA-Z_]\w*\s*[:(]/,
    /(?:^|\n)\s*(?:var|let|const)\s+[a-zA-Z_]\w*\s*=/,
    /\b(?:print|printf|println|console\.log|System\.out)\s*\(/,
    /(?:^|\n)\s*(?:while|for|if|elif)\s*\(?[^\n]*[:{]\s*$/m,
    /(?:^|\n)\s*[a-zA-Z_]\w*(?:\[[^\]]+\])?\s*=[^=]/,
    /(?:^|\n)\s*(?:Function|Procedure|Set|Declare|End\s+(?:Function|If|For|While))\b/i,
    /(?:^|\n)\s*(?:Display|Output|Return)\s+[a-zA-Z_(\d]/i,
    /(?:^|\n)\s*(?:#include|#define|\/\/|#\s+[a-zA-Z])/,
    /\b(int|float|void|public|static|bool|char)\s+[a-zA-Z_]/,
    /^\s*(SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*\b(FROM|INTO|WHERE)\b/im,
    /;\s*$/m,
    /^(?: {2,}|\t)\S/m,
  ]
  let matches = 0
  for (const p of codePatterns) {
    if (p.test(str)) matches++
  }
  return matches >= 2
}

interface ParsedContent {
  promptText: string
  codeSnippet: string | null
  language: string
}

function extractCodeFromText(normalizedText: string): ParsedContent {
  // Check markdown code blocks: ```lang ... ```
  const fenceMatch = normalizedText.match(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/)
  if (fenceMatch) {
    const prompt = normalizedText.replace(fenceMatch[0], '').trim()
    return {
      promptText: prompt,
      codeSnippet: fenceMatch[2].trim(),
      language: fenceMatch[1] ? fenceMatch[1].toUpperCase() : detectLanguage(fenceMatch[2]),
    }
  }

  // Scan line-by-line first when an explicit code/pseudocode declaration starts earlier than blank lines
  const lines = normalizedText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const candidateCode = lines.slice(i).join('\n').trim()
    const line = lines[i].trim()
    if (
      (/^(def\s+|class\s+|function\s+|let\s+|const\s+|var\s+|import\s+|from\s+|#include|int\s+|void\s+|public\s+|[a-zA-Z_]\w*\s*=[^=]|while\s+|for\s+|if\s+)/i.test(line) ||
        isPseudocodeStartLine(line)) &&
      looksLikeCode(candidateCode)
    ) {
      return {
        promptText: lines.slice(0, i).join('\n').trim(),
        codeSnippet: candidateCode,
        language: detectLanguage(candidateCode),
      }
    }
  }

  // Check double newline split
  const splitDouble = normalizedText.split(/\n\s*\n/)
  if (splitDouble.length >= 2) {
    const candidateCode = splitDouble.slice(1).join('\n\n').trim()
    if (looksLikeCode(candidateCode)) {
      return {
        promptText: splitDouble[0].trim(),
        codeSnippet: candidateCode,
        language: detectLanguage(candidateCode),
      }
    }
  }

  return {
    promptText: normalizedText,
    codeSnippet: null,
    language: 'plaintext',
  }
}

function parseQuestionContent(text: string, starterCode?: string | null): ParsedContent {
  const normalizedText = String(text || '').replace(/\r\n/g, '\n')
  const normalizedStarter = String(starterCode || '').replace(/\r\n/g, '\n').trim()
  const extracted = extractCodeFromText(normalizedText)

  if (normalizedStarter) {
    const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim()
    const starterCollapsed = collapseWs(normalizedStarter)
    const extractedCollapsed = extracted.codeSnippet ? collapseWs(extracted.codeSnippet) : ''

    // If question text already includes the full snippet (e.g., Function header + Set A...),
    // keep the fuller code snippet cleanly separated from the prose prompt so nothing repeats.
    if (extracted.codeSnippet && starterCollapsed && (
      extractedCollapsed.includes(starterCollapsed) ||
      starterCollapsed.includes(extractedCollapsed)
    )) {
      const bestCode =
        extracted.codeSnippet.length >= normalizedStarter.length
          ? extracted.codeSnippet
          : normalizedStarter
      return {
        promptText: extracted.promptText || normalizedText,
        codeSnippet: bestCode,
        language: detectLanguage(bestCode),
      }
    }

    let cleanPrompt = normalizedText.replace(normalizedStarter, '').trim()
    cleanPrompt = cleanPrompt.replace(/```[a-z]*\s*[\s\S]*?```/gi, '').trim()
    if (cleanPrompt === normalizedText.trim() && starterCollapsed) {
      // Fallback: match starter code even if indentation/spaces inside lines differ
      const escapedPattern = normalizedStarter
        .split(/\s+/)
        .filter(Boolean)
        .map((tok) => tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('\\s+')
      if (escapedPattern) {
        cleanPrompt = cleanPrompt.replace(new RegExp(escapedPattern, 'i'), '').trim()
      }
    }
    const cleanExtracted = extractCodeFromText(cleanPrompt)
    return {
      promptText: cleanExtracted.promptText || cleanPrompt || normalizedText,
      codeSnippet: normalizedStarter,
      language: detectLanguage(normalizedStarter),
    }
  }

  return extracted
}

function formatCodeLine(line: string) {
  // Check comment
  const commentIdx = line.indexOf('#')
  let codePart = line
  let commentPart = ''
  if (commentIdx !== -1) {
    codePart = line.slice(0, commentIdx)
    commentPart = line.slice(commentIdx)
  }

  // Tokenize codePart into tokens
  const tokenRegex = /(".*?"|'.*?'|\b(?:def|return|while|for|in|if|elif|else|break|continue|import|from|as|class|try|except|finally|with|pass|raise|assert|True|False|None|and|or|not|is)\b|\b(?:print|len|range|search|min|max|sum|int|str|list|dict|append)\b|\b\d+\b|[a-zA-Z_]\w*|[=+\-*/<>!&|^~%]+|[^\s\w])/g

  const tokens: Array<{ text: string; type: string }> = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(codePart)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: codePart.slice(lastIndex, match.index), type: 'space' })
    }
    const val = match[0]
    let type = 'ident'
    if (val.startsWith('"') || val.startsWith("'")) {
      type = 'string'
    } else if (
      /^(def|return|while|for|in|if|elif|else|break|continue|import|from|as|class|try|except|finally|with|pass|raise|assert|True|False|None|and|or|not|is)$/.test(val)
    ) {
      type = 'keyword'
    } else if (/^(print|len|range|search|min|max|sum|int|str|list|dict|append)$/.test(val)) {
      type = 'builtin'
    } else if (/^\d+$/.test(val)) {
      type = 'number'
    } else if (/^[=+\-*/<>!&|^~%]+$/.test(val)) {
      type = 'operator'
    }
    tokens.push({ text: val, type })
    lastIndex = tokenRegex.lastIndex
  }
  if (lastIndex < codePart.length) {
    tokens.push({ text: codePart.slice(lastIndex), type: 'space' })
  }

  const getColor = (t: string) => {
    switch (t) {
      case 'keyword':
        return '#C084FC' // bright violet
      case 'builtin':
        return '#38BDF8' // cyan/sky blue
      case 'string':
        return '#4ADE80' // emerald green
      case 'number':
        return '#FBBF24' // warm amber
      case 'operator':
        return '#94A3B8' // slate operator
      default:
        return '#F1F5F9' // light text
    }
  }

  return (
    <>
      {tokens.map((tok, i) => (
        <span
          key={i}
          style={{
            color: getColor(tok.type),
            fontWeight: tok.type === 'keyword' ? 700 : 400,
          }}
        >
          {tok.text}
        </span>
      ))}
      {commentPart && (
        <span style={{ color: '#64748B', fontStyle: 'italic' }}>{commentPart}</span>
      )}
    </>
  )
}

function QuestionCodeSnippet({ code, language }: { code: string; language: string }) {
  const lines = useMemo(() => code.split('\n'), [code])

  return (
    <div
      style={{
        margin: '10px 0 14px 0',
        borderRadius: 12,
        background: 'linear-gradient(180deg, #090D16 0%, #060911 100%)',
        border: '1.5px solid rgba(234, 168, 18, 0.28)',
        boxShadow: '0 8px 30px rgba(0, 0, 0, 0.5), 0 0 16px rgba(234, 168, 18, 0.08)',
        overflow: 'hidden',
      }}
    >
      {/* Code Header Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          background: 'rgba(255, 255, 255, 0.03)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Mac/IDE dots */}
          <div style={{ display: 'flex', gap: 6 }}>
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#EF4444', display: 'inline-block' }} />
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#F59E0B', display: 'inline-block' }} />
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#10B981', display: 'inline-block' }} />
          </div>
          <span
            style={{
              marginLeft: 8,
              fontSize: '0.74rem',
              fontWeight: 700,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
              color: '#FBBF24',
              background: 'rgba(234, 168, 18, 0.12)',
              border: '1px solid rgba(234, 168, 18, 0.3)',
              padding: '2px 8px',
              borderRadius: 6,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <IconCode size={12} color="#38BDF8" />
            <span>{language}</span>
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              fontSize: '0.72rem',
              fontWeight: 700,
              letterSpacing: '0.04em',
              color: '#94A3B8',
              background: 'rgba(255, 255, 255, 0.05)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              padding: '3px 9px',
              borderRadius: 6,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <IconLock size={12} color="#94A3B8" />
            <span>Anti-Tamper Locked</span>
          </span>
        </div>
      </div>

      {/* Code Editor Body: unified single scroll container with aligned row-by-row gutter + code */}
      <div
        style={{
          padding: '10px 0',
          fontFamily: 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace',
          fontSize: '0.88rem',
          lineHeight: 1.55,
          maxHeight: 440,
          overflowY: 'auto',
          overflowX: 'auto',
          borderRadius: '0 0 12px 12px',
        }}
      >
        <div style={{ minWidth: 'max-content', width: '100%' }}>
          {lines.map((line, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                alignItems: 'baseline',
                minHeight: '1.45em',
              }}
            >
              <span
                style={{
                  userSelect: 'none',
                  width: 44,
                  padding: '0 12px 0 10px',
                  textAlign: 'right',
                  color: '#64748B',
                  borderRight: '1px solid rgba(255, 255, 255, 0.08)',
                  flexShrink: 0,
                  fontSize: '0.82rem',
                  lineHeight: 1.65,
                  boxSizing: 'border-box',
                }}
              >
                {idx + 1}
              </span>
              <pre
                className="lw-code-pre"
                style={{
                  margin: 0,
                  padding: '0 18px',
                  fontFamily: 'inherit',
                  fontSize: 'inherit',
                  lineHeight: 1.65,
                  color: '#F1F5F9',
                  whiteSpace: 'pre',
                  tabSize: 4,
                  flex: 1,
                }}
              >
                {formatCodeLine(line) || ' '}
              </pre>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * ExamQuestionCard — Focused, high-contrast, distraction-free question card for exams.
 * Smooth 2D directional transition with zero Three.js overhead.
 */
const ExamQuestionCardInner = function ExamQuestionCard({
  question,
  onOptionSelect,
  onClearSelection,
  selectedOption,
  essayValue = '',
  onEssayChange,
  questionIndex,
  sector,
  fontSizeScale = 'normal',
}: ExamQuestionCardProps) {
  const [essayBlockNotice, setEssayBlockNotice] = useState('')
  const [prev, setPrev] = useState(questionIndex)
  const [direction, setDirection] = useState<'next' | 'prev'>('next')

  useEffect(() => {
    if (questionIndex !== prev) {
      setDirection(questionIndex > prev ? 'next' : 'prev')
      setPrev(questionIndex)
    }
  }, [questionIndex, prev])

  const parsed = useMemo(() => {
    return parseQuestionContent(question.text || '', question.starter_code || question.code)
  }, [question.text, question.starter_code, question.code])

  const LABELS = ['A', 'B', 'C', 'D']

  return (
    <div style={{ position: 'relative', width: '100%', minWidth: 0, maxWidth: '100%' }}>
      <motion.div
        key={question.id}
        initial={{ opacity: 0.92, x: direction === 'next' ? 8 : -8 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
        style={{ width: '100%', minWidth: 0, maxWidth: '100%' }}
      >
          <div
            className="question-card"
            style={{
              background: 'linear-gradient(145deg, rgba(13, 21, 42, 0.94), rgba(7, 25, 58, 0.96))',
              border: '1.5px solid rgba(234, 168, 18, 0.4)',
              borderRadius: 16,
              padding: '14px 20px 16px',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.12)',
              position: 'relative',
              width: '100%',
              minWidth: 0,
              maxWidth: '100%',
              overflowX: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            {/* Question meta header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                marginBottom: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontFamily: 'var(--font-display, "Space Grotesk", sans-serif)',
                    fontWeight: 800,
                    fontSize: '0.85rem',
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: '#EAA812',
                  }}
                >
                  Question {questionIndex + 1}
                </span>
                {sector && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 10px',
                      borderRadius: 999,
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      letterSpacing: '0.04em',
                      background: `${sector.color}15`,
                      border: `1px solid ${sector.color}40`,
                      color: sector.color,
                      boxShadow: `0 0 10px ${sector.color}20`,
                    }}
                  >
                    <IconTarget size={13} color={sector.color} />
                    <span>{sector.name}</span>
                  </span>
                )}
                {question.type && (
                  <span
                    className={`badge ${
                      question.type === 'code'
                        ? 'badge-warning'
                        : question.type === 'aptitude'
                        ? 'badge-primary'
                        : 'badge-neutral'
                    }`}
                    style={{
                      padding: '3px 10px',
                      borderRadius: 999,
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      letterSpacing: '0.05em',
                    }}
                  >
                    {question.type.toUpperCase()}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {selectedOption !== null && selectedOption !== undefined && onClearSelection && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onClearSelection()
                    }}
                    style={{
                      background: 'rgba(239, 68, 68, 0.12)',
                      border: '1px solid rgba(239, 68, 68, 0.4)',
                      color: '#F87171',
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      padding: '3px 10px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      transition: 'all 0.2s ease',
                    }}
                    title="Clear selected option for this question"
                  >
                    <IconCross size={11} color="#F87171" />
                    <span>Clear Selection</span>
                  </button>
                )}
                <span style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 600 }}>
                  {question.type === 'essay'
                    ? 'Subjective Essay'
                    : question.type === 'code'
                    ? 'Live Coding'
                    : 'Single Choice'}
                </span>
              </div>
            </div>

            {/* Question text / Prompt (renders completely visible without internal scrolling on standard prompts) */}
            <div
              className="question-prompt-box"
              style={{
                overflowX: 'hidden',
                minWidth: 0,
                marginBottom: parsed.codeSnippet ? 8 : 12,
              }}
            >
              <p
                style={{
                  fontSize: fontSizeScale === 'xl' ? '1.3rem' : fontSizeScale === 'large' ? '1.2rem' : '1.1rem',
                  fontWeight: 600,
                  lineHeight: 1.54,
                  color: '#FFFFFF',
                  letterSpacing: '-0.01em',
                  margin: 0,
                  fontFamily: 'var(--font-body, "Inter", sans-serif)',
                  WebkitFontSmoothing: 'antialiased',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  overflowWrap: 'anywhere',
                }}
              >
                {parsed.promptText}
              </p>
            </div>

            {/* Embedded Diagram / Image (when Excel Diagram URL or SVG chart exists) */}
            {(question.diagram_url || question.image_url) && (
              <div
                style={{
                  margin: '0 0 12px 0',
                  padding: 10,
                  borderRadius: 10,
                  background: '#FFFFFF',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  textAlign: 'center',
                }}
              >
                <img
                  src={question.diagram_url || question.image_url || ''}
                  alt={`Diagram for Question ${questionIndex + 1}`}
                  loading="eager"
                  decoding="async"
                  style={{
                    maxWidth: '100%',
                    maxHeight: 210,
                    borderRadius: 8,
                    objectFit: 'contain',
                    display: 'block',
                    margin: '0 auto',
                  }}
                />
              </div>
            )}

            {/* Embedded Code Snippet (if question contains code) */}
            {parsed.codeSnippet && (
              <QuestionCodeSnippet
                code={parsed.codeSnippet}
                language={parsed.language}
              />
            )}

            {/* Essay Writing Workspace */}
            {question.type === 'essay' ? (
              (() => {
                const words = essayValue.trim() ? essayValue.trim().split(/\s+/).filter(Boolean).length : 0;
                const paragraphs = essayValue.trim() ? essayValue.trim().split(/\n\s*\n/).filter(Boolean).length : 0;
                const minW = question.word_limit_min ?? 150;
                const maxW = question.word_limit_max ?? 200;
                const inRange = words >= minW && (maxW <= 0 || words <= maxW);
                const belowMin = words > 0 && words < minW;
                const atMax = maxW > 0 && words >= maxW;

                const handleEssayInput = (rawText: string) => {
                  if (maxW > 0) {
                    const tokens = rawText.match(/\S+/g) || [];
                    if (tokens.length > maxW) {
                      // Preserve whitespace up to the maxW-th token
                      let seen = 0;
                      let cutIdx = rawText.length;
                      const re = /\S+/g;
                      let m: RegExpExecArray | null;
                      while ((m = re.exec(rawText)) !== null) {
                        seen++;
                        if (seen === maxW) {
                          cutIdx = m.index + m[0].length;
                          break;
                        }
                      }
                      onEssayChange?.(rawText.slice(0, cutIdx));
                      return;
                    }
                  }
                  onEssayChange?.(rawText);
                };

                return (
                  <div
                    style={{
                      marginTop: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      padding: 14,
                      borderRadius: 14,
                      background: 'rgba(15, 23, 42, 0.58)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      backdropFilter: 'blur(14px)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                        padding: '9px 12px',
                        borderRadius: 10,
                        background: belowMin
                          ? 'rgba(245, 158, 11, 0.12)'
                          : atMax
                          ? 'rgba(239, 68, 68, 0.12)'
                          : inRange
                          ? 'rgba(16, 185, 129, 0.12)'
                          : 'rgba(255, 180, 0, 0.1)',
                        border: `1px solid ${belowMin ? 'rgba(245, 158, 11, 0.4)' : atMax ? 'rgba(239, 68, 68, 0.45)' : inRange ? 'rgba(16, 185, 129, 0.45)' : 'rgba(255, 180, 0, 0.32)'}`,
                        fontSize: '0.78rem',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: '#FFB400', fontWeight: 800 }}>
                          Essay Writing {minW > 0 && maxW > 0 ? `(${minW}–${maxW} words)` : ''}
                        </span>
                        <span
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: 'rgba(255, 122, 0, 0.16)',
                            border: '1px solid rgba(255, 122, 0, 0.35)',
                            color: '#FFBA69',
                          }}
                        >
                          AI Rubric Evaluated · Marks NA
                        </span>
                      </div>
                      <span
                        data-testid="essay-word-counter"
                        style={{
                          fontFamily: 'monospace',
                          fontWeight: 800,
                          color: atMax ? '#F87171' : inRange ? '#34D399' : '#38BDF8',
                        }}
                      >
                        {words}/{maxW > 0 ? maxW : '∞'} words · {paragraphs} {paragraphs === 1 ? 'para' : 'paras'} · {essayValue.length} chars
                      </span>
                    </div>
                    {maxW > 0 && (
                      <div style={{ height: 5, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${Math.min(100, Math.round((words / maxW) * 100))}%`,
                            height: '100%',
                            background: belowMin ? '#F59E0B' : atMax ? '#EF4444' : '#10B981',
                            transition: 'width 0.15s ease',
                          }}
                        />
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: '0.73rem' }}>
                      <span style={{ color: '#94A3B8' }}>
                        Evaluated on: Relevance, Structure, Grammar, Vocabulary &amp; Word Count
                      </span>
                      {belowMin && (
                        <span style={{ color: '#FBBF24', fontWeight: 700 }}>
                          Write at least {minW - words} more word{minW - words === 1 ? '' : 's'} ({words}/{minW})
                        </span>
                      )}
                      {inRange && (
                        <span style={{ color: '#34D399', fontWeight: 700 }}>
                          Optimal length reached ({words} words)
                        </span>
                      )}
                      {atMax && (
                        <span style={{ color: '#FCA5A5', fontWeight: 700 }}>
                          Maximum limit of {maxW} words reached
                        </span>
                      )}
                    </div>
                    {essayBlockNotice && (
                      <div
                        data-testid="essay-paste-blocked-warning"
                        style={{
                          fontSize: '0.73rem',
                          color: '#FCA5A5',
                          fontWeight: 700,
                          padding: '5px 10px',
                          borderRadius: 6,
                          background: 'rgba(239, 68, 68, 0.14)',
                          border: '1px solid rgba(239, 68, 68, 0.4)',
                        }}
                      >
                        {essayBlockNotice}
                      </div>
                    )}
                    <textarea
                      aria-label="Essay writing response editor"
                      rows={10}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      autoComplete="off"
                      data-gramm="false"
                      data-gramm_editor="false"
                      data-enable-grammarly="false"
                      value={essayValue}
                      onChange={(e) => handleEssayInput(e.target.value)}
                      onPaste={(e) => {
                        e.preventDefault();
                        setEssayBlockNotice('Paste is blocked in Essay Writing. Please type your answer manually.');
                        setTimeout(() => setEssayBlockNotice(''), 3500);
                      }}
                      onCopy={(e) => {
                        e.preventDefault();
                      }}
                      onCut={(e) => {
                        e.preventDefault();
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setEssayBlockNotice('Drag-and-drop is blocked in the Essay Editor.');
                        setTimeout(() => setEssayBlockNotice(''), 3500);
                      }}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
                          e.preventDefault();
                          setEssayBlockNotice('Clipboard paste shortcuts are disabled during Essay Writing.');
                          setTimeout(() => setEssayBlockNotice(''), 3500);
                        }
                      }}
                      placeholder="Write your essay here in clear paragraphs with formal English, accurate grammar, and punctuation..."
                      style={{
                        width: '100%',
                        minHeight: 230,
                        padding: '14px 16px',
                        borderRadius: 10,
                        background: 'rgba(9, 14, 29, 0.92)',
                        border: '1.5px solid rgba(56, 189, 248, 0.35)',
                        color: '#F8FAFC',
                        fontSize: '0.95rem',
                        lineHeight: 1.65,
                        fontFamily: 'var(--font-body, "Inter", sans-serif)',
                        resize: 'vertical',
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                );
              })()
            ) : question.options && (
              <div
                className="exam-options-2x2"
                style={{
                  display: 'grid',
                  gap: 10,
                  marginTop: 8,
                  alignItems: 'stretch',
                }}
              >
                {question.options.map((opt, idx) => {
                  const isSelected = selectedOption === idx

                  return (
                    <button
                      type="button"
                      key={idx}
                      className="exam-option-card"
                      onClick={() => onOptionSelect?.(idx)}
                      style={{
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 12,
                        padding: '12px 15px',
                        borderRadius: 12,
                        textAlign: 'left',
                        background: isSelected
                          ? 'linear-gradient(135deg, rgba(255, 180, 0, 0.24), rgba(234, 88, 12, 0.22))'
                          : 'rgba(15, 23, 42, 0.55)',
                        border: `2px solid ${isSelected ? '#FFB400' : 'rgba(148, 163, 184, 0.28)'}`,
                        boxShadow: isSelected
                          ? '0 0 0 2px rgba(255, 180, 0, 0.28), 0 8px 22px rgba(255, 180, 0, 0.18)'
                          : '0 2px 10px rgba(0, 0, 0, 0.18)',
                        position: 'relative',
                        transition: 'transform 0.12s ease, background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease',
                        width: '100%',
                        minHeight: 56,
                        boxSizing: 'border-box',
                        outline: 'none',
                      }}
                    >
                      <div
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                          fontSize: '0.86rem',
                          flexShrink: 0,
                          background: isSelected
                            ? 'linear-gradient(135deg, #FDE047, #F59E0B)'
                            : 'rgba(255, 255, 255, 0.1)',
                          color: isSelected ? '#090D18' : '#E2E8F0',
                          border: isSelected ? '1px solid #FEF08A' : '1px solid rgba(255,255,255,0.14)',
                          boxShadow: isSelected ? '0 2px 10px rgba(245, 158, 11, 0.45)' : 'none',
                        }}
                      >
                        {isSelected ? <IconCheck size={14} color="#090D18" /> : LABELS[idx]}
                      </div>

                      <span
                        style={{
                          fontSize: fontSizeScale === 'xl' ? '1.14rem' : fontSizeScale === 'large' ? '1.06rem' : '0.98rem',
                          fontWeight: isSelected ? 700 : 500,
                          color: isSelected ? '#FFFFFF' : '#E2E8F0',
                          lineHeight: 1.48,
                          WebkitFontSmoothing: 'antialiased',
                          flex: 1,
                          minWidth: 0,
                          wordBreak: 'normal',
                          overflowWrap: 'break-word',
                          whiteSpace: 'pre-wrap',
                          userSelect: 'none',
                        }}
                      >
                        {opt}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </motion.div>
    </div>
  )
}

const ExamQuestionCard = React.memo(ExamQuestionCardInner, (prev, next) => (
  prev.question.id === next.question.id &&
  prev.questionIndex === next.questionIndex &&
  prev.selectedOption === next.selectedOption &&
  prev.essayValue === next.essayValue &&
  prev.fontSizeScale === next.fontSizeScale &&
  prev.sector?.name === next.sector?.name &&
  prev.sector?.color === next.sector?.color
))

export { ExamQuestionCard }
export default ExamQuestionCard

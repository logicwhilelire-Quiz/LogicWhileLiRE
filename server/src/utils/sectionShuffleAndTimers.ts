import crypto from 'crypto';
import type { ExamSectionSummaryItem } from './examSections';

export interface ShuffledOptionSlot {
  key: string; // master key ('A' | 'B' | 'C' | 'D')
  text: string;
}

export interface ServerSectionTimerEntry {
  name: string;
  order: number;
  duration_seconds: number;
  remaining_seconds: number;
  started_at_ms: number | null;
  locked_at_ms: number | null;
  pause_baseline_ms?: number;
  status: 'pending' | 'active' | 'locked' | 'completed';
}

export interface ServerSectionPauseContext {
  isPaused?: boolean;
  pausedAtMs?: number | null;
  accumulatedPausedMs?: number;
  maxTotalRemainingSeconds?: number;
  examEndMs?: number | null;
  initialSectionStartMs?: number | null;
  transitionHoldMs?: number;
}

export interface ServerSectionTimersPayload {
  active_section: string;
  all_expired: boolean;
  sections: Record<string, ServerSectionTimerEntry>;
  __meta?: {
    question_order?: string[];
    option_orders?: Record<string, Record<string, string>>;
    attempt_max_violations?: number;
  };
}

const DEFAULT_PIN_TEXT_PATTERNS = [
  'all of the above',
  'all the above',
  'none of the above',
  'none of these',
  'both a and b',
  'both (a) and (b)',
  'both a & b',
  'both (a) & (b)',
];

/**
 * Deterministic Fisher-Yates shuffle seeded by SHA-256 + Mulberry32 PRNG.
 * Guarantees strong statistical independence even for sequential hall tickets
 * (e.g. 24HU1A0501 vs 24HU1A0502) while remaining 100% stable across refreshes.
 */
export function deterministicSeededShuffle<T>(arr: T[], seedStr: string): T[] {
  const copy = [...arr];
  const hash = crypto.createHash('sha256').update(String(seedStr || '')).digest();
  let state = hash.readUInt32LE(0) || 1;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Resolves the canonical section name for a question row.
 */
export function resolveQuestionSectionName(q: Record<string, any>): string {
  return String(q?.section || q?.module_name || q?.topic || 'General').trim() || 'General';
}

/**
 * Shuffles questions strictly WITHIN each section while preserving the configured section order.
 * Questions never cross section boundaries.
 */
export function shuffleQuestionsWithinSections<T extends Record<string, any>>(
  questions: T[],
  sectionMeta: Array<{ name?: string; title?: string }> | null | undefined,
  seedPrefix: string,
  persistedOrder?: string[] | null,
  shouldShuffle = true,
): T[] {
  const list = Array.isArray(questions) ? [...questions] : [];
  if (list.length <= 1) return list;

  // 1. Determine ordered section keys:
  //    - configured section_meta order comes first
  //    - any additional/unconfigured sections are sorted by natural section order + earliest display_order
  const orderedSecKeys: string[] = [];
  const metaSecKeys: string[] = [];
  const seenLower = new Map<string, string>();
  const registerSec = (raw: string, fromMeta = false) => {
    const clean = String(raw || 'General').trim() || 'General';
    const low = clean.toLowerCase();
    if (!seenLower.has(low)) {
      seenLower.set(low, clean);
      if (fromMeta) metaSecKeys.push(clean);
      else orderedSecKeys.push(clean);
    }
    return seenLower.get(low)!;
  };

  if (Array.isArray(sectionMeta)) {
    for (const m of sectionMeta) {
      if (!m || (m as any).type === '__proctoring_config' || m.name === '__proctoring_config') continue;
      const lbl = String(m?.name || m?.title || '').trim();
      if (lbl) registerSec(lbl, true);
    }
  }

  const buckets = new Map<string, T[]>();
  const minDisplayOrderBySec = new Map<string, number>();
  list.forEach((q, rawIdx) => {
    const canonicalSec = registerSec(resolveQuestionSectionName(q), false);
    if (!buckets.has(canonicalSec)) buckets.set(canonicalSec, []);
    buckets.get(canonicalSec)!.push(q);
    const disp = Number.isFinite(Number(q?.display_order)) ? Number(q.display_order) : rawIdx + 100000;
    const prevMin = minDisplayOrderBySec.get(canonicalSec);
    if (prevMin === undefined || disp < prevMin) minDisplayOrderBySec.set(canonicalSec, disp);
  });

  orderedSecKeys.sort((a, b) => {
    const numA = a.match(/^(\d{1,3})[\s.:_-]/);
    const numB = b.match(/^(\d{1,3})[\s.:_-]/);
    if (numA && numB) {
      const diff = Number(numA[1]) - Number(numB[1]);
      if (diff !== 0) return diff;
    } else if (numA || numB) {
      return numA ? -1 : 1;
    }
    const dispDiff = (minDisplayOrderBySec.get(a) ?? 0) - (minDisplayOrderBySec.get(b) ?? 0);
    if (dispDiff !== 0) return dispDiff;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  });
  const finalOrderedSecKeys = [...metaSecKeys, ...orderedSecKeys];

  // If a persisted per-student question order already exists for this attempt, preserve it cleanly within sections
  if (Array.isArray(persistedOrder) && persistedOrder.length > 0) {
    const posMap = new Map<string, number>();
    persistedOrder.forEach((id, idx) => posMap.set(String(id), idx));
    const reordered: T[] = [];
    for (const sec of finalOrderedSecKeys) {
      const items = buckets.get(sec) || [];
      if (items.length === 0) continue;
      const sorted = [...items].sort((a, b) => {
        const pa = posMap.has(String(a.id)) ? posMap.get(String(a.id))! : Number.MAX_SAFE_INTEGER;
        const pb = posMap.has(String(b.id)) ? posMap.get(String(b.id))! : Number.MAX_SAFE_INTEGER;
        return pa - pb;
      });
      // For any newly added questions not in persistedOrder, shuffle those deterministically at the tail of their section
      const known = sorted.filter((q) => posMap.has(String(q.id)));
      const unknown = deterministicSeededShuffle(
        sorted.filter((q) => !posMap.has(String(q.id))),
        `${seedPrefix}::sec::${sec}`,
      );
      reordered.push(...known, ...unknown);
    }
    if (reordered.length > 0) return reordered;
  }

  const result: T[] = [];
  for (const sec of finalOrderedSecKeys) {
    const items = buckets.get(sec) || [];
    if (items.length === 0) continue;
    // Canonical base order guarantees identical seed behavior & identity protection regardless of DB row order
    const baseItems = [...items].sort((a, b) => {
      const da = Number.isFinite(Number(a?.display_order)) ? Number(a.display_order) : Number.MAX_SAFE_INTEGER;
      const db = Number.isFinite(Number(b?.display_order)) ? Number(b.display_order) : Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });
    if (!shouldShuffle) {
      result.push(...baseItems);
    } else {
      const bucketSeed = `${seedPrefix}::sec::${sec}`;
      let shuffledBucket = deterministicSeededShuffle(baseItems, bucketSeed);
      // Guarantee non-identity order when >= 2 questions exist in a section, and diversify
      // starting question on small buckets (2..6 items) so two students never accidentally
      // receive the exact same question order in short sections (e.g. 3-question Reasoning).
      if (baseItems.length >= 2) {
        if (baseItems.length <= 6) {
          const startHash = crypto.createHash('sha256').update(`${bucketSeed}::start`).digest();
          const startIdx = startHash.readUInt32LE(0) % baseItems.length;
          const chosenFirst = baseItems[startIdx];
          const remaining = shuffledBucket.filter((q) => String(q.id) !== String(chosenFirst.id));
          shuffledBucket = [chosenFirst, ...remaining];
        }
        const isIdentity = shuffledBucket.every((q, i) => String(q.id) === String(baseItems[i].id));
        if (isIdentity) {
          const rotHash = crypto.createHash('sha256').update(`${bucketSeed}::rot`).digest();
          const shift = 1 + (rotHash.readUInt8(0) % (baseItems.length - 1));
          shuffledBucket = [...shuffledBucket.slice(shift), ...shuffledBucket.slice(0, shift)];
        }
        // Guarantee derangement: no question stays at its original canonical index when >= 2 questions exist
        for (let i = 0; i < shuffledBucket.length; i++) {
          if (String(shuffledBucket[i].id) === String(baseItems[i].id)) {
            const swapIdx = (i + 1) % shuffledBucket.length;
            [shuffledBucket[i], shuffledBucket[swapIdx]] = [shuffledBucket[swapIdx], shuffledBucket[i]];
          }
        }
      }
      result.push(...shuffledBucket);
    }
  }
  return result;
}

/**
 * Checks whether an MCQ option should stay anchored in its original slot when shuffling options.
 */
export function isOptionPinned(
  opt: ShuffledOptionSlot,
  explicitPins: unknown,
): boolean {
  const normalizedKey = String(opt.key || '').trim().toUpperCase();
  const normalizedText = String(opt.text || '').trim().toLowerCase();

  const pins = Array.isArray(explicitPins) ? explicitPins.map((p) => String(p).trim().toLowerCase()) : [];
  if (pins.includes('none') || pins.includes('disable_auto_pin')) {
    return pins.includes(normalizedKey.toLowerCase()) || pins.includes(normalizedText);
  }
  if (pins.includes(normalizedKey.toLowerCase())) return true;
  if (pins.some((p) => p && normalizedText.includes(p))) return true;

  return DEFAULT_PIN_TEXT_PATTERNS.some((pat) => normalizedText === pat || normalizedText.startsWith(`${pat}.`));
}

/**
 * Shuffles non-pinned options deterministically while keeping pinned options
 * (e.g. "All of the above", "None of the above", or admin-flagged letters) in their original positions.
 */
export function shuffleOptionsWithPinning(
  origOpts: ShuffledOptionSlot[],
  explicitPins: unknown,
  seedStr: string,
): ShuffledOptionSlot[] {
  if (!Array.isArray(origOpts) || origOpts.length <= 1) return [...(origOpts || [])];

  const pinnedSlots = new Map<number, ShuffledOptionSlot>();
  const movable: ShuffledOptionSlot[] = [];

  origOpts.forEach((opt, idx) => {
    if (isOptionPinned(opt, explicitPins)) {
      pinnedSlots.set(idx, opt);
    } else {
      movable.push(opt);
    }
  });

  if (movable.length <= 1) return [...origOpts];

  let shuffledMovable = deterministicSeededShuffle(movable, seedStr);
  // Guarantee derangement when >= 2 movable options exist so no movable option stays stuck in its canonical A/B/C/D slot
  if (movable.length >= 2) {
    if (shuffledMovable.every((o, i) => o.key === movable[i].key)) {
      shuffledMovable = [...shuffledMovable.slice(1), shuffledMovable[0]];
    }
    for (let i = 0; i < shuffledMovable.length; i++) {
      if (shuffledMovable[i].key === movable[i].key) {
        const swapIdx = (i + 1) % shuffledMovable.length;
        [shuffledMovable[i], shuffledMovable[swapIdx]] = [shuffledMovable[swapIdx], shuffledMovable[i]];
      }
    }
  }
  let moveIdx = 0;
  return origOpts.map((_, idx) => {
    if (pinnedSlots.has(idx)) {
      return pinnedSlots.get(idx)!;
    }
    return shuffledMovable[moveIdx++];
  });
}

/**
 * Builds deterministic opaque Option ID tied to (exam, candidate, question, master key).
 */
export function buildStableOptionId(
  examCode: string,
  candidateKey: string,
  questionId: string,
  masterKey: string,
): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('[FATAL] JWT_SECRET is required to build deterministic Option IDs');
    }
    return `opt_${crypto
      .createHmac('sha256', `test-only-${process.pid}`)
      .update(`${String(examCode || '').toUpperCase()}:${String(candidateKey || '').toUpperCase()}:${questionId}:${String(masterKey || 'A').toUpperCase()}`)
      .digest('hex')
      .slice(0, 12)}`;
  }
  const normExam = String(examCode || '').trim().toUpperCase();
  const normCand = String(candidateKey || 'GUEST').trim().toUpperCase();
  const normKey = String(masterKey || 'A').trim().toUpperCase();
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${normExam}:${normCand}:${questionId}:${normKey}`)
    .digest('hex')
    .slice(0, 12);
  return `opt_${digest}`;
}

/**
 * Synchronizes server-authoritative sequential section timers on every start, resume, save, or section-advance.
 * Unused time NEVER carries forward; locked/completed sections cannot reopen.
 */
export function syncServerSectionTimers(
  existingRaw: any,
  orderedQuestions: Array<Record<string, any>>,
  sectionSummary: ExamSectionSummaryItem[],
  totalExamDurationSeconds: number,
  nowMs: number,
  action?: { type: 'advance'; fromSection?: string } | { type: 'switch'; targetSection: string },
  pauseContext?: ServerSectionPauseContext,
): ServerSectionTimersPayload {
  const effectiveNowMs =
    pauseContext?.isPaused && pauseContext?.pausedAtMs ? pauseContext.pausedAtMs : nowMs;
  const totalExamPausedMs = Math.max(0, Number(pauseContext?.accumulatedPausedMs || 0));
  // Derive ordered unique section list matching orderedQuestions / sectionSummary
  const secOrder: Array<{ name: string; duration_seconds: number }> = [];
  const qCounts = new Map<string, number>();
  for (const q of orderedQuestions) {
    const s = resolveQuestionSectionName(q);
    qCounts.set(s, (qCounts.get(s) || 0) + 1);
  }
  const summaryMap = new Map<string, ExamSectionSummaryItem>();
  for (const sm of sectionSummary || []) {
    const lbl = String(sm?.name || sm?.title || '').trim();
    if (lbl) summaryMap.set(lbl.toLowerCase(), sm);
  }

  const totalQs = Math.max(1, orderedQuestions.length);
  for (const [secName, cnt] of qCounts.entries()) {
    const sm = summaryMap.get(secName.toLowerCase());
    const explicitMin = sm?.duration_minutes ? Number(sm.duration_minutes) : 0;
    const durSecs = explicitMin > 0
      ? Math.max(30, Math.round(explicitMin * 60))
      : qCounts.size === 1
      ? Math.max(60, totalExamDurationSeconds)
      : Math.max(60, Math.round((cnt / totalQs) * totalExamDurationSeconds));
    secOrder.push({ name: secName, duration_seconds: durSecs });
  }

  const prevSections: Record<string, ServerSectionTimerEntry> =
    existingRaw && typeof existingRaw === 'object' && existingRaw.sections && typeof existingRaw.sections === 'object'
      ? existingRaw.sections
      : {};

  const prevMeta =
    existingRaw && typeof existingRaw === 'object' && existingRaw.__meta
      ? existingRaw.__meta
      : undefined;

  const prevSectionsNormalized = new Map<string, ServerSectionTimerEntry>();
  for (const [k, v] of Object.entries(prevSections)) {
    prevSectionsNormalized.set(String(k).trim().toLowerCase(), v);
  }

  const sections: Record<string, ServerSectionTimerEntry> = {};
  secOrder.forEach((sec, idx) => {
    const prev = prevSections[sec.name] || prevSectionsNormalized.get(sec.name.trim().toLowerCase());
    if (prev && typeof prev.duration_seconds === 'number' && prev.status) {
      sections[sec.name] = {
        name: sec.name,
        order: idx,
        duration_seconds: prev.duration_seconds > 0 ? prev.duration_seconds : sec.duration_seconds,
        remaining_seconds: Math.max(0, Number(prev.remaining_seconds ?? sec.duration_seconds)),
        started_at_ms: typeof prev.started_at_ms === 'number' ? prev.started_at_ms : null,
        locked_at_ms: typeof prev.locked_at_ms === 'number' ? prev.locked_at_ms : null,
        pause_baseline_ms: typeof prev.pause_baseline_ms === 'number' ? prev.pause_baseline_ms : 0,
        status: prev.status,
      };
    } else {
      const initialAnchorMs =
        idx === 0 && pauseContext?.initialSectionStartMs && Number.isFinite(pauseContext.initialSectionStartMs)
          ? Math.min(effectiveNowMs, Number(pauseContext.initialSectionStartMs))
          : effectiveNowMs;
      sections[sec.name] = {
        name: sec.name,
        order: idx,
        duration_seconds: sec.duration_seconds,
        remaining_seconds: sec.duration_seconds,
        started_at_ms: idx === 0 ? initialAnchorMs : null,
        locked_at_ms: null,
        pause_baseline_ms: idx === 0 ? totalExamPausedMs : 0,
        status: idx === 0 ? 'active' : 'pending',
      };
    }
  });

  const orderedNames = secOrder.map((s) => s.name);

  // Ensure one active section if none active and some still pending
  let activeName =
    orderedNames.find((n) => sections[n].status === 'active') ||
    String(existingRaw?.active_section || '');
  if (!activeName || !sections[activeName] || sections[activeName].status === 'locked' || sections[activeName].status === 'completed') {
    const firstPending = orderedNames.find((n) => sections[n].status === 'pending');
    if (firstPending) {
      sections[firstPending].status = 'active';
      sections[firstPending].started_at_ms = sections[firstPending].started_at_ms ?? effectiveNowMs;
      sections[firstPending].pause_baseline_ms = sections[firstPending].pause_baseline_ms ?? totalExamPausedMs;
      activeName = firstPending;
    }
  }

  // Handle explicit "advance" (complete & lock current section -> open next pending with NO time carry-forward)
  if (action?.type === 'advance') {
    const fromKeyLower = String(action.fromSection || '').trim().toLowerCase();
    const matchedFromName = fromKeyLower
      ? orderedNames.find((n) => n.trim().toLowerCase() === fromKeyLower)
      : undefined;
    const targetToLock = matchedFromName || activeName;
    if (targetToLock && sections[targetToLock]) {
      sections[targetToLock].status = 'completed';
      sections[targetToLock].remaining_seconds = 0;
      sections[targetToLock].locked_at_ms = sections[targetToLock].locked_at_ms ?? effectiveNowMs;
    }
    const nextPending = orderedNames.find((n) => sections[n].status === 'pending');
    if (nextPending) {
      const holdOffsetMs = Math.max(0, Number(pauseContext?.transitionHoldMs || 0));
      sections[nextPending].status = 'active';
      sections[nextPending].started_at_ms = effectiveNowMs + holdOffsetMs;
      sections[nextPending].pause_baseline_ms = totalExamPausedMs;
      sections[nextPending].remaining_seconds = sections[nextPending].duration_seconds;
      activeName = nextPending;
    } else {
      activeName = orderedNames[orderedNames.length - 1] || '';
    }
  }

  // Server wall-clock tick & automatic cascade when active section elapsed >= duration (no carry-forward)
  let safetyCounter = 0;
  while (safetyCounter < orderedNames.length + 1) {
    safetyCounter += 1;
    const current = activeName ? sections[activeName] : undefined;
    if (!current || current.status !== 'active') break;

    if (!current.started_at_ms) {
      current.started_at_ms = effectiveNowMs;
      current.pause_baseline_ms = totalExamPausedMs;
    }
    const sectionPauseMs = Math.max(0, totalExamPausedMs - Number(current.pause_baseline_ms || 0));
    const rawSecEndMs = current.started_at_ms + current.duration_seconds * 1000 + sectionPauseMs;
    const examEndMsVal = Number(pauseContext?.examEndMs || 0);
    // Single-section exam uses exact exam end time; multi-section uses min(section start + duration, exam end)
    const sectionEndMs =
      orderedNames.length === 1 && examEndMsVal > 0
        ? examEndMsVal
        : examEndMsVal > 0
        ? Math.min(rawSecEndMs, examEndMsVal)
        : rawSecEndMs;
    const remSecRaw = pauseContext?.isPaused
      ? Math.max(0, Math.round((sectionEndMs - effectiveNowMs) / 1000))
      : Math.max(0, Math.ceil((sectionEndMs - effectiveNowMs) / 1000));
    const remSec = Math.min(current.duration_seconds, remSecRaw);
    current.remaining_seconds = remSec;

    if (remSec > 0 || pauseContext?.isPaused) {
      break;
    }

    // Section hit zero: lock permanently (zero carry-forward) and advance to next pending section at its start timestamp
    const sectionEndMsLocked = Math.min(rawSecEndMs, examEndMsVal > 0 ? examEndMsVal : rawSecEndMs);
    current.status = 'locked';
    current.remaining_seconds = 0;
    current.locked_at_ms = sectionEndMsLocked;

    const nextPending = orderedNames.find((n) => sections[n].status === 'pending');
    if (nextPending) {
      sections[nextPending].status = 'active';
      sections[nextPending].started_at_ms = Math.min(effectiveNowMs, sectionEndMsLocked);
      sections[nextPending].pause_baseline_ms = totalExamPausedMs;
      activeName = nextPending;
    } else {
      break;
    }
  }

  // Keep active section timer aligned with global exam remaining time (zero single-section divergence)
  if (
    pauseContext?.maxTotalRemainingSeconds !== undefined &&
    Number.isFinite(pauseContext.maxTotalRemainingSeconds) &&
    activeName &&
    sections[activeName] &&
    sections[activeName].status === 'active'
  ) {
    const cappedGlobal = Math.max(0, Math.floor(pauseContext.maxTotalRemainingSeconds));
    sections[activeName].remaining_seconds =
      orderedNames.length === 1
        ? cappedGlobal
        : Math.min(sections[activeName].remaining_seconds, cappedGlobal);
  }

  const allExpired = orderedNames.length > 0 && orderedNames.every((n) => sections[n].status === 'locked' || sections[n].status === 'completed');

  return {
    active_section: activeName || orderedNames[0] || 'General',
    all_expired: allExpired,
    sections,
    ...(prevMeta ? { __meta: prevMeta } : {}),
  };
}

/**
 * Removes internal server metadata (__meta.question_order / option_orders) before returning section_timers to students.
 */
export function stripSectionTimersForClient<T extends Record<string, any> | null | undefined>(timers: T): T {
  if (!timers || typeof timers !== 'object') return timers;
  const clone: Record<string, any> = { ...timers };
  delete clone.__meta;
  return clone as T;
}

/**
 * Strips internal __* metadata keys from topic_breakdown before sending to students.
 */
export function stripInternalBreakdownKeys(raw: any): Record<string, any> {
  if (!raw || typeof raw !== 'object') return {};
  const cleaned: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || k.startsWith('__')) continue;
    cleaned[k] = v;
  }
  return cleaned;
}

/**
 * Sanitizes an attempt row for client resume payloads so option_orders, __meta, and internal grading keys never leak.
 */
export function sanitizeAttemptForStudentClient<T extends Record<string, any> | null | undefined>(attempt: T): T {
  if (!attempt || typeof attempt !== 'object') return attempt;
  const safe: Record<string, any> = { ...attempt };
  delete safe.option_orders;
  delete safe.question_order;
  if (safe.section_timers) {
    safe.section_timers = stripSectionTimersForClient(safe.section_timers);
  }
  if (safe.topic_breakdown) {
    safe.topic_breakdown = stripInternalBreakdownKeys(safe.topic_breakdown);
  }
  return safe as T;
}

/**
 * Filters a question array to ONLY the currently active section (SEC-2 per-section delivery).
 */
export function filterQuestionsForActiveSection<T extends Record<string, any>>(
  questions: T[],
  activeSection: string | null | undefined,
): T[] {
  const list = Array.isArray(questions) ? questions : [];
  if (list.length === 0) return [];
  const target = String(activeSection || '').trim().toLowerCase();
  if (!target) {
    const firstSec = resolveQuestionSectionName(list[0]).toLowerCase();
    return list.filter((q) => resolveQuestionSectionName(q).toLowerCase() === firstSec);
  }
  const filtered = list.filter((q) => resolveQuestionSectionName(q).toLowerCase() === target);
  return filtered.length > 0 ? filtered : list;
}

/**
 * Removes sensitive/admin-only keys from exam metadata before sending to student clients.
 */
export function sanitizeExamForStudentClient(exam: Record<string, any> | null | undefined): Record<string, any> {
  if (!exam || typeof exam !== 'object') return {};
  const safe: Record<string, any> = { ...exam };
  delete safe.created_by;
  delete safe.questions;
  delete safe.answer_reveal_enabled;
  delete safe.access_key;
  return safe;
}


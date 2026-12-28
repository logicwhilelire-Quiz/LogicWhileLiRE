/**
 * socketService.ts
 * Phase 1d + Sprint 2: Synchronous Live Assessment Dispatch Engine
 *
 * Real-Time Telemetry & Inspector-Led Exam Flow:
 * - Inspector live command telemetry: queue count, joined/submitted counts, live ranks.
 * - Strict Rate Limiting: Batched and emitted at NO MORE THAN 1 UPDATE PER SECOND PER ROOM.
 * - Idempotent EXAM_STARTED broadcast: synchronous dispatch to all candidates in room.
 * - Reconnect sync for late joiners with server-authoritative clock.
 */

import { Server as HttpServer } from 'http';
import { Server as IOServer, Socket } from 'socket.io';
import { supabase } from '../db/supabase';
import { isStudentEligibleForExam } from '../utils/academicYear';
import { validateStudentEligibility } from '../controllers/examCodeController';
import { timingSafeStringEqual } from '../utils/requestAuth';

export let io: IOServer | null = null;

const timerIntervals = new Map<string, ReturnType<typeof setInterval>>();
const lobbyConnections = new Map<string, Set<string>>();
const leaderboardIntervals = new Map<string, ReturnType<typeof setInterval>>();

export interface LobbyStudent {
  socketId: string;
  examCode: string;
  hallTicket: string;
  studentName: string;
  section: string;
  joinedAt: number;
}
const socketStudents = new Map<string, LobbyStudent>();

export interface ExamStartedState {
  exam_id: string;
  server_start_time: number;
  duration_seconds: number;
  allow_late_join: boolean;
}
export interface AuthoritativeExamClock {
  exam_code: string;
  control_state: 'idle' | 'lobby' | 'started' | 'paused' | 'stopped';
  started_at_ms: number | null;
  duration_seconds: number;
  paused: boolean;
  stopped: boolean;
  paused_at_ms: number | null;
  accumulated_paused_ms: number;
  active_elapsed_seconds: number;
  remaining_seconds: number;
  adjusted_end_time_ms: number | null;
  server_now_ms: number;
}

// Idempotency + reconnect-sync store
const examStartedState = new Map<string, ExamStartedState>();
const examControlState = new Map<string, 'idle' | 'lobby' | 'started' | 'paused' | 'stopped'>();
const examPauseMeta = new Map<string, { pausedAtMs: number | null; accumulatedPausedMs: number }>();

/**
 * Hydrates in-memory exam control & pause metadata from persisted DB exam_codes row
 * so paused/started states survive server restarts or multi-worker polls.
 */
export function syncExamClockFromDb(examCode: string, examRow: any): void {
  const code = String(examCode || examRow?.exam_code || '').toUpperCase().trim();
  if (!code || !examRow) return;

  const ctrl = examRow?.section_meta && typeof examRow.section_meta === 'object'
    ? (examRow.section_meta as any).__control_state
    : null;
  const dbStatus = String(examRow.status || '').toLowerCase().trim();
  const dbState = String(ctrl?.state || '').toLowerCase().trim();
  const resolvedState =
    dbState === 'paused' || dbStatus === 'paused'
      ? 'paused'
      : dbState === 'stopped' || (examRow.is_active === false && dbState === 'stopped')
      ? 'stopped'
      : dbState === 'lobby'
      ? 'lobby'
      : dbState === 'started'
      ? 'started'
      : null;

  if (!examControlState.has(code) && resolvedState) {
    examControlState.set(code, resolvedState);
  }
  if (!examPauseMeta.has(code) && (ctrl || resolvedState === 'paused')) {
    examPauseMeta.set(code, {
      pausedAtMs: typeof ctrl?.paused_at_ms === 'number' ? ctrl.paused_at_ms : (resolvedState === 'paused' ? Date.now() : null),
      accumulatedPausedMs: Math.max(0, Number(ctrl?.accumulated_paused_ms || 0)),
    });
  }
  if (!examStartedState.has(code) && (resolvedState === 'started' || resolvedState === 'paused')) {
    const startedMs = Number(ctrl?.started_at_ms) || (examRow.started_at ? new Date(examRow.started_at).getTime() : 0);
    const durSecs = Math.max(60, Number(ctrl?.duration_seconds || ((examRow.duration_minutes || examRow.duration || 60) * 60)));
    if (startedMs > 0) {
      examStartedState.set(code, {
        exam_id: code,
        server_start_time: startedMs,
        duration_seconds: durSecs,
        allow_late_join: true,
      });
    }
  }
}

export function getExamControlPersistMeta(examCode: string) {
  const code = String(examCode || '').toUpperCase().trim();
  const state = examControlState.get(code) || (examStartedState.has(code) ? 'started' : 'idle');
  const pauseMeta = examPauseMeta.get(code) || { pausedAtMs: null, accumulatedPausedMs: 0 };
  const started = examStartedState.get(code);
  return {
    state,
    paused_at_ms: pauseMeta.pausedAtMs,
    accumulated_paused_ms: pauseMeta.accumulatedPausedMs,
    started_at_ms: started?.server_start_time || null,
    duration_seconds: started?.duration_seconds || null,
  };
}

export function getAuthoritativeExamClock(
  examCode: string,
  fallbackDurationSec = 3600,
  fallbackStartedAtMs?: number | null,
  extraExtensionSeconds = 0
): AuthoritativeExamClock {
  const code = String(examCode || '').toUpperCase().trim();
  const started = examStartedState.get(code);
  const controlState = examControlState.get(code) || (started ? 'started' : 'idle');
  const pauseMeta = examPauseMeta.get(code) || { pausedAtMs: null, accumulatedPausedMs: 0 };
  const nowMs = Date.now();
  const startedAtMs = started?.server_start_time ?? fallbackStartedAtMs ?? null;
  const baseDurationSeconds = Math.max(1, Number(started?.duration_seconds || fallbackDurationSec || 3600));
  const durationSeconds = Math.max(1, baseDurationSeconds + Math.max(0, Number(extraExtensionSeconds || 0)));
  const paused = controlState === 'paused';
  const stopped = controlState === 'stopped';

  if (!startedAtMs) {
    return {
      exam_code: code,
      control_state: controlState,
      started_at_ms: null,
      duration_seconds: durationSeconds,
      paused,
      stopped,
      paused_at_ms: pauseMeta.pausedAtMs,
      accumulated_paused_ms: pauseMeta.accumulatedPausedMs,
      active_elapsed_seconds: 0,
      remaining_seconds: stopped ? 0 : durationSeconds,
      adjusted_end_time_ms: null,
      server_now_ms: nowMs,
    };
  }

  const effectiveNowMs = paused && pauseMeta.pausedAtMs ? pauseMeta.pausedAtMs : nowMs;
  const activeElapsedMs = Math.max(0, effectiveNowMs - startedAtMs - pauseMeta.accumulatedPausedMs);
  const activeElapsedSeconds = Math.floor(activeElapsedMs / 1000);
  const remainingSeconds = stopped
    ? 0
    : Math.max(0, Math.round((durationSeconds * 1000 - activeElapsedMs) / 1000));
  const livePauseGapMs = paused && pauseMeta.pausedAtMs ? Math.max(0, nowMs - pauseMeta.pausedAtMs) : 0;
  const adjustedEndTimeMs =
    startedAtMs + durationSeconds * 1000 + pauseMeta.accumulatedPausedMs + livePauseGapMs;

  return {
    exam_code: code,
    control_state: controlState,
    started_at_ms: startedAtMs,
    duration_seconds: durationSeconds,
    paused,
    stopped,
    paused_at_ms: pauseMeta.pausedAtMs,
    accumulated_paused_ms: pauseMeta.accumulatedPausedMs,
    active_elapsed_seconds: activeElapsedSeconds,
    remaining_seconds: remainingSeconds,
    adjusted_end_time_ms: adjustedEndTimeMs,
    server_now_ms: nowMs,
  };
}

// ─── Volatile RAM-Only Single-Device Lock & Ephemeral Camera Snapshot Registry ───
// Note: Zero DB writes, zero disk writes, bounded TTL cleanup.
const ACTIVE_CLIENT_TTL_MS = 60_000;
const CAM_SNAPSHOT_TTL_MS = 90_000;
const MAX_CAMS_PER_EXAM = 500;

export interface ActiveExamClient {
  examCode: string;
  hallTicket: string;
  attemptId?: string;
  deviceId?: string;
  tabId?: string;
  sessionToken?: string;
  socketId?: string;
  lastSeenMs: number;
}

export interface EphemeralCamSnapshot {
  examCode: string;
  hallTicket: string;
  studentName: string;
  attemptId?: string;
  currentSection?: string;
  faceStatus: string;
  hasCamera: boolean;
  violationCount: number;
  dataUrl: string;
  updatedAt: number;
}

const activeExamClients = new Map<string, ActiveExamClient>();
const socketToActiveExamKey = new Map<string, string>();
const reentryTransferClearances = new Map<string, number>();
const ephemeralCamSnapshots = new Map<string, Map<string, EphemeralCamSnapshot>>();

function activeClientKey(examCode: string, hallTicket: string): string {
  return `${String(examCode || '').toUpperCase().trim()}::${String(hallTicket || '').toUpperCase().trim()}`;
}

function isClientSocketConnected(socketId?: string): boolean {
  if (!socketId || !io) return false;
  return Boolean(io.sockets.sockets.get(socketId)?.connected);
}

export function checkConcurrentDeviceConflict(params: {
  examCode: string;
  hallTicket: string;
  deviceId?: string;
  tabId?: string;
  sessionToken?: string;
}): { conflict: boolean; code?: string; message?: string } {
  const code = String(params.examCode || '').toUpperCase().trim();
  const ht = String(params.hallTicket || '').toUpperCase().trim();
  const incomingDevice = String(params.deviceId || '').trim();
  if (!code || !ht || !incomingDevice) {
    return { conflict: false };
  }

  const key = activeClientKey(code, ht);
  const existing = activeExamClients.get(key);
  if (!existing || !existing.deviceId) {
    return { conflict: false };
  }

  const clearedAt = reentryTransferClearances.get(key) || 0;
  if (clearedAt > existing.lastSeenMs) {
    return { conflict: false };
  }

  const socketAlive = isClientSocketConnected(existing.socketId);
  const recentlyActive = Date.now() - existing.lastSeenMs < ACTIVE_CLIENT_TTL_MS;
  if (!socketAlive && !recentlyActive) {
    return { conflict: false };
  }

  if (existing.deviceId !== incomingDevice) {
    return {
      conflict: true,
      code: 'CONCURRENT_DEVICE_ACTIVE',
      message:
        'This exam is already active on another device. Only one device can write the exam at a time. Continue on your original device or ask your administrator/inspector to authorize a device switch.',
    };
  }

  return { conflict: false };
}

export function touchActiveExamClient(params: {
  examCode: string;
  hallTicket: string;
  attemptId?: string;
  deviceId?: string;
  tabId?: string;
  sessionToken?: string;
  socketId?: string;
}): void {
  const code = String(params.examCode || '').toUpperCase().trim();
  const ht = String(params.hallTicket || '').toUpperCase().trim();
  if (!code || !ht) return;
  const key = activeClientKey(code, ht);
  const prev = activeExamClients.get(key);
  activeExamClients.set(key, {
    examCode: code,
    hallTicket: ht,
    attemptId: params.attemptId || prev?.attemptId,
    deviceId: params.deviceId || prev?.deviceId,
    tabId: params.tabId || prev?.tabId,
    sessionToken: params.sessionToken || prev?.sessionToken,
    socketId: params.socketId !== undefined ? params.socketId : prev?.socketId,
    lastSeenMs: Date.now(),
  });
}

export function evictPriorAttemptSockets(params: {
  examCode: string;
  hallTicket: string;
  attemptId?: string;
  keepSocketId?: string;
  sessionToken?: string;
  deviceId?: string;
  tabId?: string;
  reason?: string;
}): number {
  const code = String(params.examCode || '').toUpperCase().trim();
  const ht = String(params.hallTicket || '').toUpperCase().trim();
  if (!code || !ht) return 0;

  const key = activeClientKey(code, ht);
  const prev = activeExamClients.get(key);
  let evictedCount = 0;
  const reasonMsg =
    params.reason ||
    'Your exam session was opened on another device or browser tab. Only one active device is permitted.';

  const evictSocketById = (sockId?: string) => {
    if (!sockId || sockId === params.keepSocketId || !io) return;
    const oldSock = io.sockets.sockets.get(sockId);
    if (!oldSock) return;
    try {
      oldSock.emit('SESSION_EVICTED', {
        event: 'SESSION_EVICTED',
        code: 'SESSION_EVICTED',
        examCode: code,
        hallTicket: ht,
        message: reasonMsg,
      });
      oldSock.leave(`exam:${code}`);
      if (params.attemptId) oldSock.leave(`exam:${params.attemptId}`);
      setTimeout(() => {
        try { oldSock.disconnect(true); } catch { /* ignore */ }
      }, 120);
      evictedCount++;
    } catch { /* non-blocking socket cleanup */ }
  };

  if (prev?.socketId) {
    evictSocketById(prev.socketId);
    socketToActiveExamKey.delete(prev.socketId);
  }
  for (const [sid, mappedKey] of socketToActiveExamKey.entries()) {
    if (mappedKey === key && sid !== params.keepSocketId) {
      evictSocketById(sid);
      socketToActiveExamKey.delete(sid);
    }
  }

  touchActiveExamClient({
    examCode: code,
    hallTicket: ht,
    attemptId: params.attemptId,
    deviceId: params.deviceId,
    tabId: params.tabId,
    sessionToken: params.sessionToken,
    socketId: params.keepSocketId,
  });
  if (params.keepSocketId) {
    socketToActiveExamKey.set(params.keepSocketId, key);
  }

  return evictedCount;
}

export function releaseActiveExamClient(
  examCode: string,
  hallTicket?: string,
  markTransferCleared = false
): void {
  const code = String(examCode || '').toUpperCase().trim();
  const ht = String(hallTicket || '').toUpperCase().trim();
  if (!code || !ht) return;
  const key = activeClientKey(code, ht);
  if (markTransferCleared) {
    evictPriorAttemptSockets({
      examCode: code,
      hallTicket: ht,
      reason: 'Your active device session was released by an administrator/inspector.',
    });
    reentryTransferClearances.set(key, Date.now());
  }
  const existing = activeExamClients.get(key);
  if (existing?.socketId) {
    socketToActiveExamKey.delete(existing.socketId);
  }
  activeExamClients.delete(key);
}

export function recordEphemeralCamSnapshot(data: {
  examCode?: string;
  hallTicket?: string;
  studentName?: string;
  attemptId?: string;
  currentSection?: string;
  faceStatus?: string;
  hasCamera?: boolean;
  dataUrl?: string;
  violationCount?: number;
}): EphemeralCamSnapshot | null {
  const code = String(data?.examCode || '').toUpperCase().trim();
  const ht = String(data?.hallTicket || '').toUpperCase().trim();
  const url = typeof data?.dataUrl === 'string' ? data.dataUrl : '';
  const hasValidImage = url.startsWith('data:image/jpeg;base64,') && url.length <= 55000;
  const isStatusHeartbeat = url === '' && data?.hasCamera === false;
  if (!code || !ht || (!hasValidImage && !isStatusHeartbeat)) return null;

  const resolvedFaceStatus = String(data?.faceStatus || (isStatusHeartbeat ? 'camera_disabled' : 'ok')).slice(0, 32);
  if (resolvedFaceStatus !== 'camera_off_mode') {
    if (
      data?.hasCamera === false ||
      resolvedFaceStatus === 'camera_disabled' ||
      resolvedFaceStatus === 'camera_covered' ||
      resolvedFaceStatus === 'permission_denied' ||
      resolvedFaceStatus === 'detector_error'
    ) {
      setAttemptCameraBlocked(code, { attemptId: data?.attemptId, hallTicket: ht }, true, resolvedFaceStatus);
    } else if (
      hasValidImage &&
      (resolvedFaceStatus === 'ok' || resolvedFaceStatus === 'no_face' || resolvedFaceStatus === 'looking_away' || resolvedFaceStatus === 'multiple' || resolvedFaceStatus === 'camera_movement')
    ) {
      setAttemptCameraBlocked(code, { attemptId: data?.attemptId, hallTicket: ht }, false, resolvedFaceStatus);
    }
  }

  const snap: EphemeralCamSnapshot = {
    examCode: code,
    hallTicket: ht,
    studentName: String(data?.studentName || ht).slice(0, 80),
    attemptId: data?.attemptId ? String(data.attemptId).slice(0, 64) : undefined,
    currentSection: data?.currentSection ? String(data.currentSection).slice(0, 80) : undefined,
    faceStatus: resolvedFaceStatus,
    hasCamera: data?.hasCamera !== false && hasValidImage,
    violationCount: Number(data?.violationCount || 0),
    dataUrl: hasValidImage ? url : '',
    updatedAt: Date.now(),
  };

  let examCams = ephemeralCamSnapshots.get(code);
  if (!examCams) {
    examCams = new Map();
    ephemeralCamSnapshots.set(code, examCams);
  }
  examCams.set(ht, snap);
  if (examCams.size > MAX_CAMS_PER_EXAM) {
    const oldestKey = examCams.keys().next().value;
    if (oldestKey) examCams.delete(oldestKey);
  }

  io?.to(`monitor:${code}`).emit('cam:snapshot', snap);
  return snap;
}

export function getEphemeralCamSnapshots(examCode: string): EphemeralCamSnapshot[] {
  const code = String(examCode || '').toUpperCase().trim();
  if (!code) return [];
  const examCams = ephemeralCamSnapshots.get(code);
  if (!examCams) return [];
  const now = Date.now();
  const fresh: EphemeralCamSnapshot[] = [];
  for (const [ht, snap] of examCams.entries()) {
    if (now - snap.updatedAt > CAM_SNAPSHOT_TTL_MS) {
      examCams.delete(ht);
    } else {
      fresh.push(snap);
    }
  }
  return fresh;
}

// In-memory registry of released students so supervisor release and start dispatch never fail
export const releasedStudentsByExam = new Map<string, Set<string>>();
export const releasedAllExams = new Set<string>();

export function markStudentReleased(examCode: string, hallTicket?: string): void {
  const code = examCode.toUpperCase();
  if (!hallTicket || hallTicket === 'ALL') {
    releasedAllExams.add(code);
  } else {
    if (!releasedStudentsByExam.has(code)) {
      releasedStudentsByExam.set(code, new Set());
    }
    releasedStudentsByExam.get(code)!.add(hallTicket.toUpperCase().trim());
  }
}

export function isStudentReleasedInMemory(examCode: string, hallTicket?: string): boolean {
  const code = examCode.toUpperCase();
  if (releasedAllExams.has(code)) return true;
  if (examStartedState.has(code)) return true;
  if (!hallTicket) return false;
  return releasedStudentsByExam.get(code)?.has(hallTicket.toUpperCase().trim()) ?? false;
}

export function getExamStartedState(examCode: string): ExamStartedState | undefined {
  return examStartedState.get(examCode.toUpperCase());
}

export function resetExamStartedState(examCode?: string): void {
  if (examCode) {
    const code = examCode.toUpperCase();
    examStartedState.delete(code);
    examControlState.delete(code);
    examPauseMeta.delete(code);
    releasedStudentsByExam.delete(code);
    releasedAllExams.delete(code);
  } else {
    examStartedState.clear();
    examControlState.clear();
    examPauseMeta.clear();
    releasedStudentsByExam.clear();
    releasedAllExams.clear();
  }
}

// ─────────────────────────────────────────────
// ROOM UPDATE THROTTLER (Strict: <= 1 update / sec / room)
// ─────────────────────────────────────────────

interface ThrottlerState {
  lastEmitTime: number;
  scheduledTimeout: NodeJS.Timeout | null;
  isDirty: boolean;
  pulseInterval: NodeJS.Timeout | null;
}

const roomThrottlers = new Map<string, ThrottlerState>();
const roomExamDurationCache = new Map<string, { durationSec: number; expiresAt: number }>();

export function scheduleThrottledRoomUpdate(examCode: string): void {
  if (!examCode) return;
  const code = examCode.toUpperCase();
  let state = roomThrottlers.get(code);
  if (!state) {
    state = { lastEmitTime: 0, scheduledTimeout: null, isDirty: false, pulseInterval: null };
    roomThrottlers.set(code, state);
  }
  state.isDirty = true;

  const connectedSize = lobbyConnections.get(code)?.size ?? 0;
  // Adaptive cadence for 200-300+ concurrent room sockets to avoid broadcast amplification
  const throttleWindowMs = connectedSize > 50 ? 2000 : 1000;

  const now = Date.now();
  const timeSinceLastEmit = now - state.lastEmitTime;

  if (timeSinceLastEmit >= throttleWindowMs && !state.scheduledTimeout) {
    state.lastEmitTime = now;
    state.isDirty = false;
    emitBatchRoomTelemetry(code).catch(() => {});
  } else if (!state.scheduledTimeout) {
    const delay = Math.max(50, throttleWindowMs - timeSinceLastEmit);
    state.scheduledTimeout = setTimeout(async () => {
      const curr = roomThrottlers.get(code);
      if (curr) {
        curr.scheduledTimeout = null;
        if (curr.isDirty) {
          curr.lastEmitTime = Date.now();
          curr.isDirty = false;
          await emitBatchRoomTelemetry(code).catch(() => {});
        }
      }
    }, delay);
  }
}

export function removeWaitingStudent(examCode: string, hallTicket?: string): void {
  const code = examCode.toUpperCase();
  const ht = hallTicket ? hallTicket.toUpperCase().trim() : '';
  for (const [sid, s] of socketStudents.entries()) {
    if (s.examCode === code && (!ht || String(s.hallTicket || '').toUpperCase().trim() === ht)) {
      socketStudents.delete(sid);
    }
  }
}

export function getWaitingStudents(examCode: string): LobbyStudent[] {
  const code = examCode.toUpperCase();
  const list: LobbyStudent[] = [];
  for (const s of socketStudents.values()) {
    if (s.examCode === code) {
      list.push(s);
    }
  }
  return list;
}

/**
 * Consolidates telemetry and emits at most once every 1000ms to rooms:
 * - lobby:{code}
 * - leaderboard:{code}
 * - monitor:{code}
 */
export async function emitBatchRoomTelemetry(examCode: string): Promise<void> {
  if (!io) return;
  const code = examCode.toUpperCase();

  // 1. Waiting students in lobby
  const waitingSockets = getWaitingStudents(code);
  const connectedCount = lobbyConnections.get(code)?.size ?? 0;

  // 2. Fetch attempts from DB
  const { data: attempts } = await supabase
    .from('exam_code_attempts')
    .select('hall_ticket_no, student_name, score, max_score, correct_count, time_taken_seconds, status, created_at')
    .eq('exam_code', code);

  const attemptList = attempts || [];
  const completedList = attemptList.filter(
    (a) => a.status === 'completed' || a.status === 'auto_submitted_expired' || a.status === 'submitted'
  );
  const terminatedCount = attemptList.filter(
    (a) => a.status === 'terminated_cheating' || a.status === 'terminated' || a.status === 'Terminated - violation'
  ).length;

  // 3. Compute live rankings (cached exam duration for 30s to avoid repetitive DB reads)
  let totalDurationSec = 3600;
  const cachedDur = roomExamDurationCache.get(code);
  if (cachedDur && cachedDur.expiresAt > Date.now()) {
    totalDurationSec = cachedDur.durationSec;
  } else {
    const { data: examData } = await supabase
      .from('exam_codes')
      .select('duration_minutes, is_active')
      .eq('exam_code', code)
      .maybeSingle();
    totalDurationSec = (examData?.duration_minutes ?? 60) * 60;
    roomExamDurationCache.set(code, { durationSec: totalDurationSec, expiresAt: Date.now() + 30000 });
  }

  const ranked = completedList
    .map((r) => ({
      ...r,
      percentage: (r.max_score || 0) > 0 ? Math.round(((r.score || 0) / r.max_score) * 100) : 0,
      rank_score: (r.score || 0) - ((r.time_taken_seconds || 0) / (totalDurationSec || 3600)),
    }))
    .sort((a, b) => {
      if (Math.abs(b.rank_score - a.rank_score) > 0.0001) {
        return b.rank_score - a.rank_score;
      }
      const timeA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const timeB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return timeA - timeB;
    })
    .map((r, i) => ({
      rank: i + 1,
      student_id: r.hall_ticket_no,
      student_name: r.student_name,
      score: r.score ?? 0,
      percentage: r.percentage,
      answered: r.correct_count ?? 0,
      time_taken_seconds: r.time_taken_seconds ?? 0,
    }));

  const nonWaitingHts = new Set(
    attemptList
      .filter((a) => {
        const st = String(a.status || '').toLowerCase();
        return st && !['waiting', 'waiting_verification', 'in_lobby'].includes(st);
      })
      .map((a) => String(a.hall_ticket_no || '').toUpperCase().trim())
      .filter(Boolean)
  );
  const activeWaitingSockets = waitingSockets.filter(
    (s) => !nonWaitingHts.has(String(s.hallTicket || '').toUpperCase().trim())
  );
  const waitingFormatted = activeWaitingSockets.map((s) => ({
    hall_ticket_no: s.hallTicket,
    student_name: s.studentName,
    section: s.section,
    joined_at: new Date(s.joinedAt).toISOString(),
    status: 'waiting',
  }));

  const monitorPayload = {
    event: 'ROOM_TELEMETRY',
    exam_code: code,
    queue_count: activeWaitingSockets.length,
    joined_count: connectedCount,
    submitted_count: completedList.length,
    terminated_count: terminatedCount,
    total_enrolled: Math.max(attemptList.length, connectedCount),
    live_ranks: ranked.slice(0, 50),
    waiting_students: waitingFormatted,
    timestamp: Date.now(),
  };

  // Lightweight anonymized payload for student lobby sockets (never broadcast classmate PII or ranks)
  const studentLobbyPayload = {
    ...monitorPayload,
    live_ranks: [],
    waiting_students: [],
  };

  // Broadcast scoped telemetry to all rooms
  io.to(`lobby:${code}`).emit('telemetry:update', studentLobbyPayload);
  io.to(`leaderboard:${code}`).emit('telemetry:update', monitorPayload);
  io.to(`monitor:${code}`).emit('telemetry:update', monitorPayload);

  // Backwards compatibility for existing views (counts preserved, zero PII exposed on lobby room)
  io.to(`lobby:${code}`).emit('lobby:update', {
    participants: [],
    meta: {
      enrolled: monitorPayload.total_enrolled,
      connected: connectedCount,
      pending: Math.max(0, monitorPayload.total_enrolled - connectedCount),
      queue_count: waitingSockets.length,
      submitted_count: completedList.length,
      terminated_count: terminatedCount,
    },
  });

  const snapshot = {
    event: 'LEADERBOARD_SNAPSHOT',
    exam_id: code,
    top_ranks: ranked.slice(0, 50),
    total_active: completedList.length,
    timestamp: Date.now(),
  };
  io.to(`leaderboard:${code}`).emit('LEADERBOARD_SNAPSHOT', snapshot);
}

// ─────────────────────────────────────────────
// SOCKET.IO INITIALIZATION
// ─────────────────────────────────────────────

export function initSocketIO(httpServer: HttpServer): IOServer {
  const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  io = new IOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const cleanOrigin = origin.replace(/\/+$/, '');
        const isAllowedDomain =
          cleanOrigin.endsWith('.onrender.com') ||
          cleanOrigin.endsWith('.render.com') ||
          cleanOrigin.endsWith('.vercel.app') ||
          cleanOrigin.endsWith('.logicwhilelire.com') ||
          cleanOrigin.includes('logicwhilelire') ||
          cleanOrigin.startsWith('http://localhost:') ||
          cleanOrigin.startsWith('http://127.0.0.1:');
        if (allowedOrigins.includes(cleanOrigin) || allowedOrigins.includes(origin) || isAllowedDomain) {
          return callback(null, true);
        }
        callback(new Error('CORS: Socket origin not allowed'));
      },
      methods: ['GET', 'POST'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 60000,
    pingInterval: 25000,
    maxHttpBufferSize: 1e6,
    perMessageDeflate: {
      threshold: 1024,
    },
  });

  io.on('connection', (socket: Socket) => {
    console.log(`[Socket.io] Client connected: ${socket.id}`);

    // Exam timer room
    socket.on('exam:join', async ({ attemptId, examCode, hallTicket, sessionToken, deviceId, tabId }: {
      attemptId: string;
      examCode: string;
      hallTicket?: string;
      sessionToken?: string;
      deviceId?: string;
      tabId?: string;
    }) => {
      if (!attemptId || !examCode) return;
      const code = examCode.toUpperCase();

      const { data: exam } = await supabase
        .from('exam_codes')
        .select('*')
        .eq('exam_code', code)
        .maybeSingle();

      if (!exam) {
        socket.emit('error', { status: 404, code: 'EXAM_NOT_FOUND', message: 'Exam not found or unavailable' });
        return;
      }

      const isUuidAtt = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(attemptId));
      let att: any = null;
      if (isUuidAtt) {
        const { data: byId } = await supabase
          .from('exam_code_attempts')
          .select('id, hall_ticket_no, status, session_token')
          .eq('id', attemptId)
          .maybeSingle();
        att = byId;
      } else if (hallTicket) {
        const { data: byHt } = await supabase
          .from('exam_code_attempts')
          .select('id, hall_ticket_no, status, session_token')
          .eq('exam_code', code)
          .eq('hall_ticket_no', String(hallTicket).toUpperCase().trim())
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        att = byHt;
      }

      const resolvedHt = String(att?.hall_ticket_no || hallTicket || '').toUpperCase().trim();
      const isEligible = await validateStudentEligibility(exam, resolvedHt || undefined);
      if (!isEligible) {
        socket.emit('error', { status: 404, code: 'EXAM_NOT_FOUND', message: 'Exam not found or unavailable for your section' });
        return;
      }

      if (att && ['terminated', 'Terminated - violation', 'terminated_cheating', 'terminated_violation', 'completed', 'submitted', 'auto_submitted_expired'].includes(att.status)) {
        socket.emit('SESSION_ENDED', { event: 'SESSION_ENDED', code: 'SESSION_ENDED', examCode: code, status: att.status });
        return;
      }

      if (att?.session_token && sessionToken && String(att.session_token) !== String(sessionToken)) {
        socket.emit('SESSION_EVICTED', {
          event: 'SESSION_EVICTED',
          code: 'SESSION_EVICTED',
          examCode: code,
          message: 'Your exam session is already active in another browser or device.',
        });
        return;
      }

      if (resolvedHt && deviceId) {
        const conflict = checkConcurrentDeviceConflict({
          examCode: code,
          hallTicket: resolvedHt,
          deviceId,
          tabId,
          sessionToken,
        });
        if (conflict.conflict) {
          socket.emit('SESSION_EVICTED', {
            event: 'SESSION_EVICTED',
            code: conflict.code || 'CONCURRENT_DEVICE_ACTIVE',
            examCode: code,
            message: conflict.message,
          });
          return;
        }
      }

      if (resolvedHt) {
        removeWaitingStudent(code, resolvedHt);
        evictPriorAttemptSockets({
          examCode: code,
          hallTicket: resolvedHt,
          attemptId: att?.id ? String(att.id) : String(attemptId),
          keepSocketId: socket.id,
          sessionToken: sessionToken || att?.session_token,
          deviceId,
          tabId,
        });
      }

      const room = `exam:${attemptId}`;
      socket.join(room);
      socket.join(`exam:${code}`);
      await sendTimerTick(socket, examCode);
      const joinClock = getAuthoritativeExamClock(code);
      if (joinClock.paused) {
        socket.emit('EXAM_PAUSED', { event: 'EXAM_PAUSED', ...joinClock, timestamp: joinClock.server_now_ms });
      } else if (joinClock.stopped) {
        socket.emit('EXAM_STOPPED', { event: 'EXAM_STOPPED', ...joinClock, timestamp: joinClock.server_now_ms });
      }
      if (!timerIntervals.has(room)) {
        const interval = setInterval(async () => {
          if (!io) return;
          await sendTimerTickToRoom(room, examCode);
        }, 1000);
        timerIntervals.set(room, interval);
      }
    });

    socket.on('exam:leave', (payload?: { examCode?: string; hallTicket?: string }) => {
      const mappedKey = socketToActiveExamKey.get(socket.id);
      if (mappedKey) {
        socketToActiveExamKey.delete(socket.id);
        const entry = activeExamClients.get(mappedKey);
        if (entry && entry.socketId === socket.id) {
          activeExamClients.delete(mappedKey);
        }
      } else if (payload?.examCode && payload?.hallTicket) {
        const key = activeClientKey(payload.examCode, payload.hallTicket);
        const entry = activeExamClients.get(key);
        if (entry && entry.socketId === socket.id) {
          activeExamClients.delete(key);
        }
      }
    });

    // Helper: verify Admin or Inspector identity from socket payload, auth, header, or HttpOnly cookie
    const verifyAdminOrInspectorSocket = async (payloadToken?: string): Promise<{ role: string; email?: string } | null> => {
      try {
        const cookieHeader = String(socket.handshake.headers?.cookie || '');
        const cookieMatch = cookieHeader.match(/(?:^|;\s*)(?:admin_token|inspector_token)=([^;]+)/i);
        const cookieToken = cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
        const authTok =
          payloadToken ||
          (socket.handshake.auth as any)?.token ||
          (typeof socket.handshake.headers?.authorization === 'string'
            ? socket.handshake.headers.authorization.replace(/^Bearer\s+/i, '')
            : '') ||
          cookieToken;
        if (!authTok) return null;

        if (process.env.DEMO_MODE === 'true' && process.env.NODE_ENV !== 'production') {
          if (['demo-admin-token-2026', 'demo-super-admin-token', 'demo-admin-token'].includes(authTok)) {
            return { role: 'super_admin' };
          }
          if (authTok === 'demo-inspector-token-2026') {
            return { role: 'inspector' };
          }
        }

        const jwt = await import('jsonwebtoken');
        const { getAdminJwtSecret, isStaffTokenActive } = await import('../middleware/adminAuth');
        const decoded: any = jwt.default.verify(authTok, getAdminJwtSecret());
        const role = String(decoded?.role || '').toLowerCase();
        if (!['super_admin', 'admin', 'inspector'].includes(role)) return null;
        const staffId = String(decoded?.staff_id || decoded?.id || '');
        if (staffId && !(await isStaffTokenActive(staffId))) return null;
        return { role, email: decoded?.email };
      } catch {
        return null;
      }
    };

    // Waiting lobby room
    socket.on('lobby:join', async (data: {
      examCode: string;
      hallTicket?: string;
      studentName?: string;
      section?: string;
      token?: string;
    }) => {
      if (!data?.examCode) return;
      const code = data.examCode.toUpperCase();

      const { data: exam } = await supabase
        .from('exam_codes')
        .select('*')
        .eq('exam_code', code)
        .maybeSingle();

      if (!exam) {
        socket.emit('error', { status: 404, code: 'EXAM_NOT_FOUND', message: 'Exam not found or unavailable' });
        return;
      }

      if (!data.hallTicket) {
        const staff = await verifyAdminOrInspectorSocket(data.token);
        if (staff) {
          socket.join(`lobby:${code}`);
          scheduleThrottledRoomUpdate(code);
          return;
        }
      }

      const isEligible = await validateStudentEligibility(exam, data.hallTicket);
      if (!isEligible) {
        socket.emit('error', { status: 404, code: 'EXAM_NOT_FOUND', message: 'Exam not found or unavailable for your section' });
        return;
      }

      socket.join(`lobby:${code}`);

      if (!lobbyConnections.has(code)) lobbyConnections.set(code, new Set());
      lobbyConnections.get(code)!.add(socket.id);

      let resolvedName = data.studentName;
      let resolvedSection = data.section;
      if (data.hallTicket) {
        const { data: stu } = await supabase
          .from('students')
          .select('name, first_name, last_name, section')
          .or(`hall_ticket.eq.${data.hallTicket},roll_number.eq.${data.hallTicket}`)
          .maybeSingle();
        if (stu) {
          if (!resolvedName || resolvedName === data.hallTicket || resolvedName === 'Student Candidate') {
            resolvedName = stu.name || `${stu.first_name || ''} ${stu.last_name || ''}`.trim() || data.hallTicket;
          }
          if (!resolvedSection || resolvedSection === 'General') {
            resolvedSection = stu.section || 'A';
          }
        }
      }

      // Record student details for queue tracking
      const studentInfo: LobbyStudent = {
        socketId: socket.id,
        examCode: code,
        hallTicket: data.hallTicket || `HT-${socket.id.slice(0, 6).toUpperCase()}`,
        studentName: resolvedName || data.studentName || 'Student Candidate',
        section: resolvedSection || data.section || 'General',
        joinedAt: Date.now(),
      };
      socketStudents.set(socket.id, studentInfo);

      // Ensure attempt record exists in database for this student so inspector release never 404s
      if (data.hallTicket) {
        const ht = String(data.hallTicket).toUpperCase().trim();
        (async () => {
          try {
            const { data: existing } = await supabase
              .from('exam_code_attempts')
              .select('id, status')
              .eq('exam_code', code)
              .ilike('hall_ticket_no', ht)
              .maybeSingle();

            if (!existing) {
              const startIso = new Date().toISOString();
              const newToken = `tok_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
              const ins = await supabase
                .from('exam_code_attempts')
                .insert({
                  hall_ticket_no: ht,
                  exam_code: code,
                  student_name: resolvedName || data.studentName || ht,
                  status: 'waiting_verification',
                  override_reason: 'status:waiting_verification',
                  start_time: startIso,
                  session_token: newToken,
                });

              if (ins.error && (ins.error.code === '23514' || ins.error.code === '23502')) {
                await supabase
                  .from('exam_code_attempts')
                  .insert({
                    hall_ticket_no: ht,
                    exam_code: code,
                    student_name: resolvedName || data.studentName || ht,
                    status: 'in_progress',
                    override_reason: 'status:waiting_verification',
                    start_time: startIso,
                    session_token: newToken,
                  });
              }
            }
          } catch {
            // Non-fatal logging
          }
        })();
      }

      // Schedule throttled room update (max 1/sec)
      scheduleThrottledRoomUpdate(code);

      // RECONNECT SYNC:
      // If EXAM_STARTED already fired, immediately push it to this socket
      // with correct elapsed time so late joiners / reconnectors catch up.
      const startedState = examStartedState.get(code);
      if (startedState) {
        const elapsed = Math.floor((Date.now() - startedState.server_start_time) / 1000);
        const remainingSeconds = Math.max(0, startedState.duration_seconds - elapsed);
        if (startedState.allow_late_join || remainingSeconds > 0) {
          console.log(
            `[Socket.io] Reconnect-sync EXAM_STARTED -> ${socket.id} ` +
            `(${code}, elapsed=${elapsed}s, remaining=${remainingSeconds}s)`
          );
          socket.emit('EXAM_STARTED', {
            event: 'EXAM_STARTED',
            exam_id: startedState.exam_id,
            server_start_time: startedState.server_start_time,
            duration_seconds: startedState.duration_seconds,
            allow_late_join: startedState.allow_late_join,
            elapsed_seconds: elapsed,
          });
        }
      }
    });

    // Live monitor room — STRICTLY Admin & Inspector only
    socket.on('monitor:join', async (payload: { examCode: string; token?: string }) => {
      if (!payload?.examCode) return;
      const staff = await verifyAdminOrInspectorSocket(payload.token);
      if (!staff) {
        socket.emit('monitor:error', { error: 'Admin or Inspector authentication required for Live Monitoring.' });
        return;
      }
      const code = payload.examCode.toUpperCase();
      socket.join(`monitor:${code}`);
      socket.join('staff:monitors');
      scheduleThrottledRoomUpdate(code);
      // Immediately push any fresh RAM-cached camera thumbnails and pull live frames from active students
      for (const cachedSnap of getEphemeralCamSnapshots(code)) {
        socket.emit('cam:snapshot', cachedSnap);
      }
      io?.to(`exam:${code}`).emit('monitor:request_snapshots', { examCode: code, timestamp: Date.now() });
    });

    // Leaderboard room — STRICTLY Admin & Inspector only
    socket.on('leaderboard:join', async (payload: { examCode: string; token?: string }) => {
      if (!payload?.examCode) return;
      const staff = await verifyAdminOrInspectorSocket(payload.token);
      if (!staff) {
        socket.emit('leaderboard:error', { error: 'Leaderboard is visible exclusively to Admin and Inspector logins.' });
        return;
      }
      const code = payload.examCode.toUpperCase();
      socket.join(`leaderboard:${code}`);
      scheduleThrottledRoomUpdate(code);
    });

    // Admin config updates (e.g. max violations / tab strikes policy) — STRICTLY Admin & Inspector only
    socket.on('admin:exam_config', async (data: { examCode: string; maxViolations: number; token?: string }) => {
      if (!data?.examCode) return;
      const staff = await verifyAdminOrInspectorSocket(data.token);
      if (!staff) {
        socket.emit('admin:error', { error: 'Admin or Inspector authentication required.' });
        return;
      }
      const code = data.examCode.toUpperCase();
      const limit = Math.max(1, Math.min(20, Number(data.maxViolations) || 3));
      try {
        await supabase.from('exam_codes').update({ max_violations: limit }).eq('exam_code', code);
      } catch {}
      io?.to(`lobby:${code}`).emit('exam:config', { examCode: code, maxViolations: limit });
      io?.to(`monitor:${code}`).emit('exam:config', { examCode: code, maxViolations: limit });
      io?.to(`exam:${code}`).emit('exam:config', { examCode: code, maxViolations: limit });
    });

    // Instructions screen room
    socket.on('instructions:join', async (data: { examCode: string; hallTicket?: string }) => {
      if (!data?.examCode) return;
      const code = data.examCode.toUpperCase();
      socket.join(`instructions:${code}`);
      socket.join(`lobby:${code}`);

      // Check if already released or exam started
      const isRel = isStudentReleasedInMemory(code, data.hallTicket);
      if (isRel) {
        socket.emit('STUDENT_RELEASED', {
          event: 'STUDENT_RELEASED',
          examCode: code,
          hallTicket: data.hallTicket,
          timestamp: Date.now(),
        });
      }

      const startedState = examStartedState.get(code);
      if (startedState) {
        const elapsed = Math.floor((Date.now() - startedState.server_start_time) / 1000);
        const remainingSeconds = Math.max(0, startedState.duration_seconds - elapsed);
        if (startedState.allow_late_join || remainingSeconds > 0) {
          socket.emit('EXAM_STARTED', {
            event: 'EXAM_STARTED',
            exam_id: startedState.exam_id,
            server_start_time: startedState.server_start_time,
            duration_seconds: startedState.duration_seconds,
            allow_late_join: startedState.allow_late_join,
            elapsed_seconds: elapsed,
          });
        }
      }
    });

    // Ephemeral live camera snapshot relay (Admin/Inspector monitor ONLY — ZERO recording to DB/disk)
    socket.on('cam:snapshot', async (data: {
      examCode?: string;
      hallTicket?: string;
      studentName?: string;
      attemptId?: string;
      session_token?: string;
      currentSection?: string;
      faceStatus?: string;
      hasCamera?: boolean;
      dataUrl?: string;
      violationCount?: number;
    }) => {
      const code = String(data?.examCode || '').toUpperCase().trim();
      const ht = String(data?.hallTicket || '').toUpperCase().trim();
      if (!code || !ht) return;

      const key = activeClientKey(code, ht);
      const socketBound = socketToActiveExamKey.get(socket.id) === key;
      const activeEntry = activeExamClients.get(key);
      const tokenMatches = Boolean(
        data?.session_token &&
        activeEntry?.sessionToken &&
        timingSafeStringEqual(String(data.session_token).trim(), activeEntry.sessionToken)
      );

      if (!socketBound && !tokenMatches) {
        if (!data?.attemptId || !data?.session_token) return;
        try {
          const { data: att } = await supabase
            .from('exam_code_attempts')
            .select('id, session_token')
            .eq('id', String(data.attemptId).trim())
            .eq('exam_code', code)
            .ilike('hall_ticket_no', ht)
            .maybeSingle();
          if (
            !att ||
            !att.session_token ||
            !timingSafeStringEqual(String(data.session_token).trim(), String(att.session_token))
          ) {
            return;
          }
        } catch {
          return;
        }
      }

      recordEphemeralCamSnapshot(data);
    });

    socket.on('disconnect', () => {
      console.log(`[Socket.io] Client disconnected: ${socket.id}`);
      const activeKey = socketToActiveExamKey.get(socket.id);
      if (activeKey) {
        socketToActiveExamKey.delete(socket.id);
        const entry = activeExamClients.get(activeKey);
        if (entry && entry.socketId === socket.id) {
          entry.socketId = undefined;
        }
      }
      const cleanupEmptyRoom = (code: string) => {
        const remaining = lobbyConnections.get(code)?.size ?? 0;
        if (remaining === 0) {
          lobbyConnections.delete(code);
          const throttler = roomThrottlers.get(code);
          if (throttler) {
            if (throttler.scheduledTimeout) clearTimeout(throttler.scheduledTimeout);
            if (throttler.pulseInterval) clearInterval(throttler.pulseInterval);
            roomThrottlers.delete(code);
          }
          roomExamDurationCache.delete(code);
        }
      };

      const student = socketStudents.get(socket.id);
      if (student) {
        socketStudents.delete(socket.id);
        const code = student.examCode;
        if (lobbyConnections.has(code)) {
          lobbyConnections.get(code)!.delete(socket.id);
        }
        cleanupEmptyRoom(code);
        if (lobbyConnections.has(code)) scheduleThrottledRoomUpdate(code);
      } else {
        for (const [code, sockets] of lobbyConnections.entries()) {
          if (sockets.has(socket.id)) {
            sockets.delete(socket.id);
            cleanupEmptyRoom(code);
            if (lobbyConnections.has(code)) scheduleThrottledRoomUpdate(code);
          }
        }
      }
    });
  });

  return io;
}

// Timer helpers

async function computeRemainingSeconds(examCode: string): Promise<{
  remaining: number;
  status: string;
  clock: AuthoritativeExamClock;
}> {
  const code = String(examCode || '').toUpperCase().trim();
  const existingStarted = examStartedState.get(code);
  let fallbackDuration = existingStarted?.duration_seconds || 3600;
  let fallbackStartedAt: number | null = existingStarted?.server_start_time ?? null;

  const { data: exam } = await supabase
    .from('exam_codes')
    .select('duration_minutes, started_at, end_time, is_active')
    .eq('exam_code', code)
    .maybeSingle();

  if (exam) {
    if (Number(exam.duration_minutes) > 0 && !existingStarted) {
      fallbackDuration = Number(exam.duration_minutes) * 60;
    }
    if (exam.started_at && !existingStarted) {
      const parsedStart = new Date(exam.started_at).getTime();
      if (Number.isFinite(parsedStart)) {
        fallbackStartedAt = parsedStart;
        examStartedState.set(code, {
          exam_id: code,
          server_start_time: parsedStart,
          duration_seconds: fallbackDuration,
          allow_late_join: true,
        });
      }
    }
  }

  const clock = getAuthoritativeExamClock(code, fallbackDuration, fallbackStartedAt);
  if (clock.stopped || (exam && exam.is_active === false && !clock.paused)) {
    return {
      remaining: 0,
      status: 'expired',
      clock: { ...clock, remaining_seconds: 0, stopped: true },
    };
  }
  const status = clock.paused ? 'paused' : clock.remaining_seconds > 0 ? 'in_progress' : 'expired';
  return { remaining: clock.remaining_seconds, status, clock };
}

async function sendTimerTick(socket: Socket, examCode: string) {
  const { remaining, status, clock } = await computeRemainingSeconds(examCode);
  socket.emit('timer:tick', {
    remaining_seconds: remaining,
    status,
    control_state: clock.control_state,
    paused: clock.paused,
    stopped: clock.stopped,
    accumulated_paused_ms: clock.accumulated_paused_ms,
    adjusted_end_time_ms: clock.adjusted_end_time_ms,
    server_now_ms: clock.server_now_ms,
  });
  if (remaining === 0 && !clock.paused && clock.started_at_ms) {
    socket.emit('exam:auto-submit', { reason: clock.stopped ? 'admin_stopped' : 'time_expired' });
  }
}

async function sendTimerTickToRoom(room: string, examCode: string) {
  if (!io) return;
  const { remaining, status, clock } = await computeRemainingSeconds(examCode);
  io.to(room).emit('timer:tick', {
    remaining_seconds: remaining,
    status,
    control_state: clock.control_state,
    paused: clock.paused,
    stopped: clock.stopped,
    accumulated_paused_ms: clock.accumulated_paused_ms,
    adjusted_end_time_ms: clock.adjusted_end_time_ms,
    server_now_ms: clock.server_now_ms,
  });
  if (remaining === 0 && !clock.paused && clock.started_at_ms) {
    io.to(room).emit('exam:auto-submit', { reason: clock.stopped ? 'admin_stopped' : 'time_expired' });
    const interval = timerIntervals.get(room);
    if (interval) {
      clearInterval(interval);
      timerIntervals.delete(room);
    }
  }
}

export async function emitLobbyUpdate(examCode: string) {
  scheduleThrottledRoomUpdate(examCode);
}

export async function emitLeaderboardSnapshot(examCode: string) {
  scheduleThrottledRoomUpdate(examCode);
}

export async function emitLeaderboardUpdate(examCode: string) {
  scheduleThrottledRoomUpdate(examCode);
}

/**
 * Broadcast EXAM_STARTED to all sockets in lobby:{examCode}.
 * Anchored to server-authoritative clock and synchronously dispatches to all waiting candidates.
 */
export async function broadcastExamStarted(params: {
  examCode: string;
  durationSeconds: number;
  allowLateJoin?: boolean;
  serverStartTime?: number;
}): Promise<{ payload: ExamStartedState; alreadyStarted: boolean }> {
  const code = params.examCode.toUpperCase();

  // Check existing state to preserve clock anchor
  const existing = examStartedState.get(code);
  let state: ExamStartedState;
  let alreadyStarted = false;

  if (existing) {
    state = existing;
    alreadyStarted = true;
    console.log(`[Socket.io] EXAM_STARTED re-sync for active exam ${code} (start_time=${state.server_start_time})`);
  } else {
    const serverStartTime =
      typeof params.serverStartTime === 'number' && Number.isFinite(params.serverStartTime) && params.serverStartTime > 0
        ? params.serverStartTime
        : Date.now();
    state = {
      exam_id: code,
      server_start_time: serverStartTime,
      duration_seconds: params.durationSeconds,
      allow_late_join: params.allowLateJoin ?? true,
    };
    // Store before emitting so reconnectors immediately see it
    examStartedState.set(code, state);
    examPauseMeta.set(code, { pausedAtMs: null, accumulatedPausedMs: 0 });
  }

  examControlState.set(code, 'started');
  if (io) {
    const elapsed = Math.floor((Date.now() - state.server_start_time) / 1000);
    const payload = {
      event: 'EXAM_STARTED',
      ...state,
      elapsed_seconds: elapsed,
      remaining_seconds: Math.max(0, state.duration_seconds - elapsed),
    };
    markStudentReleased(code);
    console.log(`[Socket.io] Broadcasting EXAM_STARTED to lobby:${code}, instructions:${code}`, payload);
    io.to(`lobby:${code}`).emit('EXAM_STARTED', payload);
    io.to(`instructions:${code}`).emit('EXAM_STARTED', payload);
    io.to(`exam:${code}`).emit('EXAM_STARTED', payload);

    // Also broadcast student release to release all candidates simultaneously
    const releasePayload = {
      event: 'STUDENT_RELEASED',
      examCode: code,
      all: true,
      timestamp: Date.now(),
    };
    io.to(`lobby:${code}`).emit('STUDENT_RELEASED', releasePayload);
    io.to(`instructions:${code}`).emit('STUDENT_RELEASED', releasePayload);
    io.to(`exam:${code}`).emit('STUDENT_RELEASED', releasePayload);
  }

  // Start throttled 1-second pulse for ranks and monitor
  const throttler = roomThrottlers.get(code);
  if (throttler && !throttler.pulseInterval) {
    throttler.pulseInterval = setInterval(() => {
      scheduleThrottledRoomUpdate(code);
    }, 1000);
  }

  scheduleThrottledRoomUpdate(code);

  return { payload: state, alreadyStarted };
}

/**
 * Broadcasts server-authoritative exam lifecycle control commands (lobby / pause / resume / stop)
 * across Socket.IO rooms and Supabase Realtime channels so remote candidate sessions sync immediately.
 */
export async function broadcastExamControlCommand(
  examCode: string,
  action: 'lobby' | 'pause' | 'resume' | 'stop',
  examMeta?: { durationSeconds?: number; startedAtMs?: number | null }
): Promise<{ state: 'lobby' | 'started' | 'paused' | 'stopped' }> {
  const code = examCode.toUpperCase();
  const prevState = examControlState.get(code) || (examStartedState.has(code) ? 'started' : 'idle');
  const pauseMeta = examPauseMeta.get(code) || { pausedAtMs: null, accumulatedPausedMs: 0 };
  const nowMs = Date.now();
  const fallbackDurSec = Math.max(60, Number(examMeta?.durationSeconds || examStartedState.get(code)?.duration_seconds || 3600));
  const fallbackStartedMs = examMeta?.startedAtMs || examStartedState.get(code)?.server_start_time || nowMs;

  const nextState: 'lobby' | 'started' | 'paused' | 'stopped' =
    action === 'lobby'
      ? 'lobby'
      : action === 'pause'
      ? 'paused'
      : action === 'resume'
      ? 'started'
      : 'stopped';

  if (action === 'pause') {
    if (prevState !== 'paused' || !pauseMeta.pausedAtMs) {
      pauseMeta.pausedAtMs = nowMs;
    }
    examPauseMeta.set(code, pauseMeta);
  } else if (action === 'resume') {
    if (pauseMeta.pausedAtMs) {
      pauseMeta.accumulatedPausedMs += Math.max(0, nowMs - pauseMeta.pausedAtMs);
      pauseMeta.pausedAtMs = null;
    }
    if (!examStartedState.has(code)) {
      examStartedState.set(code, {
        exam_id: code,
        server_start_time: fallbackStartedMs,
        duration_seconds: fallbackDurSec,
        allow_late_join: true,
      });
    }
    examPauseMeta.set(code, pauseMeta);
  } else if (action === 'lobby') {
    examStartedState.delete(code);
    examPauseMeta.set(code, { pausedAtMs: null, accumulatedPausedMs: 0 });
  } else if (action === 'stop') {
    if (pauseMeta.pausedAtMs) {
      pauseMeta.accumulatedPausedMs += Math.max(0, nowMs - pauseMeta.pausedAtMs);
      pauseMeta.pausedAtMs = null;
    }
    examPauseMeta.set(code, pauseMeta);
  }

  examControlState.set(code, nextState);
  const clockSnapshot = getAuthoritativeExamClock(code);
  const eventName =
    action === 'lobby'
      ? 'EXAM_LOBBY_OPEN'
      : action === 'pause'
      ? 'EXAM_PAUSED'
      : action === 'resume'
      ? 'EXAM_RESUMED'
      : 'EXAM_STOPPED';

  const payload = {
    event: eventName,
    examCode: code,
    state: nextState,
    ...clockSnapshot,
    timestamp: nowMs,
  };

  if (io) {
    io.to(`exam:${code}`).emit(eventName, payload);
    io.to(`lobby:${code}`).emit(eventName, payload);
    io.to(`instructions:${code}`).emit(eventName, payload);
    io.to(`monitor:${code}`).emit(eventName, payload);
  }

  try {
    const realtimeEvent =
      action === 'pause'
        ? 'admin_pause'
        : action === 'resume'
        ? 'admin_resume'
        : action === 'stop'
        ? 'admin_terminate'
        : 'admin_broadcast';
    const channel = supabase.channel(`realtime:monitor-${code}`);
    if (typeof (channel as any)?.send === 'function') {
      await (channel as any).send({
        type: 'broadcast',
        event: realtimeEvent,
        payload:
          action === 'lobby'
            ? { examCode: code, message: `Exam Lobby for ${code} is now OPEN.` }
            : { examCode: code },
      });
    }
  } catch {
    // Non-fatal realtime channel fallback
  }

  return { state: nextState };
}

export function stopLeaderboardStream(examCode: string) {
  const code = examCode.toUpperCase();
  const throttler = roomThrottlers.get(code);
  if (throttler?.pulseInterval) {
    clearInterval(throttler.pulseInterval);
    throttler.pulseInterval = null;
  }
  const interval = leaderboardIntervals.get(code);
  if (interval) {
    clearInterval(interval);
    leaderboardIntervals.delete(code);
  }
}

export function getLobbyStats(examCode: string): { enrolled: number; connected: number; pending: number; queue_count: number } {
  const code = examCode.toUpperCase();
  const connected = lobbyConnections.get(code)?.size ?? 0;
  const waiting = getWaitingStudents(code).length;
  return { enrolled: connected, connected, pending: 0, queue_count: waiting };
}

export function stopAttemptTimer(attemptId: string) {
  const room = `exam:${attemptId}`;
  const interval = timerIntervals.get(room);
  if (interval) {
    clearInterval(interval);
    timerIntervals.delete(room);
  }
}

export function broadcastViolationToMonitor(examCode: string, payload: any): void {
  if (!io) return;
  const code = examCode.toUpperCase();
  io.to(`monitor:${code}`).emit('proctor:violation', payload);
  io.to(`monitor:${code}`).emit('violation:new', payload);
  scheduleThrottledRoomUpdate(code);
}

export function broadcastStudentReleased(params: {
  examCode: string;
  hallTicket: string;
  attemptId: string;
  serverStartTime?: number;
  durationSeconds?: number;
}): void {
  const code = params.examCode.toUpperCase();
  const ht = params.hallTicket.toUpperCase();
  markStudentReleased(code, ht);
  removeWaitingStudent(code, ht);
  if (!io) return;
  const payload = {
    event: 'STUDENT_RELEASED',
    examCode: code,
    hallTicket: ht,
    attemptId: params.attemptId,
    server_start_time: params.serverStartTime,
    duration_seconds: params.durationSeconds,
    timestamp: Date.now(),
  };
  io.to(`lobby:${code}`).emit('STUDENT_RELEASED', payload);
  io.to(`instructions:${code}`).emit('STUDENT_RELEASED', payload);
  io.to(`exam:${code}`).emit('STUDENT_RELEASED', payload);
  scheduleThrottledRoomUpdate(code);
}

export function broadcastStudentRejected(params: {
  examCode: string;
  hallTicket: string;
  reason?: string;
}): void {
  if (!io) return;
  const code = params.examCode.toUpperCase();
  const ht = params.hallTicket.toUpperCase();
  io.to(`lobby:${code}`).emit('STUDENT_REJECTED', {
    event: 'STUDENT_REJECTED',
    examCode: code,
    hallTicket: ht,
    reason: params.reason || 'Entry rejected by exam administrator',
    timestamp: Date.now(),
  });
  scheduleThrottledRoomUpdate(code);
}

export function broadcastStudentBlocked(params: {
  examCode: string;
  hallTicket: string;
  reason?: string;
}): void {
  if (!io) return;
  const code = params.examCode.toUpperCase();
  const ht = params.hallTicket.toUpperCase();
  io.to(`lobby:${code}`).emit('STUDENT_BLOCKED', {
    event: 'STUDENT_BLOCKED',
    examCode: code,
    hallTicket: ht,
    reason: params.reason || 'Candidate blocked by exam supervisor',
    timestamp: Date.now(),
  });
  scheduleThrottledRoomUpdate(code);
}

export function broadcastAttemptReset(params: {
  examCode: string;
  hallTicket: string;
}): void {
  if (!io) return;
  const code = params.examCode.toUpperCase();
  const ht = params.hallTicket.toUpperCase();
  io.to(`lobby:${code}`).emit('ATTEMPT_RESET', {
    event: 'ATTEMPT_RESET',
    examCode: code,
    hallTicket: ht,
    timestamp: Date.now(),
  });
  scheduleThrottledRoomUpdate(code);
}

export function emitCandidateRoomEvent(examCode: string, eventName: string, payload: any): void {
  if (!io) return;
  const code = String(examCode || '').toUpperCase().trim();
  if (!code || !eventName) return;
  io.to(`exam:${code}`).emit(eventName, payload);
  io.to(`lobby:${code}`).emit(eventName, payload);
  io.to(`instructions:${code}`).emit(eventName, payload);
}

const attemptCameraBlockedMap = new Map<string, { blocked: boolean; reason: string; updatedAt: number }>();

function getCameraStateKeys(
  examCode: string,
  ids?: { attemptId?: string | null; hallTicket?: string | null }
): string[] {
  const code = String(examCode || '').toUpperCase().trim();
  const keys: string[] = [];
  if (ids?.attemptId) keys.push(`${code}::att::${String(ids.attemptId).trim()}`);
  if (ids?.hallTicket) keys.push(`${code}::ht::${String(ids.hallTicket).toUpperCase().trim()}`);
  return keys;
}

export function setAttemptCameraBlocked(
  examCode: string,
  ids: { attemptId?: string | null; hallTicket?: string | null },
  blocked: boolean,
  reason = ''
): void {
  const keys = getCameraStateKeys(examCode, ids);
  const entry = { blocked: Boolean(blocked), reason: String(reason || '').slice(0, 64), updatedAt: Date.now() };
  for (const k of keys) {
    attemptCameraBlockedMap.set(k, entry);
  }
}

export function clearAttemptCameraState(
  examCode: string,
  ids: { attemptId?: string | null; hallTicket?: string | null }
): void {
  const keys = getCameraStateKeys(examCode, ids);
  for (const k of keys) {
    attemptCameraBlockedMap.delete(k);
  }
}

export function isAttemptCameraBlocked(
  examCode: string,
  ids: { attemptId?: string | null; hallTicket?: string | null },
  attemptObj?: Record<string, any> | null
): { blocked: boolean; reason: string } {
  const keys = getCameraStateKeys(examCode, {
    attemptId: ids?.attemptId || attemptObj?.id,
    hallTicket: ids?.hallTicket || attemptObj?.hall_ticket_no || attemptObj?.hall_ticket,
  });
  let latestEntry: { blocked: boolean; reason: string; updatedAt: number } | null = null;
  for (const k of keys) {
    const e = attemptCameraBlockedMap.get(k);
    if (e && (!latestEntry || e.updatedAt > latestEntry.updatedAt)) {
      latestEntry = e;
    }
  }
  if (latestEntry) {
    return { blocked: latestEntry.blocked, reason: latestEntry.reason };
  }
  if (attemptObj?.section_timers?.__meta?.camera_blocked === true) {
    return {
      blocked: true,
      reason: String(attemptObj.section_timers.__meta.camera_blocked_reason || 'camera_blocked'),
    };
  }
  return { blocked: false, reason: '' };
}

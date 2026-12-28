/**
 * inspectorRoutes.ts — LogicWhile LiRE Master Inspector Command & Candidate Communication Engine
 * Provides complete monitoring oversight, live broadcast, candidate reprimands, session freeze/extension,
 * and automated email dispatching (reply emails, OTPs, receipts, inspector alert messages).
 */

import { Router, Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { adminAuth, requireRole } from '../middleware/adminAuth';
import { otpRateLimit, mailDispatchRateLimit } from '../middleware/rateLimiter';
import { validateBody, inspectorBroadcastSchema, inspectorCandidateActionSchema } from '../middleware/validate';
import {
  sendExamInvitationEmail,
  sendCandidateSubmissionReceiptEmail,
  sendInspectorIssueAlertEmail,
  sendInspectorDirectNoticeEmail,
  sendOtpEmail,
  sendResultEmail,
} from '../services/emailService';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { verifyOptionalAdmin, verifyOptionalStudent, timingSafeStringEqual } from '../utils/requestAuth';
import { getPrimaryClientOrigin } from '../utils/url';


const router = Router();

/**
 * In-memory fallback event ledger for demo mode
 */
interface AuditEvent {
  id: string;
  examCode: string;
  hallTicket?: string;
  eventType: string;
  actionBy: string;
  details: string;
  timestamp: string;
}

export interface OutboundEmailRecord {
  id: string;
  type: 'otp' | 'invitation' | 'submission_receipt' | 'inspector_issue_alert' | 'inspector_notice';
  recipient: string;
  recipientName?: string;
  examCode: string;
  subject: string;
  status: 'DELIVERED' | 'QUEUED';
  timestamp: string;
}

const AUDIT_LEDGER: AuditEvent[] = [];
const EMAIL_DISPATCH_LEDGER: OutboundEmailRecord[] = [];

/**
 * POST /api/v1/inspector/broadcast
 * Broadcasts an announcement or invigilator order to all students in an exam room
 */
router.post('/broadcast', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), validateBody(inspectorBroadcastSchema), async (req: Request, res: Response) => {
  try {
    const { examCode, message, priority = 'normal', inspectorName = 'Lead Inspector' } = req.body;

    if (!examCode || !message) {
      return res.status(400).json({ success: false, error: 'examCode and message are required' });
    }

    const payload = {
      examCode: String(examCode).toUpperCase(),
      message: String(message),
      priority,
      inspectorName,
      timestamp: new Date().toISOString(),
    };

    // Broadcast through Supabase Realtime channel if available
    try {
      const channel = supabase.channel(`realtime:monitor-${payload.examCode}`);
      if (typeof (channel as any)?.send === 'function') {
        await (channel as any).send({
          type: 'broadcast',
          event: 'admin_broadcast',
          payload,
        });
      }
    } catch (realtimeErr) {
      console.warn('[INSPECTOR] Realtime broadcast channel fallback active:', realtimeErr);
    }

    const eventRecord: AuditEvent = {
      id: `bc-${Date.now()}`,
      examCode: payload.examCode,
      eventType: 'INSPECTOR_BROADCAST',
      actionBy: inspectorName,
      details: message,
      timestamp: payload.timestamp,
    };
    AUDIT_LEDGER.push(eventRecord);

    res.json({
      success: true,
      message: `Announcement broadcasted to exam room ${payload.examCode}`,
      eventId: eventRecord.id,
      data: payload,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Broadcast failed';
    res.status(500).json({ success: false, error: msg });
  }
});

/**
 * POST /api/v1/inspector/candidate-action
 * Executes direct actions on a specific candidate: warn, whisper, pause, resume, extend_time, terminate
 */
router.post('/candidate-action', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), validateBody(inspectorCandidateActionSchema), async (req: Request, res: Response) => {
  try {
    const {
      examCode,
      hallTicket,
      action, // 'warn' | 'whisper' | 'pause' | 'resume' | 'extend_time' | 'terminate'
      message,
      seconds = 300, // For time extensions (default 5 mins)
      inspectorName = 'Exam Invigilator',
      studentEmail,
      studentName,
    } = req.body;

    if (!examCode || !hallTicket || !action) {
      return res.status(400).json({ success: false, error: 'examCode, hallTicket, and action are required' });
    }

    const targetCode = String(examCode).toUpperCase();
    const targetHt = String(hallTicket).trim();

    // Map action to realtime broadcast event
    let eventName = 'admin_warning';
    let defaultMsg = `Proctor Notice: Suspicious behavior logged.`;

    if (action === 'pause') {
      eventName = 'admin_pause';
      defaultMsg = 'Your examination session has been temporarily paused by the invigilator.';
    } else if (action === 'resume') {
      eventName = 'admin_resume';
      defaultMsg = 'Your examination session has been resumed by the invigilator.';
    } else if (action === 'extend_time') {
      eventName = 'admin_extend_time';
      defaultMsg = `Inspector granted a +${Math.round(seconds / 60)} minute time extension.`;
      // Persist authoritative time extension to Supabase + active section timers + Socket.IO room
      try {
        const { applyAttemptTimeExtension } = await import('../controllers/examCodeController');
        const safeHt = targetHt.replace(/[,()"]/g, '').trim();
        const { data: activeAtt } = await supabase
          .from('exam_code_attempts')
          .select('*')
          .eq('exam_code', targetCode)
          .or(`hall_ticket_no.ilike.${safeHt},hall_ticket.ilike.${safeHt}`)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (activeAtt) {
          await applyAttemptTimeExtension(activeAtt, Number(seconds) || 300);
        }
      } catch (extErr) {
        console.warn('[INSPECTOR] Persist extend_time notice:', extErr);
      }
    } else if (action === 'terminate') {
      eventName = 'admin_terminate';
      defaultMsg = 'Your session has been terminated by the exam inspector for proctoring violations.';
    } else if (action === 'whisper') {
      eventName = 'admin_message';
      defaultMsg = message || 'Message from proctor.';
    }

    const actionPayload = {
      examCode: targetCode,
      hallTicket: targetHt,
      action,
      message: message || defaultMsg,
      seconds: Number(seconds),
      inspectorName,
      timestamp: new Date().toISOString(),
    };

    // Dispatch via Socket.IO room + Supabase Realtime so warning/notice reaches student reliably
    try {
      const { emitCandidateRoomEvent } = await import('../services/socketService');
      emitCandidateRoomEvent(targetCode, eventName, actionPayload);
    } catch { }
    try {
      const channel = supabase.channel(`realtime:monitor-${targetCode}`);
      if (typeof (channel as any)?.send === 'function') {
        await (channel as any).send({
          type: 'broadcast',
          event: eventName,
          payload: actionPayload,
        });
      }
    } catch (e) {
      console.warn('[INSPECTOR] Realtime send notice:', e);
    }

    // If student email is provided and action is a warning or reprimand, also dispatch official email
    if (studentEmail && (action === 'warn' || action === 'terminate' || action === 'whisper')) {
      sendInspectorDirectNoticeEmail(
        studentEmail,
        studentName || targetHt,
        targetHt,
        targetCode,
        inspectorName,
        message || defaultMsg
      ).catch((mailErr) => console.warn('[INSPECTOR] Notice email dispatch notice:', mailErr));
    }

    const actionRecord: AuditEvent = {
      id: `act-${Date.now()}`,
      examCode: targetCode,
      hallTicket: targetHt,
      eventType: `INSPECTOR_${action.toUpperCase()}`,
      actionBy: inspectorName,
      details: message || defaultMsg,
      timestamp: actionPayload.timestamp,
    };
    AUDIT_LEDGER.push(actionRecord);

    res.json({
      success: true,
      message: `Action "${action}" successfully executed for ${targetHt}`,
      action,
      actionPayload,
      eventId: actionRecord.id,
      seconds: Number(seconds),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Action execution failed';
    res.status(500).json({ success: false, error: msg });
  }
});

/**
 * POST /api/v1/inspector/report-issue
 * Automatically alerts the inspector via email when any anomaly, hardware drop, or violation occurs
 */
router.post('/report-issue', mailDispatchRateLimit, async (req: Request, res: Response) => {
  try {
    const {
      examCode,
      hallTicket,
      studentName = 'Candidate',
      candidateName,
      issueType,
      details,
      description,
      severity = 'high',
    } = req.body;

    // Never trust client-supplied recipient addresses; always resolve server-side
    const inspectorEmail = process.env.INSPECTOR_ALERT_EMAIL || process.env.ADMIN_EMAIL;

    if (!examCode || !hallTicket || !issueType) {
      return res.status(400).json({ success: false, error: 'examCode, hallTicket, and issueType required' });
    }

    const resolvedName = candidateName || studentName;
    const resolvedDetails = details || description || 'Live telemetry flagged anomaly during examination session.';

    // Asynchronously dispatch email to configured server inspector address only
    if (inspectorEmail) {
      sendInspectorIssueAlertEmail(
        inspectorEmail,
        resolvedName,
        hallTicket,
        examCode,
        issueType,
        resolvedDetails,
        severity
      ).catch((err) => console.warn('[INSPECTOR] Issue alert email notice:', err));
    }

    const issueRecord: AuditEvent = {
      id: `iss-${Date.now()}`,
      examCode: String(examCode).toUpperCase(),
      hallTicket: String(hallTicket).toUpperCase(),
      eventType: `STUDENT_ISSUE_${String(issueType).toUpperCase()}`,
      actionBy: resolvedName,
      details: resolvedDetails,
      timestamp: new Date().toISOString(),
    };
    AUDIT_LEDGER.push(issueRecord);

    // Persist issue into Supabase proctor_logs & audit_log so reloads and both Admin & Inspector see it
    let persistedLogId: string | null = null;
    try {
      const { data: insertedLog } = await supabase.from('proctor_logs').insert({
        exam_id: issueRecord.examCode,
        candidate_id: issueRecord.hallTicket,
        event_type: issueRecord.eventType,
        metadata: {
          issue_id: issueRecord.id,
          student_name: resolvedName,
          issue_type: String(issueType),
          severity: String(severity || 'warning'),
          message: resolvedDetails,
          is_student_issue: true,
        },
        created_at: issueRecord.timestamp,
      }).select('id').maybeSingle();
      if (insertedLog?.id) persistedLogId = String(insertedLog.id);
    } catch { /* fallback if mock */ }

    try {
      await supabase.from('audit_log').insert({
        admin_id: issueRecord.hallTicket,
        user_id: issueRecord.hallTicket,
        role: 'student',
        action: 'STUDENT_ISSUE_REPORTED',
        target_table: 'proctor_logs',
        target_id: issueRecord.examCode,
        payload: {
          issue_id: issueRecord.id,
          exam_code: issueRecord.examCode,
          hall_ticket: issueRecord.hallTicket,
          student_name: resolvedName,
          issue_type: issueType,
          severity,
          details: resolvedDetails,
        },
        created_at: issueRecord.timestamp,
      });
    } catch {}

    // Real-time dispatch to Inspector Console and Admin Monitor
    try {
      const { io } = await import('../services/socketService');
      if (io) {
        const socketPayload = {
          id: issueRecord.id,
          examCode: issueRecord.examCode,
          hall_ticket: issueRecord.hallTicket,
          student_name: resolvedName,
          issue_type: String(issueType),
          severity: String(severity || 'warning'),
          violation_type: issueRecord.eventType,
          strike: 0,
          timestamp: new Date().toLocaleTimeString(),
          created_at: issueRecord.timestamp,
          details: resolvedDetails,
          is_student_issue: true,
        };
        // Strictly deliver student issue alerts ONLY to authenticated Admin & Inspector rooms
        io.to(`monitor:${issueRecord.examCode}`).emit('student:issue', socketPayload);
        io.to(`monitor:${issueRecord.examCode}`).emit('proctor:violation', socketPayload);
        io.to('staff:monitors').emit('student:issue', socketPayload);
        io.to('staff:monitors').emit('violation:new', socketPayload);
      }
    } catch {
      /* non-blocking socket emit */
    }

    res.json({
      success: true,
      message: `Issue logged and inspector alert triggered for ${hallTicket}`,
      issueId: persistedLogId || issueRecord.id,
      issue: { ...issueRecord, id: persistedLogId || issueRecord.id },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Reporting issue failed';
    res.status(500).json({ success: false, error: msg });
  }
});

/**
 * GET /api/v1/inspector/issues
 * Returns live & persisted student issue reports for Admin & Inspector portals
 */
router.get('/issues', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), async (req: Request, res: Response) => {
  try {
    const examCode = String(req.query.examCode || '').toUpperCase().trim();
    const issuesMap = new Map<string, any>();

    let query = supabase
      .from('proctor_logs')
      .select('id, exam_id, candidate_id, event_type, metadata, created_at')
      .ilike('event_type', 'STUDENT_ISSUE_%')
      .order('created_at', { ascending: false })
      .limit(100);

    if (examCode) {
      query = query.eq('exam_id', examCode);
    }

    const { data: rows } = await query;
    for (const r of rows || []) {
      const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, any>;
      issuesMap.set(String(meta.issue_id || r.id), {
        id: String(r.id),
        issue_id: meta.issue_id || String(r.id),
        examCode: r.exam_id,
        hall_ticket: r.candidate_id,
        student_name: meta.student_name || r.candidate_id,
        issue_type: meta.issue_type || r.event_type,
        severity: meta.severity || 'warning',
        status: meta.status === 'resolved' ? 'resolved' : 'open',
        resolved_by: meta.resolved_by || null,
        resolved_at: meta.resolved_at || null,
        replies: Array.isArray(meta.replies) ? meta.replies : [],
        details: meta.message || '',
        created_at: r.created_at,
      });
    }

    for (const ev of AUDIT_LEDGER) {
      if (ev.eventType.startsWith('STUDENT_ISSUE_') && (!examCode || ev.examCode === examCode)) {
        if (!issuesMap.has(ev.id)) {
          issuesMap.set(ev.id, {
            id: ev.id,
            issue_id: ev.id,
            examCode: ev.examCode,
            hall_ticket: ev.hallTicket,
            student_name: ev.actionBy || ev.hallTicket,
            issue_type: ev.eventType,
            severity: 'warning',
            status: 'open',
            resolved_by: null,
            resolved_at: null,
            replies: [],
            details: ev.details,
            created_at: ev.timestamp,
          });
        }
      }
    }

    const issues = Array.from(issuesMap.values()).sort(
      (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );
    const openCount = issues.filter((i) => i.status !== 'resolved').length;
    res.json({ success: true, count: issues.length, open_count: openCount, issues });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch student issues' });
  }
});

/**
 * GET /api/v1/inspector/my-issues
 * Private student-scoped endpoint: returns ONLY issues submitted by the authenticated student
 * (or verified active exam session token), along with private Admin & Inspector replies.
 */
router.get('/my-issues', async (req: Request, res: Response) => {
  try {
    const studentUser = verifyOptionalStudent(req);
    const adminUser = verifyOptionalAdmin(req);
    const queryHt = sanitizePostgrestValue(req.query.hallTicket || req.query.hall_ticket || '').toUpperCase().trim();
    const sessionToken = String(req.query.session_token || req.headers['x-exam-session'] || '').trim();

    let allowedHt = '';
    if (studentUser?.hallTicket) {
      allowedHt = String(studentUser.hallTicket).toUpperCase().trim();
    } else if (adminUser && queryHt) {
      allowedHt = queryHt;
    } else if (queryHt && sessionToken) {
      const { data: att } = await supabase
        .from('exam_code_attempts')
        .select('id, hall_ticket_no, session_token')
        .ilike('hall_ticket_no', queryHt)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (att?.session_token && timingSafeStringEqual(sessionToken, String(att.session_token))) {
        allowedHt = String(att.hall_ticket_no || queryHt).toUpperCase().trim();
      }
    }

    if (!allowedHt) {
      return res.status(401).json({ success: false, error: 'Student authentication or active session required' });
    }

    const { data: rows } = await supabase
      .from('proctor_logs')
      .select('id, exam_id, candidate_id, event_type, metadata, created_at')
      .ilike('event_type', 'STUDENT_ISSUE_%')
      .ilike('candidate_id', allowedHt)
      .order('created_at', { ascending: false })
      .limit(50);

    const issuesMap = new Map<string, any>();
    for (const r of rows || []) {
      const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, any>;
      issuesMap.set(String(meta.issue_id || r.id), {
        id: String(r.id),
        issue_id: meta.issue_id || String(r.id),
        exam_code: r.exam_id,
        hall_ticket: r.candidate_id,
        issue_type: meta.issue_type || r.event_type,
        severity: meta.severity || 'warning',
        status: meta.status === 'resolved' ? 'resolved' : 'open',
        details: meta.message || '',
        replies: Array.isArray(meta.replies) ? meta.replies : [],
        resolved_by: meta.resolved_by || null,
        resolved_at: meta.resolved_at || null,
        created_at: r.created_at,
      });
    }

    for (const ev of AUDIT_LEDGER) {
      if (ev.eventType.startsWith('STUDENT_ISSUE_') && String(ev.hallTicket || '').toUpperCase() === allowedHt) {
        if (!issuesMap.has(ev.id)) {
          issuesMap.set(ev.id, {
            id: ev.id,
            issue_id: ev.id,
            exam_code: ev.examCode,
            hall_ticket: ev.hallTicket,
            issue_type: ev.eventType,
            severity: 'warning',
            status: 'open',
            details: ev.details,
            replies: [],
            resolved_by: null,
            resolved_at: null,
            created_at: ev.timestamp,
          });
        }
      }
    }

    const issues = Array.from(issuesMap.values()).sort(
      (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );
    res.json({ success: true, count: issues.length, issues });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load your reported issues' });
  }
});

/**
 * Finds a student issue row in proctor_logs by primary UUID or fallback metadata.issue_id.
 */
async function findProctorIssueById(id: string) {
  const { data: existing } = await supabase
    .from('proctor_logs')
    .select('id, exam_id, candidate_id, metadata')
    .eq('id', id)
    .maybeSingle();

  if (existing) return existing;

  const { data: recentIssues } = await supabase
    .from('proctor_logs')
    .select('id, exam_id, candidate_id, metadata')
    .ilike('event_type', 'STUDENT_ISSUE_%')
    .order('created_at', { ascending: false })
    .limit(100);

  return (recentIssues || []).find((r: any) => String(r?.metadata?.issue_id || '') === id) || null;
}

/**
 * POST /api/v1/inspector/issues/:id/reply
 * Allows Admin or Inspector to send a private reply to a student's reported issue (optionally marking resolved)
 */
router.post('/issues/:id/reply', adminAuth, requireRole('super_admin', 'admin', 'inspector'), async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const message = String(req.body?.message || req.body?.reply || '').trim();
    if (!message) {
      return res.status(400).json({ success: false, error: 'Reply message is required' });
    }
    const actor = (req as any).admin?.name || (req as any).admin?.username || (req as any).admin?.email || 'Admin/Inspector';
    const actorRole = String((req as any).admin?.role || 'inspector');
    const nowIso = new Date().toISOString();
    const markResolved = req.body?.status === 'resolved' || req.body?.resolve === true;

    const existing = await findProctorIssueById(id);

    const replyEntry = {
      id: `rep-${Date.now()}`,
      sender: actor,
      sender_role: actorRole,
      message,
      created_at: nowIso,
    };

    if (existing) {
      const prevMeta = (existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}) as Record<string, any>;
      const prevReplies = Array.isArray(prevMeta.replies) ? prevMeta.replies : [];
      const nextStatus = markResolved ? 'resolved' : (prevMeta.status === 'resolved' ? 'resolved' : 'open');
      const nextMeta = {
        ...prevMeta,
        status: nextStatus,
        ...(markResolved ? { resolved_by: actor, resolved_at: nowIso } : {}),
        replies: [...prevReplies, replyEntry],
      };
      await supabase.from('proctor_logs').update({ metadata: nextMeta }).eq('id', existing.id);
      try {
        const { io } = await import('../services/socketService');
        if (io) {
          io.to(`monitor:${String(existing.exam_id || '').toUpperCase()}`).emit('student:issue:reply', {
            issue_id: existing.id,
            hall_ticket: existing.candidate_id,
            reply: replyEntry,
            status: nextStatus,
          });
          io.to(`student:${String(existing.candidate_id || '').toUpperCase()}`).emit('student:issue:reply', {
            issue_id: existing.id,
            hall_ticket: existing.candidate_id,
            reply: replyEntry,
            status: nextStatus,
          });
        }
      } catch { }
      return res.json({ success: true, id: existing.id, status: nextStatus, reply: replyEntry, replies: nextMeta.replies });
    }

    res.status(404).json({ success: false, error: 'Issue record not found' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to reply to student issue' });
  }
});

/**
 * PATCH /api/v1/inspector/issues/:id/resolve
 * Marks a student issue open/resolved in proctor_logs and notifies connected consoles
 */
router.patch('/issues/:id/resolve', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const statusVal = req.body?.status === 'open' ? 'open' : 'resolved';
    const actor = (req as any).admin?.name || (req as any).admin?.username || (req as any).admin?.email || 'Admin/Inspector';
    const nowIso = new Date().toISOString();

    const existing = await findProctorIssueById(id);

    if (existing) {
      const prevMeta = (existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}) as Record<string, any>;
      const nextMeta = {
        ...prevMeta,
        status: statusVal,
        resolved_by: statusVal === 'resolved' ? actor : null,
        resolved_at: statusVal === 'resolved' ? nowIso : null,
      };
      await supabase.from('proctor_logs').update({ metadata: nextMeta }).eq('id', existing.id);
      try {
        const { io } = await import('../services/socketService');
        if (io) {
          const payload = {
            id: existing.id,
            issue_id: prevMeta.issue_id || existing.id,
            status: statusVal,
            resolved_by: actor,
            resolved_at: nowIso,
          };
          io.to(`monitor:${String(existing.exam_id || '').toUpperCase()}`).emit('student:issue:updated', payload);
          io.to(`student:${String(existing.candidate_id || '').toUpperCase()}`).emit('student:issue:updated', payload);
        }
      } catch {}
    }

    res.json({ success: true, id: existing?.id || id, status: statusVal, resolved_by: actor, resolved_at: nowIso });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to update student issue status' });
  }
});

/**
 * POST /api/v1/communication/send-otp
 * Dispatches a one-time passcode or verification code to candidate's email
 */
router.post('/send-otp', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), otpRateLimit, async (req: Request, res: Response) => {
  try {
    const { email, name = 'Candidate', examTitle = 'LogicWhile LiRE Assessment', otp } = req.body;

    if (!email) {
      return res.status(400).json({ success: false, error: 'email is required' });
    }

    const generatedOtp = otp || Math.floor(100000 + Math.random() * 900000).toString();

    await sendOtpEmail(email, generatedOtp, examTitle, name);

    res.json({
      success: true,
      message: `Passcode sent to ${email}`,
      maskedEmail: email.replace(/(.{2})(.*)(?=@)/, (_gp1: string, a: string, b: string) => `${a}${'*'.repeat(b.length)}`),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to send OTP';
    res.status(500).json({ success: false, error: msg });
  }
});

/**
 * POST /api/v1/communication/send-invitation
 * Sends candidate their exam pass code, hall ticket, and direct entrance URL
 */
router.post('/send-invitation', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), mailDispatchRateLimit, async (req: Request, res: Response) => {
  try {
    const {
      email,
      name,
      hallTicket,
      examCode,
      examTitle = 'LogicWhile LiRE Certification Exam',
      durationMinutes = 60,
      accessUrl,
    } = req.body;

    if (!email || !hallTicket || !examCode) {
      return res.status(400).json({ success: false, error: 'email, hallTicket, and examCode are required' });
    }

    const clientBase = getPrimaryClientOrigin();
    const appUrl = accessUrl || `${clientBase}/enter-exam`;

    await sendExamInvitationEmail(
      email,
      name || hallTicket,
      hallTicket,
      examCode,
      examTitle,
      Number(durationMinutes),
      appUrl
    );

    res.json({
      success: true,
      message: `Exam invitation email dispatched to ${email}`,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to send invitation';
    res.status(500).json({ success: false, error: msg });
  }
});

/**
 * POST /api/v1/communication/send-receipt
 * Sends immediate submission confirmation receipt to candidate
 */
router.post('/send-receipt', mailDispatchRateLimit, async (req: Request, res: Response) => {
  try {
    const examCode = String(req.body.examCode || '').toUpperCase().trim();
    const hallTicket = String(req.body.hallTicket || '').toUpperCase().trim();
    const name = req.body.name || req.body.candidateName;
    const examTitle = req.body.examTitle || req.body.examName || examCode || 'LogicWhile LiRE Examination';
    const submissionHash = req.body.submissionHash;
    const sessionToken = String(req.body.session_token || req.headers['x-exam-session'] || '').trim();

    if (!examCode || !hallTicket) {
      return res.status(400).json({ success: false, error: 'examCode and hallTicket are required' });
    }

    const safeHt = sanitizePostgrestValue(hallTicket);
    if (!safeHt) {
      return res.status(400).json({ success: false, error: 'Invalid hallTicket' });
    }

    // Verify a completed attempt exists in DB before sending receipt (prevents spam/forgery relay)
    const { data: attempt } = await supabase
      .from('exam_code_attempts')
      .select('id, status, session_token, answers, code_answers, correct_count, wrong_count, student_name')
      .eq('exam_code', examCode)
      .or(`hall_ticket_no.ilike.${safeHt},hall_ticket.ilike.${safeHt}`)
      .in('status', ['completed', 'submitted', 'auto_submitted_expired'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!attempt) {
      return res.status(404).json({ success: false, error: 'No completed attempt found for receipt dispatch' });
    }

    const attemptSession = String(attempt.session_token || '');
    const callerAdmin = verifyOptionalAdmin(req);
    const callerStudent = verifyOptionalStudent(req);
    const validSessionProof = Boolean(attemptSession && sessionToken && timingSafeStringEqual(attemptSession, sessionToken));

    if (attemptSession && sessionToken && !validSessionProof && !callerAdmin) {
      return res.status(403).json({ success: false, error: 'Session token mismatch for receipt dispatch' });
    }

    // Resolve recipient email strictly from registered student record unless caller proved auth/session
    const { data: studentRec } = await supabase
      .from('students')
      .select('email, name')
      .or(`hall_ticket.ilike.${safeHt},roll_number.ilike.${safeHt}`)
      .limit(1)
      .maybeSingle();

    const rawFallbackEmail = (callerAdmin || callerStudent || validSessionProof)
      ? (req.body.email || req.body.candidateEmail || '')
      : '';
    const email = String(studentRec?.email || rawFallbackEmail).trim();
    if (!email || email.endsWith('@logicwhilelire.internal')) {
      return res.json({
        success: true,
        skipped: true,
        message: 'Receipt recorded (no external candidate email on file)',
      });
    }

    const answeredFromDb =
      Object.keys((attempt.answers as Record<string, unknown>) || {}).length +
      Object.keys((attempt.code_answers as Record<string, unknown>) || {}).length;
    const answeredCount = req.body.answeredCount !== undefined
      ? Number(req.body.answeredCount)
      : (req.body.questionsAttempted !== undefined ? Number(req.body.questionsAttempted) : answeredFromDb);
    const totalQuestions = Number(req.body.totalQuestions || 0);
    const hash = submissionHash || `LWL-SUB-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    await sendCandidateSubmissionReceiptEmail(
      email,
      studentRec?.name || attempt.student_name || name || hallTicket,
      hallTicket,
      examTitle,
      Number(answeredCount),
      Number(totalQuestions),
      hash
    );

    res.json({
      success: true,
      message: `Submission receipt dispatched to ${email}`,
      hash,
      receiptHash: hash,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to send submission receipt';
    res.status(500).json({ success: false, error: msg });
  }
});

/**
 * GET /api/v1/inspector/audit-log/:examCode
 * Retrieves full forensic audit log for an examination
 */
router.get('/audit-log/:examCode', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), (req: Request, res: Response) => {
  const code = String(req.params.examCode).toUpperCase();
  const logs = AUDIT_LEDGER.filter((l) => l.examCode === code);

  res.json({
    success: true,
    examCode: code,
    totalEvents: logs.length,
    events: logs,
  });
});

/**
 * GET /api/v1/inspector/email-logs/:examCode?
 * Retrieves outbound email communication records for invigilator verification
 */
router.get(['/email-logs', '/email-logs/:examCode'], adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), (req: Request, res: Response) => {
  const code = req.params.examCode ? String(req.params.examCode).toUpperCase() : null;
  const filtered = code ? EMAIL_DISPATCH_LEDGER.filter((e) => e.examCode === code) : EMAIL_DISPATCH_LEDGER;

  res.json({
    success: true,
    examCode: code || 'ALL',
    totalEmails: filtered.length,
    emails: filtered,
  });
});

/**
 * POST /api/v1/inspector/test-email
 * Invigilator test workbench to live-dispatch any template
 */
router.post('/test-email', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), async (req: Request, res: Response) => {
  try {
    let {
      type,
      recipient,
      name = 'Test Candidate',
      hallTicket = 'HT-TEST-001',
      examCode = 'CS2026',
      examTitle = 'LogicWhile LiRE Certification Exam',
    } = req.body;

    if (!recipient && hallTicket) {
      const safeHt = sanitizePostgrestValue(String(hallTicket).trim().toUpperCase());
      if (safeHt) {
        const { data: stuRow } = await supabase
          .from('students')
          .select('email, name')
          .or(`hall_ticket.ilike.${safeHt},roll_number.ilike.${safeHt}`)
          .limit(1)
          .maybeSingle();
        if (stuRow?.email) {
          recipient = stuRow.email;
          if (!req.body.name && stuRow.name) name = stuRow.name;
        }
      }
    }

    if (!recipient || !type) {
      return res.status(400).json({ success: false, error: 'No registered student email found and recipient not specified.' });
    }

    let subject = 'LogicWhile LiRE Official Communication';
    if (type === 'otp') {
      const code = Math.floor(100000 + Math.random() * 900000).toString();
      await sendOtpEmail(recipient, name, code, examTitle);
      subject = `🔐 Your Verification Code: ${code} — ${examTitle}`;
    } else if (type === 'invitation') {
      const clientBase = getPrimaryClientOrigin();
      await sendExamInvitationEmail(
        recipient,
        name,
        hallTicket,
        examCode,
        examTitle,
        60,
        `${clientBase}/enter-exam?code=${examCode}&ht=${hallTicket}`
      );
      subject = `🎓 Official Examination Hall Ticket & Access Pass — ${examCode}`;
    } else if (type === 'submission_receipt') {
      const hash = `LWL-TEST-${Date.now().toString(36).toUpperCase()}`;
      const totalQ = Number(req.body.totalQuestions || 0);
      await sendCandidateSubmissionReceiptEmail(recipient, name, hallTicket, examTitle, totalQ, totalQ, hash);
      subject = `✅ Exam Submission Confirmed: ${examTitle} (${hallTicket})`;
    } else if (type === 'inspector_issue_alert') {
      await sendInspectorIssueAlertEmail(
        recipient,
        name,
        hallTicket,
        examCode,
        'tab_switch',
        'Demonstration alert triggered via Inspector Email Test Workbench',
        'high'
      );
      subject = `🚨 [INSPECTOR ALERT] TAB_SWITCH: ${name} (${hallTicket})`;
    } else if (type === 'inspector_notice') {
      await sendInspectorDirectNoticeEmail(
        recipient,
        name,
        hallTicket,
        examTitle,
        'Chief Exam Invigilator',
        'Official proctor warning: Please center your webcam and keep exam in fullscreen.'
      );
      subject = `⚠️ Proctor Notice: ${examTitle} — Official Warning for ${hallTicket}`;
    }

    const rec: OutboundEmailRecord = {
      id: `eml-${Date.now()}`,
      type,
      recipient,
      recipientName: name,
      examCode,
      subject,
      status: 'DELIVERED',
      timestamp: new Date().toISOString(),
    };
    EMAIL_DISPATCH_LEDGER.unshift(rec);

    res.json({
      success: true,
      message: `Test email (${type}) successfully dispatched to ${recipient}`,
      record: rec,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Test email failed';
    res.status(500).json({ success: false, error: msg });
  }
});

export default router;

import * as XLSX from 'xlsx';
import { supabase } from '../db/supabase';
import { v4 as uuidv4 } from 'uuid';

export interface BulkEnrollRow {
  name: string;
  hall_ticket: string;
  mobile: string;
  email: string;
  college?: string;
  branch?: string;
  section?: string;
  batch?: string;
}

export interface BulkEnrollError {
  row: number;
  hall_ticket?: string;
  field?: string;
  error: string;
}

export interface BulkEnrollResult {
  valid: boolean;
  total_rows: number;
  inserted_count: number;
  skipped_count: number;
  errors: BulkEnrollError[];
  enrolled: Array<{ id: string; name: string; hall_ticket: string; email: string }>;
}

const HALL_TICKET_REGEX = /^[A-Za-z0-9\-_]+$/;
const MOBILE_REGEX = /^\+?[0-9]{7,15}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BULK_INSERT_CHUNK_SIZE = 250;

/**
 * Parses and validates CSV or XLSX buffer for roster pre-enrollment.
 * Supports optional college, branch, section, and batch/year columns.
 */
export function parseAndValidateEnrollmentFile(buffer: Buffer): {
  validRows: BulkEnrollRow[];
  errors: BulkEnrollError[];
} {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    return { validRows: [], errors: [{ row: 0, field: 'file', error: 'Empty file: No sheets found.' }] };
  }

  const sheet = wb.Sheets[sheetName];
  const rawRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  if (rawRows.length === 0) {
    return { validRows: [], errors: [{ row: 0, field: 'file', error: 'The uploaded sheet contains no data rows.' }] };
  }

  const validRows: BulkEnrollRow[] = [];
  const errors: BulkEnrollError[] = [];
  const seenHallTickets = new Set<string>();
  const seenEmails = new Set<string>();

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 2; // header is row 1

    // Normalize keys (case-insensitive, remove spaces/underscores/hyphens)
    const normalized: Record<string, string> = {};
    for (const key of Object.keys(raw)) {
      const cleanKey = key.toLowerCase().replace(/[\s_\-]+/g, '');
      normalized[cleanKey] = String(raw[key] ?? '').trim();
    }

    const name = normalized['name'] || normalized['fullname'] || normalized['candidatename'] || normalized['studentname'] || '';
    const hallTicket =
      normalized['hallticket'] ||
      normalized['hallticketnumber'] ||
      normalized['hallticketno'] ||
      normalized['rollnumber'] ||
      normalized['rollno'] ||
      normalized['studentid'] ||
      '';
    const mobile =
      normalized['mobile'] ||
      normalized['mobilenumber'] ||
      normalized['phone'] ||
      normalized['contact'] ||
      normalized['contactnumber'] ||
      '';
    const email = normalized['email'] || normalized['emailaddress'] || '';
    const college = normalized['college'] || normalized['collegename'] || normalized['collegecode'] || '';
    const branch = normalized['branch'] || normalized['branchcode'] || normalized['department'] || normalized['dept'] || '';
    const section = normalized['section'] || normalized['sec'] || '';
    const batch = normalized['batch'] || normalized['year'] || normalized['passoutyear'] || normalized['yearofpassing'] || '';

    const rowIssues: BulkEnrollError[] = [];

    if (!name || name.length < 2) {
      rowIssues.push({ row: rowNum, hall_ticket: hallTicket, field: 'name', error: 'Name must be at least 2 characters.' });
    }
    if (!hallTicket || hallTicket.length < 3 || hallTicket.length > 30 || !HALL_TICKET_REGEX.test(hallTicket)) {
      rowIssues.push({
        row: rowNum,
        hall_ticket: hallTicket,
        field: 'hall_ticket',
        error: 'Hall ticket must be 3-30 alphanumeric characters (hyphens and underscores allowed).',
      });
    }
    const cleanMobile = mobile.replace(/[\s\-()]/g, '');
    if (!cleanMobile || !MOBILE_REGEX.test(cleanMobile)) {
      rowIssues.push({ row: rowNum, hall_ticket: hallTicket, field: 'mobile', error: `Invalid mobile number: "${mobile}".` });
    }
    const emailLower = email.toLowerCase();
    if (!emailLower || !EMAIL_REGEX.test(emailLower)) {
      rowIssues.push({ row: rowNum, hall_ticket: hallTicket, field: 'email', error: `Invalid email address: "${email}".` });
    }

    if (rowIssues.length > 0) {
      errors.push(...rowIssues);
      return;
    }

    // In-file duplicate detection
    const htLower = hallTicket.toLowerCase();
    if (seenHallTickets.has(htLower)) {
      errors.push({ row: rowNum, hall_ticket: hallTicket, field: 'hall_ticket', error: `Duplicate hall ticket "${hallTicket}" in file.` });
      return;
    }
    seenHallTickets.add(htLower);

    if (seenEmails.has(emailLower)) {
      errors.push({ row: rowNum, hall_ticket: hallTicket, field: 'email', error: `Duplicate email "${email}" in file.` });
      return;
    }
    seenEmails.add(emailLower);

    validRows.push({
      name,
      hall_ticket: hallTicket.toUpperCase(),
      mobile: cleanMobile,
      email: emailLower,
      ...(college ? { college } : {}),
      ...(branch ? { branch: branch.toUpperCase() } : {}),
      ...(section ? { section: section.toUpperCase() } : {}),
      ...(batch ? { batch } : {}),
    });
  });

  return { validRows, errors };
}

/**
 * Bulk inserts validated participant rows in chunks of 250 for high-speed enrollment.
 */
export async function bulkInsertParticipants(
  examId: string,
  rows: BulkEnrollRow[]
): Promise<{
  inserted: Array<{ id: string; name: string; hall_ticket: string; email: string }>;
  skipped: Array<{ hall_ticket: string; reason: string }>;
}> {
  // Query existing participants for this exam
  const { data: existing } = await supabase
    .from('participants')
    .select('hall_ticket, email')
    .eq('exam_id', examId);

  const existingHT = new Set((existing || []).map((p: any) => String(p.hall_ticket || '').toLowerCase()));
  const existingEmails = new Set((existing || []).map((p: any) => String(p.email || '').toLowerCase()));

  const toInsert: any[] = [];
  const skipped: Array<{ hall_ticket: string; reason: string }> = [];

  for (const row of rows) {
    if (existingHT.has(row.hall_ticket.toLowerCase())) {
      skipped.push({ hall_ticket: row.hall_ticket, reason: 'Already enrolled in this exam.' });
      continue;
    }
    if (existingEmails.has(row.email.toLowerCase())) {
      skipped.push({ hall_ticket: row.hall_ticket, reason: `Email "${row.email}" already registered.` });
      continue;
    }

    existingHT.add(row.hall_ticket.toLowerCase());
    existingEmails.add(row.email.toLowerCase());

    toInsert.push({
      id: uuidv4(),
      exam_id: examId,
      name: row.name,
      hall_ticket: row.hall_ticket,
      mobile: row.mobile,
      email: row.email,
      otp_verified: true, // Pre-verified roster registration
      enrolled_at: new Date().toISOString(),
    });
  }

  if (toInsert.length === 0) {
    return { inserted: [], skipped };
  }

  const allInserted: Array<{ id: string; name: string; hall_ticket: string; email: string }> = [];
  for (let i = 0; i < toInsert.length; i += BULK_INSERT_CHUNK_SIZE) {
    const chunk = toInsert.slice(i, i + BULK_INSERT_CHUNK_SIZE);
    const { data: insertedData, error } = await supabase
      .from('participants')
      .insert(chunk)
      .select('id, name, hall_ticket, email');

    if (error) {
      throw new Error(`Database bulk insert failed at chunk ${Math.floor(i / BULK_INSERT_CHUNK_SIZE) + 1}: ${error.message}`);
    }
    for (const p of insertedData || []) {
      allInserted.push({
        id: p.id,
        name: p.name,
        hall_ticket: p.hall_ticket,
        email: p.email,
      });
    }
  }

  return {
    inserted: allInserted,
    skipped,
  };
}

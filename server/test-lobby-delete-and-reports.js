process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');

const { app, httpServer } = require('./dist/index.js');
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');
const { candidateRegisterSchema } = require('./dist/middleware/validate');
const { autoSubmitExpiredExamCodeAttempts } = require('./dist/services/autoSubmitService');

function requestJson(baseUrl, method, pathUrl, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(`${baseUrl}${pathUrl}`);
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = {};
          try { data = JSON.parse(raw); } catch { data = { raw }; }
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  console.log('================================================================');
  console.log('🧪 LOBBY REDIRECT, 10-CHAR HALL TICKET, SAFE DELETE & AUTO-REPORT TESTS');
  console.log('================================================================\n');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const adminToken = jwt.sign(
    { id: 'adm-ldr-1', sub: 'admin', email: 'admin@logicwhilelire.com', role: 'super_admin' },
    getAdminJwtSecret(),
    { expiresIn: '1h' }
  );
  const authAdmin = { Authorization: `Bearer ${adminToken}` };

  try {
    // 1. Hall ticket validation strictly enforces 10 alphanumeric chars on registration
    const baseReg = {
      first_name: 'Krishna',
      last_name: 'Redrowthu',
      college_id: '1',
      year_of_passing: 2028,
      branch_code: 'CSE',
      section: 'A',
      contact_number: '9876543210',
      email: 'krishna10@college.edu',
      password: 'Password@123',
      confirm_password: 'Password@123',
    };
    assert.strictEqual(candidateRegisterSchema.safeParse({ ...baseReg, roll_number: '24HU1A05F9' }).success, true);
    assert.strictEqual(candidateRegisterSchema.safeParse({ ...baseReg, roll_number: '24HU1A05F' }).success, false);
    assert.strictEqual(candidateRegisterSchema.safeParse({ ...baseReg, roll_number: '24HU1A05F99' }).success, false);
    assert.strictEqual(candidateRegisterSchema.safeParse({ ...baseReg, roll_number: '24HU-A05F9' }).success, false);
    console.log('  ✅ [1] 10-character alphanumeric hall ticket validation verified');

    // 2. Safe Student Delete (direct delete when 0 attempts, warning on linked attempts, force delete succeeds)
    const cleanStuId = 'stu-del-clean-1';
    const linkedStuId = 'stu-del-linked-2';
    await supabase.from('students').insert([
      {
        id: cleanStuId,
        name: 'Unwanted Student',
        email: 'unwanted@college.edu',
        roll_number: '24UNW00001',
        hall_ticket: '24UNW00001',
        college_id: '1',
        section: 'A',
        branch_code: 'CSE',
        year_of_passing: 2028,
        is_verified: true,
        is_active: true,
      },
      {
        id: linkedStuId,
        name: 'Tested Student',
        email: 'tested@college.edu',
        roll_number: '24TST00002',
        hall_ticket: '24TST00002',
        college_id: '1',
        section: 'A',
        branch_code: 'CSE',
        year_of_passing: 2028,
        is_verified: true,
        is_active: true,
      },
    ]);
    await supabase.from('exam_code_attempts').insert({
      id: 'att-del-link-1',
      exam_code: 'GR-DEL-01',
      hall_ticket_no: '24TST00002',
      student_name: 'Tested Student',
      status: 'completed',
      score: 8,
      max_score: 10,
    });

    const delClean = await requestJson(baseUrl, 'DELETE', `/api/admin/students/${cleanStuId}?confirm_live_exam=true`, null, authAdmin);
    assert.strictEqual(delClean.status, 200);
    assert.strictEqual(delClean.data.success, true);

    const delLinkedWarn = await requestJson(baseUrl, 'DELETE', `/api/admin/students/${linkedStuId}?confirm_live_exam=true`, null, authAdmin);
    assert.strictEqual(delLinkedWarn.status, 409);
    assert.strictEqual(delLinkedWarn.data.code, 'HAS_LINKED_RECORDS');

    const delLinkedForce = await requestJson(baseUrl, 'DELETE', `/api/admin/students/${linkedStuId}?force=true&confirm_live_exam=true`, null, authAdmin);
    assert.strictEqual(delLinkedForce.status, 200);
    assert.strictEqual(delLinkedForce.data.success, true);
    console.log('  ✅ [2] Safe student delete + linked-record confirmation verified');

    // 3. Safe College Delete (deletes empty college cleanly, refuses cascade if linked exam/student exists)
    await supabase.from('colleges').insert([
      { id: 997, college_name: 'Empty Test College', college_code: 'ETC997', is_active: true },
      { id: 996, college_name: 'Linked Test College', college_code: 'LTC996', is_active: true },
    ]);
    await supabase.from('exam_codes').insert({
      id: 'ec-col-link-996',
      exam_code: 'GR-LTC-996',
      exam_name: 'Linked Exam',
      college_id: 996,
      duration_minutes: 30,
      is_active: true,
    });

    const delColBlocked = await requestJson(baseUrl, 'DELETE', '/api/admin/colleges/996', null, authAdmin);
    assert.strictEqual(delColBlocked.status, 409);
    assert.strictEqual(delColBlocked.data.code, 'COLLEGE_HAS_LINKED_DATA');

    const delColEmpty = await requestJson(baseUrl, 'DELETE', '/api/admin/colleges/997', null, authAdmin);
    assert.strictEqual(delColEmpty.status, 200);
    assert.strictEqual(delColEmpty.data.success, true);
    console.log('  ✅ [3] Safe college delete + cascade protection verified');

    // 4. Waiting lobby Release All starts exam cleanly so getAttemptStatus & lobby-stats unblock redirect
    const lobbyCode = 'GR-LOBBY-99';
    await supabase.from('exam_codes').insert({
      id: 'ec-lobby-99',
      exam_code: lobbyCode,
      exam_name: 'Lobby Redirect Exam',
      college_id: 996,
      duration_minutes: 45,
      is_active: true,
      is_launched: false,
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
    });
    await supabase.from('questions_ec').insert({
      id: 'q-lobby-1',
      exam_code: lobbyCode,
      question_text: '2 + 2 = ?',
      option_a: '3',
      option_b: '4',
      option_c: '5',
      option_d: '6',
      correct_answer: 'B',
      marks: 1,
      section: '01 Reasoning',
      question_type: 'mcq',
    });
    await supabase.from('exam_code_attempts').insert({
      id: 'att-lobby-1',
      exam_code: lobbyCode,
      hall_ticket_no: '24HU1A05F9',
      student_name: 'Krishna',
      status: 'waiting_verification',
      override_reason: 'status:waiting_verification',
      start_time: new Date().toISOString(),
      end_time: new Date(Date.now() + 2700000).toISOString(),
      partial_answers: { 'q-lobby-1': 'B' },
    });

    const relRes = await requestJson(
      baseUrl,
      'POST',
      `/api/admin/exam-codes/${lobbyCode}/release-student`,
      { all: true },
      authAdmin
    );
    assert.strictEqual(relRes.status, 200);
    assert.strictEqual(relRes.data.success, true);
    assert.ok(relRes.data.server_start_time, 'Release All must return authoritative server_start_time');

    const attStatusRes = await requestJson(
      baseUrl,
      'GET',
      `/api/exam-code/${lobbyCode}/attempt-status?hallTicket=24HU1A05F9`
    );
    assert.strictEqual(attStatusRes.status, 200);
    assert.strictEqual(attStatusRes.data.is_released, true);
    assert.strictEqual(attStatusRes.data.exam_started, true);
    assert.ok(attStatusRes.data.server_start_time, 'attempt-status must expose server_start_time for redirect');

    const lobbyStatsRes = await requestJson(baseUrl, 'GET', `/api/v1/exams/${lobbyCode}/lobby-stats`);
    assert.strictEqual(lobbyStatsRes.status, 200);
    assert.ok(lobbyStatsRes.data.exam_started?.server_start_time, 'lobby-stats must reflect exam_started after Release All');
    console.log('  ✅ [4] Waiting lobby Release All + attempt-status + lobby-stats redirect state verified');

    // 5. Stopping exam auto-submits open attempts AND auto-generates institutional `results` report row
    const pastIso = new Date(Date.now() - 5000).toISOString();
    await supabase.from('exam_codes').update({ end_time: pastIso, is_active: false, is_launched: false }).eq('exam_code', lobbyCode);
    await supabase.from('exam_code_attempts').update({ status: 'in_progress' }).eq('id', 'att-lobby-1');

    const autoResults = await autoSubmitExpiredExamCodeAttempts(new Date().toISOString());
    const foundAuto = autoResults.find((r) => r.attemptId === 'att-lobby-1');
    assert.ok(foundAuto, 'Open attempt must be auto-submitted when exam completes/closes');
    assert.strictEqual(foundAuto.score, 1);

    const { data: savedResults } = await supabase
      .from('results')
      .select('*')
      .eq('attempt_id', 'att-lobby-1');
    assert.ok(Array.isArray(savedResults) && savedResults.length === 1, 'Institutional results report row must be auto-generated on completion');
    assert.strictEqual(savedResults[0].score, 1);
    assert.strictEqual(savedResults[0].status, 'auto_submitted_expired');
    console.log('  ✅ [5] Auto-generated institutional results report on exam completion verified');

    // 6. Single-student Release unlocks /start, /start-attempt, and clears student from monitor waiting queue
    const singleCode = 'GR-SINGLE-REL';
    await supabase.from('exam_codes').insert({
      id: 'ec-single-rel',
      exam_code: singleCode,
      exam_name: 'Single Release Exam',
      college_id: 996,
      duration_minutes: 30,
      is_active: true,
      is_launched: false,
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
    });
    await supabase.from('questions_ec').insert({
      id: 'q-single-1',
      exam_code: singleCode,
      question_text: 'Capital of India?',
      option_a: 'Delhi',
      option_b: 'Mumbai',
      option_c: 'Chennai',
      option_d: 'Kolkata',
      correct_answer: 'A',
      marks: 1,
      section: '01 Reasoning',
      question_type: 'mcq',
    });
    await supabase.from('exam_code_attempts').insert({
      id: 'att-single-1',
      exam_code: singleCode,
      hall_ticket_no: '24HU1A0515',
      student_name: 'Charan Sai',
      status: 'waiting_verification',
      override_reason: 'status:waiting_verification',
      start_time: new Date().toISOString(),
      end_time: new Date(Date.now() + 1800000).toISOString(),
    });

    const singleRel = await requestJson(
      baseUrl,
      'POST',
      `/api/admin/exam-codes/${singleCode}/release-student`,
      { hallTicket: '24HU1A0515' },
      authAdmin
    );
    assert.strictEqual(singleRel.status, 200);
    assert.ok(singleRel.data.server_start_time, 'Single release must return server_start_time');

    const snapRes = await requestJson(baseUrl, 'GET', `/api/admin/monitor/${singleCode}/snapshot?fresh=1`, null, authAdmin);
    assert.strictEqual(snapRes.status, 200);
    assert.strictEqual(
      (snapRes.data.waiting_students || []).some((w) => w.hall_ticket_no === '24HU1A0515'),
      false,
      'Released student must no longer appear stuck in Pre-Exam Waiting Lobby'
    );

    const startGet = await requestJson(baseUrl, 'GET', `/api/exam-code/${singleCode}/start?hallTicket=24HU1A0515`);
    assert.strictEqual(startGet.status, 200, `Released student must enter /start without 403 bounce (got ${startGet.status})`);

    const startPost = await requestJson(
      baseUrl,
      'POST',
      `/api/exam-code/${singleCode}/start-attempt`,
      { attemptId: 'att-single-1', hallTicket: '24HU1A0515' }
    );
    assert.strictEqual(startPost.status, 200, 'Released student must pass /start-attempt without 403');
    console.log('  ✅ [6] Single-student Release unlocks /start + /start-attempt & clears waiting lobby');

    // 7. CreateExam wizard accepts past start_time + section_timers sum AND Aptitude E-key is flagged invalid
    const wizRes = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/create-exam-wizard',
      {
        exam_name: 'Wizard Timing Test',
        code: 'GR-WIZ-TIME1',
        college_id: 996,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['CSE-A'],
        duration_type: 'section_timers',
        duration_minutes: 30,
        start_time: new Date(Date.now() - 3600000).toISOString(),
        end_time: new Date(Date.now() + 86400000).toISOString(),
        section_meta: [
          { name: '01 Reasoning Ability', type: 'mcq', marks: 15, duration_minutes: 25, instructions: '' },
          { name: '02 Technical Ability', type: 'mcq', marks: 10, duration_minutes: 35, instructions: '' },
        ],
        questions: [
          {
            question_text: 'Sample Aptitude',
            option_a: '1',
            option_b: '2',
            option_c: '3',
            option_d: '4',
            correct_answer: 'B',
            marks: 1,
            section: '01 Reasoning Ability',
            question_type: 'aptitude',
          },
        ],
      },
      authAdmin
    );
    assert.strictEqual(wizRes.status, 200, `Wizard with past start_time must succeed (got ${JSON.stringify(wizRes.data)})`);
    const { data: createdWizEc } = await supabase.from('exam_codes').select('duration_minutes').eq('exam_code', 'GR-WIZ-TIME1').maybeSingle();
    assert.strictEqual(createdWizEc.duration_minutes, 60, 'section_timers must sync duration_minutes to sum of section durations (25+35=60)');

    // Validate Aptitude row with Answer "E" is flagged invalid (valid: false) by preview endpoint
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
      {
        Section: '01 Reasoning Ability',
        'Question Type': 'Aptitude',
        Question: 'Five-option aptitude question',
        'Option A': '10',
        'Option B': '20',
        'Option C': '30',
        'Option D': '40',
        'Option E': '50',
        'Correct Answer': 'E',
        Marks: 1,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const boundary = `----LWBoundary${Date.now()}`;
    const partHead = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="aptitude_e.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`
    );
    const partTail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const mpBody = Buffer.concat([partHead, xlsxBuf, partTail]);
    const prevRes = await new Promise((resolve, reject) => {
      const u = new URL(`${baseUrl}/api/admin/questions/validate-preview?examCode=GR-WIZ-TIME1`);
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port,
          path: `${u.pathname}${u.search}`,
          method: 'POST',
          headers: {
            ...authAdmin,
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': mpBody.length,
          },
        },
        (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => resolve({ status: r.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
        }
      );
      req.on('error', reject);
      req.write(mpBody);
      req.end();
    });
    assert.strictEqual(prevRes.status, 200);
    assert.strictEqual(prevRes.data.preview[0].valid, false, 'Aptitude row with answer "E" must be flagged valid=false');
    console.log('  ✅ [7] Past start_time + section_timers sync + Aptitude "E" preview flagging verified');

    // 8. Complete student purge removes results/attempts, hierarchy delete removes unused/forced nodes, & exam delete works safely
    await supabase.from('students').insert({
      id: 'stu-purge-test-1',
      name: 'Purge Me',
      email: 'purgeme@college.edu',
      roll_number: '24PRG00001',
      hall_ticket: '24PRG00001',
      college_id: '1',
      section: 'A',
      branch_code: 'CSE',
      year_of_passing: 2028,
      is_verified: true,
      is_active: true,
    });
    await supabase.from('exam_code_attempts').insert({
      id: 'att-purge-1',
      exam_code: 'GR-PRG-01',
      hall_ticket_no: '24PRG00001',
      student_name: 'Purge Me',
      status: 'completed',
      score: 5,
      max_score: 10,
    });
    await supabase.from('results').insert({
      id: 'res-purge-1',
      student_id: '24PRG00001',
      attempt_id: 'att-purge-1',
      score: 5,
      total_marks: 10,
    });
    const purgeRes = await requestJson(baseUrl, 'DELETE', '/api/admin/students/stu-purge-test-1?force=true&confirm_live_exam=true', null, authAdmin);
    assert.strictEqual(purgeRes.status, 200);
    assert.strictEqual(purgeRes.data.success, true);
    const { data: remAtt } = await supabase.from('exam_code_attempts').select('id').eq('hall_ticket_no', '24PRG00001');
    const { data: remRes } = await supabase.from('results').select('id').eq('student_id', '24PRG00001');
    assert.strictEqual((remAtt || []).length, 0, 'Complete student delete must purge exam_code_attempts');
    assert.strictEqual((remRes || []).length, 0, 'Complete student delete must purge results');

    // Hierarchy structure delete (AcademicYear, Cohort, Section, Batch)
    await supabase.from('academic_years').insert({ id: 'ay-del-1', college_id: '1', year_name: '2029-30', is_active: true });
    await supabase.from('cohorts').insert({ id: 'coh-del-1', college_id: '1', academic_year_id: 'ay-del-1', cohort_name: 'Test Cohort', branch: 'CSE', yop: 2029 });
    await supabase.from('sections').insert({ id: 'sec-del-1', college_id: '1', academic_year_id: 'ay-del-1', cohort_id: 'coh-del-1', section_name: 'Z' });
    await supabase.from('batches').insert({ id: 'bat-del-1', college_id: '1', academic_year_id: 'ay-del-1', cohort_id: 'coh-del-1', section_id: 'sec-del-1', batch_name: 'B1' });

    const delBatchRes = await requestJson(baseUrl, 'DELETE', '/api/admin/batches/bat-del-1?confirm_live_exam=true', null, authAdmin);
    assert.strictEqual(delBatchRes.status, 200);
    const delSecRes = await requestJson(baseUrl, 'DELETE', '/api/admin/sections/sec-del-1?confirm_live_exam=true', null, authAdmin);
    assert.strictEqual(delSecRes.status, 200);
    const delCohRes = await requestJson(baseUrl, 'DELETE', '/api/admin/cohorts/coh-del-1?confirm_live_exam=true', null, authAdmin);
    assert.strictEqual(delCohRes.status, 200);
    const delAyRes = await requestJson(baseUrl, 'DELETE', '/api/admin/academic-years/ay-del-1?confirm_live_exam=true', null, authAdmin);
    assert.strictEqual(delAyRes.status, 200);

    // Exam delete: unused deletes cleanly, linked exam warns 409 HAS_LINKED_RECORDS, force=true purges exam + attempts + questions
    const delCleanEx = await requestJson(baseUrl, 'DELETE', '/api/admin/exam-codes/GR-WIZ-TIME1?confirm_live_exam=true', null, authAdmin);
    assert.strictEqual(delCleanEx.status, 200, `Unused exam delete must succeed (got ${JSON.stringify(delCleanEx.data)})`);

    const delWarnEx = await requestJson(baseUrl, 'DELETE', `/api/admin/exam-codes/${lobbyCode}?confirm_live_exam=true`, null, authAdmin);
    assert.strictEqual(delWarnEx.status, 409);
    assert.strictEqual(delWarnEx.data.code, 'HAS_LINKED_RECORDS');

    const delForceEx = await requestJson(baseUrl, 'DELETE', `/api/admin/exam-codes/${lobbyCode}?force=true&confirm_live_exam=true`, null, authAdmin);
    assert.strictEqual(delForceEx.status, 200);
    assert.strictEqual(delForceEx.data.success, true);
    console.log('  ✅ [8] Complete student purge, hierarchy node deletes & exam delete verified');

    // 9. Admin Add Candidate avoids fake batch_id/section_id FKs & allows immediate login + open self-registration
    const addStuRes = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/students',
      {
        name: 'Admin Added Student',
        email: 'adminadded10@college.edu',
        roll_number: '24ADM00001',
        hall_ticket: '24ADM00001',
        college_id: 996,
        branch_code: 'CSE',
        section: 'CSE-A',
        batch: 'NonExistentBatch99',
        year_of_passing: 2028,
        password: 'AdminSetPass@123',
      },
      authAdmin
    );
    assert.strictEqual(addStuRes.status, 201, `Admin add candidate must succeed cleanly (got ${JSON.stringify(addStuRes.data)})`);
    assert.strictEqual(addStuRes.data.student.batch_id, null, 'Nonexistent batch must resolve to null instead of fake FK string');
    assert.strictEqual(addStuRes.data.student.is_verified, true, 'Admin-added candidate must be pre-verified');

    const adminAddedLogin = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      login: '24ADM00001',
      password: 'AdminSetPass@123',
    });
    assert.strictEqual(adminAddedLogin.status, 200, `Admin-added student must log in immediately (got ${JSON.stringify(adminAddedLogin.data)})`);
    assert.ok(adminAddedLogin.data.token, 'Student login must return JWT token');

    // Open self-registration in a college that already has roster entries must succeed + OTP verify/login works even with archived duplicate
    await supabase.from('students').insert({
      id: 'stu-arch-dup-1',
      name: 'Old Archived Copy',
      email: 'selfreg10@college.edu',
      roll_number: '24OLD00009',
      hall_ticket: '24OLD00009',
      college_id: '996',
      is_archived: true,
      is_active: false,
      is_verified: false,
    });
    const selfRegRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/assessment/register-candidate?skip_otp=true',
      {
        first_name: 'Self',
        last_name: 'Registered',
        college_id: '996',
        college_name: 'Linked Test College',
        year_of_passing: 2028,
        roll_number: '24REG00002',
        branch_code: 'CSE',
        section: 'A',
        email: 'selfreg10@college.edu',
        contact_number: '9876543210',
        password: 'SelfRegPass@123',
        confirm_password: 'SelfRegPass@123',
      }
    );
    assert.strictEqual(selfRegRes.status, 201, `Self-registration must succeed cleanly (got ${JSON.stringify(selfRegRes.data)})`);

    const selfLoginRes = await requestJson(baseUrl, 'POST', '/api/auth/login', {
      login: 'selfreg10@college.edu',
      password: 'SelfRegPass@123',
    });
    assert.strictEqual(selfLoginRes.status, 200, `Self-registered student must log in without archived row shadowing (got ${JSON.stringify(selfLoginRes.data)})`);
    console.log('  ✅ [9] Admin Add Candidate FK fix, immediate login & self-registration verified');

    // 10. Server timer accuracy: /start and /timer-state report identical wall-clock remaining_seconds (including extensions)
    const timerCode = 'GR-TIM-SYNC1';
    const startTsIso = new Date(Date.now() - 120000).toISOString();
    await supabase.from('exam_codes').insert({
      id: 'ec-tim-sync-1',
      exam_code: timerCode,
      exam_name: 'Timer Sync Exam',
      college_id: 996,
      duration_minutes: 30,
      is_active: true,
      is_launched: true,
      started_at: startTsIso,
      start_time: new Date(Date.now() - 3600000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
    });
    await supabase.from('questions_ec').insert({
      id: 'q-tim-1',
      exam_code: timerCode,
      question_text: 'Timer check?',
      option_a: 'A',
      option_b: 'B',
      option_c: 'C',
      option_d: 'D',
      correct_answer: 'A',
      marks: 1,
      section: '01 Reasoning',
      question_type: 'mcq',
    });
    await supabase.from('exam_code_attempts').insert({
      id: 'att-tim-1',
      exam_code: timerCode,
      hall_ticket_no: '24ADM00001',
      student_name: 'Admin Added Student',
      status: 'in_progress',
      override_reason: 'status:released',
      start_time: startTsIso,
      time_extended_seconds: 300,
    });

    const startSyncRes = await requestJson(baseUrl, 'GET', `/api/exam-code/${timerCode}/start?hallTicket=24ADM00001`);
    assert.strictEqual(startSyncRes.status, 200);
    const stateSyncRes = await requestJson(
      baseUrl,
      'GET',
      `/api/exam-code/${timerCode}/timer-state?attemptId=att-tim-1&hallTicket=24ADM00001&session_token=${encodeURIComponent(startSyncRes.data.session_token || '')}`
    );
    assert.strictEqual(stateSyncRes.status, 200);
    const diffSec = Math.abs(Number(startSyncRes.data.remaining_seconds) - Number(stateSyncRes.data.remaining_seconds));
    assert.ok(diffSec <= 2, `/start (${startSyncRes.data.remaining_seconds}s) and /timer-state (${stateSyncRes.data.remaining_seconds}s) must match within 2s`);
    assert.ok(Number(startSyncRes.data.remaining_seconds) >= 1950, 'Extension (+300s) must be reflected on both /start and /timer-state');
    console.log('  ✅ [10] /start and /timer-state wall-clock consistency + extensions verified');

    // 11. Camera-off proctoring metadata in /lobby-stats, default max_violations=3 & no question review on /submit
    const camOffCode = 'GR-CAM-OFF1';
    await supabase.from('exam_codes').insert({
      id: 'ec-cam-off-1',
      exam_code: camOffCode,
      exam_name: 'Camera Optional Test',
      college_id: 996,
      duration_minutes: 20,
      is_active: true,
      is_launched: true,
      proctoring_enabled: false,
      results_published: true,
      started_at: new Date().toISOString(),
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
    });
    await supabase.from('questions_ec').insert({
      id: 'q-camoff-1',
      exam_code: camOffCode,
      question_text: 'Hidden key check',
      option_a: 'AnsA',
      option_b: 'AnsB',
      option_c: 'AnsC',
      option_d: 'AnsD',
      correct_answer: 'A',
      marks: 1,
      section: '01 Reasoning',
      question_type: 'mcq',
    });
    const camOffAttemptId = '00000000-0000-4000-8000-000000000011';
    await supabase.from('exam_code_attempts').insert({
      id: camOffAttemptId,
      exam_code: camOffCode,
      hall_ticket_no: '24ADM00001',
      student_name: 'Admin Added Student',
      status: 'in_progress',
      start_time: new Date().toISOString(),
    });
    const camOffStats = await requestJson(baseUrl, 'GET', `/api/v1/exams/${camOffCode}/lobby-stats`);
    assert.strictEqual(camOffStats.status, 200);
    assert.strictEqual(camOffStats.data.proctoring_enabled, false, '/lobby-stats must expose proctoring_enabled=false');
    assert.strictEqual(camOffStats.data.max_violations, 3, 'Default max_violations must be 3 (2 warnings, 3rd terminates)');

    const camOffViol = await requestJson(
      baseUrl,
      'POST',
      `/api/exam-code/${camOffCode}/violation`,
      { attemptId: camOffAttemptId, violationType: 'no_face', notes: 'Camera off test' }
    );
    assert.strictEqual(camOffViol.status, 200);
    assert.strictEqual(camOffViol.data.violation_count, 0, 'Camera violation must not increment strikes when proctoring_enabled=false');

    const subRes = await requestJson(
      baseUrl,
      'POST',
      `/api/exam-code/${camOffCode}/submit`,
      { attemptId: camOffAttemptId, hallTicket: '24ADM00001', answers: { 'q-camoff-1': 'A' } }
    );
    assert.strictEqual(subRes.status, 200);
    assert.strictEqual(subRes.data.result.answer_reveal_enabled, false);
    assert.strictEqual(subRes.data.result.question_review.length, 0, 'Student /submit result must never leak questions or answer key');
    console.log('  ✅ [11] Camera-off /lobby-stats flag, violation guard, 3-strike default & answer-key hiding verified');

    // 12. Scheduled-window visibility on student dashboard & 2-warning / 3rd-strike termination enforcement
    await supabase.from('exam_codes').insert([
      {
        id: 'ec-future-1',
        exam_code: 'GR-FUT-001',
        exam_name: 'Future Locked Exam',
        college_id: 996,
        duration_minutes: 30,
        is_active: true,
        is_launched: false,
        proctoring_enabled: true,
        start_time: new Date(Date.now() + 3600000).toISOString(),
        end_time: new Date(Date.now() + 7200000).toISOString(),
      },
      {
        id: 'ec-open-1',
        exam_code: 'GR-STRIKE-3',
        exam_name: 'Open Proctored Strike Exam',
        college_id: 996,
        duration_minutes: 30,
        max_violations: 3,
        is_active: true,
        is_launched: true,
        proctoring_enabled: true,
        started_at: new Date().toISOString(),
        start_time: new Date(Date.now() - 60000).toISOString(),
        end_time: new Date(Date.now() + 3600000).toISOString(),
      },
    ]);
    const studentToken = selfLoginRes.data.token;
    const dashRes = await requestJson(
      baseUrl,
      'GET',
      '/api/student/dashboard',
      null,
      { Authorization: `Bearer ${studentToken}` }
    );
    assert.strictEqual(dashRes.status, 200, `Student dashboard must return 200 (got ${JSON.stringify(dashRes.data)})`);
    const listedCodes = (dashRes.data.upcoming_exams || []).map((e) => e.exam_code || e.code);
    assert.ok(!listedCodes.includes('GR-FUT-001'), 'Unlaunched exam before start_time must NOT appear on student dashboard');
    assert.ok(listedCodes.includes('GR-STRIKE-3'), 'Open scheduled exam must appear on student dashboard');

    const strikeAttemptId = '00000000-0000-4000-8000-000000000012';
    await supabase.from('exam_code_attempts').insert({
      id: strikeAttemptId,
      exam_code: 'GR-STRIKE-3',
      hall_ticket_no: '24REG00002',
      student_name: 'Self Registered',
      status: 'in_progress',
      start_time: new Date().toISOString(),
    });
    const w1 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-STRIKE-3/violation', { attemptId: strikeAttemptId, violationType: 'no_face' });
    assert.strictEqual(w1.data.violation_count, 0);
    assert.strictEqual(w1.data.warning_count, 1);
    assert.strictEqual(w1.data.warnings_in_cycle, 1);
    assert.strictEqual(w1.data.auto_submitted, false, '1st no_face warning must add 0 violation points');
    const w2 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-STRIKE-3/violation', { attemptId: strikeAttemptId, violationType: 'no_face' });
    assert.strictEqual(w2.data.violation_count, 0);
    assert.strictEqual(w2.data.warnings_in_cycle, 2);
    assert.strictEqual(w2.data.auto_submitted, false, '2nd no_face warning must add 0 violation points');
    const w3 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-STRIKE-3/violation', { attemptId: strikeAttemptId, violationType: 'no_face' });
    assert.strictEqual(w3.data.violation_count, 1, '3rd no_face warning must convert into 1 violation point');
    assert.strictEqual(w3.data.warnings_in_cycle, 0);
    assert.strictEqual(w3.data.auto_submitted, false);
    const v2 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-STRIKE-3/violation', { attemptId: strikeAttemptId, violationType: 'multiple_faces' });
    assert.strictEqual(v2.data.violation_count, 2, 'multiple_faces must add 1 violation point');
    assert.strictEqual(v2.data.auto_submitted, false);
    const v3 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-STRIKE-3/violation', { attemptId: strikeAttemptId, violationType: 'multiple_faces' });
    assert.strictEqual(v3.data.violation_count, 3);
    assert.strictEqual(v3.data.terminated, true);
    assert.strictEqual(v3.data.auto_submitted, true, 'Reaching max points (>=3) must auto-submit exam with saved answers');
    console.log('  ✅ [12] Scheduled-time visibility gating & point-based auto-submit enforcement verified');

    console.log('\n🎉 ALL 12 LOBBY, HALL TICKET, DELETE, REGISTRATION, TIMER & PROCTORING TESTS PASSED!\n');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  });

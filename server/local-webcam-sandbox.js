'use strict';

/**
 * Isolated Non-Production Local Sandbox Server for Real-Webcam Manual Testing
 * Strictly runs against In-Memory Mock DB (TEST_MOCK_ONLY=true, NODE_ENV=test).
 * Never touches production Supabase or production data.
 */
process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sandbox-local-jwt-secret-key-2026-nonprod';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'sandbox-local-admin-jwt-key-2026-nonprod';

const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const { app, httpServer } = require('./dist/index.js');
const { initSocketIO } = require('./dist/services/socketService');
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

const SANDBOX_PORT = Number(process.env.SANDBOX_PORT || 3101);

(async () => {
  const clientDist = path.resolve(__dirname, '../client/dist');
  if (!fs.existsSync(path.join(clientDist, 'index.html'))) {
    throw new Error('client/dist missing — run `cd client && npm run build` first');
  }

  const unifiedApp = express();
  unifiedApp.use((req, res, next) => {
    if (req.url.startsWith('/api/') || req.url === '/api' || req.url.startsWith('/socket.io')) {
      return app(req, res);
    }
    return next();
  });
  unifiedApp.use(express.static(clientDist));
  unifiedApp.use((_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });

  const server = http.createServer(unifiedApp);
  initSocketIO(server);

  await new Promise((resolve) => server.listen(SANDBOX_PORT, '127.0.0.1', resolve));
  const baseUrl = `http://localhost:${SANDBOX_PORT}`;

  // Seed isolated non-production Admin, College, 2 Students & 2 Exams (Camera ON + Camera OFF)
  await supabase.from('colleges').insert({
    id: 995,
    college_name: 'Webcam Sandbox Institute',
    college_code: 'WCIT',
    is_active: true,
    registration_enabled: true,
  });

  const adminPassHash = await bcrypt.hash('Sandbox@1234', 4);
  await supabase.from('staff').insert({
    id: 'adm-sandbox-001',
    name: 'Sandbox Administrator',
    username: 'sandboxadmin',
    email: 'sandboxadmin@test.local',
    password_hash: adminPassHash,
    role: 'super_admin',
    must_change_password: false,
    is_active: true,
    permissions: ['create_questions', 'upload_excel', 'view_results', 'export_data', 'manage_exams', 'manage_students', 'start_exam', 'end_exam'],
  });

  const stuPassHash = await bcrypt.hash('Webcam@123', 4);
  await supabase.from('students').insert([
    {
      id: '00000000-0000-4000-8000-00000000c901',
      name: 'Webcam Tester One',
      first_name: 'Webcam',
      last_name: 'One',
      hall_ticket: '24WEBCAM01',
      roll_number: '24WEBCAM01',
      email: 'webcam1@test.local',
      college_id: 995,
      college_name: 'Webcam Sandbox Institute',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      batch: 'Batch 2028',
      password_hash: stuPassHash,
      is_verified: true,
      is_active: true,
    },
    {
      id: '00000000-0000-4000-8000-00000000c902',
      name: 'Webcam Tester Two',
      first_name: 'Webcam',
      last_name: 'Two',
      hall_ticket: '24WEBCAM02',
      roll_number: '24WEBCAM02',
      email: 'webcam2@test.local',
      college_id: 995,
      college_name: 'Webcam Sandbox Institute',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      batch: 'Batch 2028',
      password_hash: stuPassHash,
      is_verified: true,
      is_active: true,
    },
  ]);

  const adminToken = jwt.sign(
    { adminId: 'adm-sandbox-001', username: 'sandboxadmin', email: 'sandboxadmin@test.local', role: 'super_admin' },
    getAdminJwtSecret(),
    { expiresIn: '12h' }
  );

  const createExam = async (body) => {
    const r = await fetch(`${baseUrl}/api/admin/create-exam-wizard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      throw new Error(`Sandbox seed failed: ${await r.text()}`);
    }
    return r.json();
  };

  await createExam({
    college_id: 995,
    branch: 'CSE',
    passout_year: 2028,
    section_ids: ['A'],
    exam_name: 'Webcam Proctoring Sandbox (Camera ON)',
    code: 'GR-SANDBOX-CAM',
    subject: 'Proctoring Test',
    duration_minutes: 60,
    total_marks: 4,
    passing_marks: 1,
    is_proctored: true,
    fullscreen_lock: false,
    tab_switch_detection: true,
    max_violations: 3,
    grace_period_seconds: 0,
    no_face_points: 1,
    multi_face_points: 2,
    look_away_warnings_per_violation: 3,
    look_away_points: 1,
    section_meta: [
      { name: '01 Reasoning', type: 'mcq', marks: 2, duration_minutes: 30 },
      { name: '02 Technical', type: 'mcq', marks: 2, duration_minutes: 30 },
    ],
    questions: [
      { question_text: 'Sandbox Q1: 12 + 8 = ?', option_a: '18', option_b: '20', option_c: '22', option_d: '24', correct_answer: 'B', marks: 1, section: '01 Reasoning', question_type: 'mcq' },
      { question_text: 'Sandbox Q2: 7 * 6 = ?', option_a: '36', option_b: '40', option_c: '42', option_d: '48', correct_answer: 'C', marks: 1, section: '01 Reasoning', question_type: 'mcq' },
      { question_text: 'Sandbox Q3: HTTP status for OK?', option_a: '200', option_b: '201', option_c: '404', option_d: '500', correct_answer: 'A', marks: 1, section: '02 Technical', question_type: 'mcq' },
      { question_text: 'Sandbox Q4: Binary of 5?', option_a: '100', option_b: '101', option_c: '110', option_d: '111', correct_answer: 'B', marks: 1, section: '02 Technical', question_type: 'mcq' },
    ],
  });

  await createExam({
    college_id: 995,
    branch: 'CSE',
    passout_year: 2028,
    section_ids: ['A'],
    exam_name: 'No-Camera Sandbox (Camera OFF)',
    code: 'GR-SANDBOX-OFF',
    subject: 'No Camera Test',
    duration_minutes: 30,
    total_marks: 2,
    passing_marks: 1,
    is_proctored: false,
    fullscreen_lock: false,
    tab_switch_detection: false,
    section_meta: [{ name: '01 Core', type: 'mcq', marks: 2, duration_minutes: 30 }],
    questions: [
      { question_text: 'Cam-OFF Q1: 3 + 4 = ?', option_a: '6', option_b: '7', option_c: '8', option_d: '9', correct_answer: 'B', marks: 1, section: '01 Core', question_type: 'mcq' },
      { question_text: 'Cam-OFF Q2: Capital of India?', option_a: 'Mumbai', option_b: 'New Delhi', option_c: 'Hyderabad', option_d: 'Chennai', correct_answer: 'B', marks: 1, section: '01 Core', question_type: 'mcq' },
    ],
  });

  // Auto-start both sandbox exams so you can launch immediately
  for (const code of ['GR-SANDBOX-CAM', 'GR-SANDBOX-OFF']) {
    await fetch(`${baseUrl}/api/v1/exams/${code}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ examCode: code }),
    });
  }

  console.log('\n=================================================================');
  console.log(`LOCAL NON-PROD SANDBOX READY AT: ${baseUrl}`);
  console.log('Database Mode: IN-MEMORY MOCK DB (Production DB untouched)');
  console.log('Student 1: 24WEBCAM01 / Webcam@123');
  console.log('Student 2: 24WEBCAM02 / Webcam@123');
  console.log('Admin:     sandboxadmin / Sandbox@1234  (at /admin)');
  console.log('Exam (Camera ON):  GR-SANDBOX-CAM  (grace_period_seconds=0)');
  console.log('Exam (Camera OFF): GR-SANDBOX-OFF  (proctoring_enabled=false)');
  console.log('=================================================================\n');
})();

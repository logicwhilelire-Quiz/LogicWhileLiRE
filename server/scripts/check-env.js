#!/usr/bin/env node
/**
 * LogicWhile LiRE — Startup Environment Self-Check CLI (`npm run check-env`)
 * Validates all production boot variables using `validateProductionEnvironment`
 * WITHOUT starting Express or connecting to the database, and NEVER prints secret values.
 */
const fs = require('fs');
const path = require('path');

try {
  require('dotenv/config');
} catch {
  /* dotenv optional if env injected by platform (Render) */
}

const distPath = path.resolve(__dirname, '../dist/middleware/productionBootGuard.js');
let validateProductionEnvironment = null;

if (fs.existsSync(distPath)) {
  ({ validateProductionEnvironment } = require(distPath));
} else {
  console.error('Missing server/dist/middleware/productionBootGuard.js — run `npm run build` first.');
  process.exit(1);
}

const checkEnv = {
  ...process.env,
  NODE_ENV: 'production',
};

// Apply only non-secret alias normalization matching runProductionBootGuard
if (!checkEnv.ADMIN_EMAIL && checkEnv.ADMIN_ALERT_EMAIL) checkEnv.ADMIN_EMAIL = checkEnv.ADMIN_ALERT_EMAIL;
if (!checkEnv.SUPABASE_SERVICE_ROLE_KEY && checkEnv.SUPABASE_SECRET_KEY) checkEnv.SUPABASE_SERVICE_ROLE_KEY = checkEnv.SUPABASE_SECRET_KEY;
if (!checkEnv.SUPABASE_ANON_KEY && checkEnv.SUPABASE_PUBLISHABLE_KEY) checkEnv.SUPABASE_ANON_KEY = checkEnv.SUPABASE_PUBLISHABLE_KEY;

const REQUIRED_NAMES = [
  'NODE_ENV',
  'DEMO_MODE',
  'JWT_SECRET',
  'ADMIN_JWT_SECRET',
  'TOTP_ENCRYPTION_KEY',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'ADMIN_PASSWORD_HASH',
  'CLIENT_ORIGIN',
  'FRONTEND_URL',
  'MAIL_DOMAIN',
  'EMAIL_FROM',
  'SUPPORT_EMAIL',
  'ADMIN_EMAIL',
];

const errors = validateProductionEnvironment(checkEnv);

console.log('================================================================');
console.log('LogicWhile LiRE — Startup Env Self-Check (Values Never Printed)');
console.log('================================================================');
for (const name of REQUIRED_NAMES) {
  const present = Boolean(checkEnv[name] && String(checkEnv[name]).trim() !== '');
  console.log(` - ${name}: ${present ? 'SET' : 'MISSING'}`);
}

if (errors.length > 0) {
  console.error('\nValidation FAILED with the following configuration issue(s):');
  for (const e of errors) {
    console.error(` * ${e}`);
  }
  process.exit(1);
}

console.log('\nAll required production environment variables passed boot guard checks.');
process.exit(0);

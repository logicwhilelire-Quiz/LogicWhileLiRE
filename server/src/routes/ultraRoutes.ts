import { Router, Request, Response } from 'express';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { adminAuth, requireRole } from '../middleware/adminAuth';
import { auditLog } from '../middleware/auditLog';
import { answerRateLimit } from '../middleware/rateLimiter';
import { verifyExamEntry, deterministicShuffle, validateStudentEligibility, invalidateExamCaches, getQuestionsForExamCached, recomputeAttemptCountsFromSavedAnswers, hasResolvableOptionOrdersForReadRecompute, resolveMasterLetterForStudentAnswer } from '../controllers/examCodeController';
import {
  normalizeDifficulty,
  normalizeQuestionType,
  extractQuestionOptions,
  normalizeCorrectAnswer,
  resolveQuestionExpectedMasterKey,
  findQuestionsMissingDiagrams,
  formatDbError,
} from '../utils/questionNormalize';
import { buildExamSectionSummary } from '../utils/examSections';
import { stripInternalBreakdownKeys, shuffleQuestionsWithinSections, shuffleOptionsWithPinning } from '../utils/sectionShuffleAndTimers';
import { resolveExamProctoringConfig, mergeProctoringConfigIntoSectionMeta } from '../utils/proctoringConfig';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { getCollegeAccessOptions } from '../services/collegeAccessService';
import { verifyOptionalAdmin, verifyOptionalStudent, timingSafeStringEqual } from '../utils/requestAuth';

const router = Router();

type ExecutionErrorType = 'compile_error' | 'runtime_error' | 'timeout' | 'memory_limit' | null;

interface ExecProgramResult {
  stdout: string;
  stderr: string;
  hasError: boolean;
  errorType: ExecutionErrorType;
  timeoutMs: number;
  memoryLimitMb: number;
}

const EXEC_TIMEOUT_MS = 8000;
const EXEC_MEMORY_MB = 128;

function classifyExecutionError(stderr: string, exitCode: number | null, isCompileStage = false): ExecutionErrorType {
  if (isCompileStage) return 'compile_error';
  const low = stderr.toLowerCase();
  if (exitCode === 124 || low.includes('time limit exceeded') || low.includes('timed out')) return 'timeout';
  if (low.includes('memoryerror') || low.includes('outofmemory') || low.includes('heap limit') || low.includes('memory limit') || exitCode === 137) {
    return 'memory_limit';
  }
  if (stderr.trim() || (exitCode !== null && exitCode !== 0)) return 'runtime_error';
  return null;
}

function spawnLimitedProcess(
  cmd: string,
  args: string[],
  stdin: string,
  safeEnv: NodeJS.ProcessEnv,
  timeoutMs = EXEC_TIMEOUT_MS
): Promise<{ stdout: string; stderr: string; code: number }> {
  const MAX_OUTPUT_BYTES = 256 * 1024;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: safeEnv });

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      stderr = stderr ? `${stderr}\nTime Limit Exceeded (8s)` : 'Time Limit Exceeded (8s)';
      finish(124);
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        stdout += d.toString().slice(0, MAX_OUTPUT_BYTES - stdout.length);
      } else if (!settled) {
        try { child.kill('SIGKILL'); } catch {}
        stderr = 'Output Limit Exceeded (256KB)';
        finish(1);
      }
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += d.toString().slice(0, MAX_OUTPUT_BYTES - stderr.length);
      }
    });

    // Guard stdin against EPIPE / SIGPIPE (exit code 141) when user code exits before consuming full stdin
    child.stdin.on('error', () => {
      /* ignore broken pipe if child terminated early */
    });

    child.on('close', (exitCode) => {
      const codeNum = exitCode ?? 0;
      // Treat benign SIGPIPE (141) without stderr as clean termination if program already completed output
      finish(codeNum === 141 && !stderr.trim() ? 0 : codeNum);
    });
    child.on('error', (err) => {
      stderr = err.message;
      finish(1);
    });

    if (stdin) {
      try {
        if (!child.stdin.destroyed && child.stdin.writable) {
          child.stdin.end(stdin);
        }
      } catch {
        try { child.stdin.end(); } catch {}
      }
    } else {
      try { child.stdin.end(); } catch {}
    }
  });
}

// ─── LOCAL ENGINE (Python, Node.js + C/C++/Java when host compilers exist) ─────
async function runLocalCode(language: string, code: string, stdin = ''): Promise<{
  stdout: string;
  stderr: string;
  code: number;
  errorType: ExecutionErrorType;
  unavailable?: boolean;
}> {
  const norm = language.toLowerCase();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lw_exec_'));

  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '',
    LANG: 'C.UTF-8',
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
  };

  try {
    if (norm === 'python' || norm === 'python3' || norm === 'py') {
      const tmpFile = path.join(tmpDir, 'solution.py');
      // On POSIX hosts (Render Linux), apply soft 128MB address space limit before running user code
      const runnerCode =
        process.platform !== 'win32'
          ? `import resource\ntry:\n    resource.setrlimit(resource.RLIMIT_AS, (${EXEC_MEMORY_MB * 1024 * 1024}, ${EXEC_MEMORY_MB * 1024 * 1024}))\nexcept Exception:\n    pass\n` + code
          : code;
      fs.writeFileSync(tmpFile, runnerCode, 'utf8');
      const runRes = await spawnLimitedProcess('python', ['-I', tmpFile], stdin, safeEnv, EXEC_TIMEOUT_MS);
      const isSyntax = runRes.stderr.includes('SyntaxError:') || runRes.stderr.includes('IndentationError:');
      return {
        ...runRes,
        errorType: classifyExecutionError(runRes.stderr, runRes.code, isSyntax),
      };
    }

    if (norm === 'javascript' || norm === 'js' || norm === 'node') {
      const tmpFile = path.join(tmpDir, 'solution.js');
      fs.writeFileSync(tmpFile, code, 'utf8');
      const runRes = await spawnLimitedProcess('node', [`--max-old-space-size=${EXEC_MEMORY_MB}`, tmpFile], stdin, safeEnv, EXEC_TIMEOUT_MS);
      const isSyntax = runRes.stderr.includes('SyntaxError:');
      return {
        ...runRes,
        errorType: classifyExecutionError(runRes.stderr, runRes.code, isSyntax),
      };
    }

    if (norm === 'c' || norm === 'c++' || norm === 'cpp') {
      const compiler = norm === 'c' ? 'gcc' : 'g++';
      const srcFile = path.join(tmpDir, norm === 'c' ? 'main.c' : 'main.cpp');
      const outBin = path.join(tmpDir, process.platform === 'win32' ? 'main.exe' : 'main.out');
      fs.writeFileSync(srcFile, code, 'utf8');
      const compRes = await spawnLimitedProcess(compiler, [srcFile, '-O2', '-o', outBin], '', safeEnv, EXEC_TIMEOUT_MS);
      if (compRes.code !== 0 || !fs.existsSync(outBin)) {
        if (/ENOENT|not recognized/i.test(compRes.stderr)) {
          return { stdout: '', stderr: compRes.stderr, code: 1, errorType: null, unavailable: true };
        }
        return { stdout: '', stderr: compRes.stderr || 'Compilation failed', code: compRes.code || 1, errorType: 'compile_error' };
      }
      const runRes = await spawnLimitedProcess(outBin, [], stdin, safeEnv, EXEC_TIMEOUT_MS);
      return { ...runRes, errorType: classifyExecutionError(runRes.stderr, runRes.code, false) };
    }

    if (norm === 'java') {
      const classMatch = code.match(/public\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/);
      const className = classMatch ? classMatch[1] : 'Main';
      const srcFile = path.join(tmpDir, `${className}.java`);
      fs.writeFileSync(srcFile, code, 'utf8');
      const compRes = await spawnLimitedProcess('javac', [srcFile], '', safeEnv, EXEC_TIMEOUT_MS);
      if (compRes.code !== 0) {
        if (/ENOENT|not recognized/i.test(compRes.stderr)) {
          return { stdout: '', stderr: compRes.stderr, code: 1, errorType: null, unavailable: true };
        }
        return { stdout: '', stderr: compRes.stderr || 'Java compilation failed', code: compRes.code || 1, errorType: 'compile_error' };
      }
      const runRes = await spawnLimitedProcess('java', [`-Xmx${EXEC_MEMORY_MB}m`, '-cp', tmpDir, className], stdin, safeEnv, EXEC_TIMEOUT_MS);
      return { ...runRes, errorType: classifyExecutionError(runRes.stderr, runRes.code, false) };
    }

    return {
      stdout: '',
      stderr: `Unsupported language "${language}". Supported: Python, Java, C, C++, JavaScript.`,
      code: 1,
      errorType: 'runtime_error',
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

// ─── WANDBOX REMOTE COMPILER (C, C++, Java, Rust, Go) ────────────
const wandboxDynamicCache = new Map<string, string>();

async function resolveWandboxCompiler(langKey: string): Promise<string | null> {
  const staticMap: Record<string, string> = {
    'c++': 'gcc-head',
    'cpp': 'gcc-head',
    'c': 'gcc-head-c',
    'java': 'openjdk-jdk-22+36',
    'rust': 'rust-head',
    'go': 'go-head',
    'ruby': 'ruby-head',
  };
  if (wandboxDynamicCache.has(langKey)) return wandboxDynamicCache.get(langKey) || null;
  if (staticMap[langKey]) return staticMap[langKey];
  return null;
}

async function refreshWandboxJavaCompiler(): Promise<string | null> {
  try {
    const r = await fetch('https://wandbox.org/api/list.json', { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const list = (await r.json()) as Array<{ language?: string; name?: string }>;
    const javaItem = list.find((c) => c.language?.toLowerCase() === 'java' && c.name);
    if (javaItem?.name) {
      wandboxDynamicCache.set('java', javaItem.name);
      return javaItem.name;
    }
  } catch {}
  return null;
}

async function runWandbox(language: string, code: string, stdin = ''): Promise<ExecProgramResult | null> {
  const langKey = language.toLowerCase();
  let compiler = await resolveWandboxCompiler(langKey);
  if (!compiler) return null;

  const invoke = async (compName: string) => {
    const payloadCode =
      langKey === 'java'
        ? code.replace(/\bpublic\s+class\b/g, 'class')
        : code;
    return fetch('https://wandbox.org/api/compile.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(14000),
      body: JSON.stringify({
        compiler: compName,
        code: payloadCode,
        stdin,
      }),
    });
  };

  try {
    let res = await invoke(compiler);
    if (!res.ok && langKey === 'java') {
      const refreshed = await refreshWandboxJavaCompiler();
      if (refreshed && refreshed !== compiler) {
        compiler = refreshed;
        res = await invoke(compiler);
      }
    }
    if (res.ok) {
      const data = await res.json() as {
        status?: string | number;
        program_output?: string;
        program_error?: string;
        compiler_error?: string;
      };
      const stdout = data.program_output || '';
      const isCompile = Boolean(data.compiler_error && data.compiler_error.trim());
      const stderr = isCompile
        ? `[Compile Error]\n${data.compiler_error}`
        : (data.program_error ? `[Runtime Error]\n${data.program_error}` : '');
      const hasError = isCompile || (data.status !== undefined && data.status !== 0 && data.status !== '0') || Boolean(data.program_error);
      const exitNum = data.status !== undefined ? Number(data.status) : 0;
      const errorType = hasError ? classifyExecutionError(stderr, isNaN(exitNum) ? 1 : exitNum, isCompile) : null;
      return { stdout, stderr, hasError, errorType, timeoutMs: EXEC_TIMEOUT_MS, memoryLimitMb: EXEC_MEMORY_MB };
    }
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return {
        stdout: '',
        stderr: `Time Limit Exceeded (${EXEC_TIMEOUT_MS / 1000}s)`,
        hasError: true,
        errorType: 'timeout',
        timeoutMs: EXEC_TIMEOUT_MS,
        memoryLimitMb: EXEC_MEMORY_MB,
      };
    }
  }
  return null;
}

async function executeProgram(language: string, code: string, stdin = ''): Promise<ExecProgramResult> {
  const norm = language.toLowerCase();

  // Tier 1: Local execution for Python & JavaScript (with 8s timeout + 128MB heap/address limit)
  if (norm === 'python' || norm === 'python3' || norm === 'py' || norm === 'javascript' || norm === 'js' || norm === 'node') {
    const local = await runLocalCode(norm, code, stdin);
    const hasError = local.code !== 0 || !!local.stderr;
    return {
      stdout: local.stdout,
      stderr: local.stderr,
      hasError,
      errorType: hasError ? local.errorType : null,
      timeoutMs: EXEC_TIMEOUT_MS,
      memoryLimitMb: EXEC_MEMORY_MB,
    };
  }

  // Tier 2: Local native toolchain for C / C++ / Java when installed on Render/Linux host
  if (norm === 'c' || norm === 'c++' || norm === 'cpp' || norm === 'java') {
    const local = await runLocalCode(norm, code, stdin);
    if (!local.unavailable) {
      const hasError = local.code !== 0 || !!local.stderr;
      return {
        stdout: local.stdout,
        stderr: local.stderr,
        hasError,
        errorType: hasError ? local.errorType : null,
        timeoutMs: EXEC_TIMEOUT_MS,
        memoryLimitMb: EXEC_MEMORY_MB,
      };
    }
  }

  // Tier 3: Piston API (configured PISTON_URL/PISTON_API or public fallback)
  const rawPiston = process.env.PISTON_URL || process.env.PISTON_API || 'https://emkc.org/api/v2/piston';
  if (rawPiston) {
    const pistonUrl = rawPiston.endsWith('/execute') ? rawPiston : `${rawPiston.replace(/\/$/, '')}/execute`;
    try {
      const pistonRes = await fetch(pistonUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(EXEC_TIMEOUT_MS + 2000),
        body: JSON.stringify({
          language: norm === 'c++' ? 'cpp' : norm,
          version: '*',
          files: [{ content: code }],
          stdin,
          run_timeout: EXEC_TIMEOUT_MS,
          compile_timeout: 10000,
          run_memory_limit: EXEC_MEMORY_MB * 1024 * 1024,
        }),
      });

      if (pistonRes.ok) {
        const pistonData = await pistonRes.json() as {
          run?: { stdout?: string; stderr?: string; code?: number; signal?: string };
          compile?: { stderr?: string; code?: number };
        };
        if (pistonData.compile && ((pistonData.compile.code && pistonData.compile.code !== 0) || pistonData.compile.stderr)) {
          return {
            stdout: '',
            stderr: `[Compile Error]\n${pistonData.compile.stderr || 'Compilation failed'}`,
            hasError: true,
            errorType: 'compile_error',
            timeoutMs: EXEC_TIMEOUT_MS,
            memoryLimitMb: EXEC_MEMORY_MB,
          };
        }
        const stdout = pistonData.run?.stdout || '';
        const stderr = pistonData.run?.stderr || '';
        const runCode = pistonData.run?.code ?? 0;
        const hasError = runCode !== 0 || !!stderr;
        return {
          stdout,
          stderr: stderr ? `[Runtime Error]\n${stderr}` : '',
          hasError,
          errorType: hasError ? classifyExecutionError(stderr, runCode, false) : null,
          timeoutMs: EXEC_TIMEOUT_MS,
          memoryLimitMb: EXEC_MEMORY_MB,
        };
      }
    } catch {}
  }

  // Tier 4: Wandbox for C, C++, Java, Rust, Go
  const wandboxRes = await runWandbox(norm, code, stdin);
  if (wandboxRes) return wandboxRes;

  return {
    stdout: '',
    stderr: `Remote compiler unreachable for "${language}" and no local compiler binary (${norm === 'java' ? 'javac/java' : 'gcc/g++'}) found on host.`,
    hasError: true,
    errorType: 'compile_error',
    timeoutMs: EXEC_TIMEOUT_MS,
    memoryLimitMb: EXEC_MEMORY_MB,
  };
}

// ─── CODE EXECUTION — Multi-tier (Local + Wandbox + Piston) ─────
router.post('/execute', answerRateLimit, async (req: Request, res: Response) => {
  try {
    const bearerOnlyReq = { headers: req.headers, cookies: {} } as Request;
    const explicitStudentBearer = verifyOptionalStudent(bearerOnlyReq);
    const explicitAdminBearer = verifyOptionalAdmin(bearerOnlyReq);
    const adminUser = (explicitStudentBearer && !explicitAdminBearer) ? null : verifyOptionalAdmin(req);
    const studentUser = explicitStudentBearer || verifyOptionalStudent(req);
    const sessionToken = String(req.body?.session_token || req.headers['x-exam-session'] || '').trim();
    const reqExamCode = String(req.body?.examCode || '').toUpperCase().trim();

    let authorized = Boolean(adminUser || studentUser);
    if (!authorized && sessionToken) {
      let attemptQuery = supabase
        .from('exam_code_attempts')
        .select('id, status')
        .eq('session_token', sessionToken);
      if (reqExamCode) attemptQuery = attemptQuery.eq('exam_code', reqExamCode);
      const { data: activeAttempt } = await attemptQuery.limit(1).maybeSingle();
      if (activeAttempt && activeAttempt.status !== 'terminated_cheating' && activeAttempt.status !== 'terminated') {
        authorized = true;
      }
    }

    if (!authorized) {
      return res.status(401).json({ success: false, error: 'Authentication or active exam session required to execute code' });
    }

    const { language, code, testCases = [], stdin = '' } = req.body;

    if (typeof language !== 'string' || typeof code !== 'string' || !language.trim() || !code) {
      return res.status(400).json({ success: false, error: 'language and code are required' });
    }
    if (code.length > 50000) {
      return res.status(400).json({ success: false, error: 'Code exceeds maximum allowed length (50KB)' });
    }
    if (!Array.isArray(testCases) || testCases.length > 20) {
      return res.status(400).json({ success: false, error: 'testCases must be an array of at most 20 items' });
    }

    if (!testCases || testCases.length === 0) {
      const safeStdin = typeof stdin === 'string' ? stdin.slice(0, 1_000_000) : '';
      const result = await executeProgram(language, code, safeStdin);
      return res.json({
        success: true,
        output: result.stdout,
        stdout: result.stdout,
        stderr: result.stderr,
        hasError: result.hasError,
        error_type: result.errorType,
        timeout_ms: result.timeoutMs,
        memory_limit_mb: result.memoryLimitMb,
        verdict: result.hasError
          ? (result.errorType === 'compile_error'
              ? 'Compile Error'
              : result.errorType === 'timeout'
              ? 'Time Limit Exceeded'
              : result.errorType === 'memory_limit'
              ? 'Memory Limit Exceeded'
              : 'Runtime Error')
          : 'Accepted',
      });
    }

    // Parallel execution across all test cases with multi-layer cross-checks and timing
    const startExecTime = Date.now();
    const normalizeOutput = (val: string) => {
      return val
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '')
        .split('\n')
        .map(line => line.trimEnd())
        .join('\n')
        .trim();
    };

    const results = await Promise.all(
      testCases.map(async (tc: any, index: number) => {
        const input = (tc.input_text !== undefined ? tc.input_text : tc.input) || '';
        const rawExpected = String((tc.expected_output !== undefined ? tc.expected_output : tc.output) || '');
        const expected = normalizeOutput(rawExpected);
        
        const tcStart = Date.now();
        const runRes = await executeProgram(language, code, input);
        const durationMs = Date.now() - tcStart;

        const rawActual = runRes.stdout || '';
        const actual = normalizeOutput(rawActual);

        // Multi-layer cross-checks:
        // 1. Exact normalized string match
        let isPassed = !runRes.hasError && (actual === expected);

        // 2. Case-insensitive boolean comparison (e.g., 'True' vs 'true', 'False' vs 'false')
        if (!isPassed && !runRes.hasError) {
          if (actual.toLowerCase() === expected.toLowerCase() && (expected.toLowerCase() === 'true' || expected.toLowerCase() === 'false')) {
            isPassed = true;
          }
        }

        // 3. Floating-point numerical comparison if both represent numbers
        if (!isPassed && !runRes.hasError && actual.length > 0 && expected.length > 0) {
          const numActual = Number(actual);
          const numExpected = Number(expected);
          if (!isNaN(numActual) && !isNaN(numExpected) && Math.abs(numActual - numExpected) < 1e-5) {
            isPassed = true;
          }
        }

        // 4. Line-by-line whitespace-trimmed array comparison
        if (!isPassed && !runRes.hasError) {
          const actLines = actual.split('\n').map(l => l.trim()).filter(Boolean);
          const expLines = expected.split('\n').map(l => l.trim()).filter(Boolean);
          if (actLines.length > 0 && actLines.length === expLines.length) {
            if (actLines.every((l, idx) => l === expLines[idx])) {
              isPassed = true;
            }
          }
        }

        // 5. Array / List comparison (e.g., [1, 2, 3] vs [1,2,3] or comma-separated)
        if (!isPassed && !runRes.hasError) {
          try {
            const cleanAct = actual.replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
            const cleanExp = expected.replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
            if (cleanAct.length > 0 && cleanAct.length === cleanExp.length) {
              if (cleanAct.every((val, idx) => val === cleanExp[idx])) {
                isPassed = true;
              }
            }
          } catch {}
        }

        // 6. JSON object equality
        if (!isPassed && !runRes.hasError && ((actual.startsWith('{') && expected.startsWith('{')) || (actual.startsWith('[') && expected.startsWith('[')))) {
          try {
            if (JSON.stringify(JSON.parse(actual)) === JSON.stringify(JSON.parse(expected))) {
              isPassed = true;
            }
          } catch {}
        }

        // 7. Token-by-token whitespace-normalized comparison (handles arbitrary space/tab separation)
        if (!isPassed && !runRes.hasError) {
          const actTokens = actual.split(/\s+/).filter(Boolean);
          const expTokens = expected.split(/\s+/).filter(Boolean);
          if (actTokens.length > 0 && actTokens.length === expTokens.length) {
            if (actTokens.every((token, idx) => token === expTokens[idx])) {
              isPassed = true;
            }
          }
        }

        return {
          id: tc.id || index + 1,
          test_index: index + 1,
          passed: isPassed,
          input: tc.is_hidden ? '[hidden]' : input,
          expected: tc.is_hidden ? '[hidden]' : expected,
          actual: tc.is_hidden ? (isPassed ? '✓' : '✗') : actual,
          stderr: runRes.stderr,
          error_type: runRes.errorType,
          marks: isPassed ? (tc.marks || 1) : 0,
          duration_ms: durationMs,
        };
      })
    );

    const passed = results.filter(r => r.passed).length;
    const firstErrorType = results.find((r) => r.error_type)?.error_type || null;
    const firstStderr = results.find((r) => r.stderr)?.stderr || '';
    const fullOutput = results
      .map((r, i) => `Test ${i + 1}: ${r.passed ? '✓ PASS' : '✗ FAIL'}${r.stderr ? ` (${r.stderr.trim()})` : ''} [${r.duration_ms}ms]`)
      .join('\n') + '\n';

    const totalMarks = results.reduce((sum, r) => sum + (r.marks || 0), 0);
    const maxMarks = testCases.reduce((sum: number, tc: { marks?: number }) => sum + (tc.marks || 1), 0);
    const totalExecutionTimeMs = Date.now() - startExecTime;
    const overallVerdict =
      passed === testCases.length
        ? 'Accepted'
        : firstErrorType === 'compile_error'
        ? 'Compile Error'
        : firstErrorType === 'timeout'
        ? 'Time Limit Exceeded'
        : firstErrorType === 'memory_limit'
        ? 'Memory Limit Exceeded'
        : passed > 0
        ? 'Partial'
        : firstErrorType === 'runtime_error'
        ? 'Runtime Error'
        : 'Wrong Answer';

    return res.json({
      success: true,
      output: fullOutput,
      stderr: firstStderr,
      hasError: Boolean(firstErrorType),
      error_type: firstErrorType,
      timeout_ms: EXEC_TIMEOUT_MS,
      memory_limit_mb: EXEC_MEMORY_MB,
      results,
      passed,
      total: testCases.length,
      score: totalMarks,
      maxScore: maxMarks,
      execution_time_ms: totalExecutionTimeMs,
      verdict: overallVerdict,
    });

  } catch (err) {
    console.error('[Execute]', err);
    res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Execution failed' });
  }
});

// ─── AI QUESTION GENERATION ────────────────────────────────────
router.post(
  '/ai/generate-questions',
  adminAuth,
  requireRole('super_admin'),
  async (req: Request, res: Response) => {
  try {
    const { topic = 'Computer Science', count = 5, difficulty = 'medium', type = 'mixed' } = req.body;
    const reqCount = Math.min(Math.max(Number(count) || 5, 1), 20);

    const apiKey = process.env.OPENAI_API_KEY;

    if (apiKey && apiKey.startsWith('sk-')) {
      try {
        const systemPrompt = `You are a premier technical assessment author for university engineering and coding exams.
Generate ${reqCount} rigorous, high-quality questions on the topic "${topic}" with difficulty "${difficulty}".
Question mix type: "${type}" (if 'mixed': include both multiple-choice and practical coding problems with test cases; if 'mcq': only multiple-choice; if 'code': only coding challenges).

Return ONLY valid JSON matching this exact structure:
{
  "questions": [
    {
      "question_text": "string (clear technical question or problem description)",
      "question_type": "mcq" | "code",
      "options": ["Option A", "Option B", "Option C", "Option D"], // empty array [] if code
      "correct_answer": 0, // integer index 0-3 for mcq, 0 if code
      "difficulty": "${difficulty}",
      "topic": "${topic}",
      "marks": 10,
      "explanation": "concise technical explanation",
      "test_cases": [ // ONLY for question_type == 'code'
        { "id": "tc-1", "input_text": "sample input", "expected_output": "expected output", "marks": 5, "is_hidden": false },
        { "id": "tc-2", "input_text": "hidden edge case", "expected_output": "expected output", "marks": 5, "is_hidden": true }
      ]
    }
  ]
}`;

        const openaiRes = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: `Generate ${reqCount} questions on ${topic}` }],
            temperature: 0.7,
            response_format: { type: 'json_object' },
          }),
        });

        if (openaiRes.ok) {
          const openaiData = await openaiRes.json() as { choices?: Array<{ message?: { content?: string } }> };
          const raw = openaiData.choices?.[0]?.message?.content || '{}';
          const parsed = JSON.parse(raw);
          const qList = Array.isArray(parsed) ? parsed : (parsed.questions || []);
          if (qList.length > 0) {
            return res.json({ success: true, questions: qList.slice(0, reqCount), source: 'openai' });
          }
        }
      } catch (aiErr) {
        console.warn('[OpenAI Generation Fallback]', aiErr);
      }
    }

    // High-quality intelligent synthesizer fallback (domain tailored)
    const normalizedTopic = String(topic).toLowerCase();
    const synthQuestions = [];

    // Question 1 (MCQ: Core Principle)
    synthQuestions.push({
      question_text: `In modern ${topic}, which architectural pattern or principle is considered foundational for minimizing system coupling and maximizing testability?`,
      options: [
        'Dependency Inversion / Decoupled Interfaces',
        'Direct Global State Mutation',
        'Monolithic Shared Memory Pointers',
        'Tight Hardware Coupling',
      ],
      correct_answer: 0,
      difficulty,
      topic: `${topic} Core`,
      question_type: 'mcq',
      marks: 10,
      explanation: 'Decoupling components via dependency inversion allows components to be tested, scaled, and refactored independently.',
    });

    // Question 2 (Coding: Algorithmic Challenge)
    if (type !== 'mcq') {
      synthQuestions.push({
        question_text: `Given an integer N representing data points in ${topic}, write an algorithm to read N from stdin and output the sum of all prime numbers less than or equal to N.`,
        options: [],
        correct_answer: 0,
        difficulty,
        topic: `${topic} Algorithmics`,
        question_type: 'code',
        marks: 20,
        explanation: 'Compute sum of primes using Sieve of Eratosthenes or trial division up to sqrt(N).',
        test_cases: [
          { id: 'tc-1', input_text: '10', expected_output: '17', marks: 10, is_hidden: false },
          { id: 'tc-2', input_text: '20', expected_output: '77', marks: 5, is_hidden: false },
          { id: 'tc-3', input_text: '30', expected_output: '129', marks: 5, is_hidden: true },
        ],
      });
    }

    // Question 3 (MCQ: Time / Space Complexity)
    synthQuestions.push({
      question_text: `What is the worst-case asymptotic time complexity of searching and balancing in an AVL or Red-Black Tree during ${topic} pipeline operations?`,
      options: ['O(N²)', 'O(log N)', 'O(N log N)', 'O(1)'],
      correct_answer: 1,
      difficulty,
      topic: `${topic} Data Structures`,
      question_type: 'mcq',
      marks: 10,
      explanation: 'Self-balancing binary trees maintain height h <= 1.44 log2(N), guaranteeing logarithmic search and insertion.',
    });

    // Question 4 (Coding: Practical Data Processing)
    if (type !== 'mcq') {
      synthQuestions.push({
        question_text: `Write a program that reads a string of space-separated integers from stdin and prints the maximum consecutive difference between any two adjacent elements.`,
        options: [],
        correct_answer: 0,
        difficulty,
        topic: `${topic} Numerical Computing`,
        question_type: 'code',
        marks: 20,
        explanation: 'Parse array of integers and iterate calculating Math.abs(arr[i] - arr[i-1]).',
        test_cases: [
          { id: 'tc-1', input_text: '1 7 3 10 5', expected_output: '7', marks: 10, is_hidden: false },
          { id: 'tc-2', input_text: '10 20 30', expected_output: '10', marks: 5, is_hidden: false },
          { id: 'tc-3', input_text: '100 50 150 25', expected_output: '125', marks: 5, is_hidden: true },
        ],
      });
    }

    // Question 5 (MCQ: Concurrency / Safety)
    synthQuestions.push({
      question_text: `When processing high-throughput telemetry streams in ${topic}, which synchronization hazard occurs when two concurrent threads read and write shared memory without synchronization?`,
      options: ['Race Condition', 'Deadlock Inversion', 'Memory Leakage', 'Buffer Overrun'],
      correct_answer: 0,
      difficulty,
      topic: `${topic} Systems`,
      question_type: 'mcq',
      marks: 10,
      explanation: 'A race condition arises when state integrity depends on indeterminate thread execution timing.',
    });

    // Question 6 (MCQ: Distributed Systems / Protocol)
    synthQuestions.push({
      question_text: `Under the CAP Theorem in distributed ${topic} backends, what guarantee must be traded off to ensure Consistency and Partition Tolerance?`,
      options: ['Availability', 'Atomicity', 'Durability', 'Linearizability'],
      correct_answer: 0,
      difficulty,
      topic: `${topic} Distributed Systems`,
      question_type: 'mcq',
      marks: 10,
      explanation: 'In the presence of network partitions (P), a distributed system must sacrifice Availability (A) to guarantee strict Consistency (C).',
    });

    // Question 7 (Coding: String / Cryptography challenge)
    if (type !== 'mcq') {
      synthQuestions.push({
        question_text: `Write a program that takes a single word string from stdin and prints 'VALID' if all opening and closing parentheses/brackets in the string are properly balanced, else prints 'INVALID'.`,
        options: [],
        correct_answer: 0,
        difficulty,
        topic: `${topic} Parser Logic`,
        question_type: 'code',
        marks: 20,
        explanation: 'Use stack to push openers and pop matching closers.',
        test_cases: [
          { id: 'tc-1', input_text: '({[]})', expected_output: 'VALID', marks: 10, is_hidden: false },
          { id: 'tc-2', input_text: '([)]', expected_output: 'INVALID', marks: 5, is_hidden: false },
          { id: 'tc-3', input_text: '{[()()]}', expected_output: 'VALID', marks: 5, is_hidden: true },
        ],
      });
    }

    // Question 8 (MCQ: Optimization & Memory)
    synthQuestions.push({
      question_text: `In performance-critical ${topic} workloads, what is the primary benefit of L1/L2 cache locality and contiguous memory allocation?`,
      options: [
        'Dramatic reduction in CPU memory stall cycles and cache misses',
        'Automatic compilation into WebAssembly',
        'Zero garbage collection pause times regardless of language',
        'Automatic elimination of deadlock',
      ],
      correct_answer: 0,
      difficulty,
      topic: `${topic} Optimization`,
      question_type: 'mcq',
      marks: 10,
      explanation: 'Sequential cache-friendly data structures utilize cache lines efficiently, avoiding main memory fetch delays.',
    });

    const finalQuestions = synthQuestions.slice(0, reqCount);
    res.json({ success: true, questions: finalQuestions, source: 'synthesizer' });

  } catch (err) {
    console.error('[AI Generate]', err);
    res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'AI generation failed' });
  }
});

// ─── PROCTOR LOG ───────────────────────────────────────────────
router.post('/proctor/log', answerRateLimit, async (req: Request, res: Response) => {
  try {
    const { candidateId, examCode, eventType, metadata } = req.body;
    if (!candidateId || !examCode || !eventType) {
      return res.status(400).json({ success: false, error: 'candidateId, examCode, and eventType are required' });
    }

    const { error } = await supabase.from('proctor_logs').insert({
      candidate_id: String(candidateId).slice(0, 128),
      exam_id: String(examCode).toUpperCase().slice(0, 64),
      event_type: String(eventType).slice(0, 100),
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
    });

    if (error) console.warn('[ProctorLog]', error.message);

    res.json({ success: true });
  } catch (err) {
    console.warn('[ProctorLog]', err);
    res.json({ success: true, warning: 'Log failed but non-critical' });
  }
});

// ─── RETIRED CERTIFICATE VERIFICATION (Phase C4 Spec) ──────────
// Old public verification URLs must not 404 or crash. Serves status 200 with retirement explanation.
router.get('/certificate/verify/:token', (req: Request, res: Response) => {
  const accepts = req.headers['accept'] || '';
  const isHtml = accepts.includes('text/html') && !accepts.includes('application/json');

  if (isHtml) {
    return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>LogicWhile LiRE — Certificate Verification Retired</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #050814; color: #F0F4FC; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; box-sizing: border-box; }
    .card { max-width: 520px; width: 100%; padding: 40px; background: #0C1222; border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; text-align: center; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
    .badge { display: inline-block; padding: 4px 14px; border-radius: 999px; background: rgba(239,68,68,0.15); border: 1px solid rgba(239,68,68,0.3); color: #EF4444; font-size: 12px; font-weight: 700; margin-bottom: 20px; letter-spacing: 0.04em; }
    h1 { font-size: 24px; font-weight: 800; margin: 0 0 14px; color: #F0F4FC; }
    p { font-size: 15px; color: #94A3B8; line-height: 1.6; margin: 0 0 28px; }
    a { display: inline-block; padding: 12px 28px; background: #2B7FFF; color: #FFFFFF; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px; transition: background 0.2s; }
    a:hover { background: #1B5FB5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">SERVICE RETIRED</div>
    <h1>Certificate verification has been retired.</h1>
    <p>The digital certificate verification service on LogicWhile LiRE has been permanently discontinued. If your printed credential or QR code directed you here, please contact your institution administrator directly.</p>
    <a href="/">← Return to Home</a>
  </div>
</body>
</html>`);
  }

  return res.status(200).json({
    success: true,
    retired: true,
    valid: false,
    message: 'Certificate verification has been retired.',
    home_url: '/',
  });
});


// ─── LEADERBOARD (real-time) ───────────────────────────────────
router.get('/leaderboard/:examCode', async (req: Request, res: Response) => {
  try {
    const examCode = String(req.params.examCode || '').toUpperCase().trim();
    const staffUser = verifyOptionalAdmin(req);
    const role = String(staffUser?.role || '').toLowerCase();
    if (!staffUser) { return res.status(401).json({ success: false, published: false, is_leaderboard_public: false, error: 'Authentication required. Only Admin and Inspector logins can access the leaderboard.', code: 'LEADERBOARD_ADMIN_INSPECTOR_ONLY' }); }
    if (!['super_admin', 'admin', 'inspector'].includes(role)) { return res.status(403).json({ success: false, published: false, is_leaderboard_public: false, error: 'Access denied. Leaderboard is visible exclusively to Admin and Inspector logins.', code: 'LEADERBOARD_FORBIDDEN' }); }
    const isGlobalStaff = true;

    const [{ data: ecMeta }, { data: exMeta }] = await Promise.all([
      supabase.from('exam_codes').select('is_leaderboard_public, college_id').eq('exam_code', examCode).maybeSingle(),
      supabase.from('exams').select('is_leaderboard_public, college_id').eq('exam_code', examCode).maybeSingle(),
    ]);
    const meta = ecMeta || exMeta;
    const examCollegeId = (ecMeta as any)?.college_id ?? (exMeta as any)?.college_id ?? null;
    const isOwnCollegeAdmin = false;
    const isStaff = isGlobalStaff || isOwnCollegeAdmin;
    const isPublished = Boolean(meta && meta.is_leaderboard_public === true);

    // Strictly hide unpublished/unknown leaderboards from non-staff callers
    if (!isStaff && !isPublished) {
      return res.status(403).json({
        success: false,
        published: false,
        is_leaderboard_public: false,
        error: 'Leaderboard is not published yet. Rankings are visible once Admin or Inspector publishes it.',
      });
    }

    const maskHallTicket = (raw: unknown): string => {
      const s = String(raw || '').trim();
      if (s.length <= 4) return '****';
      return `${s.slice(0, 3)}${'*'.repeat(Math.max(2, s.length - 5))}${s.slice(-2)}`;
    };

    const { data: lbData } = await supabase
      .from('leaderboard')
      .select('rank, score, department, candidates(hall_ticket, name)')
      .eq('exam_id', examCode)
      .order('rank', { ascending: true })
      .limit(50);

    if (lbData && lbData.length > 0) {
      const rows = lbData.map((row: Record<string, unknown>) => {
        const candidate = row.candidates as Record<string, string> | null;
        const fullHt = candidate?.hall_ticket || '';
        if (!isStaff) {
          const maskedHt = maskHallTicket(fullHt);
          return {
            rank: row.rank as number,
            score: row.score as number,
            hall_ticket: maskedHt,
            name: candidate?.name || maskedHt,
          };
        }
        return {
          rank: row.rank as number,
          score: row.score as number,
          department: row.department as string,
          hall_ticket: fullHt,
          name: candidate?.name || '',
        };
      });
      return res.json({ success: true, published: isPublished, is_leaderboard_public: isPublished, data: rows, leaderboard: rows });
    }

    // Fallback: compute from legitimate completed attempts using canonical score DESC, time_taken_seconds ASC
    const { data: attempts } = await supabase
      .from('exam_code_attempts')
      .select('hall_ticket_no, student_name, score, max_score, time_taken_seconds, status')
      .eq('exam_code', examCode)
      .in('status', ['completed', 'submitted'])
      .order('score', { ascending: false })
      .order('time_taken_seconds', { ascending: true })
      .limit(50);

    const rows = (attempts || []).map((a: Record<string, unknown>, i: number) => {
      const fullHt = (a.hall_ticket_no || a.student_name || '') as string;
      if (!isStaff) {
        const maskedHt = maskHallTicket(fullHt);
        return {
          rank: i + 1,
          hall_ticket: maskedHt,
          name: (a.student_name || maskedHt) as string,
          score: Number(a.score || 0),
          max_score: Number(a.max_score || 0),
        };
      }
      return {
        rank: i + 1,
        hall_ticket: fullHt,
        name: (a.student_name || a.hall_ticket_no || '') as string,
        score: Number(a.score || 0),
        max_score: Number(a.max_score || 0),
        time_taken_seconds: Number(a.time_taken_seconds || 0),
      };
    });

    res.json({ success: true, published: isPublished, is_leaderboard_public: isPublished, data: rows, leaderboard: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Leaderboard fetch failed' });
  }
});

// ─── APPLICATION & INSPECTOR LIVE LEADERBOARD (ADMIN & INSPECTOR ONLY) ───
router.get('/live-leaderboard', async (req: Request, res: Response) => {
  try {
    const staffUser = verifyOptionalAdmin(req);
    const allowedRoles = new Set(['super_admin', 'admin', 'inspector']);
    if (!staffUser) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Only Administrators and Inspectors can access the Application Leaderboard.',
        code: 'LEADERBOARD_ADMIN_INSPECTOR_ONLY',
      });
    }
    if (!allowedRoles.has(String(staffUser.role || '').toLowerCase())) {
      return res.status(403).json({
        success: false,
        error: 'Access denied. Only Administrators and Inspectors can access the Application Leaderboard.',
        code: 'LEADERBOARD_FORBIDDEN',
      });
    }

    const isStaff = true;
    const requestedCode = String(req.query.examCode || '').toUpperCase().trim();

    let examQuery = supabase
      .from('exam_codes')
      .select('id, exam_code, exam_name, branch, passout_year, section_id, section_ids, total_marks, duration_minutes, is_active, is_launched, is_leaderboard_public, is_archived, college_id, started_at, created_at')
      .order('is_launched', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(40);

    const { data: rawExams, error: exErr } = await examQuery;
    if (exErr) {
      return res.status(500).json({ success: false, error: exErr.message });
    }

    const { data: collegesData } = await supabase
      .from('colleges')
      .select('id, college_name, college_code');
    const collegeById = new Map<string, { college_name: string; college_code: string }>(
      (collegesData || []).map((c: any) => [
        String(c.id),
        { college_name: String(c.college_name || ''), college_code: String(c.college_code || '') },
      ])
    );

    const filteredExams = (rawExams || []).filter((e: any) => {
      if (e.is_archived === true) return false;
      if (
        staffUser.college_id &&
        staffUser.role !== 'super_admin' &&
        staffUser.role !== 'admin' &&
        e.college_id &&
        String(e.college_id) !== String(staffUser.college_id)
      ) {
        return false;
      }
      return true;
    });

    const examOptions = filteredExams.slice(0, 25).map((e: any) => {
      const colInfo = e.college_id ? collegeById.get(String(e.college_id)) : undefined;
      return {
        exam_code: String(e.exam_code),
        exam_name: String(e.exam_name || e.exam_code),
        college_id: e.college_id ? String(e.college_id) : '',
        college_name: colInfo?.college_name || '',
        branch: e.branch || '',
        sections: Array.isArray(e.section_ids) ? e.section_ids : e.section_id ? [e.section_id] : [],
        passout_year: e.passout_year || null,
        total_marks: Number(e.total_marks || 0),
        duration_minutes: Number(e.duration_minutes || 60),
        is_launched: Boolean(e.is_launched),
        is_leaderboard_public: e.is_leaderboard_public !== false,
      };
    });

    const selectedExam =
      (requestedCode && requestedCode !== 'ALL' ? examOptions.find((e) => e.exam_code === requestedCode) : null) ||
      (requestedCode === 'ALL' ? null : examOptions[0] || null);

    let attemptsQuery = supabase
      .from('exam_code_attempts')
      .select('id, exam_code, hall_ticket_no, student_name, score, max_score, correct_count, wrong_count, time_taken_seconds, answers, status, updated_at')
      .in('status', ['completed', 'submitted', 'in_progress'])
      .order('score', { ascending: false })
      .order('time_taken_seconds', { ascending: true })
      .limit(250);

    if (selectedExam) {
      attemptsQuery = attemptsQuery.eq('exam_code', selectedExam.exam_code);
    } else if (requestedCode === 'ALL' && examOptions.length > 0) {
      attemptsQuery = attemptsQuery.in('exam_code', examOptions.map((e) => e.exam_code));
    }

    let entries: any[] = [];
    if (selectedExam || requestedCode === 'ALL') {
      const { data: attempts, error: attErr } = await attemptsQuery;
      if (attErr) {
        console.warn('[live-leaderboard] attempts query warning:', attErr.message);
      }

      const hts = Array.from(
        new Set((attempts || []).map((a: any) => String(a.hall_ticket_no || '').trim().toUpperCase()).filter(Boolean))
      );
      const stuMap = new Map<string, any>();
      for (let i = 0; i < hts.length; i += 100) {
        const chunk = hts.slice(i, i + 100);
        const { data: stuRows } = await supabase
          .from('students')
          .select('roll_number, hall_ticket, name, college_id, college_name, branch_code, section, batch, year_of_passing')
          .in('roll_number', chunk);
        for (const s of stuRows || []) {
          if (s.roll_number) stuMap.set(String(s.roll_number).toUpperCase(), s);
          if (s.hall_ticket) stuMap.set(String(s.hall_ticket).toUpperCase(), s);
        }
      }

      const examMetaMap = new Map(examOptions.map((ex) => [ex.exam_code, ex]));
      const totalMaxFallback = Number(selectedExam?.total_marks || 0);
      entries = (attempts || []).map((a: any, idx: number) => {
        const ht = String(a.hall_ticket_no || '').toUpperCase();
        const stu = stuMap.get(ht);
        const exMeta = examMetaMap.get(String(a.exam_code || '').toUpperCase());
        const resolvedColId = String(stu?.college_id || exMeta?.college_id || '');
        const resolvedColName =
          stu?.college_name ||
          (resolvedColId ? collegeById.get(resolvedColId)?.college_name : '') ||
          exMeta?.college_name ||
          'Unassigned College';
        const sc = Number(a.score || 0);
        const maxSc = Number(a.max_score || exMeta?.total_marks || totalMaxFallback || 0);
        const computedPct = maxSc > 0 ? Math.min(100, Math.round((sc / maxSc) * 100)) : 0;
        const ansCount =
          a.answers && typeof a.answers === 'object'
            ? Object.keys(a.answers).length
            : 0;
        return {
          rank: idx + 1,
          attempt_id: a.id,
          exam_code: String(a.exam_code || selectedExam?.exam_code || ''),
          exam_name: exMeta?.exam_name || String(a.exam_code || ''),
          hall_ticket: ht,
          name: String(a.student_name || stu?.name || a.hall_ticket_no || 'Candidate'),
          college_id: resolvedColId,
          college_name: resolvedColName,
          branch: String(stu?.branch_code || exMeta?.branch || 'CSE').toUpperCase(),
          section: String(stu?.section || 'A').toUpperCase(),
          batch: String(stu?.batch || ''),
          passout_year: stu?.year_of_passing || exMeta?.passout_year || null,
          score: sc,
          max_score: maxSc,
          percentage: computedPct,
          correct_count: Number(a.correct_count || 0),
          wrong_count: Number(a.wrong_count || 0),
          time_taken_seconds: Number(a.time_taken_seconds || 0),
          answered_count: ansCount,
          status: String(a.status || 'completed'),
        };
      });
    }

    let openIssues: any[] = [];
    if (isStaff) {
      try {
        let issQuery = supabase
          .from('proctor_logs')
          .select('id, exam_id, candidate_id, event_type, metadata, created_at')
          .ilike('event_type', 'STUDENT_ISSUE_%')
          .order('created_at', { ascending: false })
          .limit(12);
        if (selectedExam) {
          issQuery = issQuery.eq('exam_id', selectedExam.exam_code);
        }
        const { data: issRows } = await issQuery;
        if (Array.isArray(issRows)) {
          openIssues = issRows.map((r: any) => {
            const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, any>;
            return {
              id: String(r.id),
              exam_code: r.exam_id,
              hall_ticket: r.candidate_id,
              student_name: meta.student_name || r.candidate_id,
              issue_type: meta.issue_type || r.event_type,
              severity: meta.severity || 'warning',
              status: meta.status === 'resolved' ? 'resolved' : 'open',
              details: meta.message || 'Student reported an issue',
              created_at: r.created_at,
            };
          });
        }
      } catch {
        openIssues = [];
      }
    }

    res.json({
      success: true,
      is_staff: isStaff,
      staff_role: staffUser?.role || null,
      exams: examOptions,
      selected_exam: selectedExam,
      leaderboard: entries,
      open_issues: openIssues,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch live leaderboard' });
  }
});

// ─── EXAM VERIFY (GET) for EnterExamPage ──────────────────────
router.get('/exam-code/:code/verify', (req: Request, res: Response) => {
  req.body = {
    examCode: req.params.code,
    hallTicket: req.query.hallTicket || req.body?.hallTicket,
  };
  return verifyExamEntry(req, res);
});

// ─── EXAM START (GET questions) ────────────────────────────────
router.get('/exam-code/:code/start', async (req: Request, res: Response) => {
  try {
    const code = String(req.params.code).toUpperCase();
    const hallTicket = String(req.query.hallTicket || 'GUEST').toUpperCase();

    let { data: exam } = await supabase
      .from('exam_codes')
      .select('*')
      .eq('exam_code', code)
      .maybeSingle();

    if (!exam) {
      return res.status(404).json({ success: false, error: 'Exam not found or unavailable', code: 'EXAM_NOT_FOUND' });
    }

    // Enforce student targeting (returns 404 so untargeted students cannot tell exam exists)
    const isEligible = await validateStudentEligibility(exam, hallTicket);
    if (!isEligible) {
      return res.status(404).json({ success: false, error: 'Exam not found or unavailable for your section', code: 'EXAM_NOT_FOUND' });
    }

    // Enforce student email verification (respecting college-level auto-verify / zero-disturbance toggle)
    const safeHallTicket = sanitizePostgrestValue(hallTicket);
    const { data: studentRecord } = await supabase
      .from('students')
      .select('id, email, is_verified, college_id')
      .or(`hall_ticket.eq.${safeHallTicket},roll_number.eq.${safeHallTicket}`)
      .maybeSingle();

    if (studentRecord && studentRecord.is_verified === false) {
      const colOpts = await getCollegeAccessOptions(studentRecord.college_id);
      if (colOpts.direct_login_enabled && (colOpts.auto_verify_on_login || colOpts.skip_email_otp_gate)) {
        try {
          await supabase
            .from('students')
            .update({ is_verified: true, updated_at: new Date().toISOString() })
            .eq('id', studentRecord.id);
        } catch {
          // non-blocking
        }
      } else {
        return res.status(403).json({
          success: false,
          error: 'Your email address is not verified. Please verify your email before starting this examination.',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }
    }

    // Enforce inspector start (Item 3)
    const isDemoExam = code.includes('DEMO') || code === 'CS2026';
    if (!isDemoExam && !exam.started_at) {
      const { getExamStartedState } = await import('../services/socketService');
      const startedState = getExamStartedState(code);
      if (!startedState) {
        return res.status(403).json({
          success: false,
          error: 'The inspector has not started this examination yet. Please wait in the waiting lobby.',
          code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
          waiting_list: true,
          exam_name: exam.exam_name || exam.name || code,
          duration_minutes: exam.duration_minutes || 60,
          total_questions: exam.total_questions || 0,
        });
      }
    }

    // Try questions table, then questions_ec table
    let { data: questions } = await supabase
      .from('questions')
      .select('*')
      .eq('exam_code', code)
      .order('created_at');

    if (!questions || questions.length === 0) {
      const { data: ecQuestions } = await supabase
        .from('questions_ec')
        .select('*')
        .eq('exam_code', code);
      questions = ecQuestions;
    }

    // Default rich questions set with MCQ + Coding Challenge if none found
    if (!questions || questions.length === 0) {
      questions = [
        {
          id: `q-${code}-1`,
          exam_code: code,
          question_text: 'What is the time complexity of searching in a balanced Binary Search Tree with N nodes?',
          options: ['O(N)', 'O(log N)', 'O(N log N)', 'O(1)'],
          correct_answer: 1,
          question_type: 'mcq',
          marks: 2,
          difficulty: 'Easy',
          topic: 'Data Structures',
        },
        {
          id: `q-${code}-2`,
          exam_code: code,
          question_text: 'Which ACID property guarantees that once a transaction has committed, it will remain committed even in the event of a system crash?',
          options: ['Atomicity', 'Consistency', 'Isolation', 'Durability'],
          correct_answer: 3,
          question_type: 'mcq',
          marks: 2,
          difficulty: 'Medium',
          topic: 'Database Systems',
        },
        {
          id: `q-${code}-3`,
          exam_code: code,
          question_text: 'In TCP/IP networking, what is the purpose of the SYN-ACK packet in the three-way handshake?',
          options: [
            'Acknowledge client SYN and initiate server sequence connection',
            'Terminate an existing TCP connection gracefully',
            'Reset an erroneous packet window size',
            'Route packet through dynamic NAT gateway',
          ],
          correct_answer: 0,
          question_type: 'mcq',
          marks: 2,
          difficulty: 'Medium',
          topic: 'Computer Networks',
        },
        {
          id: `q-${code}-4`,
          exam_code: code,
          question_text: `⚡ CODING CHALLENGE: Two Sum\n\nGiven an integer N, followed by N space-separated integers on the second line, and a target integer T on the third line, determine if any two distinct integers sum up to T.\n\nPrint "True" if such a pair exists, otherwise print "False".`,
          options: [],
          correct_answer: 0,
          question_type: 'code',
          marks: 10,
          difficulty: 'Medium',
          topic: 'Algorithms (Hash Table / Two Pointers)',
          test_cases: [
            { id: 'tc-1', input_text: "5\n2 7 11 15 20\n9", expected_output: "True", marks: 3, is_hidden: false },
            { id: 'tc-2', input_text: "4\n1 2 3 9\n8", expected_output: "False", marks: 3, is_hidden: false },
            { id: 'tc-3', input_text: "6\n-3 4 3 90 2 1\n0", expected_output: "True", marks: 4, is_hidden: true },
          ],
        },
        {
          id: `q-${code}-5`,
          exam_code: code,
          question_text: `⚡ CODING CHALLENGE: Palindrome String\n\nRead a single string from standard input and print "True" if the string is a palindrome (reads the same backwards and forwards, case-sensitive), or "False" otherwise.`,
          options: [],
          correct_answer: 0,
          question_type: 'code',
          marks: 10,
          difficulty: 'Easy',
          topic: 'Algorithms (Strings)',
          test_cases: [
            { id: 'tc-p1', input_text: "racecar", expected_output: "True", marks: 3, is_hidden: false },
            { id: 'tc-p2', input_text: "logicwhilelire", expected_output: "False", marks: 3, is_hidden: false },
            { id: 'tc-p3', input_text: "deified", expected_output: "True", marks: 4, is_hidden: true },
          ],
        },
      ];
    }

    const studentIdentifier = `${hallTicket}_${code}`;
    const shouldShuffleQuestions = (exam as any)?.shuffle_questions !== false && (exam as any)?.is_randomized !== false;
    const shouldShuffleOptions = (exam as any)?.shuffle_options !== false;
    const shuffledQuestions = shuffleQuestionsWithinSections(
      questions,
      (exam as any)?.section_meta,
      `${studentIdentifier}_qorder`,
      undefined,
      shouldShuffleQuestions,
    );

    const formattedQuestions = shuffledQuestions.map((q: any) => {
      const studentSeed = `${studentIdentifier}_${q.id}`;
      const rawOpts = q.options && q.options.length > 0
        ? q.options.map((t: string, idx: number) => ({ key: ['A', 'B', 'C', 'D'][idx] || String(idx), text: t }))
        : [
            { key: 'A', text: q.option_a },
            { key: 'B', text: q.option_b },
            { key: 'C', text: q.option_c },
            { key: 'D', text: q.option_d },
          ].filter((o) => o.text !== undefined && o.text !== null && String(o.text).trim().length > 0);

      const shuffledOpts = shouldShuffleOptions
        ? shuffleOptionsWithPinning(rawOpts, q.pinned_options, studentSeed)
        : rawOpts;

      return {
        id: q.id,
        text: q.question_text || q.question || 'Question',
        question: q.question_text || q.question || 'Question',
        options: shuffledOpts.map((o: any) => o.text),
        type: q.question_type || (q.type ? q.type : 'mcq'),
        marks: q.marks || 1,
        penalty: Number(q.penalty ?? q.negative_marks ?? 0),
        difficulty: q.difficulty || 'Medium',
        topic: q.topic || 'Computer Science',
        section: q.section || 'General',
        test_cases: q.test_cases || [],
      };
    });

    // Record or update attempt in exam_code_attempts using schema constraint uq_hall_ticket_exam_code (hall_ticket_no, exam_code)
    const nowIso = new Date().toISOString();
    const { error: attUpsertErr } = await supabase
      .from('exam_code_attempts')
      .upsert(
        {
          exam_code: code,
          hall_ticket_no: hallTicket,
          hall_ticket: hallTicket,
          student_name: hallTicket,
          start_time: nowIso,
          status: 'in_progress',
        },
        { onConflict: 'hall_ticket_no,exam_code' }
      );

    if (attUpsertErr) {
      console.error('[ExamStart] Failed to upsert exam_code_attempts:', attUpsertErr.message);
      res.status(500).json({ success: false, error: 'Failed to initialize exam attempt record.' });
      return;
    }

    const { getAuthoritativeExamClock } = await import('../services/socketService');
    const serverClock = getAuthoritativeExamClock(
      code,
      Math.max(60, Number(exam.duration_minutes || 60) * 60),
      exam.started_at ? new Date(exam.started_at).getTime() : null
    );

    res.json({
      success: true,
      sessionId: `sess_${code}_${hallTicket}_${Date.now()}`,
      exam,
      questions: formattedQuestions,
      candidateId: hallTicket,
      server_clock: serverClock,
      remaining_seconds: serverClock.remaining_seconds,
      adjusted_end_time_ms: serverClock.adjusted_end_time_ms,
      paused: serverClock.paused,
      stopped: serverClock.stopped,
    });
  } catch (err) {
    console.error('[ExamStart]', err);
    res.status(500).json({ success: false, error: 'Failed to start exam' });
  }
});

// ─── SCREEN SHARE THUMBNAIL (POST) ───────────────────────────
router.post('/exam-code/:code/screen-thumbnail', async (req: Request, res: Response) => {
  try {
    const code = (req.params.code || req.body.examCode || '').toUpperCase();
    const candidateId = req.body.candidateId || req.body.hallTicket;
    const thumbnail = req.body.thumbnail || req.body.screen_thumb;
    const timestamp = req.body.timestamp || new Date().toISOString();

    if (!candidateId || !thumbnail) {
      res.status(400).json({ success: false, error: 'candidateId and thumbnail required' });
      return;
    }

    const safeCandId = sanitizePostgrestValue(candidateId);
    if (!safeCandId || !code) {
      res.status(400).json({ success: false, error: 'Valid examCode and candidateId required' });
      return;
    }

    await supabase
      .from('exam_code_attempts')
      .update({
        latest_screen_thumb: String(thumbnail).slice(0, 50000),
        screen_thumb_updated_at: timestamp,
      })
      .eq('exam_code', code)
      .or(`hall_ticket.eq.${safeCandId},hall_ticket_no.eq.${safeCandId}`);

    res.json({ success: true, timestamp });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to save screen thumbnail' });
  }
});

// ─── RESULT (GET) ─────────────────────────────────────────────
router.get('/exam-code/:code/result', async (req: Request, res: Response) => {
  try {
    const code = String(req.params.code || '').toUpperCase().trim();
    const htRaw = sanitizePostgrestValue(req.query.hallTicket || req.query.hall_ticket || '').toUpperCase();
    const reqSessionToken = String(req.query.session_token || req.headers['x-exam-session'] || '').trim();
    const bearerOnlyReq = { headers: req.headers, cookies: {} } as Request;
    const explicitStudentBearer = verifyOptionalStudent(bearerOnlyReq);
    const explicitAdminBearer = verifyOptionalAdmin(bearerOnlyReq);
    const adminUser = (explicitStudentBearer && !explicitAdminBearer) ? null : verifyOptionalAdmin(req);
    const studentUser = explicitStudentBearer || verifyOptionalStudent(req);

    if (!htRaw) {
      return res.status(400).json({ success: false, error: 'hallTicket is required' });
    }

    if (!adminUser && !studentUser && !reqSessionToken) {
      return res.status(401).json({ success: false, error: 'Authentication or active exam session required to view result' });
    }

    if (!adminUser && studentUser) {
      const studentHt = String(studentUser.hallTicket || '').toUpperCase().trim();
      if (studentHt && studentHt !== htRaw) {
        return res.status(403).json({ success: false, error: 'You may only access your own assessment result' });
      }
    }

    const { data: attempt } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('exam_code', code)
      .or(`hall_ticket_no.ilike.${htRaw},hall_ticket.ilike.${htRaw}`)
      .order('end_time', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (attempt && !adminUser && !studentUser) {
      if (!attempt.session_token || !timingSafeStringEqual(reqSessionToken, String(attempt.session_token))) {
        return res.status(403).json({ success: false, error: 'Invalid session token for this assessment result' });
      }
    }

    if (!attempt) {
      return res.status(404).json({
        success: false,
        error: 'No completed assessment attempt found.',
      });
    }

    // Load full question set (including correct_answer/options/parent paper) via cached resolver
    let qList: any[] = [];
    try {
      qList = await getQuestionsForExamCached(String(code).toUpperCase());
    } catch {
      const { data: fallbackQs } = await supabase
        .from('questions_ec')
        .select('id, question, question_text, starter_code, diagram_url, image_url, tags, explanation, marks, topic, section, option_a, option_b, option_c, option_d, correct_answer, question_type')
        .eq('exam_code', String(code).toUpperCase());
      qList = fallbackQs || [];
    }

    const codeAns = attempt.code_answers || {};
    const storedCorrect = Number(attempt.correct_answers ?? attempt.correct_count ?? 0);
    const storedWrong = Number(attempt.wrong_answers ?? attempt.wrong_count ?? 0);
    const canRecomputeOnRead = hasResolvableOptionOrdersForReadRecompute(attempt);

    const recomputed = canRecomputeOnRead
      ? await recomputeAttemptCountsFromSavedAnswers(
          { ...attempt, exam_code: String(code).toUpperCase() },
          qList
        )
      : (() => {
          const codingQs: Array<{ id: string; title: string; marks: number; submitted: boolean }> = [];
          let mcqMax = 0;
          let maxSum = 0;
          for (const q of qList || []) {
            const qt = String(q.question_type || q.type || '').toLowerCase();
            const isEssayQ = qt === 'essay' || qt === 'writing' || qt === 'subjective' || qt === 'descriptive';
            const isCodingQ =
              !isEssayQ &&
              (qt === 'code' ||
                qt === 'coding' ||
                (!q.option_a &&
                  !q.option_b &&
                  (String(q.topic || '').toLowerCase().includes('algorithm') || String(q.topic || '').toLowerCase().includes('code'))));
            const qMarks = isEssayQ ? 0 : Number(q.marks || 1);
            maxSum += qMarks;
            if (isCodingQ || isEssayQ) {
              const ca = codeAns[q.id] !== undefined ? codeAns[q.id] : attempt.answers?.[q.id];
              codingQs.push({
                id: q.id,
                title: q.question || q.question_text || (isEssayQ ? 'Essay Writing' : 'Coding Challenge'),
                marks: qMarks,
                submitted: typeof ca === 'string' && ca.trim().length > 0,
              });
            } else {
              mcqMax += qMarks;
            }
          }
          return {
            score: Number(attempt.score ?? 0),
            maxScore: maxSum,
            correctCount: storedCorrect,
            wrongCount: storedWrong,
            unansweredCount: Number(attempt.unanswered_count ?? attempt.unanswered ?? 0),
            mcqMaxScore: mcqMax,
            codingQuestions: codingQs,
            topicBreakdown: (attempt.topic_breakdown && typeof attempt.topic_breakdown === 'object') ? attempt.topic_breakdown : {},
            savedAnswerCount: 0,
          };
        })();

    const storedScore = Number(attempt.score || 0);
    const hasAdminOverride = attempt.score_override !== null && attempt.score_override !== undefined;
    const needsRecompute = canRecomputeOnRead && (
      (storedCorrect === 0 && storedWrong === 0 && recomputed.savedAnswerCount > 0) ||
      (!hasAdminOverride && storedScore === 0 && recomputed.score > 0) ||
      (attempt.correct_count === undefined && attempt.correct_answers === undefined)
    );

    const correctCnt = needsRecompute ? recomputed.correctCount : storedCorrect;
    const wrongCnt = needsRecompute ? recomputed.wrongCount : storedWrong;
    const codingQList = recomputed.codingQuestions;
    const mcqMaxMarks = recomputed.mcqMaxScore;
    const hasCoding = codingQList.length > 0;
    const mcqScore = needsRecompute && storedScore === 0 && recomputed.score > 0 ? recomputed.score : storedScore;
    const totalMax = Number(attempt.total_marks || attempt.max_score || recomputed.maxScore || mcqMaxMarks || 0);
    const mcqPercentage = mcqMaxMarks > 0 ? Math.round((mcqScore / mcqMaxMarks) * 100) : (totalMax > 0 ? Math.round((mcqScore / totalMax) * 100) : 0);
    const overallPct = needsRecompute && totalMax > 0
      ? Math.round((mcqScore / totalMax) * 100)
      : (attempt.percentage !== undefined && attempt.percentage !== null
        ? Number(attempt.percentage)
        : (totalMax > 0 ? Math.round((mcqScore / totalMax) * 100) : 0));

    if (needsRecompute && (recomputed.correctCount > 0 || recomputed.wrongCount > 0 || recomputed.score > 0)) {
      supabase
        .from('exam_code_attempts')
        .update({
          score: mcqScore,
          max_score: totalMax,
          correct_count: correctCnt,
          wrong_count: wrongCnt,
          topic_breakdown: recomputed.topicBreakdown,
        })
        .eq('id', attempt.id)
        .then(() => {});
    }

    const isTerminated = attempt.status === 'terminated_cheating' || attempt.status === 'terminated' || attempt.status === 'Terminated - violation' || attempt.status === 'terminated_violation';
    const isFinishedAttempt = isTerminated || ['completed', 'submitted', 'auto_submitted_expired', 'auto_submitted_violation'].includes(String(attempt.status || '').toLowerCase());
    const realViolations = Number(attempt.violation_count || 0);
    const tbUnanswered = (attempt.topic_breakdown as any)?.__counts?.unanswered;
    const unansweredCnt = needsRecompute
      ? recomputed.unansweredCount
      : (attempt.unanswered_count !== undefined && attempt.unanswered_count !== null
        ? Number(attempt.unanswered_count)
        : (tbUnanswered !== undefined && tbUnanswered !== null
          ? Number(tbUnanswered)
          : (attempt.unanswered !== undefined && attempt.unanswered !== null
            ? Number(attempt.unanswered)
            : Math.max(0, (qList || []).length - correctCnt - wrongCnt - codingQList.filter((c) => c.submitted).length))));

    const sectionTimes: Record<string, { elapsed_seconds: number; allocated_seconds: number; status: string; order: number }> = {};
    const timerSections = (attempt.section_timers as any)?.sections || (attempt.topic_breakdown as any)?.__section_timers?.sections;
    if (timerSections && typeof timerSections === 'object') {
      const orderedSecEntries = Object.entries(timerSections).sort(([nameA, a]: [string, any], [nameB, b]: [string, any]) => {
        const oa = Number.isFinite(Number(a?.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER;
        const ob = Number.isFinite(Number(b?.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER;
        if (oa !== ob) return oa - ob;
        return String(nameA).localeCompare(String(nameB), undefined, { numeric: true, sensitivity: 'base' });
      });
      orderedSecEntries.forEach(([section, timer]: [string, any], idx: number) => {
        const allocated = Number(timer?.duration_seconds ?? timer?.total_seconds ?? timer?.total ?? 0);
        const remaining = Number(timer?.remaining_seconds ?? timer?.remaining ?? 0);
        sectionTimes[section] = {
          elapsed_seconds: Number(timer?.elapsed_seconds ?? Math.max(0, allocated - remaining)),
          allocated_seconds: allocated,
          status: String(timer?.status || 'completed'),
          order: Number.isFinite(Number(timer?.order)) ? Number(timer.order) : idx,
        };
      });
    }
    let examResultsPublished = true;
    let examResultsExplicitFlag: any = undefined;
    try {
      const { data: exMetaRow } = await supabase
        .from('exam_codes')
        .select('results_published')
        .eq('exam_code', code)
        .maybeSingle();
      if (exMetaRow && exMetaRow.results_published !== undefined && exMetaRow.results_published !== null) {
        examResultsExplicitFlag = exMetaRow.results_published;
        examResultsPublished = exMetaRow.results_published !== false;
      }
    } catch { }

    const canRevealAnswers = Boolean(adminUser);
    const finalAnsMap: Record<string, any> = (attempt.answers && typeof attempt.answers === 'object' && Object.keys(attempt.answers).length > 0)
      ? attempt.answers
      : ((attempt.partial_answers && typeof attempt.partial_answers === 'object') ? attempt.partial_answers : {});
    const optOrdersMap = (attempt.option_orders && typeof attempt.option_orders === 'object' && Object.keys(attempt.option_orders).length > 0)
      ? attempt.option_orders
      : (attempt.section_timers?.__meta?.option_orders || {});

    const secAggMap = new Map<string, { section: string; total: number; correct: number; wrong: number; unanswered: number; score: number; max_score: number }>();
    const questionReview: any[] = [];

    if (Array.isArray(qList) && qList.length > 0) {
      qList.forEach((q: any, idx: number) => {
        const qt = String(q.question_type || q.type || 'mcq').toLowerCase();
        const isEssayQ = qt === 'essay' || qt === 'writing' || qt === 'subjective' || qt === 'descriptive';
        const isCodingQ = !isEssayQ && (qt === 'code' || qt === 'coding' || (!q.option_a && !q.option_b && (String(q.topic || '').toLowerCase().includes('algorithm') || String(q.topic || '').toLowerCase().includes('code'))));
        const secName = String(q.section || q.module_name || q.topic || 'General').trim() || 'General';
        const qMarks = isEssayQ ? 0 : Number(q.marks || 1);

        if (!secAggMap.has(secName)) {
          secAggMap.set(secName, { section: secName, total: 0, correct: 0, wrong: 0, unanswered: 0, score: 0, max_score: 0 });
        }
        const secAgg = secAggMap.get(secName)!;
        secAgg.total += 1;
        secAgg.max_score += qMarks;

        if (isCodingQ || isEssayQ) {
          const textAns = String(codeAns[q.id] ?? finalAnsMap[q.id] ?? '').trim();
          const stStatus = textAns ? 'evaluated' : 'unanswered';
          if (!textAns) secAgg.unanswered += 1;
          const tagDiag = Array.isArray(q.tags) ? q.tags.find((t: any) => String(t).startsWith('diagram:')) : null;
          const resolvedDiag = q.diagram_url || q.image_url || (tagDiag ? String(tagDiag).slice('diagram:'.length) : null) || null;
          if (canRevealAnswers) {
            questionReview.push({
              id: q.id,
              index: idx + 1,
              section: secName,
              question_type: isEssayQ ? 'essay' : 'code',
              question_text: q.question_text || q.question || '',
              starter_code: q.starter_code || null,
              code_snippet: q.starter_code || null,
              diagram_url: resolvedDiag,
              image_url: resolvedDiag,
              options: null,
              student_answer: textAns || null,
              student_answer_text: textAns || null,
              correct_answer: isEssayQ ? 'AI Rubric Evaluation (5-level band)' : null,
              correct_answer_text: isEssayQ ? 'Evaluated by rubric (Marks: NA)' : null,
              is_correct: null,
              status: stStatus,
              marks: qMarks,
              earned_marks: 0,
              explanation: q.explanation || null,
            });
          }
          return;
        }

        const optsObj: Record<string, string> = {};
        if (Array.isArray(q.options) && q.options.length > 0) {
          ['A', 'B', 'C', 'D'].forEach((L, i) => { if (q.options[i] !== undefined && q.options[i] !== null) optsObj[L] = String(q.options[i]); });
        } else {
          if (q.option_a) optsObj.A = String(q.option_a);
          if (q.option_b) optsObj.B = String(q.option_b);
          if (q.option_c) optsObj.C = String(q.option_c);
          if (q.option_d) optsObj.D = String(q.option_d);
        }

        let resolvedGiven = finalAnsMap[q.id] !== undefined && finalAnsMap[q.id] !== null ? String(finalAnsMap[q.id]).trim() : '';
        if (resolvedGiven && resolvedGiven.toLowerCase().startsWith('opt_')) {
          const rkLower = resolvedGiven.toLowerCase();
          const optOrder = optOrdersMap?.[q.id];
          if (Array.isArray(optOrder)) {
            const matched = optOrder.find((o: any) => String(o.option_id || '').toLowerCase() === rkLower);
            if (matched?.origKey) resolvedGiven = String(matched.origKey).toUpperCase();
          } else if (optOrder && typeof optOrder === 'object') {
            const directMatch = Object.entries(optOrder).find(([k, v]) => k.toLowerCase() === rkLower || String(v).toLowerCase() === rkLower);
            if (directMatch) {
              resolvedGiven = (directMatch[0].toLowerCase() === rkLower ? String(directMatch[1]) : String(directMatch[0])).toUpperCase();
            }
          }
          if (resolvedGiven.toLowerCase().startsWith('opt_')) {
            const recomputedKey = resolveMasterLetterForStudentAnswer(q, resolvedGiven, code, htRaw);
            if (recomputedKey) resolvedGiven = recomputedKey.toUpperCase();
          }
        } else if (/^[1-4]$/.test(resolvedGiven)) {
          resolvedGiven = ['A', 'B', 'C', 'D'][Number(resolvedGiven) - 1] || resolvedGiven;
        } else if (/^[a-d]$/i.test(resolvedGiven)) {
          resolvedGiven = resolvedGiven.toUpperCase();
        } else if (resolvedGiven) {
          const byText = Object.entries(optsObj).find(([, txt]) => txt.trim().toLowerCase() === resolvedGiven.toLowerCase());
          if (byText) resolvedGiven = byText[0];
        }

        const expectedKey = resolveQuestionExpectedMasterKey({ ...q, options: Object.values(optsObj), option_a: optsObj.A, option_b: optsObj.B, option_c: optsObj.C, option_d: optsObj.D });

        const hasGiven = Boolean(resolvedGiven && optsObj[resolvedGiven] !== undefined);
        const isCorrect = hasGiven && Boolean(expectedKey) && resolvedGiven === expectedKey;
        const qStatus = !hasGiven ? 'unanswered' : isCorrect ? 'correct' : 'wrong';
        const penalty = Number(q.penalty ?? q.negative_marks ?? 0);
        const earned = isCorrect ? qMarks : (qStatus === 'wrong' && penalty > 0 ? -penalty : 0);

        if (qStatus === 'correct') {
          secAgg.correct += 1;
          secAgg.score += earned;
        } else if (qStatus === 'wrong') {
          secAgg.wrong += 1;
          secAgg.score = Math.max(0, secAgg.score + earned);
        } else {
          secAgg.unanswered += 1;
        }

        const tagDiagMcq = Array.isArray(q.tags) ? q.tags.find((t: any) => String(t).startsWith('diagram:')) : null;
        const resolvedDiagMcq = q.diagram_url || q.image_url || (tagDiagMcq ? String(tagDiagMcq).slice('diagram:'.length) : null) || null;
        if (canRevealAnswers) {
          questionReview.push({
            id: q.id,
            index: idx + 1,
            section: secName,
            question_type: qt || 'mcq',
            question_text: q.question_text || q.question || '',
            starter_code: q.starter_code || null,
            code_snippet: q.starter_code || null,
            diagram_url: resolvedDiagMcq,
            image_url: resolvedDiagMcq,
            options: optsObj,
            student_answer: hasGiven ? resolvedGiven : null,
            student_answer_text: hasGiven ? optsObj[resolvedGiven] : null,
            correct_answer: expectedKey || null,
            correct_answer_text: expectedKey ? (optsObj[expectedKey] || null) : null,
            is_correct: isCorrect,
            status: qStatus,
            marks: qMarks,
            earned_marks: earned,
            explanation: q.explanation || null,
          });
        }
      });
    }

    const sectionHighlights = Array.from(secAggMap.values())
      .map((s) => {
        const attempted = s.correct + s.wrong;
        const acc = attempted > 0 ? Math.round((s.correct / attempted) * 100) : 0;
        const stInfo = sectionTimes[s.section];
        return { ...s, accuracy_pct: acc, order: stInfo?.order ?? Number.MAX_SAFE_INTEGER };
      })
      .sort((a, b) => {
        if (a.order !== b.order) return a.order - b.order;
        return a.section.localeCompare(b.section, undefined, { numeric: true, sensitivity: 'base' });
      });
    const rankedSecs = sectionHighlights.filter((s) => s.max_score > 0 && (s.correct + s.wrong + s.unanswered) > 0);
    const strongestSec = rankedSecs.length > 0 ? [...rankedSecs].sort((a, b) => b.accuracy_pct - a.accuracy_pct)[0] : null;
    const weakestSec = rankedSecs.length > 1 ? [...rankedSecs].sort((a, b) => a.accuracy_pct - b.accuracy_pct)[0] : null;
    const totalAttemptedQs = correctCnt + wrongCnt;
    const overallAccuracyPct = totalAttemptedQs > 0 ? Math.round((correctCnt / totalAttemptedQs) * 100) : 0;
    const caliberBand = isTerminated
      ? 'Disqualified (Integrity Violation)'
      : overallPct >= 85
        ? 'Distinction Caliber'
        : overallPct >= 70
          ? 'Strong Performer'
          : overallPct >= 50
            ? 'Developing Caliber'
            : 'Needs Practice';

    let examHistory: any[] = [];
    try {
      const { data: previous } = await supabase
        .from('exam_code_attempts')
        .select('id, exam_code, score, max_score, correct_count, wrong_count, status, start_time, created_at, end_time, submitted_at, time_taken_seconds')
        .or(`hall_ticket_no.ilike.${htRaw},hall_ticket.ilike.${htRaw}`)
        .in('status', ['completed', 'submitted', 'auto_submitted_expired', 'auto_submitted', 'terminated', 'terminated - violation', 'terminated_cheating', 'terminated_violation', 'auto_submitted_violation'])
        .neq('id', attempt.id)
        .order('created_at', { ascending: false })
        .limit(20);
      examHistory = (previous || []).map((p: any) => {
        const sc = /terminated/i.test(String(p.status || '')) ? 0 : Number(p.score || 0);
        const mx = Number(p.max_score || 0);
        return {
          ...p,
          score: sc,
          max_score: mx,
          percentage: mx > 0 ? Math.round((sc / mx) * 100) : 0,
          submitted_at: p.submitted_at || p.end_time || p.start_time || p.created_at,
        };
      });
    } catch { }
    let rankNum = 0;
    let totalCands = 0;
    try {
      const { data: cohortAttempts } = await supabase
        .from('exam_code_attempts')
        .select('id, hall_ticket_no, score, time_taken_seconds, status')
        .eq('exam_code', code)
        .in('status', ['completed', 'submitted', 'auto_submitted_expired']);
      if (Array.isArray(cohortAttempts) && cohortAttempts.length > 0) {
        const sorted = [...cohortAttempts].sort((a: any, b: any) => {
          const sDiff = Number(b.score || 0) - Number(a.score || 0);
          if (sDiff !== 0) return sDiff;
          return Number(a.time_taken_seconds || 0) - Number(b.time_taken_seconds || 0);
        });
        totalCands = sorted.length;
        const idx = sorted.findIndex((a: any) => a.id === attempt.id);
        rankNum = idx >= 0 ? idx + 1 : 0;
      }
    } catch { }

    const formatViolationLabel = (rawType: string): string => {
      const t = String(rawType || '').toLowerCase();
      if (t.includes('window_minimize') || t.includes('minimize')) return 'Window Minimized / Desktop Shortcut';
      if (t.includes('tab_switch') || t.includes('window_blur') || t.includes('visibility')) return 'Switched Tab / Lost Exam Focus';
      if (t.includes('fullscreen')) return 'Exited Fullscreen Mode';
      if (t.includes('camera_off') || t.includes('camera_disabled')) return 'Camera Turned Off / Blocked';
      if (t.includes('camera_covered') || t.includes('obstruction')) return 'Camera Lens Covered / Obstructed';
      if (t.includes('no_face')) return 'Candidate Not Visible in Camera';
      if (t.includes('multiple_faces') || t.includes('two_face')) return 'Multiple Faces Detected in Camera';
      if (t.includes('devtools') || t.includes('copy') || t.includes('paste')) return 'Restricted Shortcut / Clipboard Action';
      return rawType ? rawType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Proctoring Security Flag';
    };

    const rawTimeline = Array.isArray((attempt as any).violation_timeline) ? (attempt as any).violation_timeline : [];
    const violationTimeline = rawTimeline.map((item: any, idx: number) => ({
      id: String(item?.id || `v_${idx + 1}`),
      strike: Number(item?.strike || idx + 1),
      type: String(item?.type || item?.violation_type || 'security_flag'),
      label: formatViolationLabel(String(item?.type || item?.violation_type || '')),
      details: String(item?.details || item?.message || item?.notes || ''),
      timestamp: item?.timestamp || item?.created_at || attempt.submitted_at || attempt.end_time || attempt.created_at || null,
      is_false_positive: Boolean(item?.is_false_positive),
    }));
    if (violationTimeline.length === 0 && (realViolations > 0 || isTerminated)) {
      violationTimeline.push({
        id: 'v_summary_1',
        strike: realViolations || 1,
        type: isTerminated ? 'terminated_violation' : 'security_flag',
        label: isTerminated ? 'Session Terminated for Integrity Violation' : 'Recorded Proctoring Flag',
        details: String(attempt.termination_reason || attempt.override_reason || `${realViolations || 1} integrity strike(s) recorded by proctoring engine.`),
        timestamp: attempt.submitted_at || attempt.end_time || attempt.updated_at || attempt.created_at || null,
        is_false_positive: false,
      });
    }

    const violationSummary = {
      camera: {
        no_face: 0,
        multiple_faces: 0,
        camera_disabled: 0,
        camera_covered: 0,
        looking_away: 0,
        total: 0,
      },
      screen: {
        fullscreen_exit: 0,
        tab_switch: 0,
        window_minimize: 0,
        restricted_shortcut: 0,
        total: 0,
      },
    };
    for (const vItem of violationTimeline) {
      const vt = String(vItem.type || '').toLowerCase();
      if (vt.includes('no_face')) { violationSummary.camera.no_face += 1; violationSummary.camera.total += 1; }
      else if (vt.includes('multiple')) { violationSummary.camera.multiple_faces += 1; violationSummary.camera.total += 1; }
      else if (vt.includes('camera_off') || vt.includes('camera_disabled')) { violationSummary.camera.camera_disabled += 1; violationSummary.camera.total += 1; }
      else if (vt.includes('camera_covered') || vt.includes('obstruction')) { violationSummary.camera.camera_covered += 1; violationSummary.camera.total += 1; }
      else if (vt.includes('looking_away')) { violationSummary.camera.looking_away += 1; violationSummary.camera.total += 1; }
      else if (vt.includes('fullscreen')) { violationSummary.screen.fullscreen_exit += 1; violationSummary.screen.total += 1; }
      else if (vt.includes('minimize')) { violationSummary.screen.window_minimize += 1; violationSummary.screen.total += 1; }
      else if (vt.includes('tab_switch') || vt.includes('blur') || vt.includes('visibility')) { violationSummary.screen.tab_switch += 1; violationSummary.screen.total += 1; }
      else if (vt.includes('shortcut') || vt.includes('copy') || vt.includes('paste') || vt.includes('system_key') || vt.includes('unauthorized_key')) { violationSummary.screen.restricted_shortcut += 1; violationSummary.screen.total += 1; }
    }

    const shouldRedactForStudent = Boolean(!adminUser && !examResultsPublished && examResultsExplicitFlag === false);
    const parsedEssayReasons = (attempt as any).essay_rubric_reasons || (attempt.topic_breakdown as any)?.__essay_ai?.rubricReasons || null;
    const parsedEssayRating = (attempt as any).essay_rating || (attempt.topic_breakdown as any)?.__essay_ai?.rating || null;

    res.json({
      success: true,
      data: {
        status: attempt.status,
        results_published: examResultsPublished,
        essay_rating: shouldRedactForStudent ? null : parsedEssayRating,
        essay_eval_status: shouldRedactForStudent ? null : ((attempt as any).essay_eval_status || ((attempt as any).essay_rating ? 'completed' : null)),
        essay_rubric_reasons: shouldRedactForStudent ? null : parsedEssayReasons,
        violation_count: realViolations,
        violations: realViolations,
        violation_timeline: violationTimeline,
        violation_summary: violationSummary,
        is_terminated: isTerminated,
        termination_reason: isTerminated ? (attempt.termination_reason || attempt.override_reason || 'Proctoring security violation') : null,
        score: shouldRedactForStudent ? null : (isTerminated ? 0 : mcqScore),
        totalMarks: totalMax,
        percentage: shouldRedactForStudent ? null : (isTerminated ? 0 : overallPct),
        correctAnswers: shouldRedactForStudent ? null : correctCnt,
        correct_count: shouldRedactForStudent ? null : correctCnt,
        wrongAnswers: shouldRedactForStudent ? null : wrongCnt,
        wrong_count: shouldRedactForStudent ? null : wrongCnt,
        unanswered: shouldRedactForStudent ? null : unansweredCnt,
        timeTaken: Number(attempt.time_taken || attempt.time_taken_seconds || 0),
        section_times: sectionTimes,
        answer_reveal_enabled: Boolean(adminUser && canRevealAnswers),
        question_review: adminUser ? questionReview : [],
        highlights: shouldRedactForStudent ? null : {
          caliber_band: caliberBand,
          accuracy_pct: overallAccuracyPct,
          attempted_count: totalAttemptedQs,
          strongest_section: strongestSec ? strongestSec.section : null,
          weakest_section: weakestSec ? weakestSec.section : null,
          sections: sectionHighlights,
        },
        history: examHistory,
        rank: shouldRedactForStudent ? null : rankNum,
        totalCandidates: totalCands,
        topicBreakdown: shouldRedactForStudent
          ? {}
          : stripInternalBreakdownKeys((needsRecompute && Object.keys(recomputed.topicBreakdown).length > 0) ? recomputed.topicBreakdown : (attempt.topic_breakdown || {})),
        qrToken: attempt.qr_token || `token_${code}_${attempt.hall_ticket_no || attempt.hall_ticket}`,
        code_answers: shouldRedactForStudent ? {} : (adminUser ? codeAns : {}),
        mcq_score: isTerminated ? 0 : mcqScore,
        mcq_max_score: mcqMaxMarks > 0 ? mcqMaxMarks : totalMax,
        mcq_percentage: isTerminated ? 0 : mcqPercentage,
        coding_questions: codingQList,
        has_coding_questions: hasCoding,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch result' });
  }
});

// ─── ADMIN: CREATE EXAM WIZARD (Unified Metadata + Questions — super_admin only) ──
router.post(
  '/admin/create-exam-wizard',
  adminAuth,
  requireRole('super_admin'),
  auditLog('CREATE_EXAM_WIZARD', 'exam_codes'),
  async (req: Request, res: Response) => {
  try {
    const {
      exam_name,
      code,
      subject = 'General',
      college_id,
      branch,
      passout_year,
      section_id,
      section_ids,
      batch_id,
      assigned_faculty_id,
      assigned_inspector_id,
      duration_type = 'section_timers',
      duration_minutes = 60,
      total_marks = 100,
      passing_marks = 40,
      start_time,
      end_time,
      instructions = '',
      is_proctored = true,
      detect_no_face = true,
      detect_multiple_faces = true,
      detect_camera_off = true,
      fullscreen_lock = true,
      tab_switch_detection = true,
      is_randomized = true,
      shuffle_questions,
      shuffle_options = true,
      allow_reentry = true,
      watermark_opacity = 0.1,
      watermark_show_exam_code = true,
      is_leaderboard_public = true,
      max_violations = 3,
      grace_period_seconds = 0,
      no_face_points = 0,
      multi_face_points = 1,
      look_away_warnings_per_violation = 3,
      look_away_points = 1,
      camera_off_suspend_seconds = 3,
      section_meta = [],
      questions = [],
    } = req.body;

    if (!exam_name || !code) {
      return res.status(400).json({ success: false, error: 'exam_name and code are required' });
    }

    const examCodeClean = String(code).trim().toUpperCase();
    const targetedSections = Array.isArray(section_ids) && section_ids.length > 0
      ? section_ids
      : section_id
      ? [String(section_id).trim()]
      : [];

    // 1. Insert/Update exam in exam_codes with targeting
    const passingPct = total_marks > 0
      ? Math.round((Number(passing_marks || 40) / Number(total_marks)) * 100)
      : 40;

    const resolvedShuffleQuestions = shuffle_questions !== undefined ? Boolean(shuffle_questions) : Boolean(is_randomized);
    const resolvedShuffleOptions = shuffle_options !== undefined ? Boolean(shuffle_options) : true;
    const resolvedAllowReentry = allow_reentry !== undefined ? Boolean(allow_reentry) : true;
    const resolvedWatermarkCode = watermark_show_exam_code !== undefined ? Boolean(watermark_show_exam_code) : true;
    const resolvedWatermarkOpacity = Number(watermark_opacity) > 0 && Number(watermark_opacity) <= 0.4 ? Number(watermark_opacity) : 0.1;

    const normalizedDurationType = duration_type === 'overall_timer' ? 'overall_timer' : 'section_timers';
    const sectionDurSum = Array.isArray(section_meta)
      ? section_meta.reduce((sum: number, s: any) => sum + (Number(s?.duration_minutes) > 0 ? Number(s.duration_minutes) : 0), 0)
      : 0;
    const requestedDurationMinutes = Number(duration_minutes) > 0 ? Number(duration_minutes) : 0;
    const resolvedDurationMinutes =
      normalizedDurationType !== 'overall_timer' && sectionDurSum > 0
        ? sectionDurSum
        : (requestedDurationMinutes > 0 ? requestedDurationMinutes : 60);

    // When overall_timer is chosen with an explicit upper limit shorter than uploaded section durations, scale sections to fit cleanly
    const normalizedSectionMeta = Array.isArray(section_meta)
      ? section_meta.map((s: any, idx: number, arr: any[]) => {
          if (normalizedDurationType === 'overall_timer' && sectionDurSum > 0 && sectionDurSum !== resolvedDurationMinutes) {
            const rawMin = Math.max(1, Number(s?.duration_minutes || 10));
            const scaled = Math.max(0.5, Number(((rawMin / sectionDurSum) * resolvedDurationMinutes).toFixed(2)));
            if (idx === arr.length - 1 && arr.length === 1) {
              return { ...s, duration_minutes: resolvedDurationMinutes };
            }
            return { ...s, duration_minutes: scaled };
          }
          return s;
        })
      : [];

    const examRecord: Record<string, any> = {
      exam_code: examCodeClean,
      exam_name: exam_name.trim(),
      subject: subject || null,
      college_id: college_id ? parseInt(String(college_id), 10) : null,
      branch: branch ? String(branch).trim().toUpperCase() : null,
      passout_year: passout_year ? Number(passout_year) : null,
      section_id: section_id ? String(section_id).trim() : (targetedSections[0] || null),
      section_ids: targetedSections,
      batch_id: batch_id ? String(batch_id).trim() : null,
      assigned_faculty_id: assigned_faculty_id || null,
      assigned_inspector_id: assigned_inspector_id || null,
      is_locked: false,
      paper_status: assigned_faculty_id ? 'allocated' : 'active',
      duration_minutes: resolvedDurationMinutes,
      total_marks: Number(total_marks) || 100,
      passing_percentage: passingPct,
      start_time: start_time || new Date(Date.now() - 60000).toISOString(),
      end_time: end_time || new Date(Date.now() + 86400000 * 30).toISOString(),
      proctoring_enabled: Boolean(is_proctored),
      max_violations: Number(max_violations) || 3,
      grace_period_seconds: Math.max(0, Number(grace_period_seconds) || 0),
      is_active: true,
      results_published: req.body?.results_published !== undefined ? Boolean(req.body.results_published) : true,
      total_questions: Array.isArray(questions) ? questions.length : 0,
      shuffle_questions: resolvedShuffleQuestions,
      shuffle_options: resolvedShuffleOptions,
      allow_reentry: resolvedAllowReentry,
      watermark_opacity: resolvedWatermarkOpacity,
      watermark_show_exam_code: resolvedWatermarkCode,
      is_leaderboard_public: Boolean(is_leaderboard_public),
      ...(instructions ? { instructions: String(instructions) } : {}),
      section_meta: mergeProctoringConfigIntoSectionMeta(
        normalizedSectionMeta,
        {
          proctoring_enabled: Boolean(is_proctored),
          detect_no_face: detect_no_face !== false,
          detect_multiple_faces: detect_multiple_faces !== false,
          detect_camera_off: detect_camera_off !== false,
          max_violation_points: Number(max_violations) || 3,
          grace_period_seconds: Math.max(0, Number(grace_period_seconds) || 0),
          no_face_points: no_face_points !== undefined ? Number(no_face_points) : 0,
          multi_face_points: multi_face_points !== undefined ? Number(multi_face_points) : 1,
          look_away_warnings_per_violation: look_away_warnings_per_violation !== undefined ? Number(look_away_warnings_per_violation) : 3,
          look_away_points: look_away_points !== undefined ? Number(look_away_points) : 1,
          camera_off_suspend_seconds: camera_off_suspend_seconds !== undefined ? Number(camera_off_suspend_seconds) : 3,
          duration_type: normalizedDurationType,
        }
      ),
    };

    // Build and validate all question rows BEFORE touching the database
    const validationErrors: string[] = [];
    const missingDiagramErrs = findQuestionsMissingDiagrams(Array.isArray(questions) ? questions : []);
    if (missingDiagramErrs.length > 0) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_QUESTION_DIAGRAM',
        error: `Cannot publish exam: ${missingDiagramErrs[0].reason}`,
        missing_diagrams: missingDiagramErrs,
      });
    }
    const qRows = (Array.isArray(questions) ? questions : []).map((q: any, i: number) => {
      const { dbType, semanticType } = normalizeQuestionType(q.question_type || q.type || 'mcq');
      const { option_a, option_b, option_c, option_d, optionsArray } = extractQuestionOptions(q, dbType);
      const qText = String(q.question_text || q.question || '').trim();
      if (!qText) {
        validationErrors.push(`Question #${i + 1}: question text is required`);
      }
      if (dbType === 'mcq' && (!option_a || !option_b)) {
        validationErrors.push(`Question #${i + 1}: at least Option A and Option B are required for MCQ`);
      }

      const correctAnswer = normalizeCorrectAnswer(
        q.correct_answer ?? q.correct_option,
        dbType,
        [option_a, option_b, option_c, option_d],
        typeof q.correct_option === 'number' || String(q.correct_option ?? '').trim() === '0'
      );
      if (dbType === 'mcq' && !['A', 'B', 'C', 'D'].includes(correctAnswer)) {
        validationErrors.push(`Question #${i + 1}: correct_answer must be A, B, C, or D (got "${q.correct_answer}")`);
      }

      const tagsArr: string[] = Array.isArray(q.tags) ? q.tags.map(String) : [];
      const topicVal = String(q.topic || subject || 'General').trim() || 'General';
      if (topicVal && !tagsArr.includes(topicVal)) tagsArr.push(topicVal);
      if (semanticType !== 'mcq' && !tagsArr.includes(`type:${semanticType}`)) {
        tagsArr.push(`type:${semanticType}`);
      }
      if (dbType === 'essay') {
        const wMin = q.word_limit_min ? Number(q.word_limit_min) : 150;
        const wMax = q.word_limit_max ? Number(q.word_limit_max) : 200;
        if (!tagsArr.some((t) => t.startsWith('word_limit:'))) {
          tagsArr.push(`word_limit:${wMin}:${wMax}`);
        }
      }
      if (q.diagram_url && !tagsArr.some((t) => String(t).startsWith('diagram:'))) {
        tagsArr.push(`diagram:${String(q.diagram_url).trim()}`);
      }

      let parsedTestCases: any[] = [];
      if (Array.isArray(q.test_cases)) {
        parsedTestCases = q.test_cases;
      } else if (typeof q.test_cases === 'string' && q.test_cases.trim()) {
        try {
          const parsed = JSON.parse(q.test_cases);
          if (Array.isArray(parsed)) parsedTestCases = parsed;
        } catch { /* ignore non-JSON */ }
      }

      return {
        id: crypto.randomUUID(),
        exam_code: examCodeClean,
        question: qText,
        question_text: qText,
        options: optionsArray,
        option_a,
        option_b,
        option_c,
        option_d,
        correct_answer: correctAnswer,
        marks: dbType === 'essay' ? (Number(q.marks) > 0 ? Number(q.marks) : 0) : (Number(q.marks || 1) > 0 ? Number(q.marks || 1) : 1),
        penalty: Number(q.penalty || 0),
        negative_marks: Number(q.penalty || 0),
        difficulty: normalizeDifficulty(q.difficulty),
        topic: topicVal,
        section: String(q.section || subject || 'General').trim() || 'General',
        question_type: dbType,
        tags: tagsArr,
        diagram_url: q.diagram_url ? String(q.diagram_url).trim() : null,
        pinned_options: Array.isArray(q.pinned_options) ? q.pinned_options : [],
        explanation: q.explanation ? String(q.explanation) : null,
        starter_code: q.starter_code ? String(q.starter_code) : null,
        test_cases: parsedTestCases,
        ...(dbType === 'essay' || q.word_limit_min !== undefined
          ? {
              word_limit_min: q.word_limit_min ? Number(q.word_limit_min) : 150,
              word_limit_max: q.word_limit_max ? Number(q.word_limit_max) : 200,
            }
          : {}),
        display_order: i + 1,
      };
    });

    if (validationErrors.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Validation failed before saving exam: ${validationErrors.join('; ')}`,
        validation_errors: validationErrors,
      });
    }

    const mirrorRows = qRows.map((r: any) => ({
      id: r.id,
      exam_code: examCodeClean,
      question: r.question,
      question_text: r.question_text,
      options: r.options.length > 0 ? r.options : [r.option_a, r.option_b, r.option_c, r.option_d],
      correct_option: r.correct_answer.toLowerCase(),
      correct_answer: r.correct_answer,
      // Legacy public.questions enforces CHECK (marks > 0) until 20261219000000 migration is applied;
      // questions_ec and exam_codes.total_marks preserve 0 / NA for Essay questions.
      marks: Number(r.marks) > 0 ? Number(r.marks) : 1,
      penalty: r.penalty,
      negative_marks: r.negative_marks,
      topic: r.topic,
      section: r.section,
      difficulty: r.difficulty,
      question_set: 'A',
      set_number: 1,
      type: r.question_type,
      display_order: r.display_order,
    }));

    // Check if exam already existed so fallback rollback never leaves an empty orphan exam
    const { data: preExistingExam } = await supabase
      .from('exam_codes')
      .select('id, total_questions')
      .eq('exam_code', examCodeClean)
      .maybeSingle();

    let savedExamId: any = preExistingExam?.id || null;
    let insertedCount = 0;

    // 1. Prefer single-transaction Postgres RPC when available
    let usedAtomicRpc = false;
    try {
      const { data: rpcData, error: rpcError } = await supabase.rpc('create_exam_with_questions', {
        p_exam: examRecord,
        p_questions: qRows,
        p_mirror_questions: mirrorRows,
      });
      if (!rpcError && rpcData) {
        usedAtomicRpc = true;
        savedExamId = (rpcData as any).exam_id ?? savedExamId;
        insertedCount = Number((rpcData as any).questions_count ?? qRows.length);

        // Safely patch extended metadata columns in case remote DB still has older create_exam_with_questions RPC
        const extPatch: Record<string, any> = {
          results_published: examRecord.results_published,
          fullscreen_lock: Boolean(fullscreen_lock),
          tab_switch_detection: Boolean(tab_switch_detection),
          shuffle_questions: resolvedShuffleQuestions,
          shuffle_options: resolvedShuffleOptions,
          allow_reentry: resolvedAllowReentry,
          watermark_opacity: resolvedWatermarkOpacity,
          watermark_show_exam_code: resolvedWatermarkCode,
          is_leaderboard_public: Boolean(is_leaderboard_public),
          ...(instructions ? { instructions: String(instructions) } : {}),
          ...(Array.isArray(examRecord.section_meta) && examRecord.section_meta.length > 0 ? { section_meta: examRecord.section_meta } : {}),
        };
        let { error: extErr } = await supabase.from('exam_codes').update(extPatch).eq('exam_code', examCodeClean);
        if (extErr && (String(extErr.code || '') === '42703' || String(extErr.code || '') === 'PGRST204')) {
          const minimalPatch: Record<string, any> = {
            results_published: examRecord.results_published,
          };
          if (instructions) minimalPatch.instructions = String(instructions);
          if (Array.isArray(examRecord.section_meta) && examRecord.section_meta.length > 0) minimalPatch.section_meta = examRecord.section_meta;
          minimalPatch.watermark_opacity = resolvedWatermarkOpacity;
          await supabase.from('exam_codes').update(minimalPatch).eq('exam_code', examCodeClean);
        }
        // Patch extended per-question fields (diagram_url, pinned_options, word limits) when older RPC ran
        for (const qr of qRows) {
          if (qr.diagram_url || (qr.pinned_options && qr.pinned_options.length > 0) || qr.question_type === 'essay') {
            const qPatch: Record<string, any> = {};
            if (qr.diagram_url) qPatch.diagram_url = qr.diagram_url;
            if (qr.pinned_options?.length) qPatch.pinned_options = qr.pinned_options;
            if (qr.word_limit_min !== undefined) qPatch.word_limit_min = qr.word_limit_min;
            if (qr.word_limit_max !== undefined) qPatch.word_limit_max = qr.word_limit_max;
            if (Object.keys(qPatch).length > 0) {
              await supabase.from('questions_ec').update(qPatch).eq('id', qr.id);
            }
          }
        }
      } else if (rpcError && !['PGRST202', '42883', '42804'].includes(String(rpcError.code || ''))) {
        console.error('[CreateExamWizard] atomic RPC failed:', formatDbError(rpcError));
        return res.status(500).json({
          success: false,
          error: `Transaction rolled back — failed to save exam and questions: ${rpcError.message}`,
          db_error: formatDbError(rpcError),
        });
      }
    } catch (rpcThrown: any) {
      // Fall through to compensating transaction fallback when RPC is not installed (e.g., mock or pre-migration DB)
      console.warn('[CreateExamWizard] atomic RPC unavailable, using compensating rollback fallback:', rpcThrown?.message || rpcThrown);
    }

    // 2. Fallback with compensating rollback if RPC is not yet deployed on remote DB
    if (!usedAtomicRpc) {
      let { data: savedExam, error: examError } = await supabase
        .from('exam_codes')
        .upsert(examRecord, { onConflict: 'exam_code' })
        .select()
        .maybeSingle();

      // Safe progressive fallback if pre-migration remote schema lacks extended metadata columns
      // Keep section_meta (which holds proctoring config & duration_type) unless DB specifically reports section_meta missing
      const optionalColumns = [
        'grace_period_seconds',
        'max_violations',
        'instructions',
        'shuffle_questions',
        'shuffle_options',
        'allow_reentry',
        'watermark_opacity',
        'watermark_show_exam_code',
        'is_leaderboard_public',
        'section_meta',
      ];
      let compatRecord: Record<string, any> = { ...examRecord };
      let fallbackLoops = 0;
      while (
        examError &&
        fallbackLoops < 6 &&
        (String(examError.code || '') === '42703' || String(examError.code || '') === 'PGRST204' || /column .* does not exist/i.test(String(examError.message || '')))
      ) {
        fallbackLoops++;
        const errMsg = String(examError.message || '');
        const namedCol = optionalColumns.find((col) => errMsg.includes(col));
        if (namedCol && namedCol in compatRecord) {
          delete compatRecord[namedCol];
        } else {
          // Strip legacy non-core columns while retaining section_meta if not already failing
          const {
            instructions: _inst,
            grace_period_seconds: _gp,
            shuffle_questions: _sq,
            shuffle_options: _so,
            allow_reentry: _ar,
            watermark_opacity: _wo,
            watermark_show_exam_code: _wsec,
            is_leaderboard_public: _ilp,
            ...rest
          } = compatRecord;
          compatRecord = rest;
        }
        console.warn('[CreateExamWizard] Remote schema compat retry omitting missing column:', errMsg);
        const retryRes = await supabase
          .from('exam_codes')
          .upsert(compatRecord, { onConflict: 'exam_code' })
          .select()
          .maybeSingle();
        savedExam = retryRes.data;
        examError = retryRes.error;
        if (!examError || namedCol === 'section_meta') break;
      }

      if (examError) {
        console.error('[CreateExamWizard] exam_codes upsert failed:', formatDbError(examError));
        return res.status(500).json({
          success: false,
          error: `Failed to save exam metadata: ${examError.message}`,
          db_error: formatDbError(examError),
        });
      }
      savedExamId = savedExam?.id || savedExamId;

      if (qRows.length > 0) {
        const { data: existingQuestionsBackup } = preExistingExam
          ? await supabase.from('questions_ec').select('*').eq('exam_code', examCodeClean)
          : { data: null };

        await supabase.from('questions_ec').delete().eq('exam_code', examCodeClean);
        let { error: qEcError } = await supabase.from('questions_ec').insert(qRows);
        if (qEcError && (String(qEcError.code || '') === '42703' || String(qEcError.code || '') === 'PGRST204')) {
          const compatRows = qRows.map(({ word_limit_min: _wmin, word_limit_max: _wmax, pinned_options: _po, diagram_url: _du, ...rest }: any) => rest);
          const retry = await supabase.from('questions_ec').insert(compatRows);
          qEcError = retry.error;
        }
        if (qEcError) {
          console.error('[CreateExamWizard] questions_ec insert failed (rolling back exam):', formatDbError(qEcError));
          // Compensating rollback so NO empty exam is created
          if (!preExistingExam) {
            await supabase.from('exam_codes').delete().eq('exam_code', examCodeClean);
          } else {
            await supabase.from('exam_codes').update({ total_questions: preExistingExam.total_questions ?? 0 }).eq('exam_code', examCodeClean);
            if (Array.isArray(existingQuestionsBackup) && existingQuestionsBackup.length > 0) {
              await supabase.from('questions_ec').insert(existingQuestionsBackup);
            }
          }
          return res.status(500).json({
            success: false,
            error: `Exam was not saved because questions failed validation/constraints: ${qEcError.message}`,
            db_error: formatDbError(qEcError),
          });
        }

        try {
          await supabase.from('questions').delete().eq('exam_code', examCodeClean);
          await supabase.from('questions').insert(mirrorRows);
        } catch (mirrorErr: any) {
          console.warn('[CreateExamWizard] mirror questions insert note:', formatDbError(mirrorErr));
        }

        insertedCount = qRows.length;
        await supabase.from('exam_codes').update({ total_questions: insertedCount }).eq('exam_code', examCodeClean);
      }
    }

    invalidateExamCaches(examCodeClean);

    // Auto-save created exam paper into reusable Exam Paper Library
    try {
      const { autoSaveExamPaperSnapshot } = await import('../controllers/questionPaperController');
      await autoSaveExamPaperSnapshot({
        sourceExamCode: examCodeClean,
        title: String(exam_name || examCodeClean),
        collegeId: college_id || null,
        department: branch || null,
        category: subject || 'Exam Paper',
        sectionMeta: Array.isArray(section_meta) ? section_meta : [],
        durationMinutes: Number(duration_minutes || 60),
        questions: qRows,
        createdBy: (req as any).admin?.username || (req as any).admin?.email || 'admin',
      });
    } catch { /* non-blocking */ }

    const sectionSummary = buildExamSectionSummary(qRows, Array.isArray(section_meta) ? section_meta : []);

    // Queue non-blocking Exam Scheduled emails to eligible students (college/branch/year/section matched)
    setImmediate(async () => {
      try {
        const { dispatchExamScheduledToTargetedStudents } = await import('../services/mailService');
        await dispatchExamScheduledToTargetedStudents({
          examId: String(savedExamId || examCodeClean),
          examTitle: String(exam_name || examCodeClean),
          examCode: examCodeClean,
          durationMinutes: Number(duration_minutes || 60),
          scheduledAt: examRecord.start_time,
          collegeId: college_id || null,
          branchCode: branch || null,
          yearOfPassing: passout_year || null,
          section: targetedSections[0] || section_id || null,
          sectionIds: targetedSections,
        });
      } catch (mailErr) {
        console.warn('[CreateExamWizard] Scheduled mail dispatch warning:', mailErr);
      }
    });

    res.json({
      success: true,
      message: `Exam ${examCodeClean} launched successfully with ${insertedCount} questions across ${sectionSummary.length || 1} section(s)!`,
      examCode: examCodeClean,
      examId: savedExamId || `ec-${examCodeClean.toLowerCase()}`,
      questionsCount: insertedCount,
      sectionsCount: sectionSummary.length || 1,
      section_summary: sectionSummary,
    });
  } catch (err) {
    console.error('[CreateExamWizard]', err);
    res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Wizard creation failed' });
  }
});


// ─── INSTRUCTOR PUSH-TO-START ─────────────────────────────────────────────────
// POST /api/v1/exams/:examCode/start
// Protected by adminAuth middleware (JWT verified via ADMIN_JWT_SECRET).
// IDEMPOTENT: a second call for the same exam code returns success with
// already_started=true and the original payload — no re-broadcast, no timer reset.
router.post(
  '/v1/exams/:examCode/start',
  adminAuth,
  requireRole('super_admin', 'inspector'),
  async (req: Request, res: Response) => {
  try {
    const { allow_late_join = false, duration_seconds } = req.body;
    const code = (req.params.examCode as string).toUpperCase();

    // ── Idempotency & Re-Broadcast check ──────────────────────────────
    const { getExamStartedState, broadcastExamStarted } = await import('../services/socketService');
    const alreadyState = getExamStartedState(code);
    if (alreadyState) {
      console.log(`[ExamStart] Re-broadcasting active exam ${code} started at ${alreadyState.server_start_time}`);
      const { payload } = await broadcastExamStarted({
        examCode: code,
        durationSeconds: alreadyState.duration_seconds,
        allowLateJoin: true,
        serverStartTime: alreadyState.server_start_time,
      });

      try {
        await supabase
          .from('exam_code_attempts')
          .update({ override_reason: 'status:released' })
          .eq('exam_code', code);
      } catch {}

      return res.json({
        success: true,
        already_started: true,
        message: `Exam ${code} start signal broadcast to all waiting candidates`,
        exam_id: payload.exam_id,
        server_start_time: payload.server_start_time,
        duration_seconds: payload.duration_seconds,
        allow_late_join: payload.allow_late_join,
      });
    }

    // ── Look up exam to get duration ──────────────────────────────────────
    const { data: examData } = await supabase
      .from('exam_codes')
      .select('exam_code, duration_minutes, is_active, max_participants, college_id')
      .eq('exam_code', code)
      .maybeSingle();

    if (!examData) {
      return res.status(404).json({ success: false, error: `Exam code ${code} not found` });
    }

    // ── College scope check for college_admin only (Admin & Inspector share equal rights) ──
    if (req.admin?.role === 'college_admin') {
      if (req.admin.college_id && examData.college_id && String(examData.college_id) !== String(req.admin.college_id)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: You can only start exams for your own college',
          code: 'CROSS_COLLEGE_FORBIDDEN',
        });
      }
    }

    // ── Ensure exam actually has >= 1 question and no missing diagrams before starting ──────────────
    invalidateExamCaches(code);
    const attachedQuestions = await getQuestionsForExamCached(code);
    if (!attachedQuestions || attachedQuestions.length === 0) {
      return res.status(400).json({
        success: false,
        code: 'NO_QUESTIONS_ASSIGNED',
        error: `Cannot start exam ${code}: 0 questions are attached to this exam. Please upload or add questions first.`,
      });
    }
    const missingStartDiagrams = findQuestionsMissingDiagrams(attachedQuestions);
    if (missingStartDiagrams.length > 0) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_QUESTION_DIAGRAM',
        error: `Cannot start exam ${code}: ${missingStartDiagrams[0].reason}`,
        missing_diagrams: missingStartDiagrams,
      });
    }

    const durationSeconds = Number(duration_seconds) > 0
      ? Number(duration_seconds)
      : ((examData.duration_minutes ?? 60) * 60);
    const serverStartTime = Date.now();

    // ── Server-authoritative end_time write (Sprint 2, item 2) ───────────
    const endTimeIso = new Date(serverStartTime + durationSeconds * 1000).toISOString();
    try {
      const { error: updErr } = await supabase
        .from('exam_codes')
        .update({
          is_active: true,
          is_launched: true,
          total_questions: attachedQuestions.length,
          start_time: new Date(serverStartTime).toISOString(),
          end_time: endTimeIso,
        })
        .eq('exam_code', code);
      if (updErr) {
        console.warn('[ExamStart] DB update notice:', updErr.message);
      }
      // Release all waiting students into active exam status with safe fallback
      const rel1 = await supabase
        .from('exam_code_attempts')
        .update({ status: 'released', override_reason: 'status:released' })
        .eq('exam_code', code);
      if (rel1.error && rel1.error.code === '23514') {
        await supabase
          .from('exam_code_attempts')
          .update({ override_reason: 'status:released' })
          .eq('exam_code', code);
      }
    } catch (e: any) {
      console.warn('[ExamStart] DB update exception:', e?.message);
    }

    invalidateExamCaches(code);

    // ── Broadcast EXAM_STARTED ────────────────────────────────────────────
    const socketSvc = await import('../services/socketService');
    const { payload, alreadyStarted } = await socketSvc.broadcastExamStarted({
      examCode: code,
      durationSeconds,
      allowLateJoin: allow_late_join,
      serverStartTime,
    });

    console.log(
      `[ExamStart] ${req.admin?.sub} triggered EXAM_STARTED for ${code}. ` +
      `Duration=${durationSeconds}s, end_time=${endTimeIso}`
    );

    return res.json({
      success: true,
      already_started: alreadyStarted,
      message: alreadyStarted
        ? `Exam ${code} was already started`
        : `EXAM_STARTED broadcast sent to lobby:${code}`,
      exam_id: payload.exam_id,
      server_start_time: payload.server_start_time,
      duration_seconds: payload.duration_seconds,
      allow_late_join: payload.allow_late_join,
    });
  } catch (err) {
    console.error('[ExamStart]', err);
    res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Start failed' });
  } finally {
    // Invalidate lobby cache immediately so next polling reflects fresh status
    const code = ((req.params.examCode as string) || '').toUpperCase();
    lobbyDbCache.delete(code);
  }
});

// GET /api/exam-code/:code/timer-state & /api/v1/exams/:examCode/timer-state
// Unified server-authoritative clock endpoint across all browsers, pause/resume/stop, refresh & disconnect
router.get(
  ['/exam-code/:code/timer-state', '/v1/exams/:examCode/timer-state'],
  async (req: Request, res: Response) => {
    try {
      const code = String(req.params.code || req.params.examCode || '').trim().toUpperCase();
      if (!code) {
        return res.status(400).json({ success: false, error: 'Exam code is required' });
      }
      const attemptId = String(req.query.attemptId || req.query.attempt_id || '').trim();
      const hallTicket = sanitizePostgrestValue(req.query.hallTicket || req.query.hall_ticket || '').toUpperCase();
      const providedToken = String(req.query.session_token || req.query.sessionToken || '').trim();
      const providedDeviceId = String(req.query.device_id || req.query.deviceId || req.headers['x-device-id'] || '').trim() || undefined;
      const providedTabId = String(req.query.tab_id || req.query.tabId || req.headers['x-tab-id'] || '').trim() || undefined;

      const { data: exam } = await supabase
        .from('exam_codes')
        .select('exam_code, duration_minutes, started_at, section_meta, is_active, status')
        .eq('exam_code', code)
        .maybeSingle();

      const { getAuthoritativeExamClock, touchActiveExamClient, syncExamClockFromDb } = await import('../services/socketService');
      syncExamClockFromDb(code, exam);
      const fallbackDur = Math.max(60, Number(exam?.duration_minutes || 60) * 60);
      let extraExtSec = 0;
      let attemptStartMs: number | null = null;

      let syncedSections: any = null;
      let sessionEvicted = false;
      if (attemptId || hallTicket) {
        try {
          let attQuery = supabase.from('exam_code_attempts').select('id, section_timers, hall_ticket_no, session_token, status, time_extended_seconds, start_time').eq('exam_code', code);
          if (attemptId) {
            attQuery = attQuery.eq('id', attemptId);
          } else if (hallTicket) {
            attQuery = attQuery.or(`hall_ticket_no.ilike.${hallTicket},hall_ticket.ilike.${hallTicket}`);
          }
          const { data: att } = await attQuery.order('created_at', { ascending: false }).limit(1).maybeSingle();
          if (att) {
            extraExtSec = Math.max(0, Number(att.time_extended_seconds || 0));
            if (att.start_time) {
              const parsedAttStart = new Date(att.start_time).getTime();
              if (Number.isFinite(parsedAttStart)) attemptStartMs = parsedAttStart;
            }
            if (att.session_token && providedToken && String(att.session_token) !== providedToken) {
              sessionEvicted = true;
            } else {
              touchActiveExamClient({
                examCode: code,
                hallTicket: String(att.hall_ticket_no || hallTicket || ''),
                attemptId: String(att.id),
                deviceId: providedDeviceId,
                tabId: providedTabId,
                sessionToken: providedToken || undefined,
              });
            }
            const nowClockMs = Date.now();
            const examStartedMs = exam?.started_at ? new Date(exam.started_at).getTime() : NaN;
            const maxWindowMs = (fallbackDur + extraExtSec) * 1000;
            const validExamStartMs = Number.isFinite(examStartedMs) && (nowClockMs - examStartedMs) >= 0 && (nowClockMs - examStartedMs) < maxWindowMs
              ? examStartedMs
              : null;
            const validAttemptStartMs = attemptStartMs && (nowClockMs - attemptStartMs) >= 0 && (nowClockMs - attemptStartMs) < maxWindowMs
              ? attemptStartMs
              : null;
            const fallbackStartClockMs =
              (validAttemptStartMs && (!validExamStartMs || validAttemptStartMs > validExamStartMs))
                ? validAttemptStartMs
                : (validExamStartMs ?? attemptStartMs);
            const clockPreview = getAuthoritativeExamClock(
              code,
              fallbackDur,
              fallbackStartClockMs,
              extraExtSec
            );
            const qs = await getQuestionsForExamCached(code);
            if (qs && qs.length > 0) {
              const { syncServerSectionTimers } = await import('../utils/sectionShuffleAndTimers');
              const secSummary = buildExamSectionSummary(qs, exam?.section_meta);
              syncedSections = syncServerSectionTimers(
                att.section_timers,
                qs,
                secSummary,
                fallbackDur,
                Date.now(),
                undefined,
                {
                  isPaused: clockPreview.paused,
                  pausedAtMs: clockPreview.paused_at_ms,
                  accumulatedPausedMs: clockPreview.accumulated_paused_ms,
                  maxTotalRemainingSeconds: clockPreview.remaining_seconds,
                  examEndMs: clockPreview.adjusted_end_time_ms,
                }
              );
            }
          }
        } catch { /* non-blocking section sync */ }
      }

      const nowFinalMs = Date.now();
      const examFinalStartedMs = exam?.started_at ? new Date(exam.started_at).getTime() : NaN;
      const finalWindowMs = (fallbackDur + extraExtSec) * 1000;
      const validFinalExamMs = Number.isFinite(examFinalStartedMs) && (nowFinalMs - examFinalStartedMs) >= 0 && (nowFinalMs - examFinalStartedMs) < finalWindowMs
        ? examFinalStartedMs
        : null;
      const validFinalAttemptMs = attemptStartMs && (nowFinalMs - attemptStartMs) >= 0 && (nowFinalMs - attemptStartMs) < finalWindowMs
        ? attemptStartMs
        : null;
      const finalFallbackStartMs =
        (validFinalAttemptMs && (!validFinalExamMs || validFinalAttemptMs > validFinalExamMs))
          ? validFinalAttemptMs
          : (validFinalExamMs ?? attemptStartMs);
      const clock = getAuthoritativeExamClock(
        code,
        fallbackDur,
        finalFallbackStartMs,
        extraExtSec
      );

      return res.json({
        success: true,
        ...clock,
        time_extended_seconds: extraExtSec,
        ...(sessionEvicted ? { evicted: true, code: 'SESSION_EVICTED', message: 'Your exam session was opened on another device or browser tab.' } : {}),
        ...(syncedSections ? { section_timers: syncedSections, active_section: syncedSections.active_section } : {}),
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to read timer state' });
    }
  }
);

// POST /api/v1/exams/:examCode/control (lobby, pause, resume, stop) — server-authoritative lifecycle broadcast
router.post(
  '/v1/exams/:examCode/control',
  adminAuth,
  requireRole('super_admin', 'admin', 'inspector', 'college_admin'),
  async (req: Request, res: Response) => {
    try {
      const code = String(req.params.examCode || '').trim().toUpperCase();
      const action = String(req.body?.action || '').trim().toLowerCase();
      if (!code || !['lobby', 'pause', 'resume', 'stop'].includes(action)) {
        return res.status(400).json({
          success: false,
          error: 'Valid examCode and action (lobby | pause | resume | stop) are required',
        });
      }

      const nowIso = new Date().toISOString();
      const { data: curExam } = await supabase
        .from('exam_codes')
        .select('id, exam_code, duration_minutes, started_at, section_meta, status')
        .eq('exam_code', code)
        .maybeSingle();

      const socketSvc = await import('../services/socketService');
      socketSvc.syncExamClockFromDb(code, curExam);
      const { state } = await socketSvc.broadcastExamControlCommand(
        code,
        action as 'lobby' | 'pause' | 'resume' | 'stop',
        curExam ? {
          durationSeconds: Math.max(60, Number(curExam.duration_minutes || 60) * 60),
          startedAtMs: curExam.started_at ? new Date(curExam.started_at).getTime() : null,
        } : undefined
      );
      const persistMeta = socketSvc.getExamControlPersistMeta(code);
      const mergedSectionMeta = {
        ...(curExam?.section_meta && typeof curExam.section_meta === 'object' ? curExam.section_meta : {}),
        __control_state: persistMeta,
      };

      try {
        if (action === 'lobby') {
          await supabase.from('exam_codes').update({ is_active: true, is_launched: false, status: 'lobby', section_meta: mergedSectionMeta }).eq('exam_code', code);
        } else if (action === 'pause') {
          await supabase.from('exam_codes').update({ is_active: true, is_launched: true, status: 'paused', section_meta: mergedSectionMeta }).eq('exam_code', code);
        } else if (action === 'resume') {
          await supabase.from('exam_codes').update({ is_active: true, is_launched: true, status: 'live', section_meta: mergedSectionMeta }).eq('exam_code', code);
        } else if (action === 'stop') {
          await supabase.from('exam_codes').update({ is_launched: false, is_active: false, status: 'ended', end_time: nowIso, section_meta: mergedSectionMeta }).eq('exam_code', code);
        }
      } catch {
        // Fallback if optional status/section_meta columns differ in older schemas
        try {
          if (action === 'lobby') {
            await supabase.from('exam_codes').update({ is_active: true, is_launched: false }).eq('exam_code', code);
          } else if (action === 'resume') {
            await supabase.from('exam_codes').update({ is_active: true, is_launched: true }).eq('exam_code', code);
          } else if (action === 'stop') {
            await supabase.from('exam_codes').update({ is_launched: false, is_active: false, end_time: nowIso }).eq('exam_code', code);
          }
        } catch { }
      }

      invalidateExamCaches(code);

      // Immediately generate reports & finalize open attempts when admin stops the exam
      if (action === 'stop') {
        import('../services/autoSubmitService')
          .then(({ autoSubmitExpiredExamCodeAttempts }) => autoSubmitExpiredExamCodeAttempts(nowIso))
          .catch(() => {});
      }

      return res.json({
        success: true,
        exam_code: code,
        action,
        state,
        message: `Exam ${code} state updated to "${state}" across all connected terminals.`,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Control command failed' });
    }
  }
);

// POST /api/v1/exams/:examCode/reset-state (super_admin only)
router.post(
  '/v1/exams/:examCode/reset-state',
  adminAuth,
  requireRole('super_admin'),
  async (req: Request, res: Response) => {
  try {
    const code = ((req.params.examCode as string) || '').toUpperCase();
    const { resetExamStartedState } = await import('../services/socketService');
    resetExamStartedState(code);
    lobbyDbCache.delete(code);
    invalidateExamCaches(code);
    return res.json({ success: true, message: `Exam ${code} state reset` });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Reset failed' });
  }
});

// ─── INSTRUCTOR LOBBY STATS (High-Speed Memory Cached) ──────────────────────────
// GET /api/v1/exams/:examCode/lobby-stats
// Returns real-time enrolled / connected / pending counts + exam_started_state.
// Uses an in-memory TTL cache (2.5s) for database queries to prevent Supabase connection
// exhaustion when hundreds of concurrent students poll the waiting lobby simultaneously.
interface LobbyDbCacheEntry {
  enrolledCount: number;
  durationSec: number;
  examRowData: any;
  sectionBreakdown: Array<{
    section: string;
    questions: number;
    marks: number;
    mcqCount: number;
    codeCount: number;
  }>;
  dbWaitingList: Array<{
    hall_ticket_no: string;
    student_name: string;
    section: string;
    joined_at: string;
    status: string;
  }>;
  timestamp: number;
}
const lobbyDbCache = new Map<string, LobbyDbCacheEntry>();
const LOBBY_CACHE_TTL_MS = 2500;

router.get('/v1/exams/:examCode/lobby-stats', async (req: Request, res: Response) => {
  try {
    const code = ((req.params.examCode as string) || '').toUpperCase();
    const { getLobbyStats, getExamStartedState, getWaitingStudents } = await import('../services/socketService');
    // Socket stats are 100% in-memory and real-time
    const stats = getLobbyStats(code);
    const socketWaiting = getWaitingStudents(code).map((s) => ({
      hall_ticket_no: String(s.hallTicket || '').toUpperCase(),
      student_name: s.studentName || s.hallTicket,
      section: s.section || 'A',
      joined_at: new Date(s.joinedAt).toISOString(),
      status: 'waiting',
    }));

    // Real-time started state from memory (used to auto-unblock students who refreshed)
    const startedState = getExamStartedState(code);

    // Fetch enrolled count, exam metadata, and DB waiting attempts via short-lived cache
    const now = Date.now();
    const cached = lobbyDbCache.get(code);
    let enrolledCount = stats.enrolled;
    let durationSec = 3600;
    let examRowData: any = null;
    let sectionBreakdown: LobbyDbCacheEntry['sectionBreakdown'] = [];
    let dbWaitingList: LobbyDbCacheEntry['dbWaitingList'] = [];

    if (cached && now - cached.timestamp < LOBBY_CACHE_TTL_MS) {
      enrolledCount = cached.enrolledCount;
      durationSec = cached.durationSec;
      examRowData = cached.examRowData;
      sectionBreakdown = cached.sectionBreakdown;
      dbWaitingList = cached.dbWaitingList;
    } else {
      try {
        const [enrolled, examRow, waitingRows, questionMetaRows] = await Promise.all([
          supabase
            .from('exam_code_attempts')
            .select('id', { count: 'exact', head: true })
            .eq('exam_code', code),
          supabase
            .from('exam_codes')
            .select('id, college_id, exam_code, exam_name, subject, total_questions, total_marks, duration_minutes, start_time, is_active, is_launched, started_at, server_start_time, branch, passout_year, section_id, section_ids, passing_percentage, proctoring_enabled, max_violations, grace_period_seconds, section_meta')
            .eq('exam_code', code)
            .maybeSingle(),
          supabase
            .from('exam_code_attempts')
            .select('hall_ticket_no, student_name, status, override_reason, start_time, created_at')
            .eq('exam_code', code)
            .in('status', ['waiting_verification', 'in_lobby', 'waiting'])
            .order('created_at', { ascending: false })
            .limit(500),
          supabase
            .from('questions_ec')
            .select('id, section, topic, marks, question_type')
            .eq('exam_code', code),
        ]);

        examRowData = examRow.data;
        enrolledCount = Math.max(enrolled.count ?? stats.enrolled, socketWaiting.length);
        durationSec = ((examRow.data as any)?.duration_minutes || 60) * 60;

        // Build actual per-section exam format summary from exam questions (sorted 01..N, Essay = 0 marks)
        const secMap = new Map<string, { section: string; questions: number; marks: number; mcqCount: number; codeCount: number }>();
        for (const q of questionMetaRows.data || []) {
          const label = String((q as any).section || (q as any).module_name || (q as any).topic || 'General Assessment').trim() || 'General Assessment';
          if (!secMap.has(label)) {
            secMap.set(label, { section: label, questions: 0, marks: 0, mcqCount: 0, codeCount: 0 });
          }
          const entry = secMap.get(label)!;
          const qType = String((q as any).question_type || 'mcq').toLowerCase();
          const isEssay = qType === 'essay' || qType === 'writing' || qType === 'subjective';
          const isCode = qType === 'code' || qType === 'coding';
          const qMarks = isEssay ? 0 : (Number((q as any).marks) > 0 ? Number((q as any).marks) : 1);
          entry.questions += 1;
          entry.marks += qMarks;
          if (isCode) entry.codeCount += 1;
          else entry.mcqCount += 1;
        }
        sectionBreakdown = Array.from(secMap.values()).sort((a, b) =>
          a.section.localeCompare(b.section, undefined, { numeric: true, sensitivity: 'base' })
        );

        dbWaitingList = (waitingRows.data || []).map((w: any) => ({
          hall_ticket_no: String(w.hall_ticket_no || '').toUpperCase(),
          student_name: w.student_name || w.hall_ticket_no || 'Candidate',
          section: 'A',
          joined_at: w.start_time || w.created_at || new Date().toISOString(),
          status: w.status || 'waiting',
        }));

        // If exam was started in DB but memory cache was empty (e.g. server restart), restore startedState
        const wasStartedInDb = Boolean(
          examRow.data?.is_active &&
          (examRow.data?.is_launched || examRow.data?.started_at || (examRow.data as any)?.server_start_time)
        );
        if (!startedState && wasStartedInDb && examRow.data) {
          const rawStartMs = (examRow.data as any).server_start_time
            ? new Date((examRow.data as any).server_start_time).getTime()
            : examRow.data.started_at
              ? new Date(examRow.data.started_at).getTime()
              : new Date(examRow.data.start_time).getTime();
          const dbStartMs = Number.isFinite(rawStartMs) ? rawStartMs : Date.now();
          const { broadcastExamStarted } = await import('../services/socketService');
          await broadcastExamStarted({
            examCode: code,
            durationSeconds: durationSec,
            allowLateJoin: true,
            serverStartTime: dbStartMs,
          });
        }

        lobbyDbCache.set(code, {
          enrolledCount,
          durationSec,
          examRowData,
          sectionBreakdown,
          dbWaitingList,
          timestamp: now,
        });
      } catch {
        enrolledCount = cached ? cached.enrolledCount : stats.enrolled;
        durationSec = cached ? cached.durationSec : 3600;
        examRowData = cached ? cached.examRowData : null;
        sectionBreakdown = cached ? cached.sectionBreakdown : [];
        dbWaitingList = cached ? cached.dbWaitingList : [];
      }
    }

    // Merge live socket waiting students with DB waiting rows (exclude released/active/submitted students)
    const dbNonWaitingHts = new Set<string>();
    try {
      const { data: nonWaitRows } = await supabase
        .from('exam_code_attempts')
        .select('hall_ticket_no, status')
        .eq('exam_code', code)
        .not('status', 'in', '("waiting_verification","in_lobby","waiting")');
      for (const r of nonWaitRows || []) {
        const ht = String((r as any).hall_ticket_no || '').toUpperCase().trim();
        if (ht) dbNonWaitingHts.add(ht);
      }
    } catch { }

    const mergedMap = new Map<string, LobbyDbCacheEntry['dbWaitingList'][number]>();
    for (const item of dbWaitingList) {
      if (item.hall_ticket_no) mergedMap.set(item.hall_ticket_no, item);
    }
    for (const item of socketWaiting) {
      if (item.hall_ticket_no && !dbNonWaitingHts.has(item.hall_ticket_no)) {
        mergedMap.set(item.hall_ticket_no, item);
      }
    }
    const waitingList = Array.from(mergedMap.values());

    const totalActualQ = sectionBreakdown.reduce((acc, s) => acc + s.questions, 0);
    const totalActualMarks = sectionBreakdown.reduce((acc, s) => acc + s.marks, 0);

    const dbStartedFallback = (() => {
      const r: any = examRowData;
      if (!r || !r.is_active) return null;
      if (!r.is_launched && !r.started_at && !r.server_start_time) return null;
      const ms = r.server_start_time
        ? new Date(r.server_start_time).getTime()
        : r.started_at
          ? new Date(r.started_at).getTime()
          : r.start_time
            ? new Date(r.start_time).getTime()
            : NaN;
      if (!Number.isFinite(ms)) return null;
      return {
        exam_id: code,
        server_start_time: ms,
        duration_seconds: durationSec,
        allow_late_join: true,
      };
    })();
    const finalStartedState = getExamStartedState(code) || startedState || dbStartedFallback;
    const rawSections = (examRowData as any)?.section_ids || ((examRowData as any)?.section_id ? [(examRowData as any)?.section_id] : ['A']);
    const targetSections = Array.isArray(rawSections) && rawSections.length > 0 ? rawSections : ['A'];

    const adminUser = verifyOptionalAdmin(req);

    res.json({
      success: true,
      exam_code: code,
      college_id: adminUser ? ((examRowData as any)?.college_id || null) : null,
      exam_name: (examRowData as any)?.exam_name || code,
      subject: (examRowData as any)?.subject || 'Core Curriculum',
      total_questions: totalActualQ || (examRowData as any)?.total_questions || 0,
      total_marks: totalActualMarks || (examRowData as any)?.total_marks || 100,
      passing_percentage: (examRowData as any)?.passing_percentage || 40,
      proctoring_enabled: (examRowData as any)?.proctoring_enabled !== false,
      max_violations: Number((examRowData as any)?.max_violations) > 0 ? Number((examRowData as any).max_violations) : 3,
      proctoring_config: resolveExamProctoringConfig(examRowData as any),
      branch: (examRowData as any)?.branch || 'CSE',
      passout_year: (examRowData as any)?.passout_year || 2026,
      sections: targetSections,
      exam_sections: sectionBreakdown,
      enrolled: Math.max(enrolledCount, waitingList.length),
      connected: Math.max(stats.connected, waitingList.length),
      queue_count: waitingList.length,
      pending: Math.max(0, Math.max(enrolledCount, waitingList.length) - Math.max(stats.connected, waitingList.length)),
      duration_seconds: durationSec,
      waiting_students: adminUser ? waitingList.slice(0, 50) : [],
      // Exam started state — null if not yet started
      exam_started: finalStartedState
        ? {
            exam_id: finalStartedState.exam_id,
            server_start_time: finalStartedState.server_start_time,
            duration_seconds: finalStartedState.duration_seconds,
            allow_late_join: finalStartedState.allow_late_join,
            elapsed_seconds: Math.floor((Date.now() - finalStartedState.server_start_time) / 1000),
            remaining_seconds: Math.max(
              0,
              finalStartedState.duration_seconds - Math.floor((Date.now() - finalStartedState.server_start_time) / 1000)
            ),
          }
        : null,
    });
  } catch (_err) {
    res.json({
      success: true,
      exam_code: ((req.params.examCode as string) || '').toUpperCase(),
      enrolled: 0,
      connected: 0,
      queue_count: 0,
      pending: 0,
      duration_seconds: 3600,
      exam_started: null,
    });
  }
});


export default router;

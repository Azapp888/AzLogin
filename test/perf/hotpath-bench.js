#!/usr/bin/env node
/**
 * hotpath-bench.js - reproducible hot-path benchmark (AzLogin refactor contract)
 *
 * Measures the JSON storage hot paths through the real module entry points and
 * the real HTTP stack, on a temporary DATA_DIR filled with deterministic
 * synthetic data. No external network is used: the backend and frontend are
 * started with node on 127.0.0.1 with dynamic free ports.
 *
 * Modes:
 *   --mode=baseline   measure and write audit/optimization/baseline.json
 *   --mode=candidate  measure and print the comparison against the baseline
 *   --mode=assert     measure and exit 1 unless the contract is met:
 *                       model layer  : ops/s >= baseline ops/s * 100 (each of
 *                                      Session.findBySessionToken, User.findById,
 *                                      User.findByEmail)
 *                       HTTP protected: p95 <= baseline p95 / 5
 *                       HTTP health   : p95 <= baseline p95 * 1.20 (no regression)
 *   --baseline=<file> use a specific baseline file (default audit/optimization/baseline.json)
 *   --seed=<n>        fixture seed (default 20261223, must be stable across modes)
 *   --quick           smaller fixture (only for smoke-testing this script)
 *   --json-only       print only the JSON document
 *
 * Fixture (fixed, see REQUIREMENTS.md §4): 5000 users, 10000 sessions,
 * 5000 email-verification rows, 20000 user-log rows, 500 oauth-authorization rows.
 *
 * Method: warmup then fixed-duration samples per operation; latency percentiles
 * (p50/p95/p99) come from per-operation samples (hrtime), ops/s from the number
 * of completed operations divided by the sample window. The bench prints the
 * fixture size, warmup, sample counts and RSS so a run can be reproduced and
 * compared.
 *
 * Exit codes: 0 ok, 1 assertion failed, 2 usage / environment error.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_DEFAULT = path.join(ROOT, 'audit', 'optimization', 'baseline.json');

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = { mode: null, baseline: BASELINE_DEFAULT, seed: 20261223, quick: false, jsonOnly: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--quick') opts.quick = true;
    else if (arg === '--json-only') opts.jsonOnly = true;
    else if (arg.startsWith('--mode=')) opts.mode = arg.slice('--mode='.length);
    else if (arg.startsWith('--baseline=')) opts.baseline = path.resolve(arg.slice('--baseline='.length));
    else if (arg.startsWith('--seed=')) opts.seed = Number(arg.slice('--seed='.length));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!['baseline', 'candidate', 'assert'].includes(opts.mode)) {
    throw new Error('--mode is required and must be baseline|candidate|assert');
  }
  if (!Number.isFinite(opts.seed)) throw new Error('--seed must be a number');
  return opts;
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) - same fixture on every run and machine
// ---------------------------------------------------------------------------
function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hex(rand, bytes) {
  let s = '';
  for (let i = 0; i < bytes; i++) s += Math.floor(rand() * 256).toString(16).padStart(2, '0');
  return s;
}

function isoDaysFromNow(days) {
  return new Date(Date.now() + days * 86400000).toISOString();
}

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------
const FIXTURE = {
  users: 5000,
  sessions: 10000,
  emailVerifications: 5000,
  userLogs: 20000,
  oauthAuthorizations: 500
};
const FIXTURE_QUICK = { users: 200, sessions: 400, emailVerifications: 100, userLogs: 200, oauthAuthorizations: 20 };

// Stable probe keys: the last seeded row of each collection (worst case scan),
// so the fixture size can change without changing how probes are built.
function makeProbe(size) {
  const lastUser = size.users - 1;
  return {
    userId: 1000000 + lastUser,
    email: `user${lastUser}@bench.local`,
    session: 'bench_session_probe_' + 'a'.repeat(32)
  };
}

function buildFixture(dataDir, seed, size, probe) {
  const rand = rng(seed);
  const nowIso = new Date().toISOString();
  fs.mkdirSync(dataDir, { recursive: true });

  const users = [];
  for (let i = 0; i < size.users; i++) {
    users.push({
      id: 1000000 + i,
      account: `user${i}`,
      email: `user${i}@bench.local`,
      phone: null,
      password_hash: '$2a$12$' + hex(rand, 22),   // shaped like bcrypt, never verified
      nickname: `Bench User ${i}`,
      avatar_url: null,
      status: 1,
      failed_login_count: 0,
      locked_until: null,
      role: i === 0 ? 'admin' : 'user',
      created_at: nowIso,
      updated_at: nowIso
    });
  }

  const sessions = [];
  for (let i = 0; i < size.sessions; i++) {
    sessions.push({
      id: i + 1,
      user_id: 1000000 + (i % size.users),
      session_token: i === size.sessions - 1 ? probe.session : `bench_session_${i}_` + hex(rand, 16),
      refresh_token: `bench_refresh_${i}_` + hex(rand, 16),
      device_info: 'bench',
      ip_address: '127.0.0.1',
      site: 'bench',
      expires_at: isoDaysFromNow(7),
      refresh_expires_at: isoDaysFromNow(30),
      revoked: false,
      created_at: nowIso,
      updated_at: nowIso
    });
  }

  const verifications = [];
  for (let i = 0; i < size.emailVerifications; i++) {
    verifications.push({
      id: i + 1, email: `pending${i}@bench.local`, code_hash: hex(rand, 32),
      attempts: 0, expires_at: isoDaysFromNow(1), created_at: nowIso
    });
  }

  const logs = [];
  for (let i = 0; i < size.userLogs; i++) {
    logs.push({
      id: i + 1, user_id: 1000000 + (i % size.users), action: i % 2 ? 'login' : 'register',
      site: 'bench', ip_address: '127.0.0.1', user_agent: 'bench', details: null, created_at: nowIso
    });
  }

  const authorizations = [];
  for (let i = 0; i < size.oauthAuthorizations; i++) {
    authorizations.push({
      id: i + 1, user_id: 1000000 + (i % size.users), client_id: `cl_bench_${i}`,
      scope: 'read', app_name: `Bench App ${i}`, app_logo_url: null, app_description: null,
      authorized_at: nowIso, last_authorized_at: nowIso
    });
  }

  const write = (name, value) => fs.writeFileSync(path.join(dataDir, `${name}.json`), JSON.stringify(value, null, 2), 'utf8');
  write('users', users);
  write('sessions', sessions);
  write('email_verifications', verifications);
  write('user_logs', logs);
  write('oauth_authorizations', authorizations);
  for (const empty of ['authorization_codes', 'clients', 'revoked_tokens']) write(empty, []);

  return {
    users: users.length, sessions: sessions.length, email_verifications: verifications.length,
    user_logs: logs.length, oauth_authorizations: authorizations.length,
    bytes: fs.readdirSync(dataDir).reduce((s, f) => s + fs.statSync(path.join(dataDir, f)).size, 0)
  };
}

// ---------------------------------------------------------------------------
// Measurement helpers
// ---------------------------------------------------------------------------
function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarizeLatencies(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((s, x) => s + x, 0);
  return {
    samples: sorted.length,
    mean_ms: round(sum / sorted.length),
    p50_ms: round(percentile(sorted, 50)),
    p95_ms: round(percentile(sorted, 95)),
    p99_ms: round(percentile(sorted, 99)),
    min_ms: round(sorted[0]),
    max_ms: round(sorted[sorted.length - 1])
  };
}

function round(x) {
  if (x === null || x === undefined) return null;
  return Math.round(x * 1000) / 1000;
}

/**
 * Measure a synchronous or async operation: warmup first, then a fixed
 * duration of samples. Returns ops/s and latency percentiles.
 */
async function measure(fn, { warmupMs = 300, durationMs = 1500 } = {}) {
  // Warmup (JIT, filesystem cache, module-level state).
  const warmEnd = process.hrtime.bigint() + BigInt(warmupMs) * 1000000n;
  while (process.hrtime.bigint() < warmEnd) await fn();

  const samples = [];
  const start = process.hrtime.bigint();
  const end = start + BigInt(durationMs) * 1000000n;
  let now = process.hrtime.bigint();
  while (now < end) {
    const t0 = process.hrtime.bigint();
    await fn();
    const t1 = process.hrtime.bigint();
    samples.push(Number(t1 - t0) / 1e6);
    now = t1;
  }
  const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
  return {
    ops: samples.length,
    ops_per_sec: round(samples.length / elapsedSec),
    duration_ms: round(elapsedSec * 1000),
    latency: summarizeLatencies(samples)
  };
}

// ---------------------------------------------------------------------------
// Model layer (real module entry points; a future unified layout can keep a
// compatibility facade at the same require path)
// ---------------------------------------------------------------------------
async function measureModels(probe) {
  const Session = require(path.join(ROOT, 'models-json', 'Session'));
  const User = require(path.join(ROOT, 'models-json', 'User'));

  // Sanity: the probes must really hit seeded rows, otherwise a fast miss would
  // look like a speedup.
  const s = Session.findBySessionToken(probe.session);
  if (!s || s.session_token !== probe.session) throw new Error('fixture check failed: Session.findBySessionToken miss');
  const u1 = User.findById(probe.userId);
  if (!u1 || u1.id !== probe.userId) throw new Error('fixture check failed: User.findById miss');
  const u2 = User.findByEmail(probe.email);
  if (!u2 || u2.email !== probe.email) throw new Error('fixture check failed: User.findByEmail miss');

  return {
    'Session.findBySessionToken': await measure(() => Session.findBySessionToken(probe.session)),
    'User.findById': await measure(() => User.findById(probe.userId)),
    'User.findByEmail': await measure(() => User.findByEmail(probe.email))
  };
}

// ---------------------------------------------------------------------------
// HTTP layer: real backend (server-json.js) + real frontend proxy
// (server-frontend.js) on dynamic free ports, temporary DATA_DIR.
// ---------------------------------------------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

function spawnNode(args, env, log) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { log.text += d.toString(); });
  child.stderr.on('data', d => { log.text += d.toString(); });
  return child;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  const exited = new Promise(resolve => child.once('exit', resolve));
  const timer = new Promise(resolve => setTimeout(resolve, 3000));
  await Promise.race([exited, timer]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

/**
 * Drive HTTP requests with a fixed concurrency and record latency percentiles.
 * Each request is a real round trip through the frontend proxy to the backend.
 */
async function httpLoad(url, { headers = {}, concurrency = 8, requests = 400, warmup = 40 } = {}) {
  // server-json.js rate-limits /api/ to 60 requests/minute per client IP.
  // The benchmark is not about rate limiting, so each worker presents its own
  // X-Forwarded-For address (the frontend proxy appends its own hop and the
  // backend runs with TRUST_PROXY=1, exactly like a deployment behind a proxy).
  // This keeps every bucket far below the limit without touching production code.
  // Every request uses a fresh source address so no rate-limit bucket fills up.
  let ipCounter = 0;
  const hdrsFor = () => {
    const hdrs = { ...headers };
    if (headers['X-Forwarded-For']) {
      const n = ipCounter++;
      hdrs['X-Forwarded-For'] = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${(n & 255) || 1}`;
    }
    return hdrs;
  };
  async function one() {
    const t0 = process.hrtime.bigint();
    const res = await fetch(url, { headers: hdrsFor() });
    await res.arrayBuffer();
    const t1 = process.hrtime.bigint();
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return Number(t1 - t0) / 1e6;
  }
  for (let i = 0; i < warmup; i++) await one();

  const samples = [];
  const start = process.hrtime.bigint();
  let next = 0;
  async function worker() {
    while (next < requests) {
      next++;
      samples.push(await one());
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
  return {
    concurrency,
    requests: samples.length,
    ops_per_sec: round(samples.length / elapsedSec),
    duration_ms: round(elapsedSec * 1000),
    latency: summarizeLatencies(samples)
  };
}

async function measureHttp(dataDir, probe) {
  const backendPort = await freePort();
  const frontendPort = await freePort();
  const jwtSecret = 'bench_' + 'f'.repeat(60);
  const backendLog = { text: '' };
  const frontendLog = { text: '' };
  const backend = spawnNode(['server-json.js'], {
    PORT: String(backendPort), DATA_DIR: dataDir, JWT_SECRET: jwtSecret,
    // TRUST_PROXY=2 so the client address in X-Forwarded-For (set per request by
    // the load driver) is the rate-limit key; with the default of 1 the key is the
    // frontend proxy hop and a single 60/min bucket would throttle the run.
    TRUST_PROXY: '2', CORS_ORIGINS: '', NODE_ENV: 'bench'
  }, backendLog);
  const frontend = spawnNode(['server-frontend.js'], {
    FRONTEND_PORT: String(frontendPort), BACKEND_URL: `http://127.0.0.1:${backendPort}`, NODE_ENV: 'bench'
  }, frontendLog);

  try {
    const base = `http://127.0.0.1:${frontendPort}`;
    if (!await waitFor(`${base}/api/health`, 20000)) throw new Error('backend/frontend did not start: ' + backendLog.text + frontendLog.text);
    const health = await httpLoad(`${base}/api/health`, { headers: { 'X-Forwarded-For': '10.0.0.1' } });
    const protectedRead = await httpLoad(`${base}/api/auth/profile`, {
      headers: { Cookie: `session_token=${probe.session}`, 'X-Forwarded-For': '10.0.0.1' }
    });
    // Sanity: a protected read must really be authenticated (a 401 would be fast
    // for the wrong reason).
    const check = await fetch(`${base}/api/auth/profile`, { headers: { Cookie: `session_token=${probe.session}` } });
    if (check.status !== 200) throw new Error(`protected read returned ${check.status}, expected 200 (fixture/session mismatch)`);
    return {
      base_url: base,
      health: { endpoint: 'GET /api/health', ...health },
      protected_read: { endpoint: 'GET /api/auth/profile (session cookie)', ...protectedRead }
    };
  } finally {
    await stopChild(frontend);
    await stopChild(backend);
  }
}

// ---------------------------------------------------------------------------
// Comparison / assertion
// ---------------------------------------------------------------------------
function ratio(candidate, baseline) {
  if (!baseline || baseline <= 0) return null;
  return round(candidate / baseline);
}

function compare(current, baseline) {
  const rows = [];
  for (const name of Object.keys(current.model)) {
    const b = baseline && baseline.model && baseline.model[name];
    const c = current.model[name];
    rows.push({
      metric: `model:${name}`, unit: 'ops_per_sec',
      baseline: b ? b.ops_per_sec : null, current: c.ops_per_sec,
      speedup: b ? ratio(c.ops_per_sec, b.ops_per_sec) : null,
      requirement: '>= 100x',
      pass: b ? c.ops_per_sec >= b.ops_per_sec * 100 : null
    });
  }
  for (const key of ['health', 'protected_read']) {
    const b = baseline && baseline.http && baseline.http[key];
    const c = current.http[key];
    rows.push({
      metric: `http:${key}`, unit: 'p95_ms', lower_is_better: true,
      baseline: b ? b.latency.p95_ms : null, current: c.latency.p95_ms,
      improvement: b ? ratio(b.latency.p95_ms, c.latency.p95_ms) : null,
      requirement: key === 'protected_read' ? '>= 5x p95 improvement' : 'no regression (p95 <= 1.2x baseline)',
      pass: b ? (key === 'protected_read' ? c.latency.p95_ms <= b.latency.p95_ms / 5 : c.latency.p95_ms <= b.latency.p95_ms * 1.2) : null
    });
  }
  return rows;
}

function envInfo() {
  return {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cpus: os.cpus().length,
    cpu_model: (os.cpus()[0] || {}).model || null,
    total_mem_mb: Math.round(os.totalmem() / 1048576)
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`hotpath-bench: ${e.message}`);
    return 2;
  }
  if (opts.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n/, '').replace(/^\/\*\*?/, ''));
    return 0;
  }

  const size = opts.quick ? FIXTURE_QUICK : FIXTURE;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-bench-'));
  const cleanup = () => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } };
  process.on('exit', cleanup);

  const log = (...a) => { if (!opts.jsonOnly) console.error(...a); };

  try {
    log('[bench] building fixture ...');
    // models-json/db.js resolves DATA_DIR when it is first required, so it must
    // be set before any model module is loaded.
    process.env.DATA_DIR = dataDir;
    const probe = makeProbe(size);
    const fixture = buildFixture(dataDir, opts.seed, size, probe);

    log('[bench] measuring model layer ...');
    const model = await measureModels(probe);
    log('[bench] measuring HTTP layer ...');
    const http = await measureHttp(dataDir, probe);

    const mem = process.memoryUsage();
    const result = {
      tool: 'hotpath-bench',
      version: 1,
      generated_at: new Date().toISOString(),
      seed: opts.seed,
      fixture,
      probe,
      method: {
        model: 'synchronous calls into models-json/<Model> on the real DATA_DIR; warmup 300ms then 1500ms of samples',
        http: 'real server-json.js + server-frontend.js on dynamic ports; 40 warmup requests then 400 requests at concurrency 8; latency per request via hrtime',
        percentiles: 'nearest-rank over per-operation samples'
      },
      env: envInfo(),
      mem_rss_mb: Math.round(mem.rss / 1048576),
      model,
      http
    };

    if (opts.mode === 'baseline') {
      fs.mkdirSync(path.dirname(opts.baseline), { recursive: true });
      fs.writeFileSync(opts.baseline, JSON.stringify(result, null, 2), 'utf8');
      log(`[bench] baseline written to ${opts.baseline}`);
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }

    if (!fs.existsSync(opts.baseline)) {
      console.error(`hotpath-bench: baseline file not found: ${opts.baseline} (run --mode=baseline first)`);
      return 2;
    }
    const baseline = JSON.parse(fs.readFileSync(opts.baseline, 'utf8'));
    const comparison = compare(result, baseline);
    const output = { ...result, baseline_file: path.relative(ROOT, opts.baseline).split(path.sep).join('/'), comparison };
    console.log(JSON.stringify(output, null, 2));

    if (opts.mode === 'candidate') return 0;

    // assert
    const failed = comparison.filter(r => r.pass === false);
    const notComparable = comparison.filter(r => r.pass === null);
    if (notComparable.length) {
      console.error(`hotpath-bench: FAIL - baseline is missing metrics: ${notComparable.map(r => r.metric).join(', ')}`);
      return 1;
    }
    if (failed.length) {
      console.error(`hotpath-bench: FAIL - ${failed.length} requirement(s) not met:`);
      for (const f of failed) console.error(`  - ${f.metric}: baseline=${f.baseline} current=${f.current} (${f.requirement})`);
      return 1;
    }
    console.error(`hotpath-bench: PASS - all ${comparison.length} requirements met`);
    return 0;
  } catch (e) {
    console.error('hotpath-bench: error:', e && e.stack || e);
    return 2;
  } finally {
    cleanup();
  }
}

main().then(code => { process.exitCode = code; });

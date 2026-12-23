#!/usr/bin/env node
/**
 * count-loc.js - production physical line counter (AzLogin refactor contract)
 *
 * Physical lines are counted the way `wc -l` counts them: the number of LF
 * terminated lines in a file, i.e. the number of '\n' bytes (a trailing newline
 * terminates the last line, it does not open an extra empty one).  Files are
 * scanned as raw bytes so that the result is independent of the OS, the
 * terminal code page and the Node version.
 *
 * Scopes (fixed globs, see audit/optimization/REQUIREMENTS.md §3):
 *   backend  = server*.js + start-all.js + app.js (if present)
 *              + routes*\/, models*\/, middleware\/, utils\/, config\/   (.js/.html/.css/.svg)
 *   frontend = public\/**                                         (.js/.html/.css/.svg, uploads excluded)
 *   all      = backend + frontend
 *
 * Excluded everywhere: node_modules, data, test, audit, uploads, design/release
 * documents, media files (only .js/.html/.css/.svg are ever counted).
 *
 * Usage:
 *   node test/perf/count-loc.js                       # JSON report, all scopes
 *   node test/perf/count-loc.js --scope=backend       # JSON report for one scope
 *   node test/perf/count-loc.js --list                # also print every file
 *   node test/perf/count-loc.js --max=5198            # assert (defaults to --scope=all)
 *   node test/perf/count-loc.js --scope=backend --max=3125
 *
 * --max=N exits with code 1 when the measured line count is above N.
 * Exit codes: 0 ok, 1 budget exceeded, 2 usage / environment error.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

// Fixed production file set. Directories are matched with the routes*/ models*
// prefixes used by the contract, so a consolidated layout (app.js, one routes/
// dir, one models/ dir, ...) is still counted without editing this script.
const BACKEND_ROOT_FILES = [/^server.*\.js$/, /^start-all\.js$/, /^app\.js$/];
const BACKEND_DIR_PREFIXES = ['routes', 'models'];
const BACKEND_DIRS_EXACT = ['middleware', 'utils', 'config'];
const EXTENSIONS = new Set(['.js', '.html', '.css', '.svg']);
const FRONTEND_ROOT = 'public';

// Budgets frozen by the task contract (audit/optimization/REQUIREMENTS.md §3).
// Revised (t9): the goal is a real 50% cut of the true physical baseline
// (10397 -> 5198). The earlier 4743/2660 came from a distorted PowerShell line
// count (9486); see REQUIREMENTS.md §3.2 and the revision log in §9.
const BUDGETS = { backend: 3125, frontend: 2082, all: 5198 };
// True physical baseline at the start of the refactor (HEAD f1ca917, 2026-12-23),
// measured with this script's LF byte count. An older note in the task contract
// recorded 5321/4165/9486 from a legacy PowerShell pipeline; the true values are
// kept here, see REQUIREMENTS.md §3.2.
const CONTRACT_REFERENCE = { backend: 5928, frontend: 4469, all: 10397 };

function parseArgs(argv) {
  const opts = { scope: 'all', max: null, list: false, json: true, help: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--list') opts.list = true;
    else if (arg.startsWith('--scope=')) opts.scope = arg.slice('--scope='.length);
    else if (arg.startsWith('--max=')) {
      const raw = arg.slice('--max='.length);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) throw new Error(`--max 需要非负整数,收到 "${raw}"`);
      opts.max = n;
    } else throw new Error(`未知参数: ${arg}`);
  }
  if (!['all', 'backend', 'frontend'].includes(opts.scope)) {
    throw new Error(`--scope 只能是 all|backend|frontend,收到 "${opts.scope}"`);
  }
  return opts;
}

function countLines(file) {
  const buf = fs.readFileSync(file);
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) n++;
  return n;
}

function collectFiles(dir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'uploads' || e.name === 'node_modules') continue; // excluded subtrees
      collectFiles(full, out);
    } else if (e.isFile() && EXTENSIONS.has(path.extname(e.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

function backendFiles() {
  const files = [];
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isFile() && BACKEND_ROOT_FILES.some(re => re.test(e.name))) files.push(path.join(ROOT, e.name));
    if (e.isDirectory()) {
      const matches = BACKEND_DIR_PREFIXES.some(p => e.name.startsWith(p)) || BACKEND_DIRS_EXACT.includes(e.name);
      // Exclude non-production dirs even if a future dir name starts with routes/models.
      if (matches && e.name !== 'node_modules' && e.name !== 'test' && e.name !== 'data') {
        collectFiles(path.join(ROOT, e.name), files);
      }
    }
  }
  return files.sort();
}

function frontendFiles() {
  const dir = path.join(ROOT, FRONTEND_ROOT);
  if (!fs.existsSync(dir)) return [];
  return collectFiles(dir, []).sort();
}

function summarize(files) {
  const rel = f => path.relative(ROOT, f).split(path.sep).join('/');
  const perFile = files.map(f => ({ file: rel(f), lines: countLines(f) }));
  return {
    files: perFile.length,
    lines: perFile.reduce((s, x) => s + x.lines, 0),
    perFile
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`count-loc: ${e.message}`);
    return 2;
  }
  if (opts.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n/, '').replace(/^\/\*\*?/, ''));
    return 0;
  }

  let backend, frontend;
  try {
    backend = summarize(backendFiles());
    frontend = summarize(frontendFiles());
  } catch (e) {
    console.error(`count-loc: 统计失败: ${e.message}`);
    return 2;
  }
  const scopes = {
    backend: { files: backend.files, lines: backend.lines, perFile: backend.perFile },
    frontend: { files: frontend.files, lines: frontend.lines, perFile: frontend.perFile },
    all: {
      files: backend.files + frontend.files,
      lines: backend.lines + frontend.lines,
      perFile: [...backend.perFile, ...frontend.perFile]
    }
  };

  const selected = scopes[opts.scope];
  const budget = BUDGETS[opts.scope];
  // True physical baseline at the start of the refactor (this script's own
  // method). An older contract note recorded 5321/4165/9486 from a legacy
  // PowerShell pipeline, which is why the budgets were revised; see
  // REQUIREMENTS.md §3.2 and the revision log in §9.
  const contractReference = CONTRACT_REFERENCE[opts.scope];
  const report = {
    tool: 'count-loc',
    method: 'physical lines = LF count (wc -l semantics), raw bytes',
    root: ROOT,
    scope: opts.scope,
    measured: { scope: opts.scope, files: selected.files, lines: selected.lines },
    contractReference,
    budget,
    reductionTargetPct: 50,
    allScopes: {
      backend: scopes.backend.lines,
      frontend: scopes.frontend.lines,
      all: scopes.all.lines
    },
    budgets: BUDGETS
  };

  if (opts.max !== null) {
    report.assert = { max: opts.max, actual: selected.lines, pass: selected.lines <= opts.max };
  }
  if (opts.list) report.files = selected.perFile;

  console.log(JSON.stringify(report, null, 2));

  if (opts.max !== null && selected.lines > opts.max) {
    console.error(`count-loc: FAIL scope=${opts.scope} lines=${selected.lines} > max=${opts.max}`);
    return 1;
  }
  if (opts.max !== null) {
    console.error(`count-loc: PASS scope=${opts.scope} lines=${selected.lines} <= max=${opts.max}`);
  }
  return 0;
}

process.exitCode = main();

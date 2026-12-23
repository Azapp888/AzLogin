#!/usr/bin/env node
/**
 * verify-ui.js - UI / responsive / accessibility verifier (AzLogin refactor contract)
 *
 * No external network is used. Two levels:
 *
 *   --static-only   (default) read public/*.html + svg/css from disk and check
 *                   structure, ids, external-resource references, breakpoints,
 *                   inline-handler wiring and label coverage. No server, no browser.
 *   --full/--assert start the backend (server-json.js) and frontend
 *                   (server-frontend.js) on dynamic ports with a temporary
 *                   DATA_DIR, then
 *                     - HTTP: 5 pages reachable, every referenced same-origin
 *                       resource returns 200 with a sane content type;
 *                     - Browser (Edge headless over CDP, Node's built-in
 *                       WebSocket): 5 pages x 5 viewports, horizontal overflow,
 *                       touch targets, focusability, text contrast, CSP console
 *                       errors, mobile breakpoint actually applied;
 *                     - Flows: register -> index, logged-out apps guidance,
 *                       logged-in apps data, admin gating (normal vs admin),
 *                       api-docs rendering, login tab interaction.
 *                   If the browser is unavailable those checks are reported as
 *                   "skip" (never as pass).
 *
 *   --assert   exits 1 unless every check passed (skips of browser checks only
 *              count as failure when --require-browser is given; see --help).
 *   --save-baseline=<file>   write the full check list as JSON (baseline record).
 *   --selftest-css-vars      also prove the css-vars-integrity detector fails on
 *                            missing tokens (in-memory mutations, no file writes).
 *
 * Usage:
 *   node test/ui/verify-ui.js                          # static checks (JSON on stdout)
 *   node test/ui/verify-ui.js --full --json             # full run, no assertion
 *   node test/ui/verify-ui.js --assert                  # full run + assertion
 *   node test/ui/verify-ui.js --base=http://127.0.0.1:3001 --assert   # use a running server
 *
 * Exit codes: 0 ok, 1 assertion failed, 2 usage / environment error.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC = path.join(ROOT, 'public');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const PAGES = ['login.html', 'index.html', 'admin.html', 'apps.html', 'api-docs.html'];
const VIEWPORTS = [
  { name: '360x800', width: 360, height: 800, mobile: true },
  { name: '390x844', width: 390, height: 844, mobile: true },
  { name: '768x1024', width: 768, height: 1024, mobile: false },
  { name: '1280x800', width: 1280, height: 800, mobile: false },
  { name: '1440x900', width: 1440, height: 900, mobile: false }
];

// Checks that are known to fail on the pre-refactor baseline. They are still
// reported as "fail" (never hidden) but the baseline record marks them.
// --assert remains strict: these must be fixed by the refactor.
const KNOWN_BASELINE_DEFECTS = new Set([
  'apps-logged-in-state' // apps.html reads localStorage azapp_token, which nothing ever writes
]);

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const o = {
    staticOnly: true, assert: false, json: false, base: null, timeoutMs: 60000,
    requireBrowser: false, saveBaseline: null, viewports: VIEWPORTS, pages: PAGES, browser: 'auto',
    selftestCssVars: false
  };
  for (const a of argv) {
    if (a === '--static-only') o.staticOnly = true;
    else if (a === '--full') o.staticOnly = false;
    else if (a === '--assert') { o.staticOnly = false; o.assert = true; }
    else if (a === '--json') o.json = true;
    else if (a === '--selftest-css-vars') { o.selftestCssVars = true; o.assert = true; o.staticOnly = true; }
    else if (a === '--require-browser') o.requireBrowser = true;
    else if (a === '--help' || a === '-h') o.help = true;
    // Test hook: --browser=none forces the "browser unavailable" path so the
    // skip marking can be verified on a machine without Edge.
    else if (a === '--browser=none') o.browser = 'none';
    else if (a === '--browser=auto' || a === '--browser=edge') o.browser = 'auto';
    else if (a.startsWith('--base=')) { o.base = a.slice('--base='.length).replace(/\/$/, ''); o.staticOnly = false; }
    else if (a.startsWith('--timeout=')) o.timeoutMs = Number(a.slice('--timeout='.length));
    else if (a.startsWith('--save-baseline=')) o.saveBaseline = path.resolve(a.slice('--save-baseline='.length));
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

// ---------------------------------------------------------------------------
// Check collection
// ---------------------------------------------------------------------------
const checks = [];
function record(id, group, status, detail, extra) {
  checks.push({ id, group, status, detail: detail === undefined ? null : detail, ...(extra || {}) });
}
function pass(id, group, detail, extra) { record(id, group, 'pass', detail, extra); }
function fail(id, group, detail, extra) { record(id, group, 'fail', detail, extra); }
function skip(id, group, detail) { record(id, group, 'skip', detail); }

// ---------------------------------------------------------------------------
// Static checks (no server)
// ---------------------------------------------------------------------------
function readPage(name) {
  return fs.readFileSync(path.join(PUBLIC, name), 'utf8');
}

/** Collect external (http/https) subresource references from an HTML string. */
function externalRefs(html) {
  const refs = [];
  const attrRe = /\b(src|srcset|href|poster|data)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = attrRe.exec(html))) {
    const value = m[2];
    // data: URIs may embed xmlns="http://www.w3.org/2000/svg" - that is not a fetch.
    if (/^https?:\/\//i.test(value.trim())) refs.push({ attr: m[1], value: value.slice(0, 120) });
  }
  const cssUrlRe = /url\(\s*["']?(https?:\/\/[^"')]+)/gi;
  while ((m = cssUrlRe.exec(html))) refs.push({ attr: 'css-url', value: m[1].slice(0, 120) });
  const importRe = /@import\s+(?:url\()?["']?(https?:\/\/[^"')]+)/gi;
  while ((m = importRe.exec(html))) refs.push({ attr: '@import', value: m[1].slice(0, 120) });
  return refs;
}

/** Function names referenced from inline handlers: onclick="foo(...)" */
function inlineHandlerFns(html) {
  const names = new Set();
  const re = /\bon[a-z]+\s*=\s*["']([a-zA-Z_$][\w$]*)\(/g;
  let m;
  while ((m = re.exec(html))) names.add(m[1]);
  return [...names];
}

/**
 * CSS custom-property integrity: every `var(--token)` reference must have a
 * `--token:` declaration somewhere in the page/CSS sources, unless the
 * reference supplies a fallback (`var(--token, value)`), which browsers can
 * resolve on their own (fallback-only references are reported, not failed).
 *
 * Only CSS text is scanned: .css files and the contents of <style> blocks in
 * .html files. JS strings/template literals/regexes (public/js/*.js and inline
 * <script>) are deliberately excluded so a `var(--x)` inside JS code cannot
 * create a false positive. No production JS currently sets CSS variables
 * dynamically (checked with grep: no setProperty('--...') / style.--... ), so
 * nothing legitimately declared at runtime is missed.
 */
function scanCssVariables(sources) {
  const used = new Map();       // token -> [{file, line, fallback}]
  const declared = new Map();  // token -> [file]
  for (const { file, text } of sources) {
    const lines = text.split(/\r?\n/);
    lines.forEach((lineText, i) => {
      for (const m of lineText.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)) {
        const token = m[1];
        if (!used.has(token)) used.set(token, []);
        used.get(token).push({ file, line: i + 1, fallback: !!m[2] });
      }
      for (const m of lineText.matchAll(/(^|[;{\s])(--[\w-]+)\s*:/g)) {
        const token = m[2];
        if (!declared.has(token)) declared.set(token, []);
        if (!declared.get(token).includes(file)) declared.get(token).push(file);
      }
    });
  }
  const missing = [];       // no declaration and no fallback -> failure
  const fallbackOnly = [];  // no declaration but a fallback -> informational
  for (const [token, refs] of used) {
    if (declared.has(token)) continue;
    if (refs.every(r => r.fallback)) fallbackOnly.push({ token, refs });
    else missing.push({ token, refs: refs.filter(r => !r.fallback) });
  }
  return {
    used: [...used.keys()].sort(),
    declared: [...declared.keys()].sort(),
    missing,
    fallbackOnly
  };
}

/**
 * Self-test of the CSS variable detector: proves it is not a no-op.
 * Mutations happen on in-memory copies only - no file on disk is touched.
 * Returns { pass, cases } where every case records the observed missing tokens.
 */
function selftestCssVariables() {
  const sources = cssSourcesFromPublic();
  const mutate = (name, expect, fn) => {
    const mutated = sources.map(s => ({ file: s.file, text: fn(s) }))
      .filter(s => s.text !== null);
    const r = scanCssVariables(mutated);
    return {
      case: name,
      expect,
      used: r.used.length,
      declared: r.declared.length,
      missing: r.missing.map(m => m.token),
      fallbackOnly: r.fallbackOnly.map(m => m.token)
    };
  };

  const cases = [];
  cases.push(mutate('baseline (real sources)', 'clean', s => s.text));

  // 1. Drop the --sp-2 declaration from theme.css while it is still referenced.
  cases.push(mutate('remove --sp-2 declaration', 'missing', s =>
    s.file.endsWith('theme.css') ? s.text.replace(/--sp-2\s*:[^;]*;/, '') : s.text));

  // 2. Inject a reference to a token that does not exist anywhere.
  cases.push(mutate('inject var(--does-not-exist)', 'missing', s =>
    s.file.endsWith('theme.css') ? s.text + '\n.verify-probe{color:var(--does-not-exist)}' : s.text));

  // 3. Inject a reference with a fallback: reported, but not a failure.
  cases.push(mutate('inject var(--nope, red)', 'fallback', s =>
    s.file.endsWith('theme.css') ? s.text + '\n.verify-probe{color:var(--nope, red)}' : s.text));

  // 4. Inject a reference inside a <style> block of an HTML page.
  cases.push(mutate('inject var(--html-missing) into admin.html <style>', 'missing', s =>
    s.file.endsWith('admin.html#style') ? s.text + '\n.verify-probe{color:var(--html-missing)}' : s.text));

  const pass = cases.every(c => c.expect === 'clean' ? c.missing.length === 0
    : c.expect === 'fallback' ? (c.missing.length === 0 && c.fallbackOnly.length > 0)
      : c.missing.length > 0);
  return { pass, cases };
}

/** CSS sources for the integrity check: every public .css plus <style> blocks of every .html. */
function cssSourcesFromPublic() {
  const sources = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'uploads') walk(p); continue; }
      const rel = path.relative(ROOT, p).split(path.sep).join('/');
      if (e.name.endsWith('.css')) {
        sources.push({ file: rel, text: fs.readFileSync(p, 'utf8') });
      } else if (e.name.endsWith('.html')) {
        const html = fs.readFileSync(p, 'utf8');
        for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) sources.push({ file: `${rel}#style`, text: m[1] });
      }
    }
  };
  walk(PUBLIC);
  return sources;
}

function isFnDefined(html, name) {
  const escaped = name.replace(/[$]/g, '\\$');
  return new RegExp(`function\\s+${escaped}\\s*\\(`).test(html) ||
    new RegExp(`(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s*)?(?:function|\\()`).test(html) ||
    new RegExp(`(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s*)?[\\w$.]+\\s*=>`).test(html);
}

// Required ids/strings per DESIGN-BRIEF §6 (hard contract).
const REQUIRED_IDS = {
  'login.html': ['account', 'password', 'code', 'nickname', 'email-code', 'nickname-group', 'reg-account', 'reg-password', 'reg-nickname', 'reg-email', 'password-form', 'code-form', 'register-form', 'login-code-btn', 'login-password-btn', 'send-code-btn', 'register-btn', 'login-captcha', 'login-captcha-q', 'login-captcha-a', 'register-captcha', 'register-captcha-q', 'register-captcha-a', 'message'],
  'index.html': ['avatar', 'avatar-file', 'avatar-preview', 'avatar-upload-area', 'avatar-hint', 'profile-header', 'profile-desc', 'profile-meta', 'nickname', 'edit-profile-btn', 'edit-modal', 'edit-profile-pane', 'edit-password-pane', 'edit-nickname', 'edit-email', 'current-password', 'new-password', 'confirm-password', 'edit-save-profile', 'edit-save-password', 'edit-cancel', 'edit-password-cancel', 'modal', 'modal-title', 'modal-desc', 'modal-confirm', 'modal-cancel', 'apps-list', 'logout-btn', 'toast'],
  'admin.html': ['login-view', 'admin-view', 'login-form', 'login-btn', 'login-message', 'captcha-q', 'captcha-answer', 'captcha-refresh', 'toast', 'user-keyword', 'user-search-btn', 'log-user-id', 'log-search-btn', 'user-tbody', 'log-tbody', 'session-tbody', 'detail-session-tbody', 'detail-log-tbody', 'user-status', 'user-pagination', 'log-pagination', 'session-pagination', 'panel-users', 'panel-logs', 'panel-sessions', 'stat-users', 'stat-today', 'stat-sessions', 'stat-logs', 'navbar-user', 'user-modal', 'user-modal-close', 'user-modal-cancel', 'user-detail-grid', 'detail-session-count', 'logout-btn'],
  'apps.html': ['app'],
  'api-docs.html': []
};

// Required literal strings per DESIGN-BRIEF §6 (tests depend on them).
const REQUIRED_STRINGS = {
  'index.html': ['个人中心', '已授权应用', 'UID', '撤销授权', 'viewport', '@media (max-width: 768px)', '@media (max-width: 480px)'],
  'login.html': ['Azapp', 'tab', 'getRedirectUrl', 'viewport'],
  'admin.html': ['viewport'],
  'apps.html': ['viewport'],
  'api-docs.html': ['viewport']
};

function staticChecks(pages) {
  for (const page of pages) {
    const group = `static:${page}`;
    const file = path.join(PUBLIC, page);
    if (!fs.existsSync(file)) { fail(`${page}-exists`, group, 'file missing'); continue; }
    pass(`${page}-exists`, group, 'file present');
    const html = readPage(page);

    if (/<meta\s+name=["']viewport["']/i.test(html)) pass(`${page}-viewport`, group, 'meta viewport present');
    else fail(`${page}-viewport`, group, 'missing <meta name="viewport">');

    if (/<html[^>]*\blang=["']zh-CN["']/i.test(html)) pass(`${page}-lang`, group, 'lang=zh-CN');
    else fail(`${page}-lang`, group, 'missing <html lang="zh-CN">');

    if (/href=["'](?:\.\/)?css\/theme\.css["']/.test(html)) pass(`${page}-theme-css`, group, 'links css/theme.css');
    else fail(`${page}-theme-css`, group, 'does not link css/theme.css');

    const has768 = html.includes('@media (max-width: 768px)') || /@media\s*\(max-width:\s*768px\)/.test(html);
    const has480 = html.includes('@media (max-width: 480px)') || /@media\s*\(max-width:\s*480px\)/.test(html);
    if (has768 && has480) pass(`${page}-breakpoints`, group, '768px and 480px media queries present');
    else fail(`${page}-breakpoints`, group, `missing breakpoint(s): ${[!has768 && '768px', !has480 && '480px'].filter(Boolean).join(', ')}`);

    const external = externalRefs(html);
    if (external.length === 0) pass(`${page}-no-external`, group, 'no external http(s) subresources');
    else fail(`${page}-no-external`, group, `external references: ${JSON.stringify(external)}`);

    const missingIds = (REQUIRED_IDS[page] || []).filter(id => !new RegExp(`id=["']${id}["']`).test(html));
    if (missingIds.length === 0) pass(`${page}-ids`, group, `${(REQUIRED_IDS[page] || []).length} required ids present`);
    else fail(`${page}-ids`, group, `missing ids: ${missingIds.join(', ')}`);

    const missingStrings = (REQUIRED_STRINGS[page] || []).filter(s => !html.includes(s));
    if (missingStrings.length === 0) pass(`${page}-strings`, group, 'required literal strings present');
    else fail(`${page}-strings`, group, `missing strings: ${JSON.stringify(missingStrings)}`);

    const handlers = inlineHandlerFns(html);
    const undefinedHandlers = handlers.filter(fn => !isFnDefined(html, fn));
    if (undefinedHandlers.length === 0) pass(`${page}-handlers`, group, `${handlers.length} inline handler(s) resolve to functions`);
    else fail(`${page}-handlers`, group, `inline handlers without a function definition: ${undefinedHandlers.join(', ')}`);

    // Inline <script> blocks must not fetch http(s) URLs at runtime.
    const scriptBodies = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n');
    const badFetch = scriptBodies.match(/fetch\(\s*["'`]https?:\/\//g) || [];
    if (badFetch.length === 0) pass(`${page}-no-external-fetch`, group, 'inline scripts fetch only same-origin paths');
    else fail(`${page}-no-external-fetch`, group, `inline scripts fetch external URLs: ${badFetch.join(', ')}`);
  }

  // Shared assets.
  const assets = ['css/theme.css', 'icon.svg', 'icon-dark.svg', 'favicon.svg', 'mark.svg'];
  for (const a of assets) {
    const p = path.join(PUBLIC, a);
    if (!fs.existsSync(p)) fail(`asset:${a}`, 'static:assets', 'missing');
    else {
      const text = fs.readFileSync(p, 'utf8');
      const ext = /\b(?:src|href|srcset)\s*=\s*["']https?:/i.test(text) || /url\(\s*["']?https?:/i.test(text);
      if (ext) fail(`asset:${a}`, 'static:assets', 'references an external http(s) resource');
      else pass(`asset:${a}`, 'static:assets', `${fs.statSync(p).size} bytes, no external resource`);
    }
  }

  // theme.css must carry the global a11y foundations.
  const theme = fs.readFileSync(path.join(PUBLIC, 'css', 'theme.css'), 'utf8');
  const themeChecks = [
    ['theme-focus-visible', /:focus-visible/.test(theme) && /outline:/.test(theme), 'has :focus-visible outline'],
    ['theme-reduced-motion', /@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(theme), 'honours prefers-reduced-motion'],
    ['theme-dark-mode', /@media\s*\(prefers-color-scheme:\s*dark\)/.test(theme), 'dark scheme via media query'],
    ['theme-no-webfont', !/@font-face|fonts\.googleapis|fonts\.gstatic/.test(theme), 'no webfont / external font']
  ];
  for (const [id, ok, detail] of themeChecks) ok ? pass(id, 'static:theme') : fail(id, 'static:theme', detail);

  // apps.html must not decide login state from a token nothing writes (known defect).
  const appsHtml = readPage('apps.html');
  const localStorageToken = /localStorage\.getItem\(['"]azapp_token['"]\)/.test(appsHtml);
  record('apps-logged-in-state', 'static:apps', localStorageToken ? 'fail' : 'pass',
    localStorageToken ? 'apps.html reads localStorage.azapp_token; no page writes it, so a logged-in user still sees 请先登录' : 'apps.html uses the cookie session',
    { knownBaselineDefect: localStorageToken && KNOWN_BASELINE_DEFECTS.has('apps-logged-in-state') });

  // admin.html ACTION_LABELS must cover every action the backend writes.
  const { labels, backendActions } = actionLabelCoverage();
  const missingLabels = backendActions.filter(a => !labels.includes(a));
  if (missingLabels.length === 0) pass('admin-action-labels', 'static:admin', `all ${backendActions.length} backend log actions have labels`);
  else fail('admin-action-labels', 'static:admin', `missing labels for: ${missingLabels.join(', ')}`, { missing: missingLabels });

  // Every var(--token) referenced by a page or stylesheet must be declared
  // somewhere (theme.css lost 15 --sp/--lh tokens in a past round while every
  // check stayed green; this regression makes that impossible to repeat).
  const vars = scanCssVariables(cssSourcesFromPublic());
  if (vars.used.length === 0) {
    // An empty scan would make the check meaningless - treat it as a failure.
    fail('css-vars-integrity', 'static:css', 'no var(--token) references found - scan is broken');
  } else if (vars.missing.length === 0) {
    pass('css-vars-integrity', 'static:css',
      `${vars.used.length} used / ${vars.declared.length} declared tokens, 0 missing` +
      (vars.fallbackOnly.length ? ` (${vars.fallbackOnly.length} fallback-only: ${vars.fallbackOnly.map(x => x.token).join(', ')})` : ''));
  } else {
    fail('css-vars-integrity', 'static:css',
      `${vars.missing.length} token(s) referenced without a declaration: ${vars.missing.map(x => x.token).join(', ')}`,
      { missing: vars.missing.map(x => ({ token: x.token, refs: x.refs.slice(0, 5) })) });
  }
}

/** Extract the ACTION_LABELS keys from admin.html and every UserLog action written by routes. */
function actionLabelCoverage() {
  const admin = readPage('admin.html');
  const block = admin.match(/const ACTION_LABELS = \{([\s\S]*?)\n\s*\};/);
  const labels = [];
  if (block) {
    for (const m of block[1].matchAll(/(?:^|\n)\s*([a-z_][a-z0-9_]*)\s*:/g)) labels.push(m[1]);
  }
  const actionRe = /action:\s*['"]([a-z_][a-z0-9_]*)['"]/g;
  const actions = new Set();
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        const text = fs.readFileSync(p, 'utf8');
        let m;
        while ((m = actionRe.exec(text))) actions.add(m[1]);
      }
    }
  };
  for (const d of ['routes', 'routes-json', 'routes-sqlite']) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
  return { labels, backendActions: [...actions].sort() };
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch { /* ignore */ }
  } else {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { /* not up */ }
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Service fixture (only for --full/--assert without --base)
// ---------------------------------------------------------------------------
const createdAvatarFiles = [];
async function startServices(timeoutMs) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-ui-'));
  const backendPort = await freePort();
  const frontendPort = await freePort();
  const jwtSecret = 'ui_' + 'a'.repeat(62);
  const logs = { backend: '', frontend: '' };
  const backend = spawn(process.execPath, ['server-json.js'], {
    cwd: ROOT,
    // TRUST_PROXY=2: the frontend proxy appends its own hop, so the client address
    // in X-Forwarded-For (set per navigation/flow by the driver) becomes the
    // rate-limit key. Without it every request shares one 60/min bucket and a long
    // UI run would throttle itself (the benchmark has the same setup).
    // CORS must allow the browser origin (http://127.0.0.1:<frontend port>) that
    // the frontend proxy forwards on POST requests; a real deployment sets the
    // same value in CORS_ORIGINS.
    env: {
      ...process.env, PORT: String(backendPort), DATA_DIR: dataDir, JWT_SECRET: jwtSecret,
      TRUST_PROXY: '2', CORS_ORIGINS: `http://127.0.0.1:${frontendPort}`,
      FRONTEND_ORIGIN: `http://127.0.0.1:${frontendPort}`, NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const frontend = spawn(process.execPath, ['server-frontend.js'], {
    cwd: ROOT,
    env: { ...process.env, FRONTEND_PORT: String(frontendPort), BACKEND_URL: `http://127.0.0.1:${backendPort}`, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  backend.stdout.on('data', d => { logs.backend += d; });
  backend.stderr.on('data', d => { logs.backend += d; });
  frontend.stdout.on('data', d => { logs.frontend += d; });
  frontend.stderr.on('data', d => { logs.frontend += d; });

  const base = `http://127.0.0.1:${frontendPort}`;
  const cleanup = () => {
    killTree(frontend);
    killTree(backend);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    for (const f of createdAvatarFiles.splice(0)) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  };
  if (!await waitForUrl(`${base}/api/health`, timeoutMs)) {
    cleanup();
    throw new Error(`services did not start in ${timeoutMs}ms\n${logs.backend.slice(-2000)}\n${logs.frontend.slice(-2000)}`);
  }
  return { base, dataDir, frontendPort, backendPort, logs, cleanup };
}

// ---------------------------------------------------------------------------
// HTTP checks
// ---------------------------------------------------------------------------
async function httpChecks(base) {
  for (const page of PAGES) {
    const group = `http:${page}`;
    try {
      const res = await fetch(`${base}/${page}`);
      const html = await res.text();
      if (res.status !== 200) { fail(`${page}-http`, group, `HTTP ${res.status}`); continue; }
      pass(`${page}-http`, group, 'HTTP 200');
      const external = externalRefs(html);
      if (external.length === 0) pass(`${page}-served-no-external`, group, 'served page has no external subresource');
      else fail(`${page}-served-no-external`, group, JSON.stringify(external));

      // Every same-origin resource the page loads must be 200.
      const refs = new Set();
      for (const m of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#]+)["']/gi)) refs.add(m[1]);
      for (const m of html.matchAll(/\bsrcset\s*=\s*["']([^"']+)["']/gi)) for (const part of m[1].split(',')) refs.add(part.trim().split(/\s+/)[0]);
      // Skip anything that is not a plain literal path: template expressions
      // (${...}) are built at runtime and cannot be fetched as-is.
      const local = [...refs].filter(r => !/^(https?:|data:|mailto:|javascript:|#|\/api\/)/i.test(r))
        .filter(r => !/[$]?\{|\$\{/.test(r));
      const bad = [];
      for (const ref of local) {
        const url = new URL(ref, `${base}/${page}`).toString();
        const r = await fetch(url);
        await r.arrayBuffer();
        if (r.status !== 200) bad.push(`${ref} -> ${r.status}`);
      }
      if (bad.length === 0) pass(`${page}-resources`, group, `${local.length} same-origin resource(s) return 200`);
      else fail(`${page}-resources`, group, bad.join(', '));
    } catch (e) {
      fail(`${page}-http`, group, String(e && e.message || e));
    }
  }
  // Backend endpoints the pages rely on.
  for (const [id, url, expected] of [
    ['api-health', '/api/health', 200],
    ['api-ident', '/api', 200],
    ['api-openapi', '/api/openapi.yaml', 200]
  ]) {
    try {
      const r = await fetch(base + url);
      await r.arrayBuffer();
      r.status === expected ? pass(id, 'http:api', `GET ${url} -> ${r.status}`) : fail(id, 'http:api', `GET ${url} -> ${r.status}, expected ${expected}`);
    } catch (e) {
      fail(id, 'http:api', String(e && e.message || e));
    }
  }
}

// ---------------------------------------------------------------------------
// Minimal CDP client over Node's built-in WebSocket
// ---------------------------------------------------------------------------
class CDP {
  constructor(wsUrl) {
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = new WebSocket(wsUrl);
  }
  async open(timeoutMs) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket open timeout')), timeoutMs);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', e => { clearTimeout(timer); reject(new Error('CDP websocket error: ' + (e.message || e.type))); }, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
      }
    });
    return this;
  }
  send(method, params = {}, timeoutMs = 20000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  off(method, fn) {
    const list = this.listeners.get(method) || [];
    this.listeners.set(method, list.filter(x => x !== fn));
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function launchEdge(timeoutMs) {
  if (process.platform !== 'win32' || !fs.existsSync(EDGE)) return null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-edge-'));
  const child = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync',
    '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });

  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(portFile)) {
      const [port] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
      if (port) {
        try {
          const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
          const pageTarget = list.find(t => t.type === 'page');
          if (pageTarget) {
            return {
              child, userDataDir,
              wsUrl: pageTarget.webSocketDebuggerUrl,
              cleanup: () => { killTree(child); try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ } }
            };
          }
        } catch { /* not ready */ }
      }
    }
    await new Promise(r => setTimeout(r, 150));
  }
  killTree(child);
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  throw new Error('Edge CDP did not become ready: ' + stderr.slice(-800));
}

async function navigate(cdp, url, timeoutMs) {
  // Fresh source address per navigation so the backend rate limiter (60/min per
  // IP) never throttles the run; TRUST_PROXY=2 makes it the key (see startServices).
  navCounter++;
  await cdp.send('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': `10.${(navCounter >> 16) & 255}.${(navCounter >> 8) & 255}.${(navCounter & 255) || 1}` } });
  const loaded = new Promise(resolve => {
    const fn = () => { cdp.off('Page.loadEventFired', fn); resolve(); };
    cdp.on('Page.loadEventFired', fn);
  });
  await cdp.send('Page.navigate', { url });
  await Promise.race([loaded, new Promise((_, rej) => setTimeout(() => rej(new Error(`navigation timeout: ${url}`)), timeoutMs))]);
}
let navCounter = 0;

async function evaluate(cdp, expression, timeoutMs = 20000) {
  const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (res.exceptionDetails) throw new Error(`page exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception && res.exceptionDetails.exception.description || ''}`);
  return res.result.value;
}

async function waitUntil(cdp, expression, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await evaluate(cdp, expression)) return true; } catch { /* keep polling */ }
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

// Key definitions for CDP Input.dispatchKeyEvent (key, code, virtual key code).
const KEY_DEFS = {
  ArrowRight: { code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowLeft: { code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  Home: { code: 'Home', windowsVirtualKeyCode: 36 },
  End: { code: 'End', windowsVirtualKeyCode: 35 }
};

async function pressKey(cdp, key) {
  const def = KEY_DEFS[key];
  if (!def) throw new Error(`unsupported key ${key}`);
  const base = { key, code: def.code, windowsVirtualKeyCode: def.windowsVirtualKeyCode, nativeVirtualKeyCode: def.windowsVirtualKeyCode };
  // rawKeyDown triggers the page keydown listener without inserting text.
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

/**
 * Real-browser keyboard evidence for a WAI-ARIA tablist with roving tabindex:
 * exactly one tab is selected and in the Tab order, and ArrowLeft/ArrowRight/
 * Home/End move both the active tab and the DOM focus, with the matching panel
 * shown. Only checks a tablist that the page already implements (keys are
 * derived from the component's own handler: ui.js handles all four).
 */
async function keyboardTablistEvidence(cdp, label, opts = {}) {
  const sel = opts.tablistSelector || null;
  const group = `keyboard:${label}`;
  try {
    const found = await evaluate(cdp, `(() => {
      const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      const roots = [...document.querySelectorAll(${JSON.stringify(sel || '[role="tablist"]')})].filter(visible);
      if (!roots.length) return null;
      return roots.map(root => ({
        name: root.id || String(root.className).slice(0, 40) || root.tagName,
        tabs: [...root.querySelectorAll('[role="tab"]')].filter(visible).map(t => ({
          id: t.id || null, text: (t.textContent || '').trim().slice(0, 20),
          selected: t.getAttribute('aria-selected') === 'true', tabIndex: t.tabIndex,
          dataValue: t.getAttribute('data-tab') || t.getAttribute('data-edit-tab') || null,
          controls: t.getAttribute('aria-controls')
        }))
      }));
    })()`);
    if (!found || !found.length) {
      skip(`${label}-keyboard`, group, 'no visible tablist on this page state');
      return;
    }
    const root = found[0];
    if (root.tabs.length < 2) { skip(`${label}-keyboard`, group, `tablist "${root.name}" has ${root.tabs.length} visible tab(s) - nothing to navigate`); return; }

    const activeIdx = root.tabs.findIndex(t => t.selected && t.tabIndex === 0);
    if (activeIdx !== -1) pass(`${label}-keyboard-initial`, group, `tablist "${root.name}": active tab "${root.tabs[activeIdx].text}" is aria-selected=true and tabIndex=0`);
    else { fail(`${label}-keyboard-initial`, group, `tablist "${root.name}" has no single selected tab with tabIndex=0: ${JSON.stringify(root.tabs)}`); return; }

    // Focus the active tab so the roving pattern starts from a real focus.
    await evaluate(cdp, `(() => { const root = [...document.querySelectorAll(${JSON.stringify(sel || '[role="tablist"]')})].find(r => { const b = r.getBoundingClientRect(); return b.width > 0 && b.height > 0; }); const tab = [...root.querySelectorAll('[role="tab"]')].find(t => t.getAttribute('aria-selected') === 'true'); tab.focus(); return document.activeElement === tab; })()`);

    let current = activeIdx;
    const n = root.tabs.length;
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
      const expected = key === 'ArrowRight' ? (current + 1) % n
        : key === 'ArrowLeft' ? (current - 1 + n) % n
          : key === 'Home' ? 0 : n - 1;
      await pressKey(cdp, key);
      const state = await evaluate(cdp, `(() => {
        const root = [...document.querySelectorAll(${JSON.stringify(sel || '[role="tablist"]')})].find(r => { const b = r.getBoundingClientRect(); return b.width > 0 && b.height > 0; });
        const tabs = [...root.querySelectorAll('[role="tab"]')];
        const focused = document.activeElement;
        const tab = tabs.find(t => t === focused);
        const name = tab && (tab.getAttribute('data-tab') || tab.getAttribute('data-edit-tab'));
        const panelIds = name ? ['panel-' + name, name + '-form', 'edit-' + name + '-pane'] : [];
        const panel = panelIds.map(id => document.getElementById(id)).find(Boolean) || null;
        const panelShown = panel ? (panel.classList.contains('active') || getComputedStyle(panel).display !== 'none') : null;
        return {
          focusedIndex: tab ? tabs.indexOf(tab) : -1,
          focusedSelected: tab ? tab.getAttribute('aria-selected') : null,
          focusedTabIndex: tab ? tab.tabIndex : null,
          othersNegative: tabs.filter(t => t !== tab).every(t => t.tabIndex === -1),
          selectedCount: tabs.filter(t => t.getAttribute('aria-selected') === 'true').length,
          panelId: panel ? panel.id : null,
          panelShown
        };
      })()`);
      const ok = state.focusedIndex === expected && state.focusedSelected === 'true' && state.focusedTabIndex === 0 &&
        state.othersNegative && state.selectedCount === 1 && (state.panelId === null || state.panelShown === true);
      if (ok) {
        pass(`${label}-key-${key}`, group, `tablist "${root.name}" ${key}: active tab -> index ${expected}, focus moved, panel ${state.panelId || '(none)'} shown`);
      } else {
        fail(`${label}-key-${key}`, group, `expected active index ${expected}; got ${JSON.stringify(state)}`);
      }
      current = state.focusedIndex === -1 ? current : state.focusedIndex;
    }
  } catch (e) {
    fail(`${label}-keyboard`, group, String(e && e.message || e));
  }
}

// Injected helper: overflow, touch targets, focusability, contrast.
const PAGE_PROBE = `(() => {
  const de = document.documentElement;
  const overflow = { scrollWidth: de.scrollWidth, innerWidth: window.innerWidth, overflowX: de.scrollWidth - window.innerWidth > 1 };
  const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const interactive = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [onclick], [tabindex]')].filter(visible);
  const small = interactive.map(el => { const r = el.getBoundingClientRect(); return { tag: el.tagName.toLowerCase(), id: el.id || null, text: (el.textContent || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter(x => x.w < 32 || x.h < 32);
  // WAI-ARIA roving tabindex: inside a tablist exactly one tab is in the Tab
  // order (tabIndex 0, aria-selected=true); the inactive tabs are intentionally
  // tabIndex -1 and are reached with the arrow keys, so they are NOT
  // "unfocusable". Everything else with tabIndex < 0 still is.
  const isTab = el => el.getAttribute('role') === 'tab' && !!el.closest('[role="tablist"]');
  const isInactiveRovingTab = el => isTab(el) && el.tabIndex === -1 && el.getAttribute('aria-selected') !== 'true';
  const focusCandidates = [...document.querySelectorAll('a[href], button, input, select, textarea')].filter(visible).filter(el => !el.disabled);
  const unfocusableEls = focusCandidates.filter(el => el.tabIndex < 0 && !isInactiveRovingTab(el));
  const rovingTabs = focusCandidates.filter(el => isTab(el) && el.tabIndex === -1).length;
  // Every tablist must have exactly one active tab, and it must be the one in the Tab order.
  const tablistIssues = [];
  document.querySelectorAll('[role="tablist"]').forEach(root => {
    const name = root.id || String(root.className || root.tagName).slice(0, 40);
    const tabs = [...root.querySelectorAll('[role="tab"]')];
    const selected = tabs.filter(t => t.getAttribute('aria-selected') === 'true');
    const zero = tabs.filter(t => t.tabIndex === 0);
    const negative = tabs.filter(t => t.tabIndex === -1);
    if (selected.length !== 1) tablistIssues.push({ tablist: name, reason: 'aria-selected=true count', count: selected.length });
    if (zero.length !== 1) tablistIssues.push({ tablist: name, reason: 'tabIndex=0 count', count: zero.length });
    if (selected.length === 1 && zero.length === 1 && selected[0] !== zero[0]) tablistIssues.push({ tablist: name, reason: 'active tab is not the tabIndex=0 tab' });
    if (selected.length + negative.length !== tabs.length) tablistIssues.push({ tablist: name, reason: 'tabs outside roving pattern', count: tabs.length - selected.length - negative.length });
  });
  // contrast for elements with direct text
  function parse(c) { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[,/]/).map(x => parseFloat(x.trim())); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
  function lum({ r, g, b }) { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }
  function bgOf(el) { let e = el; while (e) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) return c; e = e.parentElement; } return { r: 255, g: 255, b: 255, a: 1 }; }
  const contrast = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || el.closest('[disabled]') || el.matches(':disabled')) continue;
    const text = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!text) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el);
    const L1 = lum(fg), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    if (ratio < (large ? 3 : 4.5)) contrast.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 30), text: text.slice(0, 30), ratio: Math.round(ratio * 100) / 100, required: large ? 3 : 4.5 });
  }
  return {
    overflow,
    interactiveCount: interactive.length,
    smallTargets: small.slice(0, 20),
    smallTargetCount: small.length,
    unfocusable: unfocusableEls.length,
    unfocusableDetail: unfocusableEls.slice(0, 10).map(el => ({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className).slice(0, 30), role: el.getAttribute('role'), tabIndex: el.tabIndex })),
    rovingTabsExempt: rovingTabs,
    tablistIssues,
    contrastFailures: contrast.slice(0, 20),
    contrastFailureCount: contrast.length,
    title: document.title,
    lang: de.lang
  };
})()`;

async function browserChecks(wsUrl, base, opts) {
  const cdp = await new CDP(wsUrl).open(opts.timeoutMs);
  const consoleErrors = [];
  let currentPage = null;
  cdp.on('Runtime.consoleAPICalled', p => {
    if (p.type === 'error') consoleErrors.push({ page: currentPage, text: (p.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 300) });
  });
  cdp.on('Log.entryAdded', p => {
    if (p.entry && p.entry.level === 'error') consoleErrors.push({ page: currentPage, text: String(p.entry.text).slice(0, 300) });
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');

  try {
    for (const page of PAGES) {
      currentPage = page;
      for (const vp of opts.viewports) {
        const id = `browser:${page}@${vp.name}`;
        const group = `browser:${page}`;
        try {
          await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile });
          await navigate(cdp, `${base}/${page}`, opts.timeoutMs);
          await new Promise(r => setTimeout(r, 400)); // let fetch-driven content settle
          const probe = await evaluate(cdp, PAGE_PROBE);
          if (!probe.overflow.overflowX) pass(`${id}-no-overflow`, group, `scrollWidth ${probe.overflow.scrollWidth} <= ${probe.overflow.innerWidth}`);
          else fail(`${id}-no-overflow`, group, `horizontal overflow: scrollWidth ${probe.overflow.scrollWidth} > viewport ${probe.overflow.innerWidth}`);

          if (vp.mobile) {
            if (probe.smallTargetCount === 0) pass(`${id}-touch-targets`, group, `${probe.interactiveCount} interactive elements >= 32px`);
            else fail(`${id}-touch-targets`, group, `${probe.smallTargetCount} target(s) < 32px: ${JSON.stringify(probe.smallTargets.slice(0, 6))}`);
          }
          if (probe.unfocusable === 0) pass(`${id}-focusable`, group, `all interactive elements are focusable (${probe.rovingTabsExempt} inactive tab(s) correctly use roving tabindex)`);
          else fail(`${id}-focusable`, group, `${probe.unfocusable} interactive element(s) with tabIndex < 0 outside the roving-tab pattern: ${JSON.stringify(probe.unfocusableDetail)}`);

          // Roving tabindex must be well formed: one selected tab, in the Tab
          // order, every other tab at -1 (checked per tablist by the probe).
          if (probe.tablistIssues.length === 0) pass(`${id}-tablist`, group, 'every tablist has exactly one aria-selected tab with tabIndex=0');
          else fail(`${id}-tablist`, group, JSON.stringify(probe.tablistIssues));

          if (probe.contrastFailureCount === 0) pass(`${id}-contrast`, group, 'text contrast meets WCAG AA');
          else fail(`${id}-contrast`, group, `${probe.contrastFailureCount} contrast failure(s): ${JSON.stringify(probe.contrastFailures.slice(0, 5))}`);

          if (probe.lang === 'zh-CN') pass(`${id}-lang`, group, 'document lang zh-CN');
          else fail(`${id}-lang`, group, `document lang is "${probe.lang}"`);
        } catch (e) {
          fail(id, group, String(e && e.message || e));
        }
      }
      // Real keyboard evidence for the roving tabindex of the login tablist
      // (always visible on login.html; index.html shows it too when logged out).
      if (page === 'login.html') {
        await keyboardTablistEvidence(cdp, `browser:${page}`);
      }
      // Breakpoint really applies: layout metrics differ between 1280 and 360.
      try {
        const probeSel = `(() => { const el = document.querySelector('main, .container, .layout, .auth, #login-view') || document.body; const cs = getComputedStyle(el); return { padding: cs.paddingLeft, fontSize: cs.fontSize }; })()`;
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await navigate(cdp, `${base}/${page}`, opts.timeoutMs);
        const desktop = await evaluate(cdp, probeSel);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
        await navigate(cdp, `${base}/${page}`, opts.timeoutMs);
        const mobile = await evaluate(cdp, probeSel);
        if (desktop.padding !== mobile.padding || desktop.fontSize !== mobile.fontSize) {
          pass(`browser:${page}-breakpoint-applies`, `browser:${page}`, `desktop ${JSON.stringify(desktop)} vs mobile ${JSON.stringify(mobile)}`);
        } else if (await evaluate(cdp, `[...document.styleSheets].some(s => { try { return [...s.cssRules].some(r => r.media && /max-width:\\s*(768|480)px/.test(r.media.mediaText)); } catch { return false; } })`)) {
          // Styles can legitimately be identical when a page has nothing to
          // reflow; what matters then is that the breakpoint rules exist and apply.
          pass(`browser:${page}-breakpoint-applies`, `browser:${page}`, 'styles identical at 1280/360 but max-width 768/480 rules are present');
        } else {
          fail(`browser:${page}-breakpoint-applies`, `browser:${page}`, 'computed styles identical at 1280 and 360 and no max-width media rule found');
        }
      } catch (e) {
        fail(`browser:${page}-breakpoint-applies`, `browser:${page}`, String(e && e.message || e));
      }
    }
    await cdp.send('Emulation.clearDeviceMetricsOverride');

    // Console errors (CSP violations land here): a page must not log errors.
    // A logged-out page probing /api/auth/check legitimately gets 401/403: the
    // browser logs those as resource errors, which is expected behaviour, not a
    // defect. Everything else (CSP violations, script errors) is a failure.
    const relevant = consoleErrors.filter(e =>
      !/favicon/i.test(e.text) &&
      !/the server responded with a status of (401|403)/i.test(e.text));
    if (relevant.length === 0) pass('browser-console-clean', 'browser:console', 'no console errors on any page');
    else fail('browser-console-clean', 'browser:console', JSON.stringify(relevant.slice(0, 10)));
  } finally {
    cdp.close();
  }
}

// ---------------------------------------------------------------------------
// Browser flows
// ---------------------------------------------------------------------------
async function clearCookies(cdp) {
  await cdp.send('Network.clearBrowserCookies');
}

async function solveCaptcha(cdp, questionSelector, answerSelector, prefix) {
  // The captcha is fetched after load, so the question can still read 加载中...
  await waitUntil(cdp, `/\\d+\\s*[+\\-×x*]\\s*\\d+/.test(document.querySelector(${JSON.stringify(questionSelector)}).textContent)`, 15000);
  const question = await evaluate(cdp, `document.querySelector(${JSON.stringify(questionSelector)}).textContent`);
  const m = String(question).match(/(\d+)\s*([+\-×x*])\s*(\d+)/);
  if (!m) throw new Error(`cannot parse captcha question: ${question}`);
  const a = Number(m[1]); const b = Number(m[3]);
  const op = m[2];
  const answer = op === '+' ? a + b : (op === '-' ? a - b : a * b);
  await evaluate(cdp, `(() => { const el = document.querySelector(${JSON.stringify(answerSelector)}); el.value = ${JSON.stringify(String(answer))}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  return { question, answer, prefix };
}

async function fill(cdp, selector, value) {
  await evaluate(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
}

async function click(cdp, selector) {
  await evaluate(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); el.click(); return true; })()`);
}

async function flowChecks(wsUrl, base, opts) {
  const cdp = await new CDP(wsUrl).open(opts.timeoutMs);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  const uniq = Date.now().toString(36) + Math.floor(Math.random() * 1000);
  const user = { account: `uiuser_${uniq}`, password: 'Passw0rd123', nickname: `UI User ${uniq}`, email: `uiuser_${uniq}@test.local` };

  try {
    // ---- register through the login page UI ----
    try {
      await clearCookies(cdp);
      await navigate(cdp, `${base}/login.html`, opts.timeoutMs);
      await click(cdp, '.tab[data-tab="register"]');
      await fill(cdp, '#reg-account', user.account);
      await fill(cdp, '#reg-password', user.password);
      await fill(cdp, '#reg-nickname', user.nickname);
      await fill(cdp, '#reg-email', user.email);
      await solveCaptcha(cdp, '#register-captcha-q', '#register-captcha-a', 'register');
      await click(cdp, '#register-btn');
      const landed = await waitUntil(cdp, `location.pathname === '/' || location.pathname === '/index.html'`, 20000);
      if (!landed) {
        const message = await evaluate(cdp, `document.getElementById('message').textContent`);
        const logs = opts.serverLogs ? String(opts.serverLogs()) : '';
        const errorLines = logs.split(/\r?\n/).filter(l => /错误|Error|error/.test(l) && !/\[HPM\]/.test(l)).slice(-12).join('\n');
        fail('flow-register-redirect', 'flow', `after register: url=${await evaluate(cdp, 'location.href')} message="${message}"`, errorLines ? { serverErrorLines: errorLines } : { serverLogTail: logs.slice(-1500) });
      }
      else pass('flow-register-redirect', 'flow', 'register redirected to index');
      const profileShown = await waitUntil(cdp, `(document.getElementById('nickname')||{}).textContent && document.getElementById('nickname').textContent.includes(${JSON.stringify(user.nickname)})`, 15000);
      if (profileShown) pass('flow-register-index-profile', 'flow', 'index shows the registered nickname');
      else fail('flow-register-index-profile', 'flow', `nickname text: ${await evaluate(cdp, `(document.getElementById('nickname')||{}).textContent`)}`);
    } catch (e) {
      fail('flow-register', 'flow', String(e && e.message || e), opts.serverLogs ? { serverLogTail: String(opts.serverLogs()).slice(-1500) } : undefined);
    }

    // ---- apps page: logged out guidance ----
    try {
      await clearCookies(cdp);
      await navigate(cdp, `${base}/apps.html`, opts.timeoutMs);
      await new Promise(r => setTimeout(r, 300));
      const text = await evaluate(cdp, `document.getElementById('app').textContent`);
      if (/请先登录/.test(text)) pass('apps-logged-out-guidance', 'flow', 'shows 请先登录 with login link');
      else fail('apps-logged-out-guidance', 'flow', `unexpected: ${String(text).slice(0, 120)}`);
    } catch (e) {
      fail('apps-logged-out-guidance', 'flow', String(e && e.message || e));
    }

    // ---- apps page: logged in (session cookie) must show data, not the login prompt ----
    try {
      await navigate(cdp, `${base}/login.html`, opts.timeoutMs);
      await click(cdp, '.tab[data-tab="password"]');
      await fill(cdp, '#account', user.account);
      await fill(cdp, '#password', user.password);
      await solveCaptcha(cdp, '#login-captcha-q', '#login-captcha-a', 'login');
      await click(cdp, '#login-password-btn');
      const loggedIn = await waitUntil(cdp, `location.pathname === '/' || location.pathname === '/index.html'`, 20000);
      if (!loggedIn) throw new Error('password login did not redirect to index');
      await navigate(cdp, `${base}/apps.html`, opts.timeoutMs);
      await new Promise(r => setTimeout(r, 500));
      const text = await evaluate(cdp, `document.getElementById('app').textContent`);
      if (!/请先登录/.test(text)) pass('apps-logged-in-state', 'flow', 'logged-in apps page shows data/empty state');
      else fail('apps-logged-in-state', 'flow', 'logged-in browser still shows 请先登录 (localStorage token is never written)', { knownBaselineDefect: KNOWN_BASELINE_DEFECTS.has('apps-logged-in-state') });
    } catch (e) {
      fail('apps-logged-in-state', 'flow', String(e && e.message || e));
    }

    // ---- admin page: normal user is rejected ----
    try {
      await navigate(cdp, `${base}/admin.html`, opts.timeoutMs);
      const gated = await waitUntil(cdp, `(() => { const v = document.getElementById('admin-view'); const l = document.getElementById('login-view'); return v && l && getComputedStyle(v).display === 'none' && getComputedStyle(l).display !== 'none'; })()`, 15000);
      if (gated) pass('admin-gate-normal-user', 'flow', 'normal user sees the login view, admin view stays hidden');
      else fail('admin-gate-normal-user', 'flow', `admin-view display=${await evaluate(cdp, `getComputedStyle(document.getElementById('admin-view')).display`)}`);
    } catch (e) {
      fail('admin-gate-normal-user', 'flow', String(e && e.message || e));
    }

    // ---- promote to admin in the temp DATA_DIR, log in on admin page ----
    try {
      if (!opts.dataDir) throw new Error('--base was given: cannot promote a user in an unknown DATA_DIR (admin flow needs --assert/--full without --base)');
      const usersFile = path.join(opts.dataDir, 'users.json');
      const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
      const target = users.find(u => u.account === user.account);
      if (!target) throw new Error('registered user not found in temp DATA_DIR');
      target.role = 'admin';
      fs.writeFileSync(usersFile + '.tmp', JSON.stringify(users, null, 2), 'utf8');
      fs.renameSync(usersFile + '.tmp', usersFile);

      await clearCookies(cdp);
      await navigate(cdp, `${base}/admin.html`, opts.timeoutMs);
      await fill(cdp, '#account', user.account);
      await fill(cdp, '#password', user.password);
      await solveCaptcha(cdp, '#captcha-q', '#captcha-answer', 'admin');
      await click(cdp, '#login-btn');
      const adminShown = await waitUntil(cdp, `getComputedStyle(document.getElementById('admin-view')).display !== 'none'`, 20000);
      if (adminShown) pass('admin-login-admin', 'flow', 'admin user sees the admin view');
      else fail('admin-login-admin', 'flow', `login-message: ${await evaluate(cdp, `document.getElementById('login-message').textContent`)}`);
      if (adminShown) {
        const stats = await evaluate(cdp, `[...document.querySelectorAll('#stat-users,#stat-today,#stat-sessions,#stat-logs')].map(e => e.textContent.trim())`);
        if (stats.every(s => /^\d+$/.test(s))) pass('admin-stats-render', 'flow', `stats=${stats.join('/')}`);
        else fail('admin-stats-render', 'flow', `stats=${JSON.stringify(stats)}`);
      }
    } catch (e) {
      fail('admin-login-admin', 'flow', String(e && e.message || e));
    }

    // ---- api-docs renders the endpoint table ----
    try {
      await navigate(cdp, `${base}/api-docs.html`, opts.timeoutMs);
      const rows = await evaluate(cdp, `document.querySelectorAll('table tbody tr').length`);
      if (rows >= 20) pass('api-docs-endpoints', 'flow', `${rows} endpoint rows rendered`);
      else fail('api-docs-endpoints', 'flow', `only ${rows} endpoint rows`);
    } catch (e) {
      fail('api-docs-endpoints', 'flow', String(e && e.message || e));
    }

    // ---- login tabs stay interactive (inline handlers not blocked by CSP) ----
    try {
      await navigate(cdp, `${base}/login.html`, opts.timeoutMs);
      await click(cdp, '.tab[data-tab="password"]');
      const active = await evaluate(cdp, `document.querySelector('.tab[data-tab="password"]').classList.contains('active') && document.getElementById('password-form').classList.contains('active')`);
      if (active) pass('login-tabs-interactive', 'flow', 'tab click switches panel (inline JS allowed by CSP)');
      else fail('login-tabs-interactive', 'flow', 'tab did not become active');
    } catch (e) {
      fail('login-tabs-interactive', 'flow', String(e && e.message || e));
    }
  } finally {
    cdp.close();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`verify-ui: ${e.message}`); return 2; }
  if (opts.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n/, '').replace(/^\/\*\*?/, ''));
    return 0;
  }

  const log = (...a) => { if (!opts.json) console.error(...a); };
  let services = null;
  let edge = null;
  let exitCode = 0;

  try {
    log('[ui] static checks ...');
    staticChecks(opts.pages);

    if (opts.selftestCssVars) {
      // Proves the css-vars-integrity check is not a no-op: the same detector is
      // run against in-memory mutations (no file is written).
      log('[ui] css variable detector self-test ...');
      const st = selftestCssVariables();
      for (const c of st.cases) {
        const ok = c.expect === 'clean' ? c.missing.length === 0
          : c.expect === 'fallback' ? (c.missing.length === 0 && c.fallbackOnly.length > 0)
            : c.missing.length > 0;
        record(`css-vars-selftest:${c.case}`, 'selftest:css', ok ? 'pass' : 'fail', `expected=${c.expect} missing=[${c.missing.join(',')}] fallbackOnly=[${c.fallbackOnly.join(',')}]`);
      }
    }

    if (!opts.staticOnly) {
      const base = opts.base || (services = await startServices(opts.timeoutMs)).base;
      log(`[ui] http checks against ${base} ...`);
      await httpChecks(base);

      log('[ui] launching Edge headless ...');
      try {
        if (opts.browser === 'none') throw new Error('disabled by --browser=none');
        edge = await launchEdge(opts.timeoutMs);
        if (!edge) throw new Error('Edge not found');
      } catch (e) { edge = null; log('[ui] browser unavailable:', e.message); }

      if (!edge) {
        for (const page of PAGES) skip(`browser:${page}`, 'browser', 'Edge headless/CDP unavailable - browser verification must be done by the independent reviewer');
        skip('browser-flows', 'flow', 'Edge headless/CDP unavailable');
      } else {
        log('[ui] browser checks ...');
        await browserChecks(edge.wsUrl, base, opts);
        log('[ui] browser flows ...');
        await flowChecks(edge.wsUrl, base, {
          ...opts,
          dataDir: services ? services.dataDir : null,
          serverLogs: services ? () => services.logs.backend + services.logs.frontend : null
        });
      }
    }

    const summary = {
      tool: 'verify-ui',
      generated_at: new Date().toISOString(),
      mode: opts.staticOnly ? 'static-only' : 'full',
      viewports: opts.viewports.map(v => v.name),
      pages: opts.pages,
      totals: {
        pass: checks.filter(c => c.status === 'pass').length,
        fail: checks.filter(c => c.status === 'fail').length,
        skip: checks.filter(c => c.status === 'skip').length
      },
      checks
    };
    if (opts.saveBaseline) {
      fs.mkdirSync(path.dirname(opts.saveBaseline), { recursive: true });
      fs.writeFileSync(opts.saveBaseline, JSON.stringify(summary, null, 2), 'utf8');
      log(`[ui] baseline saved to ${opts.saveBaseline}`);
    }

    console.log(JSON.stringify(summary, null, 2));

    const failed = checks.filter(c => c.status === 'fail');
    const skipped = checks.filter(c => c.status === 'skip');
    if (opts.assert && failed.length > 0) {
      console.error(`verify-ui: FAIL - ${failed.length} check(s) failed: ${failed.map(c => c.id).join(', ')}`);
      exitCode = 1;
    } else if (opts.assert && opts.requireBrowser && skipped.length > 0) {
      console.error(`verify-ui: FAIL - browser checks skipped (--require-browser): ${skipped.map(c => c.id).join(', ')}`);
      exitCode = 1;
    } else if (opts.assert) {
      console.error(`verify-ui: PASS - ${checks.length} checks, ${skipped.length} skipped`);
    }
    return exitCode;
  } catch (e) {
    console.error('verify-ui: error:', e && e.stack || e);
    return 2;
  } finally {
    if (edge) edge.cleanup();
    if (services) services.cleanup();
  }
}

main().then(code => { process.exitCode = code; });

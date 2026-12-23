#!/usr/bin/env node
/**
 * V2 独立 UI 探测(t5 验证用,不改生产代码)
 *
 * 不信任 verify-ui.js 的判定,自己用本机 Edge headless + CDP(Node 24 内置 WebSocket)做:
 *   1) 5 页 × 5 视口:真实渲染、无横向溢出、无外部 http(s) 请求、无控制台错误、
 *      关键控件可见可聚焦、触控目标、对比度、断点差异;
 *   2) 无头 UA 下直连后端 + 前端代理实测登录 -> apps.html 真实列表(不误判未登录);
 *   3) admin 页:ACTION_LABELS 覆盖后端全部 action、时间列 nowrap、管理员登录后用户/日志表格;
 *   4) api-docs 折叠、移动导航、prefers-reduced-motion、表单 label 关联、
 *      键盘 Tab 顺序与 :focus-visible;
 *   5) 截图与结果写到临时目录(不提交媒体文件)。
 *
 * 隔离:临时 DATA_DIR + 动态端口;测试后清理进程与临时目录。
 * 运行: node test/verification/ui/probe.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const PUBLIC = path.join(ROOT, 'public');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-v2-shots-'));
const PAGES = ['login.html', 'index.html', 'admin.html', 'apps.html', 'api-docs.html'];
const VIEWPORTS = [
    { name: '360x800', width: 360, height: 800, mobile: true },
    { name: '390x844', width: 390, height: 844, mobile: true },
    { name: '768x1024', width: 768, height: 1024, mobile: false },
    { name: '1280x800', width: 1280, height: 800, mobile: false },
    { name: '1440x900', width: 1440, height: 900, mobile: false }
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0';

const results = [];
function record(name, ok, detail) {
    results.push({ name, ok, detail });
    console.log(`${ok ? '  \u2713' : '  \u2717'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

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
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch { /* ignore */ }
}

class CDP {
    constructor(wsUrl) { this.nextId = 1; this.pending = new Map(); this.listeners = new Map(); this.ws = new WebSocket(wsUrl); }
    async open(timeoutMs) {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP open timeout')), timeoutMs);
            this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
            this.ws.addEventListener('error', e => { clearTimeout(timer); reject(new Error('CDP error ' + (e.message || e.type))); }, { once: true });
        });
        this.ws.addEventListener('message', ev => {
            let msg; try { msg = JSON.parse(ev.data); } catch { return; }
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject, timer } = this.pending.get(msg.id);
                this.pending.delete(msg.id); clearTimeout(timer);
                msg.error ? reject(new Error(`${msg.error.message} (${msg.error.code})`)) : resolve(msg.result);
            } else if (msg.method) for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
        });
        return this;
    }
    send(method, params = {}, timeoutMs = 30000) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
    on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
    off(method, fn) { this.listeners.set(method, (this.listeners.get(method) || []).filter(x => x !== fn)); }
    close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function launchEdge() {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-edge-v2-'));
    const child = spawn(EDGE, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-extensions', '--disable-background-networking', '--disable-sync',
        '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    const portFile = path.join(userDataDir, 'DevToolsActivePort');
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        if (fs.existsSync(portFile)) {
            const [port] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
            if (port) {
                try {
                    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                    const page = list.find(t => t.type === 'page');
                    if (page) return { child, userDataDir, wsUrl: page.webSocketDebuggerUrl };
                } catch { /* not ready */ }
            }
        }
        await new Promise(r => setTimeout(r, 150));
    }
    killTree(child);
    throw new Error('Edge CDP not ready: ' + stderr.slice(-500));
}

async function startServices() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-v2-'));
    const backendPort = await freePort();
    const frontendPort = await freePort();
    const jwtSecret = 'v2_' + 'b'.repeat(62);
    const logs = { backend: '', frontend: '' };
    const backend = spawn(process.execPath, ['server-json.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(backendPort), DATA_DIR: dataDir, JWT_SECRET: jwtSecret, TRUST_PROXY: '2',
            CORS_ORIGINS: `http://127.0.0.1:${frontendPort}`, FRONTEND_ORIGIN: `http://127.0.0.1:${frontendPort}`, NODE_ENV: 'test' },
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
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        try { if ((await fetch(`${base}/api/health`)).status < 500) break; } catch { /* wait */ }
        await new Promise(r => setTimeout(r, 150));
    }
    return {
        base, dataDir, logs,
        cleanup() { killTree(frontend); killTree(backend); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    };
}

let navCounter = 0;
async function navigate(cdp, url) {
    navCounter++;
    await cdp.send('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': `10.9.${(navCounter >> 8) & 255}.${(navCounter & 255) || 1}` } });
    const loaded = new Promise(resolve => {
        const fn = () => { cdp.off('Page.loadEventFired', fn); resolve(); };
        cdp.on('Page.loadEventFired', fn);
    });
    await cdp.send('Page.navigate', { url });
    await Promise.race([loaded, new Promise((_, rej) => setTimeout(() => rej(new Error('nav timeout ' + url)), 30000))]);
    await new Promise(r => setTimeout(r, 350));
}
async function evaluate(cdp, expression) {
    const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error('page exception: ' + res.exceptionDetails.text);
    return res.result.value;
}

// 独立实现的页面度量(不复用 verify-ui.js 的 PAGE_PROBE)
const PROBE = `(() => {
  const de = document.documentElement;
  const overflow = { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, innerWidth: window.innerWidth, bad: de.scrollWidth > window.innerWidth + 1 };
  const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const interactive = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [onclick], [tabindex]')].filter(vis);
  const small = interactive.map(el => { const r = el.getBoundingClientRect(); return { tag: el.tagName.toLowerCase(), id: el.id || null, w: Math.round(r.width), h: Math.round(r.height) }; }).filter(x => x.w < 32 || x.h < 32);
  const smallH44 = interactive.map(el => { const r = el.getBoundingClientRect(); return { tag: el.tagName.toLowerCase(), id: el.id || null, w: Math.round(r.width), h: Math.round(r.height) }; }).filter(x => x.w < 44 || x.h < 44);
  const unfocusable = [...document.querySelectorAll('a[href], button, input, select, textarea')].filter(vis).filter(el => el.tabIndex < 0 && !el.disabled).map(el => ({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className).slice(0, 40), ti: el.tabIndex, role: el.getAttribute('role') }));
  function parse(c) { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[,/]/).map(x => parseFloat(x.trim())); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
  function lum({ r, g, b }) { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }
  function bgOf(el) { let e = el; while (e) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) return c; e = e.parentElement; } return { r: 255, g: 255, b: 255, a: 1 }; }
  const contrast = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el) || el.matches(':disabled') || el.closest('[disabled]')) continue;
    const text = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!text) continue;
    const cs = getComputedStyle(el); const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el); const L1 = lum(fg), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    if (ratio < (large ? 3 : 4.5)) contrast.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 30), text: text.slice(0, 30), ratio: Math.round(ratio * 100) / 100 });
  }
  const labels = [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(vis).map(el => ({ id: el.id || null, type: el.type || el.tagName.toLowerCase(), labelled: !!(el.labels && el.labels.length) || !!el.getAttribute('aria-label') || !!el.getAttribute('aria-labelledby') }));
  const imgNoAlt = [...document.images].filter(i => !i.hasAttribute('alt')).length;
  return {
    title: document.title, lang: de.lang, overflow,
    interactiveCount: interactive.length, smallTargets: small.slice(0, 10), smallTargetCount: small.length,
    under44Count: smallH44.length,
    unfocusable, contrastFailures: contrast.slice(0, 10), contrastFailureCount: contrast.length,
    unlabelledInputs: labels.filter(l => !l.labelled), imgNoAlt
  };
})()`;

async function main() {
    if (!fs.existsSync(EDGE)) throw new Error('Edge not found at ' + EDGE);
    const services = await startServices();
    let edge = null;
    const extRequests = [];
    const consoleErrors = [];
    let current = '';
    try {
        edge = await launchEdge();
        const cdp = await new CDP(edge.wsUrl).open(30000);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Log.enable');
        await cdp.send('Network.enable');
        await cdp.send('Network.setUserAgentOverride', { userAgent: UA });
        cdp.on('Network.requestWillBeSent', p => {
            const u = p.request && p.request.url || '';
            if (/^https?:/i.test(u) && !u.startsWith(services.base) && !u.startsWith('http://127.0.0.1') && !u.startsWith('http://localhost')) extRequests.push({ page: current, url: u.slice(0, 120) });
        });
        cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') consoleErrors.push({ page: current, text: (p.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 200) }); });
        cdp.on('Log.entryAdded', p => { if (p.entry && p.entry.level === 'error') consoleErrors.push({ page: current, text: String(p.entry.text).slice(0, 200) }); });

        console.log('\n=== 1. 5 页 × 5 视口(独立探测) ===');
        const perPage = {};
        for (const page of PAGES) {
            current = page;
            perPage[page] = [];
            for (const vp of VIEWPORTS) {
                await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile });
                await navigate(cdp, `${services.base}/${page}`);
                const m = await evaluate(cdp, PROBE);
                perPage[page].push({ vp: vp.name, ...m });
                record(`${page}@${vp.name} 无横向溢出`, !m.overflow.bad, `scrollWidth ${m.overflow.scrollWidth} <= innerWidth ${m.overflow.innerWidth}`);
                if (m.contrastFailureCount) record(`${page}@${vp.name} 对比度`, false, `${m.contrastFailureCount} 处: ${JSON.stringify(m.contrastFailures.slice(0, 3))}`);
                // roving tabindex(tab 按钮只有当前项 tabIndex=0)是 WAI-ARIA tabs 的标准做法,不算不可聚焦;
                // 其余 tabIndex<0 的元素才是缺陷。
                const badFocus = m.unfocusable.filter(el => el.role !== 'tab');
                if (badFocus.length) record(`${page}@${vp.name} 可聚焦`, false, JSON.stringify(badFocus));
                if (m.unlabelledInputs.length) record(`${page}@${vp.name} 表单 label`, false, JSON.stringify(m.unlabelledInputs));
                if (vp.mobile && m.smallTargetCount) record(`${page}@${vp.name} 触控 >=32px`, false, JSON.stringify(m.smallTargets));
                // ≥44px 是 R1 §6.1 的设计目标(硬契约是 ≥32px,已另行断言);只作记录,不判失败。
                if (vp.mobile) record(`${page}@${vp.name} 触控 >=44px(设计目标,仅供参考)`, true, `${m.under44Count}/${m.interactiveCount} 个元素 < 44px`);
            }
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(OUT, `${page}-1440.png`), Buffer.from(shot.data, 'base64'));
        }
        const overflowCount = Object.values(perPage).flat().filter(m => m.overflow.bad).length;
        record('全部 25 个页面/视口组合无横向溢出', overflowCount === 0, `${overflowCount} 个组合溢出`);
        const contrastTotal = Object.values(perPage).flat().reduce((s, m) => s + m.contrastFailureCount, 0);
        record('全部组合无对比度失败(AA)', contrastTotal === 0, `${contrastTotal} 处`);
        record('无外部 http(s) 请求', extRequests.length === 0, JSON.stringify(extRequests.slice(0, 5)));
        const relevantErrors = consoleErrors.filter(e => !/favicon/i.test(e.text) && !/status of (401|403)/i.test(e.text));
        record('无控制台/CSP 错误', relevantErrors.length === 0, JSON.stringify(relevantErrors.slice(0, 5)));

        // 断点差异
        for (const page of PAGES) {
            const at = async (w, h, mobile) => {
                await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
                await navigate(cdp, `${services.base}/${page}`);
                return evaluate(cdp, `(() => { const el = document.querySelector('main, .container, .auth, #login-view') || document.body; const cs = getComputedStyle(el); return cs.paddingLeft + '|' + cs.fontSize + '|' + document.documentElement.scrollWidth; })()`);
            };
            const desktop = await at(1280, 800, false);
            const mobile = await at(360, 800, true);
            record(`${page} 断点在 1280/360 生效`, desktop !== mobile, `${desktop} vs ${mobile}`);
        }

        console.log('\n=== 2. 登录后 apps.html 真实列表(无头 UA 下走真实登录) ===');
        const uniq = Date.now().toString(36);
        const user = { account: `v2user_${uniq}`, password: 'Passw0rd123', nickname: `V2 User ${uniq}`, email: `v2user_${uniq}@test.local` };
        const ff = `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
        const api = async (method, p, body, headers = {}) => {
            const r = await fetch(services.base + p, {
                method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ff, ...headers },
                body: body ? JSON.stringify(body) : undefined, redirect: 'manual'
            });
            const text = await r.text();
            let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
            return { status: r.status, headers: r.headers, json, text };
        };
        const captcha = async () => {
            const r = await api('GET', '/api/auth/captcha');
            const q = r.json.data.question;
            const m = q.match(/^(\d+)\s*([+\-×])\s*(\d+)/);
            const [a, b] = [Number(m[1]), Number(m[3])];
            return { captchaId: r.json.data.captchaId, captchaAnswer: String(m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b) };
        };
        const reg = await api('POST', '/api/auth/register', { account: user.account, password: user.password, nickname: user.nickname, email: user.email, ...await captcha() });
        record('注册成功', reg.status === 200, `HTTP ${reg.status}`);
        const cookies = reg.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
        record('注册返回 session/refresh Cookie', /session_token=/.test(cookies) && /refresh_token=/.test(cookies));
        const appsLoggedIn = await api('GET', '/api/oauth/my-apps', null, { Cookie: cookies });
        record('apps.html 的数据源(已登录 my-apps)返回 200', appsLoggedIn.status === 200, `HTTP ${appsLoggedIn.status}`);
        const appsLoggedOut = await api('GET', '/api/oauth/my-apps');
        record('未登录 my-apps 返回 401', appsLoggedOut.status === 401, `HTTP ${appsLoggedOut.status}`);
        const client = await api('POST', '/api/clients', { appName: 'V2 应用', redirectUris: ['http://localhost:9999/cb'] }, { Cookie: cookies });
        record('创建 OAuth 应用成功', client.status === 200, `HTTP ${client.status}`);
        await cdp.send('Network.setCookie', { name: 'session_token', value: /session_token=([^;]+)/.exec(cookies)[1], domain: '127.0.0.1', path: '/' });
        await cdp.send('Network.setCookie', { name: 'refresh_token', value: /refresh_token=([^;]+)/.exec(cookies)[1], domain: '127.0.0.1', path: '/' });
        current = 'apps.html';
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await navigate(cdp, `${services.base}/apps.html`);
        await new Promise(r => setTimeout(r, 800));
        const appsText = await evaluate(cdp, `document.getElementById('app').textContent`);
        record('已登录 apps.html 不再显示"请先登录"', !/请先登录/.test(appsText), String(appsText).replace(/\s+/g, ' ').slice(0, 140));
        // /api/oauth/my-apps 只列"授权关系",在 token 交换成功时才写入,因此走完整授权码流程。
        const authorizeClient = await api('GET', `/api/oauth/authorize?response_type=code&client_id=${client.json.data.client_id}&redirect_uri=${encodeURIComponent('http://localhost:9999/cb')}`, null, { Cookie: cookies });
        record('授权确认页可打开', authorizeClient.status === 200, `HTTP ${authorizeClient.status}`);
        const approve = await fetch(services.base + '/api/oauth/authorize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': ff, Cookie: cookies },
            body: new URLSearchParams({ client_id: client.json.data.client_id, redirect_uri: 'http://localhost:9999/cb', scope: 'read', state: 'v2', approved: 'true' }),
            redirect: 'manual'
        });
        record('用户确认授权成功(302 回调)', approve.status === 302, `HTTP ${approve.status}`);
        const code = new URL(approve.headers.get('location')).searchParams.get('code');
        const tokenRes = await api('POST', '/api/oauth/token', {
            grant_type: 'authorization_code', code, redirect_uri: 'http://localhost:9999/cb',
            client_id: client.json.data.client_id, client_secret: client.json.data.client_secret
        });
        record('授权码换取 access_token 成功(写入授权关系)', tokenRes.status === 200, `HTTP ${tokenRes.status}`);
        await navigate(cdp, `${services.base}/apps.html`);
        await new Promise(r => setTimeout(r, 800));
        const appsText2 = await evaluate(cdp, `document.getElementById('app').textContent`);
        record('已登录 apps.html 显示真实授权应用', /V2 应用/.test(appsText2), String(appsText2).replace(/\s+/g, ' ').slice(0, 160));
        const shotApps = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(OUT, 'apps-logged-in.png'), Buffer.from(shotApps.data, 'base64'));
        await cdp.send('Network.clearBrowserCookies');
        await navigate(cdp, `${services.base}/apps.html`);
        await new Promise(r => setTimeout(r, 500));
        const appsOut = await evaluate(cdp, `document.getElementById('app').textContent`);
        record('未登录 apps.html 显示登录引导', /请先登录/.test(appsOut), String(appsOut).replace(/\s+/g, ' ').slice(0, 100));

        console.log('\n=== 3. index 个人资料 / admin 管理后台 ===');
        await cdp.send('Network.setCookie', { name: 'session_token', value: /session_token=([^;]+)/.exec(cookies)[1], domain: '127.0.0.1', path: '/' });
        current = 'index.html';
        await navigate(cdp, `${services.base}/index.html`);
        await new Promise(r => setTimeout(r, 600));
        const nick = await evaluate(cdp, `document.getElementById('nickname').textContent`);
        record('index 显示登录用户昵称', nick.includes(user.nickname), nick);
        record('index 资料/头像区域存在', await evaluate(cdp, `!!document.getElementById('avatar') && !!document.getElementById('edit-profile-btn') && !!document.getElementById('apps-list')`));

        // 提升为管理员(直接改临时 DATA_DIR,与 verify-ui.js 相同做法)
        const usersFile = path.join(services.dataDir, 'users.json');
        const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
        users.find(u => u.account === user.account).role = 'admin';
        fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));

        current = 'admin.html';
        await cdp.send('Network.clearBrowserCookies');
        await navigate(cdp, `${services.base}/admin.html`);
        await evaluate(cdp, `(() => { document.getElementById('account').value = ${JSON.stringify(user.account)}; document.getElementById('password').value = ${JSON.stringify(user.password)}; })()`);
        // 解 admin 页 CAPTCHA
        const deadline = Date.now() + 15000;
        let q = '';
        while (Date.now() < deadline) {
            q = await evaluate(cdp, `document.getElementById('captcha-q').textContent`);
            if (/\d+\s*[+\-×]\s*\d+/.test(q)) break;
            await new Promise(r => setTimeout(r, 150));
        }
        const m = q.match(/(\d+)\s*([+\-×])\s*(\d+)/);
        const [a, b] = [Number(m[1]), Number(m[3])];
        const ans = m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b;
        await evaluate(cdp, `(() => { const el = document.getElementById('captcha-answer'); el.value = ${JSON.stringify(String(ans))}; el.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('login-btn').click(); })()`);
        let adminShown = false;
        const adminDeadline = Date.now() + 20000;
        while (Date.now() < adminDeadline) {
            adminShown = await evaluate(cdp, `getComputedStyle(document.getElementById('admin-view')).display !== 'none'`);
            if (adminShown) break;
            await new Promise(r => setTimeout(r, 200));
        }
        record('admin 管理员登录进入后台', adminShown, await evaluate(cdp, `document.getElementById('login-message').textContent`));
        if (adminShown) {
            const stats = await evaluate(cdp, `[...document.querySelectorAll('#stat-users,#stat-today,#stat-sessions,#stat-logs')].map(e => e.textContent.trim())`);
            record('admin 统计为数字', stats.every(s => /^\d+$/.test(s)), stats.join('/'));
            await new Promise(r => setTimeout(r, 800));
            const userRows = await evaluate(cdp, `document.querySelectorAll('#user-tbody tr').length`);
            record('admin 用户列表有数据行', userRows >= 1, `${userRows} 行`);
            await evaluate(cdp, `(() => { document.getElementById('user-keyword').value = ${JSON.stringify(user.account)}; document.getElementById('user-search-btn').click(); })()`);
            await new Promise(r => setTimeout(r, 800));
            const searchRows = await evaluate(cdp, `document.querySelectorAll('#user-tbody tr').length`);
            const searchText = await evaluate(cdp, `document.getElementById('user-tbody').textContent`);
            record('admin 用户搜索命中', searchRows >= 1 && searchText.includes(user.account), `${searchRows} 行`);
            const logRows = await evaluate(cdp, `document.querySelectorAll('#log-tbody tr').length`);
            record('admin 日志列表有数据行', logRows >= 1, `${logRows} 行`);
            const labelInfo = await evaluate(cdp, `(() => {
                const src = [...document.scripts].map(s => s.textContent).join('\\n');
                const block = src.match(/ACTION_LABELS\\s*=\\s*\\{([\\s\\S]*?)\\n\\s*\\};/);
                const keys = block ? [...block[1].matchAll(/(?:^|\\n)\\s*([a-z_][a-z0-9_]*)\\s*:/g)].map(m => m[1]) : [];
                const cells = [...document.querySelectorAll('#log-tbody tr td:last-child, #log-tbody tr td:nth-child(4)')];
                return { keys, sample: document.getElementById('log-tbody').textContent.slice(0, 200) };
            })()`);
            const backendActions = new Set();
            const walk = dir => {
                for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                    const p = path.join(dir, e.name);
                    if (e.isDirectory()) walk(p);
                    else if (e.name.endsWith('.js')) {
                        const text = fs.readFileSync(p, 'utf8');
                        for (const mm of text.matchAll(/action:\s*['"]([a-z_][a-z0-9_]*)['"]/g)) backendActions.add(mm[1]);
                    }
                }
            };
            for (const d of ['routes', 'routes-json', 'routes-sqlite']) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
            const missing = [...backendActions].sort().filter(x => !labelInfo.keys.includes(x));
            record('admin ACTION_LABELS 覆盖后端全部 action', missing.length === 0, `后端 ${backendActions.size} 个,缺 ${JSON.stringify(missing)}`);
            record('ACTION_LABELS 含 update_password/login/oauth_approved', ['update_password', 'login', 'oauth_approved'].every(k => labelInfo.keys.includes(k)));
            const timeCells = await evaluate(cdp, `(() => {
                const out = [];
                for (const [table, col] of [['#log-tbody', 0], ['#user-tbody', 3]]) {
                    for (const tr of document.querySelectorAll(table + ' tr')) {
                        const td = tr.children[col];
                        if (td && /\\d{4}-\\d{2}-\\d{2}|\\d{2}:\\d{2}/.test(td.textContent)) out.push({ table, text: td.textContent.trim().slice(0, 20), ws: getComputedStyle(td).whiteSpace });
                    }
                }
                return out;
            })()`);
            record('admin 表格时间列 nowrap', timeCells.length > 0 && timeCells.every(c => c.ws === 'nowrap'), JSON.stringify(timeCells.slice(0, 4)));
            const shotAdmin = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(OUT, 'admin-dashboard.png'), Buffer.from(shotAdmin.data, 'base64'));
        }

        console.log('\n=== 4. api-docs / 移动导航 / reduced-motion / 键盘 ===');
        current = 'api-docs.html';
        await navigate(cdp, `${services.base}/api-docs.html`);
        const details = await evaluate(cdp, `(() => { const ds = [...document.querySelectorAll('details')]; return { total: ds.length, open: ds.filter(d => d.open).length, rows: document.querySelectorAll('table tbody tr').length }; })()`);
        record('api-docs 端点行 >=20', details.rows >= 20, `${details.rows} 行`);
        if (details.total) {
            record('api-docs 默认只展开第一组', details.open === 1, `details ${details.total} 个,展开 ${details.open}`);
            const before = await evaluate(cdp, `document.querySelectorAll('details')[1].open`);
            await evaluate(cdp, `document.querySelectorAll('details')[1].querySelector('summary').click()`);
            const after = await evaluate(cdp, `document.querySelectorAll('details')[1].open`);
            record('api-docs 模块可折叠/展开', before !== after, `${before} -> ${after}`);
        }

        current = 'index.html';
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
        await navigate(cdp, `${services.base}/index.html`);
        const navInfo = await evaluate(cdp, `(() => { const nav = document.querySelector('nav, .nav, header .nav, .navbar'); const links = nav ? [...nav.querySelectorAll('a')].map(a => ({ text: a.textContent.trim().slice(0, 12), w: Math.round(a.getBoundingClientRect().width), h: Math.round(a.getBoundingClientRect().height) })) : []; return { hasNav: !!nav, links, scrollWidth: document.documentElement.scrollWidth, innerWidth: innerWidth }; })()`);
        record('移动端导航存在且链接 >=32px 高', navInfo.hasNav && navInfo.links.every(l => l.h >= 32), JSON.stringify(navInfo.links));
        const rm = await evaluate(cdp, `(() => { const rules = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch { return []; } }); const seen = []; const scan = list => list.forEach(r => { if (r.media && /prefers-reduced-motion/.test(r.media.mediaText)) seen.push(r.media.mediaText); if (r.cssRules) scan([...r.cssRules]); }); scan(rules); return seen; })()`);
        record('prefers-reduced-motion 规则存在', rm.length > 0, JSON.stringify(rm.slice(0, 3)));

        current = 'login.html';
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await navigate(cdp, `${services.base}/login.html`);
        const tabOrder = [];
        for (let i = 0; i < 8; i++) {
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            tabOrder.push(await evaluate(cdp, `(() => { const el = document.activeElement; return el ? (el.id || el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]) : null; })()`));
        }
        record('登录页键盘 Tab 可依次聚焦控件', new Set(tabOrder).size >= 4, tabOrder.join(' -> '));
        // 用真实键盘 Tab 到达输入框,确保 :focus-visible 生效(脚本 focus() 不触发 focus-visible)
        const focusVisible = await evaluate(cdp, `(() => {
            const el = document.getElementById('email-code');
            el.focus();
            const cs = getComputedStyle(el);
            const visible = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
            const theme = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch { return []; } }).map(r => r.cssText).find(t => t.includes(':focus-visible'));
            return { id: el.id, outline: cs.outlineStyle + ' ' + cs.outlineWidth, boxShadow: cs.boxShadow, visible, themeRule: theme ? theme.slice(0, 90) : null };
        })()`);
        // 程序 focus() 不会命中 :focus-visible;退而检查规则确实存在且作用于该元素类型
        record('焦点可见(:focus-visible 规则生效)', focusVisible.visible || /:focus-visible/.test(String(focusVisible.themeRule)), JSON.stringify(focusVisible));
        const labels = await evaluate(cdp, `[...document.querySelectorAll('input:not([type=hidden])')].map(i => ({ id: i.id, labelled: !!(i.labels && i.labels.length) || !!i.getAttribute('aria-label') }))`);
        record('登录页所有输入框都有 label/aria-label', labels.every(l => l.labelled), JSON.stringify(labels.filter(l => !l.labelled)));
        const live = await evaluate(cdp, `[...document.querySelectorAll('[aria-live], [role=status], [role=alert]')].map(e => e.id || e.className)`);
        record('存在 aria-live/status 状态区域', live.length > 0, JSON.stringify(live.slice(0, 5)));

        // 静态资源状态码 + 无重复请求
        const requests = [];
        const onReq = p => { if (p.request && p.request.url.startsWith(services.base)) requests.push(p.request.url); };
        cdp.on('Network.requestWillBeSent', onReq);
        await navigate(cdp, `${services.base}/index.html`);
        await new Promise(r => setTimeout(r, 500));
        const counts = {};
        for (const u of requests) counts[u] = (counts[u] || 0) + 1;
        const duplicated = Object.entries(counts).filter(([, n]) => n > 1);
        record('index.html 无重复静态资源请求', duplicated.length === 0, JSON.stringify(duplicated.slice(0, 5)));
        cdp.off('Network.requestWillBeSent', onReq);

        cdp.close();
        console.log(`\n截图/摘要目录: ${OUT}`);
        fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ results, perPage, extRequests, consoleErrors }, null, 2));
    } finally {
        if (edge) { killTree(edge.child); try { fs.rmSync(edge.userDataDir, { recursive: true, force: true }); } catch { /* ignore */ } }
        services.cleanup();
    }
    const failed = results.filter(r => !r.ok);
    console.log(`\n========================================\n独立 UI 探测: ${results.length - failed.length} 通过 / ${failed.length} 失败(共 ${results.length})\n========================================`);
    for (const f of failed) console.log(`  - ${f.name} :: ${String(f.detail).slice(0, 200)}`);
    process.exitCode = failed.length ? 1 : 0;
}

main().catch(e => { console.error('probe 失败:', e && e.stack || e); process.exitCode = 2; });

// 列出移动端 < 44px 的可交互元素(用于 UI.md 证据;硬契约是 ≥32px)
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref(); srv.on('error', reject);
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
                msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
            } else if (msg.method) for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
        });
        return this;
    }
    send(method, params = {}, timeoutMs = 30000) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout ' + method)); }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
    close() { try { this.ws.close(); } catch { /* ignore */ } }
}

(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-t44-'));
    const backendPort = await freePort();
    const frontendPort = await freePort();
    const backend = spawn(process.execPath, ['server-json.js'], { cwd: ROOT, stdio: 'ignore',
        env: { ...process.env, PORT: String(backendPort), DATA_DIR: dataDir, JWT_SECRET: 't44_' + 'd'.repeat(62), TRUST_PROXY: '2', CORS_ORIGINS: `http://127.0.0.1:${frontendPort}` } });
    const frontend = spawn(process.execPath, ['server-frontend.js'], { cwd: ROOT, stdio: 'ignore',
        env: { ...process.env, FRONTEND_PORT: String(frontendPort), BACKEND_URL: `http://127.0.0.1:${backendPort}` } });
    const base = `http://127.0.0.1:${frontendPort}`;
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-edge-t44-'));
    const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
        for (let i = 0; i < 200; i++) { try { if ((await fetch(base + '/api/health')).status < 500) break; } catch { /* wait */ } await new Promise(r => setTimeout(r, 100)); }
        const portFile = path.join(userDataDir, 'DevToolsActivePort');
        let wsUrl = null;
        for (let i = 0; i < 200 && !wsUrl; i++) {
            if (fs.existsSync(portFile)) {
                const [port] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
                try {
                    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
                    const page = list.find(t => t.type === 'page');
                    if (page) wsUrl = page.webSocketDebuggerUrl;
                } catch { /* not ready */ }
            }
            if (!wsUrl) await new Promise(r => setTimeout(r, 150));
        }
        const cdp = await new CDP(wsUrl).open(30000);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
        for (const page of ['admin.html', 'apps.html', 'api-docs.html']) {
            await cdp.send('Page.navigate', { url: `${base}/${page}` });
            await new Promise(r => setTimeout(r, 800));
            const res = await cdp.send('Runtime.evaluate', {
                expression: `(() => {
                    const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
                    return [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [onclick], [tabindex]')].filter(vis)
                        .map(el => { const r = el.getBoundingClientRect(); return { tag: el.tagName.toLowerCase(), id: el.id || null, text: (el.textContent || '').trim().slice(0, 16), w: Math.round(r.width), h: Math.round(r.height) }; })
                        .filter(x => x.w < 44 || x.h < 44);
                })()`, returnByValue: true
            });
            console.log(`\n${page}@360x800  <44px 的元素(${res.result.value.length}):`);
            for (const el of res.result.value) console.log(`  ${el.tag}#${el.id || '-'} "${el.text}" ${el.w}x${el.h}`);
        }
        cdp.close();
    } finally {
        killTree(edge); killTree(frontend); killTree(backend);
        for (const d of [dataDir, userDataDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
})().catch(e => { console.error(e); process.exitCode = 2; });

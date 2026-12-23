// 验证 focus-visible:真实键盘 Tab 到达元素后读 outline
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
    on(m, fn) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(fn); }
    off(m, fn) { this.listeners.set(m, (this.listeners.get(m) || []).filter(x => x !== fn)); }
    close() { try { this.ws.close(); } catch { /* ignore */ } }
}

(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-fv-'));
    const backendPort = await freePort();
    const frontendPort = await freePort();
    const backend = spawn(process.execPath, ['server-json.js'], { cwd: ROOT, stdio: 'ignore',
        env: { ...process.env, PORT: String(backendPort), DATA_DIR: dataDir, JWT_SECRET: 'fv_' + 'c'.repeat(62), TRUST_PROXY: '2', CORS_ORIGINS: `http://127.0.0.1:${frontendPort}` } });
    const frontend = spawn(process.execPath, ['server-frontend.js'], { cwd: ROOT, stdio: 'ignore',
        env: { ...process.env, FRONTEND_PORT: String(frontendPort), BACKEND_URL: `http://127.0.0.1:${backendPort}` } });
    const base = `http://127.0.0.1:${frontendPort}`;
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-edge-fv-'));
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
        const evalJs = async expr => (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
        await cdp.send('Page.navigate', { url: `${base}/login.html` });
        await new Promise(r => setTimeout(r, 1500));
        const order = [];
        for (let i = 0; i < 6; i++) {
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            const info = await evalJs(`(() => { const el = document.activeElement; if (!el) return null; const cs = getComputedStyle(el); return { id: el.id || el.tagName, outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor, boxShadow: cs.boxShadow, borderColor: cs.borderColor, matchesFV: el.matches(':focus-visible') }; })()`);
            order.push(info);
        }
        console.log(JSON.stringify(order, null, 2));
        const withOutline = order.filter(o => o && o.matchesFV && ((o.outline.startsWith('solid') && parseFloat(o.outline.split(' ')[1]) > 0) || o.boxShadow !== 'none' || o.borderColor !== 'rgb(0, 0, 0)'));
        console.log(`focus-visible 命中且 outline 生效: ${withOutline.length}/${order.filter(o => o && o.matchesFV).length}`);
        cdp.close();
        process.exitCode = withOutline.length > 0 ? 0 : 1;
    } finally {
        killTree(edge); killTree(frontend); killTree(backend);
        for (const d of [dataDir, userDataDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
})().catch(e => { console.error(e); process.exitCode = 2; });

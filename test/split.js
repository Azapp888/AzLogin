/**
 * 前后端分离架构端到端测试
 * 测试:前端 3001 提供页面 + 代理 /api 到后端 8001
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const BACKEND_PORT = 8101;
const FRONTEND_PORT = 3101;
const BACKEND_URL = `http://localhost:${BACKEND_PORT}`;
const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;
const TEST_DATA_DIR = path.resolve(__dirname, 'test-data-split');

if (fs.existsSync(TEST_DATA_DIR)) {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

let backendProc, frontendProc;
let passed = 0, failed = 0;
const cookies = new Map();

function assert(cond, msg) {
    if (cond) {
        console.log(`  ✓ ${msg}`);
        passed++;
    } else {
        console.error(`  ✗ ${msg}`);
        failed++;
    }
}

async function request(method, url, body, headers = {}) {
    const hdrs = { ...headers };
    if (body !== undefined && body !== null && method !== 'GET') {
        hdrs['Content-Type'] = 'application/json';
    }
    const cookieStr = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookieStr) hdrs['Cookie'] = cookieStr;

    const opts = { method, headers: hdrs, redirect: 'manual' };
    if (body !== undefined && body !== null && method !== 'GET') {
        opts.body = JSON.stringify(body);
    }

    const res = await fetch(url, opts);
    const setCookies = res.headers.getSetCookie?.() || [];
    for (const sc of setCookies) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) cookies.set(m[1], m[2]);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers, text };
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    console.log('\n=== 前后端分离架构测试 ===\n');

    // ---- 启动后端 ----
    console.log(`启动后端(端口 ${BACKEND_PORT})...`);
    backendProc = spawn('node', ['server-json.js'], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env,
            PORT: String(BACKEND_PORT),
            DATA_DIR: TEST_DATA_DIR,
            FRONTEND_ORIGIN: FRONTEND_URL,
            CORS_ORIGINS: FRONTEND_URL,
            TRUST_PROXY: 'false'
        },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    backendProc.stdout.on('data', () => {});
    backendProc.stderr.on('data', d => process.stderr.write('[backend] ' + d));

    // 等待后端
    for (let i = 0; i < 30; i++) {
        try {
            const r = await fetch(BACKEND_URL + '/api/health');
            if (r.ok) break;
        } catch {}
        await sleep(200);
    }

    // ---- 启动前端 ----
    console.log(`启动前端(端口 ${FRONTEND_PORT})...`);
    frontendProc = spawn('node', ['server-frontend.js'], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env,
            FRONTEND_PORT: String(FRONTEND_PORT),
            BACKEND_URL: BACKEND_URL
        },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    frontendProc.stdout.on('data', () => {});
    frontendProc.stderr.on('data', d => process.stderr.write('[frontend] ' + d));

    for (let i = 0; i < 30; i++) {
        try {
            const r = await fetch(FRONTEND_URL + '/login');
            if (r.ok) break;
        } catch {}
        await sleep(200);
    }
    await sleep(500);

    // ---- 测试 1:后端直接访问 ----
    console.log('\n--- 测试 1:后端 8001 直接访问 ---');
    let r = await request('GET', BACKEND_URL + '/api/health');
    assert(r.status === 200 && r.data.success, '后端 health 接口正常');
    assert(r.data.frontend === FRONTEND_URL, '后端返回正确的前端地址');

    // ---- 测试 2:前端直接访问页面 ----
    console.log('\n--- 测试 2:前端 3001 页面访问 ---');
    r = await request('GET', FRONTEND_URL + '/');
    assert(r.status === 200, '前端根路径返回 200');
    assert(typeof r.data === 'string' && r.data.includes('个人中心'), '前端提供个人中心页面');

    r = await request('GET', FRONTEND_URL + '/login');
    assert(r.status === 200, '前端 /login 返回 200');
    assert(typeof r.data === 'string' && r.data.includes('Azapp'), '登录页包含 Azapp 标题');
    assert(typeof r.data === 'string' && r.data.includes('tab'), '登录页包含 tab 切换代码');
    assert(typeof r.data === 'string' && r.data.includes('getRedirectUrl'), '登录页包含 redirect 处理');

    // ---- 测试 3:前端代理 /api 到后端 ----
    console.log('\n--- 测试 3:前端代理 /api 到后端 ---');
    r = await request('GET', FRONTEND_URL + '/api/health');
    assert(r.status === 200 && r.data.success, '通过前端代理访问 /api/health 成功');
    assert(r.data.message === '后端服务正常运行', '代理返回后端数据');

    r = await request('GET', FRONTEND_URL + '/api/auth/captcha');
    assert(r.status === 200 && r.data.success, '通过代理获取 CAPTCHA 成功');
    assert(r.data.data.captchaId && r.data.data.question, 'CAPTCHA 数据完整');

    // ---- 测试 4:Cookie 透传(登录后通过代理保持会话) ----
    console.log('\n--- 测试 4:Cookie 透传(注册+登录) ---');
    const captcha = await request('GET', FRONTEND_URL + '/api/auth/captcha');
    const captchaId = captcha.data.data.captchaId;
    const question = captcha.data.data.question;
    const m = question.match(/(\d+)\s*([+\-×])\s*(\d+)/);
    let answer = 0;
    if (m) {
        const a = parseInt(m[1]), b = parseInt(m[3]);
        answer = m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b;
    }

    r = await request('POST', FRONTEND_URL + '/api/auth/register', {
        account: 'splittest', password: 'Pass1234', nickname: 'SplitTester',
        captchaId, captchaAnswer: String(answer)
    });
    assert(r.status === 200 && r.data.success, '通过代理注册成功');
    assert(cookies.has('session_token'), 'Cookie 通过代理正确设置到浏览器');

    // ---- 测试 5:通过代理访问受保护接口 ----
    console.log('\n--- 测试 5:通过代理访问受保护接口 ---');
    r = await request('GET', FRONTEND_URL + '/api/auth/check');
    assert(r.status === 200 && r.data.success, '通过代理检查登录状态成功');
    assert(r.data.data.user.account === 'splittest', '返回正确的用户信息');

    r = await request('GET', FRONTEND_URL + '/api/oauth/my-apps');
    assert(r.status === 200 && r.data.success, '通过代理获取授权应用列表成功');

    // ---- 测试 6:登出 ----
    console.log('\n--- 测试 6:通过代理登出 ---');
    r = await request('POST', FRONTEND_URL + '/api/auth/logout');
    assert(r.status === 200 && r.data.success, '登出成功');
    cookies.clear();

    r = await request('GET', FRONTEND_URL + '/api/auth/check');
    assert(r.status === 401, '登出后访问受保护接口被拒绝');

    // ---- 测试 7:静态资源访问 ----
    console.log('\n--- 测试 7:静态资源访问 ---');
    // 仓库已按 README 说明移除媒体文件(public/icon.png),此处断言"确实不存在",
    // 而不是断言 200 —— 否则 npm test 的 && 链会在这里断开(审计 S1-28)。
    r = await request('GET', FRONTEND_URL + '/icon.png');
    assert(r.status === 404, '已移除的 icon.png 返回 404(不再作为阻断断言)');

    console.log(`\n========================================`);
    console.log(`前后端分离测试结果: ${passed} 通过, ${failed} 失败`);
    console.log(`========================================\n`);

    backendProc.kill();
    frontendProc.kill();
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => {
    console.error('测试异常:', e);
    if (backendProc) backendProc.kill();
    if (frontendProc) frontendProc.kill();
    process.exit(1);
});

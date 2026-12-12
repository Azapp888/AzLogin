/**
 * 登录系统功能测试
 * 覆盖:CAPTCHA、注册、登录、账户锁定、修改密码、刷新、登出、安全防护
 * 运行: node test/functional.js
 */
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_PORT = 3999;
const BASE = `http://localhost:${TEST_PORT}`;

// 测试数据目录(隔离,不污染生产数据)
const TEST_DATA_DIR = path.join(__dirname, 'test-data');
if (fs.existsSync(TEST_DATA_DIR)) {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

let serverProc;
let passed = 0, failed = 0;
const cookieJar = {};

function assert(cond, msg) {
    if (cond) {
        console.log(`  ✓ ${msg}`);
        passed++;
    } else {
        console.error(`  ✗ ${msg}`);
        failed++;
    }
}

async function request(method, pathStr, body) {
    const headers = { 'Content-Type': 'application/json' };
    const cookies = Object.entries(cookieJar).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookies) headers['Cookie'] = cookies;

    const opts = { method, headers };
    if (body) opts.body = JSON.stringify(body);

    const res = await fetch(BASE + pathStr, opts);

    // 收集 set-cookie
    const setCookies = res.headers.getSetCookie?.() || [];
    for (const sc of setCookies) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) cookieJar[m[1]] = m[2];
    }
    let data;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
}

async function getCaptcha() {
    const { data } = await request('GET', '/api/auth/captcha');
    return data;
}

// 解出数学验证码答案
function solveCaptcha(question) {
    const m = question.match(/^(\d+)\s*([+\-×])\s*(\d+)/);
    if (!m) return 0;
    const a = parseInt(m[1], 10);
    const b = parseInt(m[3], 10);
    switch (m[2]) {
        case '+': return a + b;
        case '-': return a - b;
        case '×': return a * b;
        default: return 0;
    }
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    // 启动服务器
    process.env.PORT = TEST_PORT;
    process.env.CORS_ORIGINS = '';
    process.env.DATA_DIR = TEST_DATA_DIR;
    serverProc = spawn('node', ['server-json.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: TEST_DATA_DIR },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    serverProc.stdout.on('data', d => {});
    serverProc.stderr.on('data', d => process.stderr.write(d));

    // 等待服务启动
    let ready = false;
    for (let i = 0; i < 30; i++) {
        try {
            const r = await fetch(BASE + '/api/health');
            if (r.ok) { ready = true; break; }
        } catch {}
        await sleep(200);
    }
    if (!ready) { console.error('服务器启动失败'); process.exit(1); }

    console.log('\n=== 1. 健康检查 ===');
    let r = await request('GET', '/api/health');
    assert(r.status === 200 && r.data.success, '健康检查接口正常');

    console.log('\n=== 2. CAPTCHA 接口 ===');
    r = await request('GET', '/api/auth/captcha');
    assert(r.status === 200 && r.data.success && r.data.data.captchaId && r.data.data.question, 'CAPTCHA 生成成功');
    const captchaId = r.data.data.captchaId;
    const captchaAnswer = solveCaptcha(r.data.data.question);
    assert(captchaAnswer !== null, `CAPTCHA 题目可解: ${r.data.data.question} = ${captchaAnswer}`);

    console.log('\n=== 3. 注册(无 CAPTCHA 应失败) ===');
    r = await request('POST', '/api/auth/register', {
        account: 'testuser', password: 'Pass1234', nickname: 'Tester'
    });
    assert(r.status === 400 && r.data.requireCaptcha, '缺少 CAPTCHA 时正确拒绝');

    console.log('\n=== 4. 注册(弱密码应失败) ===');
    r = await request('POST', '/api/auth/register', {
        account: 'testuser', password: '123', nickname: 'Tester',
        captchaId, captchaAnswer: String(captchaAnswer)
    });
    assert(r.status === 400 && /密码/.test(r.data.message), '弱密码被拒绝');

    console.log('\n=== 5. 注册(账号格式校验) ===');
    let cap = await getCaptcha();
    r = await request('POST', '/api/auth/register', {
        account: 'bad user!', password: 'Pass1234', nickname: 'Tester',
        captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
    });
    assert(r.status === 400 && /账号/.test(r.data.message), '非法账号名被拒绝');

    console.log('\n=== 6. 正常注册 ===');
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/register', {
        account: 'testuser', password: 'Pass1234', nickname: 'Tester',
        captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
    });
    assert(r.status === 200 && r.data.success && r.data.data.user.account === 'testuser', '注册成功并返回用户信息');
    assert(cookieJar.session_token && cookieJar.refresh_token, '注册后设置了认证 Cookie');

    console.log('\n=== 7. 重复注册应失败 ===');
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/register', {
        account: 'testuser', password: 'Pass1234', nickname: 'Tester2',
        captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
    });
    assert(r.status === 400 && /已存在/.test(r.data.message), '重复账号被拒绝');

    console.log('\n=== 8. 登录状态检查 ===');
    r = await request('GET', '/api/auth/check');
    assert(r.status === 200 && r.data.data.user.account === 'testuser', '登录状态检查正确');

    console.log('\n=== 9. 获取用户信息 ===');
    r = await request('GET', '/api/auth/profile');
    assert(r.status === 200 && r.data.data.user.nickname === 'Tester', '获取用户信息正确');

    console.log('\n=== 10. 更新用户资料 ===');
    r = await request('PUT', '/api/auth/profile', { nickname: 'TesterUpdated' });
    assert(r.status === 200 && r.data.data.user.nickname === 'TesterUpdated', '更新昵称成功');

    console.log('\n=== 11. 错误密码登录(验证不通过) ===');
    // 清除 cookie 模拟未登录
    delete cookieJar.session_token;
    delete cookieJar.refresh_token;
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/login', {
        account: 'testuser', password: 'WrongPass1',
        captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
    });
    assert(r.status === 401 && /账号或密码错误/.test(r.data.message), '错误密码被拒绝');
    assert(/剩余尝试次数/.test(r.data.message), '返回剩余尝试次数');

    console.log('\n=== 12. 正常登录 ===');
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/login', {
        account: 'testuser', password: 'Pass1234',
        captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
    });
    assert(r.status === 200 && r.data.success, '正确密码登录成功');
    assert(cookieJar.session_token, '登录后设置了 session cookie');

    console.log('\n=== 13. 修改密码(旧密码错误) ===');
    r = await request('PUT', '/api/auth/password', { currentPassword: 'WrongOld1', newPassword: 'NewPass1234' });
    assert(r.status === 401 && /当前密码错误/.test(r.data.message), '旧密码错误时拒绝修改');

    console.log('\n=== 14. 修改密码(新旧相同) ===');
    r = await request('PUT', '/api/auth/password', { currentPassword: 'Pass1234', newPassword: 'Pass1234' });
    assert(r.status === 400 && /不能与旧密码相同/.test(r.data.message), '新旧密码相同时拒绝');

    console.log('\n=== 15. 修改密码成功 ===');
    r = await request('PUT', '/api/auth/password', { currentPassword: 'Pass1234', newPassword: 'NewPass1234' });
    assert(r.status === 200 && r.data.success, '修改密码成功');

    console.log('\n=== 16. 刷新会话 ===');
    const oldSession = cookieJar.session_token;
    r = await request('POST', '/api/auth/refresh');
    assert(r.status === 200 && r.data.success, '刷新会话成功');
    assert(cookieJar.session_token !== oldSession, 'session token 已轮换');

    console.log('\n=== 17. 登出 ===');
    r = await request('POST', '/api/auth/logout');
    assert(r.status === 200 && r.data.success, '登出成功');

    console.log('\n=== 18. 登出后访问受保护接口 ===');
    r = await request('GET', '/api/auth/profile');
    assert(r.status === 401, '登出后访问 profile 被拒绝');

    console.log('\n=== 19. 账户锁定测试 ===');
    console.log('  连续5次错误登录...');
    for (let i = 0; i < 5; i++) {
        cap = await getCaptcha();
        await request('POST', '/api/auth/login', {
            account: 'testuser', password: 'WrongPass' + i,
            captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
        });
    }
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/login', {
        account: 'testuser', password: 'NewPass1234',
        captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
    });
    assert(r.status === 429 && /锁定/.test(r.data.message), '5次失败后账号被锁定');

    console.log('\n=== 20. CAPTCHA 错误应失败 ===');
    r = await request('POST', '/api/auth/login', {
        account: 'testuser', password: 'NewPass1234',
        captchaId: 'invalid', captchaAnswer: '0'
    });
    assert(r.status === 400 && /验证码/.test(r.data.message), '错误 CAPTCHA 被拒绝');

    console.log('\n=== 21. 密码哈希安全验证 ===');
    const usersFile = path.join(TEST_DATA_DIR, 'users.json');
    const users = fs.existsSync(usersFile) ? JSON.parse(fs.readFileSync(usersFile)) : [];
    const u = users.find(x => x.account === 'testuser');
    assert(u && u.password_hash && u.password_hash.startsWith('$2'), '密码以 bcrypt 哈希存储');
    assert(!u.password_hash.includes('Pass'), '明文密码未泄露到存储');
    assert(u.failed_login_count >= 5, '失败登录次数已记录');

    console.log('\n=== 22. 验证码哈希存储验证 ===');
    // 发信路径必须显式开关:未开启时不触发真实 SMTP(否则会拿开发者邮箱真发信)
    const smtpConfigured = !!(process.env.SMTP_USER && process.env.SMTP_PASS
        && !/your_|example|change/i.test(process.env.SMTP_USER));
    const allowSendMail = process.env.TEST_SEND_MAIL === '1';
    if (!allowSendMail) {
        console.log('  (SKIP) 未显式开启发信:需要 TEST_SEND_MAIL=1' + (smtpConfigured ? '(SMTP 已配置)' : '(且 SMTP 未配置)'));
    } else if (!smtpConfigured) {
        console.log('  (SKIP) SMTP 未配置:缺少 SMTP_USER / SMTP_PASS');
    } else {
        // 触发一次 send-code:验证码哈希会在发信前落库
        await request('POST', '/api/auth/send-code', { email: 'newuser@test.com' }).catch(() => {});
    }
    try {
        const vFile = path.join(TEST_DATA_DIR, 'email_verifications.json');
        const v = fs.existsSync(vFile) ? JSON.parse(fs.readFileSync(vFile)) : [];
        if (v.length > 0) {
            const hasHash = v.some(x => x.code_hash);
            const noPlain = v.every(x => !x.code);
            assert(hasHash, '验证码以哈希形式存储');
            assert(noPlain, '验证码明文未存储');
        } else {
            console.log('  (跳过:无验证码记录)');
        }
    } catch (e) {
        console.log('  (跳过:验证码文件不存在)');
    }

    console.log('\n=== 23. 速率限制测试 ===');
    console.log('  快速发起15次登录请求...');
    let limited = false;
    for (let i = 0; i < 15; i++) {
        cap = await getCaptcha();
        const rr = await request('POST', '/api/auth/login', {
            account: 'x', password: 'y',
            captchaId: cap.data.captchaId, captchaAnswer: String(solveCaptcha(cap.data.question))
        });
        if (rr.status === 429 && /频繁/.test(rr.data.message)) { limited = true; break; }
    }
    assert(limited, '速率限制触发');

    console.log(`\n========================================`);
    console.log(`测试结果: ${passed} 通过, ${failed} 失败`);
    console.log(`========================================\n`);

    serverProc.kill();
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => {
    console.error('测试执行异常:', e);
    if (serverProc) serverProc.kill();
    process.exit(1);
});

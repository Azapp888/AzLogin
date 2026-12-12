/**
 * 管理员后台功能测试
 * 覆盖:管理员权限拦截、统计、用户列表、封禁/解封、解锁、重置密码、会话吊销、日志查询、删除用户
 * 运行: node test/admin.js
 */
const path = require('path');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

// 端口不写死:3998 之类固定端口可能被本机别的进程占着,
// 那样健康检查会打到别人的服务器上,失败信息会变成看不懂的 TypeError。
let TEST_PORT = 0;
let BASE = '';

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

// 测试数据目录(隔离,不污染生产数据)
const TEST_DATA_DIR = path.join(__dirname, 'test-data-admin');
if (fs.existsSync(TEST_DATA_DIR)) {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

// 管理员账号(管理员身份只认 user.role === 'admin',注册后需在测试库里把 role 置上)
const ADMIN_ACCOUNT = 'adminuser';
const NORMAL_ACCOUNT = 'normaluser';

/**
 * 把测试库里某账号提升为管理员。
 * 生产环境靠初始化脚本 / 手工改数据设置 role=admin;测试里直接在隔离的测试数据目录上写。
 */
function promoteToAdmin(account) {
    const usersFile = path.join(TEST_DATA_DIR, 'users.json');
    const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
    const target = users.find(u => u.account === account);
    if (!target) throw new Error(`测试库里找不到账号 ${account}`);
    target.role = 'admin';
    fs.writeFileSync(usersFile, JSON.stringify(users, null, 2), 'utf8');
    return target.id;
}

let serverProc;
let passed = 0, failed = 0;
const cookieJars = {}; // 每个登录身份独立的 cookie

function assert(cond, msg) {
    if (cond) {
        console.log(`  ✓ ${msg}`);
        passed++;
    } else {
        console.error(`  ✗ ${msg}`);
        failed++;
    }
}

async function request(method, pathStr, body, jar = 'default') {
    const headers = { 'Content-Type': 'application/json' };
    const cookies = Object.entries(cookieJars[jar] || {}).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookies) headers['Cookie'] = cookies;

    const opts = { method, headers };
    if (body) opts.body = JSON.stringify(body);

    const res = await fetch(BASE + pathStr, opts);

    const setCookies = res.headers.getSetCookie?.() || [];
    if (!cookieJars[jar]) cookieJars[jar] = {};
    for (const sc of setCookies) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) cookieJars[jar][m[1]] = m[2];
    }
    let data;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
}

async function getCaptcha() {
    const { data } = await request('GET', '/api/auth/captcha');
    return data;
}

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

async function login(account, password, jar) {
    const cap = await getCaptcha();
    return request('POST', '/api/auth/login', {
        account, password,
        captchaId: cap.data.captchaId,
        captchaAnswer: String(solveCaptcha(cap.data.question))
    }, jar);
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    // 启动服务器(先拿一个本机空闲端口)
    TEST_PORT = await freePort();
    BASE = `http://localhost:${TEST_PORT}`;
    console.log(`测试端口: ${TEST_PORT}`);
    serverProc = spawn('node', ['server-json.js'], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env,
            PORT: String(TEST_PORT),
            DATA_DIR: TEST_DATA_DIR
        },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    serverProc.stderr.on('data', d => process.stderr.write(d));

    let ready = false;
    for (let i = 0; i < 30; i++) {
        try {
            const r = await fetch(BASE + '/api/health');
            if (r.ok) { ready = true; break; }
        } catch {}
        await sleep(200);
    }
    if (!ready) { console.error('服务器启动失败'); process.exit(1); }

    console.log('\n=== 1. 注册管理员与普通用户 ===');
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/register', {
        account: ADMIN_ACCOUNT, password: 'Admin1234', nickname: 'Admin',
        captchaId: cap.data.captchaId,
        captchaAnswer: String(solveCaptcha(cap.data.question))
    }, 'admin');
    assert(r.status === 200 && r.data.success, '管理员账号注册成功');
    // 注册出来的账号默认 role 为空;管理员身份只认 role === 'admin',故在隔离测试库里提升
    promoteToAdmin(ADMIN_ACCOUNT);
    console.log('  (已在测试库中把 adminuser 的 role 置为 admin)');

    // 注册接口的验证码已被消费,重新获取
    cap = await getCaptcha();
    r = await request('POST', '/api/auth/register', {
        account: NORMAL_ACCOUNT, password: 'Normal1234', nickname: 'Normal',
        captchaId: cap.data.captchaId,
        captchaAnswer: String(solveCaptcha(cap.data.question))
    }, 'normal');
    assert(r.status === 200 && r.data.success, '普通用户注册成功');

    console.log('\n=== 2. 未登录访问管理接口 ===');
    r = await request('GET', '/api/admin/stats');
    assert(r.status === 401, '未登录访问 stats 被拒绝(401)');

    console.log('\n=== 3. 普通用户访问管理接口 ===');
    r = await request('GET', '/api/admin/stats', null, 'normal');
    assert(r.status === 403, '普通用户访问 stats 被拒绝(403)');

    console.log('\n=== 4. 管理员登录 ===');
    r = await login(ADMIN_ACCOUNT, 'Admin1234', 'admin');
    assert(r.status === 200 && r.data.success, '管理员登录成功');

    console.log('\n=== 5. 管理员统计接口 ===');
    r = await request('GET', '/api/admin/stats', null, 'admin');
    assert(r.status === 200 && r.data.success, 'stats 接口正常');
    assert(r.data.data.totalUsers === 2, `用户总数正确(${r.data.data.totalUsers})`);
    assert(typeof r.data.data.totalSessions === 'number', '会话数存在');
    assert(typeof r.data.data.totalLogs === 'number', '日志数存在');

    console.log('\n=== 6. 用户列表与搜索 ===');
    r = await request('GET', '/api/admin/users?page=1&pageSize=10', null, 'admin');
    assert(r.status === 200 && r.data.data.list.length === 2, '用户列表返回2个用户');
    assert(r.data.data.total === 2, '用户总数=2');
    // 不返回敏感字段
    const first = r.data.data.list[0];
    assert(first.password_hash === undefined, '用户列表不泄露密码哈希');

    r = await request('GET', '/api/admin/users?keyword=normal', null, 'admin');
    assert(r.status === 200 && r.data.data.total === 1, '关键词搜索 normal 命中1人');
    assert(r.data.data.list[0].account === NORMAL_ACCOUNT, '搜索命中正确用户');

    console.log('\n=== 7. 用户详情 ===');
    const normalUserId = (await request('GET', '/api/admin/users?keyword=normal', null, 'admin')).data.data.list[0].id;
    r = await request('GET', `/api/admin/users/${normalUserId}`, null, 'admin');
    assert(r.status === 200 && r.data.data.user.id === normalUserId, '用户详情返回正确');
    assert(Array.isArray(r.data.data.sessions), '详情包含会话列表');
    assert(Array.isArray(r.data.data.logs), '详情包含日志列表');

    console.log('\n=== 8. 封禁/解封 ===');
    r = await request('PUT', `/api/admin/users/${normalUserId}/status`, { status: 0 }, 'admin');
    assert(r.status === 200 && r.data.data.user.status === 0, '用户已封禁');
    // 封禁后该用户登录应失败
    r = await login(NORMAL_ACCOUNT, 'Normal1234', 'normal');
    assert(r.status === 401 || r.status === 403, '封禁用户登录被拒绝');

    r = await request('PUT', `/api/admin/users/${normalUserId}/status`, { status: 1 }, 'admin');
    assert(r.status === 200 && r.data.data.user.status === 1, '用户已解封');

    console.log('\n=== 9. 解锁接口 ===');
    r = await request('POST', `/api/admin/users/${normalUserId}/unlock`, {}, 'admin');
    assert(r.status === 200 && r.data.success, '解锁接口正常');

    console.log('\n=== 10. 重置密码 ===');
    r = await request('POST', `/api/admin/users/${normalUserId}/reset-password`, { newPassword: 'NewPass1234' }, 'admin');
    assert(r.status === 200 && r.data.success, '重置密码成功');
    // 旧密码登录失败,新密码登录成功
    r = await login(NORMAL_ACCOUNT, 'Normal1234', 'normal');
    assert(r.status === 401, '旧密码登录失败');
    r = await login(NORMAL_ACCOUNT, 'NewPass1234', 'normal');
    assert(r.status === 200, '新密码登录成功');

    console.log('\n=== 11. 会话列表与吊销 ===');
    r = await request('GET', '/api/admin/sessions?page=1&pageSize=20', null, 'admin');
    assert(r.status === 200 && r.data.data.total >= 2, '会话列表返回全部会话');
    const session = r.data.data.list[0];
    r = await request('POST', `/api/admin/sessions/${session.id}/revoke`, {}, 'admin');
    assert(r.status === 200 && r.data.success, '会话吊销成功');

    console.log('\n=== 12. 日志列表与筛选 ===');
    r = await request('GET', '/api/admin/logs?page=1&pageSize=50', null, 'admin');
    assert(r.status === 200 && r.data.data.total > 0, '日志列表有数据');
    assert(r.data.data.list.some(l => l.action === 'admin_reset_password'), '日志包含管理员重置密码记录');

    r = await request('GET', `/api/admin/logs?userId=${normalUserId}&pageSize=50`, null, 'admin');
    assert(r.status === 200, '按用户ID筛选日志正常');

    console.log('\n=== 13. 管理员无法封禁/删除自己 ===');
    const adminUserId = (await request('GET', `/api/admin/users?keyword=${ADMIN_ACCOUNT}`, null, 'admin')).data.data.list[0].id;
    r = await request('PUT', `/api/admin/users/${adminUserId}/status`, { status: 0 }, 'admin');
    assert(r.status === 400, '不能封禁自己');
    r = await request('DELETE', `/api/admin/users/${adminUserId}`, null, 'admin');
    assert(r.status === 400, '不能删除自己');

    console.log('\n=== 14. 删除用户 ===');
    r = await request('DELETE', `/api/admin/users/${normalUserId}`, null, 'admin');
    assert(r.status === 200 && r.data.success, '删除用户成功');
    r = await request('GET', '/api/admin/users?page=1&pageSize=10', null, 'admin');
    assert(r.data.data.total === 1, '删除后用户总数=1');

    console.log('\n=== 15. 参数校验 ===');
    r = await request('PUT', `/api/admin/users/${adminUserId}/status`, { status: 9 }, 'admin');
    assert(r.status === 400, '非法状态值被拒绝');
    r = await request('POST', `/api/admin/users/${adminUserId}/reset-password`, { newPassword: '123' }, 'admin');
    assert(r.status === 400, '弱密码被拒绝');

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

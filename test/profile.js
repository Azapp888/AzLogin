/**
 * 个人资料页面端到端测试
 * 覆盖:资料加载、UID显示、授权应用列表、撤销授权
 * 运行: node test/profile.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_PORT = 4100;
const BASE = `http://localhost:${TEST_PORT}`;
const TEST_DATA_DIR = path.resolve(__dirname, 'test-data-profile');

if (fs.existsSync(TEST_DATA_DIR)) {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
process.env.DATA_DIR = TEST_DATA_DIR;

let serverProc;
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
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
        hdrs['Content-Type'] = 'application/json';
    }
    const cookieStr = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookieStr) hdrs['Cookie'] = cookieStr;

    const opts = { method, headers: hdrs, redirect: 'manual' };
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
        opts.body = JSON.stringify(body);
    }

    const res = await fetch(BASE + url, opts);
    const setCookies = res.headers.getSetCookie?.() || [];
    for (const sc of setCookies) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) cookies.set(m[1], m[2]);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, location: res.headers.get('location') };
}

async function formRequest(method, url, body, headers = {}) {
    const hdrs = { 'Content-Type': 'application/x-www-form-urlencoded', ...headers };
    const cookieStr = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookieStr) hdrs['Cookie'] = cookieStr;

    const opts = { method, headers: hdrs, redirect: 'manual' };
    if (body) {
        opts.body = Object.entries(body).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    }

    const res = await fetch(BASE + url, opts);
    const setCookies = res.headers.getSetCookie?.() || [];
    for (const sc of setCookies) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) cookies.set(m[1], m[2]);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, location: res.headers.get('location') };
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    // 启动服务器
    serverProc = spawn('node', ['server-json.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: TEST_DATA_DIR, CORS_ORIGINS: '' },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    serverProc.stdout.on('data', () => {});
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

    console.log('\n=== 个人资料页面测试 ===\n');

    // ---- 第 0 步:准备用户和会话 ----
    console.log('--- 步骤 0:准备测试用户 ---');
    const { readData, writeData, getNextId } = require('../models-json/db');
    const { hashPassword, generateToken } = require('../utils/crypto');
    const { UID_BASE } = require('../models-json/User');

    const users = readData('users');
    // 使用 UID_BASE 作为起始值,与 User.create 行为一致
    const userId = users.length > 0 ? Math.max(...users.map(u => u.id)) + 1 : UID_BASE;
    const newUser = {
        id: userId,
        account: 'profileuser',
        email: 'profileuser@test.com',
        phone: '13800138000',
        password_hash: await hashPassword('Pass1234'),
        nickname: 'ProfileTester',
        avatar_url: null,
        status: 1,
        failed_login_count: 0,
        locked_until: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
    users.push(newUser);
    writeData('users', users);

    const sessions = readData('sessions');
    const sessionToken = generateToken();
    const refreshToken = generateToken();
    sessions.push({
        id: getNextId('sessions'),
        user_id: userId,
        session_token: sessionToken,
        refresh_token: refreshToken,
        device_info: 'test',
        ip_address: '127.0.0.1',
        site: 'test',
        expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        refresh_expires_at: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
        revoked: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    });
    writeData('sessions', sessions);
    cookies.set('session_token', sessionToken);
    cookies.set('refresh_token', refreshToken);
    console.log('  用户 profileuser 已就绪');

    // ---- 第 1 步:验证 /api/auth/check ----
    console.log('\n--- 步骤 1:获取当前登录用户信息 ---');
    let r = await request('GET', '/api/auth/check');
    assert(r.status === 200 && r.data.success, '登录状态检查成功');
    assert(r.data.data.user.id === userId, '返回正确的用户 ID (UID)');
    assert(r.data.data.user.nickname === 'ProfileTester', '返回正确的昵称');
    assert(r.data.data.user.account === 'profileuser', '返回正确的账号');
    console.log(`  UID: ${r.data.data.user.id}`);
    console.log(`  昵称: ${r.data.data.user.nickname}`);

    // ---- 第 2 步:创建 OAuth 客户端并授权 ----
    console.log('\n--- 步骤 2:创建 OAuth 客户端 ---');
    r = await request('POST', '/api/clients', {
        appName: 'Azapp 主站',
        description: 'Azapp 官方网站',
        redirectUris: [`http://localhost:${TEST_PORT}/callback`],
        allowedScopes: ['read', 'read_email']
    });
    assert(r.status === 200 && r.data.success, '创建客户端成功');
    const clientId1 = r.data.data.client_id;
    const clientSecret1 = r.data.data.client_secret;
    console.log(`  client_id: ${clientId1}`);

    // 创建第二个客户端
    r = await request('POST', '/api/clients', {
        appName: 'AzKpop',
        description: 'K-Pop 粉丝社区',
        redirectUris: [`http://localhost:${TEST_PORT}/kpop-callback`],
        allowedScopes: ['read']
    });
    const clientId2 = r.data.data.client_id;
    const clientSecret2 = r.data.data.client_secret;
    console.log(`  client_id: ${clientId2}`);

    // 为用户授权第一个应用
    console.log('\n--- 步骤 3:为用户授权第一个应用(Azapp 主站) ---');
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId1,
        redirect_uri: `http://localhost:${TEST_PORT}/callback`,
        scope: 'read read_email',
        state: 'test_state_1',
        approved: 'true'
    });
    const code1 = decodeURIComponent(r.location.match(/code=([^&]+)/)[1]);

    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: code1,
        redirect_uri: `http://localhost:${TEST_PORT}/callback`,
        client_id: clientId1,
        client_secret: clientSecret1
    });
    assert(r.status === 200 && r.data.access_token, '第一个应用授权成功');
    console.log('  Azapp 主站已授权');

    // 为用户授权第二个应用
    console.log('\n--- 步骤 4:为用户授权第二个应用(AzKpop) ---');
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId2,
        redirect_uri: `http://localhost:${TEST_PORT}/kpop-callback`,
        scope: 'read',
        state: 'test_state_2',
        approved: 'true'
    });
    const code2 = decodeURIComponent(r.location.match(/code=([^&]+)/)[1]);

    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: code2,
        redirect_uri: `http://localhost:${TEST_PORT}/kpop-callback`,
        client_id: clientId2,
        client_secret: clientSecret2
    });
    assert(r.status === 200 && r.data.access_token, '第二个应用授权成功');
    console.log('  AzKpop 已授权');

    // ---- 第 5 步:获取已授权应用列表 ----
    console.log('\n--- 步骤 5:获取已授权应用列表 ---');
    r = await request('GET', '/api/oauth/my-apps');
    assert(r.status === 200 && r.data.success, '获取授权列表成功');
    const apps = r.data.data.apps;
    assert(apps.length === 2, `返回 2 个授权应用(实际: ${apps.length})`);
    assert(apps.some(a => a.app_name === 'Azapp 主站'), '包含 Azapp 主站');
    assert(apps.some(a => a.app_name === 'AzKpop'), '包含 AzKpop');

    const azappApp = apps.find(a => a.app_name === 'Azapp 主站');
    assert(azappApp.client_id === clientId1, 'Azapp 主站的 client_id 正确');
    assert(azappApp.scope === 'read read_email', 'Azapp 主站的 scope 正确');
    assert(azappApp.app_description === 'Azapp 官方网站', '应用描述正确');
    assert(azappApp.authorized_at, '有授权时间');
    assert(azappApp.last_authorized_at, '有最近使用时间');
    assert(azappApp.client_status === 'active', '客户端状态为 active');

    console.log(`  Azapp 主站: scope=${azappApp.scope}, 授权于 ${azappApp.authorized_at}`);
    console.log(`  AzKpop: scope=${apps[1].scope}, 授权于 ${apps[1].authorized_at}`);

    // ---- 第 6 步:验证资料页面 HTML 结构(直接读取静态文件,后端已不提供页面) ----
    console.log('\n--- 步骤 6:验证资料页面结构 ---');
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert(indexHtml.includes('个人中心'), '页面标题包含"个人中心"');
    assert(indexHtml.includes('已授权应用'), '包含授权应用板块');
    assert(indexHtml.includes('UID'), '包含 UID 显示区');
    assert(indexHtml.includes('撤销授权'), '包含撤销授权按钮');
    console.log('  页面结构验证通过');

    // ---- 第 7 步:撤销授权 ----
    console.log('\n--- 步骤 7:撤销对 AzKpop 的授权 ---');
    r = await request('POST', '/api/oauth/revoke-app', {
        client_id: clientId2
    });
    assert(r.status === 200 && r.data.success, '撤销授权成功');
    console.log('  AzKpop 授权已撤销');

    // ---- 第 8 步:验证撤销后的列表 ----
    console.log('\n--- 步骤 8:验证撤销后列表 ---');
    // 撤销授权会清除所有会话,需要重新创建
    const newSessions = readData('sessions');
    const newSessionToken = generateToken();
    const newRefreshToken = generateToken();
    newSessions.push({
        id: getNextId('sessions'),
        user_id: userId,
        session_token: newSessionToken,
        refresh_token: newRefreshToken,
        device_info: 'test',
        ip_address: '127.0.0.1',
        site: 'test',
        expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        refresh_expires_at: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
        revoked: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    });
    writeData('sessions', newSessions);
    cookies.set('session_token', newSessionToken);
    cookies.set('refresh_token', newRefreshToken);

    r = await request('GET', '/api/oauth/my-apps');
    assert(r.status === 200 && r.data.success, '获取授权列表成功');
    const remainingApps = r.data.data.apps;
    assert(remainingApps.length === 1, `撤销后只剩 1 个应用(实际: ${remainingApps.length})`);
    assert(remainingApps[0].app_name === 'Azapp 主站', '只剩 Azapp 主站');
    console.log('  撤销后列表正确');

    // ---- 第 9 步:未登录访问 my-apps 应被拒绝 ----
    console.log('\n--- 步骤 9:未登录访问保护 ---');
    const savedCookies = new Map(cookies);
    cookies.clear();
    r = await request('GET', '/api/oauth/my-apps');
    assert(r.status === 401, '未登录访问被拒绝');
    // 恢复 cookies
    cookies.clear();
    for (const [k, v] of savedCookies) cookies.set(k, v);
    console.log('  认证保护有效');

    // ---- 第 10 步:资料页面 HTML 包含响应式 meta(直接读取静态文件) ----
    console.log('\n--- 步骤 10:响应式设计检查 ---');
    const respHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert(respHtml.includes('viewport'), '包含 viewport meta 标签');
    assert(respHtml.includes('@media (max-width: 768px)'), '包含 768px 媒体查询');
    assert(respHtml.includes('@media (max-width: 480px)'), '包含 480px 媒体查询');
    console.log('  响应式布局配置完整');

    // ---- 第 11 步:编辑资料 ----
    console.log('\n--- 步骤 11:编辑资料(修改昵称) ---');
    r = await request('PUT', '/api/auth/profile', { nickname: '新昵称' });
    assert(r.status === 200 && r.data.success, '修改昵称成功');
    r = await request('GET', '/api/auth/check');
    assert(r.data && r.data.data && r.data.data.user && r.data.data.user.nickname === '新昵称', '昵称已更新');
    console.log('  昵称修改成功');

    // ---- 第 12 步:数据持久化验证 ----
    console.log('\n--- 步骤 12:OAuth 授权数据持久化 ---');
    const authzFile = path.join(TEST_DATA_DIR, 'oauth_authorizations.json');
    const authz = JSON.parse(fs.readFileSync(authzFile));
    // 应该只剩 Azapp 主站的记录
    assert(authz.length >= 1, 'oauth_authorizations.json 持久化');
    assert(authz[0].user_id === userId, '关联正确的用户 ID');
    assert(authz[0].client_id === clientId1, '关联正确的客户端 ID');
    console.log(`  授权记录数: ${authz.length}`);

    console.log(`\n========================================`);
    console.log(`个人资料页面测试结果: ${passed} 通过, ${failed} 失败`);
    console.log(`========================================\n`);

    serverProc.kill();
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => {
    console.error('测试执行异常:', e);
    if (serverProc) serverProc.kill();
    process.exit(1);
});

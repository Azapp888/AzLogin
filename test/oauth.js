/**
 * OAuth2 SSO 端到端测试
 * 覆盖:客户端注册、授权码流程、token 交换、userinfo、重放攻击防护、redirect_uri 校验
 * 运行: node test/oauth.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_PORT = 4000;
const BASE = `http://localhost:${TEST_PORT}`;
const TEST_DATA_DIR = path.resolve(__dirname, 'test-data-oauth');

// 清理旧数据
if (fs.existsSync(TEST_DATA_DIR)) {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

// 关键:让测试脚本自身也使用同一数据目录
process.env.DATA_DIR = TEST_DATA_DIR;

let serverProc;
let passed = 0, failed = 0;
const cookies = new Map();
let authHeader = null;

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

    // 收集 set-cookie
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

    let data;
    try { data = await res.json(); } catch { data = null; }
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

    console.log('\n=== OAuth2 SSO 测试 ===\n');

    // ---- 第 0 步:注册并登录,获取会话 ----
    console.log('--- 步骤 0:用户注册与登录 ---');
    let r = await request('POST', '/api/auth/register', {
        account: 'oauthuser', password: 'Pass1234', nickname: 'OAuthTester',
        captchaId: 'dummy', captchaAnswer: '0'
    });
    // CAPTCHA 会失败,因为我们传的是 dummy。绕过:直接调内部接口
    // 改用:手动在数据库中创建用户并设置 session

    // 直接使用内部 API 绕过 CAPTCHA(测试环境)
    const { readData, writeData, getNextId } = require('../models-json/db');
    const { hashPassword } = require('../utils/crypto');
    const users = readData('users');
    const userId = users.length > 0 ? Math.max(...users.map(u => u.id)) + 1 : 1;
    const newUser = {
        id: userId,
        account: 'oauthuser',
        email: 'oauthuser@test.com',
        phone: null,
        password_hash: await hashPassword('Pass1234'),
        nickname: 'OAuthTester',
        avatar_url: null,
        status: 1,
        failed_login_count: 0,
        locked_until: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
    users.push(newUser);
    writeData('users', users);

    // 创建 session
    const { generateToken } = require('../utils/crypto');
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
    console.log('  用户 oauthuser 已就绪');

    // ---- 第 1 步:创建 OAuth 客户端 ----
    console.log('\n--- 步骤 1:创建 OAuth 客户端 ---');
    r = await request('POST', '/api/clients', {
        appName: '测试应用',
        description: '用于 OAuth2 测试的应用',
        redirectUris: ['http://localhost:4000/callback', 'http://localhost:4000/callback2'],
        allowedScopes: ['read', 'read_email']
    });
    assert(r.status === 200 && r.data.success, '创建客户端成功');
    const clientId = r.data.data.client_id;
    const clientSecret = r.data.data.client_secret;
    assert(clientId && clientId.startsWith('cl_'), `client_id 格式正确: ${clientId}`);
    assert(clientSecret && clientSecret.startsWith('cs_'), `client_secret 格式正确: ${clientSecret}`);
    console.log(`  client_id: ${clientId}`);
    console.log(`  client_secret: ${clientSecret}`);

    // ---- 第 2 步:GET authorize 页面 ----
    console.log('\n--- 步骤 2:GET /api/oauth/authorize ---');
    r = await request('GET', `/api/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent('http://localhost:4000/callback')}&scope=read&state=test123`);
    assert(r.status === 200, '授权页面返回 200');
    assert(r.data && r.data.includes('测试应用'), '授权页面显示应用名称');
    console.log('  授权确认页渲染正确');

    // ---- 第 3 步:用户确认授权,获取授权码 ----
    console.log('\n--- 步骤 3:用户确认授权 ---');
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId,
        redirect_uri: 'http://localhost:4000/callback',
        scope: 'read',
        state: 'test123',
        approved: 'true'
    });
    assert(r.status === 302, '确认授权返回 302 重定向');
    assert(r.location && r.location.includes('code='), '重定向 URL 包含 code');
    const codeMatch = r.location.match(/code=([^&]+)/);
    const stateMatch = r.location.match(/state=([^&]+)/);
    assert(codeMatch, '成功提取授权码');
    assert(stateMatch && stateMatch[1] === 'test123', 'state 参数正确传递');
    const authCode = decodeURIComponent(codeMatch[1]);
    console.log(`  授权码: ${authCode.substring(0, 16)}...(已隐藏)`);

    // ---- 第 4 步:授权码换 access_token ----
    console.log('\n--- 步骤 4:POST /api/oauth/token ---');
    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: 'http://localhost:4000/callback',
        client_id: clientId,
        client_secret: clientSecret
    });
    assert(r.status === 200, 'Token 交换成功');
    assert(r.data && r.data.access_token, '返回 access_token');
    assert(r.data && r.data.token_type === 'Bearer', 'token_type 为 Bearer');
    assert(r.data && r.data.expires_in > 0, 'expires_in 有效');
    assert(r.data && r.data.scope === 'read', 'scope 正确');
    const accessToken = r.data.access_token;
    authHeader = `Bearer ${accessToken}`;
    console.log(`  access_token: ${accessToken.substring(0, 32)}...(已隐藏)`);

    // ---- 第 5 步:用 access_token 访问 userinfo ----
    console.log('\n--- 步骤 5:GET /api/oauth/userinfo ---');
    r = await request('GET', '/api/oauth/userinfo', {}, { Authorization: authHeader });
    assert(r.status === 200, 'userinfo 返回 200');
    assert(r.data && r.data.id === userId, '返回正确的用户 ID');
    assert(r.data && r.data.account === 'oauthuser', '返回正确的 account');
    assert(r.data && r.data.nickname === 'OAuthTester', '返回正确的 nickname');
    // scope=read 不应返回 email
    assert(r.data && !r.data.email, 'read scope 不返回 email');
    console.log('  userinfo 返回内容正确');

    // ---- 第 6 步:请求 read_email scope ----
    console.log('\n--- 步骤 6:请求 read_email scope ---');
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId,
        redirect_uri: 'http://localhost:4000/callback',
        scope: 'read read_email',
        state: 'email_test',
        approved: 'true'
    });
    const code2Match = r.location.match(/code=([^&]+)/);
    assert(code2Match, '获取 read_email scope 的授权码');
    const authCode2 = decodeURIComponent(code2Match[1]);

    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: authCode2,
        redirect_uri: 'http://localhost:4000/callback',
        client_id: clientId,
        client_secret: clientSecret
    });
    assert(r.status === 200, 'read_email scope token 交换成功');
    const token2 = r.data.access_token;
    r = await request('GET', '/api/oauth/userinfo', {}, { Authorization: `Bearer ${token2}` });
    assert(r.status === 200 && r.data.email === 'oauthuser@test.com', 'read_email scope 返回邮箱');
    console.log('  read_email scope 返回邮箱正确');

    // ---- 第 7 步:重放攻击防护 ----
    console.log('\n--- 步骤 7:重放攻击防护 ---');
    // 获取一个新码来测试重放
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId,
        redirect_uri: 'http://localhost:4000/callback',
        scope: 'read',
        state: 'replay_test',
        approved: 'true'
    });
    const replayCode = decodeURIComponent(r.location.match(/code=([^&]+)/)[1]);

    // 第一次消费:成功
    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: replayCode,
        redirect_uri: 'http://localhost:4000/callback',
        client_id: clientId,
        client_secret: clientSecret
    });
    assert(r.status === 200, '首次消费授权码成功');

    // 第二次消费(重放):应该失败
    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: replayCode,
        redirect_uri: 'http://localhost:4000/callback',
        client_id: clientId,
        client_secret: clientSecret
    });
    assert(r.status === 400 && r.data.error === 'invalid_grant', '重放攻击被拒绝');
    console.log('  重放攻击防护有效');

    // ---- 第 8 步:redirect_uri 不匹配防护 ----
    console.log('\n--- 步骤 8:redirect_uri 校验 ---');
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId,
        redirect_uri: 'http://localhost:4000/callback',
        scope: 'read',
        state: 'redirect_test',
        approved: 'true'
    });
    const codeForRedirect = decodeURIComponent(r.location.match(/code=([^&]+)/)[1]);

    // 用错误的 redirect_uri 换 token
    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: codeForRedirect,
        redirect_uri: 'http://evil.com/steal',
        client_id: clientId,
        client_secret: clientSecret
    });
    assert(r.status === 400 && r.data.error === 'invalid_grant', '错误 redirect_uri 被拒绝');
    assert(r.data.error_description && r.data.error_description.includes('重定向'), '错误信息提到 redirect_uri');
    console.log('  redirect_uri 校验有效');

    // ---- 第 9 步:错误 client_secret ----
    console.log('\n--- 步骤 9:client_secret 校验 ---');
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId,
        redirect_uri: 'http://localhost:4000/callback',
        scope: 'read',
        state: 'secret_test',
        approved: 'true'
    });
    const codeForSecret = decodeURIComponent(r.location.match(/code=([^&]+)/)[1]);

    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: codeForSecret,
        redirect_uri: 'http://localhost:4000/callback',
        client_id: clientId,
        client_secret: 'wrong_secret'
    });
    assert(r.status === 401 && r.data.error === 'invalid_client', '错误 client_secret 被拒绝');
    console.log('  client_secret 校验有效');

    // ---- 第 10 步:未授权的 redirect_uri ----
    console.log('\n--- 步骤 10:未授权 redirect_uri 校验 ---');
    r = await request('GET', `/api/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent('http://evil.com/callback')}&scope=read`);
    assert(r.status === 400, '未授权 redirect_uri 被拒绝');
    console.log('  未授权 redirect_uri 被正确拒绝');

    // ---- 第 11 步:无效 client_id ----
    console.log('\n--- 步骤 11:无效 client_id ----');
    r = await request('GET', `/api/oauth/authorize?response_type=code&client_id=cl_fake123&redirect_uri=${encodeURIComponent('http://localhost:4000/callback')}`);
    assert(r.status === 404, '无效 client_id 返回 404');
    console.log('  无效 client_id 被正确拒绝');

    // ---- 第 12 步:列表客户端 ----
    console.log('\n--- 步骤 12:客户端管理 API ---');
    r = await request('GET', '/api/clients');
    assert(r.status === 200 && r.data.success, '获取客户端列表成功');
    assert(r.data.data.clients.length >= 1, '至少有一个客户端');

    // ---- 第 13 步:重新生成 client_secret ----
    console.log('\n--- 步骤 13:重新生成 client_secret ---');
    r = await request('POST', `/api/clients/${clientId}/regenerate`);
    assert(r.status === 200 && r.data.success, '重新生成 secret 成功');
    const newSecret = r.data.data.client_secret;
    assert(newSecret && newSecret !== clientSecret, '新 secret 与旧 secret 不同');

    // 旧 secret 应立即失效
    r = await request('POST', '/api/oauth/authorize', {
        client_id: clientId,
        redirect_uri: 'http://localhost:4000/callback',
        scope: 'read',
        state: 'old_secret_test',
        approved: 'true'
    });
    const codeForOldSecret = decodeURIComponent(r.location.match(/code=([^&]+)/)[1]);
    r = await formRequest('POST', '/api/oauth/token', {
        grant_type: 'authorization_code',
        code: codeForOldSecret,
        redirect_uri: 'http://localhost:4000/callback',
        client_id: clientId,
        client_secret: clientSecret // 旧 secret
    });
    assert(r.status === 401, '旧 secret 已失效');
    console.log('  secret 轮换机制有效');

    // ---- 第 14 步:userinfo 缺少 Authorization 头 ----
    console.log('\n--- 步骤 14:userinfo 缺少认证 ---');
    r = await request('GET', '/api/oauth/userinfo');
    assert(r.status === 401, '无 Authorization 头被拒绝');
    console.log('  认证缺失被正确拒绝');

    // ---- 第 15 步:无效 access_token ----
    console.log('\n--- 步骤 15:无效 access_token ---');
    r = await request('GET', '/api/oauth/userinfo', {}, { Authorization: 'Bearer invalid_token_xxx' });
    assert(r.status === 401, '无效 token 被拒绝');
    console.log('  无效 token 被正确拒绝');

    // ---- 第 16 步:数据持久化验证 ----
    console.log('\n--- 步骤 16:数据持久化 ---');
    const clientsFile = path.join(TEST_DATA_DIR, 'clients.json');
    const clients = JSON.parse(fs.readFileSync(clientsFile));
    assert(clients.length >= 1, 'clients.json 持久化成功');
    const c = clients.find(x => x.client_id === clientId);
    assert(c && c.client_secret_hash, 'client_secret 以哈希存储');
    assert(!c.client_secret_hash.startsWith('cs_'), 'client_secret 明文未存储');

    const codesFile = path.join(TEST_DATA_DIR, 'authorization_codes.json');
    if (fs.existsSync(codesFile)) {
        const codes = JSON.parse(fs.readFileSync(codesFile));
        // 应该有码被消费(used=true)或已清理
        console.log(`  authorization_codes.json 存在,共 ${codes.length} 条记录`);
    }

    console.log(`\n========================================`);
    console.log(`OAuth2 SSO 测试结果: ${passed} 通过, ${failed} 失败`);
    console.log(`========================================\n`);

    serverProc.kill();
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => {
    console.error('测试执行异常:', e);
    if (serverProc) serverProc.kill();
    process.exit(1);
});

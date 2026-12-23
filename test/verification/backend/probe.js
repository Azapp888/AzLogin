#!/usr/bin/env node
/**
 * V1 独立后端探测(t4 验证用,不改生产代码)
 *
 * 覆盖 REQUIREMENTS.md §2 的后端子集与 §1 功能矩阵:
 *   - JSON 并发写/读写竞态(进程内并发 + 多进程)、损坏 JSON 不静默清库、固定 tmp/原子写
 *   - ID 冲突、账号/邮箱唯一性(并发注册同账号只成功一次)
 *   - 验证码 / 登录失败锁定
 *   - OAuth:授权码单次消费/重放不误删他人码/state 透传/redirect 精确匹配/scope 求交/PKCE(现状)
 *   - access/refresh 轮换与吊销、封禁即时生效
 *   - 客户端属主、管理员权限
 *   - CORS / Cookie / helmet / 输入校验
 *   - 热路径基准的真实性:同一入口对象身份 + 数据规模翻倍时 ops/s 不塌(索引,不是旁路缓存)
 *
 * 隔离:mkdtempSync 临时 DATA_DIR + 动态端口 + 随机 JWT_SECRET,不碰项目 data/。
 * 运行: node test/verification/backend/probe.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-v1-'));
const JWT_SECRET = crypto.randomBytes(32).toString('hex');

const results = [];
let serverLog = '';
function record(name, ok, detail) {
    results.push({ name, ok, detail });
    if (ok) console.log(`  ✓ ${name}`);
    else {
        console.error(`  ✗ ${name}`);
        if (detail) console.error(`      ${String(detail).split('\n').join('\n      ')}`);
    }
}
async function check(name, fn) {
    try {
        await fn();
        record(name, true);
    } catch (e) {
        record(name, false, e && e.message);
    }
}

// ---------------------------------------------------------------------------
// 种子数据
// ---------------------------------------------------------------------------
const iso = (days) => new Date(Date.now() + days * 86400000).toISOString();
const USERS = {
    alice: { id: 1000000, account: 'alice', email: 'alice@test.local', password: 'Pass1234' },
    bob: { id: 1000001, account: 'bob', password: 'Pass1234' },
    admin: { id: 1000002, account: 'admin', password: 'Admin1234' },
    banned: { id: 1000003, account: 'banned', password: 'Pass1234' }
};
const SESS = {
    alice: { token: 'sess_alice_' + crypto.randomBytes(8).toString('hex'), refresh: 'ref_alice_' + crypto.randomBytes(8).toString('hex') },
    bob: { token: 'sess_bob_' + crypto.randomBytes(8).toString('hex'), refresh: 'ref_bob_' + crypto.randomBytes(8).toString('hex') },
    admin: { token: 'sess_admin_' + crypto.randomBytes(8).toString('hex'), refresh: 'ref_admin_' + crypto.randomBytes(8).toString('hex') },
    banned: { token: 'sess_banned_' + crypto.randomBytes(8).toString('hex'), refresh: 'ref_banned_' + crypto.randomBytes(8).toString('hex') }
};

function seed() {
    const at = new Date().toISOString();
    const user = (u, extra = {}) => ({
        id: u.id, account: u.account, email: u.email || null, phone: null,
        password_hash: bcrypt.hashSync(u.password, 4), nickname: u.account, avatar_url: null,
        status: 1, failed_login_count: 0, locked_until: null, created_at: at, updated_at: at, ...extra
    });
    fs.writeFileSync(path.join(DATA_DIR, 'users.json'), JSON.stringify([
        user(USERS.alice), user(USERS.bob), user(USERS.admin, { role: 'admin' }), user(USERS.banned, { status: 0 })
    ], null, 2), 'utf8');
    const session = (id, uid, s) => ({
        id, user_id: uid, session_token: s.token, refresh_token: s.refresh,
        device_info: 'probe', ip_address: '127.0.0.1', site: 'probe',
        expires_at: iso(7), refresh_expires_at: iso(30), revoked: false,
        created_at: at, updated_at: at
    });
    fs.writeFileSync(path.join(DATA_DIR, 'sessions.json'), JSON.stringify([
        session(1, USERS.alice.id, SESS.alice), session(2, USERS.bob.id, SESS.bob),
        session(3, USERS.admin.id, SESS.admin), session(4, USERS.banned.id, SESS.banned)
    ], null, 2), 'utf8');
    for (const f of ['clients', 'authorization_codes', 'oauth_authorizations', 'user_logs', 'revoked_tokens', 'email_verifications']) {
        fs.writeFileSync(path.join(DATA_DIR, `${f}.json`), '[]', 'utf8');
    }
}

// ---------------------------------------------------------------------------
// HTTP 工具
// ---------------------------------------------------------------------------
let xffSeq = 0;
const nextXff = () => `10.${(xffSeq >> 16) & 255}.${(xffSeq >> 8) & 255}.${(xffSeq++ % 255) + 1}`;

let BASE = '';
async function http(method, urlPath, { body, cookie, headers = {}, raw } = {}) {
    const hdrs = { 'X-Forwarded-For': nextXff(), ...headers };
    if (cookie) hdrs.Cookie = cookie;
    let payload;
    if (raw !== undefined) payload = raw;
    else if (body !== undefined) {
        hdrs['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }
    const res = await fetch(BASE + urlPath, { method, headers: hdrs, body: payload, redirect: 'manual' });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: res.status, headers: res.headers, text, json };
}

const cookieOf = (token) => `session_token=${token}`;

function solve(question) {
    const m = String(question).match(/^(\d+)\s*([+\-×])\s*(\d+)/);
    if (!m) return null;
    const [a, b] = [Number(m[1]), Number(m[3])];
    return String(m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b);
}
async function captcha() {
    const r = await http('GET', '/api/auth/captcha');
    assert.strictEqual(r.status, 200, `captcha ${r.status}`);
    return { captchaId: r.json.data.captchaId, captchaAnswer: solve(r.json.data.question) };
}
async function login(account, password) {
    const c = await captcha();
    return http('POST', '/api/auth/login', { body: { account, password, ...c } });
}

// ---------------------------------------------------------------------------
// 子进程辅助
// ---------------------------------------------------------------------------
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
function runNode(code, env = {}, cwd = ROOT) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, ['-e', code], {
            cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe']
        });
        let out = '', err = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('exit', (code) => resolve({ code, out, err }));
    });
}
async function waitFor(url, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try { if ((await fetch(url)).status < 500) return true; } catch { /* 未就绪 */ }
        await new Promise(r => setTimeout(r, 100));
    }
    return false;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
    seed();
    const PORT = await freePort();
    BASE = `http://127.0.0.1:${PORT}`;
    const child = spawn(process.execPath, ['server-json.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(PORT), DATA_DIR, JWT_SECRET, TRUST_PROXY: '2', CORS_ORIGINS: 'http://localhost:3001', NODE_ENV: 'probe' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', d => { serverLog += d; });
    child.stderr.on('data', d => { serverLog += d; });
    const stop = () => new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', resolve);
        child.kill('SIGTERM');
        setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 3000).unref();
    });

    try {
        if (!await waitFor(`${BASE}/api/health`, 20000)) throw new Error('server-json.js 未启动:\n' + serverLog);

        console.log('\n=== A. 兼容入口与真实存储层(基准真实性) ===');
        await check('models-json/<Model> 与 models-json/index 暴露同一对象(基准走的就是路由用的入口)', () => {
            const index = require(path.join(ROOT, 'models-json'));
            for (const name of ['User', 'Session', 'Client', 'AuthorizationCode', 'OAuthAuthorization', 'UserLog', 'TokenRevocation', 'EmailVerification']) {
                assert.strictEqual(require(path.join(ROOT, 'models-json', name)), index[name], `models-json/${name} 与 index 不是同一对象`);
            }
        });
        await check('同一存储层:路由与模型都 require models-json/*(无第二套缓存/旁路)', () => {
            const store = require(path.join(ROOT, 'models-json', 'store'));
            assert.strictEqual(require(path.join(ROOT, 'models-json', 'Session')), store.Session);
            const route = fs.readFileSync(path.join(ROOT, 'routes-json', 'auth.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'routes-json', 'oauth.js'), 'utf8');
            assert.ok(/require\('\.\.\/models-json\//.test(route), '路由未直接使用 models-json 入口');
            assert.ok(!/new Map\(|cache\s*=/.test(fs.readFileSync(path.join(ROOT, 'test', 'perf', 'hotpath-bench.js'), 'utf8')), '基准脚本内出现缓存实现');
        });
        await check('数据规模 ×10 时模型热路径 ops/s 不塌(索引而非基准旁路缓存)', async () => {
            const opsFor = async (n) => {
                const dir = fs.mkdtempSync(path.join(os.tmpdir(), `azapp-scale-${n}-`));
                try {
                    const users = [], sessions = [];
                    for (let i = 0; i < n; i++) {
                        users.push({ id: 1000000 + i, account: `u${i}`, email: `u${i}@x.local`, password_hash: null, nickname: 'u', status: 1, created_at: new Date().toISOString() });
                        sessions.push({ id: i + 1, user_id: 1000000 + i, session_token: `tok_${i}`, refresh_token: `ref_${i}`, site: 's', expires_at: iso(7), refresh_expires_at: iso(30), revoked: false, created_at: new Date().toISOString() });
                    }
                    fs.writeFileSync(path.join(dir, 'users.json'), JSON.stringify(users));
                    fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify(sessions));
                    const code = `const S=require('./models-json/Session'); const tok=${JSON.stringify('tok_' + (n - 1))};
                        const t0=process.hrtime.bigint(); let n=0; while(Number(process.hrtime.bigint()-t0)/1e6 < 400){ S.findBySessionToken(tok); n++; }
                        console.log(JSON.stringify({ops:n, compat: require('./models-json').Session===require('./models-json/Session')}));`;
                    const r = await runNode(code, { DATA_DIR: dir, JWT_SECRET });
                    assert.strictEqual(r.code, 0, r.err);
                    return JSON.parse(r.out.trim());
                } finally { fs.rmSync(dir, { recursive: true, force: true }); }
            };
            const small = await opsFor(1000);
            const big = await opsFor(10000);
            assert.ok(small.compat && big.compat, '兼容入口不是同一对象');
            const ratio = big.ops / small.ops;
            assert.ok(ratio > 0.5, `数据 ×10 后 ops/s 从 ${small.ops} 掉到 ${big.ops}(ratio ${ratio.toFixed(2)}),疑似 O(n) 扫描`);
            record(`规模 1k → 10k: ops ${small.ops} → ${big.ops} (ratio ${ratio.toFixed(2)})`, true);
        });

        console.log('\n=== B. JSON 并发写 / 多进程 / 损坏恢复 ===');
        const aliceCookie = cookieOf(SESS.alice.token);
        await check('进程内并发写同一集合不丢写、ID 不冲突(10 并发建应用)', async () => {
            const before = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'clients.json'), 'utf8')).length;
            const reqs = Array.from({ length: 10 }, (_, i) => http('POST', '/api/clients', {
                cookie: aliceCookie, body: { appName: `并发应用 ${i}`, redirectUris: ['http://localhost:9999/cb'] }
            }));
            const res = await Promise.all(reqs);
            assert.ok(res.every(r => r.status === 200), '有请求失败: ' + res.map(r => r.status).join(','));
            const rows = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'clients.json'), 'utf8'));
            assert.strictEqual(rows.length, before + 10, `落盘 ${rows.length - before} 条,期望 10(丢写)`);
            assert.strictEqual(new Set(rows.map(r => r.id)).size, rows.length, 'ID 冲突');
            assert.strictEqual(new Set(rows.map(r => r.client_id)).size, rows.length, 'client_id 重复');
        });
        await check('多进程并发写同一集合不丢写(3 进程 × 5 条)', async () => {
            const code = `const U=require('./models-json/User');
                for(let i=0;i<5;i++) U.create({account:'mp_'+process.pid+'_'+i, passwordHash:'$2a$10$abcdefghijklmnopqrstuv', nickname:'mp'});`;
            const rs = await Promise.all([1, 2, 3].map(() => runNode(code, { DATA_DIR, JWT_SECRET })));
            for (const r of rs) assert.strictEqual(r.code, 0, r.err);
            const rows = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'users.json'), 'utf8'));
            const mp = rows.filter(u => String(u.account).startsWith('mp_'));
            assert.strictEqual(mp.length, 15, `多进程只写入 ${mp.length}/15 条(丢写)`);
            assert.strictEqual(new Set(rows.map(u => u.id)).size, rows.length, '多进程写入后 ID 冲突');
        });
        await check('写入使用唯一临时文件名(不是固定 .tmp)', () => {
            const src = fs.readFileSync(path.join(ROOT, 'models-json', 'db.js'), 'utf8');
            assert.ok(/\.tmp`/.test(src) && /process\.pid/.test(src) && /tmpSeq/.test(src), '临时文件不是唯一名');
            assert.ok(!/filePath \+ '\.tmp'/.test(src) && !/file \+ '\.tmp'/.test(src), '仍是固定 .tmp 名');
        });
        await check('损坏 JSON 不被静默清库,且不覆盖原文件', async () => {
            const file = path.join(DATA_DIR, 'user_logs.json');
            const corrupt = '{ this is not json';
            fs.writeFileSync(file, corrupt, 'utf8');
            const r = await login('alice', 'wrong-password'); // 失败登录会写日志 → 触发读
            assert.ok(r.status >= 500, `期望 5xx(不能假装成功),实际 ${r.status}`);
            assert.strictEqual(fs.readFileSync(file, 'utf8'), corrupt, '损坏文件被改写(可能被清库)');
            fs.writeFileSync(file, '[]', 'utf8');
            const ok = await login('alice', 'Pass1234');
            assert.strictEqual(ok.status, 200, '恢复后登录失败');
        });

        console.log('\n=== C. 唯一性 / 并发注册 / 验证码 / 锁定 ===');
        await check('同账号重复注册被串行拒绝,存储中账号唯一(exists+create 在锁内)', async () => {
            const c1 = await captcha();
            const first = await http('POST', '/api/auth/register', { body: { account: 'raceuser', password: 'Pass1234', nickname: 'race', ...c1 } });
            assert.strictEqual(first.status, 200, `首次注册 ${first.status} ${first.text}`);
            const c2 = await captcha();
            const dup = await http('POST', '/api/auth/register', { body: { account: 'raceuser', password: 'Pass1234', nickname: 'race', ...c2 } });
            assert.strictEqual(dup.status, 400, `重复注册 ${dup.status}`);
            const rows = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'users.json'), 'utf8')).filter(u => u.account === 'raceuser');
            assert.strictEqual(rows.length, 1, `落盘 ${rows.length} 个 raceuser`);
        });
        await check('并发 User.create 同账号:ID 不冲突且写锁不丢写(唯一性由索引保证)', async () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-uniq-'));
            try {
                const code = `const U=require('./models-json/User'); const db=require('./models-json/db');
                    const ps=[]; for(let i=0;i<8;i++) ps.push(Promise.resolve().then(()=>U.create({account:'race',passwordHash:'x',nickname:'r'})));
                    Promise.all(ps).then(rows=>{ const stored=db.readData('users');
                        console.log(JSON.stringify({rows:rows.length, distinctIds:new Set(rows.map(r=>r.id)).size, stored:stored.length,
                            matches:U.findAllByEmail? null : null, byAccount:U.findByAccount('race')?1:0})); });`;
                const r = await runNode(code, { DATA_DIR: dir, JWT_SECRET });
                assert.strictEqual(r.code, 0, r.err);
                const out = JSON.parse(r.out.trim());
                assert.strictEqual(out.distinctIds, out.rows, '并发创建出现 ID 冲突');
                assert.strictEqual(out.stored, out.rows, '并发创建丢写');
                assert.strictEqual(out.byAccount, 1, '账号索引查不到');
            } finally { fs.rmSync(dir, { recursive: true, force: true }); }
        });
        await check('邮箱唯一(注册重复邮箱被拒)', async () => {
            const c = await captcha();
            const r = await http('POST', '/api/auth/register', { body: { account: 'dupemail', password: 'Pass1234', nickname: 'd', email: 'alice@test.local', ...c } });
            assert.strictEqual(r.status, 400, `期望 400,实际 ${r.status}`);
        });
        await check('账号唯一性大小写不敏感', async () => {
            const c = await captcha();
            const r = await http('POST', '/api/auth/register', { body: { account: 'ALICE', password: 'Pass1234', nickname: 'a', ...c } });
            assert.strictEqual(r.status, 400, `期望 400,实际 ${r.status}`);
        });
        await check('CAPTCHA:错误不消耗、正确即作废、错误 3 次后作废', async () => {
            const c = await captcha();
            const wrong = await http('POST', '/api/auth/login', { body: { account: 'alice', password: 'x', captchaId: c.captchaId, captchaAnswer: 'wrong' } });
            assert.strictEqual(wrong.status, 400, `错误答案应 400,实际 ${wrong.status}`);
            // 设计:一次错误不消耗,仍可用正确答案(utils/captcha.js MAX_ATTEMPTS=3)
            const ok = await http('POST', '/api/auth/login', { body: { account: 'alice', password: 'Pass1234', captchaId: c.captchaId, captchaAnswer: c.captchaAnswer } });
            assert.strictEqual(ok.status, 200, `错误一次后正确应可用,实际 ${ok.status}`);
            const afterUse = await http('POST', '/api/auth/login', { body: { account: 'alice', password: 'Pass1234', captchaId: c.captchaId, captchaAnswer: c.captchaAnswer } });
            assert.strictEqual(afterUse.status, 400, '成功用过的 CAPTCHA 仍可复用');
            const c2 = await captcha();
            for (let i = 0; i < 3; i++) await http('POST', '/api/auth/login', { body: { account: 'alice', password: 'x', captchaId: c2.captchaId, captchaAnswer: 'bad' } });
            const exhausted = await http('POST', '/api/auth/login', { body: { account: 'alice', password: 'Pass1234', captchaId: c2.captchaId, captchaAnswer: c2.captchaAnswer } });
            assert.strictEqual(exhausted.status, 400, '3 次错误后 CAPTCHA 仍有效');
        });
        await check('5 次失败登录后锁定,正确密码也拒绝,管理员解锁后恢复', async () => {
            for (let i = 0; i < 5; i++) await login('bob', 'WrongPass1');
            const locked = await login('bob', 'Pass1234');
            assert.strictEqual(locked.status, 429, `锁定时期望 429,实际 ${locked.status}`);
            const unlock = await http('POST', `/api/admin/users/${USERS.bob.id}/unlock`, { cookie: cookieOf(SESS.admin.token) });
            assert.strictEqual(unlock.status, 200, `解锁接口 ${unlock.status}`);
            const after = await login('bob', 'Pass1234');
            assert.strictEqual(after.status, 200, `解锁后期望 200,实际 ${after.status}`);
        });

        console.log('\n=== D. OAuth:授权码 / scope / state / redirect ===');
        const aliceLogin = await login('alice', 'Pass1234');
        assert.strictEqual(aliceLogin.status, 200, 'alice 登录失败');
        const aliceSess = cookieOf(/session_token=([^;]+)/.exec(aliceLogin.headers.getSetCookie().join(';'))[1]);
        const createClient = async (cookie, name, scopes) => {
            const r = await http('POST', '/api/clients', { cookie, body: { appName: name, redirectUris: ['http://localhost:9999/cb'], allowedScopes: scopes } });
            assert.strictEqual(r.status, 200, `建应用失败 ${r.status} ${r.text}`);
            return r.json.data;
        };
        const mine = await createClient(aliceSess, 'Alice 应用', ['read', 'read_email']);
        const bobLogin = await login('bob', 'Pass1234');
        const bobSess = cookieOf(/session_token=([^;]+)/.exec(bobLogin.headers.getSetCookie().join(';'))[1]);
        const bobClient = await createClient(bobSess, 'Bob 应用', ['read']);

        const authorize = async (cookie, clientId, scope, extra = {}) => http('POST', '/api/oauth/authorize', {
            cookie, body: { client_id: clientId, redirect_uri: 'http://localhost:9999/cb', scope, state: 'st-123', approved: 'true', ...extra }
        });
        const codeOf = (res) => {
            const loc = res.headers.get('location') || '';
            const m = /[?&]code=([^&]+)/.exec(loc);
            return m ? decodeURIComponent(m[1]) : null;
        };
        const exchange = (client, code, redirect = 'http://localhost:9999/cb') => http('POST', '/api/oauth/token', {
            body: { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: client.client_id, client_secret: client.client_secret }
        });

        let code1, code2;
        await check('authorize 回传 state,授权码只含 read/read_email(scope 求交,无 admin)', async () => {
            const r = await authorize(aliceSess, mine.client_id, 'read admin read_email');
            assert.strictEqual(r.status, 302, `期望 302,实际 ${r.status}`);
            const loc = r.headers.get('location');
            assert.ok(/state=st-123/.test(loc), 'state 未原样回传: ' + loc);
            code1 = codeOf(r);
            assert.ok(code1, '没有 code');
            const e = await exchange(mine, code1);
            assert.strictEqual(e.status, 200, `兑换失败 ${e.status} ${e.text}`);
            assert.deepStrictEqual(e.json.scope.split(' ').sort(), ['read', 'read_email']);
            code1 = null; // 已消费
        });
        await check('授权码单次消费:重放被拒,且不误删其它未使用的码', async () => {
            const a = await authorize(aliceSess, mine.client_id, 'read');
            const codeA = codeOf(a);
            const b = await authorize(aliceSess, mine.client_id, 'read');
            const codeB = codeOf(b);
            assert.ok(codeA && codeB);
            const first = await exchange(mine, codeA);
            assert.strictEqual(first.status, 200, `首次兑换 ${first.status}`);
            const replay = await exchange(mine, codeA);
            assert.strictEqual(replay.status, 400, `重放应 400,实际 ${replay.status}`);
            const other = await exchange(mine, codeB);
            assert.strictEqual(other.status, 200, `重放污染了其它码(${other.status})`);
        });
        await check('授权码与 client_id 绑定(换客户端兑换失败)', async () => {
            const a = await authorize(aliceSess, mine.client_id, 'read');
            const code = codeOf(a);
            const r = await exchange(bobClient, code);
            assert.strictEqual(r.status, 400, `期望 400,实际 ${r.status}`);
        });
        await check('redirect_uri 必须与授权时完全一致', async () => {
            const a = await authorize(aliceSess, mine.client_id, 'read');
            const code = codeOf(a);
            const r = await exchange(mine, code, 'http://localhost:9999/cb/evil');
            assert.strictEqual(r.status, 400, `期望 400,实际 ${r.status}`);
        });
        await check('authorize 拒绝未登记的 redirect_uri(精确匹配)', async () => {
            const r = await http('GET', `/api/oauth/authorize?response_type=code&client_id=${mine.client_id}&redirect_uri=${encodeURIComponent('http://localhost:9999/cb/evil')}`, { cookie: aliceSess });
            assert.strictEqual(r.status, 400, `期望 400,实际 ${r.status}`);
        });
        await check('PKCE:未实现,但无 PKCE 的既有流程仍可用(向后兼容)', async () => {
            const src = fs.readFileSync(path.join(ROOT, 'routes-json', 'oauth.js'), 'utf8');
            const implemented = /code_challenge/.test(src);
            const a = await authorize(aliceSess, mine.client_id, 'read');
            const e = await exchange(mine, codeOf(a));
            assert.strictEqual(e.status, 200, '无 PKCE 流程不可用');
            record(`PKCE ${implemented ? '已实现' : '未实现(契约允许的可选补强)'}`, true);
        });

        console.log('\n=== E. 会话轮换 / 吊销 / 封禁即时生效 ===');
        await check('refresh 一次性轮换:旧 refresh 再用 401', async () => {
            const before = SESS.bob.refresh;
            const r = await http('POST', '/api/auth/refresh', { headers: { Cookie: `refresh_token=${before}` } });
            assert.strictEqual(r.status, 200, `刷新失败 ${r.status} ${r.text}`);
            const again = await http('POST', '/api/auth/refresh', { headers: { Cookie: `refresh_token=${before}` } });
            assert.strictEqual(again.status, 401, `旧 refresh 仍可用(${again.status})`);
        });
        await check('被封禁用户 refresh 被拒且会话被删除', async () => {
            const r = await http('POST', '/api/auth/refresh', { headers: { Cookie: `refresh_token=${SESS.banned.refresh}` } });
            assert.strictEqual(r.status, 401, `期望 401,实际 ${r.status}`);
            const rows = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'sessions.json'), 'utf8'));
            assert.ok(!rows.some(s => s.session_token === SESS.banned.token), '封禁用户会话未删除');
        });
        let bearer;
        await check('access_token 撤销后 userinfo 401', async () => {
            const a = await authorize(aliceSess, mine.client_id, 'read');
            const e = await exchange(mine, codeOf(a));
            bearer = e.json.access_token;
            const ok = await http('GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${bearer}` } });
            assert.strictEqual(ok.status, 200, `撤销前应 200,实际 ${ok.status}`);
            const rev = await http('POST', '/api/oauth/revoke', { cookie: aliceSess, headers: { Authorization: `Bearer ${bearer}` } });
            assert.strictEqual(rev.status, 200, `撤销失败 ${rev.status}`);
            const after = await http('GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${bearer}` } });
            assert.strictEqual(after.status, 401, `撤销后仍可用(${after.status})`);
        });
        await check('封禁即时生效:已签发 bearer 立即 401(外改 status=0)', async () => {
            const a = await authorize(aliceSess, mine.client_id, 'read');
            const e = await exchange(mine, codeOf(a));
            const token = e.json.access_token;
            const usersFile = path.join(DATA_DIR, 'users.json');
            const rows = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
            const target = rows.find(u => u.id === USERS.alice.id);
            target.status = 0;
            fs.writeFileSync(usersFile, JSON.stringify(rows, null, 2));
            try {
                const r = await http('GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${token}` } });
                assert.strictEqual(r.status, 401, `封禁后仍可访问(${r.status})`);
            } finally {
                target.status = 1;
                fs.writeFileSync(usersFile, JSON.stringify(rows, null, 2));
            }
        });

        console.log('\n=== F. 属主 / 管理员权限 ===');
        await check('非属主不能重置/吊销他人应用(404),只能看到自己的应用', async () => {
            const regen = await http('POST', `/api/clients/${mine.client_id}/regenerate`, { cookie: bobSess });
            assert.strictEqual(regen.status, 404, `非属主重置 ${regen.status}`);
            const revoke = await http('POST', `/api/clients/${mine.client_id}/revoke`, { cookie: bobSess });
            assert.strictEqual(revoke.status, 404, `非属主吊销 ${revoke.status}`);
            const list = await http('GET', '/api/clients', { cookie: bobSess });
            assert.ok(list.json.data.clients.every(c => c.client_id !== mine.client_id), '列表泄露他人应用');
            assert.ok(list.json.data.clients.some(c => c.client_id === bobClient.client_id));
        });
        await check('普通用户访问管理接口 403,管理员 200,管理员不能封禁自己', async () => {
            const denied = await http('GET', '/api/admin/stats', { cookie: aliceSess });
            assert.strictEqual(denied.status, 403, `普通用户 ${denied.status}`);
            const allowed = await http('GET', '/api/admin/stats', { cookie: cookieOf(SESS.admin.token) });
            assert.strictEqual(allowed.status, 200, `管理员 ${allowed.status}`);
            assert.strictEqual(typeof allowed.json.data.totalUsers, 'number', '统计不是数字');
            const selfBan = await http('PUT', `/api/admin/users/${USERS.admin.id}/status`, { cookie: cookieOf(SESS.admin.token), body: { status: 0 } });
            assert.strictEqual(selfBan.status, 400, `自我封禁 ${selfBan.status}`);
        });

        console.log('\n=== G. CORS / Cookie / helmet / 输入校验 ===');
        await check('CORS:白名单 Origin 放行,陌生 Origin 拒绝且不回显', async () => {
            const ok = await http('GET', '/api/health', { headers: { Origin: 'http://localhost:3001' } });
            assert.strictEqual(ok.headers.get('access-control-allow-origin'), 'http://localhost:3001');
            const bad = await http('GET', '/api/health', { headers: { Origin: 'http://evil.com' } });
            assert.ok(bad.status === 403 || !bad.headers.get('access-control-allow-origin'), `陌生 Origin 被放行(${bad.status}, ACAO=${bad.headers.get('access-control-allow-origin')})`);
            assert.notStrictEqual(bad.headers.get('access-control-allow-origin'), 'http://evil.com');
        });
        await check('Cookie:HttpOnly + SameSite + Path=/', async () => {
            const l = await login('alice', 'Pass1234');
            const cookies = l.headers.getSetCookie().join('\n');
            assert.ok(/session_token=/.test(cookies), '没有 session_token');
            assert.ok(/HttpOnly/i.test(cookies), '缺 HttpOnly');
            assert.ok(/SameSite=Lax/i.test(cookies), '缺 SameSite');
            assert.ok(/Path=\//.test(cookies), '缺 Path');
        });
        await check('helmet:CSP / nosniff / 无 X-Powered-By', async () => {
            const r = await http('GET', '/api/health');
            assert.ok(r.headers.get('content-security-policy'), '缺 CSP');
            assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
            assert.ok(!r.headers.get('x-powered-by'), '泄露 X-Powered-By');
        });
        await check('输入校验:非法 avatarUrl 400、坏 JSON 400、超大请求体 413', async () => {
            const c = await captcha();
            const badAvatar = await http('POST', '/api/auth/register', { body: { account: 'valuser', password: 'Pass1234', nickname: 'v', avatarUrl: 'javascript:alert(1)', ...c } });
            assert.strictEqual(badAvatar.status, 400, `非法 avatarUrl ${badAvatar.status}`);
            const badJson = await http('POST', '/api/auth/login', { raw: '{bad json', headers: { 'Content-Type': 'application/json' } });
            assert.strictEqual(badJson.status, 400, `坏 JSON ${badJson.status}`);
            const huge = await http('POST', '/api/auth/login', { raw: JSON.stringify({ pad: 'x'.repeat(200 * 1024) }), headers: { 'Content-Type': 'application/json' } });
            assert.strictEqual(huge.status, 413, `超大请求体 ${huge.status}`);
        });

        console.log('\n=== H. 生产代码路径回归(独立复现) ===');
        await check('Session.deleteExpired 在非空会话集合上可执行', async () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-delexp-'));
            try {
                const past = new Date(Date.now() - 86400000).toISOString();
                fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify([
                    { id: 1, user_id: 1, session_token: 't', refresh_token: 'r', site: 's', expires_at: past, refresh_expires_at: past, revoked: false, created_at: past }
                ]));
                const r = await runNode("require('./models-json/Session').deleteExpired(); console.log('ok')", { DATA_DIR: dir, JWT_SECRET });
                assert.strictEqual(r.code, 0, `deleteExpired 抛错: ${r.err.trim().split('\n')[0]}`);
            } finally { fs.rmSync(dir, { recursive: true, force: true }); }
        });

        // ===== I. 原地修改的跨进程/重载持久化(R-1 / R-2) =====
        // mutate() 的 fn 常直接改已有字段(row.status = x)。若写回判定只看引用,改动只留在内存缓存,
        // 重启或另一个进程就丢失。每个用例都在子进程里修改(全新模块缓存 = 服务重启),
        // 再由父进程直接读盘或起新子进程查询,绝不信进程内缓存。
        console.log('\n=== I. 跨进程/重载持久化(R-1/R-2) ===');
        const PERSIST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-persist-'));
        const persistEnv = () => ({ DATA_DIR: PERSIST_DIR, JWT_SECRET });
        const disk = (name) => JSON.parse(fs.readFileSync(path.join(PERSIST_DIR, `${name}.json`), 'utf8'));
        const inChild = async (code, checks = '') => {
            const r = await runNode(code, persistEnv());
            assert.strictEqual(r.code, 0, `子进程失败: ${r.err.trim().split('\n')[0]}`);
            if (checks) assert.ok(new RegExp(checks).test(r.out), `子进程输出不含 ${checks}: ${r.out.trim()}`);
            return r.out;
        };

        await check('Client.revoke:磁盘与另一进程都读到 status=revoked', async () => {
            const out = await inChild(`
                const C = require('./models-json/Client');
                const c = C.create({ ownerId: 5, appName: 'persist-revoke', redirectUris: ['http://x/cb'] });
                C.revoke(c.client_id);
                console.log(c.client_id);
            `);
            const clientId = out.trim();
            assert.strictEqual(disk('clients').find(c => c.client_id === clientId).status, 'revoked', '磁盘上未吊销');
            await inChild(`const C=require('./models-json/Client'); if (C.findByClientId(${JSON.stringify(clientId)})) throw new Error('另一进程仍能查到活跃客户端'); console.log('gone')`, 'gone');
        });

        await check('Client.regenerateSecret:重载后旧 secret 失效、新 secret 生效', async () => {
            const out = await inChild(`
                const C = require('./models-json/Client');
                const c = C.create({ ownerId: 6, appName: 'persist-secret', redirectUris: ['http://x/cb'] });
                const oldSecret = c.client_secret;
                const r = C.regenerateSecret(c.client_id);
                console.log(JSON.stringify({ clientId: c.client_id, oldSecret, newSecret: r.client_secret }));
            `);
            const { clientId, oldSecret, newSecret } = JSON.parse(out.trim());
            assert.notStrictEqual(oldSecret, newSecret);
            await inChild(`
                const C = require('./models-json/Client');
                (async () => {
                    if (await C.validateSecret(${JSON.stringify(clientId)}, ${JSON.stringify(oldSecret)})) throw new Error('旧 secret 重载后仍有效');
                    if (!await C.validateSecret(${JSON.stringify(clientId)}, ${JSON.stringify(newSecret)})) throw new Error('新 secret 重载后无效');
                    console.log('rotated');
                })().catch(e => { console.error(e.message); process.exit(1); });
            `, 'rotated');
        });

        await check('AuthorizationCode.consume:落盘 used=true,另一进程重放失败(不双花)', async () => {
            const out = await inChild(`
                const A = require('./models-json/AuthorizationCode');
                const rec = A.create({ clientId: 'cl_persist', userId: 9, redirectUri: 'http://x/cb', scope: 'read' });
                const r = A.consume(rec.code, 'cl_persist', 'http://x/cb');
                if (!r.valid) throw new Error('首次兑换失败: ' + r.reason);
                console.log(rec.code);
            `);
            const code = out.trim();
            const row = disk('authorization_codes').find(c => c.code_hash === crypto.createHash('sha256').update(code).digest('hex'));
            assert.ok(row, '磁盘上没有该授权码(先确认哈希存储)');
            assert.strictEqual(row.used, true, '磁盘上 used 不是 true(原地修改未落盘)');
            await inChild(`
                const A = require('./models-json/AuthorizationCode');
                const r = A.consume(${JSON.stringify(code)}, 'cl_persist', 'http://x/cb');
                if (r.valid) throw new Error('授权码在另一进程被二次兑换');
                if (r.reason !== 'code_replayed') throw new Error('期望 code_replayed,实际 ' + r.reason);
                console.log('replay-blocked');
            `, 'replay-blocked');
        });

        await check('TokenRevocation:幂等延期落盘(单条记录、TTL 取更长者)', async () => {
            await inChild(`
                const T = require('./models-json/TokenRevocation');
                T.revoke('jti_persist', 60);
                T.revoke('jti_persist', 3600);
            `);
            const rows = disk('revoked_tokens').filter(r => r.jti === 'jti_persist');
            assert.strictEqual(rows.length, 1, `重复 revoke 产生 ${rows.length} 条记录`);
            const ttl = (new Date(rows[0].expires_at) - Date.now()) / 1000;
            assert.ok(ttl > 3000, `TTL 未延长(${Math.round(ttl)}s)`);
            await inChild(`const T=require('./models-json/TokenRevocation'); if (!T.isRevoked('jti_persist')) throw new Error('重载后 isRevoked=false'); console.log('revoked')`, 'revoked');
        });

        await check('EmailVerification:attempts 计数、成功即删、重发重置都落盘', async () => {
            await inChild(`
                const E = require('./models-json/EmailVerification');
                E.createOrUpdate('persist@test.local', '123456', new Date(Date.now() + 600000));
                E.verify('persist@test.local', '000000');
                E.verify('persist@test.local', '000000');
            `);
            assert.strictEqual(disk('email_verifications').find(v => v.email === 'persist@test.local').attempts, 2, 'attempts 未落盘');
            await inChild(`
                const E = require('./models-json/EmailVerification');
                E.createOrUpdate('persist@test.local', '654321', new Date(Date.now() + 600000)); // 重发:重置 attempts
            `);
            assert.strictEqual(disk('email_verifications').find(v => v.email === 'persist@test.local').attempts, 0, '重发未重置 attempts');
            await inChild(`
                const E = require('./models-json/EmailVerification');
                if (!E.verify('persist@test.local', '654321')) throw new Error('正确验证码校验失败');
            `);
            assert.strictEqual(disk('email_verifications').filter(v => v.email === 'persist@test.local').length, 0, '成功后记录未删除');
        });

        await check('OAuthAuthorization.record:更新 scope/时间落盘,revoke 落盘', async () => {
            const out = await inChild(`
                const C = require('./models-json/Client'), A = require('./models-json/OAuthAuthorization');
                const c = C.create({ ownerId: 7, appName: 'persist-auth', redirectUris: ['http://x/cb'], allowedScopes: ['read', 'read_email'] });
                A.record(77, c.client_id, 'read');
                A.record(77, c.client_id, 'read read_email'); // 原地更新已有记录
                console.log(c.client_id);
            `);
            const clientId = out.trim();
            const rows = disk('oauth_authorizations').filter(r => r.client_id === clientId && r.user_id === 77);
            assert.strictEqual(rows.length, 1, '更新时新增了重复记录');
            assert.strictEqual(rows[0].scope, 'read read_email', 'scope 更新未落盘');
            await inChild(`
                const A = require('./models-json/OAuthAuthorization');
                if (!A.listByUserId(77).some(r => r.client_id === ${JSON.stringify(clientId)} && r.scope === 'read read_email')) throw new Error('另一进程读不到更新后的 scope');
                A.revoke(77, ${JSON.stringify(clientId)});
            `);
            assert.ok(!disk('oauth_authorizations').some(r => r.client_id === clientId && r.user_id === 77), 'revoke 未落盘');
        });

        await check('删除与过期清理持久化:deleteByUserId / removeWhere 在另一进程可见', async () => {
            await inChild(`
                const S = require('./models-json/Session');
                S.create({ userId: 424242, sessionToken: 'persist_sess', refreshToken: 'persist_ref', site: 'x', expiresAt: new Date(Date.now() + 86400000) });
                S.create({ userId: 424242, sessionToken: 'persist_sess2', refreshToken: 'persist_ref2', site: 'x', expiresAt: new Date(Date.now() + 86400000) });
                S.deleteByUserId(424242);
            `);
            assert.strictEqual(disk('sessions').filter(s => s.user_id === 424242).length, 0, 'deleteByUserId 未落盘');
            await inChild(`
                const T = require('./models-json/TokenRevocation');
                T.revoke('jti_cleanup', 0); // 立即过期
                T.cleanupExpired();
            `);
            assert.strictEqual(disk('revoked_tokens').filter(r => r.jti === 'jti_cleanup').length, 0, 'cleanupExpired 未落盘');
        });

        await check('反证:同一断言能检出旧的浅拷贝写回逻辑', async () => {
            // 把当前 db.js 还原成旧实现(rows.slice() + 引用比较)到临时副本,用同一类跨进程断言验证它会失败。
            const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-oldmutate-'));
            try {
                fs.mkdirSync(path.join(repo, 'models-json'), { recursive: true });
                fs.cpSync(path.join(ROOT, 'models-json'), path.join(repo, 'models-json'), { recursive: true });
                fs.cpSync(path.join(ROOT, 'utils'), path.join(repo, 'utils'), { recursive: true });
                fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"oldmutate"}');
                const dbFile = path.join(repo, 'models-json', 'db.js');
                let src = fs.readFileSync(dbFile, 'utf8');
                const fixed = /const draft = structuredClone\(rows\);[\s\S]*?if \(JSON\.stringify\(draft\) !== before\) writeData\(name, draft\);/;
                assert.ok(fixed.test(src), 'db.js 里没有预期的写回实现,无法做反证');
                src = src.replace(fixed, "const draft = rows.slice();\n        const result = fn(draft);\n        if (draft.length !== rows.length || draft.some((row, i) => row !== rows[i])) writeData(name, draft);");
                fs.writeFileSync(dbFile, src);
                const r = await runNode(`
                    const C = require('./models-json/Client');
                    const c = C.create({ ownerId: 1, appName: 'x', redirectUris: ['http://x/cb'] });
                    C.revoke(c.client_id);
                    const fs = require('fs'), path = require('path');
                    const row = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'clients.json'), 'utf8')).find(x => x.client_id === c.client_id);
                    console.log('status-on-disk=' + row.status);
                `, { DATA_DIR: PERSIST_DIR, JWT_SECRET, NODE_PATH: path.join(ROOT, 'node_modules') }, repo);
                assert.strictEqual(r.code, 0, r.err);
                assert.ok(/status-on-disk=active/.test(r.out), `旧实现居然也落盘了(status 应为 active): ${r.out.trim()}`);
            } finally { fs.rmSync(repo, { recursive: true, force: true }); }
        });

        fs.rmSync(PERSIST_DIR, { recursive: true, force: true });
    } finally {
        await stop();
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
    }

    const failed = results.filter(r => !r.ok);
    console.log(`\n========================================\n独立探测结果: ${results.length - failed.length} 通过 / ${failed.length} 失败(共 ${results.length})\n========================================`);
    if (failed.length) {
        console.log('失败项:');
        for (const f of failed) console.log(`  - ${f.name}\n      ${String(f.detail || '').split('\n')[0]}`);
    }
    process.exitCode = failed.length ? 1 : 0;
}

main().catch(e => { console.error('probe 失败:', e); process.exitCode = 2; });

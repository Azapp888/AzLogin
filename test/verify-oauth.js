/**
 * OAuth 修复自检(临时 DATA_DIR,不碰项目 data/)
 * 覆盖 AUDIT-REPORT.md S0-2/S0-3/S0-4、S1-9/S1-10/S1-12
 *   1. filterGrantedScopes 把越权 scope 过滤掉(授权码只落交集)
 *   2. 错误页对 client_id/redirect_uri 转义,响应体无原始 <script>
 *   3. TokenRevocation:撤销生效、幂等、过期记录可清理
 *   4. 授权码重放只作废当前码(其它用户的码不受影响)
 *   5. Client 属主:list 只返回自己的应用,isOwner 判定正确
 *   6. userinfo:客户端被吊销后其 token 立即被拒
 *   7. 补漏 A:N-1 revoke 不得跨用户撤销 / N-2 userinfo 查封禁 / N-6 authorize 查封禁
 * 运行: node test/verify-oauth.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 必须在 require 模型/DATA_DIR 相关模块之前设置
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-oauth-verify-'));
process.env.DATA_DIR = DATA_DIR;
process.env.JWT_SECRET = 'oauth-verify-secret-0123456789abcdef0123456789abcdef';

const express = require('express');
const cookieParser = require('cookie-parser');

const Client = require('../models-json/Client');
const AuthorizationCode = require('../models-json/AuthorizationCode');
const TokenRevocation = require('../models-json/TokenRevocation');
const User = require('../models-json/User');
const Session = require('../models-json/Session');
const { filterGrantedScopes } = require('../utils/oauth-scopes');
const { generateOAuthAccessToken } = require('../utils/jwt');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

async function acheck(name, fn) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
    console.log('\n=== OAuth 修复自检 ===\n');

    // ---- 1. scope 求交 ----
    const readOnlyClient = { allowed_scopes: ['read'] };

    check('越权 scope 被过滤:请求 read admin read_email 只授予 read', () => {
        assert.deepStrictEqual(filterGrantedScopes(readOnlyClient, 'read admin read_email'), ['read']);
    });
    check('重复 scope 去重', () => {
        assert.deepStrictEqual(filterGrantedScopes({ allowed_scopes: ['read', 'read_email'] }, 'read read read_email read'), ['read', 'read_email']);
    });
    check('非法输入一律返回空数组', () => {
        assert.deepStrictEqual(filterGrantedScopes(null, 'read'), []);
        assert.deepStrictEqual(filterGrantedScopes(readOnlyClient, undefined), []);
        assert.deepStrictEqual(filterGrantedScopes(readOnlyClient, { read: true }), []);
        assert.deepStrictEqual(filterGrantedScopes({ allowed_scopes: [] }, 'read'), []);
        assert.deepStrictEqual(filterGrantedScopes(readOnlyClient, '   '), []);
    });
    check('多空格/换行分隔也能正确求交', () => {
        assert.deepStrictEqual(filterGrantedScopes({ allowed_scopes: ['read', 'write'] }, ' read \n\twrite  '), ['read', 'write']);
    });

    // ---- 2. 错误页转义(真发一次请求) ----
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/oauth', require('../routes-json/oauth'));
    const server = app.listen(0);
    await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    const xss = '<script>alert(1)</script>';
    const resMissing = await fetch(`${base}/api/oauth/authorize?response_type=code&client_id=${encodeURIComponent(xss)}&redirect_uri=${encodeURIComponent('http://x/cb')}`, { redirect: 'manual' });
    const bodyMissing = await resMissing.text();

    check('未知 client_id 的错误页不含原始 <script>', () => {
        assert.strictEqual(resMissing.status, 404);
        assert.ok(!/<script/i.test(bodyMissing), '响应体出现原始 <script>');
        // getErrorPage 内部转义 + 调用点再转义(双保险),因此这里只要求 < > 已被实体化
        assert.ok(/lt;script/.test(bodyMissing), '应把 < > 转义为实体');
    });

    const clientForXss = Client.create({
        ownerId: 9001, appName: 'XSS夹具', redirectUris: ['http://x/cb'], allowedScopes: ['read']
    });
    const evilRedirect = '<script>alert(2)</script>';
    const resRedirect = await fetch(`${base}/api/oauth/authorize?response_type=code&client_id=${clientForXss.client_id}&redirect_uri=${encodeURIComponent(evilRedirect)}`, { redirect: 'manual' });
    const bodyRedirect = await resRedirect.text();
    check('未授权 redirect_uri 的错误页同样转义', () => {
        assert.strictEqual(resRedirect.status, 400);
        assert.ok(!/<script/i.test(bodyRedirect), '响应体出现原始 <script>');
        assert.ok(/lt;script/.test(bodyRedirect), '应把 < > 转义为实体');
    });

    // ---- 3. 撤销名单 ----
    check('撤销后 isRevoked 为真,重复撤销幂等', () => {
        const jti = 'jti-selftest-' + Date.now();
        assert.strictEqual(TokenRevocation.isRevoked(jti), false);
        TokenRevocation.revoke(jti, 3600);
        assert.strictEqual(TokenRevocation.isRevoked(jti), true);
        TokenRevocation.revoke(jti, 3600); // 幂等
        const records = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'revoked_tokens.json'), 'utf8'));
        assert.strictEqual(records.filter(r => r.jti === jti).length, 1, '重复撤销产生了重复记录');
    });

    check('过期撤销记录不再拦截,且 cleanupExpired 会清掉', () => {
        const jti = 'jti-expired-' + Date.now();
        TokenRevocation.revoke(jti, 0);
        // ttl=0 → 立即过期
        assert.strictEqual(TokenRevocation.isRevoked(jti), false);
        const removed = TokenRevocation.cleanupExpired();
        assert.ok(removed >= 1, '应清理掉过期记录');
        const records = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'revoked_tokens.json'), 'utf8'));
        assert.strictEqual(records.some(r => r.jti === jti), false);
    });

    // ---- 4. 授权码重放只作废当前码 ----
    check('重放只作废当前码,其它未使用的码仍可用', () => {
        const victimCode = AuthorizationCode.create({ clientId: 'cl_a', userId: 9001, redirectUri: 'http://a/cb', scope: 'read' });
        const otherCode = AuthorizationCode.create({ clientId: 'cl_b', userId: 9002, redirectUri: 'http://b/cb', scope: 'read' });

        const first = AuthorizationCode.consume(victimCode.code, 'cl_a', 'http://a/cb');
        assert.strictEqual(first.valid, true, '首次兑换应成功');

        const replay = AuthorizationCode.consume(victimCode.code, 'cl_a', 'http://a/cb');
        assert.strictEqual(replay.valid, false);
        assert.strictEqual(replay.reason, 'code_replayed');
        assert.strictEqual(replay.userId, 9001, '重放应带出码的属主,便于记审计日志');

        const other = AuthorizationCode.consume(otherCode.code, 'cl_b', 'http://b/cb');
        assert.strictEqual(other.valid, true, '旧实现会清空全库,导致其它用户的码被 DoS');
    });

    // ---- 5. 客户端属主 ----
    const ownerA = 9001, ownerB = 9002;
    const clientA = Client.create({ ownerId: ownerA, appName: 'A 的应用', redirectUris: ['http://a/cb'], allowedScopes: ['read'] });

    check('Client.list 只返回自己的应用', () => {
        const listA = Client.list(ownerA);
        assert.ok(listA.some(c => c.client_id === clientA.client_id), 'A 应看到自己的应用');
        const listB = Client.list(ownerB);
        assert.strictEqual(listB.length, 0, 'B 不应看到别人的应用');
    });
    check('isOwner 判定正确', () => {
        assert.strictEqual(Client.isOwner(clientA.client_id, ownerA), true);
        assert.strictEqual(Client.isOwner(clientA.client_id, ownerB), false);
        assert.strictEqual(Client.isOwner('cl_not_exist', ownerA), false);
    });
    check('创建客户端缺 ownerId 被拒绝', () => {
        assert.throws(() => Client.create({ appName: '无主', redirectUris: ['http://x/cb'] }), /ownerId/);
    });

    // ---- 6. userinfo:客户端吊销后 token 立即失效 ----
    const token = generateOAuthAccessToken(9001, clientA.client_id, 'read');
    const callUserinfo = async (t) => {
        const r = await fetch(`${base}/api/oauth/userinfo`, { headers: { Authorization: `Bearer ${t}` } });
        return { status: r.status, body: await r.json() };
    };

    const before = await callUserinfo(token);
    await acheck('活跃客户端的 token 能通过客户端校验(用户不存在则 404)', async () => {
        // 用户 9001 在临时库里不存在 → 404 user_not_found;关键是不应因客户端校验被 401
        assert.strictEqual(before.status, 404, `预期 404(用户不存在),实际 ${before.status}: ${JSON.stringify(before.body)}`);
    });

    Client.revoke(clientA.client_id);
    const after = await callUserinfo(token);
    await acheck('客户端被吊销后同一 token 立即 401', async () => {
        assert.strictEqual(after.status, 401, `预期 401,实际 ${after.status}`);
        assert.ok(/客户端/.test(after.body.error_description || ''), after.body.error_description);
    });

    await acheck('已撤销的 jti 访问 userinfo 被拒', async () => {
        const c2 = Client.create({ ownerId: 9001, appName: '撤销夹具', redirectUris: ['http://a/cb'], allowedScopes: ['read'] });
        const t2 = generateOAuthAccessToken(9001, c2.client_id, 'read');
        const payload = require('jsonwebtoken').decode(t2);
        TokenRevocation.revoke(payload.jti, 600);
        const r = await callUserinfo(t2);
        assert.strictEqual(r.status, 401, `预期 401,实际 ${r.status}`);
        assert.ok(/撤销/.test(r.body.error_description || ''), r.body.error_description);
    });

    // ---- 7. 补漏 A:N-1 revoke 越权 / N-2 userinfo 查封禁 / N-6 authorize 查封禁 ----
    // 夹具:两个真实用户 + 各自会话(revoke 要过 authMiddleware,需要 session_token cookie)
    const userA = User.create({ account: 'verify-a', email: 'a@verify.test', passwordHash: 'x', nickname: '甲' });
    const userB = User.create({ account: 'verify-b', email: 'b@verify.test', passwordHash: 'x', nickname: '乙' });
    const mkSession = (userId, tag) => Session.create({
        userId,
        sessionToken: `sess-${tag}-${Date.now()}`,
        refreshToken: `ref-${tag}-${Date.now()}`,
        site: 'verify',
        expiresAt: new Date(Date.now() + 86400000)
    });
    const sessionA = mkSession(userA.id, 'a');
    const sessionB = mkSession(userB.id, 'b');
    const cookieA = `session_token=${sessionA.session_token}`;
    const cookieB = `session_token=${sessionB.session_token}`;
    const oauthClient = clientForXss.client_id; // 该 client 仍为 active
    const tokenA = generateOAuthAccessToken(userA.id, oauthClient, 'read');
    const tokenB = generateOAuthAccessToken(userB.id, oauthClient, 'read');

    const revokeAs = async (cookie, token) => {
        const r = await fetch(`${base}/api/oauth/revoke`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ token })
        });
        return { status: r.status, body: await r.json() };
    };

    await acheck('N-1:A 用自己的会话撤销 B 的 token → 403', async () => {
        const r = await revokeAs(cookieA, tokenB);
        assert.strictEqual(r.status, 403, `跨用户撤销应 403,实际 ${r.status}: ${JSON.stringify(r.body)}`);
        // 文案不得泄露 token 归属(不能出现"不属于你"/"他人的 token"之类可判定归属的字样)
        assert.ok(!/属于|归属|他人的|别人的/.test(JSON.stringify(r.body)), `响应泄露归属: ${JSON.stringify(r.body)}`);
    });

    await acheck('N-1 对照:B 的 token 未被撤销,仍可正常打 userinfo', async () => {
        const r = await fetch(`${base}/api/oauth/userinfo`, { headers: { Authorization: `Bearer ${tokenB}` } });
        const body = await r.json();
        assert.strictEqual(r.status, 200, `B 的 token 应仍有效,实际 ${r.status}: ${JSON.stringify(body)}`);
        assert.strictEqual(body.account, 'verify-b', '返回的不是 B 的资料');
    });

    await acheck('N-1 对照:撤销自己的 token 必须成功(证明 403 不是"对所有人 403")', async () => {
        const r = await revokeAs(cookieA, tokenA);
        assert.strictEqual(r.status, 200, `撤销自己的 token 应 200,实际 ${r.status}`);
        assert.strictEqual(r.body.revoked, true);
        const after = await fetch(`${base}/api/oauth/userinfo`, { headers: { Authorization: `Bearer ${tokenA}` } });
        assert.strictEqual(after.status, 401, `自己撤销后应 401,实际 ${after.status}`);
    });

    await acheck('N-2:账号 status 置 0 后同一 bearer 打 userinfo → 401 账号已被禁用', async () => {
        User.updateStatus(userB.id, 0);
        const r = await fetch(`${base}/api/oauth/userinfo`, { headers: { Authorization: `Bearer ${tokenB}` } });
        const body = await r.json();
        assert.strictEqual(r.status, 401, `封禁后应 401,实际 ${r.status}: ${JSON.stringify(body)}`);
        assert.ok(/禁用/.test(body.error_description || ''), `error_description 未说明封禁: ${body.error_description}`);
        // 封禁不得顺手把账号资料漏出去
        assert.strictEqual(body.account, undefined, '封禁响应仍返回了 account');
        assert.strictEqual(body.email, undefined, '封禁响应仍返回了 email');
    });

    await acheck('N-6:封禁用户的会话打开授权页 → 401,不再渲染授权确认页', async () => {
        const q = `/api/oauth/authorize?response_type=code&client_id=${oauthClient}&redirect_uri=${encodeURIComponent('http://x/cb')}`;
        const banned = await fetch(base + q, { headers: { Cookie: cookieB }, redirect: 'manual' });
        const bannedBody = await banned.text();
        assert.strictEqual(banned.status, 401, `封禁用户应 401,实际 ${banned.status}`);
        assert.ok(/禁用/.test(bannedBody), '错误页未说明封禁');
        assert.ok(!/该应用请求以下权限/.test(bannedBody), '封禁用户仍看到了授权确认页');
    });

    await acheck('N-6 对照:未封禁用户的会话仍能正常打开授权页(200)', async () => {
        const q = `/api/oauth/authorize?response_type=code&client_id=${oauthClient}&redirect_uri=${encodeURIComponent('http://x/cb')}`;
        const ok = await fetch(base + q, { headers: { Cookie: cookieA }, redirect: 'manual' });
        const okBody = await ok.text();
        assert.strictEqual(ok.status, 200, `正常用户应 200,实际 ${ok.status}`);
        assert.ok(/该应用请求以下权限/.test(okBody), '正常用户没拿到授权确认页');
    });

    server.close();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    console.log(`\nOAuth 自检结果: ${passed} 通过\n`);
})().catch(e => {
    console.error('自检失败:', e);
    process.exit(1);
});

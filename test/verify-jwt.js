/**
 * JWT 修复自检(纯 node,无框架、不监听端口)
 * 覆盖 AUDIT-REPORT.md §1-第1条 / S0-1 / S1-19:
 *   1. utils/jwt.js 不再包含公开占位密钥
 *   2. JWT_SECRET 缺失或过短时模块加载即抛错(fail-fast)
 *   3. 32+ 密钥可正常签发与验签
 *   4. 篡改 payload 验签失败
 *   5. 算法与 issuer 被钉死(HS384 / 外部 issuer 一律拒绝)
 * 运行: node test/verify-jwt.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const JWT_PATH = path.join(ROOT, 'utils', 'jwt.js');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

console.log('\n=== JWT 修复自检 ===\n');

// ---- 1. 源码不留占位密钥 ----
const src = fs.readFileSync(JWT_PATH, 'utf8');
check('utils/jwt.js 不含公开占位密钥 your-secret-key-change-in-production', () => {
    assert.ok(!src.includes('your-secret-key-change-in-production'), '源码仍含占位密钥字面量');
});
check('utils/jwt.js 含 fail-fast 校验(长度 < 32 即抛错)', () => {
    assert.ok(/JWT_SECRET\.length\s*<\s*32/.test(src), '缺少密钥长度校验');
});

// ---- 2. 缺失/过短密钥 → 加载即失败(子进程 + 空 cwd,避免 dotenv 补上) ----
function requireInChild(env) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-jwt-'));
    return spawnSync(
        process.execPath,
        ['-e', `require(${JSON.stringify(JWT_PATH)})`],
        { cwd: tmp, env: { ...process.env, ...env }, encoding: 'utf8' }
    );
}

check('缺失 JWT_SECRET 时 require 抛错并提示 JWT_SECRET', () => {
    const env = { ...process.env };
    delete env.JWT_SECRET;
    const r = requireInChild(env);
    assert.notStrictEqual(r.status, 0, '应有非零退出');
    assert.ok(/JWT_SECRET/.test(r.stderr), `错误信息未提到 JWT_SECRET: ${r.stderr}`);
});

check('JWT_SECRET 只有 31 字符时同样拒绝启动', () => {
    const r = requireInChild({ JWT_SECRET: 'x'.repeat(31) });
    assert.notStrictEqual(r.status, 0, '应有非零退出');
    assert.ok(/32/.test(r.stderr), `错误信息未提到长度要求: ${r.stderr}`);
});

// ---- 3/4/5. 用 32+ 密钥在本进程内验证签发、验签、防篡改、算法与 issuer 钉死 ----
process.env.JWT_SECRET = 'v'.repeat(40) + '0123456789abcdef0123456789abcdef';
const jwtUtil = require(JWT_PATH);
const jwtLib = require('jsonwebtoken');
const OAUTH_ISSUER = process.env.OAUTH_ISSUER || 'azapp-auth';

check('32+ 密钥可签发并验签 OAuth access_token', () => {
    const token = jwtUtil.generateOAuthAccessToken(1000003, 'cl_selftest', 'read read_email');
    const payload = jwtUtil.verifyOAuthAccessToken(token);
    assert.ok(payload, '验签应成功');
    assert.strictEqual(payload.sub, '1000003', 'sub 应保留字符串形式');
    assert.strictEqual(payload.aud, 'cl_selftest');
    assert.strictEqual(payload.iss, OAUTH_ISSUER);
    assert.ok(payload.jti, '应带 jti 供撤销用');
    assert.ok(/read/.test(payload.scope));
});

check('篡改 payload 后验签失败', () => {
    const token = jwtUtil.generateOAuthAccessToken(1000003, 'cl_selftest', 'read');
    const [h, p, s] = token.split('.');
    const obj = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    obj.sub = '1';
    obj.scope = 'admin';
    const tampered = [h, Buffer.from(JSON.stringify(obj)).toString('base64url'), s].join('.');
    assert.strictEqual(jwtUtil.verifyOAuthAccessToken(tampered), null, '篡改后必须验签失败');
});

check('算法被钉死:HS384 签发的同密钥 token 被拒绝', () => {
    const hs384 = jwtLib.sign(
        { sub: '1', aud: 'cl_x', iss: OAUTH_ISSUER, scope: 'read' },
        process.env.JWT_SECRET,
        { algorithm: 'HS384' }
    );
    assert.strictEqual(jwtUtil.verifyOAuthAccessToken(hs384), null, 'HS384 必须被拒绝');
});

check('issuer 被钉死:外部 issuer 的 token 被拒绝', () => {
    const foreign = jwtLib.sign(
        { sub: '1', aud: 'cl_x', iss: 'someone-else', scope: 'read' },
        process.env.JWT_SECRET
    );
    assert.strictEqual(jwtUtil.verifyOAuthAccessToken(foreign), null, '外部 issuer 必须被拒绝');
});

check('缺 aud 的普通 token 不被当作 OAuth token', () => {
    const plain = jwtLib.sign({ sub: '1', iss: OAUTH_ISSUER }, process.env.JWT_SECRET);
    assert.strictEqual(jwtUtil.verifyOAuthAccessToken(plain), null);
});

console.log(`\nJWT 自检结果: ${passed} 通过\n`);

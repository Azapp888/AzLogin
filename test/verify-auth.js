/**
 * JSON 认证链路修复自检(纯 node,不启服务)
 * 覆盖 AUDIT-REPORT.md §2.2 S1-2/S1-3/S1-4/S1-6/S1-7/S1-8
 *   1. detectImageExt:按 magic bytes 认图片,改名成 .png 的 HTML/纯文本被拒
 *   2. getRefreshAbsoluteExpiry:refresh 绝对上限从会话创建时刻算,不顺延
 *   3. hasUsablePasswordHash:password_hash 为 null/{} /非 bcrypt 时判定为不可用
 *   4. 源码层面:危险的 GET /api/auth/oauth/login 已移除、头像不再信 originalname
 * 运行: node test/verify-auth.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const { detectImageExt } = require('../utils/image-sniff');
const { hasUsablePasswordHash, NO_PASSWORD_MESSAGE, getRefreshAbsoluteExpiry, emailsMatch } = require('../utils/auth-guards');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

console.log('\n=== JSON 认证链路自检 ===\n');

// ---- 1. magic bytes ----
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946000101', 'hex');
const GIF = Buffer.from('GIF89a010000000000', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'latin1')]);

check('PNG/JPEG/GIF/WebP 头部能识别出扩展名', () => {
    assert.strictEqual(detectImageExt(PNG), '.png');
    assert.strictEqual(detectImageExt(JPEG), '.jpg');
    assert.strictEqual(detectImageExt(GIF), '.gif');
    assert.strictEqual(detectImageExt(WEBP), '.webp');
});

check('HTML / 纯文本 / 空内容一律拒绝(null)', () => {
    assert.strictEqual(detectImageExt(Buffer.from('<html><script>alert(1)</script></html>')), null);
    assert.strictEqual(detectImageExt(Buffer.from('not an image at all, just text')), null);
    assert.strictEqual(detectImageExt(Buffer.alloc(0)), null);
    assert.strictEqual(detectImageExt(Buffer.alloc(4096, 0xff)), null);
    assert.strictEqual(detectImageExt(null), null);
    assert.strictEqual(detectImageExt('89504e47'), null);
});

check('以 <script 开头、文件名伪装成 .png 的内容仍被拒(S1-2 同源 XSS 根因)', () => {
    const disguised = Buffer.from('<script>alert(document.cookie)</script>', 'utf8');
    assert.strictEqual(detectImageExt(disguised), null);
});

// ---- 2. refresh 绝对上限 ----
check('refresh 绝对上限 = 会话创建时刻 + 30 天,不随刷新顺延', () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const session = { created_at: createdAt.toISOString(), expires_at: '2026-01-08T00:00:00.000Z' };
    const expiry = getRefreshAbsoluteExpiry(session, 30);
    assert.strictEqual(expiry.toISOString(), '2026-01-31T00:00:00.000Z');

    // 同一会话无论算多少次结果都一样(旧实现是 now + 30d,每次刷新都顺延)
    const again = getRefreshAbsoluteExpiry(session, 30);
    assert.strictEqual(again.toISOString(), expiry.toISOString());
});

check('缺少 created_at 时回退 expires_at,再缺就退化为当前时间+30 天', () => {
    const fromExpires = getRefreshAbsoluteExpiry({ expires_at: '2026-01-02T00:00:00.000Z' }, 30);
    assert.strictEqual(fromExpires.toISOString(), '2026-02-01T00:00:00.000Z');

    const fallback = getRefreshAbsoluteExpiry({}, 30);
    const deltaDays = (fallback.getTime() - Date.now()) / (24 * 3600 * 1000);
    assert.ok(deltaDays > 29.9 && deltaDays <= 30.01, `预期约 30 天,实际 ${deltaDays}`);
});

check('轮换后 created_at 前移也不能把上限顺延(refresh_expires_at 钉住)', () => {
    // 第 1 轮:创建于 2026-01-01,绝对上限 = 2026-01-31
    const first = getRefreshAbsoluteExpiry({ created_at: '2026-01-01T00:00:00.000Z' }, 30);
    assert.strictEqual(first.toISOString(), '2026-01-31T00:00:00.000Z');

    // 第 2 轮:轮换新建会话(created_at = 2026-01-20),refresh_expires_at 沿用第 1 轮上限
    const rotated = getRefreshAbsoluteExpiry({
        created_at: '2026-01-20T00:00:00.000Z',
        refresh_expires_at: first.toISOString()
    }, 30);
    assert.strictEqual(rotated.toISOString(), '2026-01-31T00:00:00.000Z', '上限被轮换顺延了');

    // 第 N 轮依旧钉在 2026-01-31,不会无限续期
    const again = getRefreshAbsoluteExpiry({
        created_at: '2026-01-30T00:00:00.000Z',
        refresh_expires_at: rotated.toISOString()
    }, 30);
    assert.strictEqual(again.toISOString(), '2026-01-31T00:00:00.000Z');
});

// ---- 3. 密码哈希可用性 ----
check('password_hash 为 null/{}/空串/非 bcrypt 时判定不可用(S1-7)', () => {
    assert.strictEqual(hasUsablePasswordHash({ password_hash: null }), false);
    assert.strictEqual(hasUsablePasswordHash({ password_hash: {} }), false);
    assert.strictEqual(hasUsablePasswordHash({ password_hash: '' }), false);
    assert.strictEqual(hasUsablePasswordHash({ password_hash: 'plaintext' }), false);
    assert.strictEqual(hasUsablePasswordHash(null), false);
    assert.strictEqual(hasUsablePasswordHash({}), false);
});

check('正常 bcrypt 哈希判定可用,并给出明确提示文案', () => {
    assert.strictEqual(hasUsablePasswordHash({ password_hash: '$2a$12$abcdefghijklmnopqrstuv' }), true);
    assert.ok(/未设置密码/.test(NO_PASSWORD_MESSAGE), NO_PASSWORD_MESSAGE);
});

// ---- 3b. 邮箱一致性(login-with-code 不得落进别人的账号) ----
check('邮箱逐字一致才算同一账号;大小写/命名空间差异一律不一致', () => {
    assert.strictEqual(emailsMatch('a@b.com', 'a@b.com'), true);
    assert.strictEqual(emailsMatch('ab@gmail.com', 'a.b@gmail.com'), false);
    assert.strictEqual(emailsMatch('a+tag@b.com', 'a@b.com'), false);
    assert.strictEqual(emailsMatch('A@B.com', 'a@b.com'), false);
    assert.strictEqual(emailsMatch(null, 'a@b.com'), false);
    assert.strictEqual(emailsMatch('a@b.com', undefined), false);
});

// ---- 4. 源码层面确认关键改动 ----
const authSrc = fs.readFileSync(path.join(ROOT, 'routes-json', 'auth.js'), 'utf8');

check('危险的 GET /api/auth/oauth/login 端点已移除(免 client_secret 换取会话)', () => {
    assert.ok(!/router\.get\(\s*['"]\/oauth\/login['"]/.test(authSrc), '端点仍然存在');
});

check('头像上传不再用 originalname 决定扩展名', () => {
    assert.ok(!/path\.extname\(file\.originalname\)/.test(authSrc), '仍在用 originalname 取扩展名');
    assert.ok(/detectImageExt\(/.test(authSrc), '未使用 magic bytes 校验');
});

check('注册路径查邮箱唯一', () => {
    assert.ok(/User\.findByEmail\(normalizedEmail\)/.test(authSrc), '注册未做邮箱查重');
});

check('refresh 轮换 refresh token', () => {
    assert.ok(/const newRefreshToken = generateToken\(\)/.test(authSrc), 'refresh 未轮换 refresh token');
    assert.ok(/getRefreshAbsoluteExpiry\(session/.test(authSrc), 'refresh 未使用绝对上限');
});

check('login-with-code 命中多条/邮箱不一致都拒绝', () => {
    assert.ok(/findAllByEmail\(email\)/.test(authSrc), '未按邮箱取全部命中');
    assert.ok(/该邮箱关联多个账号/.test(authSrc), '多条命中未拒绝');
    assert.ok(/emailsMatch\(candidate\.email, email\)/.test(authSrc), '邮箱不一致未拒绝');
});

const mwSrc = fs.readFileSync(path.join(ROOT, 'middleware', 'auth-json.js'), 'utf8');
check('受保护端点在中间件层就查封禁状态', () => {
    assert.ok(/user\.status !== 1/.test(mwSrc), '中间件未校验 status');
    assert.ok(/User\.findById/.test(mwSrc), '中间件未回查用户');
});

console.log(`\n认证链路自检结果: ${passed} 通过\n`);

/**
 * JSON 认证链路修复自检(纯 node,不启服务)
 * 覆盖 AUDIT-REPORT.md §2.2 S1-2/S1-3/S1-4/S1-6/S1-7/S1-8
 *   1. detectImageExt:按 magic bytes 认图片,改名成 .png 的 HTML/纯文本被拒
 *   2. getRefreshAbsoluteExpiry:refresh 绝对上限从会话创建时刻算,不顺延
 *   3. hasUsablePasswordHash:password_hash 为 null/{} /非 bcrypt 时判定为不可用
 *   4. 源码层面:危险的 GET /api/auth/oauth/login 已移除、头像不再信 originalname
 *   5. Session.deleteExpired:非空过期集合不抛错,且只在 session 与 refresh 都过期时删除
 * 运行: node test/verify-auth.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// 必须在 require 模型之前设置:存储目录在模块加载时解析
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-verify-auth-'));

const { detectImageExt } = require('../utils/image-sniff');
const { hasUsablePasswordHash, NO_PASSWORD_MESSAGE, getRefreshAbsoluteExpiry, emailsMatch } = require('../utils/auth-guards');

let passed = 0;
function check(name, fn) {
    const result = fn();
    // 允许返回 Promise(需要跨进程/重载的用例是异步的)
    if (result && typeof result.then === 'function') {
        pending.push(result.then(() => {
            passed++;
            console.log(`  ✓ ${name}`);
        }));
        return;
    }
    passed++;
    console.log(`  ✓ ${name}`);
}
const pending = [];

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

// t2 收敛后会话鉴权只有一份判定(middleware/auth-factory.js),
// auth-json/auth/auth-sqlite 只是注入不同模型的薄适配器;两处一起检查,断言内容不变。
const mwSrc = fs.readFileSync(path.join(ROOT, 'middleware', 'auth-json.js'), 'utf8') +
    fs.readFileSync(path.join(ROOT, 'middleware', 'auth-factory.js'), 'utf8');
check('受保护端点在中间件层就查封禁状态', () => {
    assert.ok(/user\.status !== 1/.test(mwSrc), '中间件未校验 status');
    assert.ok(/User\.findById/.test(mwSrc), '中间件未回查用户');
});

// ---- 5. 过期清理:非空集合不抛错,且只在 session 与 refresh 都过期时删除 ----
const Session = require('../models-json/Session');
const { readData } = require('../models-json/db');
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const DAY = 86400000;
const seed = (token, sessionOffset, refreshOffset) => Session.create({
    userId: 1, sessionToken: token, refreshToken: `r_${token}`, site: 'verify',
    expiresAt: new Date(iso(sessionOffset)), refreshExpiresAt: new Date(iso(refreshOffset))
});

check('Session.deleteExpired 在非空过期集合上不抛错且语义正确', () => {
    seed('expired_both', -DAY, -DAY);          // session 与 refresh 都过期 → 删除
    seed('expired_session_only', -DAY, DAY);   // 仅 session 过期,refresh 仍有效 → 保留
    seed('alive', DAY, DAY);                   // 都有效 → 保留
    // 旧实现引用未定义的 nowTime:这一行会直接抛 ReferenceError
    Session.deleteExpired();
    const tokens = readData('sessions').map(s => s.session_token);
    assert.deepStrictEqual(tokens.filter(t => t === 'expired_both'), [], '两项都过期的会话未被清理');
    assert.ok(tokens.includes('expired_session_only'), 'refresh 仍有效的会话被误删');
    assert.ok(tokens.includes('alive'), '有效会话被误删');
});

// ---- 6. 原地修改必须落盘:子进程重载后状态仍然生效 ----
// mutate() 里 fn 常直接改字段(row.status = x)。若只比较对象引用,改动只留在缓存,
// 重启/另一进程就丢失。这里每个用例都在子进程里做修改,再由父进程(全新读取)断言磁盘结果。
const { execFileSync } = require('child_process');
const DATA_DIR = process.env.DATA_DIR;
const ON_DISK = 'const fs=require("fs"),p=require("path");const f=n=>JSON.parse(fs.readFileSync(p.join(process.env.DATA_DIR,n+".json"),"utf8"));';
function inChild(code) {
    // 子进程复用同一 DATA_DIR,但模块缓存是全新的(等价于服务重启)
    execFileSync(process.execPath, ['-e', code], { cwd: ROOT, env: { ...process.env, DATA_DIR, JWT_SECRET: 'f'.repeat(64) }, stdio: 'pipe' });
}
const disk = (name) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${name}.json`), 'utf8'));

check('Client.revoke / regenerateSecret 的原地修改在重载后生效', () => {
    const Client = require('../models-json/Client');
    const created = Client.create({ ownerId: 42, appName: 'reload', redirectUris: ['http://x/cb'], allowedScopes: ['read'] });
    const oldSecret = created.client_secret;
    // 子进程里吊销并重新生成 secret(都是对已有行的原地修改)
    inChild(`${ON_DISK}
        const Client=require('./models-json/Client');
        Client.revoke(${JSON.stringify(created.client_id)});
        const r=Client.regenerateSecret(${JSON.stringify(created.client_id)});
        console.log(r.client_secret);
    `);
    const row = disk('clients').find(c => c.client_id === created.client_id);
    assert.strictEqual(row.status, 'revoked', 'revoke 未落盘');
    assert.notStrictEqual(row.client_secret_hash, undefined);
    // 旧 secret 在重载后必须失效
    return require('../models-json/Client').validateSecret(created.client_id, oldSecret).then(ok => {
        assert.strictEqual(ok, false, '旧 client_secret 重载后仍可用');
    });
});

check('AuthorizationCode.consume 标记 used 落盘(另一进程重放仍失败)', () => {
    const AuthorizationCode = require('../models-json/AuthorizationCode');
    const record = AuthorizationCode.create({ clientId: 'cl_reload', userId: 7, redirectUri: 'http://x/cb', scope: 'read' });
    inChild(`${ON_DISK}
        const r=require('./models-json/AuthorizationCode').consume(${JSON.stringify(record.code)}, 'cl_reload', 'http://x/cb');
        if (!r.valid) throw new Error('首兑换应成功: ' + r.reason);
    `);
    // 父进程缓存里可能还是旧视图:清掉模块缓存,模拟另一个进程/重启
    for (const key of Object.keys(require.cache)) if (key.includes('models-json')) delete require.cache[key];
    const replay = require('../models-json/AuthorizationCode').consume(record.code, 'cl_reload', 'http://x/cb');
    assert.strictEqual(replay.valid, false, '授权码在另一进程里被二次兑换');
    assert.strictEqual(replay.reason, 'code_replayed');
});

check('EmailVerification.attempts 落盘(错误次数不会被重载清零)', () => {
    const EmailVerification = require('../models-json/EmailVerification');
    inChild(`${ON_DISK}
        const E=require('./models-json/EmailVerification');
        E.createOrUpdate('reload@test.local','123456',new Date(Date.now()+600000));
        E.verify('reload@test.local','000000');
        E.verify('reload@test.local','000000');
    `);
    const row = disk('email_verifications').find(v => v.email === 'reload@test.local');
    assert.strictEqual(row.attempts, 2, '尝试次数未落盘');
});

check('TokenRevocation 幂等延期落盘', () => {
    const TokenRevocation = require('../models-json/TokenRevocation');
    inChild(`${ON_DISK}
        const T=require('./models-json/TokenRevocation');
        T.revoke('jti_reload', 60);
        T.revoke('jti_reload', 3600); // 幂等:只延长时间
    `);
    const rows = disk('revoked_tokens').filter(r => r.jti === 'jti_reload');
    assert.strictEqual(rows.length, 1, '重复撤销产生多条记录');
    assert.ok(new Date(rows[0].expires_at) - Date.now() > 3000 * 1000, '过期时间未延长到更晚的值');
});

check('OAuthAuthorization.record 更新与 revoke 落盘', () => {
    inChild(`${ON_DISK}
        const A=require('./models-json/OAuthAuthorization'), C=require('./models-json/Client');
        C.create({ ownerId: 1, appName: 'rec', redirectUris: ['http://x/cb'], allowedScopes: ['read','read_email'] });
        const id=C.list(1)[0].client_id;
        A.record(9, id, 'read');
        A.record(9, id, 'read read_email'); // 更新已有记录
        A.revoke(9, id);
    `);
    assert.strictEqual(disk('oauth_authorizations').length, 0, 'revoke 未落盘');
});

// 等待异步用例(跨进程/重载)全部结束后再汇总
Promise.all(pending).then(() => {
    console.log(`\n认证链路自检结果: ${passed} 通过\n`);
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
}).catch((e) => {
    console.error('自检失败:', e);
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
    process.exitCode = 1;
});

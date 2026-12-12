/**
 * 管理员身份判定自检(纯 node,不启服务)
 * 覆盖 AUDIT-REPORT.md §2.2 S1-5:管理员只认 user.role === 'admin'
 * 运行: node test/verify-admin.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { isAdminUser } = require('../middleware/admin-auth');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

console.log('\n=== 管理员身份判定自检 ===\n');

// 关键夹具:让 ADMIN_ACCOUNTS 命中普通用户的账号名
process.env.ADMIN_ACCOUNTS = 'selfregistered,somelse@example.com';

check('role=admin 的用户是管理员', () => {
    assert.strictEqual(isAdminUser({ account: 'anyone', role: 'admin' }), true);
});

check('role=user 但账号命中 ADMIN_ACCOUNTS 环境变量的用户不是管理员(核心修复)', () => {
    assert.strictEqual(isAdminUser({ account: 'selfregistered', role: 'user' }), false);
    assert.strictEqual(isAdminUser({ account: 'Somelse@Example.com', role: 'user' }), false);
});

check('没有 role 字段的用户不是管理员(此前的 is_admin 猜测已移除)', () => {
    assert.strictEqual(isAdminUser({ account: 'selfregistered' }), false);
    assert.strictEqual(isAdminUser({ account: 'selfregistered', is_admin: true }), false);
    assert.strictEqual(isAdminUser({ account: 'selfregistered', role: '' }), false);
    assert.strictEqual(isAdminUser({ account: 'selfregistered', role: 'Admin' }), false);
});

check('空对象 / null 不是管理员', () => {
    assert.strictEqual(isAdminUser({}), false);
    assert.strictEqual(isAdminUser(null), false);
    assert.strictEqual(isAdminUser(undefined), false);
});

// ---- 源码层面 ----
const adminAuthSrc = fs.readFileSync(path.join(ROOT, 'middleware', 'admin-auth.js'), 'utf8');
const adminAuthCode = adminAuthSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')   // 去掉块注释
    .replace(/^\s*\/\/.*$/gm, '');      // 去掉行注释
check('admin-auth.js 不再读取 ADMIN_ACCOUNTS、不再猜 is_admin(注释外的代码)', () => {
    assert.ok(!/ADMIN_ACCOUNTS/.test(adminAuthCode), '代码仍引用 ADMIN_ACCOUNTS');
    assert.ok(!/is_admin/.test(adminAuthCode), '代码仍在猜 is_admin');
    assert.ok(/user\.role\s*===\s*'admin'/.test(adminAuthCode), '未按 role 判定');
});

const adminRoutesSrc = fs.readFileSync(path.join(ROOT, 'routes-json', 'admin.js'), 'utf8');
// 只切出某个路由自己的处理块(到下一个 router.xxx( 为止),避免"文件里别处有清理"就算过
function routeBlock(marker) {
    const at = adminRoutesSrc.indexOf(marker);
    assert.ok(at > -1, `未找到路由 ${marker}`);
    const next = adminRoutesSrc.indexOf('\nrouter.', at + marker.length);
    return adminRoutesSrc.slice(at, next === -1 ? adminRoutesSrc.length : next);
}

check('封禁(updateStatus)所在路由里紧跟删除该用户全部会话', () => {
    const block = routeBlock("router.put('/users/:id/status'");
    assert.ok(/User\.updateStatus\(user\.id, req\.body\.status\)/.test(block), '未找到封禁写入');
    const at = block.indexOf('User.updateStatus(user.id, req.body.status)');
    assert.ok(/Session\.deleteByUserId\(user\.id\)/.test(block.slice(at)), '封禁写入之后没有断会话');
});

check('重置密码 / 删用户 / 吊销全部会话 三条路径各自都清理会话', () => {
    const paths = [
        ["router.post('/users/:id/reset-password'", '重置密码'],
        ["router.delete('/users/:id'", '删除用户'],
        ["router.post('/users/:id/revoke-sessions'", '吊销全部会话']
    ];
    for (const [marker, label] of paths) {
        const block = routeBlock(marker);
        assert.ok(/Session\.delete(ByUserId|ById)\(/.test(block), `${label}路由内未清理会话`);
    }
});

// ---- 数据面:管理员记录必须是 role=admin 且 password_hash 为 null ----
const users = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'users.json'), 'utf8'));
const admins = users.filter(u => u.role === 'admin');
check('data/users.json 中管理员记录 role=admin 且 password_hash 已修复为 null', () => {
    assert.ok(admins.length >= 1, '没有任何 role=admin 的记录');
    for (const a of admins) {
        assert.strictEqual(a.password_hash, null, `${a.account} 的 password_hash 仍是 ${JSON.stringify(a.password_hash)}`);
    }
});

check('data/users.json 中不存在 password_hash 被污染成对象的记录', () => {
    const polluted = users.filter(u => u.password_hash !== null && typeof u.password_hash !== 'string');
    assert.deepStrictEqual(polluted.map(u => u.account), [], '仍有非字符串 password_hash');
});

console.log(`\n管理员自检结果: ${passed} 通过\n`);

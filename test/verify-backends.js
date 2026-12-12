/**
 * SQLite / MySQL 外围一致性自检(纯静态断言,不启服务)
 * 覆盖 AUDIT-REPORT.md §2.1 S0-5、§2.2 S1-15/S1-16/S1-24
 *   1. routes-sqlite/auth.js 的 hashPassword/verifyPassword 全部 await(认证绕过根因)
 *   2. SQLite 登录与中间件校验 status(封禁生效)
 *   3. package.json 声明 better-sqlite3 与 start:all
 *   4. database_schema.sql 含 birthday/gender(与 models/User.js 的 INSERT 对齐)
 *   5. migrations 幂等;config/database-sqlite.js 打开 foreign_keys 且依赖缺失时报清晰错误
 * 运行: node test/verify-backends.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let passed = 0;
function check(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

console.log('\n=== SQLite / MySQL 外围自检 ===\n');

const sqliteAuth = read('routes-sqlite/auth.js');
const sqliteMw = read('middleware/auth-sqlite.js');
const pkg = JSON.parse(read('package.json'));
const schema = read('database_schema.sql');
const migration = read('migrations/add_user_birthday_gender.sql');
const sqliteConfig = read('config/database-sqlite.js');

// ---- 1. await ----
const awaitedHash = (sqliteAuth.match(/await\s+hashPassword\s*\(/g) || []).length;
const awaitedVerify = (sqliteAuth.match(/await\s+verifyPassword\s*\(/g) || []).length;
check(`hashPassword/verifyPassword 调用全部 await(实际 hash=${awaitedHash} verify=${awaitedVerify})`, () => {
    assert.ok(awaitedHash + awaitedVerify >= 3, `await 次数不足 3(实际 ${awaitedHash + awaitedVerify})`);
    assert.strictEqual(awaitedVerify >= 1, true, 'verifyPassword 未 await → 任意密码可登录');
    // 不允许出现"裸调用"(不带 await)
    const bare = sqliteAuth.match(/(?<!await\s)(?<![\w.])hashPassword\s*\(|(?<!await\s)(?<![\w.])verifyPassword\s*\(/g) || [];
    const bareCalls = bare.filter(s => !s.includes('await'));
    assert.deepStrictEqual(bareCalls, [], `仍有未 await 的调用: ${bareCalls.join(', ')}`);
});

check('与 JSON/MySQL 版一致:register/login/login-with-code 都是 async 处理器', () => {
    for (const route of ['/register', '/login', '/login-with-code']) {
        const re = new RegExp(`router\\.post\\('${route.replace('.', '')}'[\\s\\S]*?\\]\\s*,\\s*async\\s*\\(req,\\s*res\\)`);
        assert.ok(re.test(sqliteAuth), `${route} 不是 async 处理器`);
    }
});

// ---- 2. status ----
// 两条登录路径都要查:只修 /login 的话,验证码登录仍是绕过封禁的后门
function handlerBody(source, routeStart, routeEnd) {
    const i = source.indexOf(routeStart);
    const j = source.indexOf(routeEnd);
    assert.ok(i !== -1 && j > i, `找不到处理块 ${routeStart}`);
    return source.slice(i, j);
}

check('SQLite 密码登录校验封禁状态', () => {
    const login = handlerBody(sqliteAuth, "router.post('/login',", "router.post('/send-code'");
    assert.ok(/user\.status\s*!==\s*1/.test(login), '/login 未校验 status');
});
check('SQLite 验证码登录校验封禁状态(老用户)', () => {
    const codeLogin = handlerBody(sqliteAuth, "router.post('/login-with-code',", "router.post('/logout'");
    assert.ok(/user\.status\s*!==\s*1/.test(codeLogin), '/login-with-code 未校验 status');
});
check('SQLite /refresh 校验封禁状态(被封禁用户不能续命)', () => {
    const refresh = handlerBody(sqliteAuth, "router.post('/refresh'", "router.get('/check'");
    assert.ok(/user\.status\s*!==\s*1/.test(refresh), '/refresh 未校验 status,封禁可被刷新绕过');
});
check('SQLite 认证中间件校验封禁状态', () => {
    assert.ok(/status\s*!==\s*1/.test(sqliteMw), '中间件未校验 status');
    assert.ok(/User\.findById/.test(sqliteMw), '中间件未回查用户');
});

// ---- 3. package.json ----
check('package.json 声明 better-sqlite3(optional) 与 start:all', () => {
    assert.ok(pkg.optionalDependencies && pkg.optionalDependencies['better-sqlite3'], '未声明 better-sqlite3');
    assert.strictEqual(pkg.scripts['start:all'], 'node start-all.js', 'start:all 脚本缺失');
});

// ---- 4. schema 对齐 ----
check('database_schema.sql 的 users 表含 birthday 与 gender', () => {
    const usersTable = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS `users`'), schema.indexOf('CREATE TABLE IF NOT EXISTS `sessions`'));
    assert.ok(/`birthday`/.test(usersTable), 'users 表缺 birthday');
    assert.ok(/`gender`/.test(usersTable), 'users 表缺 gender');
    assert.ok(/ENUM\('male','female','other'\)/.test(usersTable), 'gender 类型与模型不一致');
});

check('models/User.js 的 INSERT 列确实用到这两列(证明对齐是必要的)', () => {
    const mysqlUser = read('models/User.js');
    assert.ok(/birthday/.test(mysqlUser) && /gender/.test(mysqlUser), 'models/User.js 未使用这两列');
});

// ---- 5. migration + 连接配置 ----
check('migration 幂等(先查 information_schema,不裸 ADD COLUMN)', () => {
    assert.ok(/information_schema\.COLUMNS/.test(migration), '未查 information_schema');
    // 任何"行首直接写 ALTER TABLE"都是无条件执行 → 第二次跑报 1060 Duplicate column
    assert.ok(!/^\s*ALTER\s+TABLE/im.test(migration), '仍有无条件 ALTER TABLE(重复执行会失败)');
    assert.ok(/PREPARE/.test(migration), '未用动态 SQL 条件执行');
    assert.ok(/IF\s*\(/.test(migration), '未做条件判断');
});

check('config/database-sqlite.js 打开 foreign_keys 且缺依赖时报清晰错误', () => {
    assert.ok(/foreign_keys\s*=\s*ON/.test(sqliteConfig), '未启用外键约束');
    assert.ok(/try\s*{[\s\S]*better-sqlite3[\s\S]*}\s*catch/.test(sqliteConfig), 'require 未包 try/catch');
    assert.ok(/npm i better-sqlite3/.test(sqliteConfig), '错误信息未给出安装指引');
    assert.ok(/DB_PATH/.test(sqliteConfig), '未支持 DB_PATH');
    assert.ok(/DATA_DIR/.test(sqliteConfig), '未支持 DATA_DIR 兜底路径');
});

console.log(`\n外围一致性自检结果: ${passed} 通过\n`);

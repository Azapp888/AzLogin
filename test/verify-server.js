/**
 * 入口安全装配自检(纯静态断言,不启服务、不占端口)
 * 覆盖 AUDIT-REPORT.md §2.1 S0-2、§2.2 S1-1/S1-14/S1-18/S1-19
 * 运行: node test/verify-server.js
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

console.log('\n=== 入口安全装配自检 ===\n');

const serverJson = read('server-json.js');
const serverFrontend = read('server-frontend.js');
const serverMysql = read('server.js');
const serverSqlite = read('server-sqlite.js');
// 入口公共装配(安全头、进程兜底、监听)在 t2 收敛后集中在 middleware/app-core.js。
// 断言改为"入口文件 + 规范实现文件"一起看,要求与之前完全等价(不放过任何一项)。
const appCore = read('middleware/app-core.js');
const sqlEntry = read('middleware/sql-entry.js');
// 两个 SQL 入口共用的页面装配(唯一实现)
const sqlEntryAll = sqlEntry + '\n' + appCore;
const serverJsonAll = serverJson + '\n' + appCore;

// ---- server-json.js ----
check('server-json: CSP 不再整体关闭', () => {
    assert.ok(!/contentSecurityPolicy\s*:\s*false/.test(serverJsonAll), '仍把 CSP 设为 false');
    assert.ok(/contentSecurityPolicy\s*:\s*\{/.test(serverJsonAll), '未启用 CSP 指令对象');
});

check('server-json: script-src 为 none(注入脚本无法执行)', () => {
    assert.ok(/scriptSrc\s*:\s*\[\s*["']'none'["']\s*\]/.test(serverJsonAll), 'script-src 不是 none');
});

check('server-json: 含进程级 uncaughtException 与 unhandledRejection 兜底', () => {
    assert.ok(/process\.on\(\s*['"]uncaughtException['"]/.test(serverJsonAll), '缺少 uncaughtException');
    assert.ok(/process\.on\(\s*['"]unhandledRejection['"]/.test(serverJsonAll), '缺少 unhandledRejection');
});

check('server-json: EADDRINUSE 有明确提示', () => {
    assert.ok(/EADDRINUSE/.test(serverJsonAll), '缺少 EADDRINUSE 处理');
});

check('server-json: 挂载 GET /api 与 GET /api/openapi.yaml', () => {
    assert.ok(/app\.get\(\s*['"]\/api['"]/.test(serverJson), '缺少 GET /api');
    assert.ok(/app\.get\(\s*['"]\/api\/openapi\.yaml['"]/.test(serverJson), '缺少 GET /api/openapi.yaml');
});

check('server-json: 信任代理为"显式 false 才关闭,缺省 1"', () => {
    assert.ok(/TRUST_PROXY\s*!==\s*['"]false['"]/.test(serverJson), '未按"仅显式 false 才关闭"实现');
    // 旧实现缺省不信任代理;新实现必须在未设置时也按 1 处理
    assert.ok(/raw\s*===\s*undefined/.test(serverJson), '未处理 TRUST_PROXY 未设置(缺省 1)的分支');
    assert.ok(/app\.set\(\s*['"]trust proxy['"]\s*,\s*1\s*\)/.test(serverJson), '缺省值不是 1');
});

// ---- server-frontend.js ----
check('server-frontend: 不再用自身 peer IP 覆盖 X-Forwarded-For', () => {
    // 代理实现在 app-core.apiProxy(server-merged), 入口只调用它;两处一起断言
    const proxied = serverFrontend + '\n' + appCore;
    assert.ok(!/setHeader\(\s*['"]x-forwarded-for['"]\s*,\s*clientIp/.test(proxied), '仍在覆盖 XFF');
    assert.ok(/headers\[\s*['"]x-forwarded-for['"]\s*\]/.test(proxied), '未读取并透传上游 XFF');
});

check('server-frontend: 启用 helmet 且自身 trust proxy', () => {
    // helmet 与 CSP 装配在 app-core.securityHeaders(规范实现),入口负责 trust proxy
    assert.ok(/require\(\s*['"]helmet['"]\s*\)/.test(serverFrontend + appCore), '未引入 helmet');
    assert.ok(/app\.set\(\s*['"]trust proxy['"]\s*,\s*1\s*\)/.test(serverFrontend), '未设置 trust proxy');
});

// 抓出 /uploads 专属静态分支的完整代码块,在块内判 header
// (不整文件搜字符串:否则通用 static 或注释里出现一次字样就假通过)
// t2 收敛后该分支在 app-core.staticPages 中只有一份实现;条目文件只调用它,
// 因此对每个入口断言:要么自己写了该分支,要么委托给 staticPages(两者都要求实现存在且顺序正确)。
function uploadsBlock(src) {
    const m = src.match(/app\.use\(\s*['"]\/uploads['"][\s\S]*?\}\)\);/);
    return m ? m[0] : null;
}
const GENERAL_STATIC = /app\.use\(express\.static\(path\.join\(__dirname,\s*['"]public['"]\)\)\);/;
const coreUploadsBlock = uploadsBlock(appCore);

for (const [name, src] of [['server-frontend.js', serverFrontend], ['server.js', serverMysql + '\n' + sqlEntry], ['server-sqlite.js', serverSqlite + '\n' + sqlEntry]]) {
    const effective = uploadsBlock(src) || (/core\.staticPages\(app\);/.test(src) ? coreUploadsBlock : null);
    check(`${name}: /uploads 分支强制 attachment + nosniff`, () => {
        assert.ok(effective, `${name} 既没有 /uploads 专属静态分支,也没有委托 staticPages`);
        assert.ok(/Content-Disposition['"]\s*,\s*['"]attachment['"]/.test(effective), `${name} 的 /uploads 分支未设 Content-Disposition: attachment`);
        assert.ok(/X-Content-Type-Options['"]\s*,\s*['"]nosniff['"]/.test(effective), `${name} 的 /uploads 分支未设 X-Content-Type-Options: nosniff`);
    });

    check(`${name}: /uploads 分支排在通用 static 之前,且 public/*.html 仍可直取`, () => {
        // 委托形态下,顺序由 app-core.staticPages 内部保证(同一个函数体内先 uploads 后 static)
        const ownBlock = uploadsBlock(src);
        const general = src.match(GENERAL_STATIC);
        if (ownBlock && general) return assert.ok(src.indexOf(ownBlock) < src.indexOf(general[0]), `${name} 里 /uploads 排在通用 static 之后,头会被绕过`);
        assert.ok(/core\.staticPages\(app\);/.test(src), `${name} 缺少 uploads 分支或通用 static`);
        const uploadsAt = appCore.indexOf(coreUploadsBlock);
        const staticAt = appCore.indexOf('app.use(express.static(PUBLIC_DIR));');
        assert.ok(uploadsAt !== -1 && staticAt !== -1 && uploadsAt < staticAt, 'app-core 里 /uploads 排在通用 static 之后,头会被绕过');
    });
}

check('server-frontend: 代理失败返回 502 JSON(http-proxy-middleware v3 的 on.error)', () => {
    // 代理实现在 app-core.apiProxy(唯一实现),入口只传 BACKEND_URL
    const proxied = serverFrontend + '\n' + appCore;
    assert.ok(/on:\s*\{[\s\S]*?\berror\s*:/.test(proxied), '缺少 v3 的 on.error 钩子(旧 onError 在 v3 不生效)');
    assert.ok(!/onError\s*:/.test(proxied), '仍在用 v3 不支持的旧 onError 写法');
    assert.ok(/502/.test(proxied), '未返回 502');
});

check('server-frontend: CSP 放开内联事件属性(pageonclick 才不会被拦)', () => {
    assert.ok(/scriptSrcAttr\s*:\s*\[[^\]]*'unsafe-inline'/.test(serverFrontend + appCore), '未放开 script-src-attr,onclick 会被 CSP 拦掉');
});

check('server.js / server-sqlite.js: 同样放开内联事件属性(两入口也发 public/*.html)', () => {
    // CSP 只有一份实现(app-core.securityHeaders 的 page 模式),两入口经 sql-entry 调用它
    for (const [name, src] of [['server.js', serverMysql], ['server-sqlite.js', serverSqlite]]) {
        assert.ok(/startSqlEntry\(/.test(src), `${name} 未使用共享的页面入口装配`);
    }
    assert.ok(/securityHeaders\(app, 'page'\)/.test(sqlEntry), 'sql-entry 未使用页面 CSP');
    assert.ok(/scriptSrcAttr\s*:\s*\[[^\]]*'unsafe-inline'/.test(appCore), '页面 CSP 未放开 script-src-attr,admin.html 的 onclick 会被拦掉');
});

// ---- server.js ----
// CORS 白名单与 scheme 容错在 app-core(allowedOrigins + withScheme),入口调用它。
const corsSource = serverMysql + '\n' + appCore;
check('server.js: CORS 读 CORS_ORIGINS 并回退 SITE_*(补 scheme)', () => {
    assert.ok(/CORS_ORIGINS/.test(corsSource), '未读取 CORS_ORIGINS');
    assert.ok(/SITE_AZAPP_DOMAIN/.test(corsSource), '未回退 SITE_AZAPP_DOMAIN');
    assert.ok(/\^https\?:\\?\/\\?\//.test(corsSource), '未做 scheme 容错');
});

check('server.js: 补 helmet 与 apiLimiter', () => {
    assert.ok(/require\(\s*['"]helmet['"]\s*\)/.test(serverMysql + appCore), '未引入 helmet');
    assert.ok(/apiLimiter/.test(serverMysql + sqlEntryAll), '未挂载 apiLimiter');
});

// ---- server-sqlite.js ----
check('server-sqlite.js: 与 server.js 对齐(cors/helmet/限流/错误/404)', () => {
    assert.ok(/require\(\s*['"]cors['"]\s*\)/.test(serverSqlite + appCore), '未引入 cors');
    assert.ok(/require\(\s*['"]helmet['"]\s*\)/.test(serverSqlite + appCore), '未引入 helmet');
    assert.ok(/apiLimiter/.test(serverSqlite + sqlEntryAll), '未挂载 apiLimiter');
    assert.ok(/接口不存在/.test(serverSqlite + appCore), '缺少 404 JSON');
    assert.ok(/服务器内部错误/.test(serverSqlite + appCore), '缺少统一错误中间件');
});

check('server-sqlite.js: SITE_* 回退同样补 scheme', () => {
    assert.ok(/function withScheme/.test(appCore), '缺少 withScheme 容错');
    assert.ok(/withScheme\(\s*process\.env\.SITE_AZAPP_DOMAIN/.test(appCore), 'SITE_AZAPP_DOMAIN 未走 withScheme');
});

console.log(`\n入口装配自检结果: ${passed} 通过\n`);

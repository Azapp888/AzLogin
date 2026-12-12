/**
 * 黑盒回归测试(纯 node + assert,无框架)
 *
 * 覆盖 AUDIT-REPORT.md「立即项 + 短期项」的 13 条认证缺陷:
 *   a. 旧占位密钥伪造的 token 打 /api/oauth/userinfo → 401(且密钥缺失/过短时拒绝启动)
 *   b. 合法 session cookie 打 /api/auth/profile → 200
 *   c. /api/oauth/authorize 反射 XSS → 响应体无原始 <script> 且带 CSP 头
 *   d. 授权请求 scope="read admin"(客户端只有 read)→ 授权码/令牌 scope 只有 read
 *   e. 非属主 POST /api/clients/<他人client>/regenerate → 404(属主 200)
 *   f. 头像上传文件头校验:改名 .html 的 HTML → 400,真 PNG → 200 且落盘 .png
 *   g. /api/auth/refresh 后旧 refresh_token 再用 → 401(轮换生效)
 *   h. 被封禁(status=0)用户的 session 打受保护端点 → 401「账号已被禁用」
 *   i. role!=admin 的登录用户打 /api/admin/stats → 403(真 admin 200)
 *   j. access_token 撤销后再打 userinfo → 401
 *   k. 跨用户撤销:N-1,A 撤销 B 的 token → 403,且 B 的 token 未被误伤
 *   l. 封禁后 bearer:N-2,status 置 0 后已签发的 access_token 打 userinfo → 401
 *   m. 撤销幂等:同一 jti 连撤两次都不 500,且撤销后 token 不可用
 *
 * 隔离方式:mkdtempSync 建临时 DATA_DIR + 动态空闲端口 + 32+ 随机 JWT_SECRET,不碰项目 data/。
 * 运行: node test/regression.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'azapp-regression-'));
const JWT_SECRET = require('crypto').randomBytes(32).toString('hex');
const CLIENT_SECRET = 'cs_regression_' + require('crypto').randomBytes(8).toString('hex');

// ===== 种子数据 =====
const USER = { id: 1000000, account: 'reguser', email: 'reguser@test.local', password: 'Pass1234' };
const BANNED = { id: 1000001, account: 'regbanned', email: 'regbanned@test.local' };
const ADMIN = { id: 1000002, account: 'regadmin', email: 'regadmin@test.local', password: 'Admin1234' };
// 第二个正常用户:专门给 k(跨用户撤销)和 l(封禁后 bearer)当靶子,
// 不与 USER 共用会话/token,避免和 d/j 的断言互相污染。
const BOB = { id: 1000003, account: 'regbob', email: 'regbob@test.local' };
const OTHER_OWNER_ID = ADMIN.id;

const SESSION_MAIN = 'sess_main_' + require('crypto').randomBytes(12).toString('hex');
const REFRESH_MAIN = 'ref_main_' + require('crypto').randomBytes(12).toString('hex');
const SESSION_ROTATE = 'sess_rot_' + require('crypto').randomBytes(12).toString('hex');
const REFRESH_ROTATE = 'ref_rot_' + require('crypto').randomBytes(12).toString('hex');
const SESSION_BANNED = 'sess_ban_' + require('crypto').randomBytes(12).toString('hex');
const SESSION_ADMIN = 'sess_adm_' + require('crypto').randomBytes(12).toString('hex');
const SESSION_BOB = 'sess_bob_' + require('crypto').randomBytes(12).toString('hex');

// 头像正对照会真的落盘到 public/uploads/avatars(路由的 AVATAR_DIR 不跟 DATA_DIR),
// 这里记下自己创建的绝对路径,结束时逐个删除,绝不碰目录。
const createdAvatarFiles = [];
const AVATAR_DIR = path.join(ROOT, 'public', 'uploads', 'avatars');
// 目录开工前的快照:即使某条断言中途失败、来不及登记路径,也能在 finally 里按"新增文件"清理干净。
const avatarsBefore = new Set(fs.existsSync(AVATAR_DIR) ? fs.readdirSync(AVATAR_DIR) : []);

const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
);

const CLIENT_MINE = 'cl_regmine';
const CLIENT_OTHER = 'cl_regother';
const REDIRECT_URI = 'http://localhost:9999/cb';

function iso(daysFromNow) {
    return new Date(Date.now() + daysFromNow * 24 * 3600 * 1000).toISOString();
}

function seed() {
    const nowIso = new Date().toISOString();
    const user = (id, account, email, passwordHash, extra = {}) => ({
        id, account, email, phone: null, password_hash: passwordHash,
        nickname: account, avatar_url: null, status: 1,
        failed_login_count: 0, locked_until: null,
        created_at: nowIso, updated_at: nowIso, ...extra
    });

    fs.writeFileSync(path.join(DATA_DIR, 'users.json'), JSON.stringify([
        user(USER.id, USER.account, USER.email, bcrypt.hashSync(USER.password, 10)),
        user(BANNED.id, BANNED.account, BANNED.email, bcrypt.hashSync('Pass1234', 10), { status: 0 }),
        user(ADMIN.id, ADMIN.account, ADMIN.email, bcrypt.hashSync(ADMIN.password, 10), { role: 'admin' }),
        user(BOB.id, BOB.account, BOB.email, bcrypt.hashSync('Pass1234', 10))
    ], null, 2), 'utf8');

    const session = (id, userId, sessionToken, refreshToken, refreshDays) => ({
        id, user_id: userId, session_token: sessionToken,
        refresh_token: refreshToken || null,
        device_info: 'regression', ip_address: '127.0.0.1', site: 'test',
        expires_at: iso(7), refresh_expires_at: iso(refreshDays || 30),
        revoked: false, created_at: nowIso, updated_at: nowIso
    });

    fs.writeFileSync(path.join(DATA_DIR, 'sessions.json'), JSON.stringify([
        session(1, USER.id, SESSION_MAIN, REFRESH_MAIN, 30),
        session(2, USER.id, SESSION_ROTATE, REFRESH_ROTATE, 30),
        session(3, BANNED.id, SESSION_BANNED, null, 30),
        session(4, ADMIN.id, SESSION_ADMIN, null, 30),
        session(5, BOB.id, SESSION_BOB, null, 30)
    ], null, 2), 'utf8');

    const client = (id, clientId, ownerId, appName, secret) => ({
        id, client_id: clientId,
        client_secret_hash: bcrypt.hashSync(secret, 10),
        owner_id: ownerId, app_name: appName, description: null,
        redirect_uris: [REDIRECT_URI], logo_url: null,
        allowed_scopes: ['read'],          // 关键夹具:只允许 read
        status: 'active', created_at: nowIso, updated_at: nowIso
    });

    fs.writeFileSync(path.join(DATA_DIR, 'clients.json'), JSON.stringify([
        client(1, CLIENT_MINE, USER.id, '回归测试应用', CLIENT_SECRET),
        client(2, CLIENT_OTHER, OTHER_OWNER_ID, '别人的应用', 'cs_other_secret')
    ], null, 2), 'utf8');

    for (const f of ['authorization_codes', 'oauth_authorizations', 'user_logs', 'revoked_tokens', 'email_verifications']) {
        fs.writeFileSync(path.join(DATA_DIR, `${f}.json`), '[]', 'utf8');
    }
}

// ===== 断言与失败汇总 =====
const results = [];
let serverLog = '';

function fail(msg, detail) {
    const e = new Error(msg);
    e.detail = detail;
    throw e;
}

async function step(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ✓ ${name}`);
    } catch (e) {
        results.push({ name, ok: false, err: e.message, detail: e.detail });
        console.error(`  ✗ ${name}`);
        console.error(`      ${e.message}`);
        if (e.detail) console.error(`      ${String(e.detail).split('\n').join('\n      ')}`);
    }
}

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

function bodySummary(res) {
    const text = res.text.length > 400 ? res.text.slice(0, 400) + '…' : res.text;
    return `HTTP ${res.status}\n${res.reqLine}\n响应: ${text}`;
}

/**
 * 构造 multipart 单文件上传体(用于头像正/反向断言)
 */
function multipart(fieldName, fileBuffer, filename, contentType) {
    const boundary = '----regboundary' + Math.random().toString(36).slice(2);
    const raw = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`, 'utf8'),
        fileBuffer,
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
    ]);
    return { raw, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function http(base, method, urlPath, { body, headers = {}, raw, cookie } = {}) {
    const hdrs = { ...headers };
    if (cookie) hdrs.Cookie = cookie;
    let payload;
    if (raw !== undefined) {
        payload = raw;
    } else if (body !== undefined) {
        hdrs['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, { method, headers: hdrs, body: payload, redirect: 'manual' });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
    return { status: res.status, headers: res.headers, text, json, reqLine: `${method} ${urlPath}` };
}

function setCookies(res) {
    const out = {};
    for (const sc of res.headers.getSetCookie?.() || []) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) out[m[1]] = m[2];
    }
    return out;
}

/**
 * 走一遍完整授权码流程,拿到指定用户的 OAuth access_token。
 * k/l/m 各自要一份"干净"的 token,不能借用 d/j 里那份(它会被 j 撤销)。
 */
async function issueAccessToken(base, cookie, clientId, clientSecret) {
    const authRes = await http(base, 'POST', '/api/oauth/authorize', {
        cookie,
        body: { client_id: clientId, redirect_uri: REDIRECT_URI, scope: 'read', state: 'mint', approved: 'true' }
    });
    if (authRes.status !== 302) fail(`授权未重定向(${authRes.status}),拿不到 code`, bodySummary(authRes));
    const m = (authRes.headers.get('location') || '').match(/[?&]code=([^&]+)/);
    if (!m) fail('重定向里没有 code', bodySummary(authRes));

    const tokenRes = await http(base, 'POST', '/api/oauth/token', {
        body: {
            grant_type: 'authorization_code', code: decodeURIComponent(m[1]),
            redirect_uri: REDIRECT_URI, client_id: clientId, client_secret: clientSecret
        }
    });
    if (tokenRes.status !== 200 || !tokenRes.json?.access_token) {
        fail(`token 交换失败(${tokenRes.status})`, bodySummary(tokenRes));
    }
    return tokenRes.json.access_token;
}

/**
 * 直接改临时 DATA_DIR 的 users.json 来翻转账号状态(JSON 存储每次请求现读,立即生效)。
 * 用 临时文件 + rename,避免服务端读到写了一半的文件。
 */
function setUserStatus(userId, status) {
    const file = path.join(DATA_DIR, 'users.json');
    const users = JSON.parse(fs.readFileSync(file, 'utf8'));
    const target = users.find(u => u.id === userId);
    if (!target) throw new Error(`临时数据里找不到用户 ${userId}`);
    target.status = status;
    target.updated_at = new Date().toISOString();
    fs.writeFileSync(file + '.tmp', JSON.stringify(users, null, 2), 'utf8');
    fs.renameSync(file + '.tmp', file);
}

/**
 * 在"没有 .env 的目录"里加载 utils/jwt.js,检查密钥 fail-fast。
 * cwd 必须是空目录,否则 dotenv 会从 .env 补上 JWT_SECRET,把 fail-fast 掩盖掉。
 */
function probeJwtModule(secretValue) {
    const env = { ...process.env };
    if (secretValue === undefined) delete env.JWT_SECRET;
    else env.JWT_SECRET = secretValue;
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'utils', 'jwt.js'))})`], {
        cwd: DATA_DIR,
        env,
        encoding: 'utf8',
        timeout: 15000
    });
    return { code: r.status, output: ((r.stdout || '') + (r.stderr || '')).trim() };
}

(async () => {
    console.log('\n=== 认证缺陷黑盒回归(13 条) ===\n');
    seed();

    const PORT = await freePort();
    const BASE = `http://127.0.0.1:${PORT}`;

    const child = spawn(process.execPath, ['server-json.js'], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(PORT),
            DATA_DIR,
            JWT_SECRET,
            NODE_ENV: 'test',
            TRUST_PROXY: 'false',
            CORS_ORIGINS: '',
            // 关键夹具:把普通用户的账号名放进 ADMIN_ACCOUNTS。
            // 旧实现会因此把它当管理员(账号名即管理员,S1-5);新实现只认 role。
            ADMIN_ACCOUNTS: USER.account
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', d => { serverLog += d.toString(); });
    child.stderr.on('data', d => { serverLog += d.toString(); });

    let exitCode = 0;
    try {
        // ---- 就绪等待(15s 超时) ----
        const deadline = Date.now() + 15000;
        let ready = false;
        while (Date.now() < deadline) {
            try {
                const r = await fetch(BASE + '/api/health');
                if (r.ok) { ready = true; break; }
            } catch { /* 还没起来 */ }
            await new Promise(r => setTimeout(r, 200));
        }
        if (!ready) {
            fail('服务未能在 15s 内就绪', serverLog.slice(-2000));
        }

        const USER_COOKIE = `session_token=${SESSION_MAIN}`;
        const ADMIN_COOKIE = `session_token=${SESSION_ADMIN}`;
        let bobTokenForBan = null;   // k 产出、l 消费

        // ---- a. 旧占位密钥伪造 token ----
        await step('a. 旧占位密钥伪造 token → 401,且密钥缺失/过短时拒绝启动(fail-fast)', async () => {
            const forged = jwt.sign(
                { sub: String(USER.id), aud: CLIENT_MINE, scope: 'read admin', iss: 'azapp-auth', jti: 'forged' },
                'your-secret-key-change-in-production',
                { expiresIn: '1h' }
            );
            const res = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${forged}` } });
            if (res.status !== 401) fail(`预期 401,实际 ${res.status}`, bodySummary(res));

            // 真根因是"没有密钥就拒绝启动",而不是"配错密钥还能跑"。
            // 只断言 401 的话,旧的公开占位密钥回退也能过(那里服务用 env 密钥照样 401)。
            const noSecret = probeJwtModule(undefined);
            if (noSecret.code === 0) fail('JWT_SECRET 缺失时 utils/jwt 仍加载成功(缺 fail-fast)', noSecret.output);
            const shortSecret = probeJwtModule('short-secret');
            if (shortSecret.code === 0) fail('JWT_SECRET 过短时 utils/jwt 仍加载成功(缺 fail-fast)', shortSecret.output);
            const okSecret = probeJwtModule(JWT_SECRET);
            if (okSecret.code !== 0) fail(`合法 JWT_SECRET 反而加载失败(probe 自身不可信): ${okSecret.output}`);
        });

        // ---- b. 合法会话 ----
        await step('b. 合法 session cookie 打 /api/auth/profile → 200', async () => {
            const res = await http(BASE, 'GET', '/api/auth/profile', { cookie: USER_COOKIE });
            if (res.status !== 200) fail(`预期 200,实际 ${res.status}`, bodySummary(res));
            if (!res.json || res.json.data.user.account !== USER.account) fail('返回的用户不正确', bodySummary(res));
        });

        // ---- c. 反射 XSS + CSP ----
        await step('c. authorize?client_id=<script> → 响应体无原始 <script> 且带 CSP 头', async () => {
            const xss = '<script>alert(1)</script>';
            const q = `?response_type=code&client_id=${encodeURIComponent(xss)}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
            const res = await http(BASE, 'GET', '/api/oauth/authorize' + q, { cookie: USER_COOKIE });
            const csp = res.headers.get('content-security-policy');
            if (!csp) fail('缺少 Content-Security-Policy 响应头', bodySummary(res));
            if (!/script-src\s+'none'/.test(csp)) fail(`CSP 未禁用脚本: ${csp}`, bodySummary(res));
            if (/<script/i.test(res.text)) fail('响应体出现原始 <script>', bodySummary(res));
            // 正对照:payload 必须"转义后仍在"页面上,否则上面的断言可能只是因为
            // 参数被整段丢弃(假绿)。双重转义后形如 &amp;lt;script&amp;gt;。
            const escaped = /&amp;lt;script|&lt;script/i.test(res.text);
            if (!escaped) fail('响应体里连转义后的 <script> 都没有(参数可能被丢弃,断言失去判别力)', bodySummary(res));
            if (res.status !== 404) fail(`预期 404(应用不存在),实际 ${res.status}`, bodySummary(res));
        });

        // ---- d. scope 提权 ----
        let accessToken = null;
        await step('d. 请求 scope="read admin"(客户端只有 read)→ 授权码/令牌 scope 只有 read', async () => {
            const authRes = await http(BASE, 'POST', '/api/oauth/authorize', {
                cookie: USER_COOKIE,
                body: { client_id: CLIENT_MINE, redirect_uri: REDIRECT_URI, scope: 'read admin', state: 'reg', approved: 'true' }
            });
            if (authRes.status !== 302) fail(`预期 302,实际 ${authRes.status}`, bodySummary(authRes));
            const loc = authRes.headers.get('location') || '';
            const m = loc.match(/[?&]code=([^&]+)/);
            if (!m) fail('重定向里没有 code', bodySummary(authRes));
            const code = decodeURIComponent(m[1]);

            const tokenRes = await http(BASE, 'POST', '/api/oauth/token', {
                body: {
                    grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI,
                    client_id: CLIENT_MINE, client_secret: CLIENT_SECRET
                }
            });
            if (tokenRes.status !== 200) fail(`token 交换失败 ${tokenRes.status}`, bodySummary(tokenRes));
            if (tokenRes.json.scope !== 'read') fail(`授予的 scope 应为 read,实际 "${tokenRes.json.scope}"`, bodySummary(tokenRes));
            accessToken = tokenRes.json.access_token;

            const payload = jwt.decode(accessToken);
            if (payload.scope !== 'read') fail(`JWT 内 scope 应为 read,实际 "${payload.scope}"`);
            if (/admin/.test(payload.scope || '')) fail('JWT 里出现了 admin scope');
        });

        // ---- e. 客户端归属 ----
        await step('e. 非属主 POST /api/clients/<他人 client>/regenerate → 404(属主 200)', async () => {
            const res = await http(BASE, 'POST', `/api/clients/${CLIENT_OTHER}/regenerate`, { cookie: USER_COOKIE });
            if (res.status !== 404) fail(`非属主预期 404,实际 ${res.status}`, bodySummary(res));

            // 正对照:同一个 client 换属主(admin)操作必须成功。
            // 否则"非属主 404"可能只是该接口对所有人 404(假绿)。
            const own = await http(BASE, 'POST', `/api/clients/${CLIENT_OTHER}/regenerate`, { cookie: ADMIN_COOKIE });
            if (own.status !== 200) fail(`属主(admin)预期 200,实际 ${own.status}`, bodySummary(own));
            if (!own.json?.data?.client_secret) fail('属主操作未返回新的 client_secret', bodySummary(own));
        });

        // ---- f. 头像上传 magic bytes ----
        await step('f. 头像:改名 .html 的 HTML→400,真 PNG→200(扩展名由文件头决定)', async () => {
            // 反向:Content-Type 撒谎成 image/png、文件名 .html、内容是 HTML → 必须 400
            const bad = multipart('avatar', Buffer.from('<script>alert(document.cookie)</script>', 'utf8'), 'x.html', 'image/png');
            const badRes = await http(BASE, 'POST', '/api/auth/avatar', {
                cookie: USER_COOKIE,
                raw: bad.raw,
                headers: { 'Content-Type': bad.contentType, 'Content-Length': String(bad.raw.length) }
            });
            if (badRes.status !== 400) fail(`伪造图片预期 400,实际 ${badRes.status}`, bodySummary(badRes));

            // 正对照:同一路径下真 PNG(文件名仍叫 x.html)必须 200,
            // 且落盘扩展名由文件头判定为 .png —— 证明 400 来自内容嗅探,不是"一律拒绝"。
            const good = multipart('avatar', PNG_1X1, 'x.html', 'image/png');
            const goodRes = await http(BASE, 'POST', '/api/auth/avatar', {
                cookie: USER_COOKIE,
                raw: good.raw,
                headers: { 'Content-Type': good.contentType, 'Content-Length': String(good.raw.length) }
            });
            if (goodRes.status !== 200) fail(`真 PNG 预期 200,实际 ${goodRes.status}`, bodySummary(goodRes));
            const avatarUrl = goodRes.json?.data?.avatarUrl || '';
            if (!avatarUrl.endsWith('.png')) fail(`落盘扩展名应由文件头判定为 .png,实际 "${avatarUrl}"`, bodySummary(goodRes));
            if (!avatarUrl.startsWith('/uploads/avatars/avatar_')) fail(`落盘文件名不是 avatar_<uid>_<rand>.png: ${avatarUrl}`);

            // 记录自己创建的文件,供 finally 精确清理
            const abs = path.join(ROOT, 'public', avatarUrl);
            if (fs.existsSync(abs)) createdAvatarFiles.push(abs);
            else fail(`上传返回成功但磁盘上没有文件: ${abs}`);
        });

        // ---- h. 封禁立即生效(先于 g/j 执行,互不影响) ----
        await step('h. 被封禁(status=0)用户的 session 打受保护端点 → 401 且明确"已禁用"', async () => {
            const res = await http(BASE, 'GET', '/api/auth/profile', { cookie: `session_token=${SESSION_BANNED}` });
            if (res.status !== 401) fail(`预期 401,实际 ${res.status}`, bodySummary(res));
            // 必须是封禁专用分支(账号已被禁用),而不是"会话不存在"之类的通用 401
            if (!/禁用/.test(res.json?.message || '')) fail(`401 原因不是封禁分支: ${res.json?.message}`, bodySummary(res));
        });

        // ---- i. 非管理员访问后台 ----
        await step('i. role!=admin 的登录用户打 /api/admin/stats → 403(真 admin 则 200)', async () => {
            const res = await http(BASE, 'GET', '/api/admin/stats', { cookie: USER_COOKIE });
            if (res.status !== 403) fail(`普通用户预期 403,实际 ${res.status}`, bodySummary(res));

            // 正对照:role=admin 的账号必须能进。
            // 没有这一条,"用户 403"无法区分"按 role 判定"与"后台对所有账号都 403"(假绿)。
            const ok = await http(BASE, 'GET', '/api/admin/stats', { cookie: ADMIN_COOKIE });
            if (ok.status !== 200) fail(`管理员预期 200,实际 ${ok.status}`, bodySummary(ok));
            if (!ok.json?.success) fail('管理员响应 success 不为 true', bodySummary(ok));
        });

        // ---- j. 真撤销 ----
        await step('j. access_token 撤销后再打 userinfo → 401', async () => {
            if (!accessToken) fail('前置依赖失败:没有拿到 access_token(d 未通过)');
            const before = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${accessToken}` } });
            if (before.status !== 200) fail(`撤销前应可用,实际 ${before.status}`, bodySummary(before));

            const rev = await http(BASE, 'POST', '/api/oauth/revoke', {
                cookie: USER_COOKIE,
                body: { token: accessToken }
            });
            if (rev.status !== 200) fail(`撤销请求失败 ${rev.status}`, bodySummary(rev));
            if (!rev.json || rev.json.revoked !== true) fail('撤销响应未确认 revoked', bodySummary(rev));

            const after = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${accessToken}` } });
            if (after.status !== 401) fail(`撤销后仍可访问(${after.status})`, bodySummary(after));
        });

        // ---- g. refresh 轮换(放最后:会销毁被轮换的会话) ----
        await step('g. POST /api/auth/refresh 后旧 refresh_token 再用 → 401(轮换生效)', async () => {
            const first = await http(BASE, 'POST', '/api/auth/refresh', { cookie: `refresh_token=${REFRESH_ROTATE}` });
            if (first.status !== 200) fail(`首次刷新应成功,实际 ${first.status}`, bodySummary(first));
            const newCookies = setCookies(first);
            if (!newCookies.refresh_token) fail('响应未下发新的 refresh_token', bodySummary(first));
            if (newCookies.refresh_token === REFRESH_ROTATE) fail('refresh_token 未轮换(仍是旧值)');
            if (!first.json?.data?.refreshToken) fail('响应体未返回新 refreshToken');

            const reuse = await http(BASE, 'POST', '/api/auth/refresh', { cookie: `refresh_token=${REFRESH_ROTATE}` });
            if (reuse.status !== 401) fail(`旧 refresh_token 仍可用(${reuse.status})→ 未轮换`, bodySummary(reuse));
        });

        // ---- k. 跨用户撤销(补漏 N-1) ----
        await step('k. A 的会话撤销 B 的 access_token → 403,且 B 的 token 未被误伤(仍 200)', async () => {
            const BOB_COOKIE = `session_token=${SESSION_BOB}`;
            const bobToken = await issueAccessToken(BASE, BOB_COOKIE, CLIENT_MINE, CLIENT_SECRET);

            // 反向:A 撤销 B 的 token 必须被拒
            const cross = await http(BASE, 'POST', '/api/oauth/revoke', {
                cookie: USER_COOKIE, body: { token: bobToken }
            });
            if (cross.status !== 403) fail(`跨用户撤销预期 403,实际 ${cross.status}`, bodySummary(cross));

            // 正对照:B 的 token 没有被误撤 —— 否则 403 只是"撤销了但报错",比不修更糟
            const bobInfo = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${bobToken}` } });
            if (bobInfo.status !== 200) fail(`B 的 token 被误伤(${bobInfo.status}),应仍可用`, bodySummary(bobInfo));
            if (bobInfo.json?.account !== BOB.account) fail(`userinfo 返回的不是 B: ${bobInfo.json?.account}`, bodySummary(bobInfo));

            // 正对照:A 撤销自己的 token 必须成功 —— 证明 403 不是"对所有人 403"
            const mine = await issueAccessToken(BASE, USER_COOKIE, CLIENT_MINE, CLIENT_SECRET);
            const self = await http(BASE, 'POST', '/api/oauth/revoke', { cookie: USER_COOKIE, body: { token: mine } });
            if (self.status !== 200 || self.json?.revoked !== true) fail(`撤销自己的 token 应 200+revoked,实际 ${self.status}`, bodySummary(self));

            // 留着给 l 用(此时仍是有效的、未撤销的 token)
            bobTokenForBan = bobToken;
        });

        // ---- l. 封禁后已签发的 access_token 立即失效(补漏 N-2) ----
        await step('l. 账号 status 置 0 后,已签发的 access_token 打 userinfo → 401', async () => {
            if (!bobTokenForBan) fail('前置依赖失败:k 未拿到 B 的 token');
            // 先确认封禁前这张 token 是好的,否则后面的 401 可能是别的原因
            const before = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${bobTokenForBan}` } });
            if (before.status !== 200) fail(`封禁前 token 应可用,实际 ${before.status}`, bodySummary(before));

            setUserStatus(BOB.id, 0);
            const after = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${bobTokenForBan}` } });
            if (after.status !== 401) fail(`封禁后仍可访问(${after.status}),token 未随封禁失效`, bodySummary(after));
            // 封禁响应不得泄露账号信息
            if (after.json?.account) fail(`封禁响应里泄露了 account: ${after.json.account}`, bodySummary(after));

            setUserStatus(BOB.id, 1); // 复原种子,避免影响后续/重跑
        });

        // ---- m. 撤销幂等(同一 jti 连撤两次) ----
        await step('m. 同一 jti 连续撤销两次 → 都不 500,且第二次仍稳定返回', async () => {
            const token = await issueAccessToken(BASE, USER_COOKIE, CLIENT_MINE, CLIENT_SECRET);
            const first = await http(BASE, 'POST', '/api/oauth/revoke', { cookie: USER_COOKIE, body: { token } });
            if (first.status !== 200 || first.json?.revoked !== true) fail(`第一次撤销应 200+revoked,实际 ${first.status}`, bodySummary(first));

            const second = await http(BASE, 'POST', '/api/oauth/revoke', { cookie: USER_COOKIE, body: { token } });
            if (second.status >= 500) fail(`重复撤销抛 5xx(${second.status})`, bodySummary(second));
            if (![200, 400].includes(second.status)) fail(`重复撤销返回了非预期状态 ${second.status}`, bodySummary(second));
            if (!second.json) fail('重复撤销的响应不是 JSON(路由可能抛异常)', bodySummary(second));

            // 两次都必须真的生效:撤销后 token 一律不可用
            const after = await http(BASE, 'GET', '/api/oauth/userinfo', { headers: { Authorization: `Bearer ${token}` } });
            if (after.status !== 401) fail(`撤销后 token 仍可访问(${after.status})`, bodySummary(after));
        });
    } catch (e) {
        // 启动/就绪类致命错误
        results.push({ name: '致命错误', ok: false, err: e.message, detail: e.detail });
        console.error(`\n致命错误: ${e.message}`);
        if (e.detail) console.error(String(e.detail));
    } finally {
        child.kill();
        await new Promise(r => setTimeout(r, 200));
        try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
        // 头像正对照落在 public/uploads/avatars(路由不跟 DATA_DIR),只删本次创建的文件
        for (const p of createdAvatarFiles) {
            try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* 忽略清理失败 */ }
        }
        // 兜底:断言中途失败时上面的登记可能没跑到,按"开工后新增 + 符合本路由命名"再扫一遍。
        // 只匹配 avatar_<数字>_<16位hex>.<ext>,生产里人工上传的文件不会被误删。
        try {
            for (const name of fs.readdirSync(AVATAR_DIR)) {
                if (avatarsBefore.has(name)) continue;
                if (!/^avatar_\d+_[0-9a-f]{16}\./.test(name)) continue;
                fs.unlinkSync(path.join(AVATAR_DIR, name));
            }
        } catch { /* 目录不存在等,忽略 */ }
    }

    const passed = results.filter(r => r.ok).length;
    const failed = results.filter(r => !r.ok);

    console.log('\n========================================');
    console.log(`黑盒回归结果: ${passed} 通过, ${failed.length} 失败 (共 ${results.length} 条)`);
    if (failed.length) {
        console.log('\n失败明细:');
        for (const f of failed) {
            console.log(`  - ${f.name}\n      ${f.err}`);
            if (f.detail) console.log(`      ${String(f.detail).split('\n').join('\n      ')}`);
        }
        console.log('\n服务端日志(尾部 1500 字符):');
        console.log(serverLog.slice(-1500));
        exitCode = 1;
    }
    console.log('========================================\n');

    process.exit(exitCode);
})();

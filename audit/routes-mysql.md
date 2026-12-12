# MySQL / SQLite 路由层审计报告（routes/auth.js、routes-sqlite/auth.js）

审计对象：Azapp 统一认证中心 Express 服务的两套存储实现路由层。
审计方式：逐行读完两份 auth.js（分段 read 至最后一行），routes-json/* 仅读端点签名/错误码/校验规则做三方契约对照（逐行审计归 json-routes-auditor，本报告不重复）。
未修改任何源码；本文件是唯一产出。

## 0 覆盖清单

| 文件 | 行数 | 结论 |
|---|---|---|
| routes/auth.js | 587 | 已逐行读完（1-200 / 201-400 / 401-587）。功能完整但无限流、无锁定、无找回密码、refresh 不过期，属"能跑但不设防"。 |
| routes-sqlite/auth.js | 504 | 已逐行读完（1-200 / 201-380 / 381-504）。存在两处致命缺陷（异步密码函数未 await → 校验恒通过；登录缺 status 检查），且依赖缺失导致整条实现不可启动。 |

对照参考（非逐行，仅取签名/错误码/校验规则）：
routes-json/auth.js 共 792 行（读 120-240、240-370、590-730）；routes-json/admin.js 共 441 行（读 228-287）；
middleware/security.js 77 行、middleware/auth.js 36 行、middleware/auth-sqlite.js 30 行、utils/crypto.js 58 行、
models/Session.js 77 行、models-sqlite/Session.js 63 行、models/User.js 83 行、models-sqlite/User.js 72 行、
models/EmailVerification.js 107 行、database_schema.sql 91 行、config/database-sqlite.js 99 行、
server.js 46 行、server-sqlite.js 34 行、package.json 依赖表。

### 0.1 实测验证（只读命令，未改源码/未写库）

1. `utils/crypto.js` 的 `verifyPassword` 返回 Promise，`!promise` === false，故 routes-sqlite/auth.js:155 的 401 分支永不执行：
   `node` 实测输出 `verifyPassword -> [object Promise] | isPromise: true` / `route guard "!passwordValid" evaluates to: false`。
2. SQLite 实现在本仓库不可启动：`node -e "require('./config/database-sqlite')"` → `require failed: MODULE_NOT_FOUND - Cannot find module 'better-sqlite3'`；
   package.json dependencies 中无 better-sqlite3，node_modules/better-sqlite3 不存在。
3. 全仓 `beginTransaction|getConnection|transaction(` 零命中 → 注册+日志+会话不存在事务（见 S2-06）。
4. 全仓 `forgot|reset-password` 仅命中 routes-json/admin.js:237（管理员重置）→ 自助找回密码链路三实现全缺（见 S1-05）。

## 1 发现（按 S0 阻断 / S1 高 / S2 中 / S3 低 排序）

### [S0-01] SQLite 路由未 await 异步密码函数：登录校验恒通过（认证绕过），注册哈希无法入库
- 位置: routes-sqlite/auth.js:83, :154, :268
- 问题: `hashPassword` / `verifyPassword` 在 utils/crypto.js 中是 async（返回 Promise），SQLite 路由全程同步调用未 await。
  ① `verifyPassword(...)` 得到 Promise，`!passwordValid` 恒为 false → **任意密码都能通过密码登录既有账号**；
  ② `hashPassword(...)` 得到 Promise 直接交给 `User.create` → better-sqlite3 绑定非法类型抛 TypeError，注册必然 500；
  ③ 验证码注册新用户（:268）同样写入 Promise，同样失败。
- 影响: 密码学校验完全失效（P0 认证绕过）；同时注册链路 100% 不可用。MySQL 版同位置都是 `await`（routes/auth.js:167、:83、:512），对比即知是移植时丢失 await。
- 建议: 路由层改 async 并对 `hashPassword`/`verifyPassword` 全部 `await`；在 CI 加"crypto 调用必须 await"的 lint（no-floating-promises）。
- 证据:
```js
// routes-sqlite/auth.js:83-91
const passwordHash = hashPassword(password);        // 未 await → Promise
const user = User.create({ account, email, phone, passwordHash, nickname, avatarUrl });

// routes-sqlite/auth.js:149-157
const user = User.findByAccount(account);
if (!user) { return res.status(401).json({ success: false, message: '账号或密码错误' }); }
const passwordValid = verifyPassword(password, user.password_hash); // 未 await → Promise
if (!passwordValid) {                                              // 恒 false，永不返回 401
    return res.status(401).json({ success: false, message: '账号或密码错误' });
}
```

### [S0-02] SQLite 登录与会话中间件均不检查账号 status，禁用账号照常登录
- 位置: routes-sqlite/auth.js:149-157；middleware/auth-sqlite.js:10-22
- 问题: MySQL 路由在密码校验前检查 `user.status !== 1` → 403（routes/auth.js:163-165）；SQLite 路由完全没有该判断，且 auth-sqlite 中间件只校验会话存在与过期、不查用户状态。
- 影响: 后台封禁（status=0）在 SQLite 实现下形同虚设：被禁用户可继续登录并访问 /profile 等受保护端点；已存在的会话也不因封禁而失效。
- 建议: SQLite 登录在 verify 之前补 status 检查；auth-sqlite 中间件补 `User.findById` + status 校验（与 middleware/auth.js 对齐）。
- 证据:
```js
// routes-sqlite/auth.js:149-157（无任何 status 分支）
const user = User.findByAccount(account);
if (!user) { ... 401 ... }
const passwordValid = verifyPassword(password, user.password_hash);
if (!passwordValid) { ... 401 ... }

// middleware/auth-sqlite.js:10-22
const session = Session.findBySessionToken(sessionToken);
if (!session) { return res.status(401)... }
if (new Date(session.expires_at) < now) { ... 401 ... }
req.userId = session.user_id;   // 直接放行，无 status 检查
```

### [S0-03] SQLite 实现缺少运行时依赖，整个实现无法启动（连带 S0-01 的绕过在修复前不可达，修复后立即成为真实绕过）
- 位置: config/database-sqlite.js:1, :9；package.json（无用 better-sqlite3 声明）
- 问题: server-sqlite.js → routes-sqlite/auth.js → models-sqlite/* → config/database-sqlite.js 第一行 `require('better-sqlite3')`；该包既不在 dependencies 也未安装。
- 影响: `node server-sqlite.js` 启动即 MODULE_NOT_FOUND，SQLite 路线是"纸面实现"，测试/文档所称第三套存储不可运行；一旦有人补装依赖，S0-01/S0-02 立刻变成线上可利用漏洞。
- 建议: 要么把 better-sqlite3 加入依赖并纳入 CI 冒烟启动，要么删除整套 SQLite 并行实现（见 §2）。
- 证据:
```js
// config/database-sqlite.js:1-9
const Database = require('better-sqlite3');
const db = new Database(dbPath);
// 实测：node -e "require('./config/database-sqlite')"
// → require failed: MODULE_NOT_FOUND - Cannot find module 'better-sqlite3'
```

### [S1-01] 两份路由零限流：express-rate-limit 只服务 JSON 实现，关键端点（登录/注册/发码/改密）无限速
- 位置: routes/auth.js（全文无 limiter 引用）；routes-sqlite/auth.js（全文无 limiter 引用）；server.js:20-27；server-sqlite.js:11-24
- 问题: middleware/security.js 定义了 apiLimiter/loginLimiter/registerLimiter/sendCodeLimiter，但仅在 routes-json/server-json.js 挂载；MySQL 与 SQLite 的 server 入口没有 `app.use(limiter)`，路由内也没有逐个挂载。
- 影响: 撞库、密码爆破、验证码刷取、注册机在 MySQL/SQLite 部署下没有任何成本上限，唯一的"节流"是 send-code 按邮箱 60 秒一次（可换邮箱绕过）。
- 建议: 在 server.js / server-sqlite.js 挂 apiLimiter，并在 login/register/send-code/password 上分别挂专用 limiter（与 JSON 对齐）；limit 需配合 trust proxy 才有意义（见 S2-08）。
- 证据:
```js
// server.js:20-27 —— 只挂了 body/cookie 解析与静态目录
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/auth', authRoutes);   // 没有任何限流中间件

// middleware/security.js:18-24（存在但 MySQL/SQLite 从不引用）
const loginLimiter = rateLimit({ windowMs: 60 * 1000, max: 10, ... });
```

### [S1-02] 登录无失败计数、无账号锁定、无失败日志；schema 也不支持锁定字段
- 位置: routes/auth.js:158-170；routes-sqlite/auth.js:149-157；database_schema.sql:8-25
- 问题: 登录失败直接 401 返回，不写 UserLog（成功才写 :188），不累计次数，不锁定账号；users 表只有 status，无 failed_login_count / locked_until。JSON 实现则有 recordFailedLogin/isLocked + 429 + login_failed/login_blocked 审计（routes-json/auth.js:238-277）。
- 影响: 无凭证爆破防护，也无事后溯源数据（"谁在爆破"查不到）；与 JSON 实现的安全等级差距明显。
- 建议: users 表加 failed_login_count/locked_until（或 Redis 计数器），失败写 login_failed 日志并按阈值 429；MySQL 需配套 migration。
- 证据:
```js
// routes/auth.js:158-170
const user = await User.findByAccount(account);
if (!user) { return res.status(401).json({ success: false, message: '账号或密码错误' }); }
if (user.status !== 1) { return res.status(403).json({ success: false, message: '账号已被禁用' }); }
const passwordValid = await verifyPassword(password, user.password_hash);
if (!passwordValid) { return res.status(401).json({ success: false, message: '账号或密码错误' }); }
// 失败分支：无计数、无日志、无锁定
```

### [S1-03] 邮箱验证码无尝试次数上限：6 位码 5 分钟内可离线暴力枚举，且发码只按邮箱节流
- 位置: routes/auth.js:449-462, :494-498；routes-sqlite/auth.js:213-221, :254-257；models/EmailVerification.js:54-65（参照）
- 问题: `EmailVerification.verify` 只比对字符串与过期时间，没有 attempts 计数、没有失败即作废、没有按 IP/邮箱的失败限流；验证码为 6 位纯数字（10^6 空间）、有效期 5 分钟。配合 S1-01（未限流），login-with-code 可高频试码。
- 影响: 验证码可被枚举 → 直接以任意邮箱登录/注册（含接管仅用邮箱注册的账号）。
- 建议: email_verifications 加 attempts 字段，失败 5 次即删除记录并返回统一错误；login-with-code 挂专用 limiter；验证码改为一次性 + 尝试即失效。
- 证据:
```js
// routes/auth.js:494-498（失败只返回错误，不计数）
const isValid = await EmailVerification.verify(email, code);
if (!isValid) { return res.status(400).json({ success: false, message: '验证码错误或已过期' }); }

// models/EmailVerification.js:54-64（verify 无 attempts）
static async verify(email, code) {
    const record = await this.findByEmail(email);
    if (!record) return false;
    if (record.code !== code) return false;
    if (new Date(record.expires_at) < new Date()) return false;
    return true;
}
```

### [S1-04] MySQL /refresh 完全不校验过期时间：refresh token 可无限续期，且允许从请求体取令牌
- 位置: routes/auth.js:344-353, :360-373
- 问题: 只 `findByRefreshToken` 查行，既不看 `session.expires_at`（7 天），也不看任何 refresh 专属过期；行只在 logout/改密时删除。刷新后重新 `getExpiresAt()`，等于每次刷新都把会话延长 7 天，且永无到期日。另外 `req.body.refreshToken` 回退让令牌可出现在 body/日志里。
- 影响: 一次泄露的 refresh token 永久有效（会话不可自然过期）；token 出现在 body 也扩大泄露面。SQLite/JSON 都有过期校验（routes-sqlite/auth.js:432-436、routes-json/auth.js:666-672），MySQL 独缺。
- 建议: sessions 增 refresh_expires_at（30 天）并在 /refresh 校验；刷新时轮换 refresh token；删除 body 回退只读 httpOnly cookie。
- 证据:
```js
// routes/auth.js:344-353
const refreshToken = req.cookies?.refresh_token || req.body.refreshToken;  // body 回退
...
const session = await Session.findByRefreshToken(refreshToken);
if (!session) { return res.status(401).json({ success: false, message: '刷新令牌无效' }); }
// 无 session.expires_at / refresh 过期判断

// routes/auth.js:360-373
const newSessionToken = generateToken();
const newRefreshToken = generateToken();
const expiresAt = getExpiresAt();          // 每次都续 7 天，永不到期
```

### [S1-05] 找回密码全链路缺失：三套实现都没有自助 forgot/reset 端点
- 位置: routes/auth.js（10 个端点无 forgot/reset）；routes-sqlite/auth.js（9 个端点，同样无）；参照 routes-json/admin.js:237（唯一重置路径是管理员）
- 问题: 任务重点中的"找回密码"在路由层不存在：无发送重置邮件、无重置令牌、无令牌校验。用户忘记密码只能靠管理员在 JSON 实现后台重置。
- 影响: 用户被永久锁在门外（尤其是验证码注册、随机密码的账号）；运营成本转嫁给管理员；与 README/文档宣称的完整认证中心不符。
- 建议: 新增 POST /forgot-password（发一次性令牌，存哈希+TTL+单次使用）与 POST /reset-password（校验令牌、改密、吊销全部会话、写日志）；三实现共用一个实现。
- 证据:
```
routes/auth.js 路由清单：/register /login /logout /profile(GET,PUT) /password(PUT) /refresh /check /send-code /login-with-code
routes-sqlite/auth.js 路由清单：/register /login /send-code /login-with-code /logout /profile(GET,PUT) /refresh /check
全仓 grep forgot|reset-password → 仅 routes-json/admin.js:237 命中
```

### [S2-01] 注册错误信息泄露账号存在性（账号枚举）
- 位置: routes/auth.js:79-81；routes-sqlite/auth.js:79-81
- 问题: 注册前 `exists(account)`，命中即返回 400 "账号已存在"，与 JSON 实现一致；无需任何凭证即可批量探测账号是否存在。
- 影响: 账号/邮箱资产枚举，为撞库提供用户名清单（叠加 S1-01 无限流，可高速扫描）。
- 建议: 注册改为"始终返回受理中 + 邮件通知"，或至少对注册端点加强限流 + 统一模糊提示；登录侧已做对（统一"账号或密码错误"，routes/auth.js:160/:169）。
- 证据:
```js
// routes/auth.js:79-81
if (await User.exists(account)) {
    return res.status(400).json({ success: false, message: '账号已存在' });
}
```

### [S2-02] 两实现接口契约漂移：/check 状态码、/password 缺失、/profile 字段集不同
- 位置: routes/auth.js:238-253, :301-340, :396-432 vs routes-sqlite/auth.js:349-373, :375-418, :479-502
- 问题: ① /check：MySQL 无鉴权中间件、永远 200 + `{isLoggedIn}`；SQLite 走 authMiddleware，未登录返回 401 + `{success:false}`；② SQLite 完全没有 PUT /password（无法改密）；③ /profile PUT：MySQL 可改 nickname/avatarUrl/email/phone，SQLite 只能改 nickname/avatarUrl；④ 错误文案不同（"账号已被禁用" vs 无）。
- 影响: 前端无法用同一套逻辑对接两实现；SQLite 用户无法自助改密；跨实现测试不可复用。
- 建议: 以 JSON 契约为基准统一（/check 保持 authMiddleware + 200/401 明确语义，或统一 200+isLoggedIn），并把差异写进 openapi.yaml。
- 证据:
```js
// routes/auth.js:396-407 —— 无 authMiddleware，未登录也 200
router.get('/check', async (req, res) => {
    const token = req.cookies?.session_token || ...;
    if (!token) { return res.json({ success: true, data: { isLoggedIn: false } }); }

// routes-sqlite/auth.js:479-484 —— 有 authMiddleware，未登录 401
router.get('/check', authMiddleware, (req, res) => {
    const user = User.findById(req.userId);
```

### [S2-03] Cookie 安全属性默认关闭：secure=false、无 __Host- 前缀、无 CSRF 令牌
- 位置: routes/auth.js:30-48, :50-61；routes-sqlite/auth.js:30-61；.env（COOKIE_SECURE=false、COOKIE_SAME_SITE=lax）
- 问题: `secure: process.env.COOKIE_SECURE === 'true'`，当前 .env 为 false，会话 cookie 会在明文 HTTP 上传输；cookie 名为普通 `session_token`（无 __Host- 前缀，可被子域覆盖）；只有 SameSite=lax 一层防护。
- 影响: 生产若未强制 HTTPS 或误配，会话可被中间人窃取；子域可写同名 cookie 做会话固定。
- 建议: 生产强制 `COOKIE_SECURE=true` 并在启动时校验（NODE_ENV=production 且 secure=false 直接拒绝启动）；cookie 改 `__Host-session_token`；状态变更端点加 CSRF token 或严格 SameSite=Strict。
- 证据:
```js
// routes/auth.js:31-37
const cookieOptions = {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === 'true',   // .env: COOKIE_SECURE=false
    sameSite: process.env.COOKIE_SAME_SITE || 'lax',
    domain: process.env.COOKIE_DOMAIN,              // .env: 空 → 交由浏览器按站点处理
    path: '/'
};
```

### [S2-04] 改密端点无限流、无失败审计，错误码与其它实现不一致
- 位置: routes/auth.js:301-340
- 问题: 旧密码错误直接 400 "旧密码错误"（JSON 用 401、并写 change_password_failed 日志），无失败次数限制、无日志；不校验新旧密码是否相同；新密码策略仅 6 位无复杂度。
- 影响: 已登录会话可被用来在线爆破旧密码（拿到会话者借此提权为持久掌握账号）；改密尝试不可审计。
- 建议: 失败返回 401 + 写日志 + 计数限流；禁止新旧相同；密码策略与 JSON 对齐（≥8 位含字母数字）。
- 证据:
```js
// routes/auth.js:314-322
const user = await User.findByAccount(req.user.account);
const passwordValid = await verifyPassword(oldPassword, user.password_hash);
if (!passwordValid) {
    return res.status(400).json({ success: false, message: '旧密码错误' });   // 无日志/无计数
}
const passwordHash = await hashPassword(newPassword);
await User.update(req.user.id, { passwordHash });
```

### [S2-05] refresh 轮换非原子、无重放检测：并发下会话丢失或双活
- 位置: routes/auth.js:364-375；routes-sqlite/auth.js:447-459
- 问题: MySQL 先 `Session.delete(旧)` 再 `Session.create(新)`；SQLite 先 create 再 delete。两语句之间无事务/无锁：并发刷新可能都通过校验（双活两个新会话），或 create 失败后旧会话已被删（用户被强制登出）。旧 refresh token 被重放时只返回 401，不吊销该用户其它会话（无 token family 概念）。
- 影响: 会话生命周期不确定；被盗 refresh token 的重放无法触发告警/全家吊销。
- 建议: 用单条原子 UPDATE ... WHERE refresh_token=? 做轮换（受影响行数=1 才继续），并为每次轮换记录 token family，检测重放即吊销整个 family。
- 证据:
```js
// routes/auth.js:364-373（先删后建，无事务）
await Session.delete(session.session_token);
await Session.create({ userId: user.id, sessionToken: newSessionToken, refreshToken: newRefreshToken, ... });

// routes-sqlite/auth.js:447-457（先建后删，短暂双活）
Session.create({ ... });
Session.delete(session.session_token);
```

### [S2-06] 注册链路（建号 + 写日志 + 建会话）无事务，失败即留半成品数据
- 位置: routes/auth.js:83-123（create → UserLog.create → Session.create → 再一条 UserLog.create）；routes-sqlite/auth.js:83-115
- 问题: 路由层顺序执行 4 次独立写库，全仓无 `beginTransaction/getConnection`（实测 grep 零命中）。任一步失败（如 logs 表约束、会话唯一键冲突）都回滚不了已建用户。
- 影响: 出现"有账号无会话""有账号无注册日志"的脏数据，且用户重试注册会遇到"账号已存在"（S2-01）死锁在门外。
- 建议: 在模型层加 `withTransaction(fn)`，注册三步走同一连接事务；或至少把日志失败降级为 warn 不影响主流程。
- 证据:
```js
// routes/auth.js:84-113（四段独立写入，无事务包裹）
const user = await User.create({ ... });
await UserLog.create({ userId: user.id, action: 'register', ... });
...
await Session.create({ userId: user.id, sessionToken, refreshToken, ... });
```

### [S2-07] 注册接受的 avatarUrl 完全未校验，nickname 未转义直接入库
- 位置: routes/auth.js:63-68（校验链无 avatarUrl）, :76, :257（PUT 却用 isURL）；routes-sqlite/auth.js:63-68, :76
- 问题: 注册时 `avatarUrl` 从 body 直接透传并落库，无 isURL/长度校验；同样字段在 PUT /profile 里被 isURL 校验（routes/auth.js:257），策略自相矛盾。nickname 未做 HTML 转义（JSON 版用 `.escape()`）。
- 影响: 可存入 `javascript:` / 超长 / 内网地址等值；前端若把它拼进 innerHTML/链接即构成存储型 XSS（与 ui-auditor 结论交叉验证）；长度未限制可撑大响应与页面。
- 建议: 注册复用与 PUT /profile 相同的校验链（isURL + 长度上限），输出侧统一编码；服务端不必 escape（编码应由前端渲染层负责，但需明确约定）。
- 证据:
```js
// routes/auth.js:63-68（无 avatarUrl 规则）
body('account').trim().isLength({ min: 3, max: 50 })...,
body('password').isLength({ min: 6, max: 100 })...,
body('nickname').trim().isLength({ min: 1, max: 50 })...,
body('email').optional().isEmail()...,
body('phone').optional().isMobilePhone('zh-CN')...
// :76
const { account, password, nickname, email, phone, avatarUrl } = req.body;
```

### [S2-08] getClientInfo 不处理信任代理，x-site 完全由客户端控制 → 审计日志 IP/site 可伪造
- 位置: routes/auth.js:22-28；routes-sqlite/auth.js:22-28；server.js（未读 TRUST_PROXY）；.env（TRUST_PROXY=false）
- 问题: 直接用 `req.ip || req.connection.remoteAddress`；server.js 从不 `app.set('trust proxy', ...)`（只有 server-json.js:25-27 读了 TRUST_PROXY），.env 里的 TRUST_PROXY 对 MySQL/SQLite 入口无效。`site` 取 `x-site` 请求头，无白名单。
- 影响: 部署在 Nginx/反代后，所有日志 IP 都是 127.0.0.1（审计失效）；若日后随手开启 trust proxy 而不校验 XFF，日志 IP 可任意伪造；`site` 可被改成任意字符串污染站点维度统计与风控。
- 建议: 按环境显式 `app.set('trust proxy', 1)`（只在确有反代时），site 用白名单校验（azapp/azkpop/…），并去掉已废弃的 `req.connection.remoteAddress`。
- 证据:
```js
// routes/auth.js:22-28
function getClientInfo(req) {
    return {
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.get('user-agent'),
        site: req.headers['x-site'] || 'unknown'    // 客户端任意指定，无白名单
    };
}
```

### [S2-09] 密码策略远低于 JSON 实现，且注册/改密都不阻止弱口令
- 位置: routes/auth.js:65, :303；routes-sqlite/auth.js:65；对照 routes-json/auth.js:140-141
- 问题: MySQL/SQLite 只要求 6-100 字符，无复杂度；JSON 要求 ≥8 位且含字母+数字。改密也不允许等于旧密码的校验缺失（JSON 有 `.custom`）。
- 影响: 用户可设 "123456"，与同一认证中心另两套实现的安全基线不一致，撞库成功率上升。
- 建议: 三实现共用同一验证器模块（长度 ≥8、字母+数字、可选弱口令黑名单），改密禁止与旧密码相同。
- 证据:
```js
// routes/auth.js:65
body('password').isLength({ min: 6, max: 100 }).withMessage('密码长度为6-100字符'),

// routes-json/auth.js:140-141（对照）
body('password').isLength({ min: 8, max: 100 })
    .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('密码必须包含字母和数字'),
```

### [S2-10] PUT /profile 允许直接改邮箱/手机号，不验归属、不验唯一
- 位置: routes/auth.js:255-270
- 问题: email/phone 直接从 body 更新，没有验证码校验归属、没有 exists 预检查，靠数据库唯一键兜底；撞键时抛 ER_DUP_ENTRY → 500 "服务器错误"。
- 影响: 邮箱可被改成未验证/未拥有的地址（后续用该邮箱走验证码登录同一账号，形成隐蔽的第二入口）；撞键返回 500 泄露实现细节并污染错误监控。
- 建议: 改邮箱走"发码 → 验证 → 落库"的两步流程；改前做唯一性预检查并返回 400；改后写审计日志并通知旧邮箱。
- 证据:
```js
// routes/auth.js:267-270
const { nickname, avatarUrl, email, phone } = req.body;
const { ipAddress, userAgent, site } = getClientInfo(req);
const updatedUser = await User.update(req.user.id, { nickname, avatarUrl, email, phone });
```

### [S2-11] SQLite 服务入口缺少 CORS/安全头/全局错误处理，与 MySQL 入口能力不对等
- 位置: server-sqlite.js:11-24；对照 server.js:12-18, :38-41
- 问题: server-sqlite.js 没有 cors（前端跨源调用会被浏览器拦）、没有 helmet、没有兜底 error handler（Express 4 而言目前处理器都自带 try/catch 才没炸）。
- 影响: SQLite 版无法被现有前端跨源调用（功能不可用）；两入口行为不同，排障困难。
- 建议: 抽出 `createApp()` 共享入口逻辑，仅注入不同 model 层，避免三份 server-*.js 各自漂移。
- 证据:
```js
// server-sqlite.js:11-14（无 cors / helmet）
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
// 无 app.use((err,req,res,next)=>{...})
```

### [S3-01] /check 吞掉异常并返回 isLoggedIn:false，监控与可用性失真
- 位置: routes/auth.js:428-431
- 问题: catch 里 `console.error` 后仍返回 200 + isLoggedIn:false，数据库宕机与"未登录"不可区分。
- 影响: 前端会静默把用户踢到登录页，故障期无 5xx 指标可告警。
- 建议: 基础设施异常返回 503/500，仅"令牌无效"返回 isLoggedIn:false。
- 证据:
```js
// routes/auth.js:428-431
} catch (error) {
    console.error('检查登录状态错误:', error);
    res.json({ success: true, data: { isLoggedIn: false } });
}
```

### [S3-02] 注册后立刻补写一条 action:'login' 日志，语义重复
- 位置: routes/auth.js:93-99 与 :117-123
- 问题: 同一次注册写两条日志（register + login），且两条 userId/site/ip 完全相同。
- 影响: 登录统计虚高，审计时无法区分"真登录"与"注册后自动登录"。
- 建议: 删掉第二条；如需表达自动登录，用 action:'register' 的 details 标记。
- 证据:
```js
// routes/auth.js:117-123（注册流程末尾再写一条 login）
await UserLog.create({
    userId: user.id,
    action: 'login',
    site, ipAddress, userAgent
});
```

### [S3-03] SQLite 注册/登录日志语义与响应字段和 MySQL 不一致
- 位置: routes-sqlite/auth.js:93-99, :117-129, :159-165
- 问题: SQLite 注册只写 register（无 login 日志）；注册响应缺 phone 字段；登录响应同样缺 phone。MySQL 响应含 phone。
- 影响: 两实现日志口径、API 响应字段不一致，前端与管理端统计对不上。
- 建议: 统一 publicUser 视图（三实现共用），日志 action 枚举统一。
- 证据:
```js
// routes-sqlite/auth.js:121-127（响应缺 phone）
user: { id: user.id, account: user.account, nickname: user.nickname,
        avatarUrl: user.avatar_url, email: user.email }
```

### [S3-04] 发码先落库再发信：发信失败仍留下验证码并触发 60 秒冷却
- 位置: routes/auth.js:462-468；routes-sqlite/auth.js:221-228
- 问题: `createOrUpdate` 在发送前执行；发送失败返回 500，但记录已写入且 created_at 更新 → 用户 60 秒内重试被 `canSend` 拒绝，而此时手里并没有有效邮件。
- 影响: 邮件服务抖动时用户被"无害地"锁 60 秒；也可能留下一条没人知道的有效验证码。
- 建议: 发送成功后再落库，或失败时删除记录；canSend 以"成功发送时间"为准。
- 证据:
```js
// routes/auth.js:462-468
await EmailVerification.createOrUpdate(email, code, expiresAt);   // 先落库
const sendSuccess = await emailService.sendVerificationCode(email, code);
if (!sendSuccess) {
    return res.status(500).json({ success: false, message: '邮件发送失败，请稍后重试' });
}
```

### [S3-05] 注册不预检邮箱唯一性，撞唯一键时返回 500
- 位置: routes/auth.js:79-91
- 问题: 只检查 account 是否存在；email 已属于他人时由数据库 uk_email 抛错，落进 catch → 500 "服务器错误"。
- 影响: 错误码语义错误（应为 400），并暴露数据库约束存在（重复邮箱的账号可被判知）。
- 建议: create 前补 email 唯一性检查；或捕获 ER_DUP_ENTRY 映射为 400。
- 证据:
```js
// routes/auth.js:79-84
if (await User.exists(account)) { ... 400 ... }
const passwordHash = await hashPassword(password);
const user = await User.create({ account, email, phone, passwordHash, nickname, avatarUrl });
```

### [S3-06] 令牌提取逻辑不严谨（Authorization 头与 body 回退）
- 位置: routes/auth.js:398；routes-sqlite/auth.js（无该分支）
- 问题: `req.headers['authorization']?.replace('Bearer ', '')` 不校验前缀是否存在，也不区分大小写；`Bearer  xxx` 之类会得到脏 token 并直接查库。
- 影响: 无直接安全后果（查不到就 401），但会造成无效查询与难排查的登录态问题。
- 建议: 用正则 `^Bearer\s+(.+)$` 提取，取不到即视为无令牌。
- 证据:
```js
// routes/auth.js:398
const token = req.cookies?.session_token || req.headers['authorization']?.replace('Bearer ', '');
```

### [S3-07] middleware/auth.js 引入 verifyToken 却从未使用：JWT 子系统与鉴权实际脱节
- 位置: middleware/auth.js:1
- 问题: 只读一次、从未调用；鉴权完全走数据库 session 表，utils/jwt.js 的令牌体系在 MySQL 路由链路上是死代码。
- 影响: 阅读者误以为存在 JWT 校验；安全评估（"JWT 可伪造吗"）容易误判方向；也意味着 cookie 里的令牌是随机串而非可离线校验的签名令牌（这对吊销反而有利，但需明确文档化）。
- 建议: 删除该死导入并在文档说明"会话态鉴权、JWT 仅用于 OAuth2 access token"。
- 证据:
```js
// middleware/auth.js:1-3
const { verifyToken } = require('../utils/jwt');   // 全文再无引用
const Session = require('../models/Session');
const User = require('../models/User');
```

## 2 过度设计（ponytail 视角：该删什么 / 用什么替代 / 预计可删行数）

- shrink ~480 行：routes-sqlite/auth.js 与 routes/auth.js 结构 90% 相同（同样 10 个 helper、同样 8 个端点、同样 cookie 逻辑），差异只在 `await` 与 model 路径。→ 合并成一个 `createAuthRouter({ models, async crypto })`，SQLite 只提供 model 适配层。这是本仓最大的一块可删重复，也是 S0-01/S0-02 这类"移植时漏 await"缺陷的根因（复制粘贴导致语义漂移）。
- shrink ~40 行：session 创建块在 register/login/login-with-code 各抄一遍（每处 12 行），JSON 版已有 `createSessionForUser` 却不被复用 → 抽到 `utils/session.js`，三调用点共用。
- shrink ~60 行：`setAuthCookies` / `clearAuthCookies` 在两份文件里逐字重复（各 32/30 行）→ 提到 `utils/cookie.js` 一份。
- shrink ~6 行：`getExpiresAt` 重复定义 + 若干内联 `new Date()+setMinutes` → 统一走 `getExpiresAt(days)`。
- delete 8 行：注册末尾那条多余 `action:'login'` 日志（S3-02）。
- delete 1 行：`const { verifyToken } = require('../utils/jwt');`（死导入）。
- delete 1 行：`|| req.body.refreshToken` 回退（S1-04），删掉即同时收紧安全。
- delete ~4 行：SQLite PUT /profile 里 `update` 后又 `findById` 的二次查询，直接在 update 返回里带出即可。
- yagni：`EXPIRES` 相关的 30 天 refresh 常量在两个文件里都没有真正生效（无 refresh 过期校验），先删掉"看起来有 TTL"的假象或真的实现它——目前是装饰品。
- 跨 scope（仅标注，不计入本文件行数）：`server-sqlite.js` + `models-sqlite/*` + `middleware/auth-sqlite.js` 合计约 400+ 行，若采用"统一路由 + 存储适配"方案可整体删除；若保留第三套实现，至少要让它能启动（S0-03）。

## 3 一致性 / 缺口

### 3.1 三方契约对照（MySQL / SQLite / JSON）

| 能力 | routes/auth.js (MySQL) | routes-sqlite/auth.js | routes-json/auth.js |
|---|---|---|---|
| 端点 | register, login, logout, profile GET/PUT, password PUT, refresh, check, send-code, login-with-code（10） | 同上去掉 password（9） | 上述 + captcha + avatar + oauth/login（13） |
| 限流 | 无 | 无 | registerLimiter/loginLimiter/sendCodeLimiter + 全局 apiLimiter |
| 人机校验 | 无 | 无 | captcha（register/login） |
| 密码策略 | 6-100，无复杂度 | 6-100，无复杂度 | 8-100，字母+数字 |
| 账号格式 | 仅长度 | 仅长度 | 长度 + `^[a-zA-Z0-9_]+$` |
| 登录失败计数/锁定 | 无 | 无 | failed_login_count + locked_until + 429 |
| 登录失败审计 | 无（只记成功） | 无 | login_failed / login_blocked |
| 登录接受邮箱作账号 | 否（仅 findByAccount） | 否 | 是（findByAccount ∥ findByEmail） |
| refresh 过期校验 | **无**（无限续期） | 有 | 有（refresh_expires_at） |
| refresh token 轮换 | 换新 refresh | 换新 refresh | 保留 refresh、只换 session |
| /check 契约 | 无鉴权，200+isLoggedIn | authMiddleware，未登录 401 | authMiddleware，404/200 |
| 改密吊销其它会话 | 是（deleteByUserId） | 无该端点 | 是 + 重建当前会话 |
| 改密错误码 | 400 | — | 401 |
| profile 可改字段 | nickname/avatar/email/phone | nickname/avatar | nickname/avatar/email/phone |
| 事务 | 无 | 无 | 无 |
| SQL 参数化 | 是（模型层 pool.execute + ?） | 是（prepare + ?） | 不适用（JSON 文件） |

### 3.2 任务重点问题速答
1. 注册/登录/登出/改密全流程：MySQL 齐全；SQLite 缺改密且登录不查 status；两者都缺找回密码（S1-05）。
2. 密码哈希与比较：算法统一 bcryptjs cost=12（utils/crypto.js:4），MySQL/JSON 正确 await；SQLite 全部漏 await（S0-01，认证绕过 + 注册必失败）。
3. refresh 轮换与撤销：MySQL 换新但不校验过期（S1-04）；SQLite 有校验但非原子（S2-05）；撤销只在 logout/改密时按行删除，无家族级吊销。
4. 会话创建/失效：session token 随机 32 字节 hex，落库明文（模型层问题，归 models-auditor）；改密会清空全部会话（MySQL 好）；禁用账号在 SQLite 下不失效（S0-02）。
5. 验证码：6 位 crypto.randomInt 生成（安全）、5 分钟过期、按邮箱 60 秒节流；但无尝试上限、无 IP 限流（S1-03），发码失败仍留记录（S3-04）。
6. express-rate-limit 是否覆盖关键端点：**否**。只在 JSON 实现生效，MySQL/SQLite 完全裸奔（S1-01）。
7. 参数校验：两者都用 express-validator 做主体校验（非手写为主），但校验链不完整（avatarUrl 未校验 S2-07、email/phone optional 策略与 JSON 的 checkFalsy 不同），且业务层手写判断散落（nickname 空判断等）。
8. SQL 参数化 / 注入：**已参数化**。路由层不拼 SQL；模型层全部 `pool.execute(sql, [params])` / `db.prepare(sql).run(...)`，动态 SET 子句只由固定字段名拼接，无用户输入进入 SQL 文本。注册+日志**无事务**（S2-06）。
9. 错误信息泄露账号存在性：登录侧做对了（统一"账号或密码错误"）；注册侧泄露（S2-01）；login-with-code 的新用户昵称分支只在验证码通过后才出现，风险可接受。
10. 两份实现差异要点：SQLite = "少 1 个端点 + 少 2 个安全判断（status/await）+ 少 refresh 之后的原子性"，且当前不可启动（S0-03）。

## 4 逐文件备注

- routes/auth.js（587 行）：职责 = MySQL 存储的认证 HTTP 层，10 个端点，校验/日志/会话编排都在此。可疑点：无限流无锁定（S1-01/02）、refresh 不过期（S1-04）、注册泄露存在性（S2-01）、注册+日志无事务（S2-06）。无死代码，但存在冗余双日志（S3-02）与重复的 session 创建块。
- routes-sqlite/auth.js（504 行）：职责 = SQLite 存储的同名实现，但语义漂移成另一套逻辑。可疑点：async crypto 未 await（S0-01）、不查 status（S0-02）、缺改密（S2-02）、依赖缺失无法启动（S0-03）。整体属于"复制后未同步"的半成品，建议合并或删除而非继续修补。

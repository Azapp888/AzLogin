# 审计报告：JSON 路由层 —— auth.js / admin.js 逐行

## 0. 元信息

| 项 | 内容 |
|---|---|
| 审计对象 | `routes-json/auth.js`（792 行 / 28,308 B）、`routes-json/admin.js`（441 行 / 16,454 B） |
| 审计方式 | 用 read 逐行读完两个文件至最后一行（分段：1-250 / 251-530 / 531-792；1-260 / 261-441），未修改源码 |
| 关联只读取证 | `middleware/auth-json.js`、`middleware/admin-auth.js`、`middleware/security.js`、`models-json/{db,User,Session,UserLog,EmailVerification,Client,AuthorizationCode}.js`、`utils/{crypto,captcha}.js`、`server-json.js`、`server-frontend.js`、`routes/auth.js`、`routes-sqlite/auth.js`、`public/*.html` |
| 产出 | 仅本文件（`audit/routes-json-auth.md`） |
| 分级 | **S0** 严重（可未授权接管/大规模数据泄露）｜**S1** 高｜**S2** 中｜**S3** 低/加固建议 |
| 结论（分级计数） | **S0=0，S1=4，S2=9，S3=19，共 32 条**。JSON 版是三套实现里唯一带「限流 + 验证码 + 账号锁定 + 失败日志」的，但**封禁/状态校验只落在登录时刻**，以及**第一方 OAuth 简化登录以 GET 签发会话**这两个点把前面的加固基本打穿。 |

> 关于「文件写操作是否 await」：`models-json/*` 全部是 `fs.writeFileSync` + `renameSync` 的**同步**实现（`models-json/db.js:35-40`），因此 router 里不写 `await` 本身不构成丢写；真正的问题在头像路由里 `fs.unlink` 回调式未等待、错误被吞（见 S3-7）。JSON 存储的原子性问题是**跨请求读改写无锁**（见 S2-3）。

---

## 1. 发现明细

### S1-1 头像上传只校验客户端可控的 mimetype，扩展名取自原始文件名 → 任意类型文件落盘并被前端源以 text/html 返回

- 位置：`routes-json/auth.js:28-48`、`routes-json/auth.js:523`
- 证据：

```js
28: const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
30: const avatarStorage = multer.diskStorage({
33:         const ext = path.extname(file.originalname).toLowerCase() || '.png';
34:         cb(null, `avatar_${req.userId}_${Date.now()}${ext}`);
41:     fileFilter: (req, file, cb) => {
42:         if (ALLOWED_MIME.includes(file.mimetype)) {   // mimetype 来自 multipart 头，客户端可任意伪造
...
523:         const avatarUrl = '/uploads/avatars/' + req.file.filename;
```

- 影响：上传 `filename="x.html"` + `Content-Type: image/png` 即可通过 `fileFilter`，落盘为 `avatar_<uid>_<ts>.html`。落盘目录 `AzappLogin/public/uploads/avatars`（:23）正是前端静态服务根（`server-frontend.js:16` 的 `express.static('public')`），访问 `http://<前端源>/uploads/avatars/xxx.html` 会被按扩展名以 `text/html` 返回 → 前端源上的**存储型 XSS / 任意文件托管**（前端源经代理持有会话 Cookie，脚本可带凭据调用全部 /api）。无图片魔数校验，SVG/HTML/JS 均可。
- 触发条件：任意登录用户（`authMiddleware` 在 multer 之前，:493），一次上传。
- 修复：按文件头魔数（`file-type`）校验真实类型；**扩展名由服务端按嗅探结果决定**（固定 `.jpg/.png`），禁止沿用 `originalname`；上传目录移出静态根，改由受控路由下发并强制 `Content-Type` + `X-Content-Type-Options: nosniff`。

### S1-2 封禁（status≠1）只在登录时校验，会话有效期内所有受保护端点（含全部管理端点）照常可用

- 位置：`routes-json/auth.js:477`、`routes-json/admin.js:14`（根因在 `middleware/auth-json.js:10-22`，只校验会话存在与过期，不校验用户状态）
- 证据：

```js
// routes-json/admin.js:14
14: router.use(adminMiddleware, apiLimiter);
// middleware/auth-json.js:10-22（被上述中间件复用）
10:         const session = Session.findBySessionToken(sessionToken);
16:         if (new Date(session.expires_at) < nowTime) { Session.delete(sessionToken); ... }
21:         req.userId = session.user_id;
// routes-json/auth.js:477
477: router.get('/profile', authMiddleware, (req, res) => {
```

- 影响：管理员封禁用户后，该用户**最长 7 天**（`SESSION_EXPIRES_DAYS`，:50）内仍可读改资料、传头像、改密码、走 `/api/admin/*`（若被封禁者是管理员）。`admin.js` 的封禁/重置密码/删除用户因此不具备「即时生效」语义，S1-3 又让会话可无限续期，等于封禁可被完全绕过。
- 修复：在 `authMiddleware`（或统一 `requireUser`）里补 `user.status === 1` 且 `!User.isLocked(user)` 校验；封禁/删除/重置密码时吊销会话已做，但校验必须前置到每次请求。

### S1-3 `/refresh` 不校验用户状态、refresh token 不轮换、且每次刷新把 30 天有效期重新起算 → 无限期会话 + 被封禁用户续命

- 位置：`routes-json/auth.js:654-694`
- 证据：

```js
674:         const user = User.findById(session.user_id);
675:         if (!user) { return res.status(404)... }        // 缺 user.status !== 1 检查
679:         // 轮换 session token(refresh token 可保留以支持连续刷新)
685:             refreshToken: session.refresh_token,        // 手里拿的还是旧 refresh token
690:             refreshExpiresAt: getExpiresAt(REFRESH_EXPIRES_DAYS),   // 每次刷新重置为 now+30d
```

- 影响：① 被封禁用户（status=0）刷新后拿到全新 `session_token`，绕过登录期封禁检查；② 被窃取的 refresh token 只要每 30 天用一次就**永不过期**（滑动窗口无绝对上限），且旧 token 不失效、无法被服务端识别为重放；③ 与 `routes/auth.js:355-375`（轮换 refresh + 校验 status）行为不一致，运维按文档假设「refresh 会轮换」即失守。
- 触发条件：持有 refresh_token Cookie 即可。
- 修复：刷新时校验 `user.status === 1`；refresh token 一次性轮换（旧记录立即失效，检测复用即吊销全部会话）；`refresh_expires_at` 取首次签发值，不随刷新延长，另设绝对最长寿命。

### S1-4 `/oauth/login` 用 GET 签发会话 Cookie，无 state/CSRF 校验，响应体回吐 sessionToken/refreshToken，且不校验封禁

- 位置：`routes-json/auth.js:729-790`
- 证据：

```js
729: router.get('/oauth/login', async (req, res) => {
731:         const { code, client_id, redirect_uri } = req.query;
745:         const result = AuthorizationCode.consume(code, client_id, redirect_uri);
757:         const user = User.findById(result.record.user_id);   // 无 status 检查
765:         const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
766:         setAuthCookies(res, sessionToken, refreshToken);
782:                 token: sessionToken,
783:                 refreshToken
```

- 影响：① **登录 CSRF / 会话顶替**：攻击者在自己浏览器为自有账号取一个 code，然后把该 URL 发给受害者，受害者浏览器被写入攻击者账号的会话（无 `state`、无 CSRF token、GET 可被 `<img>`/链接触发）；② 会话 token 同时出现在 **URL query（code）与服务端访问日志**（`server-json.js:71` 记录 `req.originalUrl`）和**响应体明文**，绕过 httpOnly Cookie 的防护面；③ 不校验 `user.status`，被封禁用户可经此登录；④ 该端点不进入 `loginLimiter`，不计入登录尝试速率。
- 修复：改为 POST + 一次性 `state` 绑定当前浏览器；不把 token 放进响应体；补 status 校验；把该端点纳入 `loginLimiter`；日志脱敏 query。

### S2-1 登录失败响应泄露账号是否存在（剩余尝试次数 / 锁定剩余分钟 / 是否封禁）

- 位置：`routes-json/auth.js:212-222`、`249-252`、`266-276`
- 证据：

```js
212:         if (!user) { ... return res.status(401).json({ success: false, message: '账号或密码错误' }); }
249:             return res.status(429).json({ success: false, message: `账号已被锁定,请 ${remainMin} 分钟后再试` });
266:             const remaining = MAX_FAILED_ATTEMPTS - (updated.failed_login_count || 0);
273:             return res.status(401).json({ success: false, message: `账号或密码错误,剩余尝试次数 ${remaining} 次` });
```

- 影响：账号存在时返回「剩余尝试次数 N 次」/429 + 分钟数/403 封禁文案，不存在时只返回统一 401 → 一个请求即可判定账号是否存在（并有响应时间差：不存在时不跑 bcrypt）。`loginLimiter`（10/min/IP，`middleware/security.js:18-24`）可用代理池放大。
- 修复：统一文案与状态码（一律 401「账号或密码错误」），锁定阈值命中后可统一 429；对不存在账号也执行一次哑 bcrypt 比较以抹平时序。

### S2-2 注册接口存在账号/邮箱占位枚举

- 位置：`routes-json/auth.js:156-158`
- 证据：

```js
156:         if (User.exists(account)) {
157:             return res.status(400).json({ success: false, message: '账号已存在' });
158:         }
```

- 影响：`registerLimiter` 5/min/IP（`middleware/security.js:29-35`）下仍可稳定批量探测账号；配合 S2-1 可交叉确认。邮箱维度由 `PUT /profile`（:563-567「该邮箱已被其他账号使用」）继续泄露。
- 修复：注册/改邮箱返回中性文案并走异步通知（或至少在注册场景改为「如账号可用将完成注册」+ 限流叠加验证码）；对外统一 409 且不区分账号/邮箱。

### S2-3 先查存在再 await bcrypt 再写入，无锁 → 并发可双写同账号；`getNextId` 亦可能撞号

- 位置：`routes-json/auth.js:156-168`；同类路径 `routes-json/auth.js:385-401`
- 证据：

```js
156:         if (User.exists(account)) {
160:         const passwordHash = await hashPassword(password);
161:         const user = User.create({ account, ... });   // User.create 不做唯一性约束
// 385:         let user = User.findByEmail(email);  const isNewUser = !user;   // 同一 await 间隙
395:             user = User.create({ account: email, email, ... });
```

- 影响：`await hashPassword`（bcrypt cost 12，几十毫秒）是真实竞态窗口；两个并发注册（或两个并发的邮箱验证码首次登录）都能通过存在性检查，最终生成**两个同 account / 同 email 的用户**。此后 `User.findByEmail` 返回第一个匹配（`models-json/User.js:21-25`）→ 登录落到不确定的账号；`models-json/db.js:46-49` 的 `getNextId = max(id)+1` 在并发创建会话时同样可能生成重复 `session.id`，使 `admin` 的「吊销指定会话」（`admin.js:353-357`）按 id 一次删掉多条。
- 修复：写入前做唯一性断言（在 `User.create` 内基于最终数组再校验一次 `account`/`email` 唯一并抛错），或用内存互斥队列串行化 JSON 写；id 改用独立单调计数器/`crypto.randomUUID()`。

### S2-4 `/send-code` 无验证码、无邮箱维度日配额，仅 3/min/IP + 60s/邮箱

- 位置：`routes-json/auth.js:305-352`
- 证据：

```js
305: router.post('/send-code', [
306:     sendCodeLimiter,                                  // 3/min/IP
307:     body('email').isEmail()...
318:         if (!EmailVerification.canSend(email)) {      // 同邮箱 60s
328:             await emailService.sendVerificationCode(email, code);
```

- 影响：换 IP 即可对任意受害者邮箱持续投递（邮件轰炸），并消耗发信额度/触发邮件服务商风控（业务可用性）；验证码是 6 位数字（`utils/crypto.js:37-43`），未登录的 `login-with-code` 也无验证码、只有 `loginLimiter`。
- 修复：`/send-code` 也挂 `captchaMiddleware`；增加邮箱维度日/小时上限与全局发信配额；对同一 IP 段聚合限流。

### S2-5 改邮箱不做所有权验证，且 email 与 account 是两个不互斥的登录命名空间

- 位置：`routes-json/auth.js:548-573`
- 证据：

```js
551:     body('email').optional({ checkFalsy: true }).isEmail().withMessage('邮箱格式不正确').normalizeEmail()
563:         if (email) {
564:             const existing = User.findByEmail(email);
565:             if (existing && existing.id !== req.userId) { return res.status(400)...}
570:         const user = User.update(req.userId, { nickname, avatarUrl, email });
```

- 影响：任何登录用户可把**自己没验证过的任意邮箱**绑到账号上（只查该邮箱是否已被占用）。由此：① 邮箱抢占——受害者用自己的邮箱走 `login-with-code` 时 `User.findByEmail` 命中攻击者账号，`isNewUser=false` 直接登录进**攻击者的账号**（钓鱼/数据混淆），受害者也无法再注册；② `account`（邮箱注册时 = 当时邮箱）与实际 `email` 长期漂移，`/login` 里 `findByAccount || findByEmail`（:211）命中顺序不确定。
- 修复：改邮箱走「发送验证码 → 校验后落库」流程；把 account 与 email 明确分成两个唯一键并禁止跨表冲突；`findByAccount`/`findByEmail` 命中多个时拒绝登录。

### S2-6 注册路径接受未校验的 `avatarUrl`（`PUT /profile` 要求 isURL，注册不要求）

- 位置：`routes-json/auth.js:135-168`
- 证据：

```js
138:     body('account')..., body('password')..., body('nickname')...,
144:     body('email').optional(...), body('phone').optional(...)     // 没有 avatarUrl 校验器
153:         const { account, password, nickname, email, phone, avatarUrl } = req.body;
167:             avatarUrl
```

- 影响：任意字符串（含 `javascript:`、`data:`、超长串）直接落库为 `avatar_url` 并由 `publicUser`（:96-105）回吐给所有前端和管理后台；`PUT /profile` 同字段却强制 `isURL`（:550）→ 同一字段两条不一致的信任边界。当前前端 `escapeHtml` 包裹 URL（`public/index.html:730`、`public/admin.html:666`）缓解了直接注入，但一旦有前端把它塞进 `innerHTML` 属性或 `href` 即成为存储型注入点。
- 修复：注册时不接受客户端 `avatarUrl`（只允许走上传接口）；如必须支持，套用与 `/profile` 相同的 `isURL({ protocols:['http','https'], require_protocol:true })`。

### S2-7 管理员身份由环境变量账号名单推导，名单中尚未注册的账号可被抢注 → 抢注即管理员

- 位置：`routes-json/admin.js:14`（鉴权实现 `middleware/admin-auth.js:8-24`；注册侧 `routes-json/auth.js:135-168` 无保留名检查）
- 证据：

```js
// middleware/admin-auth.js
9:     return (process.env.ADMIN_ACCOUNTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
19: function isAdminUser(user) {
21:     if (user.role === 'admin' || user.is_admin === true) return true;
23:     return accounts.includes(String(user.account || '').toLowerCase());
// routes-json/auth.js:156-168 只检查账号是否已存在，没有保留/敏感名拦截
```

- 影响：注释里的示例 `ADMIN_ACCOUNTS=1325109145@qq.com,admin` 意味着 `admin` 这类**尚未注册**的账号名一旦被先注册，`isAdminUser` 立即为真 → 普通用户直接拿到全部管理端点。另注意 `role`/`is_admin` 字段应用代码从不写入（`models-json/User.js:31-44` 无 role），所以名单是唯一实际生效路径，风险全压在环境变量正确性上。
- 修复：管理员身份落库（显式 `role` 字段 + 只能由既有管理员提升）；启动时校验名单中的账号是否已存在且为管理员，不存在则告警；注册时拒绝名单内/保留账号名。

### S2-8 封禁对管理端点无效：管理鉴权只验会话与名单，不验 status

- 位置：`routes-json/admin.js:14`
- 证据：

```js
// middleware/admin-auth.js（被 admin.js:14 全路由挂载）
30:     authMiddleware(req, res, () => {
31:         const user = User.findById(req.userId);
32:         if (!user || !isAdminUser(user)) { return res.status(403)... }
35:         req.adminUser = user;   // 无 user.status === 1 判定
```

- 影响：被封禁/被处置的管理员只要会话未过期（7 天，且可经 S1-3 无限续期）仍能封禁、重置密码、删除用户、吊销会话 —— 应急响应时「封掉内鬼管理员」无效。
- 修复：`adminMiddleware` 内补 `user.status === 1` 与锁定校验；管理员被置为禁用时同步 `Session.deleteByUserId`。

### S2-9 管理员重置他人密码无二次认证、无独立限流，且可重置同级管理员

- 位置：`routes-json/admin.js:237-272`
- 证据：

```js
237: router.post('/users/:id/reset-password', [
238:     body('newPassword').isLength({ min: 8, max: 100 })...
247:         const user = User.findById(Number(id));       // 不区分目标是否管理员
251:         const passwordHash = await hashPassword(req.body.newPassword);
252:         const updated = User.update(user.id, { passwordHash });
254:         Session.deleteByUserId(user.id);
```

- 影响：单个被盗管理会话即可**持久接管任意账号**（含其他管理员），无需知道旧密码、无邮件通知、无管理员自身密码再确认；限流只有全局 60/min。管理员改密后「原主被强制登出」反而掩护了攻击者（告警信号被解释为正常重置）。
- 修复：敏感操作要求管理员重新输入自身密码（re-auth）；禁止重置同级/更高权限账号（或双人审批）；对目标用户发安全通知；纳入独立低额度限流与告警日志。

### S3-1 `/captcha` 无独立限流，题目为算术题且答案存内存 Map

- 位置：`routes-json/auth.js:127-130`（实现 `utils/captcha.js:10-12,51-55`）
- 证据：

```js
127: router.get('/captcha', (req, res) => {
128:     const { captchaId, question } = captcha.generate();
129:     res.json({ success: true, data: { captchaId, question } });
```

- 影响：仅受全局 60/min/IP 约束，题目即 `a+b/c×` 明文、可脚本直解（对撞库只是减速带）；每次 `generate()` 向进程内 Map 插一条，10 分钟才清理，代理池可持续撑大内存；多实例/重启后旧 captchaId 全部失效。
- 修复：`/captcha` 单独限流；答案改为图片/一次性 nonce 且与 IP 绑定；容量上限 + 更短 TTL；生产用共享存储（Redis）以便多实例。

### S3-2 昵称在写库前 `escape()`，导致存储即被转义（重复更新会累积 `&amp;amp;`）

- 位置：`routes-json/auth.js:142-143`、`549`
- 证据：

```js
142:     body('nickname').trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符')
143:         .escape(),
549:     body('nickname').optional({ checkFalsy: true }).trim().isLength({ min: 1, max: 50 })...escape(),
```

- 影响：`<b>` 落库为 `&lt;b&gt;`，前端以 `textContent` 渲染（`public/index.html:724`）会显示实体原文；每次 PUT 再转义一次 → `&amp;amp;`。转义应在输出层做，输入层转义属数据损坏。
- 修复：移除输入侧 `.escape()`，输出侧统一 HTML 转义（现有 `escapeHtml`）。

### S3-3 日志动作名与标签表键不一致，管理后台动作列显示原始英文；`admin_*` 动作在服务端标签表缺失

- 位置：`routes-json/auth.js:532`、`577`、`638`；标签表 `routes-json/admin.js:35-51`
- 证据：

```js
532:             action: 'update_avatar',      // admin.js 标签表无此键
577:             action: 'update_profile',     // 标签表键为 'profile_update'
638:             action: 'change_password',    // 标签表键为 'password_change'
// admin.js:45-46
45:     profile_update: '更新资料',
46:     password_change: '修改密码',
```

- 影响：`admin.html:996/1121` 直接渲染接口返回的 `action_label`，未命中时回落为原始 action 字符串；`admin_update_status` 等 6 个 `admin_*` 动作在服务端 `ACTION_LABELS` 中完全没有（只在 `public/admin.html:1086-1091` 前端表里）→ 管理后台日志列表/筛选项与服务端不一致，审计可读性下降（筛选按 action 精确匹配，选错键会查不到）。
- 修复：集中一份动作常量表（服务端单一来源，前端拉取），统一命名；为所有写入点补键。

### S3-4 `x-site` / `x-forwarded-for` 由客户端提供，落库的 site/ip 不可信；未配 `TRUST_PROXY` 时限流与锁定按代理 IP 合并

- 位置：`routes-json/auth.js:60-66`
- 证据：

```js
60: function getClientInfo(req) {
61:     return {
62:         ipAddress: req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || ...,
64:         site: req.headers['x-site'] || 'unknown'
```

- 影响：审计日志里的来源站点/来源 IP 可被伪造（`x-site` 任意字符串，含换行 → 日志注入）；若前置反代而 `TRUST_PROXY` 未设（`server-json.js:23-29`），`req.ip` 恒为代理地址 → 全部用户共享一个限流/锁定桶（既掩盖攻击来源，也让全站被单人打满 60/min）。
- 修复：`x-site` 白名单枚举；IP 只取 `req.ip`（正确配置 `trust proxy`）；日志字段做字符过滤。

### S3-5 Cookie 安全属性默认关闭，关键端点无 CSRF token

- 位置：`routes-json/auth.js:68-76`
- 证据：

```js
68: function getCookieOptions() {
71:         secure: process.env.COOKIE_SECURE === 'true',        // 默认 false
72:         sameSite: process.env.COOKIE_SAME_SITE || 'lax',
73:         domain: process.env.COOKIE_DOMAIN || undefined,
```

- 影响：默认部署（`http://localhost:8001`，`server-json.js:17`）下 Cookie 无 `Secure`；`COOKIE_SAME_SITE` 可被运维设成 `none`（配合 CORS credentials，`server-json.js:46-57`）后，`/refresh`、`PUT /profile`、`PUT /password` 等状态变更端点仅靠 SameSite 防护，无 CSRF token。
- 修复：非 dev 环境强制 `secure: true`；关键写操作加 CSRF token/双重提交 Cookie；Cookie 名用 `__Host-` 前缀。

### S3-6 状态码与接口契约和另外两套实现不一致（`/check` 未登录返回 401 vs 200+isLoggedIn）

- 位置：`routes-json/auth.js:709-715`（对比 `routes/auth.js:396-401`）
- 证据：

```js
709: router.get('/check', authMiddleware, (req, res) => {
710:     try {
711:         const user = User.findById(req.userId);
712:         if (!user) { return res.status(404)... }
715:         res.json({ success: true, data: { user: publicUser(user) } });
```

- 影响：JSON 版未登录返回 401 + 无 `isLoggedIn` 字段；`routes/auth.js` 版恒 200 且返 `{isLoggedIn:false}`。前端 `public/index.html:706-716` 是按 JSON 版写的（`data.data.user` + `res.ok`），换实现即登录态判断错乱；同时业务错误一律 400（重复账号/验证码错误/旧密码错误），未区分 400/409/422。
- 修复：把三套实现的响应契约收敛为一份（建议 `{success,data:{isLoggedIn,user}}` 恒 200）；业务冲突用 409、语义错误用 422；对外发布 OpenAPI。

### S3-7 头像：先删旧文件后写记录（失败即裂图）；`fs.unlink` 未等待且错误被吞；更新失败不清理新文件

- 位置：`routes-json/auth.js:505-527`
- 证据：

```js
510:         if (!user) { fs.unlink(req.file.path, () => {}); return res.status(404)... }
517:         if (user.avatar_url && user.avatar_url.startsWith('/uploads/avatars/')) {
518:             const oldPath = path.join(__dirname, '..', 'public', user.avatar_url);
519:             fs.unlink(oldPath, () => {});        // 先删旧文件
524:         const updated = User.update(req.userId, { avatarUrl });
525:         if (!updated) { return res.status(500)... }   // 旧文件已删，新文件成孤儿
```

- 影响：`User.update` 失败时旧头像文件已被删除但 DB 仍指向它（头像裂图）；`fs.unlink` 回调式不等待、错误吞掉 → 孤儿文件累积占盘；未校验 `req.file.filename` 与 `avatarUrl` 一致性。
- 修复：顺序改为「更新记录成功后再删旧文件」，删除失败记日志；`await fs.promises.unlink(...).catch(...)`；对孤儿文件加定期清理。

### S3-8 密码策略与字段名在三套实现间不一致（8 位+字母数字 / 6 位任意；`currentPassword` / `oldPassword`）

- 位置：`routes-json/auth.js:140-141`、`594-598`
- 证据：

```js
140:     body('password').isLength({ min: 8, max: 100 })...
141:         .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/)...
595:     body('currentPassword').notEmpty().withMessage('请输入当前密码'),
// routes/auth.js:65 → min 6；routes/auth.js:302 → oldPassword
```

- 影响：同一「统一认证中心」下，弱口令策略最宽松的一套决定整体下限（`routes/auth.js` / `routes-sqlite/auth.js` 允许 6 位纯数字）；改密字段名不同（`currentPassword` vs `oldPassword`）会让客户端/文档对不上，用户换实现后前端直接 400。
- 修复：把密码策略抽成共享校验器并在三套路由统一引用；字段名统一（或两者都接受）。

### S3-9 `/login` 同时按 account 与 email 查找，命中顺序不确定且与另外两套不一致

- 位置：`routes-json/auth.js:211`
- 证据：

```js
211:         const user = User.findByAccount(account) || User.findByEmail(account);
```

- 影响：允许邮箱登录是功能增强，但当 A 的 `account` 与 B 的 `email` 字面相同（S2-5 的漂移会制造这种状态）时，登录落到 A 而非 B，用户侧表现为「登录进了别人的账号」；另外两套只按 account 查找，行为不一致。
- 修复：先按 account 精确匹配；未命中再按 email 且**要求唯一**（多命中则拒绝并记日志）。

### S3-10 `MAX_FAILED_ATTEMPTS` 在路由与模型里重复定义，易漂移

- 位置：`routes-json/auth.js:50-52`（`models-json/User.js:4` 另有一份）
- 证据：

```js
50: const SESSION_EXPIRES_DAYS = 7;
51: const REFRESH_EXPIRES_DAYS = 30;
52: const MAX_FAILED_ATTEMPTS = 5;
```

- 影响：路由用本地常量算「剩余次数」，模型用自己的常量决定是否锁定；两者一旦不同，返回给用户的剩余次数与实际锁定阈值不符（审计/客服会据此误判）。
- 修复：只保留模型导出的 `MAX_FAILED_ATTEMPTS`（`models-json/User.js:199` 已导出）。

### S3-11 `/stats` 与后台列表每次请求全量读文件、逐行线性查找（O(n·m)，且同步 IO 阻塞事件循环）

- 位置：`routes-json/admin.js:57-84`、`320-335`、`416-430`
- 证据：

```js
67:         const allUsers = require('../models-json/db').readData('users');     // 全量
68:         const todayRegisters = allUsers.filter(u => new Date(u.created_at) >= todayStart).length;
320:         const users = require('../models-json/db').readData('users');        // 全量
322:             const user = users.find(u => u.id === s.user_id);                // 每行一次 O(n)
416:         const users = require('../models-json/db').readData('users');
418:             const user = users.find(u => u.id === l.user_id);
```

- 影响：用户/日志量增长后，后台概览与会话/日志列表成为 CPU 与内存热点（每页 100 行 × 全量 users），同步读文件在单线程里阻塞其它请求（配合 S2-3 的整文件写回，登录也会排队）。
- 修复：一次构建 `Map<id,user>`；统计改为增量计数或缓存；`keyword`/`action` 过滤下推到查询层；分页前先过滤再切片（现已如此，主要是 N+1 查找）。

### S3-12 路径参数未做数值校验，`Number(id)` 隐式转换（`0x10`→16、`1e6`→1000000）

- 位置：`routes-json/admin.js:129-130`、`174-175`、`208-209`、`280-281`
- 证据：

```js
129:         const { id } = req.params;
130:         const user = User.findById(Number(id));
// 174-175 / 208-209 / 280-281 同构
```

- 影响：查询参数都做了 `isInt`（:91-93、:122），路径参数却完全没校验；`/api/admin/users/0x10`、`/1e6` 都能命中真实用户，`NaN` 靠 404 兜底。语义不清晰，且移动端/前端拼错 id 时得到的是「用户不存在」而非参数错误。JSON 存储无 SQL，故**不存在注入**；但将来换 SQL 时这层缺失就是注入面。
- 修复：`param('id').isInt({min:1}).toInt()`，非法直接 400。

### S3-13 `/users/:id` 的 `logLimit` 校验结果没被使用（仍读原始 `req.query.logLimit`）

- 位置：`routes-json/admin.js:121-142`
- 证据：

```js
122:     query('logLimit').optional().isInt({ min: 1, max: 100 }).toInt()
142:         const logLimit = req.query.logLimit || 20;
143:         const logs = UserLog.findByUserId(user.id, logLimit).map(...)
```

- 影响：依赖 express-validator 对 `req.query` 的副作用，默认值分支拿到的是字符串，模型 `slice(0, limit)`（`models-json/UserLog.js:25`）靠隐式转数字才没出错；若后续 sanitizer 配置变化（`req.query` 变只读 getter / Express 5）则失去校验且静默。
- 修复：显式从校验后的值取（`req.query.logLimit ?? 20`），或改为 `matchedData(req)`。

### S3-14 删除用户只清 `users` + `sessions`，遗留日志/验证码/授权码/授权关系

- 位置：`routes-json/admin.js:278-303`
- 证据：

```js
288:         Session.deleteByUserId(user.id);
289:         User.remove(user.id);
290:         UserLog.create({ ... action: 'admin_delete_user', ... });
298:         res.json({ success: true, message: '用户已删除' });
```

- 影响：`user_logs`、`email_verifications`、`authorization_codes`、`oauth_authorizations` 中该用户的记录永久保留（隐私合规与统计口径不干净）；被删用户的 email 仍残留在验证码表，可被 `canSend` 逻辑误判。
- 修复：删除时级联清理或做匿名化（保留审计所需的脱敏字段）；对遗留表加一致性巡检。

### S3-15 管理员查看用户详情/日志不写审计日志（谁在何时看了谁）

- 位置：`routes-json/admin.js:121-160`（对比写操作都有 `UserLog.create`，:183-190 等）
- 证据：

```js
134:         const sessions = Session.findByUserId(user.id).map(...)
143:         const logs = UserLog.findByUserId(user.id, logLimit).map(...)
152:         res.json({ success: true, data: { user: adminUserView(user), sessions, logs } });
```

- 影响：读取类高敏操作（看他人会话 IP、登录历史、资料）无痕迹，发生内部越权/数据导出时无法追责；与写操作有日志的不对称也说明是遗漏而非取舍。
- 修复：对 `/users/:id`、`/sessions`、`/logs` 记录 `admin_view_*` 审计（含目标、条数、IP）。

### S3-16 `/logs` 的 `action` 未做白名单校验，`keyword` 无长度上限

- 位置：`routes-json/admin.js:90-101`、`404-415`
- 证据：

```js
404: router.get('/logs', [
405:     query('page')..., query('pageSize')...,
407:     query('userId').optional().isInt({ min: 1 }).toInt()
408: ], (req, res) => {        // action 未校验
414:         const { userId, action, page = 1, pageSize = 20 } = req.query;
100:         const { keyword, status, page = 1, pageSize = 20 } = req.query;   // keyword 未校验
```

- 影响：`action` 任意字符串（含超长/数组形式）直接进入精确比较并回显到响应/前端筛选，与 `ACTION_LABELS` 白名单脱节；`keyword` 无长度上限（虽被 URL 长度间接限制）→ 大数组参数 `?keyword=a&keyword=b` 会走 `String()` 拼接。JSON 存储下无注入，但换 SQL 后同样是注入面，且当前会造成无效查询与日志噪音。
- 修复：`action` 用 `isIn(Object.keys(ACTION_LABELS))` 白名单；`keyword` 加 `isLength({max:64})` 与 `isString()`。

### S3-17 会话列表的 `revoked` 字段恒为 false，且列表不过滤过期会话

- 位置：`routes-json/admin.js:309-344`
- 证据：

```js
321:         const list = result.list.map(s => {
333:                 revoked: s.revoked
334:             };
319:         const result = Session.list({ page, pageSize });   // 模型不筛过期
```

- 影响：`Session.delete*` 是直接删记录（`models-json/Session.js:47-102`），没有任何路径把 `revoked` 置 true → 后台「是否吊销」永远显示未吊销，误导运维；已过期会话照常出现在「当前会话」里。
- 修复：要么实现吊销标记语义，要么删除该字段；列表默认过滤 `expires_at > now`。

### S3-18 管理员可吊销自己的会话、可删除同级管理员；仅禁止封禁/删除「自己」

- 位置：`routes-json/admin.js:278-287`、`350-357`
- 证据：

```js
285:         if (user.id === req.userId) { return res.status(400)...'不能删除自己的账号' }
350: router.post('/sessions/:id/revoke', (req, res) => {
353:         const session = Session.findById(Number(id));    // 可指向自己的会话
179:         if (user.id === req.userId && req.body.status !== 1) { ...'不能封禁自己的账号' }
```

- 影响：缺少角色层级与自我保护（吊销自己会话=自锁；删除/重置其他管理员=横向打平），多管理员场景下极易被单个失陷会话逐一提权/清除对手。
- 修复：引入 role 层级（superadmin/admin）与「不能操作同级或更高」规则；吊销自身会话要求二次确认；至少保留一个可用管理员（防全删）。

### S3-19 路由级 `apiLimiter` 位于 `adminMiddleware` 之后，且与 `server-json.js` 的全局 `/api/` 限流重复

- 位置：`routes-json/admin.js:14`
- 证据：

```js
14: router.use(adminMiddleware, apiLimiter);
// server-json.js:64 →
64: app.use('/api/', apiLimiter);
```

- 影响：未通过鉴权的请求在 `adminMiddleware` 处就 401/403 返回，**不会**经过本路由的 `apiLimiter`（仅由全局那层兜底）；同一请求被两层限流器各计一次，配额语义重叠且难以调参。若将来去掉全局限流，管理端点对未认证探测将无限流。
- 修复：限流放在鉴权之前（`router.use(apiLimiter, adminMiddleware)`），并只保留一层（全局或路由级）。

---

## 2. 三套实现差异对照（端点 / 校验 / 错误码 / 状态码）

| 维度 | `routes-json/auth.js`（本次审计） | `routes/auth.js`（内存版） | `routes-sqlite/auth.js` |
|---|---|---|---|
| 端点集合 | captcha, register, login, send-code, login-with-code, logout, profile(GET/PUT), avatar, password, refresh, check, **oauth/login** | register, login, logout, profile(GET/PUT), password, refresh, check, send-code, login-with-code | register, login, send-code, login-with-code, logout, profile(GET/PUT), refresh, check（**无 /password、无 /avatar、无 /oauth/login**） |
| 登录限流 | `loginLimiter` 10/min/IP | 无 | 无 |
| 注册限流 | `registerLimiter` 5/min/IP | 无 | 无 |
| 验证码（算术） | register + login 均强制 | 无 | 无 |
| 发验证码限流 | `sendCodeLimiter` 3/min/IP + 邮箱 60s | 仅邮箱 60s | 仅邮箱 60s |
| 账号锁定 | 5 次 / 15 分钟，返回 429 + 剩余次数 | 无 | 无 |
| 封禁校验 | 登录 + 验证码登录（仅老用户）；**refresh / oauth/login / 每次请求均不校验** | 仅登录 | **登录也不校验**（`routes-sqlite/auth.js:149-157`） |
| 登录标识 | account **或 email** | 仅 account | 仅 account |
| 密码策略 | 8-100 + 字母&数字 | 6-100 任意 | 6-100 任意 |
| 改密字段 | `currentPassword`/`newPassword` | `oldPassword`/`newPassword` | 无改密端点 |
| refresh 语义 | 不轮换 refresh、`refresh_expires_at` 每次重置 +30d、不校验 status | 轮换 session+refresh、校验 status | 轮换、用 `expires_at` 判过期（不读 refresh 过期）、不校验 status |
| 会话过期 | 7d / refresh 30d | 7d / cookie 30d | 7d |
| `/check` 未登录 | 401 无 body 语义 | 200 `{isLoggedIn:false}` | 401/404 |
| 登出日志 | 记 `logout` | 记 `logout` | 不记 |
| 失败/拦截日志 | 记 login_failed / login_blocked / login_with_code_failed / send_code | 基本不记失败 | 只记成功 |
| 头像上传 | multer 本地磁盘（S1-1） | 无 | 无 |
| 第一方 OAuth 简化登录 | 有（GET + code，S1-4） | 无 | 无 |
| 错误码风格 | 400/401/403/404/429/500 | 400/401/403/404/500（无 429） | 同左 |
| 前端兼容性 | 与 `public/*.html` 实际调用一致 | 契约不同（`isLoggedIn`） | 契约不同 |

**差异结论**：JSON 版的安全能力（限流/验证码/锁定/日志）是增量加固，但（a）状态校验只落在登录时，（b）新增的 `/oauth/login` 与 `/avatar` 两个端点引入了本次最高危的两类问题，（c）密码策略与响应契约的分歧让「统一认证中心」名不副实 —— 客户端按最宽松的一套实现即拖低下限。

---

## 3. 覆盖清单（实际行数）

| 文件 | 实际行数 | 字节 | 读取方式 | 覆盖点 |
|---|---|---|---|---|
| `routes-json/auth.js` | **792** | 28,308 | read 分 3 段读完（1-250 / 251-530 / 531-792），末行 `792: module.exports = router;` | 全部 13 个路由（captcha/register/login/send-code/login-with-code/logout/profile GET/profile PUT/avatar/password/refresh/check/oauth login）、4 个工具函数（getExpiresAt/getClientInfo/getCookieOptions→set/clearAuthCookies/publicUser/createSessionForUser）、multer 配置、常量 |
| `routes-json/admin.js` | **441** | 16,454 | read 分 2 段读完（1-260 / 261-441），末行 `441: module.exports = router;` | 全路由级中间件、adminUserView、ACTION_LABELS、全部 10 个端点（stats/users list/user detail/status/unlock/reset-password/delete/sessions list/revoke/revoke-sessions/logs） |

辅助取证（只读，非本次交付范围）：`middleware/{auth-json,admin-auth,security}.js`、`models-json/{db,User,Session,UserLog,EmailVerification,Client,AuthorizationCode}.js`、`utils/{crypto,captcha}.js`、`server-json.js`、`server-frontend.js`、`routes/auth.js`(587 行)、`routes-sqlite/auth.js`(504 行)，以及 `public/{index,admin,login}.html` 的相关渲染/调用点。

---

## 4. 局限与后续

1. 未运行服务做动态验证（本轮为静态逐行审计），S1-4 的 CSRF 与 S1-1 的 `.html` 落盘均基于代码路径推导，建议补两个 PoC：`<img src=".../api/auth/oauth/login?code=...">`、`filename="x.html"` + `Content-Type: image/png` 上传后访问静态路径。
2. `routes-json/oauth.js` / `clients.js` 与 `models-json/AuthorizationCode.js`（重放时 `codes.length = 0` 会清空**所有用户**的授权码，属跨用户 DoS）不在本任务范围，建议由对应审计员覆盖。
3. 三套实现的差异只做了端点/校验/错误码/会话语义层面；数据层并发（整文件读改写、`getNextId` 撞号）建议由存储层审计统一出结论。
4. 修复优先级建议：S1-1/S1-2/S1-4/S1-3（先补统一的状态校验与上传/GET 签发会话）→ S2-7/S2-8/S2-9（管理员面）→ 其余。

# 后端基础设施（入口/配置/中间件/工具/文档）审计报告

审计人: core-auditor ｜ 范围: 26 个文件、共 1678 行（逐行读完，无一跳读）
审计方式: 纯静态阅读 + 依赖实装核对（node_modules / package.json）、git 跟踪状态核对；未运行任何源码，未改动任何源码。

## 0 覆盖清单

| 文件 | 行数 | 结论 |
|---|---|---|
| server.js | 46 | MySQL 入口；CORS 源写错、无限流/无 helmet、错误处理兜底不全 |
| server-sqlite.js | 34 | SQLite 入口；无 cors/无 helmet/无限流/无错误中间件；依赖缺失无法启动 |
| server-json.js | 130 | 事实主入口，安全装配最完整；信任代理开关与前端代理实际部署冲突 |
| server-frontend.js | 45 | 静态 + /api 反代；抹 Cookie Domain、注入 XFF 未配 trust proxy |
| start-all.js | 39 | 双进程启动器；无人引用、未入库、无崩溃重启、就绪靠 800ms 猜 |
| config/database.js | 15 | MySQL 连接池；密码回退空串、无连接校验/超时 |
| config/database-sqlite.js | 99 | SQLite 连接 + 五表 DDL；require 未声明依赖、未开外键、路径写死 |
| middleware/auth.js | 36 | MySQL 鉴权；async 无 try/catch（进程崩溃面）、废弃 import |
| middleware/auth-json.js | 30 | JSON 鉴权；缺 status 禁用账号校验（与 MySQL 版不一致） |
| middleware/auth-sqlite.js | 30 | SQLite 鉴权；与 auth-json 逐行重复（仅变量名不同） |
| middleware/admin-auth.js | 41 | 管理员校验；身份来自环境变量白名单，权限模型脆弱 |
| middleware/security.js | 77 | 限流 + CAPTCHA 中间件；样板重复、max 已 deprecated |
| utils/crypto.js | 58 | bcrypt/随机 token/验证码；可用，注释与实际不符 |
| utils/jwt.js | 78 | JWT 封装；密钥硬回退 S0，三个函数全库无调用方（死代码） |
| utils/captcha.js | 87 | 自研内存数学验证码；可自动求解、多实例失效 |
| utils/email.js | 116 | SMTP 单例 + 模板；模块加载即建 transport、日志打收件人 |
| utils/image-to-base64.js | 17 | 图标转 base64；每封信同步读盘、失败留空 img |
| package.json | 37 | 依赖清单；缺 better-sqlite3、start 脚本与部署文档不符 |
| .env.example | 41 | 变量模板；含代码从未读取的项（SITE_* 语义被两处误用） |
| .env | 24 | 明文真实凭据；JWT_SECRET 为占位值，等于线上可直接伪造 token |
| README.md | 91 | 功能/结构说明；默认端口、目录结构、双令牌、不含 .env 四处不符 |
| DEPLOYMENT.md | 357 | 部署为主；端口、邮件标题、PM2 建议与代码冲突 |
| DATABASE_SETUP.md | 97 | MySQL 安装排障；与代码无冲突，纯操作指引 |
| .gitignore | 45 | 重复条目、忽略全部媒体、未忽略 *.db |
| backend.log | 5 | 启动横幅快照（运行产物） |
| frontend.log | 3 | 启动横幅快照（运行产物） |

行数以 read 工具返回的总行数为准（`Total lines`）；与 PowerShell `Get-Content` 的差异来自换行符/BOM 计数方式，不影响阅读完整性。

## 1 发现（S0 阻断 / S1 高 / S2 中 / S3 低）

### [S0-01] JWT 密钥硬编码回退，且当前 .env 用的正是那个公开占位值 → OAuth access_token 可任意伪造
- 位置: utils/jwt.js:5（使用点 40、49）；.env:15
- 问题: 密钥 `process.env.JWT_SECRET || 'your-secret-key-change-in-production'` 无任何长度/存在性校验、无启动即中止；而 `.env` 里的 JWT_SECRET 与 `.env.example` 的示例占位值完全一致（未替换）。
- 影响: 任何人都能用公开默认密钥自签 `{sub, aud, scope, iss}` 的 JWT，直接打 `GET /api/oauth/userinfo` 冒充任意用户 ID（routes-json/oauth.js:249-250 只做验签）。这不是理论风险：当前配置下 OAuth 授权码体系的身份完全可伪造。
- 建议: 启动时强校验（缺失/长度<32/等于示例值 → `process.exit(1)`）；`jwt.verify` 显式限定 `algorithms: ['HS256']` 与 `issuer`；`.env` 立刻换随机 32 字节密钥。
- 证据:
```js
// utils/jwt.js:5
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
// :34-40 签发的就是这把密钥
return jwt.sign({ sub: String(userId), aud: clientId, scope, iss: OAUTH_ISSUER,
    jti: crypto.randomBytes(16).toString('hex') }, JWT_SECRET, { expiresIn: exp });
```

### [S1-01] middleware/auth.js 是 async 中间件却无 try/catch，Promise 拒绝会直接打死进程
- 位置: middleware/auth.js:5-33
- 问题: Express 4 不接管 async 中间件返回的 rejected Promise；Node ≥15 默认 `--unhandled-rejections=throw`（本机 v24.16.0）。任何一次 DB 抖动（连接池满、MySQL 掉线）就是未捕获拒绝。
- 影响: 单次数据库异常 → MySQL 版整个认证服务进程退出（不是 500，是宕机）；全库无 `unhandledRejection` 兜底，见 S2-01。
- 建议: `try { … } catch (e) { next(e) }` 包住，或换 express-async-errors；同时补进程级 `unhandledRejection` 日志。
- 证据:
```js
async function authMiddleware(req, res, next) {
    const token = req.cookies?.session_token || req.headers['authorization']?.replace('Bearer ', '');
    if (!token) { return res.status(401).json({ success: false, message: '未登录' }); }
    const session = await Session.findBySessionToken(token);   // 抛错 → 无人接
    ...
    next();
}   // 全函数无 try/catch, 无 next(err)
```

### [S1-02] TRUST_PROXY=false + 前端代理注入 x-forwarded-for → 全站共用一个限流桶、真实 IP 丢失
- 位置: server-json.js:23-29；server-frontend.js:32-37；.env:6
- 问题: 前端代理把客户端 IP 写进 `x-forwarded-for`，但后端 `trust proxy` 关闭（`.env TRUST_PROXY=false`），于是 Express 的 `req.ip` 恒为代理地址 127.0.0.1。
- 影响: express-rate-limit 默认按 `req.ip` 计数 → 全站 60 次/分钟、登录 10 次/分钟的**全局**配额。任何人 10 次错误登录/分钟即可把所有人的登录锁死（自伤式 DoS）；反过来按 IP 的账户锁定、审计日志 IP 全部失效，日志里 100% 是 127.0.0.1。
- 建议: 前端代理场景必须 `TRUST_PROXY=1`（仅信任本机一跳），并在文档里把它从“可选”改成“经 server-frontend 部署时必填”；或后端直接读 `x-forwarded-for` 首个值并配 `trust proxy` 严格跳数。
- 证据:
```js
// server-frontend.js:32-37
onProxyReq: (proxyReq, req, res) => {
    const clientIp = req.ip || req.connection.remoteAddress;
    if (clientIp) { proxyReq.setHeader('x-forwarded-for', clientIp); }
},
// server-json.js:23 —— 只有显式为 true/数字才生效, 'false' 直接跳过
if (process.env.TRUST_PROXY) { ... app.set('trust proxy', 1) ... }
```

### [S1-03] better-sqlite3 既未声明也未安装，SQLite 版根本起不来
- 位置: config/database-sqlite.js:1；package.json:22-36
- 问题: 代码 `require('better-sqlite3')`，`package.json` 依赖列表里没有它，`node_modules/better-sqlite3` 不存在（已实测 NOT INSTALLED）。
- 影响: `node server-sqlite.js` 第一行 `MODULE_NOT_FOUND` 立即退出；README/部署文档宣称“三套存储按部署环境自由切换”是假的，实际上只有 MySQL 与 JSON 可用（而 MySQL 版又缺安全装配，见 S1-08）。
- 建议: 补 `"better-sqlite3": "^11"`（需编译，建议标记 optional 并给出失败提示）；或直接删除 SQLite 这套实现（见第 2 节）。
- 证据:
```js
// config/database-sqlite.js:1
const Database = require('better-sqlite3');   // ← 未安装
// package.json:22-36 依赖: bcryptjs cookie-parser cors dotenv express
//   express-rate-limit express-validator helmet http-proxy-middleware
//   jsonwebtoken multer mysql2 nodemailer   —— 无 better-sqlite3
```

### [S1-04] MySQL 入口把“站点域名”当浏览器 Origin 用，跨域请求必然全被拒
- 位置: server.js:12-18；.env:11-12
- 问题: CORS 白名单取 `SITE_AZAPP_DOMAIN`/`SITE_AZKPOP_DOMAIN`，而这两个变量的值是裸域名（`azapp.com`）；浏览器 Origin 带 scheme（`https://azapp.com`），`cors` 的数组匹配是精确字符串比较。
- 影响: 任何真实浏览器的跨域请求都不匹配 → 无 `Access-Control-Allow-Origin` → 前端拿不到响应；同时 `SITE_*` 在 server-json 里完全不被读取，同名变量在两套入口中语义不同，运维改一处坏另一处。
- 建议: 统一为 `CORS_ORIGINS`（带 scheme 的完整源）单一来源，`SITE_*` 只用于业务展示/日志；server.js 复用 server-json 的 origin 回调函数。
- 证据:
```js
// server.js:12-18
app.use(cors({
    origin: [
        process.env.SITE_AZAPP_DOMAIN || 'http://localhost:3001',   // 值形如 azapp.com
        process.env.SITE_AZKPOP_DOMAIN || 'http://localhost:3002'
    ],
    credentials: true
}));
```

### [S1-05] npm start 只起前端，start-all.js 无人引用且未入库 → 照 README 启动后所有 API 502
- 位置: package.json:7-12；start-all.js:1-39
- 问题: `"start": "node server-frontend.js"`（`dev` 同一条），启动器 `start-all.js` 在 package.json / README / DEPLOYMENT 中零引用，且 `git status` 显示它尚未被跟踪（`?? start-all.js`）。
- 影响: 用户按 README 敲 `npm start` → 3001 有页面、8001 无后端 → 登录/注册全部代理 ECONNREFUSED（代理无错误处理，见 S3-01）；`npm start` 与 `npm run dev` 是同一动作，语义混乱。双进程编排事实不存在。
- 建议: `"start": "node start-all.js"` 并把 start-all.js 纳入版本控制；或删掉 start-all.js，改文档要求两个终端分别启动（二选一，别留两套）。
- 证据:
```json
// package.json:6-13
"scripts": {
  "start": "node server-frontend.js",
  "start:backend": "node server-json.js",
  "start:frontend": "node server-frontend.js",
  "dev": "node server-frontend.js",
```
```js
// start-all.js:26-29（无人调用）
const backend = start('backend', 'server-json.js');
setTimeout(() => { start('frontend', 'server-frontend.js'); }, 800);
```

### [S1-06] 前端代理把 Cookie 的 Domain 抹成空 → DEPLOYMENT.md 的“父域名单点登录”实际不成立
- 位置: server-frontend.js:31；DEPLOYMENT.md:38-64、168-171；.env:7
- 问题: `cookieDomainRewrite: { '*': '' }` 会把后端 `Set-Cookie` 里的 `Domain=.your-domain.com` 改写为空（host-only）。而部署文档整整一节（三、跨站登录态实现）要求用父域名 Cookie 让 `azapp.x.com` 与 `azkpop.x.com` 共享会话。
- 影响: 按文档配置 `COOKIE_DOMAIN=.your-domain.com` 后，经 3001 代理下发的 Cookie 仍只属于当前主机 → 双站 SSO 失效，且表现为“登录成功但另一站未登录”的难查故障。当前 `.env` 里 `COOKIE_DOMAIN` 为空，说明线上也确实没有跨子域共享。
- 建议: 删除 `cookieDomainRewrite`（让后端 Cookie 策略单一权威），或改为 `{[BACKEND_HOST]: COOKIE_DOMAIN}` 显式映射；同步修正文档，写明“同父域 SSO 依赖 COOKIE_DOMAIN 且代理不得改写”。
- 证据:
```js
// server-frontend.js:27-31
app.use(createProxyMiddleware({
    target: BACKEND_URL,
    changeOrigin: true,
    pathFilter: '/api',
    cookieDomainRewrite: { '*': '' },   // ← Domain 被清空
```
```env
# DEPLOYMENT.md:57 要求
COOKIE_DOMAIN=.your-domain.com
```

### [S1-07] .env 内存有真实生产凭据（DB 口令 / SMTP 授权码 / 管理员邮箱），与 README 的承诺相反
- 位置: .env:10、14、21（值一律不抄录）；README.md:83
- 问题: 该文件包含数据库 root 口令、邮箱 SMTP 授权码、管理员账号等**真实可用**凭据，明文落在仓库工作区；README:83 声称“仓库中**不包含** .env”。
- 影响: 已核验 `.env` 未被 git 跟踪（`git ls-files` 不含，`.gitignore:2,10` 命中），因此当前不是已提交泄露；但一次 `git add -f` / 打包分享 / 备份即造成凭据外泄，而授权码与 root 口令属于“泄露即需轮换”的等级。历史提交 `ebb63ce "…移除媒体文件与密钥配置"` 提示曾经清理过密钥，历史中是否仍有残留**待验证**（`git log -S` 全历史扫描未做）。
- 建议: 立即轮换 DB 口令与 SMTP 授权码（既然已明文落盘），改用 `.env.local`/密钥管理；加 pre-commit 钩子（gitleaks）扫描；README 措辞改为“工作区当前存在 .env，未入库，禁止提交”。
- 证据:
```env
# .env（值已脱敏，仅示键与隐患类型）
SMTP_USER=<真实邮箱>       # :13
SMTP_PASS=<16位真实授权码> # :14
JWT_SECRET=<与 .env.example 占位值相同>  # :15
DB_PASSWORD=<真实口令>     # :21
ADMIN_ACCOUNTS=<个人邮箱>  # :10
```

### [S1-08] 三套入口的安全装配完全不对齐：MySQL / SQLite 版无限流、无 helmet、无 404
- 位置: server.js:1-46、server-sqlite.js:1-34 对比 server-json.js:31-64
- 问题: helmet、CORS 回调白名单、`apiLimiter`、请求日志、413/400 错误分类只存在于 server-json.js。`server.js` 有 cors+错误兜底但无 helmet/限流；`server-sqlite.js` 连 cors 和错误中间件都没有（Express 默认错误页在非 production 下回 HTML 堆栈）。
- 影响: “换存储实现 = 换安全等级”。选 MySQL 或 SQLite 部署时，`/api/auth/login` 无任何速率限制 → 密码可无限次爆破；4xx/5xx 响应语义也不一致，前端与测试无法统一处理。
- 建议: 把 express 装配抽成 `app-factory.js`（`createApp({ storage })`），三个入口只传存储类型；或按第 2 节合并为单入口。
- 证据:
```js
// server-sqlite.js:11-14 —— 全部装配就这 4 行
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
// 无 cors / 无 helmet / 无限流 / 无错误中间件 / 无 404
```

### [S2-01] 所有入口都没有 uncaughtException / unhandledRejection 兜底，崩溃静默
- 位置: server.js:38-46、server-json.js:101-130、server-sqlite.js:30-34（全库 grep 无 `uncaughtException`/`unhandledRejection`）
- 问题: 定时清理 `setInterval` 有 try/catch，但进程级异常没有任何处理；配合 S1-01 的 async 中间件，等于“数据库抖一下 → 进程死 → 无人知”。
- 影响: 生产可用性无保障；PM2 若未配 auto-restart 就是整站下线。
- 建议: 统一在入口注册两个 handler（记录 + exit(1)，让进程管理器重启），并把 `app.listen` 的 `error`（EADDRINUSE）也处理掉。
- 证据:
```js
// server-json.js:114-122 —— 只有定时任务的 try/catch，没有进程级兜底
setInterval(() => {
    try { Session.deleteExpired(); EmailVerification.cleanupExpired();
          AuthorizationCode.cleanupExpired(); }
    catch (e) { console.error('清理过期数据失败:', e.message); }
}, 60 * 60 * 1000).unref();
```

### [S2-02] 数据库连接静默回退到 root/空口令，且启动不校验连通性
- 位置: config/database.js:4-13
- 问题: `user || 'root'`、`password || ''`、无 `connectTimeout`、无 `charset`、无启动期 `SELECT 1`。连接失败只在首次请求时以 async 拒绝形式暴露（再次踩 S1-01）。
- 影响: 配置错 → 服务“启动成功”横幅照打，第一次登录才 500/崩；字符集未指定，中文昵称在非 utf8mb4 服务端可能乱码（待验证，取决于 MySQL 服务端默认）。
- 建议: 启动时 `await pool.query('SELECT 1')` 并在失败时明确退出；补 `charset: 'utf8mb4_unicode_ci'`、`connectTimeout`；口令缺失直接报错而非空串。
- 证据:
```js
// config/database.js:4-13
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || 'root',        // 静默提权到 root
    password: process.env.DB_PASSWORD || '',    // 静默空口令
    database: process.env.DB_NAME || 'azapp_auth',
    waitForConnections: true, connectionLimit: 10, queueLimit: 0
});
```

### [S2-03] SQLite 版未开外键、库文件路径写死并忽略 DATA_DIR
- 位置: config/database-sqlite.js:6-13、34-63；.gitignore（无 `*.db`）
- 问题: 未执行 `db.pragma('foreign_keys = ON')`，better-sqlite3 默认关闭外键约束 → sessions/user_logs 的 `FOREIGN KEY` 只是文档；`dbPath` 固定为仓库根 `azapp_auth.db`，不认 `DATA_DIR`（JSON 版 models-json/db.js:4-6 认，测试全靠它隔离）。
- 影响: 可写入指向不存在用户的会话（越权面/脏数据）；测试无法隔离，跑一次 SQLite 版就在仓库根留下含密码哈希的 `.db` 文件，而 `.gitignore` 未忽略 `*.db` → 有误提交用户凭据库的风险。
- 建议: 开 pragma；`dbPath` 支持 `DB_PATH || DATA_DIR`；`.gitignore` 加 `*.db`、`*.db-wal`、`*.db-shm`。
- 证据:
```js
// config/database-sqlite.js:6-13
const dbPath = path.join(__dirname, '..', 'azapp_auth.db');  // 忽略 DATA_DIR
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');   // ← 缺 foreign_keys = ON
```

### [S2-04] 管理员身份来自环境变量白名单，且 .env 里白名单是个人邮箱
- 位置: middleware/admin-auth.js:8-24；.env:10
- 问题: `isAdminUser` 先看 `user.role === 'admin' || user.is_admin === true`，再回退到 `ADMIN_ACCOUNTS` 逗号列表。角色判定依赖用户记录上两个“可能不存在”的字段（models-json/User 是否有 role/is_admin **待验证**），实际生效的是环境变量里的邮箱。
- 影响: 提权靠改 .env 文本 + 重启，无审计、无回收流程；`.env` 中该白名单是个人邮箱，一旦该邮箱被注册/被盗即等于管理员；且三套存储的 User 模型字段不一致时会出现“同一账号在 JSON 版是管理员、MySQL 版不是”。
- 建议: 管理员落库（`users.role`）并加唯一迁移，环境变量只做“首个管理员”引导；`isAdminUser` 去掉双字段猜测。
- 证据:
```js
// middleware/admin-auth.js:19-24
function isAdminUser(user) {
    if (!user) return false;
    if (user.role === 'admin' || user.is_admin === true) return true;
    const accounts = getAdminAccounts();
    return accounts.includes(String(user.account || '').toLowerCase());
}
```

### [S2-05] CAPTCHA 是内存数学题：可被脚本 100% 求解、多实例下随机失效、Map 无上限
- 位置: utils/captcha.js:8-13、28-57；routes-json/auth.js:127-129
- 问题: 题目是 1..20 的三则运算，答案空间极小（可直接算出来，无需 OCR/打码平台）；状态存在单进程 `Map` 里，`setInterval` 清理（`.unref()`）；`/api/auth/captcha` 每请求 `this.store.set()` 一条，无单 IP 上限。
- 影响: 对脚本零防护（“CAPTCHA”名存实亡）；DEPLOYMENT.md:196 推荐 PM2，一旦开 cluster/多实例，验证码会在别的 worker 里查不到 → 用户随机“验证码错误”；单机内存可被刷满。
- 建议: 放弃自研数学题；若必须轻量，改为“HMAC 签名题目+答案”（无状态，可多实例，密钥随 JWT_SECRET 轮换），一行 `crypto.createHmac` 即可，代码可少 50 行。
- 证据:
```js
// utils/captcha.js:28-33
generate() {
    const a = crypto.randomInt(1, 20); const b = crypto.randomInt(1, 20);
    const op = ['+', '-', '×'][crypto.randomInt(0, 3)];   // 答案页面上就写着算式
    ...
    this.store.set(captchaId, { answer: String(answer), attempts: 0,
        expiresAt: Date.now() + 5 * 60 * 1000 });        // 单进程内存
```

### [S2-06] 日志含 PII 与完整查询串，且日志文件无轮转
- 位置: server-json.js:67-74；utils/email.js:69；backend.log / frontend.log（均在仓库根）
- 问题: 请求日志打 `req.originalUrl`（含全部 query）与 `req.ip`；邮件服务在 info 级打“验证码邮件已发送至: <收件人邮箱>”；只有 `console.*`，无文件轮转/分级。
- 影响: 邮箱地址属个人信息，随日志长期留存；query 里若出现过一次性 token（OAuth 授权码在 query 中，见 routes-json/oauth.js 的 authorize）会被写进日志，等于把授权码留档。当前 backend.log/frontend.log 是运行产物落在仓库根（已被 `.gitignore:4,15` 忽略，但习惯上仍在工作区）。
- 建议: 收件人邮箱脱敏（`a***@qq.com`）；日志中过滤 `code|token|refresh` 类 query 键；改用 pino/morgan 带轮转，日志目录 `logs/`（已在 .gitignore:14）。
- 证据:
```js
// server-json.js:69-72
res.on('finish', () => {
    const duration = Date.now() - start;
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms ${req.ip}`);
});
// utils/email.js:69
console.log(`验证码邮件已发送至: ${toEmail}`);
```

### [S2-07] CORS 拒绝走 `cb(new Error)` → 变成 500“服务器内部错误”，且无 CORS 响应头
- 位置: server-json.js:46-57、102-111
- 问题: 非法 Origin 时 `cb(new Error('CORS 不允许的源: ' + origin))`，cors 中间件把错误交给全局错误处理器，返回 500 JSON，而不是 403/不设 CORS 头让浏览器自然拦截。
- 影响: 语义错误（客户端请求格式非法 ≠ 服务端故障）；日志被无意义 500 噪声淹没；运维排障时会误判为后端故障。
- 建议: `cb(null, false)`（不设头，浏览器自行阻断）或在错误处理器里识别 CORS 错误返回 403。
- 证据:
```js
// server-json.js:52-53
if (!origin || allowed.includes(origin)) return cb(null, true);
return cb(new Error('CORS 不允许的源: ' + origin));   // → 全局 500 分支
```

### [S2-08] 四个限流器是同一段样板复制四遍，`max` 在 v8 已由 `limit` 取代
- 位置: middleware/security.js:7-46
- 问题: 4 个 limiter 仅 `max` 与 message 不同，其余 6 行逐字重复；`max` 在 express-rate-limit v7 起更名 `limit`（实装 v8.6.1 仍以 `limit: opts.max ?? 5` 兼容，但属 deprecated 用法）。
- 影响: 改一处忘三处（例如团队后来只给 apiLimiter 加 `skipSuccessfulRequests`）；升级到移除 `max` 的版本时静默回落到默认 5 次/分钟。
- 建议: `const makeLimiter = (max, message) => rateLimit({ windowMs: 60e3, limit: max, standardHeaders: true, legacyHeaders: false, message: { success: false, message } });` —— 24 行 → 3 行。
- 证据:
```js
// middleware/security.js:29-35（另 3 个同构）
const registerLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: '注册请求过于频繁,请稍后再试' }
});
```

### [S3-01] server-frontend 注释自称 http-proxy-middleware v4 API，实际依赖 v3
- 位置: server-frontend.js:26；package.json:31
- 问题: 注释写“v4 API”，`package.json` 为 `^3.0.7`，实装 3.0.7（`pathFilter` 是 v3 的选项名）。另外 v3 的 `logger: console` 会持续输出代理调试信息，且代理无 `onError` 处理——后端未起时返回裸 500/ECONNREFUSED。
- 影响: 升级依赖的人按注释去找 v4 行为会踩空；后端未就绪时前端表现为“页面打不开接口”，没有友好降级。
- 建议: 改注释为 v3；补 `onError: (err, req, res) => res.status(502).json({ success:false, message:'后端服务不可用' })`；`logger` 仅在 `NODE_ENV!=='production'` 打开。
- 证据:
```js
// server-frontend.js:26-30
// 将 /api 请求代理到后端(http-proxy-middleware v4 API)   ← 实为 v3
app.use(createProxyMiddleware({
    target: BACKEND_URL, changeOrigin: true, pathFilter: '/api',
```

### [S3-02] 端口与目录结构在 README / DEPLOYMENT / 代码之间三处不一致
- 位置: README.md:57、DEPLOYMENT.md:166、server.js:10、server-json.js:17、.env:1
- 问题: README 说 `node server.js  # MySQL 版，默认 8001`，代码默认是 3000；DEPLOYMENT 给的 `PORT=3000` 与 `.env` 的 8001 冲突；README 目录结构还列出 `config/ # 站点、数据库、邮件等配置`，实际 config/ 只有两个 database 文件。
- 影响: 新环境按文档配 3000，Nginx 反代 3000 却打到 JSON 版的 8001 → 502；或两个入口都读 PORT 导致端口占用。
- 建议: 端口只留一处真源（`.env` + 各入口同一默认值），文档改为引用 `.env.example`，不再复述默认值。
- 证据:
```md
<!-- README.md:57 -->
node server.js              # MySQL 版，默认 8001
```
```js
// server.js:10
const PORT = process.env.PORT || 3000;   // 默认 3000
```

### [S3-03] 邮件标题与模板文案不一致（ACAPP vs Azapp）
- 位置: DEPLOYMENT.md:133；utils/email.js:63、61
- 问题: 文档写标题【ACAPP 账号验证码】，代码是【Azapp 账号验证码】，发件人显示名为“Azapp 账号系统”。
- 影响: 用户按文档做关键字过滤/白名单会漏信；品牌名混乱。
- 建议: 统一为 Azapp，抽到常量并与文档同步。
- 证据:
```md
<!-- DEPLOYMENT.md:133 -->
- 标题：【ACAPP 账号验证码】
```
```js
// utils/email.js:61-63
from: `"Azapp 账号系统" <${process.env.SMTP_USER}>`,
subject: '【Azapp 账号验证码】',
```

### [S3-04] utils/crypto.js 注释与实际输出不符（“128 位 hex”）
- 位置: utils/crypto.js:27-30
- 问题: 注释称“默认 64 字节，输出 128 位 hex”，实现是 `generateToken(length = 32)` → 32 字节 → 64 个 hex 字符。
- 影响: 阅读者按 128 字符长度估算熵/字段宽度（DB 列宽、Cookie 头大小）会错；安全强度实际 256 bit（够用），但注释误导。
- 建议: 改注释为“默认 32 字节 → 64 hex 字符（256 bit）”。
- 证据:
```js
// utils/crypto.js:26-31
/** 生成随机 token(默认 64 字节,输出 128 位 hex) */
function generateToken(length = 32) {
    return crypto.randomBytes(length).toString('hex');
}
```

### [S3-05] 每封验证码邮件都同步读盘转 base64，失败时留下空的 `<img src="">`
- 位置: utils/image-to-base64.js:6-15；utils/email.js:82-88
- 问题: `imageToBase64()` 在 `getEmailTemplate` 里逐封调用，`readFileSync` 阻塞事件循环（图标 ~几十 KB）；读取失败返回 `''`，模板仍拼出 `src=""`。
- 影响: 高并发发码时同步 IO 拖慢整站；图标缺失时邮件显示破图（且 README:91 说明 icon.png 已从仓库移除 → 线上默认就是破图）。
- 建议: 模块级 `const LOGO = imageToBase64()` 只算一次；失败时返回内联的文字品牌，不要留空 `src`。
- 证据:
```js
// utils/image-to-base64.js:6-14
function imageToBase64() {
    try {
        const imageBuffer = fs.readFileSync(imagePath);   // 每封信一次同步读
        return `data:image/png;base64,${imageBuffer.toString('base64')}`;
    } catch (err) { console.warn('读取 logo 图标失败，使用纯文本邮件:', err.message); return ''; }
}
```

### [S3-06] .gitignore 重复条目、全量忽略媒体、漏掉数据库文件
- 位置: .gitignore:1-45
- 问题: `node_modules/`、`.env`、`*.log` 各出现两次（1,13 / 2,10 / 4,15）；`*.png *.ico *.jpg …` 全被忽略，导致 `public/icon.png` 无法正常纳入版本控制（README:91 说“自行放一张同名图片即可”——但 git 会无条件忽略它）；没有任何 `*.db` 规则（对应 S2-03）。
- 影响: 想补回图标必须 `git add -f`，新人不明所以；SQLite 库文件（含密码哈希）随时可能被误提交。
- 建议: 去重；媒体忽略改为只忽略 `public/uploads/`、产物目录；补 `*.db`、`*.db-shm`、`*.db-wal`。
- 证据:
```gitignore
# .gitignore:1-15（节选，重复项加注）
node_modules/
.env
*.log
...
.env        # 重复
node_modules/  # 重复
logs/
*.log       # 重复
```

### [S3-07] 基础设施层零单元测试
- 位置: package.json:13（test 链）、test/（只有 6 个 HTTP 集成脚本）
- 问题: `utils/jwt`、`utils/captcha`、`utils/crypto`、`middleware/*`、`config/*` 没有任何直接测试；现有测试必须拉起真实服务、依赖 `DATA_DIR` 隔离，且不覆盖 MySQL/SQLite 入口。
- 影响: 上述 S0/S1（密钥回退、限流退化、CAPTCHA 多实例、Cookie Domain）都落在测试盲区——修了也没回归保护。
- 建议: 先补 3 个零依赖断言测试：`JWT_SECRET` 缺失即抛、`captcha.verify` 三次失败即失效、`isAdminUser` 白名单匹配。
- 证据:
```json
// package.json:13
"test": "node test/functional.js && node test/oauth.js && node test/profile.js && node test/avatar.js && node test/split.js && node test/admin.js"
```

### [S3-08] 运行产物 backend.log / frontend.log 留在工作区
- 位置: backend.log:1-5、frontend.log:1-3
- 问题: 两文件只是启动横幅快照，非源码；已被 `.gitignore:4,15` 忽略，但仍在项目根。
- 影响: 轻微噪声；若有人 `git add -f` 或打包会带上（当前内容无敏感信息）。
- 建议: 删除，或改为 `logs/` 目录 + 运行期生成。

## 2 过度设计（可删/可合并，按可删行数排序）

- **delete** `start-all.js` 整文件（39 行）——要么让它成为唯一入口（改 package.json），要么删掉；现在两套编排都不完整。
- **delete** 三入口合并为单入口 + `STORAGE` 环境变量（`server.js` 46 + `server-sqlite.js` 34 行 → 保留 1 个 app 装配函数），预计净删 **60~70 行**，同时消灭 S1-04/S1-08 的全部配置漂移。
- **delete** `utils/jwt.js` 的 `generateAccessToken` / `generateRefreshToken` / `verifyToken`（含导出与文档示例，约 **20 行**）——全库 grep 无任何调用方，会话实际用的是 `utils/crypto.generateToken` 的随机 opaque 令牌。
- **shrink** `config/database-sqlite.js` 的 5 段 `CREATE TABLE IF NOT EXISTS`（18-92 行，约 **75 行**）——项目已有 `migrations/` 目录与 `database_schema.sql`，DDL 应归 migrations，模块加载即建表是隐藏副作用（import 就写盘）。
- **shrink** `middleware/auth-json.js` 与 `middleware/auth-sqlite.js` 逐行同构（各 30 行）——按 S1-08 的 app-factory 传 Model 进来，删 **约 28 行**。
- **delete** `utils/captcha.js` 的 `store`/`cleanup`/`setInterval` 有状态设计（约 **30 行**）——改无状态 HMAC 题目+答案，可多实例、无内存增长。
- **shrink** `middleware/security.js` 4 个 limiter（7-46，**24 行**）→ 工厂函数 3 行，净删 **约 20 行**。
- **yagni** `middleware/auth.js:1` 未使用的 `verifyToken` import（1 行）。
- **yagni** `.env.example` 的 `COOKIE_DOMAIN/COOKIE_SECURE/COOKIE_SAME_SITE` 三行——当前代理会改写 Domain、且没有任何集中 cookie 选项模块；先决定 cookie 策略单一真源，再去留。
- **native** `utils/crypto.js` 的 `hashVerificationCode` 保留（`crypto.createHash` 一行，无需换库）；**stdlib 已到位，别引入第三方 captcha/jwt 封装**。

## 3 一致性 / 缺口

### 3.1 三套入口能力矩阵（代码事实）

| 能力 | server.js (MySQL) | server-sqlite.js | server-json.js |
|---|---|---|---|
| helmet | ✗ | ✗ | ✓ (CSP 关闭) |
| CORS 白名单 | ✓ 但源写错（S1-04） | ✗ | ✓ 回调式 |
| 速率限制 | ✗ | ✗ | ✓ apiLimiter |
| CAPTCHA | ✗ | ✗ | ✓ |
| 请求日志 | ✗ | ✗ | ✓ (含 PII) |
| 404 JSON | ✗ | ✗ | ✓ |
| 错误中间件 | ✓ 简版 | ✗ | ✓ 分类 |
| trust proxy | ✗ | ✗ | ✓ 但默认关 |
| OAuth 路由 | ✗ | ✗ | ✓ |
| 默认端口 | 3000 | 3000 | 8001 |

→ 结论：只有 JSON 版是“完整产品”，另两套是半成品，而文档把三者描述为等价可选。

### 3.2 依赖清单与代码实际使用

| 依赖 | 声明 | 实际使用 | 结论 |
|---|---|---|---|
| helmet | ✓ | 仅 server-json.js:32 | 部分使用（另两入口无防护） |
| express-validator | ✓ | routes/routes-json/routes-sqlite 全部 | 一致 |
| mysql2 | ✓ | 仅 config/database.js:1（经 models/ 传递） | 一致 |
| better-sqlite3 | ✗ | config/database-sqlite.js:1 | **缺失，SQLite 版不可启动（S1-03）** |
| multer | ✓ | 仅 routes-json/auth.js（头像上传） | 一致但仅 JSON 版有头像上传 |
| http-proxy-middleware | ✓ | 仅 server-frontend.js:7 | 一致 |
| bcryptjs | ✓ | utils/crypto.js:1（三套通用） | 一致 |
| jsonwebtoken | ✓ | utils/jwt.js（仅 OAuth access token 真用） | 声明大于使用 |

### 3.3 文档与实现不符（逐条）

1. README:10「JWT 双令牌 access + refresh」—— 实际 refresh_token 是 `crypto.randomBytes` 的 opaque 字符串（routes 侧 `res.cookie('refresh_token', …)`），JWT 只用于 OAuth access token；`generateAccessToken/generateRefreshToken` 是死代码（S0/S1 之外的一致性问题）。
2. README:14「三套存储自由切换」—— SQLite 版因缺依赖无法启动（S1-03）。
3. README:30-48 目录结构 —— `config/ # 站点、数据库、邮件等配置` 不成立（实际只有 2 个 database 文件）；`middleware/ # 鉴权 / 错误处理中间件` 无错误处理中间件。
4. README:57 默认端口 8001 vs server.js:10 的 3000（S3-02）。
5. README:83「仓库中不包含 .env」—— 工作区存在 .env 且含真实凭据（S1-07）。
6. DEPLOYMENT.md:38-64 + 168-171 父域名 Cookie 共享 —— 被 server-frontend.js:31 的 `cookieDomainRewrite` 抹掉（S1-06）；且 `.env COOKIE_DOMAIN` 为空。
7. DEPLOYMENT.md:166 `PORT=3000` 与 `.env:1` 的 8001 冲突。
8. DEPLOYMENT.md:133 邮件标题 ACAPP vs 代码 Azapp（S3-03）。
9. DEPLOYMENT.md:194-196 推荐 PM2 —— 未提供 ecosystem 配置；且 PM2 cluster 会打断内存 CAPTCHA（S2-05）。
10. DEPLOYMENT.md:327-331「同一邮箱 60 秒内只能发送一次 / 验证后立即删除」—— 前者需 routes 侧反查，后者与 `hashVerificationCode` 存储方式需对照 routes 实现（**待验证**，超出本 scope）。
11. DEPLOYMENT.md:321「SQL 注入防护：使用参数化查询，已内置」—— models/ 与 models-sqlite/ 属实（参数化 prep/execute），但 `mysql2` 未指定 charset（S2-02）。

### 3.4 缺口

- 无 `app-factory`：三个入口各自 repeat 装配，安全能力漂移（S1-08）。
- 无配置层：环境变量散读 53 处（全 `.js` grep `process.env`），无 schema/无默认值收敛/无启动校验（JWT_SECRET 是其中最严重的一例）。
- 无 `uncaughtException`/`unhandledRejection`/`listen error` 处理（S2-01）。
- 无 `.env` 校验脚本与密钥扫描钩子（S1-07）。
- 无基础设施单元测试（S3-07）。
- 无 healthcheck 深度探针：`/api/health` 恒返回 `success: true`，不检查 DB/存储可用性（server-json.js:82-89）。

## 4 逐文件备注（职责 / 可疑点 / 是否死代码）

- **server.js** — MySQL 入口：cors+json+cookie+static+auth 路由。可疑：CORS 源取自裸域名、无 helmet/限流/404/trust proxy。非死代码（`npm run start:mysql` 可达）。
- **server-sqlite.js** — SQLite 入口：仅静态+auth 路由。可疑：无 cors/helmet/限流/错误中间件；依赖缺失。**事实死代码**（起不来）。
- **server-json.js** — JSON 入口（事实主入口）：装配最全，含 OAuth/clients/admin 路由与定时清理。可疑：TRUST_PROXY 默认关、请求日志含 PII、CORS 拒绝走 500。
- **server-frontend.js** — 静态服务 + /api 反代。可疑：抹 Cookie Domain、XFF 注入但后端不信任、无 onError、注释版本错。非死代码（`npm start` 主体）。
- **start-all.js** — 双进程编排。可疑：800ms 猜就绪、无重启/无退出码传播、SIGINT 才 kill。**未被引用且未入库 → 死代码**。
- **config/database.js** — mysql2 连接池。可疑：root/空口令静默回退、无 charset/超时/启动校验。被 models/ 使用。
- **config/database-sqlite.js** — better-sqlite3 连接 + 建表 + 默认站点。可疑：缺依赖、未开外键、路径写死、import 即写盘。被 models-sqlite/ 使用但整体不可达。
- **middleware/auth.js** — MySQL 鉴权（cookie/Bearer → session → user → status）。可疑：async 无 try/catch；`verifyToken` import 未用。在用（routes/auth.js:9）。
- **middleware/auth-json.js** — JSON 鉴权（cookie → session → expires）。可疑：无 user.status 禁用校验（与 MySQL 版不一致）。在用（多处）。
- **middleware/auth-sqlite.js** — 与 auth-json 逐行同构。可疑：重复实现、同缺 status 校验。在用但整链不可达。
- **middleware/admin-auth.js** — 管理员白名单中间件。可疑：身份来自环境变量、双字段猜测 role/is_admin。在用（routes-json/admin.js:7）。
- **middleware/security.js** — 4 限流器 + CAPTCHA 中间件。可疑：样板重复、`max` deprecated。在用（仅 JSON 链）。
- **utils/crypto.js** — bcrypt 哈希/随机 token/6 位验证码/验证码哈希。可疑：注释 128 位 hex 不符。三套通用，非死代码。
- **utils/jwt.js** — JWT 签发/校验 + OAuth token 响应。可疑：密钥硬回退 S0。仅 `generateOAuthAccessToken/buildOAuthTokenResponse/verifyOAuthAccessToken` 有调用方，**其余 3 函数死代码**。
- **utils/captcha.js** — 内存数学验证码服务。可疑：可自动求解、多实例失效、Map 无上限。在用（routes-json/auth.js:127）。
- **utils/email.js** — SMTP 单例 + 验证码邮件模板。可疑：模块加载即建 transport、日志打收件人、每封同步读图标。在用。
- **utils/image-to-base64.js** — 图标转 data URI。可疑：无缓存、失败返回 ''。在用（仅 email.js）。
- **package.json** — 依赖与脚本。可疑：缺 better-sqlite3；`start/dev/start:frontend` 三条同义；test 只覆盖 HTTP。非死配置。
- **.env.example** — 变量模板。可疑：`SITE_*` 被当作 CORS 源误用、`COOKIE_*` 与代理改写冲突。模板本身有用。
- **.env** — 本地真实配置（未入库）。可疑：明文真实凭据 + JWT_SECRET 未替换（S0-01/S1-07）。**不应入库、不应留存原值**。
- **README.md** — 功能/结构/环境变量概览。可疑：双令牌、三存储、默认端口、目录结构、不含 .env 五处与实现不符。
- **DEPLOYMENT.md** — 架构/Cookie/邮件/部署/Nginx/API/安全建议。可疑：父域 Cookie 方案与代理实现冲突、端口 3000、邮件标题 ACAPP、PM2 无配置。
- **DATABASE_SETUP.md** — MySQL 安装与排障（ECONNREFUSED ::1:3306）。可疑：无；与代码无冲突，纯指引。
- **.gitignore** — 忽略规则。可疑：重复条目、全量忽略媒体、漏 `*.db`。
- **backend.log** — 后端启动横幅快照（5 行，无敏感信息）。运行产物，建议删除。
- **frontend.log** — 前端启动横幅快照（3 行）。运行产物，建议删除。

---

### 统计

| 级别 | 数量 | 编号 |
|---|---|---|
| S0 阻断 | 1 | S0-01 |
| S1 高 | 8 | S1-01 ~ S1-08 |
| S2 中 | 8 | S2-01 ~ S2-08 |
| S3 低 | 8 | S3-01 ~ S3-08 |
| 合计 | 25 | — |

修复优先级建议：S0-01（换密钥 + 启动校验）→ S1-02（TRUST_PROXY，一行环境变量即可止血）→ S1-01（try/catch）→ S1-05/S1-07（启动与凭据）→ 其余按第 2 节的“合并三入口”一次性消解。

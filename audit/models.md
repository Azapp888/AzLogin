# 数据模型层（三套存储实现 + schema/migrations/data）审计报告

审计人: models-auditor ｜ 范围: 22 个代码/数据文件 + 2 个 SQL 文件（共 24 个），1886 行（逐行读完，无一跳读）
审计方式: 纯静态阅读（read 工具读到 `Total lines`）+ 对配置/工具/调用点的交叉核对；用 Node 复现了 `JSON.stringify(Promise)`→`{}`、`better-sqlite3` 依赖缺失、bcryptjs cost-12 实测耗时三项关键推断；未运行任何业务源码，未改动任何源码。

## 0 覆盖清单

| 文件 | 行数 | 结论 |
|---|---|---|
| models/User.js | 83 | MySQL 用户模型；INSERT 引用 schema 不存在的 birthday/gender，按文档装库后注册必炸（S1-03） |
| models/Session.js | 77 | MySQL 会话模型；无 refresh_expires_at/revoked 概念，deleteExpired 会掐死仍可刷新的会话（S2-01） |
| models/EmailVerification.js | 107 | MySQL 验证码模型；明文存储、无尝试上限、verify 消费后不删除 → 6 位码可枚举（S1-02） |
| models/UserLog.js | 22 | MySQL 日志模型；仅 2 个方法，`LIMIT ?` 用 execute 绑定（S3-09） |
| models-json/db.js | 61 | JSON 存储引擎；无锁全量重写、固定 .tmp 名、解析失败静默归零（S0-01）；id 分配器读-改-写（冲突痕迹见 user_logs.json） |
| models-json/User.js | 201 | JSON 用户模型（事实主实现）；锁定/分页/状态/删除只有这里有；create 夹在 await 之间导致唯一性失守（S1-05） |
| models-json/Client.js | 127 | OAuth 客户端模型；SQL 侧完全无对应实现；自带重复 bcrypt 封装（S3-02） |
| models-json/AuthorizationCode.js | 105 | 授权码模型；重放分支清空**全部**授权码（S1-06） |
| models-json/EmailVerification.js | 118 | JSON 验证码模型（最严实现）；哈希 + 5 次上限 + 一次性，与 SQL 版语义三态（S1-02） |
| models-json/OAuthAuthorization.js | 83 | 授权记录模型；SQL 侧无对应；listByUserId 逐条回读 clients.json（S3-05） |
| models-json/Session.js | 105 | JSON 会话模型；双 TTL + revoked，唯一实现"refresh 未过期则保留"的语义（S2-01） |
| models-json/UserLog.js | 59 | JSON 日志模型；list/countByAction 只有这里有；每条日志重写整个文件（S1-08） |
| models-sqlite/User.js | 72 | SQLite 用户模型；无锁定字段、无 birthday/gender（S2-02） |
| models-sqlite/Session.js | 63 | SQLite 会话模型；把 Date 直接绑进 better-sqlite3 必抛 TypeError（S1-04） |
| models-sqlite/EmailVerification.js | 56 | SQLite 验证码模型；明文 + 无尝试上限 + 不删（S1-02） |
| models-sqlite/UserLog.js | 20 | SQLite 日志模型；与 MySQL 版逐行同构 |
| database_schema.sql | 91 | MySQL 表结构；缺 birthday/gender/锁定字段/三张 OAuth 表；code 列宽与哈希方案冲突（S2-05/S2-06） |
| migrations/add_user_birthday_gender.sql | 4 | 唯一迁移脚本；非幂等、无版本表、无任何代码/文档引用（S1-03/S2-08） |
| data/users.json | 30 | **运行数据**：主账号 password_hash 是 `{}`（S1-01）；含 bcrypt 哈希与真实邮箱（S1-07） |
| data/sessions.json | 44 | **运行数据**：3 组明文 session_token + refresh_token（S1-07） |
| data/clients.json | 46 | **运行数据**：2 个 client_secret 的 bcrypt 哈希，cost 一 10 一 12（S1-07/S3-06） |
| data/authorization_codes.json | 1 | 空数组；重启即空，与"DB 保留"语义不同（S3-07） |
| data/email_verifications.json | 1 | 空数组；同上 |
| data/user_logs.json | 310 | **运行数据**：26 条日志里出现**两个 `id`: 1**（id 冲突痕迹，S0-01）+ 真实邮箱/IP（S1-07） |

行数以 read 工具返回的 `Total lines` 为准（与 `Get-Content` 的差异来自换行符/BOM 计数方式）。

## 1 发现（S0 阻断 / S1 高 / S2 中 / S3 低）

### [S0-01] JSON 存储层无锁全量重写 + 解析失败静默归零：主存储可能静默全损，且 id 冲突已留下痕迹
- 位置: models-json/db.js:17-30、35-40、43-50；痕迹 data/user_logs.json:3-31
- 问题: 所有模型都是「`readData()` 全量读 → 内存改 → `writeData()` 全量回写」，无锁、无版本号、无 CAS、无 fsync、**无备份**；写临时文件用固定名 `<file>.json.tmp`（同一集合的并发写者共用同一路径）；最致命的是 `readData` 把 JSON 解析异常吞掉返回 `[]`（db.js:26-29）——"文件损坏"被当成"空库"，下一次任意写入就用空数组覆盖整个文件。id 分配同样是"读文件取 max+1 再写"，db.js:43-45 的注释自述历史上正是因为**启动时缓存 ID 计数器导致冲突**才改成现在这样，而 data/user_logs.json 里仍留着两个 `"id": 1`（第 3 行与第 23 行），说明这类冲突真实发生过（哪一版、单进程还是多进程所致，**待验证**）。
- 影响: (1) 单次崩溃/断电/杀毒软件锁文件造成文件截断 → 下次读取返回 `[]` → 下次写入静默清空该集合，**没有备份可恢复**（users.json 清空 = 全站账号丢失），这是本条给 S0 的唯一理由；(2) 两个进程共用 data/（两个终端各跑一次 `npm run start:json`、或测试与线上共用目录）时，吊销会话/失败登录计数/新注册用户都可能被旧快照覆盖，会话复活即越权；(3) 固定 `.tmp` 名让并发写互相截断。需要澄清的是：**单进程内**这些函数全是同步的（`readFileSync`/`writeFileSync`），没有 await 间隔，所以同进程并发不会丢更新——风险窗口在跨进程与"崩溃后再写"这两处，不要把它当成"任意并发都丢数据"来修。
- 建议: 只改存储层（db.js + 各模型写入口）即可止血：进程内串行写队列（简单 mutex）、tmp 名带 pid+随机数、`write` 后 `fsync` 再 `rename`、`readData` 解析失败**抛错**并保留 `.bak`、写前把上一版复制为 `.bak`；id 改用持久化计数器文件；部署侧对 data/ 做每日快照（当前是零备份）。
- 证据:
```js
// models-json/db.js:35-40 固定 tmp 名、无 fsync、无锁
function writeData(name, data) {
    const filePath = getFilePath(name);
    const tmpPath = filePath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
}
// models-json/db.js:26-29 —— 解析失败当空库，会把损坏放大成清空
    } catch (e) {
        console.error(`读取 ${name}.json 失败:`, e.message);
        return [];
    }
```
```json
// data/user_logs.json:3 与 :23 —— 同一文件里两个 id: 1（冲突遗留痕迹）
  { "id": 1, "user_id": 1, "action": "register_email", ... "created_at": "2026-05-29T20:12:36.760Z" },
  { "id": 1, "user_id": 1, "action": "login_email",    ... "created_at": "2026-05-30T08:09:21.367Z" },
```

### [S1-01] 主账号的 password_hash 被写成 `{}`，密码登录永久失效（数据已污染）
- 位置: data/users.json:7；兜底逻辑 utils/crypto.js:19-24
- 问题: `"password_hash": {}` 不是字符串。`verifyPassword` 用 `typeof hash !== 'string'` 兜底返回 `false`，所以不会 500，但**这个账号任何密码都验不过**——只能走邮箱验证码登录。`JSON.stringify(Promise)` 恰好产出 `{}`（已用 Node 实测：`JSON.stringify({h: Promise.resolve('x')})` → `{"h":{}}`），因此成因极可能是某次写入漏了 `await hashPassword(...)`；当前 routes-json/*.js 里 5 处 hashPassword 调用都已 await，属历史写入残留（**成因待验证**）。
- 影响: 事实主账号（id=1，也是日志里唯一活跃用户）失去密码登录能力；任何遍历用户的代码（admin 视图除外）拿到 `{}` 后行为不可预期；这是"模型层零字段校验"的第一个已发生的事故样本（S2-08）。
- 建议: 数据修复（重置该账号密码并立即换哈希）；模型层 `create/update` 对 `passwordHash` 做 `typeof === 'string' && /^\$2[aby]\$/.test()` 断言，读写边界都校验；`data/` 加一次性启动自检（发现 `password_hash` 非字符串即拒绝启动并告警）。
- 证据:
```json
// data/users.json:3-7
  {
    "id": 1,
    "account": "1325109145@qq.com",
    "email": "1325109145@qq.com",
    "phone": null,
    "password_hash": {},
```
```js
// utils/crypto.js:19-24 —— 兜底让它变成"静默登录失败"而不是崩溃
async function verifyPassword(password, hash) {
    if (!hash || typeof hash !== 'string' || !hash.startsWith('$2')) {
        return false;
    }
    return bcrypt.compare(password, hash);
}
```

### [S1-02] 同一个 `EmailVerification.verify` 在三套实现里有三种安全语义：哈希+5 次上限+一次性 / 明文+无上限+靠调用方删除
- 位置: models-json/EmailVerification.js:58-88（严） vs models/EmailVerification.js:54-65（松） vs models-sqlite/EmailVerification.js:21-32（最松）
- 问题: 表驱动对比——JSON 版：SHA-256 哈希存储、`attempts` 计数超过 5 次自动作废、校验成功即 `delete`；MySQL/SQLite 版：**明文**存储验证码、无 `attempts` 字段、`verify` 成功返回 `true` 但**不删除记录**，一次性完全依赖路由层额外调用 `delete()`（routes/auth.js:539、routes-sqlite/auth.js:287，只有邮箱登录这一条路径做了）。同一份 `utils/crypto.generateVerificationCode()` 产出 6 位数字码，搜索空间 10^6。
- 影响: MySQL/SQLite 模式下验证码可被暴力枚举（无尝试上限、无锁定，仅靠上层 10 次/分钟的全局限流——见 audit/core.md 的 S1-02，那个限流桶还是全站共用的），且明文落在 DB 里，DB 读权限＝可接管任意邮箱账号；此外任何**新增**的 verify 调用点（改密、绑邮箱、二次校验）都会因为"模型不消费"而留下可重放的有效码。
- 建议: 以 JSON 版语义为唯一真源（哈希 + attempts + 成功即删 + 过期即删）；SQL 侧把 `code` 列改成 `code_hash CHAR(64)`；把"校验并消费"做成单个 `consume(email, code)` 原子方法，禁止调用方自行 delete。
- 证据:
```js
// models-json/EmailVerification.js:66-88（节选）—— 哈希 + 上限 + 一次性
const attempts = (verification.attempts || 0) + 1;
if (attempts > 5) {
    this.delete(email);
    return false;
}
const hashedInput = hashVerificationCode(code);
const storedHash = verification.code_hash;
const isValid = storedHash && this.safeEqual(hashedInput, storedHash);
// …写回 attempts…
if (isValid) {
    this.delete(email);
    return true;
}
return false;
```
```js
// models/EmailVerification.js:54-65 —— 明文比较、无计数、成功后不删
static async verify(email, code) {
    const record = await this.findByEmail(email);
    if (!record) return false;

    // 检查验证码是否匹配
    if (record.code !== code) return false;

    // 检查是否过期
    if (new Date(record.expires_at) < new Date()) return false;

    return true;
}
// models-sqlite/EmailVerification.js:21-32 与上面同构：row.code !== code → expires < now → return true
```

### [S1-03] `database_schema.sql` 里没有 birthday/gender，但 MySQL 版 `User.create` 硬写这两列 → 按文档装库后注册必 500
- 位置: models/User.js:28-35；database_schema.sql:8-25；migrations/add_user_birthday_gender.sql:1-4；调用点 routes/auth.js:84-91
- 问题: `User.create` 的 INSERT 显式列出 `birthday, gender`，但两份安装文档（DATABASE_SETUP.md:60、DEPLOYMENT.md:148）都只让你执行 `database_schema.sql`，而该文件的 users 表没有这两列；唯一补列脚本在 migrations/ 里，**README 只把它写成目录项**，代码、脚本、文档没有任何一处引用它。全新部署 → 第一次注册 → `ER_BAD_FIELD_ERROR: Unknown column 'birthday'` → 全局错误中间件返回 500。
- 影响: MySQL 模式在"照文档安装"的路径上注册 100% 不可用；反过来若手工补跑迁移，又落进 S2-08 的非幂等坑。同时这两个字段**没有任何读取路径**（`User.findById` 不 select 它们，admin 视图也不返回，routes 从不传值），属于典型的"迁移写了、代码只写不读"。
- 建议: 二选一——把两列并入 `database_schema.sql`（并让 `findById`/`update` 支持它们），或把 `create` 的列名去掉；无论哪条，migrations 必须有 `schema_migrations` 版本表 + 启动时自动执行。
- 证据:
```js
// models/User.js:30-33
const [result] = await pool.execute(
    'INSERT INTO users (account, email, phone, password_hash, nickname, avatar_url, birthday, gender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [account, email || null, phone || null, passwordHash, nickname, avatarUrl || null, birthday || null, gender || null]
);
```
```sql
-- database_schema.sql:13-16（users 表里没有 birthday / gender）
    `password_hash` VARCHAR(255) NOT NULL COMMENT '加密后的密码',
    `nickname` VARCHAR(50) NOT NULL COMMENT '昵称',
    `avatar_url` VARCHAR(500) DEFAULT NULL COMMENT '头像URL',
    `status` TINYINT NOT NULL DEFAULT 1 COMMENT '状态：1-正常，0-禁用',
```

### [S1-04] models-sqlite 把 `Date` 对象直接绑给 better-sqlite3 → 登录/发码必然抛 TypeError（而 better-sqlite3 根本没装）
- 位置: models-sqlite/Session.js:4-12、models-sqlite/EmailVerification.js:4-13；调用方 routes-sqlite/auth.js:16-20、103-112；config/database-sqlite.js:9；package.json:22-36
- 问题: `Session.create` 把 `expiresAt` 原样 `stmt.run(...)`，`EmailVerification.createOrUpdate` 同样；而路由层 `getExpiresAt()` 返回的是 `new Date()`。better-sqlite3 的绑定器只接受 number/string/bigint/buffer/null，传 Date 会抛 `TypeError: SQLite3 can only bind numbers, strings, bigints, buffers, and null`。这个缺陷被另一个更外层的问题掩盖：`better-sqlite3` 既不在 `package.json` 的 dependencies 里，也不在 node_modules 里（已实测 `require('better-sqlite3')` → MODULE_NOT_FOUND），也没有 `start:sqlite` 脚本。
- 影响: SQLite 这一整套是"起不来的死代码 + 就算装上依赖也在第一次登录就 500"的双重失效。它被文档描述为可选等价存储，任何按它迁移数据的人都会踩两次坑。
- 建议: 模型签名统一约定"时间一律 ISO 字符串"，在 adapter 层做 `Date → toISOString()` 归一；若保留 SQLite，`package.json` 补依赖 + `start:sqlite` 脚本，并补一个最小集成测试（否则这类绑定错误只能在生产暴露）。
- 证据:
```js
// models-sqlite/Session.js:6-11
const stmt = db.prepare(`
    INSERT INTO sessions (user_id, session_token, refresh_token, device_info, ip_address, site, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const result = stmt.run(userId, sessionToken, refreshToken, deviceInfo || null, ipAddress || null, site, expiresAt);
```
```js
// routes-sqlite/auth.js:16-20 —— 传的是 Date
function getExpiresAt(days = SESSION_EXPIRES_DAYS) {
    const expires = new Date();
    expires.setDate(expires.getDate() + days);
    return expires;
}
```

### [S1-05] JSON 层唯一性约束不成立：`exists()` 与 `create()` 之间夹着约 0.3 秒的 bcrypt，且 email 压根没有唯一性检查
- 位置: routes-json/auth.js:156-168；models-json/User.js:27-48、15-25；对比 database_schema.sql:20-22
- 问题: 注册流程是「`User.exists(account)` → `await hashPassword(password)`（bcrypt cost 12，本机实测 `hashSync` ≈319ms / `compareSync` ≈300ms）→ `User.create()`」。检查与写入之间有一个约 0.3 秒的异步窗口，而 JSON 层没有任何唯一索引，`create()` 也不复查。两个并发注册同名账号会双双通过检查、双双落库。更彻底的是：**email 完全没有查重**（只查 account），而 SQL schema 有 `uk_email`，于是 JSON 模式下同一邮箱可以绑到多个账号。
- 影响: 账号重复 → `findByAccount` 只返回第一个（js 数组 find），另一个账号成为"影子账号"：密码对但永远走到别人的 profile；`findByEmail` 同理，邮箱验证码登录/找回密码会登进错误账号。这是三套实现对"唯一性"的根本分歧（SQL 有约束会 500，JSON 静默产生脏数据）。
- 建议: 唯一性下沉到存储层——JSON 实现维护 `index/unique`（或 create 内同步复查 + 单写者队列，见 S0-01）；email/phone 也纳入查重并统一错误码；先把 bcrypt 计算挪到检查之前（先算哈希再检查并写入，把窗口压到同步段内）。
- 证据:
```js
// routes-json/auth.js:156-168
if (User.exists(account)) {
    return res.status(400).json({ success: false, message: '账号已存在' });
}

const passwordHash = await hashPassword(password);   // ← ~250ms 窗口
const user = User.create({
    account, email, phone, passwordHash, nickname, avatarUrl
});
```
```js
// models-json/User.js:27-31 —— create 内部不复查唯一性
static create(data) {
    const users = readData('users');
    const nextId = getNextId('users');   // 另一次整文件读
```

### [S1-06] 授权码重放分支执行 `codes.length = 0`，清空的是**全库所有用户**的授权码（注释写成"该用户"）
- 位置: models-json/AuthorizationCode.js:57-62
- 问题: 检测到已使用的 code 被重放时，代码把整个数组清空后写回。注释自称"立即删除此码及该用户所有未使用码"，实际是把所有 client、所有用户的待兑换授权码全部作废。而且这个分支的触发条件对攻击者完全可控：任何一个攻破/泄露的旧 code（或浏览器后退重放）都能触发。
- 影响: 不认证即可发动持续 DoS——攻击者只要持有任意一个曾用过的 code，反复 POST /api/oauth/token 就能让全站所有正在进行的 OAuth 登录（含第三方应用跳转）在换 token 时拿到 `code_not_found`；每次触发还要整文件重写一次。
- 建议: 重放时只作废 `record.user_id + record.client_id` 维度的未使用码（这才是 RFC 6749 §4.1.2 的建议动作），并记一条安全日志；清空全表要么删掉，要么改成管理端点。
- 证据:
```js
// models-json/AuthorizationCode.js:57-62
if (record.used) {
    // 检测到重放攻击!立即删除此码及该用户所有未使用码
    codes.length = 0; // 清空所有码,防止进一步滥用
    writeData('authorization_codes', codes);
    return { valid: false, reason: 'code_replayed', userId: record.user_id };
}
```

### [S1-07] `data/` 是含真实凭据的运行数据：bcrypt 口令哈希、2 个 client_secret 哈希、3 组会话/刷新令牌、真实邮箱与 IP
- 位置: data/users.json:7、21；data/sessions.json:5-6、19-20、33-34；data/clients.json:5、24；data/user_logs.json:39-41 等
- 问题: 这不是 fixture，是跑过真实流程的库：`users.json` 有账号 1325109145@qq.com（真实 QQ 邮箱）与 oauthuser 的 bcrypt 哈希；`sessions.json` 有三组完整明文 `session_token`+`refresh_token`（拿到即可直接冒充登录，直到过期）；`clients.json` 有两个 OAuth 应用的 secret 哈希与内网/生产 redirect_uri（`192.168.101.69:3000`、`azkpop.azayu.top`、`azmusic.azayu.top`）；`user_logs.json` 26 条含完整邮箱、IP、UA。缓解因素：`.gitignore` 已含 `data/*.json`，`git ls-files data` 为空 → **未进 git 历史**。但只要整目录打包/共享/备份/误提交一次即成事故。
- 影响: 凭据泄露面（会话令牌可直接登录；bcrypt 哈希可离线爆破，其中 clients 里一个是 cost 10 的弱档）；PII 泄露面（真实邮箱 + 内网 IP + 生产域名）。另注：`authorization_codes.json` 当前为空数组，无在途授权码泄露。
- 建议: `data/` 视同 `.env`（已 gitignore，需在 README 明确"禁止打包分发"）；轮换两个 OAuth client_secret、吊销全部现存会话、把 cost 10 的旧哈希重算为 12；对外分享/审计时统一脱敏（本报告所有令牌均截断为前缀）。报告内不保留任何可直接使用的完整令牌。
- 证据:
```json
// data/sessions.json:5-6（已截断）
    "session_token": "14c819958f5b73ca…（64 hex，已截断）",
    "refresh_token": "0d09efad672543c58…（64 hex，已截断）",
// data/clients.json:5 与 :24（cost 10 vs cost 12 并存）
    "client_secret_hash": "$2a$10$4HFuCULQ7k/ivQF5…（已截断）",
    "client_secret_hash": "$2a$12$8.w2zr//usccFBno…（已截断）",
```

### [S1-08] TTL 清理只挂在 JSON 入口的 1 小时定时器上；MySQL/SQLite 从不调用；user_logs 三套永不清理
- 位置: server-json.js:113-122（唯一调用点）；server.js:1-46、server-sqlite.js:1-34（无任何清理）；models/UserLog.js 与 models-json/UserLog.js（无清理方法）
- 问题: 三套模型都提供了 `deleteExpired`/`cleanupExpired`，但只有 server-json.js 用 `setInterval` 每小时调用一次会话/验证码/授权码清理；MySQL 与 SQLite 入口完全没有调度（它们连 `deleteExpired` 都不引用）。`user_logs` / `oauth_authorizations` 在**三套实现里都没有任何清理方法**。JSON 模式下清理还是每 60 分钟一次、无并发保护，并且 `deleteExpired` 写完不回收文件体积。
- 影响: (1) MySQL/SQLite 的 sessions / email_verifications / authorization_codes 只增不减 → 表无限增长、`idx_expires_at` 也挡不住全表扫描老化；(2) user_logs 无上限增长，而 JSON 模式下每写一条日志都要 read+write 整个文件（O(n) 放大 → 长期 O(n²) 累计 I/O），日志最多、最热，恰好是放大最狠的那张表；(3) 过期验证码在 SQL 侧永远留在明文表里，等于历史验证码永久可查。
- 建议: 把 TTL 收敛成模型层的 `purgeExpired()` 统一入口 + 统一调度（进程内 setInterval 或部署侧 cron 调一次 CLI），三套实现各自实现；日志加保留策略（如 90 天）与按 action 归档；JSON 单文件超过阈值时切分/归档而非无限追加。
- 证据:
```js
// server-json.js:113-122 —— 唯一的清理调度
setInterval(() => {
    try {
        Session.deleteExpired();
        EmailVerification.cleanupExpired();
        AuthorizationCode.cleanupExpired();
    } catch (e) {
        console.error('清理过期数据失败:', e.message);
    }
}, 60 * 60 * 1000).unref();
```
```js
// server-sqlite.js:24-28 —— 只有路由与健康检查，无清理；server.js:27-31 同
app.use('/api/auth', authRoutes);
app.get('/api/health', (req, res) => {
    res.json({ success: true, message: '服务正常运行', database: 'SQLite' });
});
```

### [S2-01] Session 生命周期语义三态：JSON 双 TTL + revoked，SQL 只有单 expires_at，且 MySQL 的 deleteExpired 会掐死仍可刷新的会话
- 位置: models-json/Session.js:6-21、62-71；models/Session.js:4-11、51-55；models-sqlite/Session.js:39-42；database_schema.sql:28-45
- 问题: JSON 版会话有 `refresh_expires_at`（默认 30 天）与 `revoked` 两个字段，清理条件是「access 未过期 **或** refresh 未过期」；MySQL/SQLite 表结构与模型都没有这两列，`deleteExpired` 是 `DELETE ... WHERE expires_at < NOW()`——把 access token 刚过期的会话直接物理删除，等于**提前作废 refresh token**（7 天没登录就必须重新认证）。同一份 `routes/*` 逻辑（`refreshExpiresAt` 参数）在三套里被静默丢弃。
- 影响: 三实现的会话寿命、可刷新性、吊销语义各不相同；跨存储迁移后用户行为变化（JSON 30 天免登录 → SQL 7 天强制重登）。JSON 的 `revoked` 字段本身还是死状态（见 S3-04）。
- 建议: 会话模型统一为「access_expires_at + refresh_expires_at + revoked_at」，`purgeExpired` 用「两者都过期」判定；SQL 加两列（含迁移）；`refreshExpiresAt` 在三套里必须真实落库。
- 证据:
```js
// models-json/Session.js:62-71 —— 双 TTL 或语义
sessions = sessions.filter(s =>
    new Date(s.expires_at) >= nowTime ||
    new Date(s.refresh_expires_at || s.expires_at) >= nowTime
);
```
```js
// models/Session.js:51-55 —— 单 TTL 硬删
static async deleteExpired() {
    await pool.execute('DELETE FROM sessions WHERE expires_at < NOW()');
}
```

### [S2-02] 账号锁定（failed_login_count / locked_until）只有 JSON 实现有，SQL 侧连列都不存在
- 位置: models-json/User.js:4-7、79-122；models/User.js、models-sqlite/User.js（无相关方法）；database_schema.sql:8-25（无这两列）
- 问题: JSON 用户对象带 `failed_login_count` / `locked_until`，并有 `isLocked`/`recordFailedLogin`/`resetFailedLogin`/`unlock` 四个方法（routes-json/auth.js:240 消费）；MySQL/SQLite 的用户模型完全没有对应方法，schema 也没有对应列。server-json.js:129 的启动横幅却把"账户锁定"当作全局安全特性宣传。
- 影响: 同一套认证服务在 MySQL/SQLite 模式下**没有暴力破解防护**（只剩全局限流桶）；数据从 JSON 迁到 SQL 时锁定状态丢失 —— 正在被锁定的账号迁移后立刻恢复可爆破。admin 后台"解除锁定"按钮（routes-json/admin.js:28）也只有 JSON 版有数据支撑。
- 建议: 把锁定状态放进独立 `login_attempts` 表（account, ip, count, locked_until），三套实现共用同一套 SQL 语义，避免"字段是否存在"级别的漂移。
- 证据:
```js
// models-json/User.js:87-98
static recordFailedLogin(userId) {
    const users = readData('users');
    ...
    user.failed_login_count = (user.failed_login_count || 0) + 1;
    if (user.failed_login_count >= MAX_FAILED_ATTEMPTS) {
        const lockedUntil = new Date();
        lockedUntil.setMinutes(lockedUntil.getMinutes() + LOCK_DURATION_MINUTES);
        user.locked_until = lockedUntil.toISOString();
```
```js
// models/User.js:74-80 —— 全部内容，没有 lock 相关方法
static async exists(account) {
    const [rows] = await pool.execute(
        'SELECT id FROM users WHERE account = ?',
        [account]
    );
    return rows.length > 0;
}
```

### [S2-03] 方法集与返回形状不齐：管理面能力（分页/改状态/解锁/删用户/会话列表/日志统计）只有 JSON 实现
- 位置: models-json/User.js:128-195；models-json/Session.js:76-102；models-json/UserLog.js:31-56；models/User.js、models/Session.js、models/UserLog.js（均无）
- 问题: 三套同名的 4 个模型实际是三个不同 API 面。JSON 独有：`User.list/updateStatus/unlock/remove`、`Session.list/findById/deleteById`、`UserLog.list/countByAction`，以及**整套 OAuth 模型**（Client 127 行 / AuthorizationCode 105 行 / OAuthAuthorization 83 行）。此外返回形状不统一：`User.create` 在 MySQL/SQLite 返回 `findById()` 投影（无 password_hash），JSON 返回含 `password_hash` 的完整对象；`Session.create` 返回 `insertId` / `lastInsertRowid` / 整个 session 对象；`UserLog.create` 返回 id / log 对象。调用方（routes）因此在三套里长得都不一样。
- 影响: 三实现无法互换（同一路由文件不能换模型），也是"三套路由各写一遍"的根因；把 JSON 的 `password_hash` 直接透出到调用方，一旦某个新路由 `res.json(user)` 就是哈希泄露（admin 视图手工挑字段才没出事）。
- 建议: 定义一份模型契约（方法名 + 返回投影），三套实现分别满足；`findBy*` 与 `create` 的返回值统一走 `toPublic()`（剔除 password_hash/client_secret_hash）。
- 证据:
```js
// models-json/User.js:128-152（MySQL/SQLite 版无此方法）
static list({ keyword, status, page = 1, pageSize = 20 } = {}) {
    const users = readData('users');
    ...
    return { list, total };
```
```js
// models/Session.js:4-11 —— create 返回 insertId，JSON 版返回整个对象
static async create(data) {
    ...
    return result.insertId;
}
```

### [S2-04] 注册/改密无事务：用户、日志、会话是三次独立写，任一步失败留下半成品
- 位置: models-json/User.js:45-47 与 routes-json/auth.js:161-179（create → UserLog.create → Session.create）；对比 database_schema.sql 无事务封装
- 问题: 三套模型的 create 都是单条语句/单次文件写，路由层串行调用 3~4 次；没有任何地方使用 `pool.getConnection()` + `BEGIN/COMMIT` 或 better-sqlite3 的 `db.transaction()`。JSON 侧更糟：每次调用都是一次完整文件重写，中间失败即把前一次写的结果留在盘上（用户存在、无会话、无日志）。
- 影响: 注册"成功一半"（用户已建但客户端拿不到 session → 用户重试时撞 S1-05 的唯一性）；改密后 `deleteByUserId` 若失败，旧会话继续有效（安全语义上应是"要么全失效要么全不变"）。
- 建议: 模型层暴露 `withTransaction(fn)`：MySQL 用连接事务、SQLite 用 `db.transaction`、JSON 用"复制内存快照 → 成功后一次性落盘"（这也顺带把 JSON 的多次写合并成一次）。注册/改密/删用户必须在同一事务内完成。
- 证据:
```js
// routes-json/auth.js:161-179 —— 三次独立写，无事务边界
const user = User.create({ account, email, phone, passwordHash, nickname, avatarUrl });
UserLog.create({ userId: user.id, action: 'register', site, ipAddress, userAgent, details: { account } });
const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
```

### [S2-05] schema 与代码里的 DDL 是两份不同定义：外键、索引、birthday/gender、OAuth 表全部对不上
- 位置: database_schema.sql:8-91 vs config/database-sqlite.js:16-95
- 问题: 逐表对比——users：MySQL 有 `uk_account/uk_email/uk_phone`+两个索引，SQLite 只有 UNIQUE（无 birthday/gender，MySQL 侧靠迁移补）；sessions：MySQL 有 `ON DELETE CASCADE` 外键 + 3 个索引，SQLite 只有 `FOREIGN KEY` 声明且**未 `PRAGMA foreign_keys = ON`**（默认关闭 → 外键形同注释），无索引；user_logs：MySQL 有 3 个索引、无外键；email_verifications：两边都把 `email` 设为 UNIQUE，但 `code` 列 MySQL 是 `VARCHAR(6)`、SQLite 是 `TEXT`，且 SQLite 表还没有 `attempts` 列（JSON 版才需要）；OAuth 三张表（clients/authorization_codes/oauth_authorizations）**两份 DDL 都没有**，只有 JSON 文件里有。
- 影响: "同一 schema 三种存储"的说法不成立：换存储即换约束（外键、唯一性、索引全变），SQLite 甚至不会报外键错误；OAuth 在 SQL 模式里不是"未启用"而是"无表可建"。任何基于 schema 的容量/性能/完整性评估都会失真。
- 建议: 单一 DDL 真源（migrations 目录 + 版本表），按 dialect 生成；SQLite 连接初始化补 `PRAGMA foreign_keys = ON`（core 报告 S2-03 亦已指出）。
- 证据:
```sql
-- database_schema.sql:40-44
    UNIQUE KEY `uk_session_token` (`session_token`),
    UNIQUE KEY `uk_refresh_token` (`refresh_token`),
    KEY `idx_user_id` (`user_id`),
    KEY `idx_expires_at` (`expires_at`),
    CONSTRAINT `fk_session_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
```
```js
// config/database-sqlite.js:36-47 —— 只有裸 FOREIGN KEY，无索引、无 CASCADE、无外键开关
            session_token TEXT UNIQUE NOT NULL,
            refresh_token TEXT UNIQUE NOT NULL,
            ...
            FOREIGN KEY (user_id) REFERENCES users (id)
```

### [S2-06] 验证码列宽与存储方案互斥：`code VARCHAR(6)` 装不下 JSON 版的 SHA-256（64 位 hex）
- 位置: database_schema.sql:77-86；models-json/EmailVerification.js:11、17、27
- 问题: SQL schema 注释写死"6位验证码"、列宽 6；JSON 版存的是 `code_hash`（sha256 hex = 64 字符）并额外有 `attempts` 字段（SQL 无此列）。两种方案的字段名、长度、语义都不同，数据无法互导（导入时静默截断或被 `STRICT` 拒绝）。
- 影响: 三套"可切换"的假设在验证码表上直接破产；且 SQL 侧的明文方案与"防止数据泄露后被反查"的设计目标（models-json/EmailVerification.js:7 注释）完全相反。
- 建议: 统一为 `code_hash CHAR(64) NOT NULL` + `attempts TINYINT DEFAULT 0`，删除对明文列宽的注释；迁移脚本同时把历史明文码哈希化。
- 证据:
```sql
-- database_schema.sql:79-81
    `email` VARCHAR(100) NOT NULL COMMENT '邮箱地址',
    `code` VARCHAR(6) NOT NULL COMMENT '6位验证码',
    `expires_at` DATETIME NOT NULL COMMENT '过期时间',
```
```js
// models-json/EmailVerification.js:9-11
static createOrUpdate(email, code, expiresAt) {
    let verifications = readData('email_verifications');
    const hashedCode = hashVerificationCode(code);   // 64 hex
```

### [S2-07] 用户 ID 空间漂移：JSON 从 1000000 起，MySQL/SQLite 从 1 起
- 位置: models-json/User.js:7、29-32；database_schema.sql:9；config/database-sqlite.js:20
- 问题: JSON 的 `create` 有 `id: nextId < UID_BASE ? UID_BASE : nextId`（UID_BASE=1000000，"避免低 ID 显得新号"），SQL 侧是 `AUTO_INCREMENT` / `AUTOINCREMENT` 从 1 开始。而 data/users.json 现存记录却是 id 1、2（历史遗留，说明这条规则是后加的，已有数据未回填）。
- 影响: 跨存储迁移/双写必然主键冲突或需要 remap；JWT/日志/会话里记录的 `user_id` 语义不可互换；现有 data 里"新号 ≥1000000、老号 ≤2"的混合形态还会让任何按 ID 段判断用户新旧的逻辑（若有，待验证）出错。
- 建议: 去掉 UID_BASE 这类表现层规则（ID 不该承载"账号新旧"语义），统一自增；若要隐藏 ID 规模，用独立公开 ID（如 `uid` 字符串）而非主键偏移。
- 证据:
```js
// models-json/User.js:7、29-32
const UID_BASE = 1000000;
...
const nextId = getNextId('users');
const user = { id: nextId < UID_BASE ? UID_BASE : nextId, ... };
```
```sql
-- database_schema.sql:9
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户ID，主键',
```

### [S2-08] 字段校验全部在路由层，模型层零校验 → 已导致 password_hash 被写成对象这类污染；迁移脚本非幂等且无版本记录
- 位置: 三个 models 目录（无任何 validate）；migrations/add_user_birthday_gender.sql:1-4；对比 routes-json/auth.js:138-145（express-validator）
- 问题: 三套模型都假设"调用方已经校验过"：`User.create` 直接信任 `nickname`/`passwordHash` 类型，`Session.create` 直接信任 `expiresAt` 有 `.toISOString()`，`User.update` 对任意类型照单全收。唯一防线是路由的 express-validator，而它只管 HTTP 入参；任何脚本/测试/后续路由（test/ 里就有一堆直接构造对象的）都能写进非法值——data/users.json 的 `{}` 就是这个缺口的既成事实。另外唯一的迁移脚本没有 `IF NOT EXISTS`（MySQL 的 ADD COLUMN 也不支持）、没有 `schema_migrations` 记录、重跑即 `ER_DUP_FIELD_NAME`。
- 影响: 数据污染不可在写入口拦截；迁移不可重复执行 → 部署/回滚都靠人肉记忆（已在 S1-03 造成实际故障）。
- 建议: 在模型层加轻量断言（类型 + 必填 + 长度），与路由校验分工明确（路由管 HTTP 语义，模型管数据不变量）；迁移引入 `schema_migrations` 表 + 幂等写法（先查 `information_schema.columns`）。
- 证据:
```js
// models-json/User.js:31-44 —— 无任何类型校验，passwordHash 原样落库
const user = {
    id: nextId < UID_BASE ? UID_BASE : nextId,
    account: data.account,
    email: data.email || null,
    phone: data.phone || null,
    password_hash: data.passwordHash,
```
```sql
-- migrations/add_user_birthday_gender.sql:1-4（全部内容，无幂等保护）
-- 添加用户生日和性别字段
ALTER TABLE `users`
ADD COLUMN `birthday` DATE DEFAULT NULL COMMENT '生日（YYYY-MM-DD）' AFTER `avatar_url`,
ADD COLUMN `gender` VARCHAR(10) DEFAULT NULL COMMENT '性别：male/female/secret' AFTER `birthday`;
```

### [S3-01] `Client.list(userId)` 的 userId 参数完全未使用；list 返回含 revoked，findByClientId 只返回 active
- 位置: models-json/Client.js:74-87、39-42
- 问题: `list(userId)` 签名带用户维度，函数体里一次都没用到 `userId`（所有客户端都被列出，包括 `status: 'revoked'`）；而 `findByClientId` 硬过滤 `status === 'active'`。于是"应用列表"能显示已吊销应用，"校验 secret"却一律 false，两处对同一字段的解释不一致。
- 影响: 死参数误导调用方以为有所有权隔离（多租户幻觉）；已吊销应用在列表里状态与可用性不一致，前端容易做出错误的"重新启用"入口。
- 建议: 删掉 `userId` 参数（或真的实现 owner 过滤）；`list` 显式接受 `includeRevoked` 选项，明确区分"可展示"与"可使用"。
- 证据:
```js
// models-json/Client.js:74-76
static list(userId) {
    const clients = readData('clients');
    return clients.map(c => ({     // userId 未出现
```

### [S3-02] `Client.create` 的注释与实现不符，且自带一份与 utils/crypto 重复的 bcrypt 封装
- 位置: models-json/Client.js:18、30-31、116-125
- 问题: `client_secret_hash: null, // 异步设置` 之后紧接着同步哈希（注释过时）；`hashPasswordSync` 用 `require('bcryptjs')` 在函数内懒加载并 `genSaltSync(12)`，而 utils/crypto.js 已有 `hashPassword`（SALT_ROUNDS=12 同一常量）。同一份"cost 12"魔法值现在存在两个地方。
- 影响: 改 cost 要改两处（实际 data 里已有 cost 10 的旧哈希，见 S3-06）；懒加载 require 藏在函数里，依赖关系不可静态发现。
- 建议: 直接用 `bcrypt.hashSync(secret, SALT_ROUNDS)`（从 utils/crypto 导出常量），删掉本地封装与过时注释。
- 证据:
```js
// models-json/Client.js:18、30-31
client_secret_hash: null, // 异步设置
...
const saltedHash = hashPasswordSync(clientSecret);
client.client_secret_hash = saltedHash;
// :120-125
function hashPasswordSync(password) {
    const bcrypt = require('bcryptjs');
    const salt = bcrypt.genSaltSync(12);
    return bcrypt.hashSync(password, salt);
}
```

### [S3-03] `validateRedirectUri` 的匹配逻辑有冗余分支，通配符与自定义 scheme 实际放开了整站/整 App
- 位置: models-json/Client.js:57-72；data/clients.json:28-36
- 问题: 先 `allowedUris.includes(redirectUri)`，再在 `.some()` 里重复 `if (uri === redirectUri) return true`；`/*` 通配按前缀放行，而 data 里的白名单本身包含 `https://azmusic.azayu.top/*`、`http://localhost/*`、`azmusic://oauth/callback`。这类条目让"严格匹配防开放重定向"的注释落空（该 host 任意路径 / 任意本地端口都能收码）。
- 影响: 若攻击者能在该域名下拿到任一 30x 跳转（或本机任意端口起服务），即可截获授权码并换 token；自定义 scheme 可被任意本机应用抢注。
- 建议: 删除 `/*` 通配（需要多路径就逐条登记）；自定义 scheme 单独白名单并校验 App 绑定；把 `includes` 与 `some` 合并成一次精确匹配 + 显式 pattern 列表。
- 证据:
```js
// models-json/Client.js:61-71
if (allowedUris.includes(redirectUri)) return true;
return allowedUris.some(uri => {
    if (uri === redirectUri) return true;              // 与上面重复
    if (uri.endsWith('/*')) {
        const prefix = uri.slice(0, -2);
        return redirectUri.startsWith(prefix + '/') || redirectUri === prefix;   // 前缀放行
    }
```

### [S3-04] 会话的 `revoked` 字段全库从未被置 true —— 死状态 + 两处永远为真的过滤
- 位置: models-json/Session.js:18、29、34、39；全库 grep `revoked = true` 仅命中 routes-json/oauth.js:294 的响应字段
- 问题: 创建时写 `revoked: false`，查询时用 `!s.revoked` 过滤，但没有任何代码把会话标记为 revoked（吊销走的是物理 `delete`/`filter`）。`deleteExpired` 也不看该字段。
- 影响: 冗余字段 + 冗余判断，读者会误以为存在"软吊销"能力（也因此把 S2-01 的 TTL 语义读错）；若将来真做软吊销，现有 `deleteExpired` 仍会物理删除，语义再次分叉。
- 建议: 二选一——删掉字段（保持物理删除），或改成 `revoked_at` 并让所有查询/清理统一按它判断（软吊销可留审计痕迹）。
- 证据:
```js
// models-json/Session.js:18 与 :27-30
revoked: false,
...
static findBySessionToken(sessionToken) {
    const sessions = readData('sessions');
    return sessions.find(s => s.session_token === sessionToken && !s.revoked) || null;
```

### [S3-05] `OAuthAuthorization.listByUserId` 在 map 里逐条回读 clients.json（O(n·m) 重复 I/O）
- 位置: models-json/OAuthAuthorization.js:41-60
- 问题: 每条授权记录都用 IIFE 调一次 `Client.findByClientId`，而后者每次都 `readData('clients')` 全量读盘 + JSON.parse。n 条授权 → n 次整文件解析；且内层 `findByClientId` 只返回 active 客户端，所以已吊销应用显示 `client_status: 'unknown'` 而不是 `'revoked'`（状态信息丢失）。
- 影响: 授权列表页随授权数线性变慢（JSON 模式本就在热路径读整文件）；"已吊销"的应用在用户侧显示为"未知"。
- 建议: 先 `readData('clients')` 一次建 Map，再 map 授权记录；客户端状态直接取原始 `status` 字段（不过滤 active）。
- 证据:
```js
// models-json/OAuthAuthorization.js:55-58
client_status: (() => {
    const c = Client.findByClientId(r.client_id);   // 每条都整文件读一次
    return c ? c.status : 'unknown';
})()
```

### [S3-06] bcrypt cost 在数据里已经漂移：clients.json 一个 `$2a$10`、一个 `$2a$12`，代码只生成 12
- 位置: data/clients.json:5、24；utils/crypto.js:4；models-json/Client.js:123
- 问题: 现存两个 client_secret 哈希的 cost 不一致（10 / 12）。代码侧统一 12（utils/crypto.js `SALT_ROUNDS = 12`、Client 的 `genSaltSync(12)`），说明 cost 10 那条是历史或外部脚本写入的，且没有任何"按需 rehash"机制。
- 影响: cost 10 的哈希离线爆破成本约为 12 的 1/4；且无法从数据判断哪条是"合规"的，审计时只能逐条解析。
- 建议: 登录/校验成功时检测 hash 前缀 cost，若低于阈值则用新 cost 重算并落库（bcrypt 标准 rehash 流程）；同时把 cost 收敛到唯一常量。
- 证据:
```json
// data/clients.json:5 与 :24（已截断）
"client_secret_hash": "$2a$10$4HFuCULQ7k/ivQF5…",
"client_secret_hash": "$2a$12$8.w2zr//usccFBno…",
```

### [S3-07] data/ 缺 `oauth_authorizations.json`；两个集合以 `[]` 落盘，重启/重新部署即"清空"，与 DB 语义不同
- 位置: data/ 目录（仅 6 个 JSON）；models-json/OAuthAuthorization.js:9、33-34；data/authorization_codes.json:1；data/email_verifications.json:1
- 问题: `readData` 对不存在的文件返回 `[]`（db.js:19-21），所以缺 `oauth_authorizations.json` 时首个 `record()` 才创建文件——功能能跑，但"用户已授权应用"的历史在换机器/清目录后无声消失；`authorization_codes.json`、`email_verifications.json` 现在是空数组，与"临时数据"定位一致，但和 MySQL/SQLite 里"表会保留历史行"的行为不同。
- 影响: 三存储的"持久化边界"不一致：同一操作在 JSON 下可被外部删文件清空、在 SQL 下不会；备份/迁移清单容易漏掉尚未生成的文件。
- 建议: 启动时确保 6+1 个集合文件都存在（含 schema 版本字段），或在 README 明确"data/ 是可丢弃缓存，权威数据在 DB"——但那与 JSON 作为主存储矛盾，本质是 S2 的"合并三实现"要解决的问题。
- 证据:
```js
// models-json/db.js:19-21
if (!fs.existsSync(filePath)) {
    return [];
}
```
```json
// data/authorization_codes.json:1（全部内容）
[]
```

### [S3-08] SQLite 时间列格式混用：`expires_at` 由 Date/ISO 写入，`updated_at` 用 `CURRENT_TIMESTAMP`（`YYYY-MM-DD HH:MM:SS`）
- 位置: models-sqlite/Session.js:49-50、55-56；models-sqlite/User.js:56；config/database-sqlite.js:28-29、43-45
- 问题: 同一张表里 `expires_at` 期望 ISO 字符串（带 `T`、`Z`），而 `updated_at` 用 `CURRENT_TIMESTAMP` 写入 `YYYY-MM-DD HH:MM:SS`；清理语句 `WHERE expires_at < CURRENT_TIMESTAMP` 是字符串比较（`'T'`(0x54) > `' '`(0x20)，同日期下 ISO 串恒大于 CURRENT_TIMESTAMP），日期边界附近会漏删/多留。
- 影响: 与 S1-04 相互掩盖（当前 Date 绑定直接抛错），一旦修好绑定就会暴露格式不一致；按字符串比较做时间过滤在跨秒/跨时区时不可靠。
- 建议: 统一存 UTC ISO-8601（`T`/`Z`），清理用 `datetime(expires_at) < datetime('now')` 而非裸字符串比较；或用 INTEGER epoch。
- 证据:
```js
// models-sqlite/Session.js:48-51 与 :55-56
if (data.expiresAt !== undefined) {
    updates.push('expires_at = ?');
    params.push(data.expiresAt);
}
updates.push('updated_at = CURRENT_TIMESTAMP');
```
```sql
-- models-sqlite/Session.js:39-41
static deleteExpired() {
    const stmt = db.prepare('DELETE FROM sessions WHERE expires_at < CURRENT_TIMESTAMP');
```

### [S3-09] `models/UserLog.js` 用 `execute`（服务端预编译）绑定 `LIMIT ?`，传字符串参数即 `ER_WRONG_ARGUMENTS`
- 位置: models/UserLog.js:13-19
- 问题: `pool.execute` 走 prepared statement，`LIMIT ?` 的参数必须是整数；若调用方把 query-string 的 `limit`（字符串）传进来，会抛 `Incorrect arguments to mysqld_stmt_execute`。当前 MySQL 路由没有调用点（grep 仅 routes-json/admin.js:143 调用 JSON 版并传数字），所以是**潜在**缺陷（**待验证**：取决于未来调用方）。
- 影响: 一旦有人复用该签名传字符串，管理后台日志页 500（且 MySQL 入口无全局错误中间件兜底，见 audit/core.md S1-01/S1-08 组合）。
- 建议: `limit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200)` 后在模型内强制转数字，或改 `LIMIT ${n}`（已清洗的整数拼接）。
- 证据:
```js
// models/UserLog.js:13-19
static async findByUserId(userId, limit = 50) {
    const [rows] = await pool.execute(
        'SELECT * FROM user_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
        [userId, limit]
    );
    return rows;
}
```

## 2 过度设计（可删/可合并，按可删行数排序）

### 2.1 三实现合并方案（可行性：高，模型层是纯 CRUD，无框架耦合）

**结论：三套模型可以合并成「一份业务模型 + 三个存储驱动」，模型层 1359 行 → 约 800 行，净删约 560 行（±20%）；连同重复的路由/中间件，全项目可删 1600~1900 行。**

理由：三套模型的差异集中在两处——(a) 存储原语（`readData/writeData/getNextId` vs `pool.execute` vs `db.prepare().run`），(b) 字段/方法子集（JSON 是功能超集）。业务语义（锁定、TTL、一次性消费、分页）本应只有一份，现在被抄了三份且各抄漏一部分（S1-02/S2-01/S2-02/S3-01）。

建议形态（每个模型只写一次，驱动注入）：

```js
// models/User.js —— 唯一实现，语义取 JSON 版（超集）
class User {
  static async create(data) { assertUser(data); return users.create({...}); }   // 校验在此（补 S2-08）
  static async findById(id) { return users.findOne({ id }); }
  // ...
}
// models/drivers/{json,mysql,sqlite}.js —— 各约 70~90 行，只做 CRUD 原语 + 事务
// models-json/db.js 变成 json 驱动内部实现（修 S0-01 的锁/原子写只改这一处）
```

| 目录 | 现有行数 | 合并后保留 | 可删 | 说明 |
|---|---|---|---|---|
| models/ (MySQL) | 289 | 0（并入核心 + 驱动 ~80） | ~210 | 4 个文件全是同构 CRUD；`birthday/gender`、锁死、分页全要按核心重写 |
| models-json/ | 859 | ~640 | ~220 | 保留业务逻辑（含锁定/TTL/OAuth 三模型），删除重复读写样板与 `Client` 自造 bcrypt、`list(userId)` 死参、S3-05 的 N+1 |
| models-sqlite/ | 211 | 0（并入核心 + 驱动 ~80） | ~130 | 与 MySQL 版逐行同构，且本身不可运行（S1-04） |
| **模型层合计** | **1359** | **~800** | **~560** | 同时消解 S1-02 ~ S3-09 中 9 条"语义漂移"类发现 |
| database_schema.sql + config 内嵌 DDL | 91 + 75 | 单一迁移集 ~90 | ~75 | DDL 归 migrations，一份真源（S2-05） |

二阶收益（不在本报告 scope 内，仅给量化参考，**待 routes 审计员复核**）：
- routes/auth.js（570）+ routes-sqlite/auth.js（504）中约 85% 是同构逻辑，合并后单份 ~600 行 → 可删 ~470；
- middleware/auth.js / auth-json.js / auth-sqlite.js（36+30+30）→ 单份 ~20 行 → 可删 ~75；
- 合计全项目可删 **约 1600~1900 行**（≈ 现仓库 JS 总量的 20%），且顺带消除"某个特性只在某套实现里存在"的整类缺陷。

- **delete** `models/` + `models-sqlite/` 两套整体实现（500 行），迁移为两个薄驱动（~160 行），净删 **~340 行**，并让 S1-03/S1-04/S2-02/S2-03 四条同时消失。
- **shrink** `models-json/db.js` 的 `getNextId`（46-50）——每次 create 都整文件读一遍取 max+1；改持久化计数器（`data/_seq.json`）或 UUID，净删 ~5 行、去掉一次重复读盘，并缓解跨进程撞号。
- **delete** `models-json/Client.js:120-125` 的 `hashPasswordSync`（6 行）——`bcrypt.hashSync(secret, SALT_ROUNDS)` 一行即可（S3-02）。
- **delete** `models-json/Client.js:74` 的 `userId` 死参数（S3-01）与 `models-json/Client.js:63-64` 与 `:61` 重复的等值判断（S3-03）。
- **delete** `models-json/OAuthAuthorization.js:55-58` 的逐条回读（S3-05）——先建一次 Map，净删 ~6 行且复杂度从 O(n·m) 降到 O(n+m)。
- **delete** `models-json/AuthorizationCode.js:57-62` 的"清空全表"分支，改为按 user+client 过滤（S1-06）——行数持平，缺陷消失。
- **delete** `models-json/Session.js` 的 `revoked` 字段与 3 处 `!s.revoked` 判断（S3-04，~5 行）。
- **shrink** `models/UserLog.js` 与 `models-sqlite/UserLog.js`（22+20）→ 并入核心后只留一个 `list()`，删 ~25 行（同时补上它们缺失的 `list/countByAction`）。
- **merge** `migrations/add_user_birthday_gender.sql` + `database_schema.sql` + `config/database-sqlite.js:18-92` 三处 DDL → 一份带版本表的迁移集（~75 行删除，S2-05/S2-08）。
- **yagni** `models-json/User.js` 的 `UID_BASE`（7、29-32）——"低 ID 显得新号"是表现层需求，不该进主键（S2-07）。
- **native** JSON 存储不需要任何第三方库：修 S0-01 用 `fs.writeFileSync` + `fs.fsyncSync` + 单写者队列（进程内串行足矣），**不要引入 lowdb/conf 之类**（它们同样不解决跨进程，且多一层 schema 依赖）。

## 3 一致性 / 缺口

### 3.1 三个模型集的方法矩阵（代码事实）

| 能力 | models/ (MySQL) | models-sqlite/ | models-json/ |
|---|---|---|---|
| User.findById / Account / Email / exists | ✓ 6 方法 | ✓ 6 方法 | ✓ 13 方法 |
| User.create 带 birthday/gender | ✓（schema 无列 → S1-03） | ✗ | ✗ |
| User 锁定（失败计数/解锁） | ✗ | ✗ | ✓ |
| User.list / updateStatus / unlock / remove | ✗ | ✗ | ✓ |
| Session 双 TTL（refresh_expires_at） | ✗ | ✗ | ✓ |
| Session revoked（软吊销） | ✗ | ✗ | ✓（但从未置 true，S3-04） |
| Session.list / findById / deleteById（管理面） | ✗ | ✗ | ✓ |
| Session.create 返回 | insertId | lastInsertRowid | 整个对象 |
| EmailVerification 哈希存储 | ✗ 明文 | ✗ 明文 | ✓ sha256 |
| EmailVerification 尝试次数上限 | ✗ | ✗ | ✓ 5 次 |
| EmailVerification verify 后自动失效 | ✗（靠调用方） | ✗（靠调用方） | ✓ |
| EmailVerification cleanupExpired | ✓ 有方法，**无人调用** | ✓ 有方法，**无人调用** | ✓ 每小时 |
| UserLog.list / countByAction | ✗ | ✗ | ✓ |
| UserLog 清理策略 | ✗ | ✗ | ✗ |
| Client / AuthorizationCode / OAuthAuthorization | ✗ 整层缺失 | ✗ 整层缺失 | ✓ 315 行 |
| 事务 / 批量 / CAS | ✗ | ✗ | ✗ |

→ 结论：三套不是"同一 API 的三种后端"，而是**三个不同成熟度的产品共用一个名字**；JSON 版是唯一功能完整的实现，MySQL 版在文档安装路径上注册即失败，SQLite 版整链不可达。

### 3.2 同名字段/同方法语义矩阵（漂移清单）

| 符号 | models/ (MySQL) | models-sqlite/ | models-json/ | 漂移后果 |
|---|---|---|---|---|
| `password_hash` | 字符串列 `VARCHAR(255)` | TEXT | 无类型约束，已出现 `{}` | S1-01 已发生污染 |
| `expires_at` | `DATETIME`，`< NOW()` 硬删 | DATETIME（Date 绑定抛错） | ISO 字符串，双 TTL 或逻辑 | 会话寿命 7 天 vs 30 天（S2-01） |
| `refresh_token` | 单列，随会话一起被删 | 同 | 独立 `refresh_expires_at` | 刷新语义不同（S2-01） |
| `revoked` | 不存在 | 不存在 | 存在但恒 false | 死状态（S3-04） |
| `status` | `TINYINT DEFAULT 1` | `INTEGER DEFAULT 1` | create 固定 `1`，可 `updateStatus` | 封禁能力不齐（S2-03） |
| `email` | `UNIQUE KEY uk_email` | `UNIQUE` | **无唯一性**（仅 account 查重） | 同邮箱多账号（S1-05） |
| `code` / `code_hash` | `VARCHAR(6)` 明文 | TEXT 明文 | `code_hash` 64 hex + `attempts` | 数据不可互迁 + 枚举风险（S1-02/S2-06） |
| `id` | AUTO_INCREMENT 从 1 | AUTOINCREMENT 从 1 | 从 1000000 起（历史数据 1/2） | 迁移主键冲突（S2-07） |
| `User.create` 返回 | findById 投影（无 hash） | findById 投影 | 含 password_hash 全量 | 哈希透出风险（S2-03） |
| `findByEmail` | 唯一 → 单条 | 唯一 → 单条 | 可多条，取第一条 | 登错账号（S1-05） |
| `deleteExpired` 判定 | `expires_at < NOW()` | 字符串比较 `CURRENT_TIMESTAMP` | 双 TTL 或 + ISO 比较 | 三种删除语义（S2-01/S3-08） |
| 验证码一次性 | 模型不管 | 模型不管 | 模型内保证 | 新调用点即漏洞（S1-02） |

### 3.3 schema 与代码一致性（逐条）

| 代码事实 | schema 事实 | 结论 |
|---|---|---|
| models/User.js:31 INSERT 含 `birthday, gender` | database_schema.sql users 无此二列；migrations 有 | **不一致 → S1-03（注册 500）** |
| models-json/User.js 用 `failed_login_count, locked_until` | 两份 DDL 均无此二列 | **JSON 独有字段，无 SQL 对应（S2-02）** |
| models-json/Session.js 用 `refresh_expires_at, revoked` | 两份 DDL 均无此二列 | **同上（S2-01/S3-04）** |
| models-json/{Client,AuthorizationCode,OAuthAuthorization}.js | 两份 DDL 均无对应表 | **OAuth 仅 JSON 可用（S2-03）** |
| models-json/EmailVerification 存 `code_hash`(64) + `attempts` | `code VARCHAR(6)`，无 attempts | **列宽/字段冲突（S2-06）** |
| config/database-sqlite.js 建 5 表 | database_schema.sql 建 5 表 | 表名同、约束/索引/外键全不同（S2-05） |
| models/User.findById 不 select birthday/gender | 迁移加了这两列 | 只写不读的字段（S1-03） |
| routes 从不传 birthday/gender | 列存在（若迁移跑了） | 恒 NULL 的死列 |
| `site_config` 表 | 两份 DDL 都有 | **全库无任何模型/路由读写 → 死表** |

### 3.4 缺口

- **无迁移框架**：migrations/ 只有 1 个脚本、无版本表、无 up/down、无自动执行；schema 变更靠人肉（S1-03/S2-08）。
- **无模型层测试**：test/ 全部是 HTTP 黑盒，直接构造 JSON 对象绕过模型（test/oauth.js:136-159、test/profile.js:123-144），所以 S1-01/S1-04/S0-01 这类模型缺陷不可能被测出来。
- **无唯一性抽象**：唯一性在 SQL 是约束、在 JSON 是"路由里 check 一下"，两种语义（500 vs 静默脏数据）都没被统一（S1-05）。
- **无数据版本/校验和**：data/*.json 无 `version`、无 `schema` 字段，无法识别"旧格式数据"（已导致 id 1/2 与 UID_BASE 混存）。
- **无软删除/审计**：用户删除是物理删除（routes-json/admin.js:289），日志/授权/授权码/oauth 授权留孤（MySQL user_logs 无外键，同样留孤）。
- **无备份/导出**：JSON 主存储没有任何备份策略；修复 S1-01 这类数据污染时没有历史快照可用。

## 4 逐文件备注（职责 / 可疑点 / 是否死代码）

- **models/User.js** — MySQL 用户 CRUD（6 方法）。可疑：INSERT 引用 schema 不存在的两列；update 不支持 birthday/gender/status；`LIMIT`-类问题无。非死代码（`npm run start:mysql`）。
- **models/Session.js** — MySQL 会话 CRUD（8 方法）。可疑：无 refresh TTL/吊销；`deleteExpired` 硬删掐死 refresh；`update` 只能改 expires_at。非死代码。
- **models/EmailVerification.js** — MySQL 验证码（6 方法）。可疑：明文、无 attempts、verify 不消费；`createOrUpdate` 是 SELECT-then-INSERT 竞态（并发发码撞 uk_email → 500）。非死代码。
- **models/UserLog.js** — MySQL 日志（2 方法）。可疑：`LIMIT ?` 用 execute 绑定；无 list/统计/清理。非死代码。
- **models-json/db.js** — JSON 存储原语。可疑：无锁全量重写、固定 `.tmp`、解析失败静默归零、`getNextId` 双读。**是 S0-01 的根因文件**；非死代码（主存储）。
- **models-json/User.js** — JSON 用户（13 方法，功能超集）。可疑：create 忽略 birthday/gender/status 输入；`recordFailedLogin` 也是读改写（锁定可被并发写覆盖）；`list` 全量排序分页。非死代码。
- **models-json/Client.js** — OAuth 客户端（7 方法）。可疑：`list(userId)` 死参、`/*` 通配放行、自造 bcrypt 封装、`findByClientId` 只认 active。非死代码（OAuth 流程）。
- **models-json/AuthorizationCode.js** — 授权码（4 方法）。可疑：重放清空全表（S1-06）；`consume` 每次失败都整文件重写；used 记录只靠每小时清理。非死代码。
- **models-json/EmailVerification.js** — JSON 验证码（7 方法，最严实现）。可疑：`attempts` 计数写在哈希比较之后（多一次读改写）；`delete` 与 `createOrUpdate` 各写一次文件。非死代码，**应作为合并后的唯一语义**。
- **models-json/OAuthAuthorization.js** — 授权记录（4 方法）。可疑：N+1 回读 clients；`record` 三写（update 分支写一次、新建分支写一次）；无清理。非死代码。
- **models-json/Session.js** — JSON 会话（10 方法）。可疑：`revoked` 死状态；`deleteExpired` 的或逻辑正确但与 SQL 侧相反；`create` 要求 `expiresAt.toISOString()`（传字符串即抛）。非死代码。
- **models-json/UserLog.js** — JSON 日志（4 方法）。可疑：每条日志整文件重写；list 全量过滤排序；无保留策略。非死代码。
- **models-sqlite/User.js** — SQLite 用户（6 方法）。可疑：无锁定/无 birthday/gender；`updated_at` 用 CURRENT_TIMESTAMP 与 ISO 混存。**事实死代码**（better-sqlite3 未安装）。
- **models-sqlite/Session.js** — SQLite 会话（8 方法）。可疑：Date 绑定必抛（S1-04）；`deleteExpired` 字符串比较时间。**事实死代码**。
- **models-sqlite/EmailVerification.js** — SQLite 验证码（6 方法）。可疑：明文 + 无上限 + 不消费；Date 绑定必抛。**事实死代码**。
- **models-sqlite/UserLog.js** — SQLite 日志（2 方法）。可疑：与 MySQL 版逐行同构（纯复制）。**事实死代码**。
- **database_schema.sql** — MySQL DDL + 站点种子。可疑：缺 3 张 OAuth 表、缺锁定列、缺 birthday/gender、`code` 列宽与哈希方案冲突、`site_config` 无任何消费者。非死文件（文档指定的安装源）。
- **migrations/add_user_birthday_gender.sql** — 补两列。可疑：非幂等、无版本表、无引用、无 down。**事实死文件**（没有任何流程执行它）。
- **data/users.json** — 2 个真实账号。可疑：`password_hash: {}`（S1-01）、真实邮箱、id 1/2 与 UID_BASE 混存。**运行数据，含凭据**。
- **data/sessions.json** — 3 组会话。可疑：明文 session/refresh token（已过期于 2026-08-04/05，但格式完整可直接试）、`site: "unknown"`、UA 含 TraeCN/Electron。**运行数据，含凭据**。
- **data/clients.json** — 2 个 OAuth 应用。可疑：secret 哈希 cost 10/12 混用、内网 IP 与生产域名、`/*` 通配与自定义 scheme。**运行数据，含凭据**。
- **data/authorization_codes.json** — 空。可疑：以 `[]` 落盘，重启语义与 DB 不同（S3-07）。
- **data/email_verifications.json** — 空。可疑：同上；JSON 版本应存 `code_hash`，空文件无法验证格式。
- **data/user_logs.json** — 26 条日志。可疑：**两个 `id`: 1（id 冲突痕迹，S0-01）**、真实邮箱/IP、`send_code` 的 user_id 为 null、无清理。**运行数据，含 PII**。

---

### 统计

| 级别 | 数量 | 编号 |
|---|---|---|
| S0 阻断 | 1 | S0-01 |
| S1 高 | 8 | S1-01 ~ S1-08 |
| S2 中 | 8 | S2-01 ~ S2-08 |
| S3 低 | 9 | S3-01 ~ S3-09 |
| 合计 | 26 | — |

修复优先级建议：S1-01（修数据 + 模型断言，10 分钟）→ S0-01（JSON 单写者 + 原子写，改 db.js 一处即可止血）→ S1-05（唯一性下沉）→ S1-02（验证码统一到 JSON 语义）→ S1-03/S1-08（schema 与清理，可与第 2 节的"合并三实现"一次性消解 9 条漂移）→ 其余按第 2 节顺序。S1-04/S1-07 属"要么修要么删"：SQLite 整链按现状建议**直接删除**而非修复。

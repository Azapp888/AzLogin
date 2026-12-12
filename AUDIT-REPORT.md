# Azapp 统一认证中心 —— 全仓审计报告

- **审计对象**：`AzappLogin`（Express 统一认证中心：MySQL / SQLite / JSON 三套存储实现、OAuth 2.0 授权码、SMTP 验证码、原生 HTML 前端）
- **审计方式**：8 名审计员按范围并行、逐行读完范围内全部文件（含全部内联 `<script>`）；分范围报告见 [`audit/`](audit/)，本报告为去重合成，**每条结论都可回溯到分报告中的 path:line 证据**
- **原始战线**：193 条（S0×11 / S1×44 / S2×67 / S3×71）→ 合并同根因、跨文件重复后，可行动问题 **S0 6 条 / S1 29 条 / S2–S3 按主题归并**
- **证据等级**：标「实测」的条目有隔离实例复现（`PORT=18099`、`DATA_DIR=%TEMP%`，未触碰生产 `data/`）；其余为逐行静态阅读 + 交叉印证
- **审计日期**：2026-12-12

---

## 1 执行摘要

### 总体评级：**D+（不可上生产）**

这不是一个"有几处小毛病"的项目，而是**在认证这个最不该出错的位置上，同时存在"身份可伪造、权限可自取、封禁不生效、凭据明文落盘"四类问题**。当前配置下至少有 4 条链路无需特殊前置条件即可利用；另有 3 套存储实现中 2 套无法按文档启动，使得"可用的那套"恰好是漏洞最多的一套。

一句话结论：**架构方向（统一认证 + OAuth2 + 多存储）没问题，但实现层把"多实现"做成了"多份互相矛盾的安全语义"，把"安全基线"做成了装饰。**

### 必须最先修的 5 件事

| # | 问题 | 位置 | 为什么最优先 |
|---|---|---|---|
| 1 | JWT 密钥回退到公开占位值，`.env` 里就是那个值 | `utils/jwt.js:5`、`.env:15` | 未认证即可伪造**任意用户、任意 scope**（含 admin）的 token，直接打 `/api/oauth/userinfo`。**实测 HTTP 200** |
| 2 | OAuth 错误页未转义 + 全站 CSP 关闭 + 后台同源 | `routes-json/oauth.js:55,58`、`server-json.js:33` | 一次点击 = 在认证主域执行任意脚本 = 全站 API 权限；管理员则接管后台。**实测响应体含原始 `<script>`、无 CSP 头** |
| 3 | OAuth 客户端无归属校验 | `routes-json/clients.js:92,127,158` + `models-json/Client.js`（无 owner 字段） | 任意登录用户重置**他人**应用 `client_secret` 并拿到明文 → 冒用该应用兑换授权。**最易利用的一条** |
| 4 | 授权端点不校验 scope 白名单 | `routes-json/oauth.js:104-135,407-415` | 授权页把未授权 scope 标红，hidden input 却回传未过滤集合 → 任意应用可拿 `read_email/read_phone/admin`。**纯装饰的授权页** |
| 5 | SQLite 分支密码函数漏 `await` + 不校验封禁 | `routes-sqlite/auth.js:83,154,268`；`middleware/auth-sqlite.js` | `!Promise` 恒 false → **任意密码可登录**；被封禁账号照常登录。当前因缺依赖不可达，**一旦补上 `better-sqlite3` 立即变成真实绕过** |

### 三条可串成完整接管的攻击链

1. **身份伪造链**：公开占位密钥自签 JWT → `GET /api/oauth/userinfo` 拿任意用户 PII → `sub` 从 `1000000` 递增枚举全库（[security.md](audit/security.md) S0-01，实测）。
2. **一次点击链**：`authorize` 的 `client_id`/`redirect_uri` 反射 XSS（CSP 关闭）→ 同源 `fetch('/api/admin/users?pageSize=100')` → `reset-password` 接管任意账号；普通用户则把自己的 `refresh` 续到 30 天（[security.md](audit/security.md) S0-02，实测）。
3. **授权码→会话链**：免 `client_secret` 的 `GET /api/auth/oauth/login` + 无 PKCE + `state` 从不校验 + 真实客户端含 4 条通配回调（含明文 http、`localhost`）→ 截获一次 code 即换到本服务 7 天会话，管理员同权（[security.md](audit/security.md) S1-01）。

---

## 2 分级风险清单

### 2.1 S0 阻断（6 条，去重后）

| 编号 | 标题 | 位置 | 证据 | 分报告 |
|---|---|---|---|---|
| S0-1 | JWT 占位密钥 → 任意用户/任意 scope 伪造 | `utils/jwt.js:5,47-56`；`.env:15`；`routes-json/oauth.js:241-258` | **实测**：两个公开占位值分别命中"有/无 `.env`"，`userinfo` 返回 200 | core S0-01、security S0-01 |
| S0-2 | 授权错误页反射 XSS × CSP 关闭 × 后台/API 同源 | `oauth.js:55,58,358-363`；`server-json.js:32-36`；`server-frontend.js:16,41-45` | **实测**：404 响应体含原始 `<script>`，无 CSP 头 | oauth S0-03、security S0-02 |
| S0-3 | `authorize` 不校验 scope 白名单，hidden input 回传未过滤 scope | `routes-json/oauth.js:104-135,407-415` | 静态确认（`optional()` 后直接落库） | oauth S0-01 |
| S0-4 | OAuth 客户端无归属字段，重置/吊销无属主校验 | `routes-json/clients.js:92,127,158`；`models-json/Client.js`（`list(userId)` 的 userId 未使用） | 静态确认 + 测试确认该分支零覆盖 | oauth S0-02、models S3-01 |
| S0-5 | SQLite 认证分支：漏 `await`（任意密码）+ 不查 status | `routes-sqlite/auth.js:83,154,268`；`middleware/auth-sqlite.js:10-21` | 静态确认；**当前不可达**（依赖缺失），修复依赖后立即生效 | routes-mysql S0-01/S0-02 |
| S0-6 | JSON 存储无锁全量重写 + 解析失败静默归零 | `models-json/db.js:35-40`；`data/user_logs.json` 已有两个 `id:1` 撞号痕迹 | 静态确认（`readFileSync`→`writeFileSync`，catch 返回 `[]`） | models S0-01 |

> 归并说明：raw S0 共 11 条，其中 JWT 与反射 XSS 各被两名审计员独立发现（已合并），SQLite 的 3 条（漏 `await`/不查 status/缺依赖）本质是"这一套实现不可信"，合并为 S0-5 并保留 3 个位置。

### 2.2 S1 高危（26 条，按主题归并）

**A. 认证与身份（7）**

| 编号 | 问题 | 位置 |
|---|---|---|
| S1-1 | 代理链销毁客户端 IP：`server-frontend` 用自身 peer IP **覆盖** XFF，后端 `trust proxy=false` → 全站共用一个限流桶、审计 IP 全为代理地址。**打开 `TRUST_PROXY` 也修不好**（被覆盖的是 nginx 地址） | `server-frontend.js:32-37`；`server-json.js:23-29`；`security.js:7-46` |
| S1-2 | 头像上传：扩展名取自 `originalname`、mimetype 客户端可伪造、目录被前端源静态托管 → 同源存储型 XSS | `routes-json/auth.js:28-48,523`；`server-frontend.js:16` |
| S1-3 | 封禁全链路失效：中间件不查 status、`/refresh` 不查 status 且不轮换、被封禁管理员仍可操作后台 | `middleware/auth-json.js:10-21`；`routes-json/auth.js:654-704`；`admin.js:166-200` |
| S1-4 | refresh token 不轮换、每次刷新重置 +30 天、无绝对上限（MySQL 版则完全不校验过期） | `routes-json/auth.js:682-691`；`routes/auth.js:355-373`（对照） |
| S1-5 | 管理员身份 = 可自注册的账号名（`ADMIN_ACCOUNTS` 匹配不区分大小写 vs `exists()` 区分） | `middleware/admin-auth.js:6,19-24`；`models-json/User.js:71-74` |
| S1-6 | 邮箱不唯一 + `findByEmail` 取首条 → 邮箱预占劫持（受害者收码登录落进攻击者账户） | `routes-json/auth.js:135-156,385-401`；`models-json/User.js:21-25` |
| S1-7 | `data/users.json:7` 管理员 `password_hash` 为 `{}`（`JSON.stringify(Promise)` 形状）→ 该账号密码登录永久失效 | `data/users.json:7`；`routes-json/auth.js` 登录路径 |

**B. OAuth2 协议（6）**

| 编号 | 问题 | 位置 |
|---|---|---|
| S1-8 | 授权码 = 完整会话：免 `client_secret` 的 `GET /api/auth/oauth/login` + 无 PKCE + `state` 从不校验 + 4 条通配回调（含 `http://` 与 `localhost`） | `routes-json/auth.js:729-790`；`models-json/Client.js:57-72`；`data/clients.json:29-36` |
| S1-9 | `POST /api/oauth/revoke` 空实现（`revoked:true` 但不落状态），撤销后 token 仍有效至多 7 天；`revoke-app` 反而删掉用户全站会话 | `routes-json/oauth.js:291-295,315-355`；`utils/jwt.js:39`（`jti` 从不入库） |
| S1-10 | 授权码重放处置 `codes.length = 0` 清空**全库所有用户**授权码 → 任何人可 DoS 全站授权流；JSON 读改写无锁可一码双花 | `models-json/AuthorizationCode.js:48-91`；`oauth.js:201-228` |
| S1-11 | 错误响应可枚举客户端/回调白名单并回显 | `routes-json/oauth.js:55-58,229-251` |
| S1-12 | 任意登录用户可创建 `allowedScopes` 含 `admin` 的应用，无审批 | `routes-json/clients.js`；`routes-json/oauth.js:252-274` |
| S1-13 | `remember=true` 直接签发 7 天 JWT；「下次自动授权」对应的 `hasAuthorized` 是死代码 | `routes-json/oauth.js:275-290` |

**C. 部署与装配（6）**

| 编号 | 问题 | 位置 |
|---|---|---|
| S1-14 | MySQL/SQLite 入口零限流、零 CAPTCHA、无 helmet；且缺 `/captcha`、`/avatar`、`/password`、`/oauth`、`/admin` 路由（前端硬调 → 404/恒失败） | `server.js:1-46`；`server-sqlite.js:1-34`；`routes/auth.js`；`routes-sqlite/auth.js` |
| S1-15 | `better-sqlite3` 既未声明也未安装 → SQLite 版 `MODULE_NOT_FOUND`；README 的"三套自由切换"不成立 | `config/database-sqlite.js:1`；`package.json:22-36` |
| S1-16 | `npm start` 只起前端；`start-all.js` 零引用且**未入库** → 照 README 启动后所有 `/api` 502 | `package.json:7-12`；`start-all.js` |
| S1-17 | `cookieDomainRewrite: {'*': ''}` 抹掉 Cookie Domain，与部署文档的父域 SSO 方案直接矛盾（当前 `COOKIE_DOMAIN` 为空，线上并未跨子域共享） | `server-frontend.js:31`；`DEPLOYMENT.md:38-64,168-171` |
| S1-18 | CORS 白名单用裸域名（`azapp.com`）当浏览器 Origin，真实跨域请求必被拒；同一变量在另一入口语义不同 | `server.js:12-18`；`.env:11-12` |
| S1-19 | `middleware/auth.js` 是 async 中间件却无 `try/catch`，DB 抖动 → 未捕获拒绝 → 进程退出；全库无 `uncaughtException`/`unhandledRejection` 兜底 | `middleware/auth.js:5-33`；`server*.js` |

**D. 数据与持久化（5）**

| 编号 | 问题 | 位置 |
|---|---|---|
| S1-20 | `.env` 与 `data/` 明文真实凭据：MySQL root 口令、SMTP 授权码、管理员邮箱、3 组明文 session/refresh token、2 个 client_secret 哈希（cost 10/12 混用）。未入库，但一次备份/打包即泄露 | `.env:10,14,15,21`；`data/sessions.json`；`security.md §5` |
| S1-21 | 验证码三套语义：JSON=sha256+5 次上限+成功即删；MySQL/SQLite=明文+零尝试上限+靠调用方删除 → 6 位码可枚举 | `models-json/EmailVerification.js:66-70`；`models/EmailVerification.js`；`models-sqlite/` |
| S1-22 | 注册/改密无事务（用户+日志+会话三次独立写）；`avatarUrl`/`nickname` 在注册路径未校验 | `routes/auth.js`；`routes-json/auth.js:135-200`；`models/*` |
| S1-23 | JSON 层唯一性不成立：`exists()` 与 `create()` 之间夹约 0.3s bcrypt；email 压根不查重；ID 空间 MySQL 从 1 / JSON 从 1000000 | `models-json/User.js:71-104`；`models-json/db.js:46-50` |
| S1-24 | `database_schema.sql` 缺 `birthday/gender`，`models/User.js:31` 却硬写这两列；migration 无引用且非幂等 → **按文档装 MySQL 后注册必 500** | `database_schema.sql`；`models/User.js:31`；`migrations/` |

**E. 前端（3）**

| 编号 | 问题 | 位置 |
|---|---|---|
| S1-25 | `apps.html` 全字段未转义 + `client_id` 直插内联 `onclick` → 存储型 XSS（数据源是任意用户可创建的 OAuth 应用）；该页本身还是死页面（token 只读不写 + 响应形状解构错） | `public/apps.html:70-80` |
| S1-26 | `login.html` 开放重定向：`startsWith('/')` 放过 `//evil.com` | `public/login.html:315-325` |
| S1-27 | 找回密码全链路缺失（三套实现都没有自助 forgot/reset，文档却宣传"找回验证"） | `routes*/auth.js` |

**F. 工程与测试（2 条，列为 S1 因为它们让上述问题无法回归）**

| 编号 | 问题 | 位置 |
|---|---|---|
| S1-28 | `npm test` 当前**必然失败**：`split.js:179-181` 断言不存在的 `public/icon.png`，`&&` 链断开 → `admin.js` 35 条断言永不执行 | `test/split.js:179-181`；`package.json:13` |
| S1-29 | 越权/撤销/CSRF/scope 提权分支近乎零覆盖（越权 ≈10%、过期失效 ≈5%、CSRF 0%）；5 处写操作副作用全无断言 | `audit/tests.md §1` |

> 编号说明：本表编号（S1-1…S1-29）是**合成编号**，与 `audit/*.md` 里的分报告编号不同；末尾列可回溯分报告。表内 29 项由 44 条原始 S1 合并而来，主要合并：S1-14（core S1-08 + routes-mysql S1-01/S2-11 + ui S2-10）、S1-20（core S1-07 + models S1-07 + security §5）、S1-21（models S1-02 + routes-mysql S1-03）。

### 2.3 S2 / S3 主题汇总（原始 138 条，归并后 34 + 44）

**架构与一致性类**：三入口能力不对齐（安全语义矩阵见 §5.2）；Cookie 策略分散在各路由、无集中模块；`revoke`/`session.revoked`/`jti` 都是死状态；`Client.list(userId)` 参数未使用；模型层零校验导致 `password_hash={}` 这类污染入库。

**认证细节**：登录错误信息泄露账号存在性（剩余次数/锁定/封禁文案四重 oracle）；无失败计数与锁定（MySQL/SQLite）；CAPTCHA 自研数学题可脚本求解且多实例随机失效；`/check` 吞异常返回 `isLoggedIn:false`；`Authorization: Bearer` 被当会话令牌（`middleware/auth.js:6`），跨站令牌可经代理流转。

**限流与日志**：4 个限流器样板重复且 `apiLimiter` 被双重挂载（实际 30/min 而文档称 60）；测试实测每个 admin 请求减 2、余量仅 2 次；日志含 PII 与完整 query（OAuth `code` 被写进 access log）、无轮转、无级别。

**前端**：`admin.html:778` 空验证码被 `Number('')` 变成答案 0（减法 `a==b` 时约 1.75% 可绕过）；日志筛选 action 值与后端写入值错位（三项筛选恒空）；四页重复 173 行；无 CSP/安全头；401/403 无集中处理；`/api/auth/refresh` 从不被调用（30 天 refresh 形同虚设）；可访问性缺口一批。

**契约与文档**：`openapi.yaml` **根本未被任何后端挂载**（前端把 `/api/*` 代理到 8001），文档却两处链接它并宣称可导入 Postman；实现有文档无 / 文档有实现无共 24 条；`api-docs.html` 手写端点表与 openapi 漂移 6 处（漏 `POST /api/oauth/authorize` 等）。

**测试卫生**：`functional.js:242` 会用开发者真实 SMTP 真发邮件；`avatar.js` 会 `rm -rf public/uploads/avatars`（测试动生产目录）；18 个 test-data JSON 已入库、每次运行重写；硬编码 7 个端口与明文账号；无超时/无 `finally` → 残留进程占端口。

**未跟踪文件**：`openapi.yaml`、`public/api-docs.html`、`start-all.js`、`test/test-data-admin/` 不在 git 里 —— 说明这些"文档/入口"从未被版本化，删了也不会有人发现。

---

## 3 架构评估：三套实现是最大的成本，也是最大的风险源

### 3.1 现状

```
server.js(MySQL) ── routes/auth.js ── models/ ────── config/database.js
server-sqlite.js ── routes-sqlite/auth.js ── models-sqlite/ ── config/database-sqlite.js
server-json.js(事实主入口) ── routes-json/{auth,oauth,admin,clients}.js ── models-json/
server-frontend.js ── 静态 + /api 反代
```

问题不在"支持多存储"，而在**三套实现是复制粘贴而非抽象**——复制粘贴导致的安全语义漂移已经在本次审计中直接产生了 3 条 S0 和至少 10 条 S1：

| 能力 | MySQL | SQLite | JSON（生产） |
|---|---|---|---|
| 限流 | 无 | 无 | 有（桶被打穿） |
| CAPTCHA | 无 | 无 | 有（可求解） |
| 密码下限 | 6 位 | 6 位 | 8 位 + 字母数字 |
| 封禁生效点 | 登录+中间件+refresh ✓ | 登录+中间件 ✓ | **仅登录** ✗ |
| refresh 轮换 | 轮换 ✓ | 轮换 ✓ | **不轮换 + 重算 30d** ✗ |
| admin/oauth/clients | 无 | 无 | 有 |
| 验证码存储 | 明文、无上限 | 明文、无上限 | sha256、5 次上限 |
| 唯一性 | DB 唯一键 ✓ | DB 唯一键 ✓ | **无约束** ✗ |
| ID 起点 | 1 | 1 | 1000000 |

**"选哪套存储"等于"选哪档安全等级"，而且官方部署文档 (`DEPLOYMENT.md:196,210`) 指向的是防护最弱的那套。**

### 3.2 建议的架构收敛（一次改动消掉整类缺陷）

1. **一个入口**：`app.js` 导出 `createApp({ models })`，`server.js` 只做 `createApp(...).listen()`。三个 `server*.js` 合并，顺带消灭 CORS/helmet/限流/错误处理的全部漂移（core S1-08、S1-04、S1-18、security S2-03）。
2. **一套业务模型 + 三个薄驱动**：`models-json/` 保留为驱动，`models/` 与 `models-sqlite/` 变成各 ~160 行的适配层，业务逻辑只写一次（models 报告：1359 → ~800 行）。
3. **一套路由**：`createAuthRouter({ models })`，`routes/` 与 `routes-sqlite/` 删除（约 480 行重复，也是"移植时漏 await"这类 S0 的根因）。
4. **一套 Cookie/会话策略**：集中 `cookieOptions` 模块，删除各路由里的散装 `res.cookie`；`Session` 统一采用 MySQL 版"轮换 + 绝对过期 + status 校验"语义。
5. **一套文档源**：`openapi.yaml` 作为唯一真源并真实挂载（`GET /api/openapi.yaml`），`api-docs.html` 改为渲染它（删 90 行手写表，根除 24 条漂移）。

### 3.3 过度设计统计（ponytail 口径：只算能删的）

| 标签 | 最大可删项 | 预计可删 |
|---|---|---|
| `delete` | 两套半成品存储实现（`models/` + `models-sqlite/`）迁移为薄驱动 | ~340 行 |
| `delete` | 两份重复 auth 路由（`routes/` + `routes-sqlite/`） | ~480 行 |
| `delete` | 三入口合并 + 中间件合并（`auth/auth-json/auth-sqlite`） | ~200 行 |
| `delete` | `utils/captcha.js` 全文件 + 前端取题逻辑（挡不住任何脚本，只提供错误安全感） | ~127 行 |
| `delete` | `utils/jwt.js` 三个死函数 + `start-all.js` + `image-to-base64.js` | ~70 行 |
| `shrink` | 4 个限流器 → 工厂（24→3 行）；SQLite DDL 75 行移入 migrations | ~95 行 |
| `shrink` | 测试脚手架 6 份拷贝 → 共享 helper（`request`/`spawn`/`assert`/`solveCaptcha`） | ~430 行 |
| `shrink` | 前端四页重复块 → `public/js/auth-ui.js`（可删 173，新增 ~130） | 净 -40 行 |
| `native`/`stdlib` | HTML 拼串错误页 → 模板/`res.render`；`api-docs.html` → Redoc 渲染 openapi | ~160 行 |

**净删合计 ≈ 1800–2200 行（约占现有 JS+HTML 的 20%），同时去掉"某个特性只在某套实现里存在"整类缺陷。** 这不是"为了删而删"：本次 6 条 S0 中有 3 条直接由复制粘贴漂移产生。

---

## 4 一致性 / 契约 / 文档

### 4.1 API 契约（24 条，完整表见 [oauth-api.md](audit/oauth-api.md) §3）

- **文档有实现无**：`GET /api`、`GET /api/openapi.yaml`（后者必然 404，因为没有任何静态挂载，而前端把 `/api/*` 全代理到 8001）。
- **鉴权/状态码不符**：`GET /api/auth/check` 实际强制 Cookie，文档未声明 security；authorize/token/userinfo 普遍少列 401/404/429/500/413。
- **语义不符**：`revoke` 空实现；文档称 refresh "轮换"实际不轮换；限流"60/min"实际 30（双挂载）；错误体两套约定并存（`{success,message}` vs `{error,error_description}`）。
- **跨后端**：openapi 以单一 `servers` 描述，实际三套入口能力差异巨大（§3.1 矩阵）。
- **前端文档漂移**：`api-docs.html` 手写端点表漏掉 `POST /api/oauth/authorize`（流程必经）、`GET /api/health`、`POST /api/oauth/revoke`、`POST /api/admin/users/:id/revoke-sessions`、`GET /api`、`GET /api/openapi.yaml`。

### 4.2 文档与实现不符（11 条，见 [core.md](audit/core.md) §3.3）

`README` 的「JWT 双令牌」（refresh 实为 opaque 随机串）、「三套存储自由切换」（SQLite 起不来）、「仓库不含 .env」（工作区存在且含真实凭据）、默认端口 8001 vs 代码 3000；`DEPLOYMENT.md` 的父域 Cookie 方案被代理抹掉、`pm2 start server.js` 指向零防护入口、邮件标题 ACAPP vs Azapp。

---

## 5 测试评估

| 指标 | 结果 |
|---|---|
| 覆盖面 | 36 个 JSON 端点，30 有覆盖（83%）；**零覆盖 6 个**：`login-with-code`、`oauth/login`、`oauth/revoke`、`clients/revoke`、`clients/:id`、`admin/users/:id/revoke-sessions` |
| 越权 | ≈10%（`admin` 写端点、`clients` 归属全都不测"另一个用户"） |
| 过期/失效 | ≈5%；CSRF **0%** |
| 断言质量 | 正向仅 `status/success` ≈30 条（17%）、负向仅 `status` ≈20、恒真 ≈6、只 `console.log` 3；**5 处写操作副作用零断言** |
| 当前可运行性 | **`npm test` 必然失败**（`public/icon.png` 已移除），且失败点在 `split` → `admin` 永不执行 |
| 副作用 | 会真发 SMTP 邮件、会 `rm -rf public/uploads/avatars`、会改写 18 个入库的 test-data JSON |

结论：测试给了"全绿"的错觉，却恰好把本次最严重的 6 个端点与 3 条攻击链全部留在盲区。**先修 `npm test` 再谈覆盖率**。

---

## 6 已排除的怀疑（8 条，避免复核重复劳动）

| 假设 | 结论 | 依据 |
|---|---|---|
| CORS 反射任意 Origin | 不成立 | `server-json.js:46-57` 严格白名单，不匹配时 500 但**不回显** |
| 跨站读取（CORS+credentials） | 当前不成立 | `SameSite=lax` + 白名单；仅未来 `SameSite=none` 时成立 |
| SMTP 头注入 | 不成立 | `isEmail().normalizeEmail()` 前置 + nodemailer 拒绝 CRLF |
| `redirect_uri` 前缀绕过 | 不成立（精确匹配部分） | 先精确匹配，`/*` 分支用 `startsWith(prefix + '/')` |
| SQL 注入 | 不成立 | 全部参数化 / 预编译；JSON 层无 SQL |
| 6 位验证码暴力枚举 | 当前不成立 | JSON 层 5 次作废 + 登录限流 |
| `alg:none` / 算法混淆 | 不成立 | jsonwebtoken 9 拒绝；S0-1 走的是真实 HS256 + 泄露密钥 |
| bcrypt 时序 / 哈希强度 | 不成立 | cost 12；非 `$2` 前缀直接 false（也因此挡住了 `password_hash:{}`） |

---

## 7 修复路线图

### 立即（1–2 天，止血，均为小改动）

1. 轮换 `.env` 全部凭据（JWT_SECRET/DB root/SMTP），`utils/jwt.js:5` 去掉回退 + 启动 fail-fast（缺失或 <32 字节即退出）；`jwt.verify` 限定 `algorithms:['HS256']` + `issuer`。
2. `oauth.js:55,58` 加 `escapeHtml`（同文件已有）；`server-json.js` 打开 CSP；`server-frontend.js` 加 helmet。
3. `clients.js` 三个端点加属主校验；`Client` 加 `owner_id`。
4. `oauth.js` 的 scope 与 `allowed_scopes` 求交，拒绝未授权 scope。
5. `routes-sqlite/auth.js` 补 3 处 `await` + status 校验（或干脆删掉 SQLite 分支，见路线图中期）。
6. `server-frontend.js:32-37` 透传 XFF 而非覆盖；`server-json.js` 无条件 `trust proxy`（仅监听 127.0.0.1 时安全）。
7. 头像上传：按 magic bytes 决定扩展名或服务端转码；上传目录单独 `Content-Disposition: attachment`。
8. `data/users.json:7` 修复管理员 `password_hash`（改用邮箱验证码登录或重置）。

### 短期（1–2 周，结构性）

1. 合并三入口/三模型/两份路由（§3.2），一次性消掉 S1-1/S1-14/S1-15/S1-16/S1-18/S1-24 及整类漂移。
2. `/refresh` 轮换 + 绝对过期 + 查 status；封禁时同时删除该用户会话。
3. 实装 `/oauth/revoke`（`jti` 入库黑名单或 `Session.client_id` 关联）；授权码重放改为"只作废该码"。
4. 验证码统一为"哈希存储 + 5 次上限 + 成功即删"；删除自研 CAPTCHA，改邮箱码 + 双维度限流。
5. 注册/改密加事务；邮箱唯一性预检；`exists`/`findByAccount` 统一小写。
6. 管理员只认 `user.role='admin'`，删除 `ADMIN_ACCOUNTS` 分支与注释示例。
7. 修 `npm test`（改断言或补 icon），测试脚手架抽公共 helper，补越权/撤销/续期用例。
8. `.gitignore` 补 `*.db`；`openapi.yaml` 挂载为 `GET /api/openapi.yaml`。

### 中期（结构性重构）

1. `public/js/auth-ui.js` 收拢四页重复；删死页面 `apps.html` 或修通它（`azapp_token` 写入 + `/my-apps` 解构）。
2. `api-docs.html` 改为渲染 openapi，保留单一真源。
3. 依赖复核：用公共 registry 跑 `npm audit --production`，逐个确认 `bcryptjs@2.4.3`、`nodemailer@6.10.1`、`http-proxy-middleware@3.0.7`、`express-rate-limit@8.6.1`。
4. 给写端点加 Origin/Referer 校验（一处中间件覆盖全部），为未来 `SameSite=None` 留路。

---

## 8 覆盖证明

| 范围 | 文件数 | 行数 | 报告 |
|---|---|---|---|
| 后端基础设施（入口/配置/中间件/工具/文档） | 26 | 1678 | [audit/core.md](audit/core.md) |
| 三套数据模型 + schema/migrations/data | 24 | 1886 | [audit/models.md](audit/models.md) |
| MySQL/SQLite 路由 | 2 | 1091 | [audit/routes-mysql.md](audit/routes-mysql.md) |
| JSON 路由 auth + admin | 2 | 1233 | [audit/routes-json-auth.md](audit/routes-json-auth.md) |
| OAuth2 + API 契约 | 4 | 1907 | [audit/oauth-api.md](audit/oauth-api.md) |
| 前端四页面 | 4 | 2959（内联 JS 1306） | [audit/ui.md](audit/ui.md) |
| 测试 | 6 | 1684 | [audit/tests.md](audit/tests.md) |
| 独立安全复审（跨文件链路） | 22 | 交叉读入 | [audit/security.md](audit/security.md) |

**未覆盖 / 假设**：

- `package-lock.json` 仅做版本提取与 CVE 对照，未逐包审计；`npm audit` 在本机 registry 不可用（已记录证据）。
- 依赖 CVE 有 4 个包标"待验证"，需公共 registry 复核。
- 未做 fuzzing、未做 MySQL 实库联调（本机无 MySQL 服务）、未做多实例/负载测试。
- 工作区 `openapi.yaml`、`public/api-docs.html`、`start-all.js` 未纳入 git，其"是否早已被线上使用"无法从仓库判定。
- 动态验证均在隔离实例进行，未改动 `data/` 与 `test/test-data/`；审计结束后 `test/` 夹具已还原。

---

## 9 附：分报告索引

| 报告 | 内容 |
|---|---|
| [audit/core.md](audit/core.md) | 三入口/配置/中间件/工具/文档，25 条（S0=1）+ 三入口能力矩阵 + 依赖实装矩阵 |
| [audit/models.md](audit/models.md) | 三套模型 7 条漂移主轴，26 条（S0=1）+ 合并可删行数表 |
| [audit/routes-mysql.md](audit/routes-mysql.md) | 两份 auth 路由逐行对比，26 条（S0=3）+ 三方契约对照表 |
| [audit/routes-json-auth.md](audit/routes-json-auth.md) | JSON auth/admin 逐行，32 条（S1=4） |
| [audit/oauth-api.md](audit/oauth-api.md) | OAuth2 + openapi 一致性，23 条（S0=3）+ 24 条契约差异表 |
| [audit/ui.md](audit/ui.md) | 四页逐行（2959 行 / 内联 JS 1306 行），25 条（S1=3）+ 合并重构 5 步 |
| [audit/tests.md](audit/tests.md) | 6 套测试实跑 + 覆盖矩阵，21 条（S0=1） |
| [audit/security.md](audit/security.md) | 跨文件漏洞链路，15 条（S0=2）+ 8 条已排除假设 + 安全语义矩阵 |

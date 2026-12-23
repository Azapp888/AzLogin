# AzLogin 改造验收契约（R1 冻结版）

> 本文件是 `azlogin-refactor` 后续实现（t2/t3）、验证（t4/t5）、评审（t6/t7）与集成（t8）共用的**客观契约**。
> 任何数字都可由同目录脚本复算；任何"当前行为"都以 2026-12-23 在 `HEAD f1ca917` 上实测为准。
> 冻结的责任人：analyst（t1）。修改本契约需要队长重新指派并记录修订理由。

- 工作区：`C:\Users\阿泽Aza\Documents\Kaifa_venue\Linux\Html\AzappLogin`
- 基线提交：`f1ca917`（`docs(release): v1.2.0 发布说明`），工作区在基线测量时无生产代码改动
- 运行环境：Windows 11 / PowerShell 5.1 / Node.js **v24.16.0** / npm 11.13.0 / Edge 159.0.4402.72
- 交付脚本：
  - [`test/perf/count-loc.js`](../../test/perf/count-loc.js)
  - [`test/perf/hotpath-bench.js`](../../test/perf/hotpath-bench.js)
  - [`test/ui/verify-ui.js`](../../test/ui/verify-ui.js)
  - 基线数据：[`baseline.json`](baseline.json)（模型/HTTP 基准）、[`ui-baseline.json`](ui-baseline.json)（UI 检查）

---

## 0 结论摘要

| 维度 | 基线实测 | 目标 | 判定方式 |
|---|---|---|---|
| 生产代码物理行（真实口径） | backend **5928** / frontend **4469** / all **10397** | backend ≤3125 / frontend ≤2082 / all ≤5198 | `node test/perf/count-loc.js --max=N` |
| 任务书里记录的行数（已废弃） | 5321 / 4165 / 9486 | — | 见 §3.2：这是旧 PowerShell 管道在有中文行时**丢行**的结果，不是物理行数；预算已按真实基线修订（§9 修订记录） |
| 模型层热路径（10k sessions / 5k users） | Session 52.4 / User.findById 101.0 / User.findByEmail 104.6 ops/s | ≥100× | `node test/perf/hotpath-bench.js --mode=assert` |
| HTTP 受保护读 p95（暖进程、大合成数据） | 421 ms | ≥5× 改善（≤84 ms） | 同上 |
| HTTP 健康检查 p95 | 15.7 ms | 不回退（≤1.2×） | 同上 |
| `npm test` | exit 0，184 通过 / 0 失败 | 保持全绿且断言数不减少 | §5.1 |
| `node test/regression.js` | exit 0，13 通过 / 0 失败 | 保持全绿 | §5.1 |
| UI 检查（Edge headless，5 页 × 5 视口 + 流程） | 195 通过 / 9 失败 / 0 跳过 | 0 失败 | `node test/ui/verify-ui.js --assert` |

---

## 1 功能保留矩阵（所有当前可用行为都不得回退）

规则：**矩阵内每一项在改造后都必须仍然可用**。允许改变的是实现方式与行数，不允许改变对外行为（HTTP 路径、方法、请求/响应字段、状态码语义、页面 id、内联事件函数名、测试断言依赖的字面串）。若某项确实要下线，必须在 §7 的"明确不适用"表里给出理由并得到评审同意。

### 1.1 公开页面（`server-frontend.js` 静态托管 `public/`）

| 页面 | 路由 | 用途 | 保留要求 |
|---|---|---|---|
| `login.html` | `/login`、`/`（`server-frontend.js` 对 `/` 返回 `index.html`） | 登录 / 验证码登录 / 注册 | 三个页签（`data-tab=code/password/register`）、CAPTCHA、`#message`、`getRedirectUrl`、全部 id（见 DESIGN-BRIEF §6） |
| `index.html` | `/`、`/index.html` | 个人中心：资料、头像上传、已授权应用、撤销授权 | 全部 id 与 `@media (max-width: 768px)`、`@media (max-width: 480px)` 字面量 |
| `admin.html` | `/admin.html` | 管理后台：登录态两屏、统计、用户/会话/日志三面板 | 全部 id、内联函数名（`banUser` `unbanUser` `unlockUser` `deleteUser` `resetPassword` `openUserDetail` `revokeApp` `revokeSession` `pagerGo`） |
| `apps.html` | `/apps.html` | 已授权应用列表 / 撤销授权 | `#app`；**登录态判定必须改为 cookie 会话**（已知缺陷，见 §2） |
| `api-docs.html` | `/api-docs.html` | API 文档 | 端点表、`GET /api/openapi.yaml` 链接 |
| 静态资产 | `/css/theme.css`、`/icon.svg`、`/icon-dark.svg`、`/favicon.svg`、`/mark.svg` | 样式与 logo | 全部 200；不得引入外部 http(s) 资源 |
| 上传文件 | `/uploads/**` | 头像 | 三个入口都必须保留 `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`，且排在通用 static 之前 |

约束：所有页面保持 `<html lang="zh-CN">`、`<meta name="viewport" ...>`、无外链 JS/CSS/字体/图片，不使用打包器（DESIGN-BRIEF §6）。

### 1.2 API 路由族（生产入口 `server-json.js`）

路由挂载：`/api/auth`、`/api/oauth`、`/api/clients`、`/api/admin`，另有系统端点。

| 族 | 端点（方法与路径） | 关键行为 |
|---|---|---|
| system | `GET /api` | `{success, service:'azapp-unified-auth', version}` |
| system | `GET /api/health` | `{success, message, database, frontend}` |
| system | `GET /api/openapi.yaml` | 返回 `openapi.yaml`（200） |
| auth | `GET /api/auth/captcha` | `{captchaId, question}` |
| auth | `POST /api/auth/register` | 校验 account/password/nickname/email/phone + CAPTCHA；成功建会话并设 Cookie |
| auth | `POST /api/auth/login` | 账号或邮箱登录；封禁 403、锁定 429、无密码哈希 400；失败计数与锁定 |
| auth | `POST /api/auth/send-code` | 60s 频率限制，SMTP 发信 |
| auth | `POST /api/auth/login-with-code` | 验证码登录/自动注册；同邮箱多账号拒绝 |
| auth | `POST /api/auth/logout` | 需登录；删会话、清 Cookie |
| auth | `GET /api/auth/profile` | 需登录；返回公开用户字段 |
| auth | `POST /api/auth/avatar` | 需登录；multipart；按 magic bytes 定扩展名；≤2MB |
| auth | `PUT /api/auth/profile` | 需登录；改昵称/头像 URL/邮箱（邮箱唯一） |
| auth | `PUT /api/auth/password` | 需登录；校验旧密码；轮换全部会话 |
| auth | `POST /api/auth/refresh` | 轮换 session+refresh；30 天绝对上限；封禁拒绝 |
| auth | `GET /api/auth/check` | 需登录；返回用户 |
| oauth | `GET /api/oauth/authorize` | 授权确认页；未登录 302 到 `/login?redirect=`；封禁 401；scope 求交 |
| oauth | `POST /api/oauth/authorize` | 需登录；生成授权码并 302 回调；拒绝时 `error=access_denied` |
| oauth | `POST /api/oauth/token` | `authorization_code` + `client_secret`；不匹配/过期/重放分别报错 |
| oauth | `GET /api/oauth/userinfo` | Bearer；客户端存在、jti 未撤销、用户存在且未封禁；按 scope 返回字段 |
| oauth | `POST /api/oauth/revoke` | 需登录；只能撤销自己的 jti；真实落库 |
| oauth | `GET /api/oauth/my-apps` | 需登录；返回授权记录 |
| oauth | `POST /api/oauth/revoke-app` | 需登录；只撤销该应用授权，不踢其他会话 |
| clients | `POST /api/clients` | 需登录；建应用（owner_id = 当前用户） |
| clients | `GET /api/clients` | 只返回自己的应用 |
| clients | `POST /api/clients/:clientId/regenerate` | 仅属主；非属主 404 |
| clients | `POST /api/clients/:clientId/revoke` | 仅属主；非属主 404 |
| clients | `GET /api/clients/:clientId` | 仅属主；不回传 secret |
| admin | `GET /api/admin/stats` | 需管理员 |
| admin | `GET /api/admin/users` | 关键词/状态/分页 |
| admin | `GET /api/admin/users/:id` | 用户详情 + 会话 + 日志 |
| admin | `PUT /api/admin/users/:id/status` | 封禁/解封，同时清理会话 |
| admin | `POST /api/admin/users/:id/unlock` | 解锁 |
| admin | `POST /api/admin/users/:id/reset-password` | 重置密码 |
| admin | `DELETE /api/admin/users/:id` | 删除用户（不能删自己） |
| admin | `GET /api/admin/sessions` | 会话分页 |
| admin | `POST /api/admin/sessions/:id/revoke` | 吊销会话 |
| admin | `POST /api/admin/users/:id/revoke-sessions` | 吊销该用户全部会话 |
| admin | `GET /api/admin/logs` | 日志分页 + 按用户/动作筛选 |
| admin | `GET /api/admin/users/:id` 等写端点 | 不能封禁/删除自己（实测 35 条 admin 测试覆盖） |

`openapi.yaml` 已挂载 `GET /api/openapi.yaml`（实测 200）。`api-docs.html` 的端点表必须与它保持一致（允许改造时把手写表改为渲染 openapi，但端点必须齐全）。

### 1.3 OAuth 语义（不得回退）

| 语义 | 基线行为 | 要求 |
|---|---|---|
| 授权码 | sha256 存储、10 分钟 TTL、单次使用、码+client_id+redirect_uri 三重匹配 | 保留 |
| 授权码重放 | 只作废当前码（不是全库） | 保留 |
| client_secret | bcrypt 校验，明文只在创建/重置时返回一次 | 保留 |
| redirect_uri | 精确匹配 + 末尾 `/*` 前缀匹配 | 保留（收紧通配属于可选的审计项 S1-8，见 §2） |
| scope 求交 | 授权码/JWT 内的 scope = 请求 ∩ `client.allowed_scopes` | 保留，且不得新增提权路径 |
| refresh | 一次性轮换，绝对 30 天上限，封禁即拒 | 保留 |
| revoke | `jti` 落库，userinfo 校验；只能撤销自己的 token | 保留 |
| userinfo | 客户端存在、未撤销、用户存在且未封禁；`read_email`/`read_phone`/`admin` 决定返回字段 | 保留 |
| PKCE | **基线未实现**（FIX-REVIEW S1-8 部分修） | 可作为审计补强项实现，但不得破坏现有不带 PKCE 的授权码流程（向后兼容） |
| `state` | 基线回传但不校验 | 同上：可补强，但回调必须仍原样回传 `state` |

### 1.4 会话 / 锁定 / 验证码 / 头像 / 日志 / 管理员

| 机制 | 基线行为 | 要求 |
|---|---|---|
| 会话 Cookie | `session_token`（7 天）+ `refresh_token`（30 天），`httpOnly`，`sameSite` 可配，`COOKIE_DOMAIN` 可配 | 保留；Cookie 名不变 |
| 中间件 | 每请求回查会话有效期 + 用户 status；过期/封禁即删会话并发 401 | 保留，且不得因提速跳过 status 检查 |
| 失败锁定 | 5 次失败锁 15 分钟（`MAX_FAILED_ATTEMPTS`），成功清零 | 保留 |
| 验证码 | 邮箱验证码 sha256 存储、5 次上限、成功即删、60s 发送间隔 | 保留（MySQL/SQLite 分支统一语义属审计项 S1-21） |
| 头像 | magic bytes 决定扩展名；文件名 `avatar_<uid>_<hex><ext>`；旧文件删除 | 保留 |
| 日志 | `UserLog` 记录 register/login/logout/oauth/... 动作，admin 可筛选 | 保留；`admin.html` 的 `ACTION_LABELS` 必须覆盖所有后端写入的 action |
| 管理员 | 只认 `user.role === 'admin'`（不再读 `ADMIN_ACCOUNTS`） | 保留 |
| 限流 | `/api/` 60/min、登录 10/min、注册 5/min、发码 3/min（每 IP） | 保留；不得因改造变成无限流 |

### 1.5 启动脚本与环境变量

`package.json` 脚本必须继续可用：`start`（前端）、`start:backend`、`start:frontend`、`start:mysql`、`start:json`、`start:all`、`dev`、`test`。

| 环境变量 | 作用 | 要求 |
|---|---|---|
| `PORT` / `FRONTEND_PORT` / `FRONTEND_ORIGIN` / `BACKEND_URL` | 端口与代理 | 保留 |
| `DATA_DIR` | JSON 存储目录 | 保留（基准与测试靠它隔离） |
| `JWT_SECRET` | ≥32 字符，否则拒绝启动 | 保留 fail-fast |
| `JWT_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` / `OAUTH_ACCESS_TOKEN_EXPIRES_IN` / `OAUTH_ISSUER` | token 参数 | 保留 |
| `TRUST_PROXY` | 反代跳数；显式 `false` 才关闭 | 保留语义 |
| `CORS_ORIGINS` / `SITE_AZAPP_DOMAIN` / `SITE_AZKPOP_DOMAIN` / `SITE_AZMUSIC_DOMAIN` | 跨域白名单 | 保留 |
| `COOKIE_DOMAIN` / `COOKIE_SECURE` / `COOKIE_SAME_SITE` | Cookie 策略 | 保留 |
| `DB_*` | MySQL 入口 | 保留 |
| `SMTP_USER` / `SMTP_PASS` | 发信 | 保留 |
| `PUBLIC_BASE` | OAuth 授权页头像绝对 URL | 保留（建议 .env.example 补上） |

### 1.6 三个入口的现状

| 入口 | 现状（基线） | 保留要求 |
|---|---|---|
| `server-json.js` | 事实主入口：auth/oauth/clients/admin + 系统端点 + 静态页 | 全功能保留 |
| `server-frontend.js` | 静态页 + `/api` 反代 + `/uploads` 硬化 | 保留；页面对 `/api` 的同源调用不能变 |
| `server.js`（MySQL） | 只挂 `/api/auth`，无 oauth/clients/admin | 保留现有能力；**能力扩张不是本契约的要求**，但也不能丢失已有端点 |
| `server-sqlite.js` | 只挂 `/api/auth`，依赖可选的 `better-sqlite3` | 同上；缺依赖时必须给出可执行的中文提示 |

统一入口（`app.js` + `createApp({models})`，审计 §3.2 的建议）属于允许的实现方式，但必须保证上表能力全部保留，且 `test/perf/count-loc.js` 会把新增的 `app.js` 计入 backend。

### 1.7 "更快的模型接入"在本仓库的解释

本仓库没有任何 AI/LLM 功能。**"更快的模型接入"= 数据模型 / 存储访问层热路径**（`models-json` 读写 JSON 文件的 O(n) 全量扫描、每次请求同步读盘）。本契约**不要求也不允许**新增 AI/LLM 功能。

---

## 2 已知缺陷修复清单

来源：`AUDIT-REPORT.md`（S0×6、S1×29）与 `audit/FIX-REVIEW.md`（已修 5/6 S0、14/29 S1，残余 S0=1、S1=15）。**FIX-REVIEW 标为已修的项只需回归覆盖，不重复修；未修/部分修项必须在本轮收口或有明确不适用证据。**

状态说明：✅ 已修（只需回归） · ⚠️ 部分修 · ❌ 未修。

### 2.1 S0（6）

| # | 缺陷 | FIX-REVIEW 状态 | 本轮要求 / 验收方式 |
|---|---|---|---|
| S0-1 | JWT 占位密钥 → 任意用户伪造 | ✅ | 回归：`regression.js` a、`verify-jwt.js`（缺/短密钥 fail-fast） |
| S0-2 | 授权错误页反射 XSS + CSP 关闭 | ✅（API 侧） | 回归：`regression.js` c、`verify-oauth.js`；前端 CSP 仍 `'unsafe-inline'`（见 S1-25/26） |
| S0-3 | authorize 不校验 scope 白名单 | ✅ | 回归：`regression.js` d、`verify-oauth.js` |
| S0-4 | OAuth 客户端无属主校验 | ✅ | 回归：`regression.js` e、`verify-oauth.js` |
| S0-5 | SQLite 漏 `await` + 不查 status | ✅（仅静态） | 回归：`verify-backends.js`；运行时需装 `better-sqlite3`（基线未装） |
| S0-6 | JSON 存储无锁全量重写 + 解析失败静默归零 | ❌ | **本轮必须修**：`models-json/db.js` 的并发写（锁/原子化）与解析失败不得静默丢弃。验收：并发写不丢数据的单测或热路径基准中的数据完整性断言（`hotpath-bench` 只测读，需另加写入一致性用例）。 |

### 2.2 S1（29）

| # | 缺陷 | 状态 | 本轮要求 / 验收方式 |
|---|---|---|---|
| S1-1 | 代理链销毁客户端 IP | ✅ | 回归：`verify-server.js` |
| S1-2 | 头像上传同源 XSS | ✅ | 回归：`regression.js` f |
| S1-3 | 封禁全链路失效 | ✅ | 回归：`regression.js` h、l |
| S1-4 | refresh 不轮换 / 每次 +30d | ✅ | 回归：`regression.js` g、`verify-auth.js` |
| S1-5 | 管理员 = 可自注册账号名 | ✅ | 回归：`regression.js` i、`verify-admin.js` |
| S1-6 | 邮箱不唯一 → 预占劫持 | ✅ | 回归：`verify-auth.js` |
| S1-7 | 管理员 `password_hash={}` | ✅ | 回归：`verify-admin.js` |
| S1-8 | 免 secret 登录 + 无 PKCE + state 不校验 + 通配回调 | ⚠️ | 无 secret 端点已删（必须保持删除）；**PKCE/state/通配回调属可选补强**，若做需向后兼容（§1.3）。验收：现有 `oauth.js` 39 条测试全绿 + `verify-oauth.js` |
| S1-9 | revoke 空实现 / revoke-app 踢全站 | ✅ | 回归：`regression.js` j、k、m |
| S1-10 | 授权码重放清空全库 | ✅ | 回归：`verify-oauth.js`（重放只作废当前码） |
| S1-11 | 错误响应可枚举客户端/回调 | ⚠️ | 小幅：不回显 `client_id`/`redirect_uri`，或文档记录不适用理由。验收：`regression.js` c 仍绿 |
| S1-12 | 任意用户可建含 `admin` scope 的应用 | ❌ | **本轮修**：`allowedScopes` 取值白名单（或 admin scope 需管理员审批）。验收：新建应用请求 `allowedScopes:['admin']` 被拒/降级，且正常应用仍可建 |
| S1-13 | `remember=true` 直接 7 天 JWT | ❌ | **本轮修**：remember 不得越过会话/refresh 上限。验收：断言 remember token 的 exp 不超过上限 |
| S1-14 | MySQL/SQLite 入口零防护 + 缺路由 | ⚠️ | 防护已补；能力缺口按 §1.6 记为现状。验收：`verify-backends.js` 保持全绿 |
| S1-15 | `better-sqlite3` 未声明 | ✅ | 回归：`verify-backends.js` |
| S1-16 | `npm start` 只起前端 / start-all 未入库 | ✅ | 回归：`verify-backends.js`（start:all 声明）；`start-all.js` 必须入库 |
| S1-17 | `cookieDomainRewrite` 抹掉 Domain | ❌ | **本轮修或记录不适用**：若保留 `COOKIE_DOMAIN` 配置语义，代理不得抹掉。验收：文档说明 + 若修则断言代理配置 |
| S1-18 | CORS 裸域名当 Origin | ✅ | 回归：`verify-server.js` |
| S1-19 | async 中间件无 try/catch / 无进程兜底 | ⚠️ | 本轮：三个入口都要有进程级兜底（或统一入口后只剩一个）。验收：`verify-server.js` 断言 + 源码检查 |
| S1-20 | `.env`/`data` 明文凭据 | ⚠️ | 运维项：凭据轮换、清 `data/sessions.json`。代码侧无验收，文档记录 |
| S1-21 | 验证码三套语义 | ❌ | **本轮统一**：MySQL/SQLite 也哈希 + 尝试上限 + 成功即删（或明确不适用范围）。验收：`verify-backends.js` 新增断言或测试 |
| S1-22 | 注册/改密无事务 + `avatarUrl`/`nickname` 未校验 | ❌ | **本轮修**：注册路径校验 `avatarUrl`/`nickname`；JSON 写操作加锁（与 S0-6 同一方案）。验收：注册传非法 avatarUrl → 400 |
| S1-23 | JSON 唯一性不成立 / ID 起点不一 | ⚠️ | 本轮：`exists`+`create` 原子化（与 S0-6 同一把锁）。验收：并发注册同账号只成功一次 |
| S1-24 | schema 缺列 / migration 非幂等 | ✅ | 回归：`verify-backends.js` |
| S1-25 | `apps.html` 未转义 + `client_id` 直插 onclick + 死页面 | ❌ | **本轮修**：全字段转义、`data-*` 事件绑定、登录态改 cookie（§2.4 UI-1）。验收：`verify-ui.js` 的 apps 流程 |
| S1-26 | `login.html` 开放重定向 `//evil.com` | ❌ | **本轮修**：`getRedirectUrl` 拒绝 `//` 与协议相对地址。验收：`verify-ui.js` 静态/浏览器断言或新增测试 |
| S1-27 | 找回密码全链路缺失 | ❌ | 功能缺口：README 曾宣传。**本轮明确不适用**（需 SMTP + 新端点，超出重构范围），在 §7 记录 |
| S1-28 | `npm test` 必然失败 | ✅ | 回归：`npm test` exit 0 |
| S1-29 | 越权/撤销/CSRF 覆盖不足 | ⚠️ | 本轮：新增断言（至少 CSRF/Origin 或文档记录不适用）。验收：`regression.js` 条数不减少 |

### 2.3 UI 已知缺陷（本轮必须修）

| # | 缺陷 | 证据 | 验收 |
|---|---|---|---|
| UI-1 | `apps.html` 用 `localStorage.azapp_token` 判定登录，全站无写入点 → 已登录用户永远看到"请先登录" | `verify-ui.js` `apps-logged-in-state` 基线 fail（静态 + 浏览器流程都复现） | 改为 cookie 会话探测（`/api/auth/check`）或由 index 写入 token；`apps-logged-in-state` 必须 pass |
| UI-2 | `admin.html` `ACTION_TABELS` 缺 `update_password`（MySQL 路由写入的 action 无中文标签） | `verify-ui.js` `admin-action-labels` 基线 fail | 补齐或改为渲染后端 label；必须 pass |
| UI-3 | 移动端触摸目标 < 32px：`admin.html#captcha-refresh`（21×24）、`apps.html`/`api-docs.html` 导航 logo 链接（高 24） | 5 视口浏览器检查基线 fail 4 条 | 命中区 ≥ 40×40（移动端 44）；对应检查 pass |
| UI-4 | 前端 CSP 因内联脚本/`onclick` 保持 `'unsafe-inline'`（对 XSS 无缓解） | `server-frontend.js:22-38` | 允许外置脚本后收紧；若不收紧需在文档记录理由（与 S1-25/26 的修复配合） |

### 2.4 其余可复现实测（基线）

- `npm test` 全绿（184 条），但测试会改写受版本控制的 `test/test-data-*` 夹具（UI-REVIEW 残余 #8）；本轮允许，但建议加 `.gitignore`。
- 多个测试套件端口写死（UI-REVIEW 残余 #1，P2）；若端口被占会静默连到别人的服务。

---

## 3 生产代码物理行指标

### 3.1 口径（`test/perf/count-loc.js`）

**物理行 = LF 字节数**（与 `wc -l` 相同：末尾换行只结束最后一行，不额外产生空行）。按原始字节统计，因此不受终端代码页、Node 版本、操作系统影响。

统计集合（固定，脚本内写死）：

- backend：根目录 `server*.js`、`start-all.js`、`app.js`（若存在）+ `routes*/`、`models*/`、`middleware/`、`utils/`、`config/` 下的 `.js/.html/.css/.svg`
- frontend：`public/**` 下的 `.js/.html/.css/.svg`
- 排除：`node_modules`、`data`、`test`、`audit`、`public/uploads`、设计/发布文档、媒体文件

### 3.2 基线复算与口径差异（重要，以本表实测为准）

`node test/perf/count-loc.js` 的实测（HEAD f1ca917）：

| 范围 | 文件数 | **真实物理行（本契约采用）** | 任务书记录值 | 差值 |
|---|---|---|---|---|
| backend | 43 | **5928** | 5321 | −607 |
| frontend | 10 | **4469** | 4165 | −304 |
| all | 53 | **10397** | 9486 | −911 |

原因（可复现）：任务书里的 5321/4165/9486 是 PowerShell 5.1 `Get-Content | Measure-Object -Line` 的结果。PS 5.1 的 `Get-Content` 默认按 **ANSI（本机 cp936/GBK）** 解码 UTF-8 文件，中文字节对吃掉后面的换行字节，导致**含中文的行被并进上一行**：

```
PS> Get-Content utils\image-sniff.js | Measure-Object -Line     # 22
PS> [System.IO.File]::ReadAllLines('utils\image-sniff.js').Count # 26 (真实)
```

该误差只在"中文行"处出现（43 个后端文件里 17 个受影响），所以不是固定比例，也不能用估算系数换算。**本契约采用真实物理行数（backend 5928 / frontend 4469 / all 10397）作为基线**，并按"砍掉整整一半"修订预算：all ≤5198（10397/2 向下取整）、frontend ≤2082、backend ≤3125（5198 − 前端已交付 2073）。原预算 2660/4743 是基于失真的 9486 口径算出的过严目标，修订理由见 §9。

### 3.3 目标与验收命令

| 范围 | 基线 | 预算 | 命令 |
|---|---|---|---|
| backend | 5928 | ≤3125 | `node test/perf/count-loc.js --scope=backend --max=3125` |
| frontend | 4469 | ≤2082 | `node test/perf/count-loc.js --scope=frontend --max=2082` |
| all | 10397 | ≤5198 | `node test/perf/count-loc.js --scope=all --max=5198` |

总预算以 `all ≤5198` 为准（真实基线的 50.0%）；两个分项预算之和 3125+2082=5207 略高于 5198，只作并行实现阶段的独立参考，最终必须同时满足 all 与各分项。脚本输出 JSON（`measured`、`contractReference`、`budget`、`allScopes`），`--max` 超预算时 exit 1。

### 3.4 禁止的凑数方式

**禁止**：把代码压缩成超长单行、用生成/混淆代码替代手写源码、删除功能或页面来减行、用 `/* */` 把代码注释掉、把逻辑藏进 `node_modules` 或外部依赖、把文件移出统计目录（例如把路由挪到 `lib/`）来规避统计。

**允许**：真正的去重与抽象（合并三入口/三模型/两份路由、共享 Cookie/限流/测试脚手架）、删除死代码/死文件、把重复内联块抽成共享模块、精简注释（保留关键决策注释）。

源码必须保持可读可维护：每个文件仍然可被 `node --check` 通过、函数与注释保持人类可读。

---

## 4 热路径性能契约（`test/perf/hotpath-bench.js`）

### 4.1 测量方法

- **fixture**（`--seed=20261223` 确定性生成，临时 `DATA_DIR`）：5000 users、10000 sessions、5000 email_verifications、20000 user_logs、500 oauth_authorizations、3 个空集合；`baseline.json` 记录约 12.9 MB。
- **探针**：每个集合的最后一条（最坏情况全表扫描），`Session.findBySessionToken`、`User.findById`、`User.findByEmail`。
- **模型层**：300 ms 预热后连续采样 1500 ms，记录 ops/s、p50/p95/p99（nearest-rank）、RSS。
- **HTTP 层**：真实 `server-json.js` + `server-frontend.js`（动态空闲端口、`TRUST_PROXY=2`、临时 DATA_DIR），40 次预热后 400 次请求、并发 8；健康检查 `GET /api/health`，受保护读 `GET /api/auth/profile`（会话 Cookie，必须 200）。
- 不使用外网。JSON 输出可机读。

### 4.2 基线数值（`audit/optimization/baseline.json`）

| 指标 | ops/s | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|
| `Session.findBySessionToken` | 52.4 | 18.8 | 21.7 | 23.4 |
| `User.findById` | 101.0 | 9.4 | 13.0 | 13.6 |
| `User.findByEmail` | 104.6 | 9.1 | 11.6 | 13.1 |
| HTTP `GET /api/health` | 675.3 | 11.4 | 15.7 | 17.5 |
| HTTP `GET /api/auth/profile`（受保护） | 23.3 | 330.9 | 421.5 | 481.7 |

（每次运行会有正常的机器抖动；`baseline.json` 是某一时刻的原始记录，`--mode=assert` 读取它。）

### 4.3 `--mode=assert` 判定规则

| 指标 | 规则 |
|---|---|
| 模型层 3 项 | 候选 ops/s ≥ 基线 × **100** |
| HTTP 受保护读 | 候选 **p95 ≤ 基线 p95 / 5**（≥5× 改善） |
| HTTP 健康检查 | 候选 p95 ≤ 基线 × 1.2（不回退） |

任一项不满足 → exit 1；基线缺失指标 → exit 1；baseline 文件不存在 → exit 2。

### 4.4 为什么不能全部 100×

- **模型层 100× 是可行的**：基线每次调用都同步读整个 JSON 文件并线性扫描；改成内存索引/增量读写后可以达成。
- **HTTP 端到端不可能 100×**：每次请求至少有一次进程间代理转发 + Express 中间件链 + 限流器 + JSON 序列化；受保护读还要做会话查找和用户查找。契约只要求数据密集受保护读 **p95 ≥5×**、健康检查不回退。
- **bcrypt 路径无法提速**：注册/登录的 `bcrypt cost 12` 是刻意的安全开销（本机约 300 ms/次），任何"提速"都等于降低安全强度。契约要求这类路径**不得明显回退**（不超过 1.2× 基线），不要求提速。
- 指标必须如实报告：不允许通过缩小 fixture、跳过校验、伪造数据来"达成"目标。

---

## 5 基线记录（实际运行结果）

全部在 HEAD f1ca917、临时 `DATA_DIR`、动态端口上运行；原始命令如下。

### 5.1 测试

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm test` | **0** | 184 通过 / 0 失败（functional 29、oauth 39、profile 34、avatar 14、split 20、admin 35、regression 13） |
| `node test/regression.js` | **0** | 13 通过 / 0 失败 |
| `node test/verify-jwt.js` | 0 | 9 通过 |
| `node test/verify-oauth.js` | 0 | 21 通过 |
| `node test/verify-auth.js` | 0 | 15 通过 |
| `node test/verify-admin.js` | 0 | 9 通过 |
| `node test/verify-server.js` | 0 | 21 通过 |
| `node test/verify-backends.js` | 0 | 11 通过 |

运行后测试会改写受版本控制的 `test/test-data-*` 夹具（`git checkout -- test/test-data-*` 可还原）。

### 5.2 基准与 UI

| 命令 | 退出码 | 结果 |
|---|---|---|
| `node test/perf/count-loc.js` | 0 | backend 5928 / frontend 4469 / all 10397（53 files） |
| `node test/perf/hotpath-bench.js --mode=baseline` | 0 | 写入 `audit/optimization/baseline.json` |
| `node test/ui/verify-ui.js --full` | 0 | 195 通过 / **9 失败** / 0 跳过；失败为 §2.3 的 UI-1（2 次：静态 + 浏览器流程）、UI-2、UI-3（4 条视口检查） |

UI 基线失败明细（改造前已知 bug，允许暂失败但必须记录）：

1. `apps-logged-in-state`（静态）：apps.html 读 `localStorage.azapp_token`
2. `admin-action-labels`：缺 `update_password` 标签
3. `browser:admin.html@{360x800,390x844}-touch-targets`：`#captcha-refresh` 21×24
4. `browser:apps.html@{360x800,390x844}-touch-targets`：导航 logo 链接高 24
5. `browser:api-docs.html@{360x800,390x844}-touch-targets`：导航 logo 链接高 24
6. `apps-logged-in-state`（流程）：已登录浏览器仍显示"请先登录"

### 5.3 与现有文档/审计不一致处（以实测为准）

| 文档说法 | 实测 | 结论 |
|---|---|---|
| 生产代码 9486 行（任务书） | 10397 行 | 以实测为准，见 §3.2；预算已按真实基线修订（§9） |
| `AUDIT-REPORT` S1-28："`npm test` 必然失败" | exit 0，184 通过 | FIX-REVIEW 已修；以实测为准 |
| FIX-REVIEW："S1 残余 15 条" | 逐项复核见 §2.2（8 条 ❌ + 7 条 ⚠️） | 一致 |
| README："三套存储自由切换" | SQLite 缺 `better-sqlite3` 无法启动 | 以实测为准（README 已注明现状） |
| `api-docs.html` 手写端点表 | 与 openapi.yaml 有漂移 | 改造时可改为渲染 openapi |

---

## 6 UI 验收矩阵

### 6.1 检查矩阵（`test/ui/verify-ui.js`）

页面 × 视口：`login.html`、`index.html`、`admin.html`、`apps.html`、`api-docs.html` × `360×800`、`390×844`、`768×1024`、`1280×800`、`1440×900`（25 个组合），每个组合检查：

| 维度 | 判定 |
|---|---|
| 横向溢出 | `documentElement.scrollWidth ≤ window.innerWidth`（容差 1px） |
| 触摸目标 | 移动视口（360/390）下可交互元素 ≥32×32（设计目标 40×40，移动 44） |
| 键盘可达 | 可见交互元素 `tabIndex ≥ 0` |
| 对比度 | 正文 ≥4.5:1，大字/非文本 ≥3:1（WCAG AA） |
| 断点生效 | 1280 与 360 下计算样式不同，或存在 `max-width:768/480` 规则 |
| 无外部资源 | 页面与静态资产都不引用 http(s) 子资源 |
| 资源 200 | 页面引用的所有同源资源返回 200 |
| 无外部脚本 | 内联脚本不 fetch 外部 URL |
| CSP 兼容 | 浏览器控制台无 CSP 违规/脚本错误（401/403 资源探测除外） |
| 语言 | `<html lang="zh-CN">` |
| 减少动效 | `theme.css` 含 `prefers-reduced-motion` 兜底 |

### 6.2 交互流程（浏览器）

1. `login.html` 注册 → 跳转 `/` → 个人中心显示昵称
2. 未登录 `apps.html` → 显示"请先登录"+ 登录链接
3. 已登录 `apps.html` → 显示授权数据/空状态（**不得**显示"请先登录"）
4. `admin.html` 普通用户 → 停留登录视图；管理员 → 进入后台且统计为数字
5. `api-docs.html` 渲染 ≥20 行端点
6. `login.html` 页签点击切换面板（内联 JS 未被 CSP 拦截）

### 6.3 设计规范

必须遵循 `design/DESIGN-BRIEF.md`：`public/css/theme.css` 为唯一 token 源；4px 网格；`#1DB954` 只用于主操作/当前项/成功/focus；绿底必须近黑字（`--on-primary`），禁止绿底白字；暗色只靠 `prefers-color-scheme`，无 JS 切换；只保留 768/480 两个断点（`index.html` 必须保留字面量）；无外部字体/图片/CDN。桌面与移动端都要重设计（不是只改移动端），功能不变。

### 6.4 浏览器可用性

本机 Edge `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（159.0.4402.72）可用，脚本用 headless + CDP + Node 24 内置 `WebSocket`。若某机器没有 Edge，浏览器检查必须输出 `skip`（绝不是 pass），且 `--assert --require-browser` 会按失败处理；此时由独立评审复核浏览器验证。

---

## 7 明确不适用 / 本轮不做

| 项 | 理由 | 证据要求 |
|---|---|---|
| S1-27 自助找回密码 | 需要新端点 + SMTP 投递，超出"不破坏契约的重构"范围 | 文档记录；README 若仍宣传需改文案 |
| PKCE / `state` 校验 / 通配回调收紧（S1-8 残余） | 可做但非必须；做了也不能破坏现有流程 | 若做：`oauth.js` 39 条测试必须全绿 |
| MySQL/SQLite 入口补齐 oauth/clients/admin | 现状即能力缺口，扩张不是本契约要求 | 文档记录 |
| `.env`/`data` 凭据轮换（S1-20） | 运维操作，不是代码改造 | 部署文档记录 |
| AI/LLM 功能 | 本仓库无此功能，"更快的模型接入"已解释为存储热路径 | §1.7 |

---

## 8 最终验收命令（改造完成后逐条执行）

```powershell
# 1) 功能回归
npm test
node test/regression.js
node test/verify-jwt.js; node test/verify-oauth.js; node test/verify-auth.js
node test/verify-admin.js; node test/verify-server.js; node test/verify-backends.js
# 2) 行数预算
node test/perf/count-loc.js --scope=backend  --max=3125
node test/perf/count-loc.js --scope=frontend --max=2082
node test/perf/count-loc.js --scope=all      --max=5198
# 3) 热路径（读取 audit/optimization/baseline.json）
node test/perf/hotpath-bench.js --mode=assert
# 4) UI（Edge headless，5 页 x 5 视口 + 流程）
node test/ui/verify-ui.js --assert
```

全部 exit 0 才算通过。`hotpath-bench --mode=assert` 与 `verify-ui --assert` 在基线代码上**必然失败**（这正是基线的意义），改造后才应通过。

### 8.1 并行实现阶段可用的子集

- 前端（t3）只改 `public/`：`node test/ui/verify-ui.js --static-only` 不启动服务、不依赖后端在编辑中的瞬态状态。
- 后端（t2）只改服务端：`node test/perf/count-loc.js --scope=backend`、`node test/perf/hotpath-bench.js --mode=candidate` 不需要前端联调。
- 完整 `--assert` 由 t4/t5 在集成后执行。

---

## 9 修订记录

| 修订 | 日期 | 修订人 | 内容 | 理由 |
|---|---|---|---|---|
| R1 | 2026-12-23 | analyst（t1） | 首次冻结：功能矩阵、缺陷清单、真实 LF 基线 5928/4469/10397、热路径与 UI 基准 | 建立客观可复现的验收契约 |
| R1-rev1 | 2026-12-23 | analyst（t9，队长 t9 指令） | LOC 预算由 backend ≤2660 / frontend ≤2082 / all ≤4743 改为 backend ≤3125 / frontend ≤2082 / all ≤5198；`test/perf/count-loc.js` 的 `BUDGETS` 与 `CONTRACT_REFERENCE` 同步为真实基线 | 原 4743/2660 是用失真 PS 口径 9486 算出的目标。用户要求"代码量砍掉整整一半且所有功能不变"，真实基线 10397 的一半是 5198。前端已交付 2073 行、预算 2082，故后端预算为 5198 − 2073 = 3125。2660 只有删掉 MySQL/SQLite 分支或牺牲可读性才能达成，与"功能不变"冲突 |

修订不削弱其他契约：功能保留矩阵（§1）、缺陷清单（§2）、热路径性能（§4）与 UI 矩阵（§6）保持不变。计数算法、统计 glob 与 `--scope/--max` 语义未改，只改了默认常量。

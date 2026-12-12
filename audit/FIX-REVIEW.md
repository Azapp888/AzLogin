# AzappLogin 修复复核（独立复核，对照 AUDIT-REPORT.md）

- **复核人**：code-reviewer（team `azapp-fix`，角色 reviewer，**只读源码，未修改任何实现代码**）
- **复核对象**：工作区当前代码（全部修复为未提交改动；`git HEAD = 3b09c72`）
- **复核基准**：[AUDIT-REPORT.md](../AUDIT-REPORT.md) §1（必做 5 件）、§2.1（S0×6）、§2.2（S1×29）、§7（立即 + 短期）
- **本次唯一写入**：本文件 `audit/FIX-REVIEW.md`
- **本轮（t14）职责**：按 t10/t11/t12/t13 的补漏结果对上一版 §7.2 的六条新发现逐条改判，并重算全部计数
- **日期**：2026-12-12

---

## 0 结论

**认证与授权后端：已无可立即利用的认证绕过。整站口径：后端为「通过」，前端仍为「有条件通过」。**

- §1 的 5 件必做事 **5/5 落地**；§2.1 的 6 条 S0 **5 修 1 留**（S0-6 属结构性，本轮仍未动）。
- 上一版列的 6 条新发现，**5 条已修并逐一亲验，1 条（N-3）仍为残余**。
- 「封禁对已签发 bearer 不生效」这条最要紧的语义缺口已关闭：`userinfo` 现在校验 `user.status`，`GET /authorize` 也会拦封禁，未登录跳转行为未被破坏。
- 整站口径仍保留：`apps.html` 存储型 XSS（S1-25）与 `login.html` 开放重定向（S1-26）**都在认证后端之外、且未修**，而前端 CSP 因内联脚本必须放开 `'unsafe-inline'`，对 XSS 无缓解作用。

| 维度 | 数量 | 明细 |
|---|---|---|
| §1 必做 5 件事 | **已修 5 / 部分修 0 / 未修 0** | — |
| §2.1 S0（6 条） | **已修 5 / 部分修 0 / 未修 1** | 未修 = S0-6（JSON 无锁，结构性） |
| §2.2 S1（29 条） | **已修 14 / 部分修 7 / 未修 8** | 见 §4；本轮 5 条补漏属"新发现"而非原 29 条，故口径计数不变，但 3 条已修项（S1-2/S1-3/S1-9）的残余被清掉 |
| §7 立即（8 项） | 已修 7 / 部分修 1 / 未修 0 | 部分 = 第 1 项（.env 只轮换了 JWT_SECRET） |
| §7 短期（8 项） | 已修 4 / 部分修 2 / 未做 2 | 未做 = 三入口合并、验证码语义统一 |
| **上一版 S1 残余实际状态** | **已修 5 / 残余 1（N-3）** | 本轮改判结果，见 §7.2 |
| **残余 S0 / S1** | **S0 = 1 / S1 = 15** | S1 残余 = 部分修 7 + 未修 8 |

> 与更早那份过期草稿的独立分歧（仍成立）：S1-8 与 S1-19 为**部分修**（S1-8 仍无 PKCE、`state` 仍不校验、azmusic 仍留 `https://.../*` 与 `http://localhost/*` 通配回调；S1-19 的进程级兜底只有 `server-json.js` 有，`server.js`/`server-sqlite.js` 都没有）。故 S1 为 14/7/8。

---

## 1 本轮复核方法（我实际做了什么，以及没做什么）

| 项 | 做法 |
|---|---|
| 改判取证 | 逐条读**当前**代码确认补丁在位且位置正确（不是只信成员自述）；另用只读的 `git show HEAD:<file>` 看**改前**基线，区分"预存缺口"与"修复引入的问题" |
| 运行时取证 | 自写独立探针（`%TEMP%`，全新 `DATA_DIR` + 随机端口，**不复用** `test/regression.js` 与 `verify-*` 的夹具），亲验 N-1/N-2/N-6/N-3 |
| 命令 | `node test/regression.js`、`verify-oauth/server/admin/jwt/auth/backends`、`npm test` 全部实跑并记退出码（§6.1） |
| 未做 | ① **SQLite 运行时**（本机缺 `better-sqlite3`，`config/database-sqlite.js` 直接抛错）② **浏览器目视 `/uploads` 头像渲染**（需往 `public/uploads/avatars` 写文件，超出"只可写 audit/FIX-REVIEW.md"的约束）③ **未重跑 HEAD 版回归**（`git worktree` 会写 `.git/`，与只读约束冲突）；改前基线改用 `git show` 只读取证 |

---

## 2 §1「必须最先修的 5 件事」

| # | 审计项 | 结论 | 证据（path:line） |
|---|---|---|---|
| 1 | JWT 占位密钥回退 + 验签过宽 | **已修** | `utils/jwt.js:12-19` 无任何默认值，`length < 32` 即 `throw`；`:22` `VERIFY_OPTIONS = {algorithms:['HS256'], issuer:OAUTH_ISSUER}`，`verifyToken:34`/`verifyOAuthAccessToken:62` 共用。`.env` 的 `JWT_SECRET` 实测长度 **64** |
| 2 | 错误页反射 XSS + 全站 CSP 关闭 + 后台同源 | **已修**（API 侧） | `routes-json/oauth.js` 的 `getErrorPage` 内部转义 + 调用点再转一次；`server-json.js:40-54` helmet CSP 且 `scriptSrc ["'none'"]`。实跑：注入 `client_id=<script>` → **404**、无原始 `<script>`、CSP `default-src 'none'` |
| 3 | OAuth 客户端无归属校验 | **已修** | `models-json/Client.js:12-14`（缺 `ownerId` 抛错）、`:23`（落 `owner_id`）、`:82-98`（`list(userId)` 按属主过滤）、`:103-108`（`isOwner`）；`routes-json/clients.js:100/138/169` 非属主统一 **404**；`data/clients.json` 两个存量 client 均有 `owner_id: 1` |
| 4 | 授权端点不校验 scope 白名单 | **已修** | `utils/oauth-scopes.js:13-36` 求交；`routes-json/oauth.js:86`（GET）/`:135`（POST）统一使用；隐藏域回传的是 **allowedScopes**（提权真因已断） |
| 5 | SQLite 漏 `await` + 不校验封禁 | **已修**（仅静态） | `routes-sqlite/auth.js:84/161/281` 三处 `await` + handler 已 `async`；`:156`、`:270`、`:451`、`middleware/auth-sqlite.js:28` 均校验 `status !== 1`。**运行时未验证（缺依赖）** |

---

## 3 §2.1 S0（6 条）

| 编号 | 结论 | 证据 |
|---|---|---|
| S0-1 JWT 占位密钥伪造 | **已修** | 同 §2-1。`git show HEAD:utils/jwt.js` 确认改前**确实存在** `your-secret-key-change-in-production` 回退（现无）；`verify-jwt.js` 9 条全过；`regression.js` 断言 a 用该占位值自签 → 401，并用空 cwd 子进程证明"缺/短密钥时模块加载必失败" |
| S0-2 反射 XSS × CSP 关闭 × 同源 | **已修**（API 侧） | 同 §2-2。`git show HEAD:server-json.js` 确认改前为 `contentSecurityPolicy: false`（现为显式指令）。**前端页面 CSP 仍是 `'unsafe-inline'`**（见 §7.3 N-4 与 §8） |
| S0-3 scope 不提权 | **已修** | 同 §2-4。实跑：客户端 `allowed_scopes:['read']`，请求 `read admin` → 授权码与 JWT 内 scope 均为 `read` |
| S0-4 客户端无归属 | **已修** | 同 §2-3。实跑：非属主 `regenerate` → 404；**属主同端点 → 200 且返回新 secret**（正对照） |
| S0-5 SQLite 漏 await + 不查 status | **已修**（仅静态） | 同 §2-5。`verify-backends.js` 11 条全过（按 handler 块切片断言 status，避免"别处有 status 就算过"） |
| S0-6 JSON 无锁全量重写 + 解析失败静默归零 | **未修（仍未动）** | `models-json/db.js` 不在本轮 modified 列表；`:17-30` 解析失败仍 `catch → return []`；`:35-40` 虽是 tmp+rename 原子写但**无跨进程锁**。仅在授权码消费处用"写前二次读"压缩双花窗口（`models-json/AuthorizationCode.js:86-101`） |

---

## 4 §2.2 S1（29 条）

### A. 认证与身份

| 编号 | 结论 | 证据 |
|---|---|---|
| S1-1 代理链销毁客户端 IP | **已修** | `server-frontend.js:74-85` 透传并追加 XFF；`server-json.js:27-36` 仅显式 `false` 才关闭、缺省 1 |
| S1-2 头像上传同源 XSS | **已修（本轮补强）** | `routes-json/auth.js:31-41` memoryStorage、`:554-557` magic bytes 定扩展名、`:564` 文件名 `avatar_<uid>_<16hex><ext>`；**`/uploads` 的 `attachment`+`nosniff` 现已覆盖三个入口**（`server-frontend.js:40-45`、`server.js:71-76`、`server-sqlite.js:61-66`，均在通用 static 之前）。实测：伪 PNG 的 HTML → 400，真 PNG（文件名 `x.html`）→ 200 且落盘 `.png` |
| S1-3 封禁全链路失效 | **已修（本轮补齐 OAuth 侧）** | 会话侧：`middleware/auth-json.js:28-31`、`routes-json/auth.js:730-733`、`routes-json/admin.js:185`。**本轮新增**：`routes-json/oauth.js:287-289`（userinfo 查 status）、`:80-82`（GET authorize 查 status）。亲验：封禁后 bearer → **401「账号已被禁用」且响应不含 `account`**；封禁用户打授权页 → 401 且不渲染确认页；未登录仍 302 跳 `/login?redirect=`；解封后同一会话恢复 200 |
| S1-4 refresh 不轮换 / 每次 +30d | **已修** | `routes-json/auth.js:735-752` 双轮换；`:719` 用 `getRefreshAbsoluteExpiry`（`utils/auth-guards.js:32-43`）。实测：轮换前后会话数 1/1、`refresh_expires_at` **同值**、旧 refresh 重放 401 |
| S1-5 管理员=可自注册账号名 | **已修** | `middleware/admin-auth.js:11-14` 只认 `user.role === 'admin'`；`data/users.json` id=1 已有 `role:'admin'`。实跑：普通用户 403 / **真 admin 200**（正对照）。**`.env` 的 `ADMIN_ACCOUNTS` 本轮已删除**（N-5） |
| S1-6 邮箱不唯一 → 预占劫持 | **已修** | `routes-json/auth.js:150-159` 小写归一 + 双重查重；`:400-429` 多条命中即拒 + `emailsMatch` 逐字比较（`utils/auth-guards.js:52-54`）。实测：同邮箱换账号注册 → 400 |
| S1-7 管理员 `password_hash={}` | **已修** | `data/users.json` 改为 `null`；`utils/auth-guards.js:15-18`；`routes-json/auth.js:258-268` 返回 400 明确提示，不计失败次数、不 500 |

### B. OAuth2 协议

| 编号 | 结论 | 证据 |
|---|---|---|
| S1-8 免 secret 的 `/oauth/login` + 无 PKCE + state 不校验 + 通配回调 | **部分修** | 免 secret 端点已删（`routes-json/auth.js:780-786` 留说明）。**仍缺**：`state` 全文无校验、无 PKCE；`data/clients.json` azmusic 保留 `https://azmusic.azayu.top/*`、`http://localhost/*`、`https://localhost/*`、`azmusic://oauth/callback` |
| S1-9 `revoke` 空实现 / `revoke-app` 踢全站 | **已修（本轮补强）** | `routes-json/oauth.js:322-359` 真落库 jti（按 `exp-now` 算 TTL）+ **`:337-339` 归属校验**；`models-json/TokenRevocation.js` 幂等/过期不命中；`:276-278` userinfo 校验 jti；`:403-405` `revoke-app` 已不再删全站会话。亲验：跨用户撤销 → **403 且撤销名单条数 0→0（无副作用）**，B 的 token 仍 200；A 撤销自己 → 200 且随后 401。**残余 N-3：撤销授权不清已签发 token**（审计原文未要求，故不据此下调本条） |
| S1-10 重放清空全库授权码 | **已修** | `models-json/AuthorizationCode.js:57-63` 只 `splice` 当前码。自检证据：重放 A 的码后 B 的未用码仍可兑换 |
| S1-11 错误响应可枚举客户端/回调 | **部分修** | 文案已收敛且转义；**仍回显 `client_id`/`redirect_uri`**，并靠 404 vs 400 区分"应用不存在"与"回调未授权" |
| S1-12 任意用户可建含 `admin` scope 的应用 | **未修** | `routes-json/clients.js:31` 仅 `isArray()`，无取值白名单、无审批。*（评审注：不是认证绕过——scope 只作用于申请人自己的账号）* |
| S1-13 `remember=true` 直接 7 天 JWT | **未修** | `routes-json/oauth.js:225` 仍是 `remember ? '7d' : undefined`（`generateOAuthAccessToken` 于 `:227-232`） |

### C. 部署与装配

| 编号 | 结论 | 证据 |
|---|---|---|
| S1-14 MySQL/SQLite 入口零防护 | **部分修** | 防护已补（`server.js:44-61` helmet+CSP、`:34-41` CORS、`:68` limiter；`server-sqlite.js:36-53` helmet、`:28-34` CORS、`:59` limiter）。**能力缺口未补**：两者仍只挂 `/api/auth`（`server.js:82`、`server-sqlite.js:80`），`/api/admin`、`/api/oauth`、`/api/clients` 仍 404 |
| S1-15 `better-sqlite3` 未声明 | **已修**（仅静态） | `package.json` `optionalDependencies`；`config/database-sqlite.js` 缺依赖时抛中文可执行提示 |
| S1-16 `npm start` 只起前端 / `start-all.js` 未入库 | **已修** | `package.json` 有 `start:all`；`start-all.js` 存在但**仍未纳入 git** |
| S1-17 `cookieDomainRewrite` 抹掉 Cookie Domain | **未修** | `server-frontend.js:64` 仍 `cookieDomainRewrite: { '*': '' }` |
| S1-18 CORS 用裸域名当 Origin | **已修** | `server.js:18-32` 读 `CORS_ORIGINS` 否则回退 `SITE_*` 并补 scheme；`server-sqlite.js:15-26` 同 |
| S1-19 async 中间件无 try/catch / 无进程兜底 | **部分修** | `middleware/auth.js:34-37` 已 `next(error)`；**进程级兜底只在 `server-json.js:158-165`**，另两个入口没有 |

### D. 数据与持久化

| 编号 | 结论 | 证据 |
|---|---|---|
| S1-20 `.env` / `data/` 明文凭据 | **部分修（本轮略改善）** | `JWT_SECRET` 已轮换（len 64）；**`ADMIN_ACCOUNTS` 已从 `.env` 删除**（N-5 收口）。**未轮换**：`DB_PASSWORD`（len 12）、`SMTP_PASS`（len 16）；`data/sessions.json` 仍有 **3 条**明文会话 |
| S1-21 验证码三套语义 | **未修** | JSON 侧哈希+5 次上限+成功即删（`models-json/EmailVerification.js:58-88`）；**MySQL/SQLite 仍明文**（`models/EmailVerification.js:23-30,59`；`models-sqlite/EmailVerification.js:8-12,25`），无尝试上限 |
| S1-22 注册/改密无事务 + `avatarUrl`/`nickname` 未校验 | **未修** | `routes-json/auth.js:146` 直接取 body 的 `avatarUrl` 并 `:162-169` 落库（该路由 validators 未覆盖它）；用户+日志+会话仍三次独立写 |
| S1-23 JSON 唯一性不成立 / ID 起点不一 | **部分修** | 已有小写归一 + 预检；`User.exists`（`:153`）与 `User.create`（`:162`）之间仍夹 `await hashPassword`（`:161`，cost 12）→ 并发窗口未消除；ID 起点仍不一致（`models-json/User.js:7` `UID_BASE=1000000`） |
| S1-24 `schema` 缺 `birthday/gender` / migration 非幂等 | **已修** | `database_schema.sql:16-17` 补两列（`gender ENUM('male','female','other')`）；`migrations/add_user_birthday_gender.sql` 改为查 `information_schema` 后 `PREPARE/EXECUTE` |

### E. 前端

| 编号 | 结论 | 证据 |
|---|---|---|
| S1-25 `apps.html` 未转义 + `client_id` 直插 `onclick` | **未修** | `public/apps.html` 全文无 `escapeHtml`/`textContent`；`:70-80` 直拼 `app_name`/`app_description`，`:79` `onclick="revokeApp('${a.client_id}')"`；仍是死页面（`:40`/`:85` 读 `localStorage['azapp_token']`，全仓无写入点） |
| S1-26 `login.html` 开放重定向 `//evil.com` | **未修** | `public/login.html:320` `startsWith('/api/') || startsWith('/')` → `//evil.com` 通过 |
| S1-27 找回密码全链路缺失 | **未修** | 只有管理员代重置（`routes-json/admin.js:241`），无自助 forgot/reset |

### F. 工程与测试

| 编号 | 结论 | 证据 |
|---|---|---|
| S1-28 `npm test` 必然失败 | **已修** | `test/split.js:182-183` 改断言 `icon.png` → **404**；`package.json` test 链末位已含 `node test/regression.js`。**本轮实跑 `npm test` exit 0 / 184 ✓ / 0 ✗** |
| S1-29 越权/撤销/CSRF 覆盖 | **部分修（本轮补强）** | `test/regression.js` 10 → **13 条**（新增 k 跨用户撤销、l 封禁后 bearer、m 撤销幂等，均带正对照）；`verify-oauth.js` 15 → **21 条**（+6 条 N-1/N-2/N-6 及其对照）。**CSRF 仍 0 覆盖** |

**S1 计数：已修 14 / 部分修 7（S1-8/11/14/19/20/23/29） / 未修 8（S1-12/13/17/21/22/25/26/27）。残余 S1 = 15。**

---

## 5 §7 修复路线图

### 立即（8 项）

| # | 项 | 结论 |
|---|---|---|
| 1 | 轮换 `.env` 全部凭据 + jwt 去回退 + fail-fast + 限定 `algorithms`/`issuer` | **部分修** — 代码侧全做（`utils/jwt.js:12-22`）；凭据只轮换了 `JWT_SECRET` |
| 2 | `oauth` 错误页转义 + `server-json` 开 CSP + `server-frontend` 加 helmet | **已修** |
| 3 | `clients` 三端点属主校验 + `Client` 加 `owner_id` | **已修** |
| 4 | scope 与 `allowed_scopes` 求交 | **已修** |
| 5 | `routes-sqlite` 补 3 处 `await` + status | **已修**（运行时未验证） |
| 6 | `server-frontend` 透传 XFF + `server-json` 无条件 trust proxy | **已修** |
| 7 | 头像按 magic bytes 定扩展名 + 上传目录 `attachment` | **已修（本轮补齐三入口）** |
| 8 | 修 `data/users.json` 管理员 `password_hash` | **已修** |

### 短期（8 项）

| # | 项 | 结论 |
|---|---|---|
| 1 | 合并三入口/三模型/两份路由 | **未做**（结构性；N-4 这类"只在一个入口成立"的根因） |
| 2 | `/refresh` 轮换 + 绝对过期 + 查 status；封禁时删会话 | **已修** |
| 3 | 实装 `/oauth/revoke`；授权码重放只作废该码 | **已修** |
| 4 | 验证码统一 + 删自研 CAPTCHA | **未做** |
| 5 | 注册/改密事务 + 邮箱唯一预检 + 小写统一 | **部分修**（预检与归一已做，事务未做） |
| 6 | 管理员只认 `role='admin'`，删 `ADMIN_ACCOUNTS` 分支与注释示例 | **已修（本轮连 `.env` 的值一起清了）** |
| 7 | 修 `npm test` + 脚手架抽公共 helper + 补越权/撤销/续期用例 | **部分修**（断链已修、用例已补；公共 helper 未抽） |
| 8 | `.gitignore` 补 `*.db` + `openapi.yaml` 挂载 | **已修**（`.gitignore` 含 `*.db/*.db-wal/*.db-shm`；`server-json.js:106-112` 已挂载，实测 200） |

---

## 6 验证记录

### 6.1 命令与退出码（本轮实跑）

| 命令 | 退出码 | 断言数 | 结果 |
|---|---|---|---|
| `node test/regression.js` | **0** | **13** | 13 通过 / 0 失败（含新增 k/l/m） |
| `node test/verify-oauth.js` | **0** | **21** | 21 通过（15 原有 + 6 条 N-1/N-2/N-6 及对照） |
| `node test/verify-server.js` | **0** | **21** | 21 通过（三入口 uploads 分块 + 顺序断言） |
| `node test/verify-admin.js` | **0** | **9** | 9 通过 |
| `node test/verify-jwt.js` | **0** | **9** | 9 通过 |
| `node test/verify-auth.js` | **0** | **15** | 15 通过 |
| `node test/verify-backends.js` | **0** | **11** | 11 通过 |
| **7 个脚本小计** | **7/7 exit 0** | **99** | 13 黑盒 + 86 静态/单元 |
| `npm test` | **0** | **184（✓）/ 0（✗）** | 耗时 18s；functional 29 + oauth 39 + profile 34 + avatar 14 + split 20 + admin 35 + regression 13 |

### 6.2 改前 vs 改后 vs 本轮（同一回归脚本）

| 断言 | 改前（HEAD） | 首次修复后 | 本轮（t13 扩到 13 条） |
|---|---|---|---|
| a 占位密钥伪造 token → 401（含 fail-fast 探针） | ✓ 通过¹ | ✓ | ✓ |
| b 合法 session → profile 200 | ✓ | ✓ | ✓ |
| c `client_id=<script>` 无原始标签 + CSP + 转义后仍在 | ✗ | ✓ | ✓ |
| d scope 提权被过滤 | ✗ | ✓ | ✓ |
| e 非属主 regenerate → 404（属主 200） | ✗ | ✓ | ✓ |
| f 头像 `x.html`+`image/png` → 400（真 PNG 200） | ✗ | ✓ | ✓ |
| g refresh 轮换后旧 token → 401 | ✗ | ✓ | ✓ |
| h 封禁用户 session → 401「已禁用」 | ✗ | ✓ | ✓ |
| i 普通用户 → `/api/admin/stats` 403（admin 200） | ✗ | ✓ | ✓ |
| j 撤销后 token → 401 | ✗ | ✓ | ✓ |
| **k 跨用户撤销 → 403 且 B 的 token 未被误伤** | —（当时 revoke 是空实现） | — | ✓ |
| **l 封禁后 bearer → 401** | —（当时无此校验） | — | ✓ |
| **m 同一 jti 连撤两次 → 不 5xx 且第二次仍稳定** | — | — | ✓ |
| **合计** | **2 通过 / 8 失败，exit 1** | **10/10，exit 0** | **13/13，exit 0** |

¹ 断言 a 在 HEAD 上也通过，属**如实说明的局限**：回归脚本必须注入 `JWT_SECRET` 才能让两个版本都起得来，因此"缺密钥回退到占位值"这条路径在回归里打不出来。它由另两处证据覆盖：`test/verify-jwt.js`（缺/短密钥时 `require` 必抛）与 `git show HEAD:utils/jwt.js`（改前源码里确实存在公开占位回退、现已删除）。
² **HEAD 侧（2/10）来自 t-verify 用 `git worktree --detach` 检出 HEAD 复跑的结果，本轮未重跑**（`git worktree` 会写 `.git/`，与"只读"约束冲突）。本轮对"改前"的取证改用只读 `git show HEAD:<file>`：确认改前 `utils/jwt.js` 有占位回退、`server-json.js` 为 `contentSecurityPolicy: false`、`oauth.js` 的 `/revoke` 是**空壳**（仅 `res.json({success:true,revoked:true})`，无任何落库）、userinfo 与 GET authorize 均无 `user.status` 校验、`server.js` 无 `/uploads` 专属分支。**当前侧（10/10、13/13）均由本轮实跑确认。**

### 6.3 独立探针（不复用团队夹具；`%TEMP%`，全新 DATA_DIR + 随机端口，跑完已删）

```
[N-1] A 撤销 B 的 token        → 403 {"success":false,"message":"无权执行该撤销操作"}
[N-1] B 的 token 撤销前 / 后    → 200 / 200
[N-1] 撤销名单条数 越权前/后     → 0 / 0（应相同＝无副作用）
[N-1] 对照：A 撤销自己的 token  → 200 {"success":true,"revoked":true}；随后 userinfo=401
[N-1] 判定: 已修 ✅
[N-2] 封禁前 / 后 userinfo     → 200 / 401 {"error":"invalid_token","error_description":"账号已被禁用"}
[N-2] 封禁响应是否泄露 account → 否 ✅
[N-2] 判定: 已修 ✅
[N-6] 封禁用户打开授权页        → 401 含"授权确认"=false
[N-6] 正常用户打开授权页        → 200 含"授权确认"=true
[N-6] 未登录打开授权页          → 302 → http://localhost:3001/login?redirect=%2Fapi%2Foauth%2Fauthorize%3F...
[N-6] 解封后同一会话再打开      → 200
[N-6] 判定: 已修 ✅（未登录跳转行为未被破坏）
[N-3] revoke-app → 200 {"success":true,"message":"授权已撤销"}；授权记录剩余 0
[N-3] 撤销授权后同一 token 打 userinfo → 200
[N-3] 判定: 仍为残余 ⚠
[clean] server stderr 空=true；DATA_DIR 已清理=true；avatars 残留=0
```

### 6.4 正常链路复走（隔离 `DATA_DIR`，上一轮 t8 实跑，本轮代码未触碰这些路径）

```
GET /api → 200 ; GET /api/openapi.yaml → 200 bytes=29336 泄露敏感串=无
POST /api/auth/register → 200（带 CAPTCHA）→ GET /api/auth/profile → 200
POST /api/auth/register（重复邮箱）→ 400 该邮箱已被使用
POST /api/auth/refresh → 200 新refresh=true；会话数 1/1；refresh_expires_at 轮换前后同值
POST /api/auth/refresh（旧值重放）→ 401；GET profile（新会话）→ 200
POST /api/auth/login → 200；POST /api/auth/logout → 200；随后 profile → 401
POST /api/auth/login（错密码）→ 401 剩余 4 次
服务端 stderr 空；DATA_DIR 已清；avatars 残留 0；项目 data/ 未触碰
```

**结论：修复没有把正常链路改坏。**

---

## 7 新问题排查

### 7.1 任务点原四项（结论沿用上轮，本轮复核仍成立）

| 检查项 | 结论 |
|---|---|
| `server-frontend` 的 CSP 是否挡住页面内联脚本 | **不挡**。`server-frontend.js:26-27` 给了 `scriptSrc`/`scriptSrcAttr` 的 `'unsafe-inline'`；四页共 4 段内联 `<script>`（login:310 / index:667 / apps:38 / admin:634）与 12 处内联事件属性。`server.js:48-50`、`server-sqlite.js:40-42` 同。**代价**：这三处 CSP 对 XSS 无缓解（见 §8.2） |
| refresh 轮换后前端是否拿不到新 token | **不会**。四页从不调 `/api/auth/refresh`；轮换时同时 `Set-Cookie`（`auth.js:752`）并在响应体给 `data.refreshToken`（`:756`）。副作用：30 天 refresh 实际仍是闲置能力 |
| 管理员 role 迁移后能否登后台 | **能，但有运维前提**。id=1 为 `role:'admin'` 且 `password_hash:null` ⇒ 密码登录返回 400「该账号未设置密码」，**唯一入口是邮箱验证码 ⇒ 依赖 SMTP 可用** |
| `/api/openapi.yaml` 是否泄露敏感内容 | **不泄露**。200 / 29,336 字节；以 `JWT_SECRET`、`DB_PASSWORD`、`SMTP_PASS` 与真实密钥值逐个比对均未命中 |
| `/uploads` 头是否影响头像显示 | **三处代码均已确认带 `Content-Disposition: attachment` + `nosniff`**（`server.js:71-76`、`server-sqlite.js:61-66`、`server-frontend.js:40-45`）；运行时仅 `server.js` 有取证（t11 实起 18012 端口，`/uploads/*` 返回 200 + 两头，`/login` 不受影响），`server-sqlite.js` 缺依赖只有静态证据。按规范该头只影响顶层导航、不影响 `<img>` 子资源，故显示应正常；代价是新标签直开变下载。**浏览器目视未做（见 §1 未做项）** |

### 7.2 上一版六条新发现 → 本轮改判

| 编号 | 上一版判定 | 本轮判定 | 证据（path:line）+ 验证方式 |
|---|---|---|---|
| **N-1** revoke 跨用户越权 | 中危，未修 | **[已修]** | `routes-json/oauth.js:337-339` `String(payload.sub) !== String(req.userId) → 403`，位置在 `TokenRevocation.revoke`（`:343`）**之前**，故无副作用。**独立探针**：403 + 撤销名单 0→0 + B 的 token 仍 200 + 自己撤销 200→401。回归 `k` 与 `verify-oauth` 3 条亦覆盖 |
| **N-2** userinfo 不查封禁 | 中危，未修 | **[已修]** | `routes-json/oauth.js:287-289` 在 `User.findById`（`:280`）之后、组装 userInfo（`:293`）**之前**返回 401。**独立探针**：封禁前 200 / 后 401「账号已被禁用」，响应 `account` 字段不存在。回归 `l` |
| **N-6** GET authorize 不查封禁 | 低危，未修 | **[已修]** | `routes-json/oauth.js:80-82`，位置在 `if (!user) → redirect /login`（`:72-77`）**之后**，故未登录跳转不变。**独立探针**：封禁 401 且不含"授权确认"；正常 200；未登录 **302 → `/login?redirect=<原 URL>`**；解封后恢复 200 |
| **N-4** 三入口 `/uploads` 硬化不一致 | 中危，未修 | **[已修]** | `server.js:71-76`、`server-sqlite.js:61-66`、`server-frontend.js:40-45` **三处逐字同构**（`Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`），且都在通用 `express.static` 之前（偏移 71<78、61<68、40<47）。`verify-server.js` 已有按文件切块的 6 条断言（含顺序断言）。**server-sqlite 运行时未验证（缺依赖）** |
| **N-5** `.env` 残留死配置 `ADMIN_ACCOUNTS` | 低危，未修 | **[已修]** | `.env` 已无该行（`Select-String` 零命中，仅剩 `PUBLIC_BASE`/`OAUTH_ISSUER`）；`.env.example` 在 `OAUTH_ISSUER` 后新增注释「管理员身份只认 users.role…（ADMIN_ACCOUNTS 已废弃，不要再加回来）」。代码侧 `middleware/admin-auth.js` 本就不读它 |
| **N-3** revoke-app 不清已签发 token | 中低，未修 | **[仍为残余]** | `routes-json/oauth.js:388-405` 只调 `OAuthAuthorization.revoke`，**全文无 `TokenRevocation` 调用**；`userinfo` 也不查授权记录。**独立探针**：`revoke-app` → 200、授权记录剩余 0，**同一 token 打 userinfo 仍 200**。保留理由：审计原文 S1-9 只要求"revoke 真落库"与"revoke-app 不踢全站会话"，这两条均已满足；"撤销授权连带失效已签发 token"属**超出审计范围的语义补强**，需要 token↔授权记录关联（或换存储），不是一行改动，故列残余而非退回实现 |

**改判汇总：6 条中 5 条 [已修]、1 条 [残余]。**

### 7.3 本次修复引入 / 暴露的问题及处置（新增一节）

按"是不是修复自己带来的"分类——这类问题最容易被"审计项✅"掩盖：

| 编号 | 性质 | 说明 | 处置 |
|---|---|---|---|
| N-1 | **修复引入**（回归） | 改前 `HEAD` 的 `/revoke` 是空壳（`git show HEAD:routes-json/oauth.js` 确认：只 `res.json({success:true,revoked:true})`，无任何落库），所以"跨用户撤销"当时**无害**。S1-9 让它真正落库 jti 之后，缺归属校验才第一次变得有害 | 已修（`oauth.js:337-339`） |
| N-4 | **修复覆盖不全暴露** | S1-2 的头像硬化只加在 `server-frontend`（生产实际入口），另两个入口 `git show HEAD:server.js` 确认本来就没有 `/uploads` 分支——本来就是缺口，但"修了"的错觉让缺口更难看见 | 已修（三入口同构） |
| N-5 | **修复暴露的诱饵** | S1-5 让代码不再读 `ADMIN_ACCOUNTS`，但 `.env` 里的值留着 ⇒ 后人可能据此"改回旧实现"而复现 S1-5 | 已修（删除 + example 加禁改注释） |
| N-2 | **预存缺口** | `userinfo` 从未查 `status`（改前也无）；因 S1-3 只覆盖会话侧而长期不可见 | 已修 |
| N-6 | **预存缺口** | `GET /authorize` 手工解析会话，从未查 `status`（改前也无） | 已修 |
| N-3 | **预存语义缺口** | `revoke-app` 一直只删授权记录、不清 token；S1-9 修好 `revoke` 后对比才凸显 | **仍残余** |

处置的共同点：**5 条修复都落在"校验点必须比副作用更早"这个语义上**（N-1 在 `revoke` 之前、N-2 在组装 userInfo 之前、N-6 在跳转之后但在渲染之前），并且都补了**正对照**（自己撤销必须成功、正常用户必须能打开、未登录必须仍跳转），避免"一律 403/401"式的假绿。

---

## 8 残余风险与未闭环项

### 8.1 本次未做的结构性重构（明确不在本次范围）

1. **三入口 / 三模型 / 两份路由未合并**：N-4 这类"某个缓解只在一个入口成立"、S1-14 的能力缺口、S1-17，根因都在这里（审计 §3.2 第 1–4 条）。
2. **JSON 存储并发控制**（S0-6）：无文件锁/事务；`db.js:26-28` 解析失败仍静默归零。授权码双花窗口只是被压小。
3. **验证码语义统一 + 删自研 CAPTCHA**（S1-21）：MySQL/SQLite 仍明文无上限。
4. **OAuth 协议补齐**：`state` 校验、PKCE、客户端创建审批、通配回调收紧（S1-8/12/13）。
5. **CSRF/Origin 校验中间件**（S1-29 残余，仍 0 覆盖）。
6. **注册/改密事务 + `avatarUrl` 入参校验**（S1-22）。
7. **N-3**：撤销授权连带失效已签发 token（需 token↔授权记录关联）。

### 8.2 前端仍未修（整站口径因此不能给"通过"）

1. `public/apps.html:70-80` 存储型 XSS（零转义 + `client_id` 直插 `onclick`），前置条件是受害者授权过恶意应用；生效即同源执行，可直接打 `/api/admin/*`。
2. `public/login.html:320` 开放重定向（`//evil.com` 通过 `startsWith('/')`），前置条件为零。
3. 前端 CSP 因内联脚本必须保留 `'unsafe-inline'`（`server-frontend.js:26-27`），因此**前端不给 XSS 任何缓解**——后端的 `script-src 'none'` 只保护授权确认页/错误页。

### 8.3 运维清单（需人工处理，代码之外）

1. **`.env` 其余凭据未轮换**：`DB_PASSWORD`、`SMTP_PASS` 仍是原值；`data/sessions.json` 仍有 **3 条**明文会话有效。`JWT_SECRET` 已轮换 ⇒ **存量登录态已全部失效，用户需重新登录**。
2. **（本轮新增）`.env` 有 `PUBLIC_BASE`（`.env:23`）而 `.env.example` 无对应项**：`routes-json/oauth.js` 用 `process.env.PUBLIC_BASE || 'https://azapplogin.azayu.top'` 拼头像绝对 URL。**照 `.env.example` 部署的新环境不会有这个变量**，会静默落到写死的生产域名 ⇒ 本地/新环境授权页头像 404 或指向他人域名。建议在 `.env.example` 补 `PUBLIC_BASE=http://localhost:3001` 并加注释。
3. **管理员只能走邮箱验证码登录**（`password_hash:null` 是有意为之）：后台入口因此依赖 SMTP；SMTP 不可用时管理操作全断。建议保留一条离线重置路径并写进 `DEPLOYMENT.md`。
4. **`better-sqlite3` 未安装**：S0-5 / S1-15 / N-4(server-sqlite) 只有静态证据。装完后建议补跑一次注册/登录/封禁 + `/uploads` 头。
5. **未纳入 git 的文件**：`openapi.yaml`、`public/api-docs.html`、`start-all.js`、`test/test-data-admin/`、`AUDIT-REPORT.md`、`audit/`，以及新增的 `utils/{oauth-scopes,image-sniff,auth-guards}.js`、`models-json/TokenRevocation.js`、`test/regression.js`、6 个 `test/verify-*.js`。**其中前 4 个 `utils/`+`models-json/` 文件被已修改文件 `require`，漏提交会直接 500**。
6. **未做浏览器目视验证**：`/uploads` 头像在 `<img>` 下是否正常渲染（§1 未做项）。

---

## 9 建议的下一批顺序

按"代价 ÷ 风险消除量"排序：

1. **前端两个洞（S1-25 / S1-26）** —— 现在是唯一"无需前置条件即可用"（S1-26）或"一次点击即可用"（S1-25）的入口，而后端已无可立即利用的绕过，攻防重心已整体前移到前端。`login.html:320` 改 `startsWith('/') && !startsWith('//')`；`apps.html` 全字段转义 + `client_id` 换 `data-*` 绑定。
2. **`.env` 剩余凭据轮换 + 清 `data/sessions.json` + `.env.example` 补 `PUBLIC_BASE`**（纯运维，半小时，S1-20 与 §8.3-2 收口）。
3. **N-3 撤销授权连带失效 token**：给 `OAuthAuthorization` 记录 token 指纹，或在 `userinfo` 里让"授权记录存在"成为必要条件（注意：会把"长期授权"语义改掉，需产品确认）。
4. **CSRF/Origin 校验一处中间件覆盖全部写端点**（一次改动消一类，并补上 S1-29 的 CSRF 零覆盖）。
5. **三入口/三模型/两份路由合并**（一次消掉 S1-14/S1-17 与 N-4 整类漂移；建议放在前 4 项之后，先拿小改的收益）。
6. **JSON 存储锁 + 验证码语义统一 + `state`/PKCE**（结构性，可与第 5 项合并设计）。

---

## 10 复核签署

- 本复核**未修改任何实现代码**，唯一写入是本文件。全部结论可由 §6 的命令输出与文中 `path:line` 复核。
- 依赖结果（t10–t13）仅作线索，**未直接采信**：N-1/N-2/N-6/N-3 的关键行为均由本轮自写探针在全新 `DATA_DIR` 上复现；`npm test` 的 184 条与 `regression.js` 的 13 条为本轮实跑；"改前"基线用只读 `git show HEAD:` 取证。
- 判定：**认证/授权后端 = 通过（无可立即利用的认证绕过）；整站 = 前端待修（S1-25/S1-26）；N-3 为已登记的语义残余。**
- **verdict：pass**

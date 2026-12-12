# 测试套件（test/*.js）审计报告

审计人: test-auditor ｜ 范围: 6 个文件、共 **1684 行**（read 逐行读完，无一跳读）
审计方式: 逐行静态阅读 + **6 个测试全部实际执行**（node v24.16.0 / Windows，2026-12-12）+ 与被测实现交叉核对（server-json.js、routes-json/*、middleware/*、models-json/*、public/*）。
未改动任何源码；仅新增本报告。执行测试造成的 `test/test-data-*/` 文件重写已用 `git checkout -- test/` 还原，`public/uploads/avatars` 已恢复为空目录。

## 0 覆盖清单

### 0.1 文件清单（行数 / 断言数 / 实测结果）

| 文件 | 行数 | 断言数 | 实测结果（本机实跑） | 结论 |
|---|---|---|---|---|
| test/functional.js | 281 | 31 | 31 通过 / 0 失败，exit 0 | 唯一「安全属性」测试；但 5 处副作用无断言、1 处会真实外发邮件 |
| test/oauth.js | 423 | 39 | 39 通过 / 0 失败，exit 0 | 授权码流程最完整；开头 43 行直接写被测进程的 JSON 存储（绕过 API） |
| test/profile.js | 344 | 34 | 34 通过 / 0 失败，exit 0 | 一半步骤在断言静态 HTML 字符串，不是接口行为 |
| test/avatar.js | 206 | 14 | 14 通过 / 0 失败，exit 0 | 断言质量最好的一个（落盘/删旧/大小/格式/401 都查）；但会删真实头像目录 |
| test/admin.js | 235 | 35 | 35 通过 / 0 失败，exit 0 | 越权只测了 `GET /stats` 一条；请求量已贴限流阈值 |
| test/split.js | 195 | 20 | **19 通过 / 1 失败，exit 1** | 断言不存在的 `public/icon.png`，导致 `npm test` 链断 |
| **合计** | **1684** | **173** | 172 通过 / 1 失败 | 见 §1 S0-01 |

行数以 read 工具返回的总行数为准（`Total lines`）；`Get-Content` 计数偏小是换行符/BOM 计数差异，不影响阅读完整性（同 audit/core.md:37 的处理方式）。
断言数 = 源码 `assert(` 出现次数 − 1（函数定义），与实跑输出逐项吻合。

### 0.2 端点 × 场景覆盖矩阵（JSON 链共 36 个端点）

标记约定：✓ 有覆盖（给位置）｜✗ **零覆盖**｜△ 有覆盖但只断言状态码/未断言副作用。

**A. /api/auth（13 个端点）**

| 端点 | 已覆盖场景 | 未覆盖分支 |
|---|---|---|
| GET /captcha | ✓ 200+id+question+可解 functional.js:106-110；经代理 split.js:137-139 | 验证码过期 5min / 一次性 / 3 次上限（utils/captcha.js:65-84）全部无测试 |
| POST /register | ✓ 缺 CAPTCHA 400:113-116；弱密码 400:119-123；非法账号 400:127-131；成功+双 Cookie:135-140；重复 400:144-148 | registerLimiter 429（恰好用满 5 次，见 S2-01）；邮箱/手机号格式 400；昵称 escape/XSS；邮箱已存在 |
| POST /login | ✓ 错密码 401+剩余次数:167-172；成功:176-181；5 次失败→429 锁定:213-223；错 CAPTCHA 400:226-230；限流 429:261-269；封禁 admin.js:172-173；改密后新旧密码:186-189 | **锁定 15 分钟后自动解锁**；按邮箱登录（routes-json/auth.js:211 `findByEmail`）；不存在账号 401:222 |
| POST /send-code | △ 仅调用一次、响应被丢弃 functional.js:242 | 60 秒冷却 400:319；sendCodeLimiter 429；SMTP 失败 500:332 |
| POST /login-with-code | ✗ | 全路径（验证码错 400、新用户缺昵称 400、封禁 403、新用户创建、老用户登录） |
| POST /logout | ✓ functional.js:202-203；split.js:171-172 | 未登录 401（authMiddleware） |
| GET /profile | ✓ functional.js:155-156；avatar.js:130-133、150-151 | session 过期 401 |
| POST /avatar | ✓ 成功+落盘+DB avatar.js:141-151；二次上传删旧:156-161；3MB→400+「2MB」:167-171；非图片 400+「格式」:176-180；未认证 401:186-189 | 404 用户已删（routes-json/auth.js:509-514）；超大 multipart 413 |
| PUT /profile | △ functional.js:159-160；profile.js:318-321 | 昵称空/超长 400；邮箱被他人占用 400:563-567；avatarUrl 非法 URL 400 |
| PUT /password | ✓ 旧密码错 401:184-185；新旧相同 400:188-189；成功:192-193 | 弱新密码 400；**成功后的副作用（其他会话全失效，routes-json/auth.js:629-634）** |
| POST /refresh | ✓ 成功+token 轮换 functional.js:197-199 | 无 refresh cookie 401；会话被吊销 401；refresh 过期 401；**旧 refresh 复用**（实现刻意保留 refresh 不变：:685,694）；404 用户不存在 |
| GET /check | ✓ functional.js:151-152；profile.js:155-160、320-321；split.js:162-164、175-176 | 封禁用户 |
| GET /oauth/login | ✗ | 全路径（routes-json/auth.js:729-790） |

**B. /api/oauth + /api/clients（12 个端点）**

| 端点 | 已覆盖场景 | 未覆盖分支 |
|---|---|---|
| GET /oauth/authorize | ✓ 200+应用名 oauth.js:186-188；未授权 redirect_uri 400:343-344；假 client_id 404:349-350 | **未登录 → 302 跳登录页**（oauth.js:70-75）；response_type≠code 400；缺参 400；scope 部分未授权渲染 |
| POST /oauth/authorize | ✓ 302+code+state:193-205；read_email:240-249；重放码来源:267-274；redirect 用例:299-306；secret 用例:322-329；轮换用例:367-374；profile.js:189-196、210-217 | 未登录 401；**approved=false → access_denied 302**:113-125；approved 非法 400；404 应用不存在；**scope 提权**（:128-135 不与 `allowed_scopes` 求交，见 S1-02） |
| POST /oauth/token | ✓ 200+字段:211-222；read_email:251-258；首次消费:277-284；**重放→invalid_grant**:287-295；错 redirect_uri:309-317；错 secret 401:331-338；旧 secret 失效:375-382 | unsupported_grant_type 400:168-170；缺参 400:171-173；客户端不存在 401:176-178；**授权码过期 code_expired / client_mismatch**:190-194；429（loginLimiter） |
| GET /oauth/userinfo | ✓ read 不返回 email:229-235；read_email 返回邮箱:260-261；无头 401:387-388；无效 token 401:393-394 | **JWT 过期 401**；404 user_not_found:256-258；read_phone / admin scope:272-278 |
| POST /oauth/revoke | ✗ | 全端点；且实现是空壳（oauth.js:291-295 直接返回 `revoked:true`，什么也不做）→ 见 S1-03 |
| GET /oauth/my-apps | ✓ 2 应用+字段 profile.js:231-244；撤销后剩 1:290-294；未登录 401:301-302；split.js:166-167 | 0 应用空态 |
| POST /oauth/revoke-app | △ profile.js:260-263 仅 200 | 404 无授权记录；400 缺 client_id；未登录 401；**副作用（全会话删除 + 清 cookie）:339-348** |
| POST /clients | ✓ oauth.js:170-180（`cl_`/`cs_` 格式）；profile.js:165-171、177-183 | 未登录 401；appName 空/超长 400；redirectUris 非数组/非法协议 400；allowedScopes 格式 400 |
| GET /clients | △ oauth.js:355-357 | 401；分页/空态 |
| POST /clients/:id/regenerate | ✓ oauth.js:361-364、375-382（新≠旧、旧失效） | 404；401；**越权：任何人可重置他人 client_secret**（clients.js:92-95 无归属校验）→ S1-01 |
| POST /clients/:id/revoke | ✗ | 全端点（clients.js:127-152，同样无归属校验） |
| GET /clients/:id | ✗ | 全端点（clients.js:158-181，无归属校验，任意登录用户可读他人应用元数据） |

**C. /api/admin（11 个端点，全部挂在 adminMiddleware 之后）**

| 端点 | 已覆盖场景 | 未覆盖分支 |
|---|---|---|
| GET /stats | ✓ 401 未登录:131-132；403 普通用户:135-136；200+字段:143-147 | — |
| GET /users | ✓ 列表:150-151；keyword:157-159；删除后总数:216-217 | 400 分页/status 参数非法；status 筛选 |
| GET /users/:id | ✓ 163-166 | 404 用户不存在 |
| PUT /users/:id/status | ✓ 封禁:169-170；解封:175-176；自封禁 400:208-209；status=9→400:220-221 | 404；**越权：普通用户调用（403）—— 写端点越权全部未测** |
| POST /users/:id/unlock | △ 179-180 仅 200 | 404；**语义：锁定用户解锁后确实能登录** |
| POST /users/:id/reset-password | ✓ 183-184；旧密码失败:186-187；新密码成功:188-189；弱密码 400:222-223 | 404；**副作用：该用户所有会话被吊销（admin.js:254 `Session.deleteByUserId`）未断言** |
| DELETE /users/:id | ✓ 自删 400:210-211；成功:214-215；总数:216-217 | 404；越权 |
| GET /sessions | △ 192-193（`total >= 2`） | 分页参数 |
| POST /sessions/:id/revoke | △ 195-196 仅 200 | 404；**副作用：被吊销会话确实 401 —— 未断言**；且吊销目标取 `list[0]`，未断言它不是管理员自己（见 S2-09） |
| POST /users/:id/revoke-sessions | ✗ | 全端点（admin.js:377-398） |
| GET /logs | ✓ 200+有数据:199-200；含 `admin_reset_password`:201；按 userId 筛选:203-204 | 400 userId 非法；action 筛选 |

**D. 非功能 / 其他入口**

| 项目 | 覆盖情况 |
|---|---|
| GET /api/health | ✓ functional.js:102-103；split.js:115-117 |
| 404 未知路由（server-json.js:97-99） | ✗ |
| 413 请求体过大（server-json.js:104-106） | ✗ |
| CORS 拒绝路径（server-json.js:46-57） | ✗（所有请求都不带 `Origin`，永远走「无 Origin 放行」分支） |
| helmet 安全头 | ✗ |
| Cookie 属性（HttpOnly/SameSite/Secure，routes-json/auth.js:68-88） | ✗（只断言 cookie 存在，从不校验属性） |
| CSRF | ✗（且全库 grep `csrf|CSRF|xsrf|X-Requested-With` **零命中**，无任何机制） |
| server-frontend.js 代理 | ✓ split.js（4 个页面 + /api 透传 + Cookie 透传） |
| server.js（MySQL）/ server-sqlite.js | ✗ **零覆盖**（三套存储只测 JSON 一套） |

### 0.3 未覆盖分支清单（按风险类型）

| 类别 | 缺口数 | 具体 |
|---|---|---|
| 鉴权失败 | 12 | logout 401、refresh 三类 401、authorize GET/POST 未登录、clients 全部 401、admin 各写端点 401/403、check 封禁 |
| 限流 | 3 | registerLimiter 429、sendCodeLimiter 429、token 端点 429（只有 login 测了一条） |
| 过期 | 5 | session 过期、refresh 过期、授权码过期、JWT access_token 过期、CAPTCHA 过期、锁定 15 分钟到期 |
| token 失效 | 4 | 被吊销 session 复用、旧 refresh 复用、OAuth token 撤销后仍有效（实现无状态）、client 吊销后 token 是否仍可用 |
| CSRF | 1（全部） | 无机制、无测试 |
| 越权 | 6 | admin 写端点仅测「普通用户 GET /stats」；clients regenerate/revoke/detail 无归属校验；scope 提权；my-apps 他人数据 |

### 0.4 覆盖矩阵摘要（一句话）

36 个端点中 **30 个至少有 1 条用例（83%）**，但 **6 个端点零覆盖**（login-with-code、oauth/login、oauth/revoke、clients/revoke、clients/detail、admin/revoke-sessions）；happy path 覆盖约 95%，鉴权负向约 55%，**越权约 10%、过期/失效约 5%、CSRF 0%、限流 40%**；173 条断言中约 30 条正向断言只校验 `status`/`success`、约 6 条恒真、3 处只 `console.log` 不断言。

## 1 发现（S0 阻断 / S1 高 / S2 中 / S3 低）

### [S0-01] `npm test` 当前必然失败：split.js 断言不存在的 public/icon.png，串行链在此断开，admin.js 永不执行
- 位置: test/split.js:179-181；package.json:16；对照 public/（无任何 .png）
- 问题: `assert(r.status === 200, '静态资源 icon.png 可访问')`，但 `public/` 下不存在 `icon.png`（`glob public/*.{png,ico,svg}` 无结果；`utils/image-to-base64.js` 与 functional 运行日志也报 `ENOENT ... public\icon.png`）。实测 split.js = 19 通过 / **1 失败 / exit 1**。
- 影响: `npm test` 是 `node a && node b && ...` 串行链，split.js 是第 5 个 → 一旦失败 **admin.js（35 条断言）一次都不会跑**；CI 只能看到「19 通过 1 失败」，看不出管理后台测试整体缺失。也就是说当前仓库的「全绿」从来不是全量绿。
- 建议: 二选一 —— 补 `public/icon.png`（同时修掉邮件模板的 ENOENT），或把断言改成「静态资源路由可用」（任一已存在文件如 `/login.html`）；并把 `npm test` 改为聚合 runner（每文件独立汇总、不因前一个失败而吞掉后面）。
- 证据（实测输出）:
```text
--- 测试 7:静态资源访问 ---
========================================
前后端分离测试结果: 19 通过, 1 失败
========================================
  ✗ 静态资源 icon.png 可访问        (EXIT=1)
# public/ 实际内容: admin.html api-docs.html apps.html index.html login.html  ← 无 icon.png
```

### [S1-01] 越权分支几乎零覆盖：admin 写端点、clients 归属全都不测「另一个用户」
- 位置: test/admin.js:130-136（越权只测 `GET /stats`）；test/oauth.js:361-364（regenerate 只用自己的客户端）；对照 routes-json/clients.js:92-95、127-130、158-163（三个端点均无 `owner` 校验）
- 问题: 越权用例只有 2 条（`GET /stats` 的 401/403）。管理后台 11 个端点里 7 个是写操作（封禁/解锁/重置密码/删除/吊销会话/吊销全部会话），全部只用管理员自己的身份跑；`/api/clients/:clientId` 的三个端点从不用「别人的 client_id」调用。
- 影响: `POST /api/clients/{他人clientId}/regenerate` 会返回**他人应用的新 client_secret**（clients.js:98 仅按 client_id 查，无归属判断）——一个「登录即可接管任意 OAuth 应用」的漏洞，只需在 oauth.js 里加 3 行（第二个用户 + 一个断言）就能测出，测试却完全没碰。这是「测试缺口 → 高风险缺陷逃逸」的典型。
- 建议: 加一小组「身份对撞」用例：普通用户 token 打 admin 全部写端点（期望 403）；用户 B 打用户 A 的 clients regenerate/revoke/detail（期望 404/403）。
- 证据:
```js
// routes-json/clients.js:92-101  —— 无归属校验
router.post('/:clientId/regenerate', [authMiddleware, apiLimiter], async (req, res) => {
    const { clientId } = req.params;
    const result = await Client.regenerateSecret(clientId);   // 谁的 client_id 都行
// test/oauth.js:361-364  —— 只用自己的 clientId 测
r = await request('POST', `/api/clients/${clientId}/regenerate`);
assert(r.status === 200 && r.data.success, '重新生成 secret 成功');
```

### [S1-02] OAuth scope 提权分支零覆盖（实现确实不校验）
- 位置: test/oauth.js:194（只请求 `read`）、:242（只请求 `read read_email`，两者都在 `allowedScopes` 内）；对照 routes-json/oauth.js:128-135
- 问题: 授权时 `scope: scope || 'read'` 直接采用请求值，**不与 `client.allowed_scopes` 求交**（:77-81 只用于渲染）。测试永远只请求「已允许」的 scope，所以这条路径从未被触发。
- 影响: `allowedScopes: ['read']` 的客户端请求 `scope=admin` 即可拿到 scope 含 admin 的 access_token，`/userinfo` 便返回 `status`/`created_at`（oauth.js:275-278）。测试给不出任何信号。
- 建议: 加 1 条反向用例：用 `allowedScopes:['read']` 的客户端请求 `scope=admin`，断言 token 的 `scope` 被收敛为 `read`（或返回 `invalid_scope`）。
- 证据:
```js
// routes-json/oauth.js:128-135
const codeRecord = AuthorizationCode.create({
    clientId: client_id, userId: req.userId, redirectUri: redirect_uri,
    scope: scope || 'read',            // 原样落库，无 allowed_scopes 交集
// :211-216 token 直接签这个 scope
const accessToken = generateOAuthAccessToken(result.record.user_id, client_id, result.record.scope, ...);
```

### [S1-03] 「令牌失效/撤销」整类零覆盖，而已实现的撤销端点是个空壳——测试把它当不存在
- 位置: routes-json/oauth.js:291-295（`/api/oauth/revoke` 空实现）；utils/jwt.js:47-56（userinfo 只验签，不查吊销）；test/oauth.js 全文无 revoke 用例
- 问题: ① `POST /api/oauth/revoke` 收到 token 后直接 `res.json({success:true, revoked:true})`，不落任何黑名单；② access_token 是无状态 JWT（1h / remember 时 7d），`/userinfo` 只验签 → 撤销语义根本不存在；③ 测试既没有「撤销后 token 应失效」的正向验证，也没有「被吊销 session 复用应 401」「旧 refresh 复用应 401」的用例；`/my-apps` 的 revoke-app 删了会话却没人验证会话真的失效（profile.js:269 注释写着「撤销授权会清除所有会话，需要重新创建」，却直接手工塞新会话继续跑）。
- 影响: 用户/第三方以为「已撤销」，实际 token 到期前一直可用；测试报告显示 39 条 OAuth 断言全绿，给出「OAuth2 完整」的错误安全感。同一类缺口也覆盖 session：`Session.delete` 后的 cookie 重放从未被测。
- 建议: 补 4 条：revoke 后 userinfo → 401；admin 吊销会话后旧 cookie → 401；改密后其他会话 → 401；refresh 轮换后旧 refresh → 401。若实现不改，这 4 条会立刻红——这正是测试该做的事。
- 证据:
```js
// routes-json/oauth.js:291-295  —— 空壳撤销
router.post('/revoke', authMiddleware, (req, res) => {
    const { token } = req.body;
    if (!token) return res.status(400).json({ success: false, message: '缺少 token' });
    res.json({ success: true, revoked: true });     // 什么也没撤销
});
```

### [S1-04] 5 处「写操作声称的副作用」全部无断言——测试通过 ≠ 行为正确
- 位置: test/functional.js:192-193（改密）；test/admin.js:183-189（重置密码）、:195-196（吊销会话）、:179-180（解锁）；test/profile.js:260-263（撤销授权）
- 问题: 这些接口的响应里都承诺了额外副作用，测试只断言 `200 && success`：
  - 改密：实现「吊销该用户所有其它会话」并重设 cookie（routes-json/auth.js:629-634），测试只查新密码能登录。
  - 重置密码：实现 `Session.deleteByUserId` 强制下线（admin.js:254），测试不查旧会话是否 401。
  - 吊销会话：测试不查被吊销的 cookie 是否 401，也不查吊销的是谁的会话。
  - 解锁：测试不查锁定用户解锁后能否登录（`POST /unlock` 对未锁定用户也返回 200 → 该断言恒真）。
  - 撤销授权：实现删全部会话 + clearCookie（oauth.js:339-348），测试靠手工塞新会话绕过，等于承认副作用没验。
- 影响: 这是全套测试最大的系统性偏差——「状态码绿」被当成「行为对」。上面每一条副作用失效都不会让任何断言变红。
- 建议: 统一模式：写操作后**用旧凭证再打一次受保护接口并断言 401**（副作用断言），这是最便宜也最有效的一条。
- 证据:
```js
// test/admin.js:195-196  —— 只查 200，不查副作用
r = await request('POST', `/api/admin/sessions/${session.id}/revoke`, {}, 'admin');
assert(r.status === 200 && r.data.success, '会话吊销成功');
// 少了：用该 session 的 cookie 打 /api/auth/check，断言 401
```

### [S1-05] CSRF 零覆盖（且全库不存在 CSRF 机制）
- 位置: 全库 grep `csrf|CSRF|xsrf|X-Requested-With` → **零命中**；cookie 仅靠 `SameSite=lax`（routes-json/auth.js:72）
- 问题: 所有状态变更都是 cookie 鉴权的 POST/PUT/DELETE，没有 CSRF token、没有 Origin/Referer 校验、没有自定义头要求；测试从不携带 `Origin`，也不测试「跨站表单 POST」。
- 影响: `SameSite=lax` 挡住跨站 POST 大部分场景，但同站子域（如被接管的 `azmusic.azayu.top`）仍可发起；而 `CORS_ORIGINS` 白名单只管 JS 读响应、不管写请求是否被执行。这个安全属性**既没实现也没验证**，测试无任何信号。
- 建议: 要么实现 double-submit token 并补「缺 token → 403」用例；要么在报告层面明确接受 SameSite=lax 的风险并写进文档。测试至少应加一条「跨站 Origin 的写请求被拒」。
- 证据:
```text
PS> grep -E "csrf|CSRF|xsrf|X-Requested-With" *.js   →  No matches found
// routes-json/auth.js:68-76 —— 唯一的跨站防护就是 SameSite
return { httpOnly: true, secure: ..., sameSite: process.env.COOKIE_SAME_SITE || 'lax', ... }
```

### [S2-01] admin.js 请求量已贴全局限流阈值：admin 请求被双重计数，余量仅 2 次
- 位置: server-json.js:64（全局 `app.use('/api/', apiLimiter)`）+ routes-json/admin.js:14（`router.use(adminMiddleware, apiLimiter)`，**同一个实例**）；test/admin.js 全文
- 问题: 静态统计 admin.js 共发起 **36 次请求**，其中 **22 次走 `/api/admin/*`**，同一 limiter 实例对同一 IP 每次计 2 张票 → 约 **58/60**；实测每个 admin 请求确实减 2（`RateLimit-Remaining` 43→41→39），而 `/api/health` 减 1。同类脆弱性：functional.js 的 `register` 恰好 **5 次 = registerLimiter 上限**（middleware/security.js:29-35），再加一条注册用例就 429。
- 影响: 任何人往 admin.js 里**多加一条 admin 断言**，都会把测试推过 60/min 触发 429，然后从那一步开始整串断言级联失败（且报错信息是「请求过于频繁」，与业务无关，极难定位）。
- 建议: 测试侧给每文件独立的 limiter 预算（如 `RATE_LIMIT_MAX=1000` 环境变量）或 admin 路由去掉重复 limiter；同时按 §0.3 补用例前必须先解决这件事。
- 证据（实测 probe，端口 3997）:
```text
admin#1 200 policy=60;w=60 remaining=43
admin#2 200 policy=60;w=60 remaining=41      ← 每次 -2
admin#3 200 policy=60;w=60 remaining=39
health  200                    remaining=38   ← -1
```

### [S2-02] split.js / avatar.js 不校验自己的服务是否就绪——端口被占时会连上「别的服务器」并给出假阳性
- 位置: test/split.js:82-88、104-110（`if (r.ok) break;`，无 ready 标志、无失败退出）；test/avatar.js:108-114（同上）
- 问题: functional/oauth/profile/admin 都写了 `ready` 标志并在 6 秒后 `process.exit(1)`，这两个文件没有：等待循环结束后无论成败都继续跑断言。若端口已被上一次崩溃残留的进程占用（各文件 `serverProc.kill()` 后不等待退出，见 S3-04），新 spawn 的服务器会 `EADDRINUSE` 静默死掉，而测试会对着**旧进程的 DATA_DIR**（另一份数据集、另一份状态）发请求。
- 影响: 既可假阳性（旧进程里恰好有 `splittest` 用户、恰好已登录），也可产生完全误导的失败（连的是上一轮的会话状态）。这类「测试通过但测的不是本轮的代码」最难排查。
- 建议: 统一用 `startServer()` helper：spawn → 轮询 health → 超时 `process.exit(1)`；并在退出时 `await once(proc,'exit')` 或 `proc.kill('SIGKILL')` 后轮询端口释放。
- 证据:
```js
// test/split.js:82-88 —— 无 ready、无失败退出
for (let i = 0; i < 30; i++) {
    try { const r = await fetch(BACKEND_URL + '/api/health'); if (r.ok) break; } catch {}
    await sleep(200);
}                      // 30 次都失败也照样往下跑
// 对比 test/functional.js:91-99 —— 有 ready 标志 + process.exit(1)
```

### [S2-03] 测试绕过 API 直接读写「被测进程」的 JSON 存储
- 位置: test/oauth.js:123-165（require `../models-json/db` 直接 push 用户与 session）、test/profile.js:107-151、:269-288；test/functional.js:233、:244（直接读 `users.json`/`email_verifications.json`）；test/admin.js:162 等处的数据断言
- 问题: `models-json/db.js:35-40` 是「读全量→改→整体覆盖写」且无锁。测试进程和服务进程同时持有同一批文件句柄，测试在两次请求之间直接 `writeData`，服务端的任何并发写都会覆盖测试的写入（反之亦然）。oauth.js 还留了一段废弃的注册调用：`captchaId:'dummy'`（oauth.js:115-118）——结果被丢弃、无断言、注释自承「会失败」。
- 影响: ① 断言读到的是「测试自己刚写的文件」，不是「服务端处理后的结果」，部分数据断言（如 profile.js:329 `authz.length >= 1`）因此近似自证；② 偶发丢更新会表现为不可复现的红/绿；③ 死代码让读者误以为注册路径被测过。
- 建议: 通过 API 完成准备（给测试开一个仅测试环境可用的 `POST /api/test/seed`，或用 `ADMIN_ACCOUNTS` 注册后正常授权）；确实需要注入时集中到 `test/helpers/seed.js` 并注释「绕过 API 的原因」，删掉 oauth.js:115-118 的废调用。
- 证据:
```js
// test/oauth.js:123-142 —— 测试进程直接改服务端的数据文件
const { readData, writeData, getNextId } = require('../models-json/db');
const users = readData('users');
users.push({ id: userId, account: 'oauthuser', password_hash: await hashPassword('Pass1234'), ... });
writeData('users', users);          // 服务端同时在写同一文件，无锁
```

### [S2-04] 硬编码端口 / 账号 / 密码 / 管理员名单（6 文件 7 个端口）
- 位置: test/admin.js:10,21-22,96,115,124,183,188；test/functional.js:11,114,120,128,136,145,168,177,184,188,192,214,220；test/oauth.js:10,116,173,195,214,312,336；test/profile.js:10,118,167,178,318；test/avatar.js:10,125；test/split.js:9-10
- 问题: 端口写死 3998/3999/4000/4100/8201/8101+3101；密码明文 `Admin1234`/`Normal1234`/`Pass1234`/`NewPass1234`/`123`；管理员身份靠 `ADMIN_ACCOUNTS: 'adminuser'` 硬塞（admin.js:96），与 `.env` 里真实管理员 `1325109145@qq.com` 无关。
- 影响: ① 端口冲突即整份测试失败且原因不明显；② 无法并行运行（同 IP 限流 + 固定端口双重限制）；③ 账号/密码写死使得「改配置就改测试」，且测试账号命名与真实管理员体系脱节——若有人误把 `ADMIN_ACCOUNTS` 指向真实账号再跑 admin.js，会在真实数据上执行封禁/删除。
- 建议: 端口用 `0` + 读取实际监听端口（或 `TEST_PORT_BASE` 环境变量）；账号/密码集中 `test/fixtures.js`；admin 白名单由测试显式声明的假账号承担并加注释「仅测试数据目录」。
- 证据:
```js
// test/admin.js:90-97
serverProc = spawn('node', ['server-json.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: TEST_DATA_DIR, ADMIN_ACCOUNTS: ADMIN_ACCOUNT },
// test/split.js:9-10 —— 注释写 3001/8001，实际 3101/8101
const BACKEND_PORT = 8101; const FRONTEND_PORT = 3101;
```

### [S2-05] 测试数据目录没隔离干净：18 个数据 JSON 已入库，每次运行都重写它们
- 位置: .gitignore:6（只忽略 `test/test-data/`）；`git ls-files test` = 24 条（6 个 .js + **18 个 .json**）
- 问题: `test-data-avatar/`、`test-data-oauth/`、`test-data-profile/`、`test-data-split/` 下的 users/sessions/clients/authorization_codes/oauth_authorizations/user_logs 全部被 git 跟踪。实测跑完一轮后 `git status` 出现 **17 个 `M test/test-data-*/*.json`**，其中含 bcrypt hash、session_token、refresh_token、授权码。`test-data-admin/` 与 `test-data/` 未被跟踪（前者是漏配 ignore）。
- 影响: ① 仓库里永久留着一批「某次运行」的凭据性数据（虽是测试值，但真实 token 语义）；② 每跑一次测试就把工作区弄脏 17 个文件，review diff 被噪音淹没；③ 说明干净检出后的首次运行会「改动已提交文件」，这是测试不该有的行为。
- 建议: `.gitignore` 改为 `test/test-data*/`（通配所有），并 `git rm -r --cached test/test-data-*`；测试结束用 `try/finally` 清理目录。
- 证据:
```text
PS> git ls-files test        → 24 条（含 18 个 .json）
PS> git status --porcelain   （跑完 6 个测试后）
 M test/test-data-avatar/sessions.json
 M test/test-data-oauth/oauth_authorizations.json
 ... 共 17 个 M test/test-data-*/*.json
```

### [S2-06] functional.js 会通过开发者真实 SMTP 外发邮件
- 位置: test/functional.js:242（`await request('POST','/api/auth/send-code',{email:'newuser@test.com'}).catch(()=>{})`）；utils/email.js:21-51、59-75
- 问题: 服务器进程继承 `process.env` 并 `require('dotenv').config()`（server-json.js:5），因此读的是 `.env` 里**真实**的 `SMTP_USER/SMTP_PASS`；`send-code` 路由在落库后立即 `transporter.sendMail(...)`。测试把结果 `.catch(()=>{})` 吞掉，等于「外发一封真实邮件但没人知道成败」。实跑日志即出现邮件模板读取阶段（`读取 logo 图标失败，使用纯文本邮件`），说明已进入发送流程。
- 影响: 本地/CI 每跑一次 functional.js 就向 `newuser@test.com` 发一封（若邮箱可投递即真实外发），污染发件账号信誉；且测试对该外部副作用零感知。
- 建议: 测试环境显式 `SMTP_*=''`（并在服务端 make `sendVerificationCode` 在无配置时返回固定桩），或让测试改打一个 `POST /api/test/send-code` 的 dry-run 分支；至少要把 `.catch(()=>{})` 换成断言 400/500 二选一的真断言。
- 证据:
```js
// test/functional.js:240-242
console.log('\n=== 22. 验证码哈希存储验证 ===');
// 触发一次 send-code(SMTP 未配置时会返回500,但 code_hash 已先存储)
await request('POST', '/api/auth/send-code', { email: 'newuser@test.com' }).catch(() => {});
// 而实际 .env 配了真实 SMTP_USER/SMTP_PASS → 走的是真发信分支
```

### [S2-07] avatar.js 删除生产静态目录 public/uploads/avatars
- 位置: test/avatar.js:20-23（开跑前 `rm -rf`）、:196-198（跑完再 `rm -rf`）
- 问题: 被删的是 `public/uploads/avatars`——运行期真实用户头像目录（`.gitignore:7` 忽略，但它是运行数据，不是测试数据）。测试只把「数据目录」隔离到 `test/test-data-avatar/`，却把**文件副作用**留在生产路径上。
- 影响: 在开发/预发机上跑一次 avatar.js，全部用户头像文件被清空（DB 里 `avatar_url` 仍指向已删除路径 → 前端集体裂图）。我这次执行前该目录恰好为空，属侥幸。
- 建议: 头像上传目录也应可配置（`UPLOAD_DIR` 环境变量），测试指向 `test/test-data-avatar/uploads/`；清理只清自己创建的文件。
- 证据:
```js
// test/avatar.js:19-23
const avatarDir = path.join(__dirname, '..', 'public', 'uploads', 'avatars');
if (fs.existsSync(avatarDir)) { fs.rmSync(avatarDir, { recursive: true, force: true }); }
// :195-198 结束后再删一次
```

### [S2-08] 一半的 HTML 断言在读静态文件，不是测服务端行为（假安全）
- 位置: test/profile.js:251-255、:310-313（`fs.readFileSync(public/index.html)`）；test/split.js:123-129（断言 HTML 含 `tab`/`getRedirectUrl`）
- 问题: profile.js 的「步骤 6 / 步骤 10」完全不需要服务器：直接读源码断言 `个人中心`、`已授权应用`、`UID`、`撤销授权`、`viewport`、`@media (max-width: 768px)` 等字符串。split.js 断言登录页包含 `tab`、`getRedirectUrl` 这类**实现细节标识符**。
- 影响: 改文案就红（假失败），改行为不红（假通过）。例如页面把授权列表改成接口驱动、或把 `getRedirectUrl` 重命名，测试给不出任何关于「页面还能不能用」的信号。这两处共 7 条断言（占 profile 20%）本质上在测「文件里有某个字」。
- 建议: 删除静态字符串断言，改为「浏览器端渲染后的 DOM 有 `#auth-apps` 且渲染出 N 条」——若不方便引入浏览器，就退化为断言接口（已是 `/api/oauth/my-apps` 覆盖）并删掉这些断言。
- 证据:
```js
// test/profile.js:251-255
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
assert(indexHtml.includes('个人中心'), '页面标题包含"个人中心"');
assert(indexHtml.includes('已授权应用'), '包含授权应用板块');
// 服务器在跑，但这三行一个请求都没发
```

### [S2-09] 顺序耦合造成的假阳性：「速率限制」「账号锁定」「吊销会话」三条用例的真实性依赖前序步骤
- 位置: test/functional.js:258-269（限流）、:209-223（锁定）；test/admin.js:192-196（吊销）
- 问题:
  - 限流：进循环前已用掉 **9 次** login（:167、:176、:213×5、:219、:226），第 11 次才 429。断言用 `/频繁/` 匹配，而 apiLimiter 的文案「请求过于频繁」与 loginLimiter 的「登录尝试过于频繁」**都含「频繁」** → 无法区分触发的是登录限流还是全局限流。
  - 锁定：靠 :167 的 1 次失败累积到 5 次；单跑步骤 19 或调整顺序就会得到不同结果。
  - 吊销：`const session = r.data.data.list[0]` 取「最新创建」的会话（models-json/Session.js:76-82 按 created_at 倒序），完全靠时间戳避开管理员自己的会话——若两条会话落在同一毫秒（bcrypt 很快时可能），排序结果不稳，一旦吊销到管理员自己，后续 :199-217 全部 401 级联失败。
- 影响: 这些用例「在特定顺序下绿」，换个顺序或加一步就红/假绿；而且失败信息与真实原因无关。
- 建议: 限流用 `loginLimiter` 独有的响应头/文案断言（或直接断言 `RateLimit-Policy` 值）；锁定用例前先显式清零失败计数；吊销用例显式选择「目标用户 id 的会话」并断言 `session.user_id !== adminUserId`。
- 证据:
```js
// test/functional.js:261-268 —— 循环第一轮就到第 10 次 login
for (let i = 0; i < 15; i++) { cap = await getCaptcha();
    const rr = await request('POST','/api/auth/login',{account:'x',password:'y',...});
    if (rr.status === 429 && /频繁/.test(rr.data.message)) { limited = true; break; } }
// test/admin.js:194 —— 取最新会话，不校验归属
const session = r.data.data.list[0];
```

### [S2-10] 三套存储只测了 JSON 一套：MySQL（server.js）与 SQLite（server-sqlite.js）零测试
- 位置: package.json:16（`npm test` 全部指向 `server-json.js` 的被测对象）；6 个测试的 `spawn('node',['server-json.js'])`
- 问题: 仓库自称三套存储实现（models/、models-json/、models-sqlite/），测试只覆盖 JSON。MySQL/SQLite 的入口、中间件、模型没有任何自动化覆盖。
- 影响: 三套实现的行为差异（会话过期校验、封禁校验、限流、错误码）只能靠人肉发现；routes-mysql 报告里「SQLite 版缺 status 校验、缺 await 导致任意密码登录」这类 S0 缺陷，本来一条参数化测试就能抓到。
- 建议: 把 6 个测试改为参数化入口（`STORAGE=json|sqlite|mysql node test/functional.js`），至少让 functional.js 与 admin.js 跑全三套；SQLite 只需补 `better-sqlite3` 依赖即可，MySQL 用 docker。
- 证据:
```js
// 6 个测试全部只 spawn 同一个入口
// test/functional.js:82 / oauth.js:92 / profile.js:85 / avatar.js:101 / admin.js:90 / split.js:66
serverProc = spawn('node', ['server-json.js'], { cwd: ..., env: {...} });
```

### [S3-01] 恒真断言 / 无意义断言
- 位置: test/functional.js:110、:146-147（`if (v.length > 0)` 条件断言）；test/admin.js:146-147（`typeof === 'number'`）、:179-180（unlock 对未锁定用户也 200）；test/oauth.js:357（`>= 1`）、:407-411（只 `console.log`）；test/profile.js:329（`>= 1` 掩盖应等于 1）
- 问题: `assert(captchaAnswer !== null, ...)` —— `solveCaptcha` 匹配失败返回 `0`，永远不为 null；`typeof totalSessions === 'number'` 对 `undefined` 也成立；`unlock` 不做前置状态校验，该断言恒真；oauth.js:407-411 注释写着「应该有码被消费(used=true)」，实际只有一行 `console.log`；`>= 1` 放过了「本该恰好 1 条」的泄漏。
- 影响: 这几条贡献了「通过数」，但不提供任何保护，稀释了「173 条断言」的可信度。
- 建议: 恒真断言直接删；`>= 1` 改 `=== 1`；`console.log` 改真断言（如 `codes.filter(c=>c.used).length >= 1`）。
- 证据:
```js
// test/functional.js:109-110
const captchaAnswer = solveCaptcha(r.data.data.question);
assert(captchaAnswer !== null, `CAPTCHA 题目可解: ...`);   // solveCaptcha 失败返回 0，恒真
// test/oauth.js:406-411
if (fs.existsSync(codesFile)) {
    const codes = JSON.parse(fs.readFileSync(codesFile));
    console.log(`  authorization_codes.json 存在,共 ${codes.length} 条记录`);   // 无断言
```

### [S3-02] 负向断言错误码过宽，实现回退也不会红
- 位置: test/admin.js:173（`401 || 403`）、:132/136（只有状态码）；test/split.js:122、:181（只看 200）；test/avatar.js:189（只看 401）
- 问题: 封禁登录实现固定返回 **403**（routes-json/auth.js:235），测试却接受 `401 || 403` → 若实现退化成 401（无法区分「封禁」与「密码错」），测试仍绿。多数负向用例只断言状态码，不断言 `message`/`error`/`error_description`，无法区分「语义正确的拒绝」与「碰巧失败的拒绝」。
- 建议: 负向断言统一为「状态码 + 关键错误码/文案片段」；`401 || 403` 收敛为 403。
- 证据:
```js
// test/admin.js:172-173
r = await login(NORMAL_ACCOUNT, 'Normal1234', 'normal');
assert(r.status === 401 || r.status === 403, '封禁用户登录被拒绝');
// 实现: routes-json/auth.js:235 → res.status(403)
```

### [S3-03] 测试输出会误导读者
- 位置: test/profile.js:247；test/oauth.js:348；test/split.js:2-4；test/profile.js:268-269
- 问题: profile.js:247 用 `apps[1].scope` 打印「AzKpop」，实测打印成 `read read_email`（列表顺序按时间而非名称）→ 日志与标签不符；oauth.js:348 标题 `--- 步骤 11:无效 client_id ----`（多一个 `----`）；split.js 头注释写「前端 3001 + 后端 8001」，实际 3101/8101；profile.js:269 注释「撤销授权会清除所有会话」却不验证，只手工重建会话。
- 影响: 排查失败时日志本身不可信，增加误判成本。
- 建议: 打印时按 `app_name` 查找而非下标；注释与实际常量对齐（或直接用常量拼注释）。

### [S3-04] 无 `finally` / 无超时 / 不等待子进程退出 → 残留进程与端口占用
- 位置: 6 个文件结尾的 `serverProc.kill(); process.exit(...)`（如 test/admin.js:229-230、test/split.js:187-189）；无一处 `await` 退出、无 `try/finally`
- 问题: `kill()` 是异步信号，`process.exit()` 立刻终止父进程，子进程可能仍在关闭中；断言抛错走 `.catch` 分支同样只 `kill()` 不等待。也没有任何单测试超时（除本审计的执行器超时）。
- 影响: 残留 node 进程占住 3998-8201 端口，下一次运行表现为健康检查超时或（因 S2-02）连到旧进程；Windows 上尤其明显。
- 建议: 抽 `withServer(fn)`：`try { await fn() } finally { proc.kill(); await once(proc,'exit') }`，并给每个测试 60s 硬超时。

### [S3-05] `assert` 只计数不中断 → 一次真失败会引发十余条二次失败
- 位置: 6 个文件共用的 `assert()`（如 test/admin.js:28-36）
- 问题: 失败只 `failed++` 并继续跑。前一步失败（如注册失败）会让后续依赖该状态的断言全部失败，输出 10+ 条红点，真实根因埋在最前面。
- 影响: 定位成本高；也容易让人误以为「改了很多地方都坏了」。
- 建议: 对「前置条件」类断言改用 `must()`（失败即 `throw`），业务断言保持软失败。

## 2 过度设计（可删/可合并，按可删行数排序）

测试代码的重复度是全项目最高的一块：6 个文件 1684 行里约 **430 行是同一套脚手架的第 6 次拷贝**（估算净删 25%，1684 → ~1250）。

- **delete** `assert()` × 6（admin.js:28-36、avatar.js:29-37、functional.js:25-33、oauth.js:28-36、profile.js:24-32、split.js:24-32，共 54 行）→ `test/helpers.js` 一份（9 行），净删 **约 45 行**。
- **shrink** `request()` + `formRequest()` × 8（admin 20 + functional 20 + oauth 27+21 + profile 24+21 + split 24 + avatar 33 的手写 http 版，共 190 行）→ 一个 fetch 版 helper（cookie jar + JSON/form 双模式 + `redirect:'manual'`，约 35 行），净删 **约 155 行**。顺带统一 avatar.js 的 http 实现（唯一一个用 `http.request` 的文件，行为与其他 5 个不一致）。
- **shrink** 「spawn 服务器 + 轮询 health」× 6（admin 21 + functional 18 + oauth 18 + profile 17 + avatar 14 + split 46，共 134 行）→ `startServer(env)` helper 约 30 行，净删 **约 104 行**；同时顺手修掉 S2-02（split/avatar 无 ready 校验）与 S3-04（不等待退出）。
- **shrink** 「直接注入 users/sessions」× 2（oauth.js:123-165、profile.js:107-151，共 88 行）→ `seedUserWithSession()` 约 30 行，净删 **约 58 行**（或按 S2-03 建议改走 API，则净删更多）。
- **shrink** `solveCaptcha()`/`getCaptcha()` × 4（admin 12+4、functional 12+4、split 内联 6、avatar 内联 3，共 41 行）→ 一份 10 行，净删 **约 31 行**。
- **shrink** 结尾「汇总 + kill + exit」× 6（约 42 行）→ `finish()` 约 8 行，净删 **约 34 行**。
- **shrink** 从 `Location` 提取 `code` × 9（oauth.js:202-206、247-249、274、306、329、374；profile.js:196、217，共约 18 行）→ `extractCode(location)` 3 行 + 空值检查（顺带修掉 6 处 `...match(...)[1]` 无判空的崩溃式失败），净删 **约 15 行**。
- **delete** `sleep()` × 6（各 1 行）→ helper 内提供，净删 **5 行**。
- **delete** oauth.js:115-118 的废弃注册调用（4 行，结果被丢弃、注释自承会失败）；**delete** profile.js:251-255、310-313 的静态 HTML 断言（8 行，见 S2-08）。
- **native** 断言辅助直接用 `node:assert/strict` + `node:test`（Node 24 自带，无需 jest/vitest）：`node --test test/` 自带并行、超时、失败即停、TAP 输出、`--test-only` 过滤。整套脚手架可以从 430 行降到 ~150 行并顺带获得 S3-04/S3-05 的修复。**不要为此引入任何测试框架依赖**。

## 3 一致性 / 缺口

### 3.1 断言强度分布（人工统计，173 条）

| 类型 | 数量 | 占比 | 说明 |
|---|---|---|---|
| 正向 + 校验 body/副作用 | ~110 | 64% | 质量较好（oauth 的 scope/字段、avatar 的落盘与删旧、admin 的 total 计数） |
| 正向仅 `status`/`success` | ~30 | 17% | 见 S1-04，副作用零校验 |
| 负向仅 `status` | ~20 | 12% | 未校验错误码/文案，见 S3-02 |
| 恒真 / 无意义 | ~6 | 3.5% | 见 S3-01 |
| 只打印不断言 | 3 | 1.7% | oauth.js:189、:236、:410 |

### 3.2 与其他文件的不一致

| 项目 | 现实 | 测试侧表现 |
|---|---|---|
| 三套存储实现（models/、models-json/、models-sqlite/） | 只有 JSON 可跑 | 测试只覆盖 JSON（S2-10） |
| `ADMIN_ACCOUNTS` 管理员模型（middleware/admin-auth.js:8-11） | 环境变量白名单，`.env` 指向真实 QQ 邮箱 | 测试硬塞 `adminuser`（S2-04） |
| Cookie 安全属性（routes-json/auth.js:68-76） | `httpOnly/secure/sameSite` 可配 | 测试只断言 cookie 存在，从不校验属性 |
| `POST /api/oauth/revoke` | 空壳（oauth.js:291-295） | 零覆盖（S1-03） |
| `GET /api/auth/oauth/login`、`POST /api/auth/login-with-code` | 完整实现 | 零覆盖 |
| `POST /api/admin/users/:id/revoke-sessions` | 完整实现 | 零覆盖 |
| `public/icon.png` | **不存在**（但 email.js:83 与 split.js:181 都依赖它） | split.js 因此失败（S0-01） |
| `.gitignore:6` | 只忽略 `test/test-data/` | 18 个 `test-data-*/` JSON 已入库（S2-05） |
| `docs`（README「npm test 全绿」语义） | 无聚合 runner | `&&` 链一断全断（S0-01） |

### 3.3 需手动验证（本次无法自动确认）

| 项 | 原因 |
|---|---|
| 账号锁定 15 分钟后自动解锁 | 需等真实时间或改系统时钟；测试只验证「锁定生效」 |
| session/refresh/授权码/JWT 的真实过期行为 | 需构造过期数据；测试全程只跑「新鲜」令牌 |
| SMTP 是否真的投递成功 | 测试吞掉结果，且投递结果在服务器 stdout（被 `stdio:['pipe',...]` 丢弃） |
| 浏览器端渲染与 XSS 相关断言 | 测试直接读 HTML 源码，未执行 JS（S2-08） |
| SQLite/MySQL 三套实现的行为一致性 | 依赖缺失/DB 不可用；见 audit/routes-mysql.md 的 S0-03 |

## 4 逐文件备注（职责 / 可疑点 / 是否死代码）

- **test/functional.js**（281 行 / 31 断言）— 唯一的「安全属性」测试：CAPTCHA、锁定、限流、bcrypt 落盘、验证码哈希。可疑：会真发邮件（S2-06）；5 处副作用无断言（S1-04）；限流/锁定用例顺序耦合（S2-09）；`captchaAnswer !== null` 恒真（S3-01）。非死代码。
- **test/oauth.js**（423 行 / 39 断言）— 授权码全链路（consent→code→token→userinfo→重放→redirect/secret 校验），断言质量最好的文件之一。可疑：前 40 行直接写服务端 JSON 存储（S2-03）且含 4 行废弃注册调用（死代码）；`/oauth/revoke` 零覆盖（S1-03）；scope 提权零覆盖（S1-02）。
- **test/profile.js**（344 行 / 34 断言）— 个人中心：UID、my-apps 字段、撤销授权、昵称修改。可疑：20% 断言在读取 `public/index.html` 源码（S2-08）；撤销后手工重建会话承认副作用未验（S1-04）；`authz.length >= 1` 掩盖计数（S3-01）。非死代码。
- **test/avatar.js**（206 行 / 14 断言）— 头像上传：落盘、删旧文件、2MB 上限、MIME 白名单、未认证 401。断言密度最高（每条都查副作用）。可疑：`rm -rf public/uploads/avatars`（S2-07）；不校验就绪（S2-02）；唯一用 `http.request` 而非 `fetch` 的文件（§2 可合并）。
- **test/admin.js**（235 行 / 35 断言）— 管理后台 11 端点。可疑：越权只测 `GET /stats`（S1-01）；`/users/:id/revoke-sessions` 零覆盖；请求量 58/60 贴限流阈值（S2-01）；`401 || 403` 过宽（S3-02）。非死代码，但当前 `npm test` 里**永远跑不到**（S0-01）。
- **test/split.js**（195 行 / 20 断言）— 前后端分离：静态页 + `/api` 反代 + Cookie 透传。可疑：断言不存在的 `icon.png` 使 `npm test` 断链（S0-01）；不校验就绪（S2-02）；断言 HTML 里的实现细节标识符（S2-08）；头注释端口与实际不符（S3-03）。非死代码。

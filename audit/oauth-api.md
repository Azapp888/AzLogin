# OAuth2 协议 + API 契约 审计报告

审计员: oauth-api-auditor / 任务 t5
审计方式: read 逐行读取（scope 内 4 个文件全部读到末行），对照实现侧只做路由/中间件定位（按任务约定不重复逐行审计他人 scope 的业务逻辑）
结论摘要: **S0 × 3 / S1 × 6 / S2 × 6 / S3 × 8；契约不一致 × 24 条**（openapi.yaml ↔ 实现 18 条 + api-docs.html ↔ openapi.yaml 漂移 6 条；另有 1 条核对通过项见 C3 说明）
核心判断: 授权码链路的「码生成 / 一次性 / 过期 / sha256 存储 / redirect_uri 精确匹配 / secret bcrypt 恒时比较」这几项做得对，但**授权决定的输入（scope）与服务端授权边界完全未校验**，且**客户端管理接口没有归属校验**，攻击者不需要任何前置条件即可拿到任意 scope 的合法 token 或窃取他人 client_secret。协议层缺失 PKCE、refresh、撤销生效性，属于「外表合规、实质可控」的典型 OAuth 实现。

---

## 0 覆盖清单

| 文件 | 实际行数 | 读取方式 | 结论 |
|---|---|---|---|
| routes-json/oauth.js | 432 | read 逐行读完（1-432） | 授权码主链路；3 个 S0 全部落在此文件 |
| routes-json/clients.js | 183 | read 逐行读完（1-183） | 客户端管理；无归属校验（S0） |
| openapi.yaml | 1018 | read 分两段读完（1-520 / 521-1018） | 契约主体；2 条文档端点无实现，多处状态码/鉴权/响应缺失 |
| public/api-docs.html | 277 | read 逐行读完（1-277） | 与 openapi.yaml 双份维护，已发生漂移（6 处） |

支撑证据文件（为判定链路行为而通读/定位，不计入本报告责任范围）：

| 文件 | 实际行数 | 用途 |
|---|---|---|
| models-json/Client.js | 127 | secret 哈希存储、redirect_uri 匹配、缺 owner 字段 |
| models-json/AuthorizationCode.js | 105 | code 一次性/过期/重放处理、JSON 竞态 |
| models-json/OAuthAuthorization.js | 83 | 授权关系记录、`hasAuthorized` 死代码 |
| models-json/db.js | 61 | tmp+rename 原子写，但读-改-写无锁 |
| utils/jwt.js | 78 | OAuth JWT 签发/校验、`buildOAuthTokenResponse` |
| utils/crypto.js | 58 | bcrypt(12) 哈希与比较 |
| middleware/auth-json.js | 30 | Cookie 会话鉴权 |
| middleware/security.js | 77 | 限流器（60/10/5/3 每分钟） |
| server-json.js | 130 | 路由挂载点、helmet(CSP 关闭)、双重限流 |
| server-sqlite.js / server-frontend.js / server.js | 34 / 45 / 46 | 其他入口的路由挂载与静态服务（契约比对用） |
| routes-json/auth.js | 792（读 1-135、640-792） | `/oauth/login`、`/refresh`、`/check`、cookie 选项 |
| routes/auth.js、routes-sqlite/auth.js | 587 / 504（仅路由清单 grep） | 三实现端点差异比对 |

---

## 1 发现（按 S0 阻断 / S1 高 / S2 中 / S3 低 排序）

### [S0-01] 授权端点不校验 scope 白名单，任意 scope 直接写入授权码与 access_token

- 位置: routes-json/oauth.js:104-111（POST 取参未校验）、routes-json/oauth.js:128-135（直接落库）、routes-json/oauth.js:407-415（表单回传未过滤的 scope）
- 问题: GET `/authorize` 会把「客户端未授权」的 scope 标红为「✗ 未授权」（oauth.js:81、369-372），但渲染时 hidden input 提交的是**未过滤的 `requestedScopes`**；POST `/authorize` 对 `scope` 只做 `body('scope').optional()`（oauth.js:94），随后原样 `AuthorizationCode.create({ scope: scope || 'read' })`。服务端从未用 `client.allowed_scopes` 过滤提交值。
- 影响: 任何第三方应用（或直接构造表单的任何人）只要让用户点一次「授权」，即可获得 `read_email read_phone admin` 等全部 scope。`/api/oauth/userinfo` 完全信任 token 内 `payload.scope`（oauth.js:261-278），`admin` scope 会返回 `status`、`created_at`。用户同意页显示的「✗ 未授权」是**纯装饰**，不构成任何安全边界。这也是「用户看到 A，实际授予 B」的欺骗性授权，等同绕过同意。
- 建议: POST 内以 `client.allowed_scopes` 与请求 scope 求交集，交集为空则 `invalid_scope`；渲染 hidden input 改用交集；`/userinfo` 对高危 scope（`admin`）单独设审批或直接移除。
- 证据:

```
104:        const { client_id, redirect_uri, scope, state, approved } = req.body;
105:        const client = Client.findByClientId(client_id);
106:        if (!client) {
107:            return res.status(404).json({ success: false, message: '应用不存在' });
108:        }
109:        if (!Client.validateRedirectUri(client, redirect_uri)) {
110:            return res.status(400).json({ success: false, message: '重定向地址未授权' });
111:        }
```

```
128:        const codeRecord = AuthorizationCode.create({
129:            clientId: client_id,
130:            userId: req.userId,
131:            redirectUri: redirect_uri,
132:            scope: scope || 'read',
133:            state,
134:            remember: req.body.remember === 'true'
135:        });
```

```
412:    <form method="POST" action="/api/oauth/authorize">
413:        <input type="hidden" name="client_id" value="${escapeHtml(client.client_id)}">
414:        <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
415:        <input type="hidden" name="scope" value="${escapeHtml(requestedScopes.join(' '))}">
```

---

### [S0-02] OAuth 客户端无归属校验：任意登录用户可重置他人应用的 client_secret 并拿到明文

- 位置: routes-json/clients.js:92-121（regenerate）、routes-json/clients.js:127-152（revoke）、routes-json/clients.js:158-181（详情）；根因 models-json/Client.js:15-27（创建时不记录 owner）、models-json/Client.js:74-87（`list(userId)` 的 `userId` 参数完全未使用）、models-json/Client.js:102-113（`regenerateSecret(clientId)` 无 userId 校验）
- 问题: 客户端管理接口只校验「已登录」，不校验「这个 client 属于我」。`clientId` 可从 `GET /api/clients` 全量列表获得（`Client.list` 返回所有客户端，不按用户过滤）。于是任一普通注册用户 `POST /api/clients/<别人的clientId>/regenerate` 就能拿到对方应用的新 secret 明文，并可同时用 `/revoke` 把他人的应用直接打死。
- 影响: 任意用户可完全接管平台上任意 OAuth 应用（冒用其 client_id/client_secret 走 token 端点），横向越权；配合 S0-01 可进一步取得该应用所有授权用户的高敏字段。文档（openapi.yaml:677-786）把这一组接口描述为「客户端列表/客户端详情/重新生成」，读起来像「我的应用」，但实现里根本不存在所有者概念。
- 建议: 在 Client 记录中加 `owner_user_id`，`list/create/regenerate/revoke/findByClientId` 全部按 `req.userId` 收窄；regenerate/revoke 不匹配则返回 404（不要 403，避免枚举）。管理员例外走 admin 路由。
- 证据:

```
 92: router.post('/:clientId/regenerate', [
 93:     authMiddleware,
 94:     apiLimiter
 95: ], async (req, res) => {
 96:     try {
 97:         const { clientId } = req.params;
 98:         const result = await Client.regenerateSecret(clientId);
 99:         if (!result) {
100:             return res.status(404).json({ success: false, message: '客户端不存在' });
101:         }
```

```
102:     static async regenerateSecret(clientId) {
103:         const clients = readData('clients');
104:         const index = clients.findIndex(c => c.client_id === clientId);
105:         if (index === -1) return null;
106: 
107:         const newSecret = 'cs_' + crypto.randomBytes(32).toString('hex');
108:         clients[index].client_secret_hash = hashPasswordSync(newSecret);
```

```
 74:     static list(userId) {
 75:         const clients = readData('clients');
 76:         return clients.map(c => ({
```

---

### [S0-03] 授权端点错误页未转义：反射型 XSS 落在认证主域，且全局关闭了 CSP

- 位置: routes-json/oauth.js:55（client_id 回显）、routes-json/oauth.js:58（redirect_uri 回显）、routes-json/oauth.js:358-362（`getErrorPage` 直接字符串插值，未调用同文件已存在的 `escapeHtml`）；放大因素 server-json.js:32-36（`contentSecurityPolicy: false`）
- 问题: `getErrorPage(title, message)` 把 `message` 原样拼进 HTML，而 message 来自 `client_id: ${client_id}` 与 `redirect_uri: ${redirect_uri}` 两个攻击者完全可控的 query 参数。同文件 428-430 行就有正确的 `escapeHtml`，但错误页没用。
- 影响: `GET /api/oauth/authorize?response_type=code&client_id=<script>…</script>&redirect_uri=x` 即得 404 页面执行任意 JS，且无 CSP 兜底。该页面位于**认证域**：脚本可用同源身份 `fetch('/api/oauth/authorize', {method:'POST', body:'...scope=admin...'})`（SameSite=lax 对同源请求照常带 Cookie），在受害者无感知下完成一次带 admin scope 的授权（与 S0-01 组合成完整接管链）；也可直接渲染伪装登录框钓密码。典型 OAuth 钓鱼放大器。
- 建议: `getErrorPage` 内所有插值改走 `escapeHtml`；错误页不回显 `client_id`/`redirect_uri` 原值（只回显 client_id 前 8 位或干脆不回显）；恢复 CSP（至少 `default-src 'none'`）。
- 证据:

```
 53:     const client = Client.findByClientId(client_id);
 54:     if (!client) {
 55:         return res.status(404).send(getErrorPage('应用不存在', `client_id: ${client_id}`));
 56:     }
 57:     if (!Client.validateRedirectUri(client, redirect_uri)) {
 58:         return res.status(400).send(getErrorPage('重定向地址未授权', `redirect_uri: ${redirect_uri}`));
 59:     }
```

```
358: function getErrorPage(title, message) {
359:     return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
360:     <style>body{font-family:Arial,sans-serif;max-width:500px;margin:80px auto;text-align:center;color:#333}
361:     h1{color:#e91429;font-size:24px}p{color:#666;margin-top:16px}</style></head>
362:     <body><h1>${title}</h1><p>${message}</p></body></html>`;
```

---

### [S1-01] 全链路无 PKCE，且存在「免 client_secret」的公开客户端兑换口，授权码泄露即账号接管

- 位置: routes-json/oauth.js:42-153（authorize 无 `code_challenge`/`code_challenge_method`）、routes-json/oauth.js:163-235（token 端点无 `code_verifier`）、routes-json/auth.js:729-755（`GET /api/auth/oauth/login` 仅凭 code/client_id/redirect_uri 消费授权码并直接签发本服务会话 Cookie）
- 问题: 全仓 grep `code_challenge|code_verifier|pkce` 零命中。同时 `/api/auth/oauth/login`（已被 openapi.yaml:438-478 正式文档化）把授权码换成**完整会话**，却完全不要求 client_secret——这是一个事实上的 public client 兑换口，而 public client 的补偿控制（PKCE）并不存在。
- 影响: 授权码只要出现泄露（Referer、代理/CDN 访问日志、浏览器历史、截图、`redirect_uri` 上的第三方统计脚本），持有者即可在 10 分钟窗口内换到 token（带 secret 的端点需要 secret，但 `/api/auth/oauth/login` 不需要），把一次性码变成持久会话。这是 OAuth 2.0 安全 BCP（RFC 9700）明确要求 PKCE 的场景。
- 建议: authorize 接受并强制 `code_challenge`（S256），token 与 `/oauth/login` 校验 `code_verifier`；对 confidential client 亦建议强制；短期内至少给 `/oauth/login` 加一次性的、与本服务会话绑定的短时票据。
- 证据:

```
729: router.get('/oauth/login', async (req, res) => {
730:     try {
731:         const { code, client_id, redirect_uri } = req.query;
...
740:         if (!Client.validateRedirectUri(client, redirect_uri)) {
741:             return res.status(400).json({ success: false, message: '重定向地址未授权' });
742:         }
743: 
744:         // 消费授权码(单次使用/过期/客户端匹配/URI 一致校验)
745:         const result = AuthorizationCode.consume(code, client_id, redirect_uri);
```

```
42: router.get('/authorize', (req, res) => {
43:     const { response_type, client_id, redirect_uri, scope, state } = req.query;
```

---

### [S1-02] `POST /api/oauth/revoke` 是空实现（撤销无效），且撤销授权后已签发 token 仍有效至多 7 天

- 位置: routes-json/oauth.js:291-295（无任何吊销动作）、routes-json/oauth.js:325-350（revoke-app 只删授权记录 + 删会话 Cookie，不动 token）、utils/jwt.js:32-56（JWT 无 jti 黑名单/无状态校验）
- 问题: 撤销端点校验了 `token` 非空后直接 `res.json({ success: true, revoked: true })`，没有解析、没有落黑名单、没有失效任何东西。`revoke-app` 同理：删掉 `oauth_authorizations` 记录只影响「我的应用」列表展示，token 仍可通过签名校验。
- 影响: 用户「撤销授权」后第三方应用照旧能读用户信息（默认 1h，`remember=true` 时 **7 天**）。这是明确的用户可感知安全承诺失效，违反 RFC 7009 语义（撤销后 token 必须失效）。
- 建议: 引入 `jti` 黑名单（内存/JSON 表 + TTL 清理），`verifyOAuthAccessToken` 校验黑名单；`revoke-app` 同时按 `user_id+client_id` 批量拉黑该应用全部 token；或改为不透明随机 token + 服务端存储。
- 证据:

```
291: router.post('/revoke', authMiddleware, (req, res) => {
292:     const { token } = req.body;
293:     if (!token) return res.status(400).json({ success: false, message: '缺少 token' });
294:     res.json({ success: true, revoked: true });
295: });
```

```
 47: function verifyOAuthAccessToken(token) {
 48:     try {
 49:         const payload = jwt.verify(token, JWT_SECRET);
 50:         // 必须是 OAuth token(有 iss 和 aud 字段)
 51:         if (!payload.iss || !payload.aud) return null;
 52:         return payload;
```

---

### [S1-03] 授权码重放处置「清空全部授权码」，可被用来 DoS 所有用户；JSON 读-改-写无锁可一码双花

- 位置: models-json/AuthorizationCode.js:57-62（重放时 `codes.length = 0`）、models-json/AuthorizationCode.js:48-90（consume 整体读-改-写）、models-json/db.js:35-40（原子写但无互斥）
- 问题: 检测到 code 重放时的处置是「清空 authorization_codes 全表」（注释写「该用户所有未使用码」，实际实现是所有人）。同时 `consume` 是「读全表 → 校验 → 写回」的非原子序列：两个并发请求可以都读到 `used=false`，都通过校验，都写出 `used=true`，两次都拿到 token。
- 影响: (a) 任何人只要对一个已用过的 code 再请求一次，就能让全平台所有正在进行的 OAuth 授权流程瞬间失效（可用性攻击，且不需要任何凭证——重放自己的码即可）；(b) 并发下授权码可被消费两次，破坏一次性保证。
- 建议: 重放处置改为「只删该条 + 记录告警 + 可选吊销该 user+client 的 token」，不要清表；consume 改为「先原子占用（写入 used 后再校验）」或对 `authorization_codes` 加进程内互斥/文件锁。
- 证据:

```
 57:         if (record.used) {
 58:             // 检测到重放攻击!立即删除此码及该用户所有未使用码
 59:             codes.length = 0; // 清空所有码,防止进一步滥用
 60:             writeData('authorization_codes', codes);
 61:             return { valid: false, reason: 'code_replayed', userId: record.user_id };
 62:         }
```

```
 85:         // 标记为已用
 86:         record.used = true;
 87:         codes[index] = record;
 88:         writeData('authorization_codes', codes);
 89: 
 90:         return { valid: true, record };
```

---

### [S1-04] 授权端点错误响应构成客户端/白名单枚举与回显泄露

- 位置: routes-json/oauth.js:53-59（404 与 400 区分，并回显原值）、routes-json/oauth.js:175-184（token 端点区分「客户端不存在」与「client_secret 错误」）、routes-json/oauth.js:189-206（`invalid_grant` 逐因区分）
- 问题: 「应用不存在（404）」与「重定向地址未授权（400）」两种响应让攻击者可以逐个试出合法 `client_id`，并可用同一 client_id 二分探测其白名单条目；token 端点对不存在 client 与错误 secret 都返回 401 但文案不同；授权码错误细分为 5 种原因。这三处都对外暴露了服务端校验细节。
- 影响: 提升前置侦察效率，直接喂给 S0-02（枚举出 client_id 即可去 regenerate）与 S0-03（回显内容可注入）。属于「错误响应泄露内部细节」项。
- 建议: 统一为不区分原因的 OAuth 标准错误（`invalid_client` / `invalid_grant`，不带细节文案）；`error_description` 只保留通用描述；详细原因写 `UserLog` 而不返回给调用方。
- 证据:

```
175:         const client = Client.findByClientId(client_id);
176:         if (!client) {
177:             return res.status(401).json({ error: 'invalid_client', error_description: '客户端不存在' });
178:         }
179: 
180:         // 校验 client_secret
181:         const secretValid = await Client.validateSecret(client_id, client_secret);
182:         if (!secretValid) {
183:             return res.status(401).json({ error: 'invalid_client', error_description: 'client_secret 错误' });
184:         }
```

---

### [S1-05] 任意已登录用户可创建携带 `admin` scope 的应用，无任何 scope 审批

- 位置: routes-json/clients.js:31（`allowedScopes` 只校验是数组）、routes-json/oauth.js:22-28（`SCOPE_DESCRIPTIONS` 已声明 `admin` 为「管理你的账户(危险权限)」）、routes-json/oauth.js:275-278（userinfo 按 admin 返回 `status`/`created_at`）
- 问题: `allowedScopes` 接受任意字符串数组，没有白名单（`read/read_email/read_phone/write/admin`）也没有审批流程。管理员与普通用户创建的应用在信任等级上完全一致。
- 影响: 攻击者注册一个账号 → 自建应用并把 `allowedScopes` 设为 `['read','read_email','read_phone','admin']` → 走正常授权页（用户看到的描述文案由 `SCOPE_DESCRIPTIONS` 决定，看起来「正规」）→ 取得受害者邮箱、手机号、状态。等于给每个注册用户发了一把读取全站 PII 的钥匙。
- 建议: `allowedScopes` 建立服务端白名单并默认最小集；`admin`（及 `write`）不允许自助申请，需管理员审批；授权页对高危 scope 加二次确认。
- 证据:

```
 31:     body('allowedScopes').optional().isArray().withMessage('权限列表格式错误')
 32: ], (req, res) => {
...
 40:         const client = Client.create({
 41:             appName,
 42:             description,
 43:             redirectUris,
 44:             allowedScopes: allowedScopes || ['read'],
 45:             logoUrl
 46:         });
```

---

### [S1-06] `remember=true` 直接签发 7 天 JWT，且「自动授权」是死代码

- 位置: routes-json/oauth.js:209-216（`remember` 决定 `expiresIn='7d'`）、routes-json/oauth.js:417-420（勾选框文案「7天内免登录 — 下次自动授权，无需再次确认」）、models-json/OAuthAuthorization.js:77-80（`hasAuthorized` 定义但全仓无调用）
- 问题: 授权页承诺「下次自动授权」，但 `GET /authorize`（oauth.js:42-84）从不查询既有授权关系，`hasAuthorized` 从未被调用——即文案描述的能力不存在。而 `remember` 的唯一真实效果是把 access_token 有效期从 1h 拉到 7d，且没有配套的 refresh/撤销机制（见 S1-02）。
- 影响: 用户以为自己勾选的是「免重复确认」，实际得到的是一个 7 天有效、无法撤销、泄露后危害 168 倍的 bearer token。凭证暴露面被 UI 文案掩盖。
- 建议: 要么实现真正的「已授权则跳过确认页」（用 `hasAuthorized`），要么删掉该勾选框；把 7 天长期 token 换成「短 access_token + 受控 refresh_token」。
- 证据:

```
209:                 // 生成 access_token（7天免登录: remember=true 时有效期7天）
210:         const tokenExpiresIn = result.record.remember ? '7d' : undefined;
211:         const accessToken = generateOAuthAccessToken(
212:             result.record.user_id,
213:             client_id,
214:             result.record.scope,
215:             tokenExpiresIn
216:         );
```

```
417:         <label style="display:flex;align-items:center;gap:8px;margin-bottom:16px;padding:8px 12px;background:#f0f7ff;border-radius:8px;cursor:pointer">
418:             <input type="checkbox" name="remember" value="true" style="width:16px;height:16px;accent-color:#1DB954">
419:             <span style="font-size:13px;color:#333">7天内免登录 — 下次自动授权，无需再次确认</span>
420:         </label>
```

---

### [S2-01] 未登录跳转的 `redirect` 参数未做校验（开放重定向「待验证」，取决于前端）

- 位置: routes-json/oauth.js:70-74
- 问题: 未登录时 `res.redirect(FRONTEND_ORIGIN + '/login?redirect=' + encodeURIComponent(req.originalUrl))`，`req.originalUrl` 为用户可控的完整路径（含 query）。跳转目标本身固定在 `FRONTEND_ORIGIN`（未受污染），风险转移到前端如何使用 `redirect` 参数。
- 影响: 若 `public/login.html` 登录成功后直接 `location.href = redirect` 且不校验同源，则形成「认证域 → 任意站」的开放重定向，可用于钓鱼凭据页。**此为待验证项**：login.html 属 ui-auditor scope，本次未读。
- 建议: 双端都收敛：后端只允许相对路径（正则 `^\/[^\/\\]`），前端再做同源白名单校验。
- 证据:

```
 70:     if (!user) {
 71:         // 跳转前端登录页,登录后通过 redirect 参数回到 OAuth 授权流程
 72:         const oauthUrl = req.originalUrl;
 73:         const loginUrl = FRONTEND_ORIGIN + '/login?redirect=' + encodeURIComponent(oauthUrl);
 74:         return res.redirect(loginUrl);
 75:     }
```

---

### [S2-02] token / authorize 响应缺少 RFC 要求的缓存与鉴权头，错误体混用两套约定

- 位置: routes-json/oauth.js:230（token 响应无 `Cache-Control: no-store`）、routes-json/oauth.js:244-252（401 无 `WWW-Authenticate: Bearer`）、routes-json/oauth.js:168-173（`invalid_request` 无 `error_description`）、routes-json/oauth.js:100-101（authorize 的 400 返回 `{success,message}` 而非 OAuth 错误体）
- 问题: RFC 6749 §5.1 要求 token 响应带 `Cache-Control: no-store` 与 `Pragma: no-cache`；RFC 6750 §3 要求 Bearer 失败带 `WWW-Authenticate`。同时 `/authorize` 的 POST 用 `{success,message}` 风格，`/token` 用 `{error,error_description}` 风格，同一流程两套错误约定。
- 影响: 中间代理/浏览器可能缓存 token 响应；标准 OAuth 客户端库无法按 `WWW-Authenticate` 区分错误类型；客户端需为同一流程写两套错误解析。
- 建议: 加 `no-store`/`Pragma`；401 补 `WWW-Authenticate: Bearer error="invalid_token"`；统一 authorize 的错误体为 OAuth 标准形状。
- 证据:

```
168:         if (grant_type !== 'authorization_code') {
169:             return res.status(400).json({ error: 'unsupported_grant_type' });
170:         }
171:         if (!code || !client_id || !client_secret || !redirect_uri) {
172:             return res.status(400).json({ error: 'invalid_request', error_description: '缺少必填参数' });
173:         }
```

```
241: router.get('/userinfo', (req, res) => {
242:     try {
243:         const authHeader = req.headers.authorization || req.headers.Authorization;
244:         if (!authHeader || !authHeader.startsWith('Bearer ')) {
245:             return res.status(401).json({ error: 'invalid_token', error_description: '缺少 Bearer Token' });
246:         }
```

---

### [S2-03] scope 语义与描述不一致：`write` 完全未实现，`read` 已超出「昵称、头像」

- 位置: routes-json/oauth.js:22-28（声明 5 个 scope）、routes-json/oauth.js:262-278（只实现读，且 `read` 也返回 `id`/`account`）、全仓无任何 `write` 消费点
- 问题: `SCOPE_DESCRIPTIONS.read` 为「读取你的公开信息(昵称、头像)」，实际 `userInfo` 无条件包含 `id`、`account`（登录标识）；`write`（修改账户信息）与 `admin`（管理账户）没有任何写接口读取 scope 做授权判断——`admin` 退化成「多读两个字段」，`write` 是纯死 scope。
- 影响: 授权模型名不副实：用户以为拒绝 `write` 就阻止了写操作，实际上服务端根本没有基于 scope 的写授权；任何持有 token 的调用方能否写，取决于接口自身鉴权（而 `/userinfo` 之外的接口并不接受 OAuth token）。scope 不是一条可信的权限边界。
- 建议: 要么删掉 `write`/`admin` 并明确「本服务只读」，要么补上 scope 中间件在写接口上强制校验；`read` 的描述改为准确的字段清单。
- 证据:

```
 22: const SCOPE_DESCRIPTIONS = {
 23:     read: '读取你的公开信息(昵称、头像)',
 24:     read_email: '读取你的邮箱地址',
 25:     read_phone: '读取你的手机号',
 26:     write: '修改你的账户信息',
 27:     admin: '管理你的账户(危险权限)'
 28: };
```

```
262:         const userInfo = {
263:             id: user.id,
264:             account: user.account,
265:             nickname: user.nickname,
266:             avatar_url: user.avatar_url
267:         };
```

---

### [S2-04] 限流器被双重挂载，实际阈值是文档宣称的一半

- 位置: server-json.js:64（全局 `app.use('/api/', apiLimiter)`）与 routes-json/oauth.js:91（POST /authorize）、routes-json/clients.js:16/94/129、routes-json/admin.js:14 各自再挂同一个 `apiLimiter` 实例
- 问题: 同一个 limiter 实例（同一 MemoryStore、同一 key）在同一次请求里被调用两次，计数 +2。文档（openapi.yaml:22-23、api-docs.html:269）宣称「通用 API 60 次/分钟/IP」。
- 影响: `/api/oauth/authorize`(POST)、`/api/clients/*`、`/api/admin/*` 实际只有 30 次/分钟。对 OAuth 授权这类低频交互影响有限，但契约不实、且管理员批量操作会先撞墙。
- 建议: 只保留全局挂载，删除路由级 `apiLimiter`（或反之），并为不同接口用不同实例。
- 证据:

```
 63: // 全局速率限制
 64: app.use('/api/', apiLimiter);
```

```
 89: router.post('/authorize', [
 90:     authMiddleware,
 91:     apiLimiter,
 92:     body('client_id').notEmpty(),
```

---

### [S2-05] 客户端被吊销后，已签发的 token 仍然可用

- 位置: models-json/Client.js:39-42（`findByClientId` 只匹配 `status==='active'`）、models-json/Client.js:89-97（revoke 只改状态）、utils/jwt.js:47-56（token 校验完全不查 client 状态）
- 问题: 吊销客户端只影响「后续 secret 校验」与「新授权页」（`findByClientId` 返回 null），对已签发 JWT 没有任何影响；`/userinfo` 也不校验 `payload.aud` 对应客户端是否仍 active。
- 影响: 「吊销」给人已切断的错觉，实际该应用的存量 token 继续可读用户信息直到自然过期（最长 7 天，见 S1-06）。
- 建议: `/userinfo` 校验 `aud` 对应客户端为 active；或维护 `revoked_client` 集合 + token 版本号，吊销时递增。
- 证据:

```
 39:     static findByClientId(clientId) {
 40:         const clients = readData('clients');
 41:         return clients.find(c => c.client_id === clientId && c.status === 'active') || null;
 42:     }
```

```
 89:     static revoke(clientId) {
 90:         const clients = readData('clients');
 91:         const index = clients.findIndex(c => c.client_id === clientId);
 92:         if (index === -1) return false;
 93:         clients[index].status = 'revoked';
```

---

### [S2-06] `verifyOAuthAccessToken` 的「OAuth token」判定过弱（只看 iss/aud 存在）

- 位置: utils/jwt.js:47-56
- 问题: 只要 JWT 里 `iss` 与 `aud` 是任意 truthy 值就当作合法 OAuth access_token，不校验 `iss === OAUTH_ISSUER`、不校验 `aud` 是否为本服务已知客户端、不校验 `typ`/自定义令牌类型标记。`generateAccessToken`/`generateRefreshToken`（同文件 11-17）虽然当前无调用点，但一旦被启用并带 iss/aud，其 token 会被 `/userinfo` 直接接受（令牌类型混淆）。
- 影响: 目前处于「潜在」级别（现行代码只有 OAuth token 用 JWT），但这是把签名校验当成权限校验的典型写法，后续任何新增 JWT 都会自动获得 OAuth 权限。
- 建议: 校验 `iss === OAUTH_ISSUER`、`aud` 在客户端表内、加入 `typ: 'oauth_access'` 并在验签时比对。
- 证据:

```
 47: function verifyOAuthAccessToken(token) {
 48:     try {
 49:         const payload = jwt.verify(token, JWT_SECRET);
 50:         // 必须是 OAuth token(有 iss 和 aud 字段)
 51:         if (!payload.iss || !payload.aud) return null;
 52:         return payload;
 53:     } catch (e) {
 54:         return null;
 55:     }
 56: }
```

---

### [S3-01] authorize 的未登录态与登录态返回不同协议（401 JSON vs 302 跳转）

- 位置: routes-json/oauth.js:89-97（POST 先走 `authMiddleware`，未登录直接 401 JSON）
- 问题: GET 未登录 → 302 到登录页（第 70-75 行），POST 未登录 → 401 JSON。浏览器表单 POST 撞上 401 时用户会看到一屏 JSON。
- 影响: 会话在确认页停留期间过期（10 分钟窗口完全可能）时体验断裂；也导致文档无法用一个 `security` 正确描述该端点。
- 建议: POST 未登录时同样 302 到登录页并携带原请求参数（或返回 401 + 前端可识别码）。
- 证据:

```
 89: router.post('/authorize', [
 90:     authMiddleware,
 91:     apiLimiter,
 92:     body('client_id').notEmpty(),
 93:     body('redirect_uri').notEmpty(),
```

---

### [S3-02] `state` 全程透传但从不校验，且表单无 CSRF token

- 位置: routes-json/oauth.js:96（`body('state').optional()`）、routes-json/oauth.js:416（hidden input 回传）、models-json/AuthorizationCode.js:29（落库 `state` 后再无读取点）
- 问题: `state` 被存进授权码记录却从不被服务端使用（`consume` 不比对），也没有独立的 CSRF token 保护 `POST /authorize`。
- 影响: 严格说 `state` 的校验责任在客户端，但 (a) 落库字段是死数据；(b) 若运维把 `COOKIE_SAME_SITE` 设为 `none`（.env.example 里可配），同站 Cookie 就会随跨站 POST 发出，确认页即成为无防护的 CSRF 目标（当前默认 `lax` 挡住了）。
- 建议: 删除库里无用的 `state` 字段；确认页加一次性 CSRF token 并与会话绑定。
- 证据:

```
 94:     body('scope').optional(),
 95:     body('state').optional(),
 96:     body('approved').custom(v => v === true || v === 'true' || v === false || v === 'false').withMessage('approved 必须是 true 或 false')
```

```
 29:             state: data.state || null,
```

---

### [S3-03] token 端点未声明但接受 JSON body；`expires_in` 靠解码反推

- 位置: routes-json/oauth.js:160-166（注释承认「也支持 JSON body」）、utils/jwt.js:61-69（`jwt.decode` 后算差值）
- 问题: RFC 6749 要求 token 端点使用 `application/x-www-form-urlencoded`；实现额外接受 JSON 且无文档。`expires_in` 用 `payload.exp - now` 计算，得数会因签发与响应之间的耗时抖动（通常 3599 而非 3600）。
- 影响: 与文档不符（见 C11）；客户端做 `expires_in` 精确断言（如测试）会偶发失败。
- 建议: 文档补上 JSON 支持或干脆拒绝；`expires_in` 用签发时已知的 TTL 直接返回。
- 证据:

```
160:  * 也支持 JSON body:
161:  * { "grant_type": "authorization_code", "code": "xxx", "redirect_uri": "xxx", "client_id": "xxx", "client_secret": "xxx" }
162:  */
163: router.post('/token', loginLimiter, async (req, res) => {
164:     try {
165:         // express 中间件已自动解析 JSON 和 form-urlencoded 到 req.body
```

---

### [S3-04] 不支持 refresh_token / 其他 grant_type，且文档未声明

- 位置: routes-json/oauth.js:168-170（非 `authorization_code` 一律拒绝）、utils/jwt.js:61-69（响应无 `refresh_token`）
- 问题: OAuth 的刷新通道完全缺失，`expires_in` 到期只能重新走授权。`remember` 用「拉长有效期」替代「刷新」，是把 refresh 问题用更危险的方式绕过去。
- 影响: 第三方只能选择「频繁打扰用户」或「勾选 7 天长期 token」；文档对此沉默，接入方会以为是标准 refresh 可用。
- 建议: 实现 `grant_type=refresh_token` + 轮换；或文档明确写「无 refresh，token 到期需重新授权」。
- 证据:

```
168:         if (grant_type !== 'authorization_code') {
169:             return res.status(400).json({ error: 'unsupported_grant_type' });
170:         }
```

```
 61: function buildOAuthTokenResponse(accessToken) {
 62:     const payload = jwt.decode(accessToken);
 63:     return {
 64:         access_token: accessToken,
 65:         token_type: 'Bearer',
 66:         expires_in: payload.exp - Math.floor(Date.now() / 1000),
 67:         scope: payload.scope || 'read'
 68:     };
```

---

### [S3-05] `redirect_uri` 校验：精确匹配正确，但 `/*` 通配可自助申请，且首行判断冗余

- 位置: models-json/Client.js:57-72
- 问题: 精确匹配（`allowedUris.includes`）与 79-83 行「授权码内 redirect_uri 必须与创建时完全一致」两处都是对的，不存在主机级开放重定向。但 `/*` 通配规则（66-69 行）由任意用户在自己创建的客户端上任填，`https://x.com/*` 等于放开该域任意路径；另第 61 行的 `includes` 与 64 行 `uri === redirectUri` 完全重复。
- 影响: 主机边界未被突破（风险有限），但把「回调路径」这个本可用于收窄的范围交给不可信方设置；配合 S1-05 的任意应用创建能力，可构造更「自然」的钓鱼回调路径。
- 建议: 通配需管理员审批或直接取消；删除第 61 行冗余判断。
- 证据:

```
 57:     static validateRedirectUri(client, redirectUri) {
 58:         if (!client || !redirectUri) return false;
 59:         const allowedUris = client.redirect_uris || [];
 60:         // 精确匹配
 61:         if (allowedUris.includes(redirectUri)) return true;
 62:         // 允许本地开发时的 http 协议
 63:         return allowedUris.some(uri => {
 64:             if (uri === redirectUri) return true;
 65:             // 支持末尾通配符(如 https://app.example.com/callback/*)
 66:             if (uri.endsWith('/*')) {
 67:                 const prefix = uri.slice(0, -2);
 68:                 return redirectUri.startsWith(prefix + '/') || redirectUri === prefix;
```

---

### [S3-06] userinfo 不校验 `aud` 与调用方、缺 404 文档、`sub` 解析未防异常

- 位置: routes-json/oauth.js:241-258
- 问题: token 有效即放行，不要求调用方证明自己是 `aud` 指定的客户端（bearer 语义下可接受，但与「按客户端隔离数据」的期望不符）；`User.findById(parseInt(payload.sub, 10))` 若 `sub` 非数字则 `parseInt` 得 `NaN`（最终 404，不算漏洞但错误码混淆）；`user_not_found`(404) 未在 openapi 中记录。
- 影响: token 泄露即可被任意第三方使用（无法通过 `aud` 绑定发现盗用）；契约缺状态码。
- 建议: 记录并在文档补 404；对 `sub` 做整数校验，非法直接 `invalid_token`。
- 证据:

```
251:         if (!payload) {
252:             return res.status(401).json({ error: 'invalid_token', error_description: 'access_token 无效或已过期' });
253:         }
254: 
255:         const user = User.findById(parseInt(payload.sub, 10));
256:         if (!user) {
257:             return res.status(404).json({ error: 'user_not_found' });
258:         }
```

---

### [S3-07] 客户端详情接口回显白名单，`escapeHtml` 与错误页转义策略不一致

- 位置: routes-json/clients.js:165-176（返回完整 `redirect_uris`）、routes-json/oauth.js:358-362 vs 428-430（同一文件两套转义策略）
- 问题: `GET /api/clients/:clientId`（无归属校验，任意登录用户可查任意客户端）返回完整回调白名单，等于把「可用哪种 redirect_uri 骗过校验」直接告诉攻击者；`escapeHtml` 已实现却只用在确认页。
- 影响: 为 S0-02 / S1-04 提供精确弹药；转义策略不统一意味着审查容易漏点。
- 建议: 非所有者仅返回展示必需字段；所有 HTML 拼接统一走 `escapeHtml`（或改用模板引擎自动转义）。
- 证据:

```
165:         res.json({
166:             success: true,
167:             data: {
168:                 client_id: client.client_id,
169:                 app_name: client.app_name,
170:                 description: client.description,
171:                 logo_url: client.logo_url,
172:                 redirect_uris: client.redirect_uris,
173:                 allowed_scopes: client.allowed_scopes,
174:                 status: client.status
175:             }
176:         });
```

---

### [S3-08] 「A 站读 B 站用户」结论：直接路径不存在，间接路径成立

- 位置: routes-json/oauth.js:255-278（`sub` 来自 token 本身）、routes-json/oauth.js:241（无客户端身份校验）、routes-json/clients.js:92-121（S0-02）
- 问题与结论: 跨客户端**直接**读用户数据的路径不存在——`/userinfo` 的用户主体取自 token 内 `sub`，客户端 A 的 token 只能读 A 的授权用户；`aud` 虽未校验，但没有「按 aud 查库」的逻辑，因此无法用 A 的 token 查询 B 的用户。真正的越权发生在**客户端管理面**：任意用户可重置他人 client_secret（S0-02），拿到 secret 后即可冒充该客户端走 `/token` 兑换，读取「已授权该客户端」的全部用户数据；配合 S0-01 还能拿到 `read_email/read_phone/admin` 级别字段。所以结论是「协议面隔离基本成立，管理面隔离完全缺失，后者可反噬前者」。
- 建议: 见 S0-01、S0-02。
- 证据:

```
255:         const user = User.findById(parseInt(payload.sub, 10));
256:         if (!user) {
257:             return res.status(404).json({ error: 'user_not_found' });
258:         }
259: 
260:         // 根据 scope 返回不同级别的信息
261:         const scopes = (payload.scope || 'read').split(' ');
```

---

## 2 过度设计（ponytail 标签，一行一条）

- `delete` — models-json/OAuthAuthorization.js:77-80 `hasAuthorized`：全仓零调用，删 4 行实现 + 不必要的心智负担；若按 S1-06 实现「自动授权」则改成调用点，二选一。
- `delete` — routes-json/oauth.js:26-27 `write`/`admin` scope 描述：无任何实现，删 2 行；等真有写接口再加。
- `delete` — models-json/AuthorizationCode.js:29 `state` 字段：落库后无人读取，删 1 行字段 + create 入参；state 的 CSRF 责任本就该在客户端/独立 token。
- `delete` — models-json/Client.js:74 `static list(userId)` 的 `userId` 形参：函数体未使用，删参数 1 处 + 调用点调整；这个问题本身就是 S0-02 的症状（以为已按用户过滤）。
- `shrink` — models-json/Client.js:61 首行 `if (allowedUris.includes(redirectUri)) return true;`：与 64 行 `uri === redirectUri` 重复，删 2 行。
- `stdlib` — routes-json/oauth.js:358-430 `getErrorPage`/`renderConsentPage`/手写 `escapeHtml`：Express 生态已有模板引擎/`res.render`，HTML 拼串是 XSS 的直接成因（S0-03），换模板自动转义，可删约 70 行内联 HTML+CSS。
- `shrink` — routes-json/oauth.js:30-36 与 routes-json/auth.js:60-66 的 `getClientInfo` 两份实现：抽到 middleware/utils 一份，删约 7 行重复。
- `shrink` — models-json/OAuthAuthorization.js:55-58 `listByUserId` 里每条记录再 `Client.findByClientId`（每次全量读 clients.json）：O(n)×文件 IO，改为一次性建 map，删 4 行且性能线性化。
- `shrink` — routes-json/oauth.js:175-181：`findByClientId` 被调两次（一次直接、一次经 `validateSecret` 内部），把 client 对象传下去，删 3 行并少读一次文件。
- `delete` — 文档双份维护：public/api-docs.html:146-183 的手写端点表（38 行）与 openapi.yaml 的 paths 重复，改为由 openapi.yaml 渲染（Swagger UI/Redoc），可删约 90 行 HTML 并根除 C1-C17 那类漂移。
- `yagni` — routes-json/oauth.js:341-348 revoke-app 里的 cookie 清理：`Session.deleteByUserId` 已把所有会话删掉，`clearCookie` 只是体验优化且此处并未真正登出第三方站点；若保留至少抽公共函数，删约 8 行重复 cookie 选项。

---

## 3 契约不一致（openapi.yaml ↔ 实际路由 ↔ api-docs.html）共 24 条

计数口径：C1-C19 是逐条核对项，其中 **C3 为「JSON 后端无文档遗漏」的通过项，不计入不一致**，故 openapi ↔ 实现的不一致为 18 条；D1-D6 为 `api-docs.html` 与 `openapi.yaml` 的双份维护漂移 6 条。18 + 6 = **24 条**。两轴比较对象不同，不做去重。

判据：实际路由来自 server-json.js:76-89 的挂载（`/api/auth`、`/api/oauth`、`/api/clients`、`/api/admin`、`/api/health`）与各 router 的 `router.<method>` 定义；三套后端挂载点分别见 server-json.js、server.js、server-sqlite.js。

### 3.1 文档有、实现无（2 条）

| # | 端点 | 文档位置 | 实现现状 | 级别 |
|---|---|---|---|---|
| C1 | `GET /api`（API 目录） | openapi.yaml:62-83 | server-json.js 无该路由，全局 404 兜底（server-json.js:97-99） | S2 |
| C2 | `GET /api/openapi.yaml` | openapi.yaml:84-95；api-docs.html:112、125 两处链接 | 无路由、无 `express.static`（server-json.js 全文无静态挂载）；前端 server-frontend.js:27-39 把 `/api/*` 代理到 8001 → 直接 404。**这是「文档自身不可获取」的闭环矛盾**，而文档还宣称「可导入 Postman/Apifox」(api-docs.html:128) | S1 |

### 3.2 实现有、文档无

| # | 端点 | 说明 | 级别 |
|---|---|---|---|
| C3 | JSON 后端：无遗漏（**核对通过，不计入不一致**） | `/api/auth`(13 个)、`/api/oauth`(7 个)、`/api/clients`(5 个)、`/api/admin`(11 个) 全部在 openapi.yaml 中 | — |
| C4 | 跨后端差异未被文档区分 | routes/auth.js(MySQL) 缺 `/captcha`、`/avatar`、`/oauth/login`；routes-sqlite/auth.js 缺 `/captcha`、`/avatar`、`/password`、`/oauth/login`；server.js 与 server-sqlite.js 均不挂载 `/api/oauth`、`/api/clients`、`/api/admin`。而 openapi.yaml 把 servers 描述为单一服务 | S2 |

### 3.3 鉴权 / 参数 / 状态码不符

| # | 端点 | 文档 | 实现 | 级别 |
|---|---|---|---|---|
| C5 | `GET /api/auth/check` | 未声明 `security`（openapi.yaml:291-310）；api-docs.html:156 标注「公开」 | routes-json/auth.js:709 `authMiddleware` 强制 Cookie，未登录 401 | S2 |
| C6 | `POST /api/oauth/authorize` | 仅 302/400（openapi.yaml:532-536） | 另有 **401**（authMiddleware，oauth.js:90）与 500（oauth.js:149-152） | S3 |
| C7 | `GET /api/oauth/authorize` | 仅 200/302/400（openapi.yaml:505-511） | 另有 **404**（client 不存在，oauth.js:55） | S3 |
| C8 | `GET /api/oauth/userinfo` | 仅 200/401（openapi.yaml:596-611） | 另有 **404** `user_not_found`（oauth.js:257）、500 | S3 |
| C9 | `POST /api/oauth/token` | 仅 200/400/401（openapi.yaml:555-583） | 另有 **429**（loginLimiter，oauth.js:163）、500（oauth.js:233） | S3 |
| C10 | `POST /api/oauth/token` | requestBody 仅 `application/x-www-form-urlencoded`（openapi.yaml:545） | 同时接受 `application/json`（oauth.js:160-166 注释与实现） | S3 |
| C11 | `POST /api/clients` | 响应 data 只列 `client_id/client_secret/app_name/redirect_uris`（openapi.yaml:714-720） | 实际多返回 `allowed_scopes`（clients.js:65） | S3 |

### 3.4 语义不符（文档承诺 vs 实际行为）

| # | 端点/字段 | 文档 | 实现 | 级别 |
|---|---|---|---|---|
| C12 | `POST /api/oauth/revoke` | 「撤销 access_token」「撤销成功」（openapi.yaml:612-629） | 空操作，什么也不撤销（oauth.js:291-295） | S1 |
| C13 | `remember` 参数 | 「true 时 access_token 有效期 7 天」（openapi.yaml:531） | 确实 7 天，但同时**越过** `OAUTH_ACCESS_TOKEN_EXPIRES_IN` 默认 1h（oauth.js:210）；文档未提示这会禁用配置项 | S2 |
| C14 | `POST /api/auth/refresh` | 「使用 refresh_token Cookie 换取新的 session_token(轮换机制)」（openapi.yaml:275） | session_token 轮换，**refresh_token 原样复用不轮换**（routes-json/auth.js:685、694） | S2 |
| C15 | 速率限制 | 「通用 60 次/分钟」（openapi.yaml:22；api-docs.html:269） | 双重挂载 → 相关路由实际 30 次/分钟（见 S2-04） | S2 |
| C16 | 错误响应统一格式 | 「错误响应统一为 `{success:false,message}`」（openapi.yaml:24） | `/api/oauth/token`、`/api/oauth/userinfo` 返回 `{error,error_description}`（oauth.js:169-206、245-252），两套并存 | S2 |
| C17 | 413 未声明 | 文档无 413 | 全局错误处理会返回 413（server-json.js:104-106） | S3 |

### 3.5 servers / 地址 / 示例真实性

| # | 项 | 现状 | 级别 |
|---|---|---|---|
| C18 | servers 与实际入口不一致 | openapi.yaml:28-32 只列 `https://loginservice.azayu.top` 与 `http://localhost:8001`（对应 server-json.js）。server.js 与 server-sqlite.js 默认端口 3000、server-frontend.js 3001 均未列出；且文档把生产 API 域写成 `loginservice.azayu.top`，而 api-docs.html:122 也用同一域名，属于真实生产域名硬编码进公开文档（非占位符 `example.com`） | S3 |
| C19 | 示例含真实/弱凭据风格信息 | `testuser` / `Pass1234`（openapi.yaml:131-135、186；api-docs.html:213）作为可直接照抄的账号密码示例；`13800138000`、`test@example.com` 为占位符（可接受），但 `azayu.top` 系列真实域名 + `.env` 中 `ADMIN_ACCOUNTS=1325109145@qq.com` 同类 QQ 邮箱风格，使「示例」与真实运营信息边界模糊。**未发现任何真实可登录账号或密钥被写入 openapi.yaml / api-docs.html**（密钥只出现在 .env，且 .gitignore 已忽略） | S3 |

### 3.6 双份维护漂移（api-docs.html 少了什么）

`public/api-docs.html` 的端点总览表（146-183 行）与 `openapi.yaml` 的 paths 已发生 **6 处漂移**，全部是「openapi 有、api-docs 无」：

| # | 缺失端点 | openapi 位置 |
|---|---|---|
| D1 | `GET /api/health` | openapi.yaml:45-61 |
| D2 | `GET /api` | openapi.yaml:62-83 |
| D3 | `GET /api/openapi.yaml` | openapi.yaml:84-95 |
| D4 | `POST /api/oauth/authorize`（确认授权，最关键的一步） | openapi.yaml:512-536 |
| D5 | `POST /api/oauth/revoke` | openapi.yaml:612-629 |
| D6 | `POST /api/admin/users/:id/revoke-sessions` | openapi.yaml:925-938 |

反向差异：api-docs.html:156 把 `GET /api/auth/check` 标为「公开」，而实现要求 Cookie；api-docs.html:163 只描述 `GET /api/oauth/authorize`，读者会以为授权码由 GET 直接返回（实际必须再 POST 确认页才发码）——这会让接入方写出一个永远拿不到 code 的实现。结论：**同一份契约两处手写维护，已经漂移，且漂移方向正好落在流程必经步骤上**；应保留 openapi.yaml 为唯一真源，api-docs.html 改为从它生成（见第 2 节最后一条）。

---

## 4 逐文件备注

- **routes-json/oauth.js（432 行）**：OAuth2 全部 7 个端点。verdict：码管理扎实（32B 随机 + sha256 存库 + 10 分钟 TTL + 一次性 + 客户端/URI 三重匹配），但**授权决策的输入全部未校验**（scope 白名单、CSRF、PKCE 三缺），撤销空实现，错误页不转义。S0-01/S0-03/S1-02/S1-06 在此文件。
- **routes-json/clients.js（183 行）**：5 个客户端管理端点。verdict：参数校验（appName 长度、redirectUris 数组、URL 协议）合格，secret 只回显一次的设计正确；**完全缺失资源归属校验**，是本次最容易被直接利用的 S0（S0-02）。`Client` 模型连 owner 字段都没有，不是漏写一行校验而是模型缺项。
- **openapi.yaml（1018 行）**：契约主体，结构规范（tags/securitySchemes/User/Error 齐全），OAuth2 段落写得比实现更完整（`remember`、`revoke` 都给了承诺）。verdict：**2 个端点无实现**（`/api`、`/api/openapi.yaml`），**多个 200 响应无 schema**（clients/admin 段大面积留空，无法据以生成客户端），状态码普遍少列 401/404/429/500/413。契约的「精确度」集中在 Auth 段，OAuth2/Clients/Admin 段明显是「先写文档、实现另说」。
- **public/api-docs.html（277 行）**：面向第三方的静态文档页，含端点总览表 + 4 段 cURL/JS 示例。verdict：示例本身可跑通（OAuth 四步写的顺序正确），但端点表已与 openapi.yaml 漂移 6 处、`/api/openapi.yaml` 链接必然 404；另有「密码错误 5 次锁 15 分钟」与实现一致（models-json/User.js:5）这类正确项。整体属于**双份维护的必然折旧**，应替换为 openapi.yaml 的渲染视图。

# Azapp统一用户中心 - 部署说明

## 一、系统架构概述

本系统采用**共享Cookie + 统一认证服务**的方式实现跨站登录态共享，主要特点：

- **存储可选**：JSON 文件（生产主入口 `server-json.js`，全功能）、MySQL（`server.js`，仅 `/api/auth`）、SQLite（`server-sqlite.js`，仅 `/api/auth`，需 `better-sqlite3`）
- **统一认证服务**：独立的认证服务处理所有登录、注册、会话管理
- **跨子域Cookie**：同一父域下通过 `COOKIE_DOMAIN` 共享会话（见第三节）
- **邮箱验证码登录**：支持邮箱验证码一键注册/登录

四个入口共用 `middleware/app-core.js` 的装配（安全头 / CORS / 静态页 / 错误处理 / 监听 / 代理），
SQL 页面型入口另由 `middleware/sql-entry.js` 统一装配，因此三个存储入口的安全头与限流不会互相漂移。

## 二、数据库表结构

`database_schema.sql` 是 MySQL 建表语句（JSON 版不需要）；SQLite 的表结构由 `config/database-sqlite.js` 启动时自动创建。

### 核心表说明

1. **users** - 用户主表（全局唯一）
   - 存账号、密码哈希、昵称、头像、`role`（管理员唯一判定依据）、`status`、失败次数/锁定时间
   - 账号、邮箱、手机号均有唯一索引

2. **sessions** - 会话表
   - `session_token` + `refresh_token` 双令牌；`expires_at`（会话）与 `refresh_expires_at`（refresh 绝对上限）
   - 记录设备、IP、站点

3. **user_logs** - 操作日志表（审计）

4. **email_verifications** - 邮箱验证码临时表
   - 只存 SHA-256 哈希、尝试次数与过期时间（失败上限 5 次，成功即删，60 秒重发间隔）

5. **site_config** - 站点配置表

## 三、跨站登录态实现方案

### 方案核心：父域名Cookie共享

#### 前提条件
- 两个站点必须使用**相同的父域名**，例如：
  - Azapp主站：`azapp.example.com`
  - AzKpop附属站：`azkpop.example.com`
  - 统一认证服务：`auth.example.com`

#### 实现原理
1. 后端 `Set-Cookie` 的 `domain` 取自 `COOKIE_DOMAIN`（设了父域就共享，留空则 host-only）
2. 所有子域名都可以访问该Cookie
3. 两个站点都向统一认证服务验证会话

> **注意**：前端静态服务把 `/api` 反代到后端时使用 `cookieDomainRewrite: {'*': ''}`
> （`middleware/app-core.js` 的 `apiProxy`），即经 3001 代理的响应 Cookie 会被改写为 host-only。
> 需要跨子域共享时，请让浏览器**直连后端域名**（或在代理层自行去掉该改写），
> 否则即使配了 `COOKIE_DOMAIN` 也只对当前主机生效。这是已知的既有行为，不是本轮改造引入的。

### Cookie配置说明

在`.env`文件中配置（三个存储入口同一套实现，见 `utils/auth-common.js`）：

```env
# Cookie父域名（跨子域共享时必填，留空=host-only）
COOKIE_DOMAIN=.your-domain.com

# 生产环境（HTTPS）必须设置为true
COOKIE_SECURE=true

# SameSite策略：lax（默认，推荐）或none（必须配合 Secure + HTTPS）
COOKIE_SAME_SITE=lax
```

Cookie 为 `HttpOnly` + `Path=/`，由后端下发 `session_token`（7 天）与 `refresh_token`（30 天）。

### 各站点集成方式

#### 1. 统一认证服务部署
- 独立部署在 `auth.your-domain.com`
- 处理所有认证相关请求
- 登录页面访问：`/login`

#### 2. Azapp主站集成
- 前端页面直接调用认证服务API
- 请求时携带`X-Site: azapp`请求头标识站点（写入审计日志的 site 字段，可选）
- 通过Cookie自动传递会话令牌

#### 3. AzKpop附属站集成
- 与主站完全相同的集成方式
- 请求时携带`X-Site: azkpop`请求头
- 共享同一套Cookie，实现一处登录全平台通行

### 数据同步机制

- **实时同步**：三个入口读写同一份存储时，用户修改昵称/头像立即生效
- **无需额外同步**：不存在数据不一致问题

## 四、邮件SMTP配置

### QQ邮箱配置教程

1. **登录QQ邮箱**
   - 访问 https://mail.qq.com

2. **开启SMTP服务**
   - 进入「设置」→「账户」
   - 找到「POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV服务」
   - 开启「POP3/SMTP服务」和「IMAP/SMTP服务」

3. **获取授权码**
   - 开启SMTP服务后，点击「生成授权码」
   - 按照提示发送短信验证
   - 复制获取到的授权码（16位字符）

4. **配置环境变量**
   ```env
   SMTP_USER=your_qq_number@qq.com
   SMTP_PASS=your_authorization_code
   ```

### 163邮箱配置教程

1. **登录163邮箱**
   - 访问 https://mail.163.com

2. **开启SMTP服务**
   - 进入「设置」→「POP3/SMTP/IMAP」
   - 开启「POP3/SMTP服务」和「IMAP/SMTP服务」

3. **获取授权码**
   - 开启服务后，点击「新增授权码」
   - 设置授权密码并记住

4. **配置环境变量**
   ```env
   SMTP_USER=your_email@163.com
   SMTP_PASS=your_authorization_code
   ```

### 邮件模板

系统自带简洁美观的邮件模板：
- 标题：【Azapp 账号验证码】
- 内容包含6位验证码
- 有效期：5分钟
- 按发件邮箱域名自动选择 SMTP 服务器（qq.com → smtp.qq.com，163.com → smtp.163.com），可用 `SMTP_PORT` 覆盖端口（默认 465/SSL）
- 模板里的 logo 读取 `public/icon.png`；该文件因媒体文件不入库而不存在时，邮件只显示文字（已知限制）

## 五、部署步骤

### 1. 环境准备

#### 数据库准备
```bash
# 创建数据库
CREATE DATABASE azapp_auth CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

# 导入表结构
mysql -u root -p azapp_auth < database_schema.sql
```

#### 配置文件
复制`.env.example`为`.env`并修改配置：

```env
# 数据库配置
DB_HOST=localhost
DB_PORT=3306
DB_USER=your_db_user
DB_PASSWORD=your_db_password
DB_NAME=azapp_auth

# JWT 密钥:必须生成,缺失或 <32 字符时服务会拒绝启动(不会回退到任何默认值)
# 生成: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
JWT_SECRET=<64 位十六进制随机串>

# 服务器端口（后端 API 默认 8001,前端静态服务默认 3001）
PORT=8001
FRONTEND_PORT=3001

# 反向代理跳数:经 server-frontend / Nginx 反代时必须为 1,否则所有请求共用代理 IP
# （限流桶会被打穿、审计日志里的客户端 IP 全是代理地址）。只有前置没有反代时才设 false
TRUST_PROXY=1

# Cookie配置（关键！）
COOKIE_DOMAIN=.your-domain.com
COOKIE_SECURE=true
COOKIE_SAME_SITE=lax

# 站点域名配置（CORS 白名单,必须带 scheme）
SITE_AZAPP_DOMAIN=https://azapp.your-domain.com
SITE_AZKPOP_DOMAIN=https://azkpop.your-domain.com
# 或用 CORS_ORIGINS 一次性覆盖（逗号分隔的完整 Origin）
# CORS_ORIGINS=https://azapp.your-domain.com,https://azkpop.your-domain.com

# 邮件SMTP配置
SMTP_USER=your_email@qq.com
SMTP_PASS=your_email_authorization_code
```

### 2. 安装依赖

```bash
npm install
```

### 3. 启动服务

```bash
# 仓库当前实际可用的入口是 JSON 版（默认 DATA_DIR=data/，零外部依赖）:
npm run start:all          # 同时起后端 8001 + 前端 3001
# 或分别启动:
npm run start:backend      # node server-json.js
npm run start:frontend     # node server-frontend.js

# SQLite 版需要手动安装原生依赖后才可启动（缺依赖会给出可执行提示并 exit 1）
npm i better-sqlite3
node server-sqlite.js

# MySQL 版(server.js)只挂了 /api/auth,但同样提供登录页与健康检查;
# admin/oauth/clients 仍只有 JSON 版提供
npm run start:mysql        # node server.js

# 生产环境（推荐使用PM2,注意必须是实际要跑的那个入口）
npm install -g pm2
pm2 start server-json.js --name azapp-auth
pm2 start server-frontend.js --name azapp-web
```

端口约定：`server-json.js` 默认 8001、`server-frontend.js` 默认 3001；
`server.js` 与 `server-sqlite.js` 是页面型入口，默认 3000（同一 `PORT` 变量，不能与 JSON 版同端口同时起）。

### 4. 反向代理配置（Nginx示例）

```nginx
server {
    listen 443 ssl http2;
    server_name auth.your-domain.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:3001;   # 前端静态服务;后端 API 由它反代到 8001
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

## 六、API接口文档

### 基础路径
`https://auth.your-domain.com/api/auth`

### 接口列表

| 方法 | 路径 | 说明 | 需要认证 |
|------|------|------|----------|
| POST | /register | 用户注册 | 否 |
| POST | /login | 用户登录 | 否 |
| POST | /send-code | 发送邮箱验证码 | 否 |
| POST | /login-with-code | 邮箱验证码登录/注册 | 否 |
| POST | /logout | 用户登出 | 是 |
| GET | /profile | 获取用户信息 | 是 |
| PUT | /profile | 更新用户资料 | 是 |
| PUT | /password | 修改密码 | 是 |
| POST | /refresh | 刷新会话 | 否 |
| GET | /check | 检查登录状态 | 否 |

### 请求示例

#### 发送邮箱验证码
```javascript
fetch('https://auth.your-domain.com/api/auth/send-code', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json'
    },
    body: JSON.stringify({
        email: 'user@example.com'
    })
})
```

#### 邮箱验证码登录/注册
```javascript
fetch('https://auth.your-domain.com/api/auth/login-with-code', {
    method: 'POST',
    credentials: 'include',
    headers: {
        'Content-Type': 'application/json',
        'X-Site': 'azapp'
    },
    body: JSON.stringify({
        email: 'user@example.com',
        code: '123456',
        nickname: '新用户昵称' // 新用户必填，老用户不需要
    })
})
```

#### 注册（密码方式）
```javascript
fetch('https://auth.your-domain.com/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: {
        'Content-Type': 'application/json',
        'X-Site': 'azapp'
    },
    body: JSON.stringify({
        account: 'testuser',
        password: '123456',
        nickname: '测试用户',
        email: 'test@example.com'
    })
})
```

#### 登录（密码方式）
```javascript
fetch('https://auth.your-domain.com/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: {
        'Content-Type': 'application/json',
        'X-Site': 'azapp'
    },
    body: JSON.stringify({
        account: 'testuser',
        password: '123456'
    })
})
```

#### 检查登录状态（各站点初始化时调用）
```javascript
fetch('https://auth.your-domain.com/api/auth/check', {
    credentials: 'include'
})
```

## 七、认证实现要点（部署时必须知道的行为）

### 1. 三套存储入口的能力矩阵

| 入口 | 存储 | 能力 | 前置条件 |
|---|---|---|---|
| `server-json.js` | JSON 文件（`DATA_DIR`，默认 `data/`） | 全功能：auth / oauth / clients / admin | 无外部依赖，**生产用它** |
| `server-frontend.js` | — | 静态页 + `/api` 反代到后端 | 后端需先跑起来 |
| `server-sqlite.js` | SQLite | 仅 `/api/auth` + 登录页（与 MySQL 入口同一份处理器） | 必须手动 `npm i better-sqlite3`（只在 `optionalDependencies` 里声明） |
| `server.js` | MySQL | 仅 `/api/auth`，无 oauth / clients / admin | 建库 + 执行 `database_schema.sql` |

`DB_PATH` 未设时 SQLite 落在 `DATA_DIR/azapp_auth.db`，`DATA_DIR` 也未设则落在项目根。

### 2. 管理员初始化

管理员身份**只认** `user.role === 'admin'`（`ADMIN_ACCOUNTS` 账号白名单已移除——账号名来自可自注册的
`/api/auth/register`，按账号名判定等于"谁先注册谁是管理员"）。用邮箱验证码注册后手动提权：

```bash
# JSON 版
node -e "const fs=require('fs');const p='data/users.json';const u=JSON.parse(fs.readFileSync(p));u.find(x=>x.account==='你的账号').role='admin';fs.writeFileSync(p,JSON.stringify(u,null,2))"
```

```sql
-- MySQL 版
UPDATE users SET role = 'admin' WHERE account = '你的账号';
```

同时确认 `OAuth clients` 的 `owner_id` 指向该管理员（JSON 版为 `data/clients.json` 的 `owner_id` 字段）。
缺 `owner_id` 的旧客户端不属于任何人，属主校验会一律返回 404。

### 3. 登录行为

- 账号/邮箱统一按小写存取，注册时 `account` 与 `email` 均查重；邮箱不唯一时验证码登录直接 400 并提示联系管理员。
- `password_hash` 为 `null`（历史纯验证码账号）时，密码登录返回「该账号未设置密码，请使用邮箱验证码登录」，
  不累计失败次数、不锁号。
- 封禁（`status = 0`）**立即**生效：中间件每次回查账号状态，现存会话被删除，`/refresh` 同样拒绝。
- `refresh` 一次性轮换（旧值立即失效），绝对有效期 30 天，不随刷新顺延。

### 4. OAuth 语义（与旧文档的差异）

- `scope` 一律与客户端的 `allowed_scopes` **求交**，请求 `read admin` 而客户端只有 `read` 时，签发的只有 `read`。
- `POST /api/oauth/revoke` 是**真实撤销**：按 `jti` 写入撤销名单到原 token 过期为止，撤销后 `userinfo` 立即 401；
  `revoke-app` 只撤销该应用的授权，不再踢掉全站会话。
- `GET /api/oauth/userinfo` 会校验 `aud` 对应客户端仍存在且有效，客户端被吊销后其 token 立即失效。

### 5. 契约与测试

```bash
curl http://127.0.0.1:8001/api                      # 服务标识(含 version)
curl http://127.0.0.1:8001/api/openapi.yaml         # OpenAPI 契约(200, application/yaml)

npm test                        # 接口回归链(184 通过)
node test/regression.js         # 认证缺陷黑盒回归,13 条,临时 DATA_DIR + 动态端口
node test/verify-jwt.js         # 等纯静态自检(六个 verify-*)
node test/perf/count-loc.js --scope=all --max=5198    # 物理行预算
node test/perf/hotpath-bench.js --mode=assert         # 热路径基准
node test/ui/verify-ui.js --assert                    # UI(需要本机 Edge)
```

`test/functional.js` 的发信路径默认 SKIP，只有显式 `TEST_SEND_MAIL=1` 且配好 SMTP 才发信。
测试会改写受版本控制的 `test/test-data-*` 夹具，跑完用 `git restore -- test/test-data-*` 还原。

## 八、安全建议

1. **密码加密**：已使用bcrypt加密，无需额外处理
2. **HTTPS**：生产环境必须启用HTTPS，并把 `COOKIE_SECURE` 设为 `true`
3. **JWT_SECRET**：使用强随机密钥（≥32 字符，缺失时服务拒绝启动），泄露后需立即轮换（已签发 token 全部失效）
4. **SQL注入防护**：使用参数化查询，已内置
5. **XSS防护**：前端需做好输入输出转义
6. **会话安全**：
   - Cookie设置HttpOnly防止XSS窃取
   - 设置Secure仅在HTTPS下传输
   - SameSite防止CSRF攻击（改 `none` 前先确认跨站需求）
7. **验证码安全**：
   - 6位纯数字验证码，SHA-256 哈希存储
   - 5分钟有效期、5 次尝试上限
   - 同一邮箱60秒内只能发送一次
   - 验证成功或超限后立即删除验证码
8. **数据文件**：JSON 存储的写操作有跨进程文件锁与原子写；不要手工编辑运行中的 `data/*.json`（解析失败的损坏文件会让请求 5xx 而不是被静默清空）

## 九、注意事项

### 域名要求
- 跨站共享登录态需要**相同父域名**（`COOKIE_DOMAIN` + 浏览器直连后端域名，见第三节）
- 例如：可以是`app1.example.com`和`app2.example.com`
- 不能是`example1.com`和`example2.com`（这种情况需要使用OAuth2或CAS方案）

### 测试环境
- 本地开发时，可以修改hosts文件模拟域名：
  ```
  127.0.0.1 auth.local.com
  127.0.0.1 azapp.local.com
  127.0.0.1 azkpop.local.com
  ```
- 设置`COOKIE_DOMAIN=.local.com`
- 设置`COOKIE_SECURE=false`

### 跨域配置
- CORS已配置允许两个站点的域名
- 请求时必须设置`credentials: 'include'`

### 邮箱配置
- 生产环境务必配置有效的SMTP账号
- 建议使用专门的服务邮箱而非个人邮箱
- 注意邮箱服务商的发送频率限制

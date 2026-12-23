# Azapp 统一用户中心（AzLogin）

为 **Azapp** 与 **AzKpop** 双站点提供「一号通行」的统一认证系统：统一注册、统一登录、跨站会话共享，并对外提供标准的 OAuth 2.0 授权码接口。

当前版本 **1.3.0**（存储层收敛与热路径提速，详见 [RELEASE_NOTES_v1.3.0.md](RELEASE_NOTES_v1.3.0.md)）。

## ✨ 功能特性

- **统一账号** — 一次注册，Azapp / AzKpop 双站通用
- **统一登录 + 跨站会话共享（SSO）** — 登录一次即可在各站点间带着会话跳转
- **OAuth 2.0 授权码模式** — `authorize` / `token` / `userinfo` 三个标准端点，第三方站用 `client_id` + `client_secret` 接入；scope 按应用白名单求交，`POST /api/oauth/revoke` 真实撤销（`jti` 落库）
- **会话令牌** — 会话 token + 不透明 refresh token；refresh 一次性轮换，绝对有效期 30 天（不随刷新顺延）
- **邮箱验证码** — 基于 SMTP 的注册 / 登录（验证码哈希存储、5 次上限、成功即删、60 秒重发间隔）
- **用户资料与头像** — 昵称、头像上传（按 magic bytes 校验图片类型）
- **管理端** — 账号管理、OAuth 客户端（应用）管理、会话查看；管理员身份由 `user.role === 'admin'` 决定
- **响应式前端** — 5 个页面（登录、个人中心、应用、管理后台、API 文档）在 360~1440px 视口下均无横向溢出，共享 `public/css/app.css` 组件层与 `public/js/ui.js` 行为层

## 🧱 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Node.js（Express） |
| 数据 | JSON 文件（开箱可用）/ MySQL / SQLite（需额外配置） |
| 认证 | JWT（jsonwebtoken）、OAuth 2.0 授权码 |
| 邮件 | Nodemailer（SMTP） |
| 前端 | 原生 HTML5 / CSS3 / JavaScript（无构建步骤） |

## 🏗 架构

所有入口共用同一套装配与实现，存储差异只体现在注入的模型集合上：

```
server-json.js ──┐
server.js ───────┼─> middleware/app-core.js        入口公共装配(安全头/CORS/静态页/错误处理/监听/代理)
server-sqlite.js ┤      └─ middleware/sql-entry.js  SQL 页面型入口(MySQL 与 SQLite 共用)
server-frontend ┘

routes-json/auth.js  registerAuthRoutes()  ──> routes/auth.js (MySQL)
                                              routes-sqlite/auth.js (SQLite)

middleware/auth-factory.js  会话鉴权(每请求回查 status) ──> auth-json / auth / auth-sqlite 注入模型
utils/auth-common.js        Cookie / 客户端信息 / 公开视图 / 会话创建(三后端共用)

models-json/db.js    存储引擎:进程内缓存(文件签名失效) + 跨进程文件锁 + 原子写(fsync+rename) + 损坏保护
models-json/store.js 集合模型:读走 Map 索引,写在同一把锁内(深拷贝 + 内容比较决定落盘)
models/sql-models.js SQL 模型:MySQL(mysql2 异步)与 SQLite(better-sqlite3 同步)共用同一份 SQL
```

关键点：

- **JSON 存储**：`readData` 按文件签名（大小 + mtime + inode）复用进程内缓存；解析失败**抛错而不是返回空数组**（绝不静默清库）；写入走唯一临时文件 → `fsync` → `rename`；同一集合的读-改-写在一把跨进程文件锁内完成，`mutate()` 深拷贝后再比较序列化内容决定是否落盘。
- **索引**：`User.findById` / `User.findByEmail` / `Session.findBySessionToken` 等热路径读走内存 Map 索引，不再是每次全表扫描 + 读盘。
- **三入口能力矩阵**：见下文「存储实现现状」。JSON 版是唯一全功能入口。

## 🗄 存储实现现状

| 入口 | 存储 | 现状 |
|---|---|---|
| `server-json.js` | JSON 文件（`DATA_DIR`，默认 `data/`） | **事实主入口**，全功能（auth / oauth / clients / admin）+ API + 授权页 |
| `server-frontend.js` | — | 静态页面 + `/api` 反代到后端（同源 Cookie） |
| `server-sqlite.js` | SQLite | 需先安装原生依赖 `better-sqlite3`（已声明为 optionalDependencies），否则启动即给出可执行的中文提示 |
| `server.js` | MySQL | 只挂 `/api/auth` + 登录页；不含 oauth / clients / admin。数据库为惰性连接，本机无 MySQL 也能启动并返回健康检查 |

> 三个入口的能力并不对等：oauth / clients / admin 只由 JSON 版提供。生产请用 JSON 版。

## 📁 目录结构

```
azapp-login/
├── server.js                # 入口：MySQL 版（装配在 middleware/sql-entry.js）
├── server-sqlite.js         # 入口：SQLite 版
├── server-json.js           # 入口：JSON 文件版（生产主入口）
├── server-frontend.js       # 前端静态服务 + API 反向代理
├── start-all.js             # 同时启动后端(8001)与前端(3001)
├── config/                  # 站点、数据库、邮件等配置
├── middleware/              # 入口装配(app-core/sql-entry)、鉴权(auth-factory)、校验(security/respond)
├── models/                  # SQL 模型：MySQL 驱动 + 与 SQLite 共用的 sql-models
├── models-sqlite/           # SQLite 驱动与模型集合
├── models-json/             # JSON 存储引擎(db.js)与集合模型(store.js)
├── routes/                  # 路由（MySQL）：复用 routes-json 的处理器
├── routes-sqlite/           # 路由（SQLite）：同上
├── routes-json/             # 路由：auth / oauth / clients / admin（唯一实现）
├── migrations/              # 数据库迁移脚本
├── public/                  # 登录 / 个人中心 / 应用 / 管理端 / API 文档页面
├── utils/                   # 通用工具（邮件、令牌、校验、Cookie、scope 等）
├── test/                    # 接口测试、性能基准、UI 验证与独立探测
├── audit/optimization/      # 本轮改造的契约、基线与集成报告
├── database_schema.sql      # MySQL 建表语句
├── DATABASE_SETUP.md        # 数据库初始化说明
└── DEPLOYMENT.md            # 部署说明
```

## 🚀 快速开始

`.env` 中的 `JWT_SECRET` 必须存在且长度 ≥32 字符（本仓库开发环境已配置；新环境需要自己生成），缺失时服务**拒绝启动**，没有默认值兜底。

```bash
npm install

# 1) 生成 JWT 密钥并写入 .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
cp .env.example .env        # 把上面生成的值填进 JWT_SECRET

# 2) 同时启动后端(8001) + 前端(3001)
npm run start:all
# 或分别启动
npm run start:backend       # node server-json.js
npm run start:frontend      # node server-frontend.js
```

浏览器打开 `http://localhost:3001` 即可看到统一登录页。

## ⚙️ 环境变量

完整清单见 [`.env.example`](.env.example)，常用项：

| 变量 | 说明 |
|---|---|
| `PORT` | 后端 API 端口（默认 8001；MySQL/SQLite 入口默认 3000） |
| `FRONTEND_PORT` / `FRONTEND_ORIGIN` | 前端端口与地址（默认 3001） |
| `BACKEND_URL` | 前端代理的后端地址（默认 http://localhost:8001） |
| `DATA_DIR` | JSON 存储目录（默认 `data/`，测试用它做隔离） |
| `JWT_SECRET` | **必须生成**；缺失或 <32 字符时服务拒绝启动 |
| `TRUST_PROXY` | 反代跳数，经 server-frontend/Nginx 时**必须为 1**；只有显式 `false` 才关闭 |
| `COOKIE_DOMAIN` / `COOKIE_SECURE` / `COOKIE_SAME_SITE` | Cookie 策略（跨子域 SSO 时设 `COOKIE_DOMAIN`，HTTPS 下设 `COOKIE_SECURE=true`） |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | MySQL 连接（仅 `server.js` 使用） |
| `SMTP_USER` / `SMTP_PASS` | 发信账号（未配置时验证码发不出去） |
| `SITE_AZAPP_DOMAIN` / `SITE_AZKPOP_DOMAIN` / `CORS_ORIGINS` | 允许互通的站点（需带 scheme） |

## 👤 管理员如何初始化

管理员身份**只认** `user.role === 'admin'`（没有 `ADMIN_ACCOUNTS` 账号白名单）：

```bash
# 用邮箱验证码注册后，把该账号在存储里提升为管理员
node -e "const fs=require('fs');const p='data/users.json';const u=JSON.parse(fs.readFileSync(p));u.find(x=>x.account==='你的账号').role='admin';fs.writeFileSync(p,JSON.stringify(u,null,2))"
```

## 🧾 登录行为说明

- 密码登录：账号/邮箱均可，但**邮箱必须唯一**；同邮箱绑定多个账号时验证码登录会直接拒绝并提示联系管理员。
- 若某账号没有可用密码（`password_hash` 为 `null`，例如纯邮箱验证码注册的历史账号），密码登录会返回
  「该账号未设置密码，请使用邮箱验证码登录」，且**不计失败次数**、不锁号。
- 封禁（`status=0`）立即生效：现存会话也会被清除，中间件与 refresh 都会拒绝。
- 失败 5 次锁定 15 分钟，成功登录清零。

## 🔐 安全说明

仓库中**不包含** `.env`（数据库密码、JWT 密钥、SMTP 授权码）、运行时 `data/` 数据、上传文件与测试账号数据，仅保留 `.env.example` 作为模板。部署前请自行生成强随机 `JWT_SECRET`。

已落实的基线：helmet + CSP（API/授权页 `script-src 'none'`，页面型入口因内联脚本放开 `'unsafe-inline'`）、
登录与注册限流、OAuth scope 白名单求交、客户端属主校验、access_token 真实撤销、refresh 轮换 + 绝对过期、
头像按 magic bytes 校验、`/uploads` 响应带 `Content-Disposition: attachment` 与 `nosniff`、
JSON 存储解析失败不静默清库、写操作跨进程加锁。

## 📄 API 契约

`openapi.yaml` 已挂载为 `GET /api/openapi.yaml`，服务标识在 `GET /api`（返回 `{success, service, version}`）。

## 📊 代码规模与性能（v1.3.0 实测）

物理行按 LF 计数（`wc -l` 语义），命令 `node test/perf/count-loc.js`：

| 范围 | 基线 | 当前 | 预算 | 削减 |
|---|---|---|---|---|
| backend | 5928 | **3122** | ≤3125 | 47.3% |
| frontend | 4469 | **2075** | ≤2082 | 53.6% |
| all | 10397 | **5197** | ≤5198 | **50.0%** |

> 9486 / 4743 / 2660 是旧的 PowerShell 5.1 `Get-Content | Measure-Object -Line` 口径（按 ANSI 解码 UTF-8，含中文的行会吞掉换行），不是物理行数，已废弃。

热路径（`node test/perf/hotpath-bench.js --mode=assert`，fixture 5000 users / 10000 sessions / 20000 logs）：

| 指标 | 基线 | 当前 | 倍数 |
|---|---|---|---|
| `Session.findBySessionToken` | 52.4 ops/s | 约 67k ops/s | 约 1280× |
| `User.findById` | 101.0 ops/s | 约 66k ops/s | 约 657× |
| `User.findByEmail` | 104.6 ops/s | 约 69k ops/s | 约 656× |
| HTTP `GET /api/health` p95 | 15.7 ms | 约 5.5 ms | 不回退 |
| HTTP `GET /api/auth/profile` p95 | 421.5 ms | 约 4.8 ms | 约 88× |

数值随机器抖动，`--mode=assert` 校验的硬性门槛是模型层 ≥100×、受保护读 p95 ≥5×、健康检查不回退。

## 🧪 测试

```bash
# 1) 接口回归链：CAPTCHA → 注册 → 登录 → 资料 → 头像 → 前后端分离 → 后台
npm test                                  # 184 通过

# 2) 认证缺陷黑盒回归：自建临时 DATA_DIR + 动态空闲端口 + 随机 JWT_SECRET，
#    不读不写项目 data/，不占用固定端口，也不需要先起服务
node test/regression.js                   # 13 通过

# 3) 纯静态/链路自检：只读源码或隔离临时目录，不起固定端口
node test/verify-jwt.js && node test/verify-oauth.js && node test/verify-auth.js
node test/verify-admin.js && node test/verify-server.js && node test/verify-backends.js

# 4) 物理行预算（超预算 exit 1）
node test/perf/count-loc.js --scope=backend  --max=3125
node test/perf/count-loc.js --scope=frontend --max=2082
node test/perf/count-loc.js --scope=all      --max=5198

# 5) 热路径基准（读取 audit/optimization/baseline.json）
node test/perf/hotpath-bench.js --mode=assert

# 6) UI（Edge headless：5 页 × 5 视口 + 交互流程，需要本机 Edge）
node test/ui/verify-ui.js --assert         # 235 项

# 7) 独立探测（可选，需 Edge 的 UI 项）
node test/verification/backend/probe.js   # 40 项，含跨进程持久化
node test/verification/ui/contrast.js     # token 对比度
```

约定：

- `test/regression.js` 不在 `npm test` 链里（它需要独占临时端口与数据目录），单独执行；退出码 0 即全过。
- `test/functional.js` 的发信用例默认 **SKIP** 并打印原因；只有显式 `TEST_SEND_MAIL=1` 且配置了真实
  `SMTP_USER` / `SMTP_PASS` 才会发信。
- `test/avatar.js` 只删除自己创建的上传文件，不会 `rm -rf` 生产 `public/uploads/avatars`。
- 测试会改写受版本控制的 `test/test-data-*` 夹具，跑完用 `git restore -- test/test-data-*` 还原，不要提交。
- PowerShell 5.1 不支持 `&&`，逐条串联请用 `cmd /c "node --check a.js && node --check b.js"`。

## 📄 License

MIT

## 📌 媒体文件

仓库不包含站点图标等媒体文件（`*.png` 等被 `.gitignore` 排除）；页面使用矢量 `public/icon.svg` /
`icon-dark.svg` / `favicon.svg` / `mark.svg`。邮件模板引用的 `public/icon.png` 不存在，邮件 logo 会为空（已知限制）。

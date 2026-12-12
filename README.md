# Azapp 统一用户中心（AzLogin）

为 **Azapp** 与 **AzKpop** 双站点提供「一号通行」的统一认证系统：统一注册、统一登录、跨站会话共享，并对外提供标准的 OAuth 2.0 授权码接口。

## ✨ 功能特性

- **统一账号** — 一次注册，Azapp / AzKpop 双站通用
- **统一登录 + 跨站会话共享（SSO）** — 登录一次即可在各站点间带着会话跳转
- **OAuth 2.0 授权码模式** — `authorize` / `token` / `userinfo` 三个标准端点，第三方站用 `client_id` + `client_secret` 接入；scope 按应用白名单求交，`POST /api/oauth/revoke` 真实撤销（`jti` 落库）
- **会话令牌** — 会话 token + 不透明 refresh token；refresh 一次性轮换，绝对有效期 30 天（不随刷新顺延）
- **邮箱验证码** — 基于 SMTP 的注册 / 登录
- **用户资料与头像** — 昵称、头像上传（按 magic bytes 校验图片类型）
- **管理端** — 账号管理、OAuth 客户端（应用）管理、会话查看；管理员身份由 `user.role === 'admin'` 决定
- **三套存储实现** — 见下文「存储实现现状」，目前只有 JSON 版开箱可用

## 🧱 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Node.js（Express） |
| 数据 | JSON 文件（开箱可用）/ MySQL / SQLite（需额外配置） |
| 认证 | JWT（jsonwebtoken）、OAuth 2.0 授权码 |
| 邮件 | Nodemailer（SMTP） |
| 前端 | 原生 HTML5 / CSS3 / JavaScript |

## 🗄 存储实现现状

| 入口 | 存储 | 现状 |
|---|---|---|
| `server-json.js` | JSON 文件（`DATA_DIR`，默认 `data/`） | **事实主入口**，全功能（auth / oauth / clients / admin） |
| `server-frontend.js` | — | 静态页面 + `/api` 反代到后端，四页内联脚本 |
| `server-sqlite.js` | SQLite | 需先手动安装原生依赖 `better-sqlite3`（已声明为 optionalDependencies），否则启动即报错提示 |
| `server.js` | MySQL | 仅挂 `/api/auth`，不含 oauth / clients / admin；需先建库并执行 `database_schema.sql` |

> 「三套存储自由切换」并不成立：能力矩阵差异很大，生产请用 JSON 版。

## 📁 目录结构

```
azapp-login/
├── server.js                # 入口：MySQL 版
├── server-sqlite.js         # 入口：SQLite 版
├── server-json.js           # 入口：JSON 文件版
├── server-frontend.js       # 前端静态服务 + API 反向代理
├── config/                  # 站点、数据库、邮件等配置
├── middleware/              # 鉴权 / 错误处理中间件
├── models/                  # 数据模型（MySQL）
├── models-sqlite/           # 数据模型（SQLite）
├── models-json/             # 数据模型（JSON）
├── routes/                  # 路由（MySQL）：auth / oauth / user / admin
├── routes-sqlite/           # 路由（SQLite）
├── routes-json/             # 路由（JSON）
├── migrations/              # 数据库迁移脚本
├── public/                  # 登录 / 注册 / 个人中心 / 管理端页面
├── utils/                   # 通用工具（邮件、令牌、校验等）
├── test/                    # 接口测试脚本
├── database_schema.sql      # MySQL 建表语句
├── DATABASE_SETUP.md        # 数据库初始化说明
└── DEPLOYMENT.md            # 部署说明
```

## 🚀 快速开始

```bash
npm install

# 1) 生成 JWT 密钥并写入 .env（缺失或 <32 字符时服务拒绝启动，没有默认值兜底）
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
| `PORT` | 后端 API 端口（默认 8001） |
| `FRONTEND_PORT` / `FRONTEND_ORIGIN` | 前端端口与地址（默认 3001） |
| `BACKEND_URL` | 前端代理的后端地址（默认 http://localhost:8001） |
| `DATA_DIR` | JSON 存储目录（默认 `data/`，测试用它做隔离） |
| `JWT_SECRET` | **必须生成**；缺失或 <32 字符时服务拒绝启动 |
| `TRUST_PROXY` | 反代跳数，经 server-frontend/Nginx 时**必须为 1**；只有显式 `false` 才关闭 |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | MySQL 连接（仅 `server.js` 使用） |
| `SMTP_USER` / `SMTP_PASS` | 发信账号（未配置时验证码发不出去） |
| `SITE_AZAPP_DOMAIN` / `SITE_AZKPOP_DOMAIN` / `CORS_ORIGINS` | 允许互通的站点（需带 scheme） |

## 👤 管理员如何初始化

管理员身份**只认** `user.role === 'admin'`（不再有 `ADMIN_ACCOUNTS` 账号白名单）：

```bash
# 用邮箱验证码注册后，把该账号在存储里提升为管理员
node -e "const fs=require('fs');const p='data/users.json';const u=JSON.parse(fs.readFileSync(p));u.find(x=>x.account==='你的账号').role='admin';fs.writeFileSync(p,JSON.stringify(u,null,2))"
```

## 🧾 登录行为说明

- 密码登录：账号/邮箱均可，但**邮箱必须唯一**；同邮箱绑定多个账号时验证码登录会直接拒绝并提示联系管理员。
- 若某账号没有可用密码（`password_hash` 为 `null`，例如纯邮箱验证码注册的历史账号），密码登录会返回
  「该账号未设置密码，请使用邮箱验证码登录」，且**不计失败次数**、不锁号。
- 封禁（`status=0`）立即生效：现存会话也会被清除，中间件与 refresh 都会拒绝。

## 🔐 安全说明

仓库中**不包含** `.env`（数据库密码、JWT 密钥、SMTP 授权码）、运行时 `data/` 数据、上传文件与测试账号数据，仅保留 `.env.example` 作为模板。部署前请自行生成强随机 `JWT_SECRET`。

其他已落实的基线：helmet + CSP（授权确认页/错误页禁用脚本）、登录与注册限流、
OAuth scope 白名单求交、客户端属主校验、access_token 真实撤销、refresh 轮换 + 绝对过期、
头像按 magic bytes 校验、`/uploads` 响应带 `Content-Disposition: attachment` 与 `nosniff`。

## 📄 API 契约

`openapi.yaml` 已挂载为 `GET /api/openapi.yaml`，服务标识在 `GET /api`（返回 `{success, service, version}`）。

## 🧪 测试

```bash
# 1) 接口回归链：CAPTCHA → 注册 → 登录 → 资料 → 头像 → 前后端分离 → 后台
npm test

# 2) 认证缺陷黑盒回归（10 条）：自建临时 DATA_DIR + 动态空闲端口 + 随机 JWT_SECRET，
#    不读不写项目 data/，不占用固定端口，也不需要先起服务
node test/regression.js

# 3) 纯静态装配自检：只读源码做断言，不起服务、不占端口
node test/verify-jwt.js && node test/verify-oauth.js && node test/verify-auth.js
node test/verify-admin.js && node test/verify-server.js && node test/verify-backends.js
```

约定：

- `test/regression.js` 不在 `npm test` 链里（它需要独占临时端口与数据目录），单独执行；退出码 0 即 10 条全过。
- `test/functional.js` 的发信用例默认 **SKIP** 并打印原因；只有显式 `TEST_SEND_MAIL=1` 且配置了真实
  `SMTP_USER` / `SMTP_PASS` 才会发信，避免拿开发者邮箱空跑。
- `test/avatar.js` 只删除自己创建的上传文件，不会 `rm -rf` 生产 `public/uploads/avatars`。
- PowerShell 5.1 不支持 `&&`，逐条串联请用 `cmd /c "node --check a.js && node --check b.js"`。

## 📄 License

MIT

## 📌 媒体文件

仓库已移除站点图标等媒体文件（`public/icon.png`），代码与接口逻辑完整保留；如需还原页面图标，自行放一张同名图片即可。

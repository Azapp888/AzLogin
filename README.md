# Azapp 统一用户中心（AzLogin）

为 **Azapp** 与 **AzKpop** 双站点提供「一号通行」的统一认证系统：统一注册、统一登录、跨站会话共享，并对外提供标准的 OAuth 2.0 授权码接口。

## ✨ 功能特性

- **统一账号** — 一次注册，Azapp / AzKpop 双站通用
- **统一登录 + 跨站会话共享（SSO）** — 登录一次即可在各站点间带着会话跳转
- **OAuth 2.0 授权码模式** — `authorize` / `token` / `userinfo` 三个标准端点，第三方站用 `client_id` + `client_secret` 接入
- **JWT 双令牌** — access token + refresh token，可配置有效期
- **邮箱验证码** — 基于 SMTP 的注册 / 找回验证
- **用户资料与头像** — 昵称、头像上传与修改
- **管理端** — 账号管理、OAuth 客户端（应用）管理、会话查看
- **三套存储实现** — MySQL、SQLite、纯 JSON 文件，按部署环境自由切换

## 🧱 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Node.js（Express） |
| 数据 | MySQL / SQLite / JSON 文件（三选一） |
| 认证 | JWT（jsonwebtoken）、OAuth 2.0 授权码 |
| 邮件 | Nodemailer（SMTP） |
| 前端 | 原生 HTML5 / CSS3 / JavaScript |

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
cp .env.example .env        # 按需修改数据库、SMTP、JWT 配置

node server.js              # MySQL 版，默认 8001
# node server-sqlite.js     # SQLite 版
# node server-json.js       # JSON 版（零依赖，最快跑起来）

node server-frontend.js     # 前端页面，默认 3001
```

浏览器打开 `http://localhost:3001` 即可看到统一登录页。

## ⚙️ 环境变量

完整清单见 [`.env.example`](.env.example)，常用项：

| 变量 | 说明 |
|---|---|
| `PORT` | 后端 API 端口（默认 8001） |
| `FRONTEND_PORT` / `FRONTEND_ORIGIN` | 前端端口与地址 |
| `BACKEND_URL` | 前端代理的后端地址 |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | MySQL 连接 |
| `JWT_SECRET` / `JWT_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` | 令牌配置，**生产环境务必替换** |
| `SMTP_USER` / `SMTP_PASS` | 发信账号 |
| `SITE_AZAPP_DOMAIN` / `SITE_AZKPOP_DOMAIN` | 允许互通的站点域名 |
| `ADMIN_ACCOUNTS` | 管理员账号列表 |

## 🔐 安全说明

仓库中**不包含** `.env`（数据库密码、JWT 密钥、SMTP 授权码）、运行时 `data/` 数据、上传文件与测试账号数据，仅保留 `.env.example` 作为模板。部署前请自行生成强随机 `JWT_SECRET`。

## 📄 License

MIT

## 📌 媒体文件

仓库已移除站点图标等媒体文件（`public/icon.png`），代码与接口逻辑完整保留；如需还原页面图标，自行放一张同名图片即可。

# v1.3.0 — 存储层收敛与热路径提速（代码量减半）

本版是内部重构与性能版本：**API/UI 对外契约保持不变**，生产代码物理行从 10397 降到 5197（−50.0%），
数据访问热路径相对基线提速数百倍。功能矩阵（登录/注册/OAuth/管理后台/三入口）逐项保留。

## 性能

- **JSON 存储热路径**：进程内缓存（按文件签名失效）+ Map 索引替代「每次请求读整个文件并线性扫描」。
  实测（5000 users / 10000 sessions / 20000 logs 的固定 fixture）：

  | 指标 | 基线 | v1.3.0 | 倍数 |
  |---|---|---|---|
  | `Session.findBySessionToken` | 52.4 ops/s | 约 67k ops/s | 约 1280× |
  | `User.findById` | 101.0 ops/s | 约 66k ops/s | 约 657× |
  | `User.findByEmail` | 104.6 ops/s | 约 69k ops/s | 约 656× |
  | HTTP `GET /api/auth/profile` p95 | 421.5 ms | 约 4.8 ms | 约 88× |
  | HTTP `GET /api/health` p95 | 15.7 ms | 约 5.5 ms | 不回退 |

  验收门槛为模型层 ≥100×、受保护读 p95 ≥5×、健康检查不回退，由 `node test/perf/hotpath-bench.js --mode=assert` 校验。

## 重构

- **入口统一**：`middleware/app-core.js` 承载四个入口的安全头 / CORS / 静态页 / 错误处理 / 监听 / 代理装配；
  `middleware/sql-entry.js` 统一 MySQL 与 SQLite 页面型入口。`server.js` 10 行、`server-sqlite.js` 10 行、`server-frontend.js` 22 行。
- **路由单一实现**：`/api/auth` 处理器只有一份（`routes-json/auth.js` 的 `registerAuthRoutes`），
  `routes/auth.js`（MySQL）与 `routes-sqlite/auth.js`（SQLite）只注入模型与密码字段名。
- **鉴权单一判定**：`middleware/auth-factory.js`（每次请求回查封禁状态），`auth-json` / `auth` / `auth-sqlite` 只注入模型。
- **模型层**：`models-json/db.js`（存储引擎）+ `models-json/store.js`（集合模型）；
  `models/sql-models.js` 一份 SQL 语义同时服务 MySQL（mysql2 异步驱动）与 SQLite（better-sqlite3 同步驱动）。
- **前端**：新增 `public/css/app.css`（组件层）与 `public/js/ui.js`（共享行为：转义、日期、空状态、应用卡、弹窗焦点陷阱、页签键盘导航），五个页面统一引用；全站响应式重设计。

## 修复

- **JSON 存储写丢失（S0-6）**：写操作加跨进程文件锁，唯一临时文件 → `fsync` → `rename` 原子落盘；
  `mutate()` 深拷贝后按序列化内容比较决定写回，原地字段修改（撤销客户端、授权码 used、验证码尝试次数、撤销名单延期等）不再只留内存。
- **损坏文件被静默清库**：解析失败抛错并保持原文件，不再返回空数组。
- **会话过期清理崩溃**：`Session.deleteExpired()` 在非空集合上引用未定义变量抛 `ReferenceError`（每小时定时器会打挂进程），已修复并补回归。
- **其他审计项**：注册/改密路径校验、`avatarUrl`/`nickname` 校验、应用 `allowedScopes` 白名单、`remember` 不越过会话上限（7 天）、
  SQL 入口验证码语义统一（哈希存储 / 尝试上限 / 成功即删）、管理员身份只认 `users.role`、限流与 CSP 在三入口一致。
- **UI**：`apps.html` 改用 Cookie 会话判定登录态（不再读永不写入的 `localStorage.azapp_token`）；
  管理后台 `ACTION_LABELS` 覆盖后端全部 action；移动端触控目标 ≥32px；时间列不折行；浅色主题主色对比度达标；
  主题 token 完整（`--sp-*` / `--lh-*` 无缺失引用）。

## 文档与测试

- 新增 `test/perf/count-loc.js`（物理行统计）、`test/perf/hotpath-bench.js`（模型/HTTP 基准）、`test/ui/verify-ui.js`（5 页 × 5 视口 + 流程）、`test/verification/`（独立探测）。
- 新增 `audit/optimization/`：验收契约 `REQUIREMENTS.md`、基线 `baseline.json` / `ui-baseline.json`、集成报告 `INTEGRATION.md`。
- README / DEPLOYMENT / DATABASE_SETUP 按真实实现改写；`openapi.yaml` 版本同步为 1.3.0。

## 兼容性与已知限制

- 接口路径、请求/响应字段、页面 id 与内联函数名保持兼容；`/api/auth/password` 的当前密码字段在 JSON 入口为 `currentPassword`，
  MySQL/SQLite 入口沿用旧契约 `oldPassword`。
- 本机未安装 `better-sqlite3`，SQLite 运行时只做静态与假驱动验证；本机无 MySQL 实例，MySQL 入口只验证到启动与健康检查。
- OAuth 未实现 PKCE；`/api-docs.html` 目录锚点在移动端约 36px（低于 44px 设计目标，硬契约 ≥32px 已满足）。
- 前端页面因内联脚本仍使用 CSP `'unsafe-inline'`。
- 邮件模板引用的 `public/icon.png` 不存在，邮件 logo 为空。
- 前端代理的 `cookieDomainRewrite` 仍会把 Cookie 改写为 host-only：跨子域 SSO 需浏览器直连后端域名。

## 升级说明

无数据库迁移的强制变更：MySQL 用户请重新执行 `database_schema.sql`（`CREATE TABLE IF NOT EXISTS` 幂等，
新增列用 `migrations/`）；JSON 用户无需操作，首次读取会按新结构自适应。

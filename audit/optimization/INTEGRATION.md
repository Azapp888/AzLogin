# I1 最终集成与发布就绪报告(INTEGRATION)

- 任务:t8(I1 最终集成与发布就绪),集成者:integrator
- 时间:2026-12-23;环境:Windows 11 / Node v24.16.0 / npm 11.13.0 / Edge 159.0.4402.72
- 基线提交:`f1ca917`(`docs(release): v1.2.0 发布说明`)
- 前置质量门:RB1 第 2 轮复审 **t16 pass**、RU1 第 2 轮复审 **t19 pass**(t6/t7 第 1 轮为 needs_revision,已由修复轮闭环)
- 本报告与全部生产代码改动在**同一提交**内;该提交的 SHA 无法自引用,见 `git log -1` 与任务报告(提交后由 update_task 记录)

---

## 1 全链路验收(全部独立复跑,不采信实现者报告)

| # | 命令 | exit | 实测结果 |
|---|---|---|---|
| 1 | `npm test` | **0** | 184 通过 / 0 失败(functional 29、oauth 39、profile 34、avatar 14、split 20、admin 35、regression 13) |
| 2 | `node test/regression.js` | **0** | 13 通过 / 0 失败 |
| 3 | `node test/perf/hotpath-bench.js --mode=assert` | **0** | PASS - all 5 requirements met |
| 4 | `node test/ui/verify-ui.js --assert` | **0** | **235 通过 / 0 失败 / 0 跳过** |
| 5 | `node test/perf/count-loc.js --scope=all --max=5198` | **0** | 5197 ≤ 5198(files 67) |
| 5b | `node test/perf/count-loc.js --scope=backend --max=3125` | **0** | 3122 ≤ 3125(files 55) |
| 5c | `node test/perf/count-loc.js --scope=frontend --max=2082` | **0** | 2075 ≤ 2082(files 12) |
| 6 | 六个 `test/verify-*.js` | **0** | jwt 9、oauth 21、auth **21**、admin 9、server 21、backends 12 |
| 7 | `node test/verification/backend/probe.js` | **0** | 40 通过 / 0 失败(含跨进程/重载持久化与反证) |
| 8 | `node test/verification/ui/contrast.js` | **0** | contrast token failures: 0 |

> 说明:命令 4 在一次管道里取 `$LASTEXITCODE` 时曾读到 −1(管道中有 `Select-String` 的副作用);改为重定向到文件后单独取退出码,两次运行结果均为 **0**(235 通过)。

---

## 2 代码规模(LOC)

口径:`test/perf/count-loc.js`,物理行 = LF 字节数(`wc -l` 语义),不受终端代码页影响。

| 范围 | 真实基线 | 预算 | 最终 | 削减 | 判定 |
|---|---|---|---|---|---|
| backend | 5928 | 3125 | **3122** | 47.3% | PASS(余量 3) |
| frontend | 4469 | 2082 | **2075** | 53.6% | PASS(余量 7) |
| all | 10397 | 5198 | **5197** | **50.0%**(1 − 5197/10397 = 0.5001) | PASS(余量 1) |

- 9486 / 4743 / 2660 是旧 PowerShell 5.1 口径(按 ANSI 解码 UTF-8,中文行吞掉换行),不是物理行数;R1-rev1(t9)已按真实基线修订预算,本文不再使用。
- 未通过压缩单行、删页面/端点、移动统计目录凑数:后端最长行 226 字符,前端 app.css 最长行 484 字符;`public/` 原有 10 个文件全部保留,新增 `app.css` 与 `js/ui.js`。

## 3 模型层与 HTTP 性能(本轮实测)

`node test/perf/hotpath-bench.js --mode=assert`(fixture:5000 users / 10000 sessions / 20000 user_logs,约 12.9 MB):

| 指标 | 基线 | 本轮 | 倍数/改善 | 契约 | 判定 |
|---|---|---|---|---|---|
| `Session.findBySessionToken` ops/s | 52.433 | 66106.1 | **1260.8×** | ≥100× | PASS |
| `User.findById` ops/s | 101.032 | 68764.3 | **680.6×** | ≥100× | PASS |
| `User.findByEmail` ops/s | 104.608 | 69861.4 | **667.8×** | ≥100× | PASS |
| HTTP `GET /api/health` p95 ms | 15.677 | 5.516 | 2.84× 更快(上限 ≤18.8) | 不回退 | PASS |
| HTTP `GET /api/auth/profile` p95 ms | 421.481 | 5.502 | **76.6×** | ≥5× | PASS |

数值随机器抖动;多次独立运行的模型层倍数区间约为 600~1280×,受保护读 p95 约 4.8~7.1 ms(59~88×),均远超门槛。

## 4 UI 验证摘要

`node test/ui/verify-ui.js --assert`:235 通过 / 0 失败 / 0 跳过(基线 195 通过 / 9 失败)。
覆盖 5 页(login、index、admin、apps、api-docs)× 5 视口(360×800、390×844、768×1024、1280×800、1440×900)的横向溢出、触控目标、键盘可达、对比度、断点生效、无外部资源、资源 200、CSP 兼容、语言与 reduced-motion,以及 6 条交互流程。

已闭环的基线 UI 缺陷:apps.html 登录态改为 Cookie 会话判定;管理后台 `ACTION_LABELS` 覆盖全部后端 action(含 `update_password`);移动端触控目标 ≥32px;时间列 nowrap;浅色主题主色对比度;theme.css 的 `--sp-*` / `--lh-*` token 完整(`--selftest-css-vars` 证明检测器不是空转)。

## 5 功能矩阵与安全基线核对

| 项 | 证据 | 结论 |
|---|---|---|
| API 端点集合 | `routes-json/{auth,oauth,clients,admin}.js` 端点 12/7/5/11,与 HEAD 逐条一致 | 未删减 |
| 页面 | `public/` HEAD 10 个文件全部保留,新增 `app.css`、`js/ui.js` | 未删减 |
| 三入口 | `server-json.js`(JSON)、`server.js`(MySQL)、`server-sqlite.js`(SQLite)、`server-frontend.js` 均在;本文实测 `server.js` 启动后 `/api/health` 200 `{"database":"MySQL"}`、`/login` 200;`server-sqlite.js` 缺 `better-sqlite3` 时给出可执行中文提示并 exit 1 | 保留 |
| Cookie 名与语义 | `session_token` / `refresh_token`,`HttpOnly` + `Path=/`,`httpOnly` 见 `utils/auth-common.js` | 不变 |
| 安全基线 | helmet+CSP、限流(60/10/5/3)、scope 求交、属主校验、真实撤销、refresh 轮换+绝对过期、magic bytes、`/uploads` attachment+nosniff | 回归 13/13 + verify-* 全绿 |
| 版本 | `GET /api` 实测 `{"success":true,"service":"azapp-unified-auth","version":"1.3.0"}` | 一致 |

## 6 文档与契约变更(本任务范围内)

| 文件 | 变更 |
|---|---|
| `README.md` | 按真实架构重写:入口/路由/鉴权/模型层关系图、三入口能力矩阵、启动与全部验证命令、LOC(3122/2075/5197,基线 10397)、性能表、测试说明;删除与实际不符的描述,不再出现 9486/4743/2660 |
| `DEPLOYMENT.md` | 修正架构概述(三存储而非单一 MySQL)、Cookie 实现(父域共享依赖 `COOKIE_DOMAIN`,且前端代理 `cookieDomainRewrite` 会改写为 host-only 的既有行为)、端口约定(JSON 8001/前端 3001,SQL 页面型入口默认 3000)、`start:sqlite` 不存在改为直接 `node server-sqlite.js`、验证码语义、管理员初始化、契约与测试命令、邮件模板(标题与 logo 限制) |
| `DATABASE_SETUP.md` | JSON 存储说明更新为「跨进程文件锁 + 原子写 + 损坏保护」,不再是「没有跨进程锁」 |
| `openapi.yaml` | 核对端点集合无漂移(34 个 path,与挂载路由一致);`info.version` 1.0.0 → 1.3.0;`/api/auth/password` 注明 JSON 入口字段 `currentPassword`、SQL 入口沿用旧契约 `oldPassword` |
| `package.json` / `package-lock.json` | version 1.2.0 → 1.3.0(`npm version 1.3.0 --no-git-tag-version`) |
| `RELEASE_NOTES_v1.3.0.md` | 新增:性能、重构、修复、文档测试、兼容性与已知限制、升级说明 |

文档中没有把未验证的能力写成已支持:SQLite 运行时(本机无 `better-sqlite3`)与 MySQL 实例(本机无实例)在 README/DEPLOYMENT/发布说明中都如实标注为受限。

## 7 提交、推送与 release

- 提交:`51aed0a` `refactor(core): 统一入口/存储与热路径索引,代码量减半(10397→5197)`(82 files changed, 10394 insertions, 9567 deletions),包含生产代码、前端、测试工具、文档与版本号。
- 远端(AGENTS.md 要求全部推送):

  | 远端 | URL | 推送 | `git ls-remote --heads <remote> main` |
  |---|---|---|---|
  | `origin` | https://github.com/chapp-666/AzLogin.git(已重定向到 Azapp888/AzLogin) | post-commit 钩子首次失败(网络),手动重试一次成功 | `51aed0a9b439b72fd88e0518544165a9d38ead1c` == 本地 HEAD |
  | `atomgit` | https://atomgit.com/Azapp_/AzLogin.git | post-commit 钩子成功 | `51aed0a9b439b72fd88e0518544165a9d38ead1c` == 本地 HEAD |

- 本报告所在的后续文档提交(§7 数值补充)会再推送一次,`main` 的远端 SHA 以最新一次 `git ls-remote` 为准。
- Tag:`v1.3.0`(annotated)已推送到两个远端。
- Release:GitHub 已发布 https://github.com/Azapp888/AzLogin/releases/tag/v1.3.0 。
  AtomGit release **未发布**:当前环境没有 AtomGit 开放 API 的 token(仅推送凭据),待办 =
  在 atomgit 网页或开放 API 用 token 发布 v1.3.0(正文取 `RELEASE_NOTES_v1.3.0.md`),token 只从环境变量读取,不写入仓库。

## 8 遗留风险(真实)

1. **SQLite 运行时未端到端验证**:本机未安装 `better-sqlite3`(原生模块),只有 `verify-backends.js` 静态断言 + 假驱动验证共享 SQL 模型;真实数据库行为未跑。
2. **MySQL 未连真实实例**:本机无 MySQL,`server.js` 验证到启动、健康检查与登录页 200(连接为惰性),CRUD 路径未实测。
3. **前端代理改写 Cookie Domain**:`middleware/app-core.js` 的 `apiProxy` 保留 `cookieDomainRewrite: {'*': ''}`(既有行为),跨子域 SSO 需浏览器直连后端域名;已在 DEPLOYMENT 写明。
4. **PKCE 未实现**(契约中为可选项);`state` 回调原样回传但不校验。
5. **R-UI-3 残留**:api-docs 目录锚点在移动端约 36px(硬契约 ≥32px 已满足,设计目标 44px 未达)。
6. **前端 CSP 仍含 `'unsafe-inline'`**(页面有内联脚本与 onclick)。
7. **邮件 logo**:`public/icon.png` 不存在(媒体文件不入库),邮件 logo 为空。
8. **写放大**:JSON 存储每次写都全量序列化并重写文件,集合极大时写开销上升(读热路径不受影响)。

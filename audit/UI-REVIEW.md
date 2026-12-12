# UI 验收报告 — AzappLogin 重设计（t7）

验收时间：2026-12-12 13:05–13:35
验收基线：`e82431d`（含 `57cd4de 四页补 logo 暗色源`、`e82431d 提交矢量 logo 资产`）
验收环境：Windows / Edge（agent 浏览器，viewport 1241–1256×808，系统 prefers-color-scheme = dark）/ Node v24.16.0
服务：本机 `node start-all.js`（后端 8001 + 前端 3001），验收结束后已关闭

## 1. 功能验收：`npm test` = 184 通过 / 0 失败，exit 0

| 套件 | 结果 |
|---|---|
| functional | 29 通过 |
| oauth | 39 通过 |
| profile | 34 通过 |
| avatar | 14 通过 |
| split | 20 通过 |
| admin | 35 通过 |
| regression（黑盒回归） | 13 通过 |
| **合计** | **184 通过 / 0 失败 / exit 0**（✗ 行数 0，无「测试执行异常」） |

日志：`audit/_raw-npm-test3.log`（在验收基线 HEAD 上重跑，非历史日志）。

### 1.1 唯一一处测试改动（test/admin.js，已在 inScope 内）

首轮 `npm test` 在 admin 套件第 1 步就异常退出：

```
测试执行异常: TypeError: Cannot read properties of undefined (reading 'captchaId')
    at test/admin.js:129
Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)
```

**判定：不是功能坏，是测试环境缺陷。** 根因：`test/admin.js` 把 `TEST_PORT` 写死 3998；该端口被一个**父进程已死的孤儿 node 进程占用**（`packages\server\dist\index.js`，属别的项目，创建于 12:50:30）。于是测试自己 spawn 的 `server-json.js` 绑定失败，而就绪检查 `fetch(BASE + '/api/health')` 打到了**别人的服务器**上并返回 200，之后 `/api/auth/captcha` 响应里没有 `captchaId` 就崩了。

**改法（最短、且不掩盖任何断言）**：端口不写死，启动前用 `net.createServer().listen(0)` 拿一个本机空闲端口——与仓库里已有的 `test/regression.js:147 freePort()` 完全同一模式。diff 仅 16 行（require net + freePort + `let TEST_PORT`/`BASE` 在 main 内赋值），35 条断言原样未动，改后 35/35 通过。

影响面确认：其余套件端口 3999/4000/4100/8101/3101/8201 当前均空闲，本次未改；若日后同样被占，会以同样方式静默打到错误服务器，建议后续统一改成 freePort（列入残余问题 P2）。

## 2. 可访问性与硬约束抽查（5/5 页全过）

| 检查项 | index | login | admin | apps | api-docs |
|---|---|---|---|---|---|
| `<meta name="viewport">` | ✓ | ✓ | ✓ | ✓ | ✓ |
| 引入 `css/theme.css` | ✓ | ✓ | ✓ | ✓ | ✓ |
| logo 用 icon.svg | ✓ | ✓ | ✓ | ✓ | ✓ |
| 暗色 logo 源 icon-dark.svg | ✓ | ✓ | ✓ | ✓ | ✓ |
| `@media (max-width: 768px)` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `@media (max-width: 480px)` | ✓ | ✓ | ✓ | ✓ | ✓ |
| 页面 `<style>` 内硬编码 hex | 0 | 0 | 0 | 0 | 0 |
| 外部 http(s) 资源引用 | 0 | 0 | 0 | 0 | 0 |
| 未定义 `var(--*)` | 0 | 0 | 0 | 0 | 0 |

补充实测：

- 外部引用 `grep 'https\?://' public/*.html` 的命中**全部**是 api-docs.html 的文档正文/示例（`https://loginservice.azayu.top` 等 curl 与 fetch 示例）以及 index.html 里 `data:image/svg+xml` 内联 SVG 的 `xmlns="http://www.w3.org/2000/svg"`；`(src|srcset|href)="http?://"` 在五页均为 **0 命中**，`@import`/`url(http` 也 0 命中 → 无任何外部资源加载。
- 五个 SVG 均为纯 path，`<image>`/`xlink`/`base64` 均 0 命中（唯一 `http` 是 xmlns）。
- var 覆盖：index 用 67、login 52、admin 75、apps 53、api-docs 53，全部在 theme.css 有定义。
- `/icon.svg` `/icon-dark.svg` `/mark.svg` `/favicon.svg` `/css/theme.css` 全部 HTTP 200 且 `image/svg+xml` / `text/css`，字节数与磁盘一致。

## 3. 浏览器目视（Computer Use + Edge，逐页截图）

截图目录：`audit/ui-shots/`

| 页面 | 截图 | 结论 |
|---|---|---|
| 首页（个人中心，已登录） | `audit/ui-shots/02-index.png` | 通过 |
| 登录/注册 | `audit/ui-shots/01-login.png` | 通过 |
| 管理后台 · 概览 | `audit/ui-shots/04-admin-overview.png` | 通过 |
| 管理后台 · 用户管理 | `audit/ui-shots/05-admin-users.png` | 通过 |
| 管理后台 · 操作日志 | `audit/ui-shots/08-admin-logs.png` | 通过 |
| 已授权应用 | `audit/ui-shots/06-apps.png` | 通过 |
| API 文档 | `audit/ui-shots/07-api-docs.png` | 通过 |

四类硬指标逐页核对：

- **无破图**：logo 在全部页面实际渲染为 `#EDEDED`（暗色）——不是靠肉眼，是对导航区逐像素取色验证（login 815 个 `#EDEDED` 像素、admin 193 个、index 193 个，背景 `#1E1E1E`/`#242424`）。空状态锁图标、mark.svg 侧栏标识、首字母头像均正常。
- **无横向溢出**：7 张截图均无水平滚动条，最宽的 6 列/7 列表格（用户管理、操作日志、api-docs 端点表）在 1241px 下完整落在容器内，无列被切。
- **文字不裁切**：表头/单元格/按钮/提示条均完整；操作日志时间列按 `2026-12-12` + `13:20` 折两行，属预期换行而非裁切。
- **暗色配色合理**：实测底色 `#121212`、卡片 `#1E1E1E`、导航/表面 `#242424`、正文 `#EDEDED`（对比 15.1:1）、次级 `#B3B3B3`、三级 `#9A9A9A`；绿底按钮为绿底近黑字（`--on-primary #121212` on `--primary #1ED760` = 9.76:1），全部页面**没有**绿底白字。

## 4. 逐页评价

### 4.1 index.html（个人中心）
- 优点：单列左对齐 + 1040 容器克制；H1 32/700 与 64ch 描述形成清晰层级；UID/账号用等宽药丸、`--primary-tint` 底 + `--primary-text` 字，身份信息一眼可辨；空状态（锁图标 48px + 标题 + 42ch 说明 + 行动链接）符合 NN/g 三原则；导航 `<picture>` 明暗双源，实测暗色渲染 `#EDEDED`。
- 问题：96px 头像占位「视」在 `--surface-active` 上对比偏低（灰底灰字），信息弱但不影响识别；空状态整块在容器内居中，与左对齐的页头形成轻微风格跳跃。
- 建议：头像占位字色提到 `--text-secondary` 上限，或改用首字母 + `--primary-tint` 底。

### 4.2 login.html（登录/注册）
- 优点：左右分栏（400px 品牌区 + 表单区）是本次最有"案例感"的一屏；「一根绿线」用 40×3 `.brand-rule` 落地得很干净；页签左对齐 + 绿色下划线 + hover 变 `--text`；输入框 46px 高、focus 绿边框 + 3px `--primary-tint` 光环；验证码行 mono 20px 题目 + 72px 答案 + 38px 刷新，密度舒适；主按钮绿底黑字；`role="status" aria-live="polite"` 提示条。
- 问题：无。实测注册→自动登录→跳 `/` 全流程无闪烁、无布局跳动。
- 建议：品牌区三点要点与版权在 768px 以下被隐藏，这是合理取舍，无需改。

### 4.3 admin.html（管理后台）
- 优点：sticky 顶栏 + 左侧分组导航（概览/管理/关联）把原来的三页签扩成了真正的后台骨架；当前项用 2px 绿线 + 绿色 tint 表达，全站"一根绿线"一致；概览 4 张统计卡 + 操作须知卡；表格用边框分层而非堆阴影，行 hover 克制；状态徽章语义 tint + 6px 点；搜索/筛选区控件高度统一（40px）。
- 问题：操作日志「操作」列存在未翻译的原始 action key（`change_password_failed`、`update_profile`、`update_avatar`），与同列的「登录」「注册」混杂；时间列折成两行使行高偏大。
- 建议：`ACTION_LABELS` 补这 3 个键（t-admin，1 行改动）；时间列 `white-space: nowrap` 并收窄列宽。

### 4.4 apps.html（已授权应用）
- 优点：三态齐全（未登录/空/加载失败），未登录态锁图标 + 「前往登录」主按钮 + 保留 `?redirect=/apps.html`；导航与 index 同一套（56px sticky、`--surface` + 1px `--border`、当前项绿 tint）；页面体量控制在 ~250 行，无历史包袱。
- 问题：当前账号走 cookie 会话，而本页判定登录用 `localStorage.azapp_token`（全站没有任何页面写入该键）→ 在**已登录浏览器里本页恒定显示「请先登录」**。这是既有设计（本次重设计未引入），但视觉上等于第三态永远看不到。
- 建议：属于功能设计问题而非视觉问题，建议产品侧决定是否改为 cookie 探测；本次不作为验收阻断项。

### 4.5 api-docs.html（API 文档）
- 优点：220px 粘性目录 + 主区，信息架构清楚；32 个端点按 4 个模块收进原生 `<details open>`，summary 带旋转 caret 与右对齐计数；方法徽章等宽字体 + 语义色（GET info / POST success / PUT warn / DELETE danger），认证列徽章；表格全部有 `caption.sr-only` + `th scope="col"`；代码块改用 `--surface` + 边框 + 等宽，替代原来的深色 `#0f172a` 块，暗色下不再"洞穿"页面。
- 问题：`<details>` 默认全展开，页面很长（32 端点 + 4 段示例），首次进入需要滚很久；左侧目录在小屏转为横向 chip 条，但 1241px 下目录与正文间距偏大（约 60px 空白）。
- 建议：默认只展开第一个分组；或目录列宽随容器收缩。

## 5. 全局一致性

- **同一套 token**：五页 `<style>` 内硬编码 hex 命中数为 **0**，`var(--*)` 全部在 `theme.css` 有定义（0 未定义）。明暗两套仅由 `theme.css` 的 `:root{color-scheme:light}` + `@media (prefers-color-scheme:dark)` 提供，页面零主题切换 JS——五页共享同一明暗机制。
- **导航同构**：index/admin/apps/api-docs 均为 56px sticky + `--surface` 底 + 1px `--border`，logo 均 `<picture>` 明暗双源；login 用分栏卡片而非导航，属有意的场景差异。
- **组件语言统一**：按钮三档（主=绿底黑字 / 次=描边 / 危险=文字型+hover `--danger-tint`）、徽章=语义 tint + 小圆点或纯文字、空状态=图标+标题+说明+行动、卡片=1px 边框 + `--sh-1`（hover `--sh-2`）。
- **唯一跨页不一致**：容器最大宽度——index/apps/api-docs 用 1040，api-docs 正文实际按 220px 目录 + `minmax(0,1fr)` 布局，admin 主区更宽；这属于场景差异，不是缺陷。

## 6. 残余问题清单

| # | 严重度 | 位置 | 问题 | 归属 | 建议修法 |
|---|---|---|---|---|---|
| 1 | P2 | test/*.js（functional/oauth/profile/avatar/split） | 端口仍写死（3999/4000/4100/8101/3101/8201）。本次 admin 的 3998 就是被孤儿进程占用导致测试崩在别人的服务器上；其余套件若被占会以同样的"看不懂的 TypeError"失败 | 测试维护者 | 复用本次 `test/admin.js` 的 `freePort()`，逐套件替换（每处 ~6 行） |
| 2 | P2 | admin.html `ACTION_LABELS` | 操作日志「操作」列 3 个 key 未翻译：`change_password_failed` / `update_profile` / `update_avatar` | t-admin | 补 3 个中文标签，1 行改动 |
| 3 | P3 | admin.html 操作日志表 | 时间列折两行导致行高偏大 | t-admin | 时间列 `white-space:nowrap`，或拆成日期+时间两列 |
| 4 | P3 | apps.html | 登录判定读 `localStorage.azapp_token`，全站无写入点，已登录浏览器仍显示「请先登录」（既有行为，非本次引入） | 产品/t-misc | 改为探测 `/api/auth/check` 或 cookie 会话 |
| 5 | P3 | index.html 头像占位 | 96px 占位圆内首字母用 `--text-secondary` on `--surface-active`，对比偏弱 | t-index | 提到 `--text` 或改 `--primary-tint` 底 |
| 6 | P3 | api-docs.html | 4 个 `<details>` 默认全开，首屏过长；目录与正文间距偏大 | t-misc | 只默认展开第一组；目录列改 `minmax(180px,220px)` |
| 7 | P4 | public/mark-sharp.svg | 330B，五页均无引用（`e82431d` 随资产一起提交），属未使用文件 | t-logo | 删除，或在 favicon 场景使用 |
| 8 | P3 | test/test-data-*/*.json | 测试运行会改动受版本控制的 fixture（本次跑完留下 19 个 M 文件） | 测试维护者 | 把 test/test-data-* 加入 `.gitignore` 或改为运行时生成 |

**P0/P1（破图 / 功能坏 / 测试红）：0 条。**

验收过程中我曾记录过一个 P1「login/admin 顶栏 logo 在暗色下是纯 #000、对比约 1.2:1」——该问题由 `57cd4de 四页补 logo 暗色源` 在 13:16 修复，我在 13:22 之后的复拍中逐像素确认为 `#EDEDED`，已消项。首轮黑 logo 截图的成因是当时 3001 端口上跑的是**别的会话留下的旧实例**（`start-all.js` 因端口被占 `code=1` 退出），不是当前代码。

## 7. 结论

**达到「比改前明显更好看」。**

改前四页各自为政：渐变头图、`linear-gradient` 图标块、写死 `#3b82f6/#ef4444/#64748b`、卡片堆阴影、彩色 shimmer 骨架、原生 `confirm()`；改后是同一套 token 派生的一套克制系统——中性底色 + 一根绿线 + 边框分层 + 静默动效，五页放在一起能看出是同一个产品，且暗色是"设计过的暗色"（近黑底 #121212 + #EDEDED 正文，绿底一律配近黑字）。功能面 184 条测试全绿、契约（id/onclick/fetch 路径）零改动，重设计没有拿功能换颜值。

唯一让我犹豫的是 apps.html 第三态永远显示不出来（问题 4）——那是既有判定逻辑的坑，不是这次的视觉债，建议单独排期。

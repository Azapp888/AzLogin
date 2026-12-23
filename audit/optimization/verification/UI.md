# V2 独立 UI 验证报告(UI)

- 任务:t5(V2 独立 UI 验证),验证对象:U1(t3)前端重设计 + B1(t2)后端运行时
- 验证者:verifier(独立于实现者 ui/backend)
- 时间:2026-12-23;环境:Windows 11 / Node v24.16.0 / Edge 159.0.4402.72(headless + CDP)
- 隔离:临时 `DATA_DIR`(`mkdtempSync`)+ 动态端口;跑完清理进程与临时目录,项目 `data/` 未触碰

## 结论:失败(verify-ui.js 的 10 条可聚焦断言未通过)

> **第 2 轮复审(t13,2026-12-23 20:0x)更新:`--assert` 已通过,结论改为通过。** 修复来源:t12(仅改 `test/ui/verify-ui.js`,把标准 roving tabindex 视为合法并新增 tablist 结构与真实键盘断言)、t14(仅改 `public/css/theme.css` 浅色绿阶)。第 2 轮独立重跑记录见文末 §9。以下为第 1 轮原始判定。

- 本项目**自写**的独立探测(`test/verification/ui/probe.js`,84 项中的 75 项全部通过):真实渲染、无横向溢出、无外部请求、核心流程、已知缺陷闭环都合格。
- 但契约脚本 `node test/ui/verify-ui.js --assert` **exit 1**,失败 10 条,全部是
  `browser:<login.html|index.html>@<5 个视口>-focusable :: 2 interactive element(s) with tabIndex < 0`。
- 按任务要求"任一项失败不得宣称通过",本任务状态为 **failed**。

---

## 1 契约命令独立重跑

| # | 命令 | exit | 结果 |
|---|---|---|---|
| 1 | `node test/ui/verify-ui.js --assert` | **1** | 194 通过 / **10 失败** / 0 跳过 |
| 2 | `node test/perf/count-loc.js --scope=frontend --max=2082` | 0 | files 12,lines **2073** ≤ 2082 |
| 3 | `npm test` | 0 | 184 通过 / 0 失败(functional 29、oauth 39、profile 34、avatar 14、split 20、admin 35、regression 13) |
| 4 | `node test/regression.js` | 0 | 13 通过 / 0 失败 |

`verify-ui.js` 失败明细(全部同因):

```
browser:login.html@360x800-focusable  :: 2 interactive element(s) with tabIndex < 0
browser:login.html@390x844-focusable  :: 2 interactive element(s) with tabIndex < 0
browser:login.html@768x1024-focusable :: 2 interactive element(s) with tabIndex < 0
browser:login.html@1280x800-focusable :: 2 interactive element(s) with tabIndex < 0
browser:login.html@1440x900-focusable :: 2 interactive element(s) with tabIndex < 0
browser:index.html@360x800-focusable  :: 2 interactive element(s) with tabIndex < 0
browser:index.html@390x844-focusable  :: 2 interactive element(s) with tabIndex < 0
browser:index.html@768x1024-focusable :: 2 interactive element(s) with tabIndex < 0
browser:index.html@1280x800-focusable :: 2 interactive element(s) with tabIndex < 0
browser:index.html@1440x900-focusable :: 2 interactive element(s) with tabIndex < 0
```

`verify-ui: FAIL - 10 check(s) failed`

## 2 失败原因分析(可定位证据)

- 元素:`public/login.html:52-54` 的 `#tab-code` / `#tab-password` / `#tab-register`;`public/index.html:90-91` 的 `#tab-profile` / `#tab-password`。
- 机制:`public/js/ui.js:98-125` 的 `initTabs()` 采用 WAI-ARIA tabs 的 **roving tabindex**(`ui.js:108` `t.tabIndex = on ? 0 : -1`):只有当前页签 `tabIndex=0`,其余为 `-1`,由方向键切换。
- `verify-ui.js:590-591` 的断言是"所有可见交互元素 `tabIndex >= 0`",与该模式冲突。
- 键盘实测(本报告 §5)证明这**不是**键盘不可达:Tab 从当前页签进入,方向键可切换并聚焦其它页签。
- 判定:这是 `verify-ui.js` 断言与 WAI-ARIA 标准模式的口径冲突,不是页面缺陷;但脚本是 R1 冻结的契约,我**无权放宽**,所以按失败记录。修复应由契约所有者(analyst/队长)决定:要么在 `verify-ui.js` 里把 `role=tab` 的 roving tabindex 视为合法,要么改成全页签 `tabIndex=0`。

## 3 已知 UI 缺陷闭环(独立探测结果)

| 缺陷 | 结果 | 证据 |
|---|---|---|
| UI-1 `apps.html` 登录态 | **已修** | 已登录(真实 Cookie 会话)不再显示"请先登录";走完整授权码流程后显示真实应用 `V2 应用 … cl_a0b770… 取消授权`;未登录显示"请先登录…前往登录" |
| UI-2 `ACTION_LABELS` | **已修** | 后端 29 个 action 全部有标签(缺 0);`update_password`/`login`/`oauth_approved` 三个 key 都在 |
| UI-2 时间列 nowrap | **已修** | `#log-tbody`/`#user-tbody` 时间单元格 `white-space: nowrap` 实测全部命中 |
| UI-3 触摸目标 | **≥32px 达标** | 25 个组合中移动视口下 `<32px` 目标数为 0(verify-ui 与独立探测一致) |
| 头像占位对比度 | **已修** | `.avatar` 浅色 `--n-700` 底 + `--n-100` 字 = 9.45:1;深色同值 |
| 移动导航 | **通过** | 360px 下导航链接高 40~44px,页面无溢出 |
| api-docs 折叠 | **通过** | 4 个 `details`,默认只展开 1 个;点击可展开(43 行端点) |

设计目标 ≥44px 的实测缺口(硬契约是 ≥32px,这里只如实记录):

- `admin.html#captcha-refresh` 40×40
- `apps.html` 导航链接与"前往登录" 40px 高
- `api-docs.html` 导航链接 40px、目录锚点 38px、`openapi.yaml` 链接 40px

## 4 5 页 × 5 视口独立探测(`test/verification/ui/probe.js`)

25 个组合全部:PASS 无横向溢出(`scrollWidth <= innerWidth`,360/390/768/1280/1440 逐一记录)、PASS 对比度 AA、PASS 无外部 http(s) 请求、PASS 无控制台/CSP 错误、PASS 断点生效(1280 与 360 布局指标不同)。移动视口触控目标全部 ≥32px。

对比度另有独立 token 计算(`test/verification/ui/contrast.js`,从 `theme.css` 读实际值):
light/dark 下正文、次要、三级文字与 `--on-primary`/`--primary`、头像占位全部达 AA;唯一低于 3:1 的是 `--primary` 作为**文字色**在白底上的 2.59:1,而实际样式里 `--primary` 只用于边框/下划线/焦点环(`app.css:56,72`),不承载正文。

## 5 可访问性实测

- 表单 label:`login.html` 全部输入框都有 `label`/`aria-label`(缺 0)。
- 键盘:`login.html` Tab 顺序 `tab-code → email-code → code → send-code-btn → login-code-btn → a.back-link → …`,可循环。
- focus-visible(真实键盘 Tab 驱动,`test/verification/ui/focus.js`):6/6 聚焦元素命中 `:focus-visible` 并有可见焦点样式(按钮/链接为 2px 绿色 outline,输入框为边框高亮)。
- `aria-live`:`#message` 存在。
- `prefers-reduced-motion`:`theme.css:150` 附近有 `@media (prefers-reduced-motion: reduce)` 规则。
- 静态资源:5 页引用的资源均为同源,无重复请求;`css/theme.css`、`css/app.css`、`js/ui.js`、`icon.svg` 等全部 200。

## 6 行数与源码审查

| 范围 | 基线 | 预算 | 当前 |
|---|---|---|---|
| frontend | 4469 | 2082 | **2073** |

- 12 个前端文件,最长行 628 字符(`css/app.css` 的组件规则),无整页压缩成单行;`apps.html` 内联脚本 >200 字符的行为 0。
- 新增 `public/css/app.css`(组件层)与 `public/js/ui.js`(共享行为),5 页统一引用;未删页面:与 HEAD 相比 `public/` 只多这两个文件,原有 10 个文件全部保留(`git ls-tree` 对比)。
- 后端未被本任务修改(只读);本任务未改动任何生产实现。

## 7 复现

```powershell
node test/ui/verify-ui.js --assert        # 当前 exit 1(10 条 focusable)
node test/perf/count-loc.js --scope=frontend --max=2082
npm test
node test/regression.js
node test/verification/ui/probe.js        # 独立浏览器探测,当前 75/75 通过
node test/verification/ui/focus.js       # focus-visible 实测
node test/verification/ui/contrast.js    # token 对比度计算
node test/verification/ui/targets.js     # 移动端 <44px 元素清单
```

截图与 summary.json 只写到 `%TEMP%\azapp-v2-shots-*`(未提交媒体文件)。

## 8 复审条件

契约所有者确认 roving tabindex 的口径(或页面改为全页签可 Tab 聚焦)后,重跑 `node test/ui/verify-ui.js --assert` 需 exit 0;其余各项已通过。

---

## 9 第 2 轮复审(t13)

| # | 命令 | exit | 结果 |
|---|---|---|---|
| 1 | `node test/ui/verify-ui.js --assert` | **0** | **234 通过 / 0 失败 / 0 跳过**(`verify-ui: PASS - 234 checks, 0 skipped`) |
| 2 | `node test/perf/count-loc.js --scope=frontend --max=2082` | 0 | 12 文件,**2075** 行 |
| 2b | `node test/perf/count-loc.js --scope=all --max=5198` | 0 | all **5197**(backend 3122 + frontend 2075) |
| 3 | `npm test` | 0 | 184 通过 / 0 失败 |
| 4 | `node test/regression.js` | 0 | 13 通过 / 0 失败 |
| 5 | `node test/verification/ui/probe.js`(自写独立探测) | 0 | **75 / 75 通过** |
| 6 | `node test/verification/ui/contrast.js`(token 对比度) | 0 | **0 处失败**(t14 后 `--primary` 对白底 3.33:1,`--on-primary` 对 `--primary` 5.63:1) |

核对修复内容(独立审查,不采信实现者报告):

- `verify-ui.js` 的改动只放宽了**标准 roving tabindex**:`isInactiveRovingTab = role=tab && closest('[role=tablist]') && tabIndex=-1 && aria-selected!=='true'`([`test/ui/verify-ui.js:625-628`](../../../test/ui/verify-ui.js));其它任何 `tabIndex<0` 的交互元素仍判失败。
- 同时**收紧**了新断言:每个视口检查每个 tablist"恰好一个 `aria-selected=true` 且它就是 `tabIndex=0`"([:631-641](../../../test/ui/verify-ui.js)),并用 CDP 真实按键验证 ArrowRight/ArrowLeft/Home/End 会移动 active tab 与焦点、切换对应 panel(实测 `password-form`/`code-form`/`register-form`)。
- 断言总数 194 → 234,原 194 项全部保留(无删除),无跳过。
- `theme.css` 只改了浅色绿阶 5 个 token(`#1DB954→#18A24A` 等),深色主题未动;我重算的对比度全部达 AA。
- 前端仍无页面删除(`public/` 10 个原文件 + 新增 `app.css`/`ui.js`),无压缩单行,无重复资源请求,无 CSP 错误;媒体截图只写临时目录,`git status` 中无 PNG/日志。

**第 2 轮结论:通过。** 前端 2075 行 ≤ 2082,`verify-ui --assert` 234/234,5 页 × 5 视口在真实 Edge 中渲染无溢出/裁切,apps 登录态、ACTION_LABELS、时间列 nowrap、头像占位对比度、移动导航、api-docs 折叠、键盘与 focus-visible、prefers-reduced-motion 均已验证。

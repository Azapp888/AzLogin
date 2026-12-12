# AzappLogin 设计规范（DESIGN-BRIEF）

> 适用页面：`public/index.html`（个人中心）、`public/login.html`（登录/注册）、`public/admin.html`（后台）、`public/apps.html` + `public/api-docs.html`（授权码说明）。
> 配套文件：`public/css/theme.css`（只含 tokens + reset/排版，188 行）。四页都以 `<link rel="stylesheet" href="/css/theme.css">` 引入，页面私有样式留在各自的 `<style>` 里，不新增构建步骤。
> 本文件是**可执行规范**：照着写就能交付，不需要再讨论风格。

---

## 0. 设计方向（一段话）

**安静的深色/浅色中性底 + 一根绿色主线。**关键词：**克制（neutral-first）、单列（single-column）、左对齐（left-aligned）、纸感（paper-flat）、密度可读（dense-but-readable）、绿只做强调与主操作、无装饰阴影、4px 网格、系统字体**。

具体要求：整页以中性灰阶承担 95% 的视觉重量，`#1DB954` 只出现在**主按钮、当前项指示、成功徽章、focus 环**四处；卡片靠 1px 边框分层而不是投影；标题左对齐、不加居中装饰；表单永远是「label 在上 → 输入框 → 12px 辅助/错误行」的固定三段，错误信息内联在字段下方而不是弹窗；动效只做 120–240ms 的位移与淡入，不弹跳、不缩放超过 1.02；空状态与加载态必须显式设计，不留白板。

四个页面共用一套骨架：`顶部导航（56px）→ 页面容器（1040px）→ 卡片分组`；登录页是唯一的例外（居中窄卡 400–440px，无导航）。

---

## 1. 网络案例 → 可直接照搬的点

每个都标了「学它什么」和落地位置。URL 均为 2026-12 实测可访问（HTTP 200）。

| # | 案例 | URL | 学它什么 | 落到哪 |
|---|------|-----|---------|--------|
| 1 | Auth0 Universal Login | https://auth0.com/docs/customize/login-pages | 登录是**一张居中卡片 + 单列表单**，品牌色只用于主操作；登录失败的错误出现在字段下方同一位置，不弹 alert | login |
| 2 | Vercel 登录页 | https://vercel.com/login | 近黑底 + 一张窄卡；标题左对齐；第三方/SSO 按钮与邮箱表单上下分层，中间用一条带 “or” 的分隔线；主按钮满宽 | login |
| 3 | Vercel 设计语言 | https://vercel.com/design | 中性色阶 + **单一强调色**，阴影几乎为零，用 1px 边框和留白分层；黑白为主时整页气质就稳了 | 全站 token |
| 4 | Linear Method | https://linear.app/method | 高信息密度但仍然清楚：正文 13/14px、标题靠**字重与对比度**拉层级、分组用留白而非层层套卡片 | admin / index |
| 5 | Stripe Docs | https://docs.stripe.com/ | 左侧**分组导航** + 右侧内容，正文宽度受限（约 72ch），代码/ID 用等宽字体 | apps / api-docs |
| 6 | Spotify Account overview | https://support.spotify.com/us/article/account-overview/ | 本项目配色的出处：绿色只给主按钮与链接，正文纯黑；账号信息按「卡片区块 + 标签/值」两列排 | index |
| 7 | Polaris TextField | https://polaris.shopify.com/components/text-field | label 在上、help text 与 error **共用同一行空间**（切换不跳版），错误行带图标 + 危险色 | 全站表单 |
| 8 | Carbon Text input（usage） | https://carbondesignsystem.com/components/text-input/usage/ | 字段状态全集：default / focus / invalid / warning / disabled / read-only，密码右侧放可见性切换图标 | login / admin 表单 |
| 9 | Material 3 Snackbar | https://m3.material.io/components/snackbar/overview | Toast：**底部短暂、单行、最多一个动作**、约 4s 自动消失、不阻塞页面 | 四个页面 |
| 10 | shadcn/ui Sonner | https://ui.shadcn.com/docs/components/sonner | Toast 右下角**堆叠**、每条带状态图标与关闭按钮；进出场是 8px 位移 + 淡入 | 四个页面 |
| 11 | NN/g 空状态三原则 | https://www.nngroup.com/articles/empty-state-interface-design/ | 空状态必须说明**系统状态**、给出**学习线索**、提供**直接行动入口**——不许留纯空白 | admin 表格 / index 授权列表 |
| 12 | ARIA APG — Tabs | https://www.w3.org/WAI/ARIA/apg/patterns/tabs/ | `tablist/tab/tabpanel` + 方向键切换；选中态靠 2px 下边框，不只靠颜色 | login 登录/注册、admin 面板 |
| 13 | ARIA APG — Table | https://www.w3.org/WAI/ARIA/apg/patterns/table/ | 表头 `scope="col"`、可排序列用 `aria-sort`，行悬停高亮而非斑马纹 | admin 三张表 |
| 14 | MDN `:focus-visible` | https://developer.mozilla.org/en-US/docs/Web/CSS/:focus-visible | 焦点环只对**键盘**出现，鼠标点击不显示；`outline` + `outline-offset: 2px` | 全站 |
| 15 | MDN `prefers-color-scheme` | https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-color-scheme | 暗色用媒体查询，**不引入 JS 主题切换、不加切换按钮** | theme.css |
| 16 | WCAG 2.2 对比度最低要求 | https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum | 正文 ≥ 4.5:1、大字与非文本 ≥ 3:1。这条直接决定了「主按钮用黑字不用白字」（见 §2.1 实测表） | 全站 token |
| 17 | Inclusive Components — Notifications | https://inclusive-components.design/notifications/ | Toast 容器用 `role="status"` + `aria-live="polite"`；页面不可见时把 live region 设成 `aria-live="off"` | 全站 toast |
| 18 | WAI — Labeling Controls | https://www.w3.org/WAI/tutorials/forms/labels/ | 每个 input 必须 `<label for>` 显式关联，**placeholder 不能当标签** | login / admin / index 编辑资料 |
| 19 | Polaris Badge | https://polaris.shopify.com/components/badge | 状态徽章用 tone（success / warning / critical / neutral）区分，12px、pill、高度 22px | 用户状态、封禁、应用授权 |
| 20 | USWDS Alert | https://designsystem.digital.gov/components/alert/ | 页内错误/成功条：语义色左侧色带 + 图标 + 首行粗体标题；用于登录失败、表单整体报错 | login / admin |

> 备注：`clerk.com`（Clerk 登录页/UserProfile）在本机网络不可达（curl 返回 000，多路径重试均超时），所以未作为可点引用列出。它和上面 #1/#2 属于同一套范式（居中卡片 + 单列 + 内联错误 + 左侧分组导航的 UserProfile），实现时按 #1/#2/#5 的结论执行即可，无需另找参考。

**不建议学**：Stripe 的渐变彩带、Linear 的极暗紫底、Vercel 的网格底纹——本项目只有一根绿色主线，任何第二种饱和度都会让 `#1DB954` 失焦。

---

## 2. Design tokens（唯一来源：`public/css/theme.css`）

页面里**只允许用 `var(--…)`**，不许再写死颜色/字号/间距的魔法值。下面表格与 theme.css 一一对应。

### 2.1 颜色

**品牌绿**（保留原色 `#1DB954`）：

| token | 浅色 | 暗色 | 用途 |
|---|---|---|---|
| `--primary` | `#1DB954` | `#1ED760` | 主按钮底、选中指示、focus 环 |
| `--primary-hover` | `#1ED760` | `#3BE477` | 主按钮 hover |
| `--primary-active` | `#169C46` | `#1DB954` | 主按钮按下 |
| `--primary-disabled` | `#D8D8D8` | `#2E2E2E` | 禁用按钮底 |
| `--primary-tint` | `rgba(29,185,84,.12)` | `rgba(30,215,96,.14)` | 当前项药丸底、轻高亮 |
| `--primary-tint-strong` | `rgba(29,185,84,.20)` | `rgba(30,215,96,.24)` | 选中行、选区 |
| `--on-primary` | `#121212` | `#121212` | **主按钮文字（黑字）** |
| `--primary-text` | `#0E7A38` | `#1ED760` | 绿色文字/链接（白字底需 4.5:1） |

**关键实测（WCAG 对比度算式，非估算）**：

| 组合 | 对比度 | 结论 |
|---|---|---|
| `#121212` on `#1DB954` | **7.24** | 主按钮黑字 ✅ AA/AAA |
| `#121212` on `#1ED760`（hover） | **9.76** | ✅ |
| `#121212` on `#169C46`（active） | **5.24** | ✅ |
| `#FFFFFF` on `#1DB954` | **2.59** | ❌ **禁止**：绿底白字一律不合格 |
| `#0E7A38` on `#FFFFFF` | **5.44** | ✅ 绿色文字只能在浅底上用深绿 |
| `#1DB954` on `#121212`（暗色） | **7.24** | ✅ |
| `#1ED760` on `#121212`（暗色） | **9.76** | ✅ |

→ **规则：绿底必须配近黑字 `--on-primary`；需要绿色文字时用 `--primary-text`，不要直接用 `--primary`。**

**中性色阶 50–900**：

| token | 值 | 典型用途 |
|---|---|---|
| `--n-50` | `#F7F7F7` | 页面次层底、表头底 |
| `--n-100` | `#EFEFEF` | 悬停底、分隔 |
| `--n-200` | `#E1E1E1` | 默认边框、禁用底 |
| `--n-300` | `#CFCFCF` | 强边框、输入框边框 |
| `--n-400` | `#A8A8A8` | 禁用文字、占位符 |
| `--n-500` | `#808080` | 图标弱化 |
| `--n-600` | `#5F5F5F` | 次级正文（6.39:1） |
| `--n-700` | `#3D3D3D` | 暗色模式浅边框 |
| `--n-800` | `#262626` | 暗色 raised 面 |
| `--n-900` | `#121212` | 主文字、暗色页底 |

**语义色**（浅色 / 暗色 / tint 底）：

| 语义 | 浅色 | 暗色 | tint |
|---|---|---|---|
| success | `#16702F` (5.45 on tint) | `#1ED760` | `#E6F4EA` / `#14361F` |
| warn | `#9A6700`（实心 `#F59E0B` 配黑字 8.72） | `#F59E0B` | `#FFF4E5` / `#3A2A08` |
| danger | `#B3261E`（白字 6.54 ✅） | `#FF6B6B`（6.01 ✅） | `#FDECEA` / `#3B1219` |
| info | `#1D4ED8`（6.70 ✅） | `#7AA2F7`（6.62 ✅） | `#E7F0FF` / `#1B2740` |

> `#E5484D` 这类亮红底配白字只有 3.91:1，**只能用于非文本**（图标、色带、6px 圆点）；危险按钮统一用 `--danger` `#B3261E`。

补充可用 token：`--success-tint` / `--warn-tint` / `--info-tint`（语义条底色，暗色下自动切换）、`--warn-solid`（警示实心块，必须配近黑字）、`--focus-ring`（`0 0 0 2px surface-raised, 0 0 0 4px primary`，给深色底上的浮层用；普通控件用 §3 的 `outline` 方案即可）。

**三级 surface / border / text**：

| 组 | token | 浅色 | 暗色 |
|---|---|---|---|
| surface | `--bg` | `#FFFFFF` | `#121212` |
| | `--surface` | `#F7F7F7` | `#1E1E1E` |
| | `--surface-raised`（卡片） | `#FFFFFF` | `#242424` |
| | `--surface-hover` | `#EFEFEF` | `#2A2A2A` |
| | `--surface-active` | `#E1E1E1` | `#333333` |
| border | `--border-subtle` | `#EFEFEF` | `#242424` |
| | `--border` | `#E1E1E1` | `#333333` |
| | `--border-strong` | `#CFCFCF` | `#4A4A4A` |
| text | `--text` | `#121212`（18.73） | `#EDEDED`（17.49） |
| | `--text-secondary` | `#5F5F5F`（6.39） | `#B3B3B3`（8.93） |
| | `--text-tertiary` | `#6B6B6B`（5.33） | `#9A9A9A`（6.66） |
| | `--text-disabled` | `#A8A8A8` | `#6B6B6B` |
| | `--text-inverse` | `#FFFFFF` | `#121212` |

### 2.2 字体与字号阶（系统字体，零 webfont）

```
--font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
             "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans GB",
             "Microsoft YaHei", sans-serif;
--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Courier New", monospace;
```
（中文回退链是硬要求：macOS 走 PingFang SC，Windows 走 Microsoft YaHei，不下载任何字体文件。）

| token | 字号 / 行高 | 字重 | 用在 |
|---|---|---|---|
| `--fs-12` | 12 / 16 | 500 | 徽章、辅助说明、表格脚注、时间戳 |
| `--fs-13` | 13 / 18 | 400–600 | 字段 label、表格表头、导航链接 |
| `--fs-14` | 14 / 20 | 400 | **正文默认**、按钮、输入框（桌面） |
| `--fs-16` | 16 / 24 | 600 | 卡片标题、小节标题、**移动端输入框文字**（防 iOS 聚焦缩放） |
| `--fs-20` | 20 / 28 | 600 | 页面区块大标题 |
| `--fs-24` | 24 / 32 | 600–700 | 页面主标题（admin 面板标题） |
| `--fs-32` | 32 / 40 | 700 | 登录页品牌标题、个人中心 H1；移动端降 24 |

字重档：`--fw-regular:400` `--fw-medium:500` `--fw-semibold:600` `--fw-bold:700`；大标题加 `--tracking-tight: -0.01em`。数字/时间/统计值加 `font-variant-numeric: tabular-nums`。

行高变量与字号一一对应（`--lh-12/13/14/16/20/24/32`），**用 `var(--fs-N)` 就必须配 `var(--lh-N)`**，不要自己算行高。

### 2.3 间距：4px 网格

`--sp-1:4` `--sp-2:8` `--sp-3:12` `--sp-4:16` `--sp-5:20` `--sp-6:24` `--sp-7:32` `--sp-8:40` `--sp-9:48` `--sp-10:64`

固定用法：字段组内 label→input `8`，input→辅助行 `6`，字段与字段之间 `16`，卡片内边距 `24`（移动端 `16`），卡片与卡片 `16`，区块之间 `32`（移动端 `24`），页面上下留白 `32/40`。

### 2.4 圆角 / 阴影 / 动效

- 圆角：`--r-sm: 6px`（输入框、小按钮、徽章底）｜`--r-md: 10px`（toast、次级按钮、下拉）｜`--r-lg: 16px`（卡片、模态框）｜`--r-full: 999px`（主按钮药丸、头像、徽章）
- 阴影（三档，克制使用；暗色档整体加深）：
  - `--sh-1`：静态卡片（几乎不可见的贴地感）
  - `--sh-2`：hover 抬升、Toast、下拉
  - `--sh-3`：模态框 / 抽屉
  - 明暗两套值已在 theme.css 内按 `prefers-color-scheme` 覆盖。
- 动效：`--dur-1: 120ms`（hover/颜色）、`--dur-2: 180ms`（进入/淡入）、`--dur-3: 240ms`（模态、抽屉）；缓动 `--ease: cubic-bezier(.2,.8,.2,1)`、`--ease-out: cubic-bezier(.16,1,.3,1)`。**只动画 `opacity` 与 `transform`**，位移不超过 8px，不缩放布局容器。`prefers-reduced-motion: reduce` 已在 theme.css 兜底。

### 2.5 明 / 暗两套变量

机制：全部变量声明在 `:root`（浅色），暗色只在 `@media (prefers-color-scheme: dark)` 里**重声明同名变量**——因此页面组件样式只写一次，两种主题自动生效。禁止用 JS 切主题、禁止 `[data-theme]` 属性方案、禁止给 `body` 写死 `background: #fff`（会吃掉暗色）。theme.css 已设置 `color-scheme: light/dark` 让原生控件跟随。变量对应关系见 §2.1 三个表格（浅色列 / 暗色列）。

---

## 3. 组件规范（尺寸 + 状态，可直接照写）

通用：所有可点击元素最小命中区 **≥ 40×40**（移动端 44），`:focus-visible` 用 `outline: 2px solid var(--primary); outline-offset: 2px;`（theme.css 已全局提供，组件勿再覆盖成 `outline:none`）。

### 3.1 顶部导航
- 高度 `--nav-h: 56px`，`position: sticky; top: 0`，底 `1px solid var(--border)`，背景 `var(--surface)`（不要半透明毛玻璃）。
- 结构：左 = logo（内联 SVG，高 24px）+ 品牌名（16px/600）；中/左二 = 导航项；右 = 用户名（14px `--text-secondary`）+ 退出按钮。
- 导航项：高 32px，padding `0 12px`，圆角 `--r-sm`，14px/500，`--text-secondary`；hover = `--surface-hover` + `--text`；当前页 = `--primary-tint` 底 + `--primary-text` 字 + `aria-current="page"`。
- 移动端（≤768px）：logo 保 24px，导航项收成横向可滚动条（`overflow-x:auto`，隐藏滚动条），用户名隐藏只留头像。

### 3.2 页面容器
- `max-width: var(--container-max) /*1040*/`，`margin: 0 auto`，`padding: 0 var(--container-pad) /*24*/`；移动端 16。
- 页头区：H1（24–32px/700）+ 一行描述（14px `--text-secondary`，最宽 64ch）+ 右侧操作按钮；下方 `--sp-7`(32) 间隔进入内容。
- 内容分组用「卡片」或「带分隔线的区块」二选一，不混用。

### 3.3 卡片
- 底 `--surface-raised`，边框 `1px solid var(--border)`，圆角 `--r-lg`(16)，内边距 `--sp-6`(24)（移动端 16），阴影 `--sh-1`。
- 卡片头：16px/600 标题 + 可选右侧小操作（文字型按钮 13px）；头与内容间距 `--sp-4`。
- 可点击整卡：hover `--sh-2` + `--border-strong`，`transition: box-shadow/transform var(--dur-1)`；静态信息卡**不加** hover 效果。

### 3.4 表单字段（含 focus-visible 与错误态）
- label：`<label for="ID">`，13px/600，`--text`，下间距 8；必填可选标记用 `--text-tertiary` 的 `(可选)` 反向标注。
- 输入框：高 40（桌面）/ 44（移动端与登录页）；padding `10px 12px`；字号 14（移动端 16，防 iOS 缩放）；底 `--surface-raised`，边框 `1px solid var(--border-strong)`，圆角 `--r-sm`；文字 `--text`，placeholder `--text-disabled`。
- focus：`border-color: var(--primary)` + `box-shadow: 0 0 0 3px var(--primary-tint)`，**不要**去掉 outline 却不给替代环。
- 错误态：`border-color: var(--danger)` + `box-shadow: 0 0 0 3px rgba(179,38,30,.12)`，`aria-invalid="true"`，字段下方 12px 危险色行（内联 SVG 图标 + 文案），`aria-describedby` 指到该行。**错误行占位固定**（成功时用同高 12px 辅助文案或 `visibility:hidden`），避免提交时布局跳动。
- 禁用/只读：底 `--surface`，字 `--text-disabled`，`cursor: not-allowed`，边框 `--border`。
- 密码字段右侧 20px 内联 SVG 眼睛图标（切换 `type`），`aria-label="显示密码"`，图标按钮 32×32。
- 验证码行：输入框 `flex:1` + 图片/数字按钮 40×40 并列，gap 12。
- 一组字段整体报错时用页内 Alert（§3.7 语义色）而不是逐字段红，除非已知字段。

### 3.5 按钮
| 类型 | 高度 | 圆角 | 底 / 字 | hover | active | disabled |
|---|---|---|---|---|---|---|
| 主按钮 primary | 40（登录 CTA 44） | `--r-full` | `--primary` / `--on-primary`（**黑字**）700 | `--primary-hover` | `--primary-active` | `--primary-disabled` / `--on-primary-disabled` |
| 次按钮 secondary | 40 | `--r-md` | 透明 / `--text`，边框 `1px --border-strong` | `--surface-hover` | `--surface-active` | 透明，字 `--text-disabled` |
| 文字按钮 ghost/tertiary | 32 | `--r-sm` | 透明 / `--primary-text` 600 | `--primary-tint` | `--primary-tint-strong` | 字 `--text-disabled` |
| 危险按钮 danger | 40 | `--r-md` | `--danger` / `#FFFFFF` | `--danger-hover` | `--danger-active` | 40% 不透明 + `disabled` |
- 主按钮满宽用于登录/保存/确认；卡片内并排时主按钮左、次按钮右、间距 8。
- 加载中：`disabled` + 文案换成「保存中…」，不许只换菊花不换状态；`aria-busy="true"`。
- 所有按钮 `transition: background-color/color var(--dur-1) var(--ease)`。

### 3.6 页签（登录/注册、admin 面板）
- 容器：底 `1px solid var(--border)`，`display:flex`，gap 24，可横向滚动（移动端）。
- 页签：高 40，14px/600，`--text-secondary`；hover `--text`；激活 `--text` + `border-bottom: 2px solid var(--primary)` + `margin-bottom:-1px`；**不许**只靠颜色区分（必须有下划线）。
- 语义：`role="tablist"` / `role="tab" aria-selected` / `role="tabpanel"`，左右方向键切换；**已有 `tab` 类名和 `id` 保持不动**（见 §6）。

### 3.7 Alert / 语义条
- 高 ≥ 40，padding `12px 16px`，圆角 `--r-md`，左侧 3px 语义色带（`--danger`/`--success`/`--warn`/`--info`），底用对应 tint，文字用对应深色（浅底深字），首行 14px/600 标题 + 次行 13px 说明。
- 位置：表单上方或页面顶部；登录失败必须出现在卡片内、主按钮上方。

### 3.8 Toast
- `position: fixed; right: 24px; bottom: 24px; z-index: var(--z-toast)`；宽自适应，`max-width: 360px`，最小高 44，padding `12px 16px`，圆角 `--r-md`，底 `--surface-raised`（暗色下 `#2A2A2A`），边框 `1px --border`，阴影 `--sh-2`。
- 内容：16px 语义色图标 + 14px 文案（单行，可换行到两行）+ 可选 13px 文字动作 + 24px 关闭图标；多条垂直堆叠 gap 8。
- 行为：进入 `opacity 0→1` + `translateY(8px→0)` 180ms `--ease-out`；**4000ms** 自动消失；悬停暂停计时。
- 无障碍：容器 `role="status" aria-live="polite"`（错误用 `role="alert"` 或 `aria-live="assertive"` 另建一个节点），页面 `visibilitychange` 隐藏时把 `aria-live` 设 `off`。
- 现有 `#toast` 元素与既有展示函数**不能改名**，只换样式与位置。

### 3.9 表格（admin 三张表）
- 外层包一个 `overflow-x:auto` 的滚动容器（移动端横滑，不挤压列宽）。
- 表头：13px/600，`--text-secondary`，底 `--surface`，`scope="col"`，高 40，不吸顶（列表多时 sticky 到导航下）。
- 数据行：高 48，底 `--surface-raised`，底边 `1px solid var(--border-subtle)`；hover `--surface-hover`；数字列右对齐 + `tabular-nums`；ID/邮箱等用 `--font-mono` 13px。
- 单元格 padding `12px 16px`；长文本 `text-overflow: ellipsis` + `title` 属性。
- 行内操作：文字型按钮，13px/600，`--primary-text`；危险操作（封禁/删除）用 `--danger`，并在确认模态里二次确认。

### 3.10 分页
- 高 32 按钮，圆角 `--r-sm`，边框 `1px --border`，底 `--surface-raised`，14px；hover `--surface-hover`；当前页 `--primary-tint` 底 + `--primary-text` 字 + `aria-current="page"`；禁用项 40% 不透明 + `disabled`。
- 布局：左「共 N 条 · 第 X/Y 页」（13px `--text-secondary`），右侧 `上一页 [1][2][3] 下一页`，gap 4；移动端只留 `上一页/下一页` + 页码省略成「2/9」。
- `#user-pagination` `#log-pagination` `#session-pagination` 与 `pagerGo` 保持不变。

### 3.11 空状态
- 容器：padding `48px 24px`，垂直居中，`text-align:center`。
- 结构（三原则）：内联 SVG 图标 48px（`--text-disabled`，纯路径、48×48 视框）→ 16px/600 标题（说明状态，例如「暂无授权应用」）→ 14px `--text-secondary` 说明（最宽 42ch）→ 一个主按钮或文字链接（行动入口）。
- 表格空：直接替换 tbody 内容为一个跨列的 div，**不要**留空表体；同时保留表头以免页面跳动。
- 加载态：3 行 12px 高灰条 + `animation: pulse 1.2s infinite`（`prefers-reduced-motion` 时静止），不设计花哨骨架屏。

### 3.12 徽章 / 封禁状态
- 徽章：高 22，padding `0 8px`，圆角 `--r-full`，12px/600，点状前缀 6px（可选）。
- 映射：正常/启用 = success（tint 底 + 深色字）；未激活/未知 = neutral（`--surface` + `--text-secondary`）；已封禁/失败 = danger（`--danger-tint` + `--danger`）；锁定/待处理 = warn。
- 封禁视觉强化：该用户行头像 `filter: grayscale(1)` + 徽章「已封禁」，操作区显示「解封」而不是「封禁」；不要整行变红。

### 3.13 头像与占位
- 尺寸：导航 28，列表 40，详情 64，个人中心 96；统一 `--r-full`，`object-fit: cover`。
- 无头像：初始字（昵称/邮箱首字母，大写）+ 底 `--n-200`（暗色 `--n-700`）+ 字 `--n-700`（暗色 `--n-100`），字号 = 直径 × 0.4，600 字重。
- 加载中占位：同尺寸圆形，底 `--surface-hover`，1.2s pulse；**不许用灰色图片文件**（禁外链图片）。
- 上传区：虚线 `1px dashed var(--border-strong)`，圆角 `--r-md`，padding 24，hover/focus `--primary` 边框；`#avatar-preview` `#avatar-file` `#avatar-upload-area` 等 id 不动。

### 3.14 模态框
- 遮罩 `rgba(0,0,0,.5)`；面板 `max-width: 480px`，宽 `calc(100% - 32px)`，底 `--surface-raised`，圆角 `--r-lg`，padding 24，阴影 `--sh-3`，`z-index: var(--z-modal)`。
- 结构：标题 16/600 → 正文 14 `--text-secondary` → 底部右对齐按钮（次按钮 + 主/危险）。Esc 关闭，打开时焦点进入第一个可聚焦元素，关闭后回到触发按钮。
- 现有 `#modal` `#user-modal` 及 `modal-confirm|cancel` 等 id 不动。

---

## 4. 响应式（只保留两个断点：768 / 480）

> **测试硬依赖**：`test/profile.js` 直接断言 `index.html` 源码包含字面串 `@media (max-width: 768px)` 与 `@media (max-width: 480px)`。所以 `index.html` 的 `<style>` 里**必须保留这两条原样写法**（不要写成 `max-width:767px`、不要只放在外部 css 里），移动端规则写在这两个块的内部。

### 768px 及以下（平板 / 大手机）
- 容器 padding 24 → 16；页头 H1 32 → 24，描述 14 保留。
- 顶部导航：导航项变横向可滚动；用户名隐藏、保留头像与退出图标按钮。
- 卡片：多列（标签/值两列、应用卡 2 列）→ 单列；卡片 padding 24 → 16；卡片内按钮可换行。
- 表格：外层横向滚动；操作列 sticky 右侧（`background: var(--surface-raised)`）；或按 §3.9 的移动卡片化方案（若采纳，行高 ≥ 56）。
- 编辑资料模态：宽度贴合 `calc(100% - 32px)`，内部两列 → 单列。
- Toast：`right: 16px; bottom: 16px; max-width: calc(100% - 32px)`。

### 480px 及以下（手机）
- 一切单列；主按钮**满宽**（登录/保存/注册），次级操作放按钮下方居中或右对齐。
- 登录页：卡片去掉边框与阴影，直接铺在 `--bg` 上，宽度 100%，padding 16；logo 高度 56–64（矢量化后 SVG 直接缩放）；输入框高 44，字号 16。
- 页签：`overflow-x:auto` + `scroll-snap-type: x mandatory`，每个 tab 最小宽 88px；不换行。
- 表格：整表改为纵向卡片列表（每行一张小卡：主标题一行 + 键值行 12px），分页只留「上一页/下一页 + 第 X/Y 页」。
- 统计卡（admin 四个 stat）：2×2 网格，字号 24 → 20。
- 头像 96 → 72；个人中心资料编辑按钮满宽。
- 分页按钮 32 → 36（可达性），间距 4 → 6。

---

## 5. 可访问性（实现时逐条自检）

1. **对比度 AA**：正文 ≥ 4.5:1，大字（≥24px 或 ≥18.66px/700）与图标/边框 ≥ 3:1。已实测：`--text`/`--text-secondary`/`--text-tertiary` 在各自底上全部 ≥ 5.3；`--on-primary` 黑字在绿底 7.24。**禁止**绿底白字（2.59）。
2. **focus 环**：`outline: 2px solid var(--primary); outline-offset: 2px`，只在 `:focus-visible` 生效；键盘 Tab 顺序 = DOM 顺序，不设 `tabindex>0`；模态内做焦点陷阱、Esc 关闭、关闭后回焦。禁止 `outline: none` 无替代。
3. **label 关联**：每个 `input/select/textarea` 有 `<label for>`（`<label>` 包裹亦可）；placeholder 不作标签；错误行通过 `aria-describedby` 关联，错误字段加 `aria-invalid="true"`。
4. **aria-live**：Toast 容器 `role="status" aria-live="polite"`（必须存在且常驻 DOM，不要临时创建节点），错误提示用 `aria-live="assertive"`；页面 `hidden` 时切换 `aria-live="off"`。
5. 表格 `scope` 与 `caption`（可用 `.sr-only` 视觉隐藏）；分页 `aria-current="page"`；页签 trio 角色齐全并支持方向键。
6. 图标一律内联 SVG + `aria-hidden="true"`（纯装饰）或 `role="img"` + `<title>`（有意义）；纯图标按钮必须 `aria-label`。
7. 焦点/悬停不只靠颜色传达状态（下划线、图标、文案至少两个通道）。
8. 键盘可达：表格行内操作、关闭按钮、上传区（用 label 关联 file input，或 `tabindex="0"` + Enter/Space）。
9. 尊重 `prefers-reduced-motion`（theme.css 已兜底），不做自动轮播/自动聚焦滚动。
10. `lang="zh-CN"` 保留在每个 `<html>` 上；页面 `<title>` 保留原关键词（如「个人中心」）。

---

## 6. 硬约束（违反即返工）

**允许**：纯手写 CSS（`<style>` + 一个 `/css/theme.css`）、原生 JS（`<script>` 内联或同页 `<script>` 块）、内联 SVG。**禁止**：外部字体（`@font-face` 拉网络字库、Google Fonts）、任何 CDN/外链 JS/CSS、外部图片（`<img src="http…">`、`url(http…)`、base64 大图当装饰）、CSS 预处理器、打包器、图标字体库、动画库。

**绝对不许改动的 API 契约**：
- `fetch('/api/...')` 的路径、方法、请求体字段、响应字段读取逻辑。
- 所有 `id="…"`（脚本与测试都按 id 取节点）。现有 id 一览：
  - login：`account` `password` `code` `nickname` `email-code` `nickname-group` `reg-account` `reg-password` `reg-nickname` `reg-email` `password-form` `code-form` `register-form` `login-code-btn` `login-password-btn` `send-code-btn` `register-btn` `login-captcha` `login-captcha-q` `login-captcha-a` `register-captcha` `register-captcha-q` `register-captcha-a` `message`
  - index：`avatar` `avatar-file` `avatar-preview` `avatar-upload-area` `avatar-hint` `profile-header` `profile-desc` `profile-meta` `nickname` `edit-profile-btn` `edit-modal` `edit-profile-pane` `edit-password-pane` `edit-nickname` `edit-email` `current-password` `new-password` `confirm-password` `edit-save-profile` `edit-save-password` `edit-cancel` `edit-password-cancel` `modal` `modal-title` `modal-desc` `modal-confirm` `modal-cancel` `apps-list` `logout-btn` `toast`
  - admin：`login-view` `admin-view` `login-form` `login-btn` `login-message` `account` `password` `captcha-q` `captcha-answer` `captcha-refresh` `toast` `user-keyword` `user-search-btn` `log-user-id` `log-search-btn` `user-tbody` `log-tbody` `session-tbody` `detail-session-tbody` `detail-log-tbody` `user-status` `user-pagination` `log-pagination` `session-pagination` `panel-users` `panel-logs` `panel-sessions` `stat-users` `stat-today` `stat-sessions` `stat-logs` `navbar-user` `user-modal` `user-modal-close` `user-modal-cancel` `user-detail-grid` `detail-session-count` `logout-btn`
- 内联事件函数名（HTML 里 `onclick="…"` 引用的全局函数必须同名存在）：`banUser` `unbanUser` `unlockUser` `deleteUser` `resetPassword` `openUserDetail` `revokeApp` `revokeSession` `pagerGo`。
- 测试断言依赖的字面串（**必须原样保留**）：
  - `index.html`：`个人中心`、`已授权应用`、`UID`、`撤销授权`、`viewport`、`@media (max-width: 768px)`、`@media (max-width: 480px)`
  - `login.html`：`Azapp`、`tab`（类名/选择器里的 tab 系列）、`getRedirectUrl`、`viewport`
  - 所有页面：`<html lang="zh-CN">`、`<meta name="viewport" …>`
- 服务端已配 CSP：`img-src 'self' data:`、`style-src 'self' 'unsafe-inline'`、`script-src-attr 'unsafe-inline'`（`onclick` 才不被拦）。**不要**为了「安全」把内联 `onclick` 改写成 `addEventListener` 或外置脚本——`test/verify-server.js` 会检查 `scriptSrcAttr` 与 onclick 的共存前提；改页面时保持现状即可。
- 主页位图 logo 换成内联 SVG 时：`viewBox` 固定、`height: 24px`（导航）/ 56–64px（登录页 hero）、`fill: currentColor` 或品牌绿、无 `<filter>`/阴影/位图内嵌；不得引入外部文件。

**规范落地顺序建议**：`theme.css` → 公共骨架（导航/容器/卡片/按钮/字段）→ 各页组件 → 移动端两条断点 → 键盘走查（Tab/Enter/Esc/方向键）→ 暗色模式目视检查（系统切暗色，确认没有写死 `#fff` 的残留）。

---

## 7. 每页骨架（给四个实现者的落点）

- **login.html**：居中 420px 卡；品牌标题（32/700，左对齐）+ 副标题；页签「密码登录 / 验证码登录 / 注册」（§3.6，保留 `tab` 类）；字段三段式；主按钮满宽 44px 黑字绿底；失败用卡内 Alert；底部一行「返回个人中心」文字链接。移动端去卡片边框铺满屏。
- **index.html**：顶部导航 + 96px 头像卡（左头像右昵称/UID/邮箱，编辑按钮右上）→「已授权应用」列表（每项：应用名 16/600 + client_id 等宽 12 + 撤销授权文字按钮，hover 抬升 `--sh-2`）→ 空状态按 §3.11；编辑资料/改密码用模态（§3.14）。
- **admin.html**：登录态两屏（`login-view` / `admin-view`）；登录卡同 login 规范（含验证码行）；登录后 4 个统计卡 2×2/4 列 + 三个页签面板（用户/日志/会话），每面板 = 搜索行 + 表格 + 分页 + 空状态；状态列用徽章（§3.12），行内操作用文字按钮。
- **apps.html / api-docs.html**：左窄导航（≥768 固定 220px，<768 折叠为顶部横滑）+ 右内容，正文最大 72ch；代码块 `--font-mono` + `--surface` 底 + `--r-md`；接口用「方法徽章 + 路径」两列；复制按钮为文字型（`copy` 后 toast 提示）。

---

## 8. 视觉关键词（给评审用，5 个词）

**中性克制 / 单列左对齐 / 一根绿线 / 边框分层 / 静默动效**

反例关键词（出现即打回）：渐变、玻璃拟态、霓虹发光、彩色卡片堆叠、圆角 + 阴影双开、多种强调色。

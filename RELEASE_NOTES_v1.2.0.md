# v1.2.0 — 全站视觉重设计 + 矢量 logo

本次为纯前端视觉重构，后端接口契约、鉴权行为、测试基线全部保持不变。

## 新增

- **设计体系**：引入 `design/DESIGN-BRIEF.md`（20 条真实产品案例提炼）与 `public/css/theme.css`（188 行、92 个 token），提供明暗两套主题（`prefers-color-scheme`）、字号阶、间距 4px 网格、三档阴影与动效时长。
- **矢量 logo**：从 git 历史取回已删除的位图原件，按实测几何（cap 253 / 12° 斜切 / 主笔比 0.285）重绘为
  `public/icon.svg`（1647 B，单 path）、`icon-dark.svg`（暗色 fill `#EDEDED`）、`mark.svg`、`favicon.svg`。
  不再依赖 `*.png`（该类文件被 `.gitignore` 排除，无法入库）。
- **API 文档页改版**：220px 粘性目录 + 32 个端点按 auth/oauth/clients/admin 分组折叠。

## 改动

- `login.html`：左右分栏（400px 品牌区 + 表单区），页签绿下划线，内联错误改用原生 `:user-invalid`（零 JS），绿底一律配近黑字（白字压 `#1DB954` 仅 2.59:1，黑字 7.24:1）。
- `index.html`：56px sticky 导航、左对齐 H1、96px 头像卡、UID 药丸、带插图的空状态、异步 toast。
- `admin.html`：侧边分组导航 + 4 张统计卡 + token 化表格/徽章/空状态；危险操作改自定义二次确认；补齐日志 `ACTION_LABELS`（真实 action 覆盖 29 项）。
- `apps.html` / `api-docs.html`：与全站同一套 token；修正导航字标被压进 24×24 造成的横向变形。
- 四页补齐 logo 暗色源（`<picture>` + `icon-dark.svg`），修正 ≤768 登录页品牌条下方多余空白带。

## 修复

- 管理后台操作日志「操作」列显示原始英文 key、时间列折行。
- `admin` 测试改用动态空闲端口（原先写死 3998，会被其他项目的孤儿进程占用，导致就绪检查打到别人的服务器）。

## 验证

- `npm test` **184 条断言全绿**（functional 29 / oauth 39 / profile 34 / avatar 14 / split 20 / admin 35 / regression 13）。
- 契约零退化：`id`（index 31、admin 45）、`onclick`（10→10，函数名与顺序一致）、`fetch`（7/18 处）、请求体、`@media 768/480` 断点逐一核对。
- 浏览器逐页目视（CDP 强制视口，非 `--window-size`）：明/暗 × 1280/768/430，无破图、无横向溢出、无文字裁切。
- 硬约束：页面内硬编码 hex = 0，未定义 `var(--*)` = 0，外部资源引用 = 0。

## 已知限制

- GitHub Release 需先 `gh auth login` 或设置 `GH_TOKEN`，然后：
  `gh release create v1.2.0 --repo Azapp888/AzLogin --notes-file RELEASE_NOTES_v1.2.0.md`
  （原 `chapp-666/AzLogin` 已重定向到 `Azapp888/AzLogin`，建议同步更新 `git remote` 与 `AGENTS.md`。）
- `public/mark-sharp.svg` 因五页零引用且纯黑单色在深色 UI 不可见，已于 7fa31a5 移除；favicon 仍用绿底白 A。
- `apps.html` 依赖 `localStorage.azapp_token`，但全站无写入点，未登录态常显「请先登录」（既有设计问题，未在本次范围）。
- 邮箱模板仍读 `public/icon.png`（`utils/image-to-base64.js`），该文件不存在，邮件内 logo 为空。

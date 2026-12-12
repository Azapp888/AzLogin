# 给 Agent 的仓库规则

## git：改完就自动上库，不用等提醒

每次完成代码修改后，按顺序做完，不询问：

1. `git add -A` 并提交。提交信息用约定式前缀（`feat:` / `fix:` / `chore:` / `docs:` / `refactor:` / `test:`），正文列关键改动。
2. 推到**所有**远端，一个都别漏：
   - `atomgit` → `https://atomgit.com/Azapp_/AzLogin.git`
   - `origin` → `https://github.com/chapp-666/AzLogin.git`
3. 分支不一致时不要强推覆盖：本地当前分支推同名分支；远端主干与本地不同则推一个新分支（如 `feat/<主题>-<日期>`）并在输出里说明。
4. `core.hooksPath` 已指向 `.githooks`，`post-commit` 钩子会自动把提交推到全部远端。提交后用 `git ls-remote --heads <remote>` 核对远端 SHA 是否等于本地 `git rev-parse HEAD`，不一致就手动补推。
5. 单个远端网络失败不影响本地提交；重试一次后仍失败就明确写出「未推送 + 原因 + 下次重试命令」。

## release：有就发，不用问

- 版本号变化（`package.json` 的 `version`）或积累了一批用户可见改动 → 打 tag 并发布 release：`v<version>`。
- Release 正文从提交历史归纳：新增 / 修复 / 破坏性变更。
- GitHub 用 `gh release create v<version> --notes-file <文件>`（需 `gh auth login` 或 `GH_TOKEN`）；AtomGit 用网页或开放 API 的发版接口，token 从环境变量取，不写进仓库。
- 远端不可达时不打空 tag，记下待发版本，等网络恢复补发。

## 不要提交的东西

`.env`、`*.db`、`logs/`、`*.log`、`data/*.json`、`test/test-data/`、`public/uploads/`、`.agent-teams/`、媒体文件（png/jpg/mp4/zip/apk 等，见 `.gitignore`）。

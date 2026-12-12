# v1.1.0

## 新增

- **JWT 令牌吊销**：新增 `models-json/TokenRevocation.js`，配合 `utils/jwt.js` 校验，登出与改密后旧 access/refresh token 立即失效。
- **统一鉴权与 scope 校验**：`utils/auth-guards.js`、`utils/oauth-scopes.js`，各后端（JSON / SQLite / MySQL）共用同一套守卫。
- **上传安全**：`utils/image-sniff.js` 按文件头嗅探类型，阻断伪装扩展名上传。
- **在线接口文档**：`openapi.yaml` + `public/api-docs.html`。
- **一键启动**：`start-all.js`。
- **校验与回归脚本**：`test/verify-auth.js`、`verify-admin.js`、`verify-backends.js`、`verify-jwt.js`、`verify-oauth.js`、`verify-server.js`、`test/regression.js`。
- **审计文档**：`AUDIT-REPORT.md` 与 `audit/` 全量清单（core / models / oauth-api / routes / security / tests / ui）。

## 修复

- `middleware` 鉴权链（`auth`、`auth-json`、`auth-sqlite`、`admin-auth`）统一加固，补齐越权与未授权访问防护。
- OAuth 授权码与客户端模型逻辑修正：scope 校验、授权码生命周期、客户端凭据处理。
- 前后端各服务入口（`server.js`、`server-json.js`、`server-sqlite.js`、`server-frontend.js`）对齐安全中间件。
- 测试用例（`test/admin.js`、`avatar.js`、`functional.js`、`split.js`）跟随接口行为更新。

## 工程

- 新增 `.githooks/post-commit`：提交后自动推送到所有远端（atomgit / origin），失败不阻塞提交。
- `AGENTS.md` 约定 agent 改完即提交、即推送、有版本即发 release。
- `.gitignore` 忽略 `.agent-teams/` 本地状态。

## 破坏性变更

- 无。接口路径与返回结构保持兼容；新增字段与校验仅收紧安全边界。

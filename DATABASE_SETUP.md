# 数据库设置指南

> 先看这里：项目有**三套存储实现**，只有 JSON 版开箱即用。下面的 MySQL 步骤只对 `server.js` 有效。

| 入口 | 存储 | 需要做的准备 |
|---|---|---|
| `server-json.js` | JSON 文件（`DATA_DIR`，默认 `data/`） | 无。`data/*.json` 运行时自动创建 |
| `server-sqlite.js` | SQLite | `npm i better-sqlite3`（只声明在 `optionalDependencies`，默认不装） |
| `server.js` | MySQL | 建库 + 执行 `database_schema.sql` + 跑迁移 |

### SQLite 版（`server-sqlite.js`）

```bash
npm i better-sqlite3        # 原生模块,需要本机编译工具链
node server-sqlite.js       # 未安装时启动即报错,并给出三条替代路径的提示
```

数据库文件位置优先级：`DB_PATH` → `DATA_DIR/azapp_auth.db`（自动建目录）→ 项目根 `azapp_auth.db`。
`*.db` / `*.db-wal` / `*.db-shm` 已在 `.gitignore` 里，不要提交。

### 管理员初始化（三套存储通用要求）

管理员身份只看 `users.role`，`ADMIN_ACCOUNTS` 已废弃：

```sql
-- MySQL / SQLite
UPDATE users SET role = 'admin' WHERE account = '你的账号';
```

```bash
# JSON 版
node -e "const fs=require('fs');const p='data/users.json';const u=JSON.parse(fs.readFileSync(p));u.find(x=>x.account==='你的账号').role='admin';fs.writeFileSync(p,JSON.stringify(u,null,2))"
```

### 从 JSON 版迁移到 MySQL/SQLite 时的两个坑

1. **`owner_id`**：JSON 的 `data/clients.json` 里有 `owner_id`（OAuth 客户端属主）；迁移后该列必须有值，
   否则客户端的属主校验会把所有人都判成非属主（一律 404）。`data/*.json` 在 `.gitignore` 内，
   新环境需要按迁移说明补字段，不能指望仓库里有现成数据。
2. **`password_hash IS NULL`**：纯邮箱验证码注册的账号没有密码哈希。迁移时保留 `NULL` 即可，
   密码登录会提示「该账号未设置密码，请使用邮箱验证码登录」；不要写成 `''` 或占位串，否则会变成"可登录的未知密码"。

### JSON 存储的并发上限

JSON 版（`models-json/db.js`）的写操作走**跨进程文件锁 + 原子写**（唯一临时文件 → fsync → rename）：
单个集合的读-改-写不会与其它进程交错，也不会写出半个文件；解析失败的损坏文件会明确报错（5xx）而不是被当成空集合。
但整份文件仍是全量重写，集合很大时写入开销随规模上升；高写入量的多实例部署仍建议改用 SQLite/MySQL。

## 问题分析

当前错误：`ECONNREFUSED ::1:3306` - 无法连接到MySQL数据库

## 解决步骤

### 1. 检查MySQL是否安装

在PowerShell中运行：
```powershell
mysql --version
```

如果没有安装MySQL，请先下载安装：https://dev.mysql.com/downloads/mysql/

### 2. 启动MySQL服务

在PowerShell中以管理员身份运行：
```powershell
# 查看MySQL服务状态
Get-Service -Name MySQL*

# 启动MySQL服务（如果已安装但未运行）
Start-Service -Name MySQL80  # 或 MySQL57，取决于版本

# 如果服务名不对，查看所有服务
Get-Service | Where-Object {$_.DisplayName -like "*MySQL*"}
```

### 3. 配置MySQL连接

编辑 `.env` 文件，确认数据库配置：
```env
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=你的MySQL密码
DB_NAME=azapp_auth
```

### 4. 创建数据库

打开MySQL命令行或使用MySQL Workbench：
```sql
CREATE DATABASE azapp_auth CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

或在PowerShell中运行：
```powershell
mysql -u root -p
# 输入密码后，执行上面的SQL语句
```

### 5. 导入表结构

在项目目录运行：
```powershell
mysql -u root -p azapp_auth < database_schema.sql
```

### 6. 执行迁移（按顺序）

`database_schema.sql` 只包含建表语句；字段增补在 `migrations/` 下，必须按文件名顺序执行：

```powershell
# 1) users 表补 birthday / gender(幂等,重复执行会跳过已存在的列)
mysql -u root -p azapp_auth < migrations/add_user_birthday_gender.sql
```

> 该迁移内部先查 `information_schema` 再决定是否 `ALTER TABLE`，
> 因此可以安全地重复执行（MySQL 8 不支持 `ADD COLUMN IF NOT EXISTS`）。
> 若跳过这一步，`models/User.js` 的注册 INSERT 会因缺列直接 500。

### 7. 重启应用

重启服务器使配置生效。

> 提醒：MySQL 入口 `server.js` 目前只挂载 `/api/auth`，
> OAuth / 应用管理 / 管理后台只在 JSON 版（`server-json.js`）中提供。

## Windows MySQL快速设置

### 使用Chocolatey安装（推荐）
```powershell
# 安装Chocolatey（如果没有）
Set-ExecutionPolicy Bypass -Scope Process -Force; [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072; iex ((New-Object System.Net.WebClient).DownloadString('https://community.chocolatey.org/install.ps1'))

# 安装MySQL
choco install mysql
```

### 使用MySQL Installer
1. 下载：https://dev.mysql.com/downloads/installer/
2. 运行安装程序
3. 选择"Developer Default"安装类型
4. 设置root密码（请记住这个密码！）
5. 完成安装

## 验证安装

安装完成后，运行以下命令验证：
```powershell
mysql -u root -p
# 输入密码后应该能进入MySQL命令行
```

然后执行：
```sql
SHOW DATABASES;
```
如果看到 `azapp_auth` 数据库，说明设置成功！

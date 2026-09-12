# 数据库设置指南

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

### 6. 重启应用

重启服务器使配置生效。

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

# Azapp统一用户中心 - 部署说明

## 一、系统架构概述

本系统采用**共享Cookie + 统一认证服务**的方式实现跨站登录态共享，主要特点：

- **单一数据库**：所有用户数据集中存储在同一个MySQL数据库中
- **统一认证服务**：独立的认证服务处理所有登录、注册、会话管理
- **跨域Cookie**：通过父域名Cookie实现双站点间的会话共享
- **邮箱验证码登录**：支持邮箱验证码一键注册/登录

## 二、数据库表结构

### 核心表说明

1. **users** - 用户主表（全局唯一）
   - 存储用户核心信息：账号、加密密码、昵称、头像等
   - 账号、邮箱、手机号均有唯一索引，确保全局唯一性

2. **sessions** - 会话表
   - 管理所有站点的登录会话
   - 通过session_token和refresh_token双令牌机制
   - 记录登录设备、IP、站点等信息

3. **user_logs** - 操作日志表
   - 记录用户所有关键操作（注册、登录、修改资料等）
   - 便于审计和安全分析

4. **site_config** - 站点配置表
   - 管理接入的站点信息

5. **email_verifications** - 邮箱验证码临时表
   - 存储邮箱验证码和过期时间
   - 防止恶意刷取，限制发送频率

## 三、跨站登录态实现方案

### 方案核心：父域名Cookie共享

#### 前提条件
- 两个站点必须使用**相同的父域名**，例如：
  - Azapp主站：`azapp.example.com`
  - AzKpop附属站：`azkpop.example.com`
  - 统一认证服务：`auth.example.com`

#### 实现原理
1. Cookie的`domain`属性设置为父域名（`.example.com`）
2. 所有子域名都可以访问该Cookie
3. 两个站点都向统一认证服务验证会话

### Cookie配置说明

在`.env`文件中配置：

```env
# Cookie父域名（关键配置！）
COOKIE_DOMAIN=.your-domain.com

# 生产环境必须设置为true
COOKIE_SECURE=true

# SameSite策略：lax（推荐）或none（需配合Secure）
COOKIE_SAME_SITE=lax
```

### 各站点集成方式

#### 1. 统一认证服务部署
- 独立部署在 `auth.your-domain.com`
- 处理所有认证相关请求
- 登录页面访问：`/login`

#### 2. Azapp主站集成
- 前端页面直接调用认证服务API
- 请求时携带`X-Site: azapp`请求头标识站点
- 通过Cookie自动传递会话令牌

#### 3. AzKpop附属站集成
- 与主站完全相同的集成方式
- 请求时携带`X-Site: azkpop`请求头
- 共享同一套Cookie，实现一处登录全平台通行

### 数据同步机制

- **实时同步**：由于使用同一数据库，用户修改昵称/头像后，两个站点立即生效
- **无需额外同步**：不存在数据不一致问题

## 四、邮件SMTP配置

### QQ邮箱配置教程

1. **登录QQ邮箱**
   - 访问 https://mail.qq.com

2. **开启SMTP服务**
   - 进入「设置」→「账户」
   - 找到「POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV服务」
   - 开启「POP3/SMTP服务」和「IMAP/SMTP服务」

3. **获取授权码**
   - 开启SMTP服务后，点击「生成授权码」
   - 按照提示发送短信验证
   - 复制获取到的授权码（16位字符）

4. **配置环境变量**
   ```env
   SMTP_USER=your_qq_number@qq.com
   SMTP_PASS=your_authorization_code
   ```

### 163邮箱配置教程

1. **登录163邮箱**
   - 访问 https://mail.163.com

2. **开启SMTP服务**
   - 进入「设置」→「POP3/SMTP/IMAP」
   - 开启「POP3/SMTP服务」和「IMAP/SMTP服务」

3. **获取授权码**
   - 开启服务后，点击「新增授权码」
   - 设置授权密码并记住

4. **配置环境变量**
   ```env
   SMTP_USER=your_email@163.com
   SMTP_PASS=your_authorization_code
   ```

### 邮件模板

系统自带简洁美观的邮件模板：
- 标题：【ACAPP 账号验证码】
- 内容包含6位验证码
- 有效期：5分钟
- 自动检测邮箱类型选择SMTP服务器

## 五、部署步骤

### 1. 环境准备

#### 数据库准备
```bash
# 创建数据库
CREATE DATABASE azapp_auth CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

# 导入表结构
mysql -u root -p azapp_auth < database_schema.sql
```

#### 配置文件
复制`.env.example`为`.env`并修改配置：

```env
# 数据库配置
DB_HOST=localhost
DB_PORT=3306
DB_USER=your_db_user
DB_PASSWORD=your_db_password
DB_NAME=azapp_auth

# JWT密钥（生产环境必须修改！）
JWT_SECRET=your-very-secure-secret-key-change-this-in-production

# 服务器端口
PORT=3000

# Cookie配置（关键！）
COOKIE_DOMAIN=.your-domain.com
COOKIE_SECURE=true
COOKIE_SAME_SITE=lax

# 站点域名配置
SITE_AZAPP_DOMAIN=https://azapp.your-domain.com
SITE_AZKPOP_DOMAIN=https://azkpop.your-domain.com

# 邮件SMTP配置
SMTP_USER=your_email@qq.com
SMTP_PASS=your_email_authorization_code
```

### 2. 安装依赖

```bash
npm install
```

### 3. 启动服务

```bash
# 开发环境
npm run dev

# 生产环境（推荐使用PM2）
npm install -g pm2
pm2 start server.js --name azapp-auth
```

### 4. 反向代理配置（Nginx示例）

```nginx
server {
    listen 443 ssl http2;
    server_name auth.your-domain.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

## 六、API接口文档

### 基础路径
`https://auth.your-domain.com/api/auth`

### 接口列表

| 方法 | 路径 | 说明 | 需要认证 |
|------|------|------|----------|
| POST | /register | 用户注册 | 否 |
| POST | /login | 用户登录 | 否 |
| POST | /send-code | 发送邮箱验证码 | 否 |
| POST | /login-with-code | 邮箱验证码登录/注册 | 否 |
| POST | /logout | 用户登出 | 是 |
| GET | /profile | 获取用户信息 | 是 |
| PUT | /profile | 更新用户资料 | 是 |
| PUT | /password | 修改密码 | 是 |
| POST | /refresh | 刷新会话 | 否 |
| GET | /check | 检查登录状态 | 否 |

### 请求示例

#### 发送邮箱验证码
```javascript
fetch('https://auth.your-domain.com/api/auth/send-code', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json'
    },
    body: JSON.stringify({
        email: 'user@example.com'
    })
})
```

#### 邮箱验证码登录/注册
```javascript
fetch('https://auth.your-domain.com/api/auth/login-with-code', {
    method: 'POST',
    credentials: 'include',
    headers: {
        'Content-Type': 'application/json',
        'X-Site': 'azapp'
    },
    body: JSON.stringify({
        email: 'user@example.com',
        code: '123456',
        nickname: '新用户昵称' // 新用户必填，老用户不需要
    })
})
```

#### 注册（密码方式）
```javascript
fetch('https://auth.your-domain.com/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: {
        'Content-Type': 'application/json',
        'X-Site': 'azapp'
    },
    body: JSON.stringify({
        account: 'testuser',
        password: '123456',
        nickname: '测试用户',
        email: 'test@example.com'
    })
})
```

#### 登录（密码方式）
```javascript
fetch('https://auth.your-domain.com/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: {
        'Content-Type': 'application/json',
        'X-Site': 'azapp'
    },
    body: JSON.stringify({
        account: 'testuser',
        password: '123456'
    })
})
```

#### 检查登录状态（各站点初始化时调用）
```javascript
fetch('https://auth.your-domain.com/api/auth/check', {
    credentials: 'include'
})
```

## 七、安全建议

1. **密码加密**：已使用bcrypt加密，无需额外处理
2. **HTTPS**：生产环境必须启用HTTPS
3. **JWT_SECRET**：使用强密钥，定期更换
4. **SQL注入防护**：使用参数化查询，已内置
5. **XSS防护**：前端需做好输入输出转义
6. **会话安全**：
   - Cookie设置HttpOnly防止XSS窃取
   - 设置Secure仅在HTTPS下传输
   - SameSite防止CSRF攻击
7. **验证码安全**：
   - 6位纯数字验证码
   - 5分钟有效期
   - 同一邮箱60秒内只能发送一次
   - 验证后立即删除验证码

## 八、注意事项

### 域名要求
- **必须使用父域名共享**，两个站点不能是完全不同的顶级域名
- 例如：可以是`app1.example.com`和`app2.example.com`
- 不能是`example1.com`和`example2.com`（这种情况需要使用OAuth2或CAS方案）

### 测试环境
- 本地开发时，可以修改hosts文件模拟域名：
  ```
  127.0.0.1 auth.local.com
  127.0.0.1 azapp.local.com
  127.0.0.1 azkpop.local.com
  ```
- 设置`COOKIE_DOMAIN=.local.com`
- 设置`COOKIE_SECURE=false`

### 跨域配置
- CORS已配置允许两个站点的域名
- 请求时必须设置`credentials: 'include'`

### 邮箱配置
- 生产环境务必配置有效的SMTP账号
- 建议使用专门的服务邮箱而非个人邮箱
- 注意邮箱服务商的发送频率限制

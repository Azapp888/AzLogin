# Azapp统一用户中心

支持Azapp和AzKpop双站点的一号通行系统，实现统一注册、统一登录、跨站会话共享。

## 项目结构

```
AzappLogin/
├── config/
│   └── database.js          # 数据库连接配置
├── models/
│   ├── User.js              # 用户模型
│   ├── Session.js           # 会话模型
│   └── UserLog.js           # 用户日志模型
├── routes/
│   └── auth.js              # 认证路由
├── middleware/
│   └── auth.js              # 认证中间件
├── utils/
│   ├── crypto.js            # 加密工具
│   └── jwt.js               # JWT工具
├── database_schema.sql      # 数据库表结构
├── server.js                # 主服务入口
├── package.json
├── .env.example             # 环境变量示例
├── DEPLOYMENT.md            # 详细部署文档
└── README.md
```

## 核心特性

- ✅ **统一用户数据库** - 全局唯一用户表，账号全局唯一
- ✅ **跨站登录共享** - 一处登录，全平台保持登录状态
- ✅ **实时数据同步** - 昵称/头像修改实时同步，无数据不一致
- ✅ **密码安全加密** - bcrypt加盐加密存储
- ✅ **基础安全防护** - 防越权、会话管理、操作日志

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境

复制 `.env.example` 为 `.env` 并修改配置：

```env
DB_HOST=localhost
DB_USER=root
DB_PASSWORD=your_password
DB_NAME=azapp_auth
JWT_SECRET=your-secret-key
COOKIE_DOMAIN=.your-domain.com
```

### 3. 导入数据库

```bash
mysql -u root -p < database_schema.sql
```

### 4. 启动服务

```bash
npm start
```

## API接口

| 接口 | 方法 | 说明 |
|------|------|------|
| /api/auth/register | POST | 用户注册 |
| /api/auth/login | POST | 用户登录 |
| /api/auth/logout | POST | 用户登出 |
| /api/auth/profile | GET | 获取用户信息 |
| /api/auth/profile | PUT | 更新用户资料 |
| /api/auth/password | PUT | 修改密码 |
| /api/auth/refresh | POST | 刷新会话 |
| /api/auth/check | GET | 检查登录状态 |

详细文档请查看 [DEPLOYMENT.md](./DEPLOYMENT.md)

## 技术栈

- Node.js + Express
- MySQL
- bcryptjs（密码加密）
- cookie-parser（Cookie管理）

## 许可证

MIT

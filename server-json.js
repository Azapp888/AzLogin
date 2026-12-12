const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const authRoutes = require('./routes-json/auth');
const oauthRoutes = require('./routes-json/oauth');
const clientRoutes = require('./routes-json/clients');
const adminRoutes = require('./routes-json/admin');
const Session = require('./models-json/Session');
const EmailVerification = require('./models-json/EmailVerification');
const AuthorizationCode = require('./models-json/AuthorizationCode');
const { apiLimiter } = require('./middleware/security');

const app = express();
const PORT = process.env.PORT || 8001;
const SERVICE_VERSION = require('./package.json').version;

// 前端源(默认 3001,可通过 FRONTEND_ORIGIN 环境变量覆盖)
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3001';

// 信任反向代理:仅当 TRUST_PROXY 显式为 'false' 才关闭,否则按 true/跳数,缺省 1
// (只有在前面确实有反代时才可信;直接暴露公网时应显式设为 false)
if (process.env.TRUST_PROXY !== 'false') {
    const raw = process.env.TRUST_PROXY;
    if (raw === undefined || raw === '' || raw === 'true') {
        app.set('trust proxy', 1);
    } else if (/^\d+$/.test(raw)) {
        app.set('trust proxy', Number(raw));
    } else {
        app.set('trust proxy', raw);
    }
}

// 安全 HTTP 头:纯 API + 两个 HTML 页面(授权确认页/错误页,仅内联样式、无脚本)
// script-src 'none' 保证被注入的 <script> 无法执行
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'none'"],
            scriptSrc: ["'none'"],
            styleSrc: ["'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            objectSrc: ["'none'"],
            baseUri: ["'none'"],
            frameAncestors: ["'none'"]
        }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

// CORS:允许前端源跨域访问,支持 Cookie(credentials)
// 默认白名单含 Azapp/Azkpop/Azmusic 前端与 Capacitor 安卓 WebView 来源(https://localhost)
const DEFAULT_CORS_ORIGINS = [
    FRONTEND_ORIGIN,
    process.env.SITE_AZMUSIC_DOMAIN || 'https://azmusic.azayu.top',
    'https://localhost'
].join(',');

app.use(cors({
    origin: (origin, cb) => {
        // 允许的前端源(逗号分隔),可用 CORS_ORIGINS 环境变量覆盖
        const allowed = (process.env.CORS_ORIGINS || DEFAULT_CORS_ORIGINS)
            .split(',').map(s => s.trim()).filter(Boolean);
        // 允许无 Origin 的请求(同源/curl/postman)
        if (!origin || allowed.includes(origin)) return cb(null, true);
        return cb(new Error('CORS 不允许的源: ' + origin));
    },
    credentials: true,
    exposedHeaders: ['Set-Cookie']
}));

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(cookieParser());

// 全局速率限制
app.use('/api/', apiLimiter);

// 请求日志
app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
        const duration = Date.now() - start;
        console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms ${req.ip}`);
    });
    next();
});

// API 路由
app.use('/api/auth', authRoutes);
app.use('/api/oauth', oauthRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/admin', adminRoutes);

// 服务标识
app.get('/api', (req, res) => {
    res.json({ success: true, service: 'azapp-unified-auth', version: SERVICE_VERSION });
});

// OpenAPI 契约(唯一真源,前端 api-docs 可直接取用)
app.get('/api/openapi.yaml', (req, res) => {
    const specPath = path.join(__dirname, 'openapi.yaml');
    if (!fs.existsSync(specPath)) {
        return res.status(404).json({ success: false, message: 'openapi.yaml 不存在' });
    }
    res.type('application/yaml').send(fs.readFileSync(specPath, 'utf8'));
});

app.get('/api/health', (req, res) => {
    res.json({
        success: true,
        message: '后端服务正常运行',
        database: 'JSON 文件存储',
        frontend: FRONTEND_ORIGIN
    });
});

// 根路径重定向到前端
app.get('/', (req, res) => {
    res.redirect(FRONTEND_ORIGIN + '/login');
});

// 404
app.use((req, res) => {
    res.status(404).json({ success: false, message: '接口不存在' });
});

// 全局错误处理
app.use((err, req, res, next) => {
    console.error('未捕获错误:', err);
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ success: false, message: '请求体过大' });
    }
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ success: false, message: '请求格式错误' });
    }
    res.status(500).json({ success: false, message: '服务器内部错误' });
});

// 定时清理过期数据
setInterval(() => {
    try {
        Session.deleteExpired();
        EmailVerification.cleanupExpired();
        AuthorizationCode.cleanupExpired();
    } catch (e) {
        console.error('清理过期数据失败:', e.message);
    }
}, 60 * 60 * 1000).unref();

// ===== 进程级兜底 =====
// 兜住漏网的异步拒绝/同步异常:记录后退出,由进程管理器重启,避免请求留在悬挂状态
process.on('uncaughtException', (err) => {
    console.error('未捕获异常,进程退出:', err);
    process.exit(1);
});
process.on('unhandledRejection', (reason) => {
    console.error('未处理的 Promise 拒绝,进程退出:', reason);
    process.exit(1);
});

const server = app.listen(PORT, () => {
    console.log(`后端 API 服务已启动: http://localhost:${PORT}`);
    console.log(`前端页面地址: ${FRONTEND_ORIGIN}`);
    console.log(`使用数据库: JSON 文件存储`);
    console.log(`CORS 允许源: ${process.env.CORS_ORIGINS || FRONTEND_ORIGIN}`);
    console.log(`安全特性: helmet、CORS、速率限制、CAPTCHA、账户锁定、OAuth2 SSO`);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`端口 ${PORT} 已被占用,请先结束占用进程或改用其他 PORT(例: PORT=8002) `);
        process.exit(1);
    }
    console.error('后端服务监听失败:', err);
    process.exit(1);
});

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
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

// 前端源(默认 3001,可通过 FRONTEND_ORIGIN 环境变量覆盖)
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3001';

// 信任反向代理(前端代理会设置 X-Forwarded-For)
if (process.env.TRUST_PROXY) {
    if (process.env.TRUST_PROXY === 'true') {
        app.set('trust proxy', 1);
    } else if (process.env.TRUST_PROXY !== 'false') {
        app.set('trust proxy', process.env.TRUST_PROXY);
    }
}

// 安全 HTTP 头(纯 API 服务,放宽 CSP)
app.use(helmet({
    contentSecurityPolicy: false,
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

app.listen(PORT, () => {
    console.log(`后端 API 服务已启动: http://localhost:${PORT}`);
    console.log(`前端页面地址: ${FRONTEND_ORIGIN}`);
    console.log(`使用数据库: JSON 文件存储`);
    console.log(`CORS 允许源: ${process.env.CORS_ORIGINS || FRONTEND_ORIGIN}`);
    console.log(`安全特性: helmet、CORS、速率限制、CAPTCHA、账户锁定、OAuth2 SSO`);
});

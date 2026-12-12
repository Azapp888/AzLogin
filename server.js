const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const path = require('path');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const { apiLimiter } = require('./middleware/security');

const app = express();
const PORT = process.env.PORT || 3000;

/**
 * CORS 白名单:必须是与浏览器 Origin 同形的完整地址(含 scheme)
 * CORS_ORIGINS 优先(逗号分隔);未设置时回退 SITE_* 域名并补 scheme
 */
function buildAllowedOrigins() {
    if (process.env.CORS_ORIGINS !== undefined && process.env.CORS_ORIGINS.trim() !== '') {
        return process.env.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
    }
    const withScheme = (v, fallback) => {
        const raw = (v || fallback).trim();
        return /^https?:\/\//i.test(raw) ? raw : 'http://' + raw;
    };
    return [
        withScheme(process.env.SITE_AZAPP_DOMAIN, 'localhost:3001'),
        withScheme(process.env.SITE_AZKPOP_DOMAIN, 'localhost:3002')
    ];
}

const ALLOWED_ORIGINS = buildAllowedOrigins();

app.use(cors({
    origin: (origin, cb) => {
        // 允许无 Origin 的请求(同源/curl/postman)
        if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
        return cb(new Error('CORS 不允许的源: ' + origin));
    },
    credentials: true
}));

// 本入口同时提供页面,故 CSP 允许内联脚本/样式(与 server-frontend 保持一致)
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            // public/*.html 用了 onclick 内联事件属性,默认的 script-src-attr 'none' 会把它们全拦掉
            scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            connectSrc: ["'self'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            frameAncestors: ["'none'"]
        }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// 全局速率限制(此前 MySQL 入口零限流)
app.use('/api/', apiLimiter);

// 上传目录:用户可控内容,禁止浏览器按内容猜类型执行(与 server-frontend 同一处置)
// 必须排在下面的通用 static 之前,否则 /uploads 会先被通用分支命中
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), {
    setHeaders: (res) => {
        res.setHeader('Content-Disposition', 'attachment');
        res.setHeader('X-Content-Type-Options', 'nosniff');
    }
}));

// 静态文件服务
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api/auth', authRoutes);

app.get('/api/health', (req, res) => {
    res.json({ success: true, message: 'Azapp统一认证服务运行正常' });
});

// 登录页面
app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// 404
app.use((req, res) => {
    res.status(404).json({ success: false, message: '接口不存在' });
});

app.use((err, req, res, next) => {
    console.error(err.stack);
    if (err.message && err.message.startsWith('CORS 不允许的源')) {
        return res.status(403).json({ success: false, message: '跨域来源不被允许' });
    }
    res.status(500).json({ success: false, message: '服务器内部错误' });
});

const server = app.listen(PORT, () => {
    console.log(`Azapp统一认证服务运行在 http://localhost:${PORT}`);
    console.log(`登录页面: http://localhost:${PORT}/login`);
    console.log(`CORS 允许源: ${ALLOWED_ORIGINS.join(', ')}`);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`端口 ${PORT} 已被占用,请先结束占用进程或改用其他 PORT`);
        process.exit(1);
    }
    console.error('服务监听失败:', err);
    process.exit(1);
});

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const path = require('path');
require('dotenv').config();

const authRoutes = require('./routes-sqlite/auth');
const { apiLimiter } = require('./middleware/security');

const app = express();
const PORT = process.env.PORT || 3000;

// 浏览器 Origin 一定带 scheme,而 SITE_* 常配成裸域名;这里补齐,否则白名单永远匹配不上
function withScheme(v, fallback) {
    const raw = (v || fallback).trim();
    return /^https?:\/\//i.test(raw) ? raw : 'http://' + raw;
}

// CORS 白名单:与 server.js 保持同一语义(完整 scheme 的 Origin)
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS !== undefined && process.env.CORS_ORIGINS.trim() !== ''
    ? process.env.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
    : [
        withScheme(process.env.SITE_AZAPP_DOMAIN, 'localhost:3001'),
        withScheme(process.env.SITE_AZKPOP_DOMAIN, 'localhost:3002')
    ]);

app.use(cors({
    origin: (origin, cb) => {
        if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
        return cb(new Error('CORS 不允许的源: ' + origin));
    },
    credentials: true
}));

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

app.use('/api/', apiLimiter);

// 上传目录:用户可控内容,禁止浏览器按内容猜类型执行(与 server-frontend 同一处置)
// 必须排在下面的通用 static 之前,否则 /uploads 会先被通用分支命中
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), {
    setHeaders: (res) => {
        res.setHeader('Content-Disposition', 'attachment');
        res.setHeader('X-Content-Type-Options', 'nosniff');
    }
}));

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.use('/api/auth', authRoutes);

app.get('/api/health', (req, res) => {
    res.json({ success: true, message: '服务正常运行', database: 'SQLite' });
});

// 404
app.use((req, res) => {
    res.status(404).json({ success: false, message: '接口不存在' });
});

// 统一错误中间件
app.use((err, req, res, next) => {
    console.error('未捕获错误:', err);
    if (err.message && err.message.startsWith('CORS 不允许的源')) {
        return res.status(403).json({ success: false, message: '跨域来源不被允许' });
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ success: false, message: '请求体过大' });
    }
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ success: false, message: '请求格式错误' });
    }
    res.status(500).json({ success: false, message: '服务器内部错误' });
});

const server = app.listen(PORT, () => {
    console.log(`服务器已启动: http://localhost:${PORT}`);
    console.log(`登录页面: http://localhost:${PORT}/login`);
    console.log(`使用数据库: SQLite`);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`端口 ${PORT} 已被占用,请先结束占用进程或改用其他 PORT`);
        process.exit(1);
    }
    console.error('服务监听失败:', err);
    process.exit(1);
});

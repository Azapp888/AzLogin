/**
 * 前端静态服务器(端口 3001)
 * 服务静态 HTML/CSS/JS,并将 /api 请求代理到后端 8001
 * 这样浏览器看到的是同源请求,Cookie 不存在跨域问题
 */
const express = require('express');
const helmet = require('helmet');
const { createProxyMiddleware } = require('http-proxy-middleware');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.FRONTEND_PORT || 3001;
const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8001';

// 自己前面若还有一层反代(nginx),需要信任它才能取到真实客户端 IP
app.set('trust proxy', 1);

// 安全头:四个页面目前全为内联脚本/样式 + onclick 内联事件属性,故 CSP 暂时允许 'unsafe-inline'
// (helmet 默认还会注入 script-src-attr 'none',会把 onclick 全部拦掉,这里显式放开)
// 内联脚本与内联事件外置到 public/js/*.js 后,可去掉 scriptSrc / scriptSrcAttr 的 'unsafe-inline'
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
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

// 上传目录:用户可控内容,禁止浏览器按内容猜类型执行(防同源存储型 XSS)
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), {
    setHeaders: (res) => {
        res.setHeader('Content-Disposition', 'attachment');
        res.setHeader('X-Content-Type-Options', 'nosniff');
    }
}));

// 静态文件
app.use(express.static(path.join(__dirname, 'public')));

// 页面路由
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// 将 /api 请求代理到后端(http-proxy-middleware v4 API)
app.use(createProxyMiddleware({
    target: BACKEND_URL,
    changeOrigin: true,
    pathFilter: '/api',
    cookieDomainRewrite: { '*': '' },
    on: {
        // http-proxy-middleware v3 用 on.error(旧版 onError 已不生效,会落到它自己的 504)
        error: (err, req, res) => {
            console.error('代理后端失败:', err.message);
            if (res && !res.headersSent && typeof res.writeHead === 'function') {
                res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: false, message: '后端服务不可用' }));
            }
        },
        proxyReq: (proxyReq, req) => {
            // 透传而不是覆盖 XFF:已有链路保留并追加本跳地址,否则后端只能看到代理 IP
            // (限流桶会全站共用一个、审计日志里的 IP 也全是代理地址)
            const socketAddr = req.socket?.remoteAddress || req.connection?.remoteAddress || '';
            const incoming = req.headers['x-forwarded-for'];
            const forwarded = incoming ? `${incoming}, ${socketAddr}` : socketAddr;
            if (forwarded) {
                proxyReq.setHeader('x-forwarded-for', forwarded);
            }
            const proto = req.headers['x-forwarded-proto'];
            if (proto) proxyReq.setHeader('x-forwarded-proto', proto);
        }
    },
    logger: console
}));

const server = app.listen(PORT, () => {
    console.log(`前端服务已启动: http://localhost:${PORT}`);
    console.log(`代理 API 请求到后端: ${BACKEND_URL}`);
    console.log(`登录页面: http://localhost:${PORT}/login`);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`端口 ${PORT} 已被占用,请先结束占用进程或改用其他 FRONTEND_PORT`);
        process.exit(1);
    }
    console.error('前端服务监听失败:', err);
    process.exit(1);
});

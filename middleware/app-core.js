// 入口公共装配:四个入口共享安全头、CORS、静态页、错误处理、监听与代理。
// securityHeaders 的 mode:apiOnly(只发 API/授权页,script-src 'none')、
// page(托管 public/*.html,放开 script-src-attr)、proxy(静态页 + /api 反代)。
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const http = require('http');
const path = require('path');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function withScheme(v, fallback) {
    const raw = String(v || fallback).trim();
    return /^https?:\/\//i.test(raw) ? raw : 'http://' + raw;
}

function allowedOrigins() {
    const env = process.env.CORS_ORIGINS;
    if (env !== undefined && env.trim() !== '') return env.split(',').map(s => s.trim()).filter(Boolean);
    return [
        withScheme(process.env.SITE_AZAPP_DOMAIN, 'localhost:3001'),
        withScheme(process.env.SITE_AZKPOP_DOMAIN, 'localhost:3002')
    ];
}

function corsMiddleware(app, origins) {
    const allowed = origins || allowedOrigins();
    app.use(cors({
        origin: (origin, cb) => {
            // 允许无 Origin 的请求(同源/curl/postman)
            if (!origin || allowed.includes(origin)) return cb(null, true);
            return cb(new Error('CORS 不允许的源: ' + origin));
        },
        credentials: true,
        exposedHeaders: ['Set-Cookie']
    }));
    return allowed;
}

function securityHeaders(app, mode = 'page') {
    const inline = ["'self'", "'unsafe-inline'"];
    const directives = mode === 'apiOnly'
        ? {
            defaultSrc: ["'none'"], scriptSrc: ["'none'"], styleSrc: ["'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'], objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"]
        }
        : {
            defaultSrc: ["'self'"], scriptSrc: inline, scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: inline, imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"],
            objectSrc: ["'none'"], baseUri: ["'self'"], frameAncestors: ["'none'"]
        };
    app.use(helmet({
        contentSecurityPolicy: { directives },
        crossOriginEmbedderPolicy: false,
        crossOriginResourcePolicy: { policy: 'cross-origin' }
    }));
}

function staticPages(app) {
    app.use('/uploads', express.static(path.join(PUBLIC_DIR, 'uploads'), {
        setHeaders: (res) => {
            res.setHeader('Content-Disposition', 'attachment');
            res.setHeader('X-Content-Type-Options', 'nosniff');
        }
    }));
    app.use(express.static(PUBLIC_DIR));
}

const sendPage = (app, route, file) => app.get(route, (req, res) => res.sendFile(path.join(PUBLIC_DIR, file)));

function bodyParsers(app, limit) {
    app.use(express.json(limit ? { limit } : undefined));
    app.use(express.urlencoded({ extended: true, ...(limit ? { limit } : {}) }));
    app.use(cookieParser());
}

function errorHandlers(app) {
    app.use((req, res) => res.status(404).json({ success: false, message: '接口不存在' }));
    app.use((err, req, res, next) => {
        if (err.message && err.message.startsWith('CORS 不允许的源')) {
            return res.status(403).json({ success: false, message: '跨域来源不被允许' });
        }
        if (err.type === 'entity.too.large') return res.status(413).json({ success: false, message: '请求体过大' });
        if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: '请求格式错误' });
        console.error('未捕获错误:', err);
        res.status(500).json({ success: false, message: '服务器内部错误' });
    });
}

function processGuards(withExceptionHandler) {
    if (withExceptionHandler) {
        process.on('uncaughtException', (err) => {
            console.error('未捕获异常,进程退出:', err);
            process.exit(1);
        });
    }
    process.on('unhandledRejection', (reason) => {
        console.error('未处理的 Promise 拒绝,进程退出:', reason);
        process.exit(1);
    });
}

function listen(app, port, label) {
    const server = app.listen(port, () => console.log(`${label} 已启动: http://localhost:${port}`));
    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.error(`端口 ${port} 已被占用,请先结束占用进程或改用其他 PORT`);
            process.exit(1);
        }
        console.error('服务监听失败:', err);
        process.exit(1);
    });
    return server;
}

function apiProxy(app, backendUrl, logger = console) {
    const { createProxyMiddleware } = require('http-proxy-middleware');
    const agent = new http.Agent({ keepAlive: true, maxSockets: 128 });
    app.use(createProxyMiddleware({
        target: backendUrl,
        changeOrigin: true,
        pathFilter: '/api',
        agent,
        cookieDomainRewrite: { '*': '' },
        on: {
            // v3 只认 on.error;旧 onError 不生效,会落到它自己的 504
            error: (err, req, res) => {
                logger.error('代理后端失败:', err.message);
                if (res && !res.headersSent && typeof res.writeHead === 'function') {
                    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: false, message: '后端服务不可用' }));
                }
            },
            proxyReq: (proxyReq, req) => {
                const socketAddr = req.socket?.remoteAddress || req.connection?.remoteAddress || '';
                const incoming = req.headers['x-forwarded-for'];
                const forwarded = incoming ? `${incoming}, ${socketAddr}` : socketAddr;
                if (forwarded) proxyReq.setHeader('x-forwarded-for', forwarded);
                if (req.headers['x-forwarded-proto']) proxyReq.setHeader('x-forwarded-proto', req.headers['x-forwarded-proto']);
            }
        },
        logger
    }));
}

module.exports = {
    express, withScheme, allowedOrigins, corsMiddleware, securityHeaders, staticPages,
    sendPage, bodyParsers, errorHandlers, processGuards, listen, apiProxy
};

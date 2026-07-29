/**
 * 前端静态服务器(端口 3001)
 * 服务静态 HTML/CSS/JS,并将 /api 请求代理到后端 8001
 * 这样浏览器看到的是同源请求,Cookie 不存在跨域问题
 */
const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.FRONTEND_PORT || 3001;
const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8001';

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
    onProxyReq: (proxyReq, req, res) => {
        const clientIp = req.ip || req.connection.remoteAddress;
        if (clientIp) {
            proxyReq.setHeader('x-forwarded-for', clientIp);
        }
    },
    logger: console
}));

app.listen(PORT, () => {
    console.log(`前端服务已启动: http://localhost:${PORT}`);
    console.log(`代理 API 请求到后端: ${BACKEND_URL}`);
    console.log(`登录页面: http://localhost:${PORT}/login`);
});

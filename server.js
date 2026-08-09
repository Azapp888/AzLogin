const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const path = require('path');
require('dotenv').config();

const authRoutes = require('./routes/auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
    origin: [
        process.env.SITE_AZAPP_DOMAIN || 'http://localhost:3001',
        process.env.SITE_AZKPOP_DOMAIN || 'http://localhost:3002',
        process.env.SITE_AZMUSIC_DOMAIN || 'https://azmusic.azayu.top',
        'https://localhost' // Capacitor Android WebView 来源
    ],
    credentials: true
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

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

app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ success: false, message: '服务器内部错误' });
});

app.listen(PORT, () => {
    console.log(`Azapp统一认证服务运行在 http://localhost:${PORT}`);
    console.log(`登录页面: http://localhost:${PORT}/login`);
});

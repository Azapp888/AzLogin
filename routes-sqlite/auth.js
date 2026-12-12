const express = require('express');
const { body, validationResult } = require('express-validator');
const User = require('../models-sqlite/User');
const Session = require('../models-sqlite/Session');
const UserLog = require('../models-sqlite/UserLog');
const EmailVerification = require('../models-sqlite/EmailVerification');
const { hashPassword, verifyPassword, generateToken, generateVerificationCode } = require('../utils/crypto');
const emailService = require('../utils/email');
const authMiddleware = require('../middleware/auth-sqlite');
require('dotenv').config();

const router = express.Router();

const SESSION_EXPIRES_DAYS = 7;

function getExpiresAt(days = SESSION_EXPIRES_DAYS) {
    const expires = new Date();
    expires.setDate(expires.getDate() + days);
    return expires;
}

function getClientInfo(req) {
    return {
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.get('user-agent'),
        site: req.headers['x-site'] || 'unknown'
    };
}

function setAuthCookies(res, sessionToken, refreshToken) {
    const cookieOptions = {
        httpOnly: true,
        secure: process.env.COOKIE_SECURE === 'true',
        sameSite: process.env.COOKIE_SAME_SITE || 'lax',
        domain: process.env.COOKIE_DOMAIN,
        path: '/'
    };
    
    res.cookie('session_token', sessionToken, {
        ...cookieOptions,
        maxAge: SESSION_EXPIRES_DAYS * 24 * 60 * 60 * 1000
    });
    
    res.cookie('refresh_token', refreshToken, {
        ...cookieOptions,
        maxAge: 30 * 24 * 60 * 60 * 1000
    });
}

function clearAuthCookies(res) {
    const cookieOptions = {
        httpOnly: true,
        secure: process.env.COOKIE_SECURE === 'true',
        sameSite: process.env.COOKIE_SAME_SITE || 'lax',
        domain: process.env.COOKIE_DOMAIN,
        path: '/'
    };
    
    res.clearCookie('session_token', cookieOptions);
    res.clearCookie('refresh_token', cookieOptions);
}

router.post('/register', [
    body('account').trim().isLength({ min: 3, max: 50 }).withMessage('账号长度为3-50字符'),
    body('password').isLength({ min: 6, max: 100 }).withMessage('密码长度为6-100字符'),
    body('nickname').trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符'),
    body('email').optional().isEmail().withMessage('邮箱格式不正确'),
    body('phone').optional().isMobilePhone('zh-CN').withMessage('手机号格式不正确')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { account, password, nickname, email, phone, avatarUrl } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);

        if (User.exists(account)) {
            return res.status(400).json({ success: false, message: '账号已存在' });
        }

        // 必须 await:否则 passwordHash 是 Promise 对象,bcrypt 校验对任何密码都失败/恒真
        const passwordHash = await hashPassword(password);
        const user = User.create({
            account,
            email,
            phone,
            passwordHash,
            nickname,
            avatarUrl
        });
        
        UserLog.create({
            userId: user.id,
            action: 'register',
            site,
            ipAddress,
            userAgent
        });
        
        const sessionToken = generateToken();
        const refreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        Session.create({
            userId: user.id,
            sessionToken,
            refreshToken,
            deviceInfo: userAgent,
            ipAddress,
            site,
            expiresAt
        });
        
        setAuthCookies(res, sessionToken, refreshToken);
        
        res.json({
            success: true,
            message: '注册成功',
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email
                }
            }
        });
    } catch (error) {
        console.error('注册错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/login', [
    body('account').trim().notEmpty().withMessage('请输入账号'),
    body('password').notEmpty().withMessage('请输入密码')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { account, password } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);

        const user = User.findByAccount(account);
        if (!user) {
            return res.status(401).json({ success: false, message: '账号或密码错误' });
        }

        // 封禁检查(与 routes/auth.js 对齐:此前被封禁账号能照常登录)
        if (user.status !== 1) {
            return res.status(403).json({ success: false, message: '账号已被封禁,请联系管理员' });
        }

        // 必须 await:verifyPassword 返回 Promise,`!Promise` 恒为 false → 任意密码都能登录
        const passwordValid = await verifyPassword(password, user.password_hash);
        if (!passwordValid) {
            return res.status(401).json({ success: false, message: '账号或密码错误' });
        }
        
        UserLog.create({
            userId: user.id,
            action: 'login',
            site,
            ipAddress,
            userAgent
        });
        
        const sessionToken = generateToken();
        const refreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        Session.create({
            userId: user.id,
            sessionToken,
            refreshToken,
            deviceInfo: userAgent,
            ipAddress,
            site,
            expiresAt
        });
        
        setAuthCookies(res, sessionToken, refreshToken);
        
        res.json({
            success: true,
            message: '登录成功',
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email
                }
            }
        });
    } catch (error) {
        console.error('登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/send-code', [
    body('email').isEmail().withMessage('请输入有效的邮箱地址')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        
        const { email } = req.body;
        
        if (!EmailVerification.canSend(email)) {
            return res.status(400).json({ success: false, message: '请等待60秒后再试' });
        }
        
        const code = generateVerificationCode();
        const expiresAt = new Date();
        expiresAt.setMinutes(expiresAt.getMinutes() + 5);
        
        EmailVerification.createOrUpdate(email, code, expiresAt);
        
        try {
            await emailService.sendVerificationCode(email, code);
        } catch (emailError) {
            console.error('发送邮件错误:', emailError);
            return res.status(500).json({ success: false, message: '邮件发送失败，请稍后重试' });
        }
        
        res.json({
            success: true,
            message: '验证码已发送到您的邮箱'
        });
    } catch (error) {
        console.error('发送验证码错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/login-with-code', [
    body('email').isEmail().withMessage('请输入有效的邮箱地址'),
    body('code').isLength({ min: 6, max: 6 }).withMessage('请输入6位验证码'),
    body('nickname').optional().trim().isLength({ max: 50 }).withMessage('昵称最多50字符')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { email, code, nickname } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);

        const verified = EmailVerification.verify(email, code);
        if (!verified) {
            return res.status(400).json({ success: false, message: '验证码错误或已过期' });
        }

        let user = User.findByEmail(email);
        const isNewUser = !user;

        // 封禁检查(老用户):此前只查密码,邮箱验证码登录可以绕过封禁
        if (!isNewUser && user.status !== 1) {
            return res.status(403).json({ success: false, message: '账号已被封禁,请联系管理员' });
        }

        if (isNewUser) {
            if (!nickname || nickname.trim() === '') {
                return res.status(400).json({ success: false, message: '新用户请输入昵称' });
            }

            const account = email;
            // 必须 await:占位密码若被写成 Promise 对象,该账号之后无法用密码登录也无法校验
            const passwordHash = await hashPassword(generateToken());
            
            user = User.create({
                account,
                email,
                passwordHash,
                nickname: nickname.trim(),
                avatarUrl: null
            });
            
            UserLog.create({
                userId: user.id,
                action: 'register_email',
                site,
                ipAddress,
                userAgent
            });
        }
        
        EmailVerification.delete(email);
        
        UserLog.create({
            userId: user.id,
            action: 'login_email',
            site,
            ipAddress,
            userAgent
        });
        
        const sessionToken = generateToken();
        const refreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        Session.create({
            userId: user.id,
            sessionToken,
            refreshToken,
            deviceInfo: userAgent,
            ipAddress,
            site,
            expiresAt
        });
        
        setAuthCookies(res, sessionToken, refreshToken);
        
        res.json({
            success: true,
            message: isNewUser ? '注册并登录成功' : '登录成功',
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email
                },
                isNewUser
            }
        });
    } catch (error) {
        console.error('邮箱验证码登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/logout', authMiddleware, (req, res) => {
    try {
        const sessionToken = req.cookies.session_token;
        if (sessionToken) {
            Session.delete(sessionToken);
        }
        
        clearAuthCookies(res);
        
        res.json({ success: true, message: '登出成功' });
    } catch (error) {
        console.error('登出错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.get('/profile', authMiddleware, (req, res) => {
    try {
        const user = User.findById(req.userId);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        
        res.json({
            success: true,
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email,
                    phone: user.phone
                }
            }
        });
    } catch (error) {
        console.error('获取用户信息错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.put('/profile', authMiddleware, [
    body('nickname').optional().trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符'),
    body('avatarUrl').optional().isURL().withMessage('头像URL格式不正确')
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        
        const { nickname, avatarUrl } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);
        
        const user = User.update(req.userId, { nickname, avatarUrl });
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        
        UserLog.create({
            userId: user.id,
            action: 'update_profile',
            site,
            ipAddress,
            userAgent
        });
        
        res.json({
            success: true,
            message: '更新成功',
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email
                }
            }
        });
    } catch (error) {
        console.error('更新用户信息错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/refresh', (req, res) => {
    try {
        const refreshToken = req.cookies.refresh_token;
        if (!refreshToken) {
            return res.status(401).json({ success: false, message: '未登录' });
        }
        
        const session = Session.findByRefreshToken(refreshToken);
        if (!session) {
            return res.status(401).json({ success: false, message: '会话已过期' });
        }
        
        const now = new Date();
        if (new Date(session.expires_at) < now) {
            Session.delete(session.session_token);
            return res.status(401).json({ success: false, message: '会话已过期' });
        }
        
        // 封禁立即生效:被封禁用户不能靠 refresh_token 一直续出新会话(与 routes/auth.js 对齐)
        const user = User.findById(session.user_id);
        if (!user || user.status !== 1) {
            Session.delete(session.session_token);
            return res.status(401).json({ success: false, message: '账号或会话无效' });
        }
        
        const newSessionToken = generateToken();
        const newRefreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        Session.create({
            userId: user.id,
            sessionToken: newSessionToken,
            refreshToken: newRefreshToken,
            deviceInfo: session.device_info,
            ipAddress: session.ip_address,
            site: session.site,
            expiresAt
        });
        
        Session.delete(session.session_token);
        
        setAuthCookies(res, newSessionToken, newRefreshToken);
        
        res.json({
            success: true,
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email
                }
            }
        });
    } catch (error) {
        console.error('刷新会话错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.get('/check', authMiddleware, (req, res) => {
    try {
        const user = User.findById(req.userId);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        
        res.json({
            success: true,
            data: {
                user: {
                    id: user.id,
                    account: user.account,
                    nickname: user.nickname,
                    avatarUrl: user.avatar_url,
                    email: user.email
                }
            }
        });
    } catch (error) {
        console.error('检查登录状态错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

module.exports = router;

const express = require('express');
const { body, validationResult } = require('express-validator');
const User = require('../models/User');
const Session = require('../models/Session');
const UserLog = require('../models/UserLog');
const EmailVerification = require('../models/EmailVerification');
const { hashPassword, verifyPassword, generateToken, generateVerificationCode } = require('../utils/crypto');
const emailService = require('../utils/email');
const authMiddleware = require('../middleware/auth');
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
        
        if (await User.exists(account)) {
            return res.status(400).json({ success: false, message: '账号已存在' });
        }
        
        const passwordHash = await hashPassword(password);
        const user = await User.create({
            account,
            email,
            phone,
            passwordHash,
            nickname,
            avatarUrl
        });
        
        await UserLog.create({
            userId: user.id,
            action: 'register',
            site,
            ipAddress,
            userAgent
        });
        
        const sessionToken = generateToken();
        const refreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        await Session.create({
            userId: user.id,
            sessionToken,
            refreshToken,
            deviceInfo: userAgent,
            ipAddress,
            site,
            expiresAt
        });
        
        setAuthCookies(res, sessionToken, refreshToken);
        
        await UserLog.create({
            userId: user.id,
            action: 'login',
            site,
            ipAddress,
            userAgent
        });
        
        res.json({
            success: true,
            message: '注册成功',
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
        
        const user = await User.findByAccount(account);
        if (!user) {
            return res.status(401).json({ success: false, message: '账号或密码错误' });
        }
        
        if (user.status !== 1) {
            return res.status(403).json({ success: false, message: '账号已被禁用' });
        }
        
        const passwordValid = await verifyPassword(password, user.password_hash);
        if (!passwordValid) {
            return res.status(401).json({ success: false, message: '账号或密码错误' });
        }
        
        const sessionToken = generateToken();
        const refreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        await Session.create({
            userId: user.id,
            sessionToken,
            refreshToken,
            deviceInfo: userAgent,
            ipAddress,
            site,
            expiresAt
        });
        
        setAuthCookies(res, sessionToken, refreshToken);
        
        await UserLog.create({
            userId: user.id,
            action: 'login',
            site,
            ipAddress,
            userAgent
        });
        
        res.json({
            success: true,
            message: '登录成功',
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
        console.error('登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/logout', authMiddleware, async (req, res) => {
    try {
        const { ipAddress, userAgent, site } = getClientInfo(req);
        
        await Session.delete(req.session.session_token);
        clearAuthCookies(res);
        
        await UserLog.create({
            userId: req.user.id,
            action: 'logout',
            site,
            ipAddress,
            userAgent
        });
        
        res.json({ success: true, message: '登出成功' });
    } catch (error) {
        console.error('登出错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.get('/profile', authMiddleware, (req, res) => {
    res.json({
        success: true,
        data: {
            user: {
                id: req.user.id,
                account: req.user.account,
                nickname: req.user.nickname,
                avatarUrl: req.user.avatar_url,
                email: req.user.email,
                phone: req.user.phone,
                createdAt: req.user.created_at
            }
        }
    });
});

router.put('/profile', authMiddleware, [
    body('nickname').optional().trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符'),
    body('avatarUrl').optional().isURL().withMessage('头像URL格式不正确'),
    body('email').optional().isEmail().withMessage('邮箱格式不正确'),
    body('phone').optional().isMobilePhone('zh-CN').withMessage('手机号格式不正确')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        
        const { nickname, avatarUrl, email, phone } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);
        
        const updatedUser = await User.update(req.user.id, { nickname, avatarUrl, email, phone });
        
        await UserLog.create({
            userId: req.user.id,
            action: 'update_profile',
            site,
            ipAddress,
            userAgent,
            details: JSON.stringify({ nickname, avatarUrl, email, phone })
        });
        
        res.json({
            success: true,
            message: '资料更新成功',
            data: {
                user: {
                    id: updatedUser.id,
                    account: updatedUser.account,
                    nickname: updatedUser.nickname,
                    avatarUrl: updatedUser.avatar_url,
                    email: updatedUser.email,
                    phone: updatedUser.phone
                }
            }
        });
    } catch (error) {
        console.error('更新资料错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.put('/password', authMiddleware, [
    body('oldPassword').notEmpty().withMessage('请输入旧密码'),
    body('newPassword').isLength({ min: 6, max: 100 }).withMessage('新密码长度为6-100字符')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        
        const { oldPassword, newPassword } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);
        
        const user = await User.findByAccount(req.user.account);
        const passwordValid = await verifyPassword(oldPassword, user.password_hash);
        
        if (!passwordValid) {
            return res.status(400).json({ success: false, message: '旧密码错误' });
        }
        
        const passwordHash = await hashPassword(newPassword);
        await User.update(req.user.id, { passwordHash });
        
        await Session.deleteByUserId(req.user.id);
        clearAuthCookies(res);
        
        await UserLog.create({
            userId: req.user.id,
            action: 'update_password',
            site,
            ipAddress,
            userAgent
        });
        
        res.json({ success: true, message: '密码修改成功，请重新登录' });
    } catch (error) {
        console.error('修改密码错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.post('/refresh', async (req, res) => {
    try {
        const refreshToken = req.cookies?.refresh_token || req.body.refreshToken;
        
        if (!refreshToken) {
            return res.status(401).json({ success: false, message: '未提供刷新令牌' });
        }
        
        const session = await Session.findByRefreshToken(refreshToken);
        if (!session) {
            return res.status(401).json({ success: false, message: '刷新令牌无效' });
        }
        
        const user = await User.findById(session.user_id);
        if (!user || user.status !== 1) {
            return res.status(401).json({ success: false, message: '用户无效' });
        }
        
        const newSessionToken = generateToken();
        const newRefreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        await Session.delete(session.session_token);
        await Session.create({
            userId: user.id,
            sessionToken: newSessionToken,
            refreshToken: newRefreshToken,
            deviceInfo: session.device_info,
            ipAddress: session.ip_address,
            site: session.site,
            expiresAt
        });
        
        setAuthCookies(res, newSessionToken, newRefreshToken);
        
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
        console.error('刷新令牌错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

router.get('/check', async (req, res) => {
    try {
        const token = req.cookies?.session_token || req.headers['authorization']?.replace('Bearer ', '');
        
        if (!token) {
            return res.json({ success: true, data: { isLoggedIn: false } });
        }
        
        const session = await Session.findBySessionToken(token);
        if (!session || new Date(session.expires_at) < new Date()) {
            return res.json({ success: true, data: { isLoggedIn: false } });
        }
        
        const user = await User.findById(session.user_id);
        if (!user || user.status !== 1) {
            return res.json({ success: true, data: { isLoggedIn: false } });
        }
        
        res.json({
            success: true,
            data: {
                isLoggedIn: true,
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
        console.error('检查登录状态错误:', error);
        res.json({ success: true, data: { isLoggedIn: false } });
    }
});

/**
 * 发送邮箱验证码
 */
router.post('/send-code', [
    body('email').isEmail().withMessage('请输入有效的邮箱地址')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        
        const { email } = req.body;
        
        // 检查是否可以发送（防止恶意刷取）
        const canSend = await EmailVerification.canSend(email);
        if (!canSend) {
            return res.status(400).json({ success: false, message: '验证码发送太频繁，请60秒后再试' });
        }
        
        // 生成6位验证码
        const code = generateVerificationCode();
        
        // 设置过期时间（5分钟）
        const expiresAt = new Date();
        expiresAt.setMinutes(expiresAt.getMinutes() + 5);
        
        // 保存验证码到数据库
        await EmailVerification.createOrUpdate(email, code, expiresAt);
        
        // 发送邮件
        const sendSuccess = await emailService.sendVerificationCode(email, code);
        if (!sendSuccess) {
            return res.status(500).json({ success: false, message: '邮件发送失败，请稍后重试' });
        }
        
        res.json({ success: true, message: '验证码已发送，请查收邮件' });
    } catch (error) {
        console.error('发送验证码错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 邮箱验证码登录/注册
 */
router.post('/login-with-code', [
    body('email').isEmail().withMessage('请输入有效的邮箱地址'),
    body('code').isLength({ min: 6, max: 6 }).withMessage('请输入6位验证码'),
    body('nickname').optional().trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        
        const { email, code, nickname } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);
        
        // 验证验证码
        const isValid = await EmailVerification.verify(email, code);
        if (!isValid) {
            return res.status(400).json({ success: false, message: '验证码错误或已过期' });
        }
        
        // 查找用户
        let user = await User.findByEmail(email);
        const isNewUser = !user;
        
        if (isNewUser) {
            // 新用户，需要提供昵称
            if (!nickname) {
                return res.status(400).json({ success: false, message: '请输入昵称' });
            }
            
            // 生成随机密码（因为验证码登录不需要密码）
            const randomPassword = generateToken(16);
            const passwordHash = await hashPassword(randomPassword);
            
            // 创建用户，使用邮箱作为账号
            user = await User.create({
                account: email,
                email: email,
                passwordHash: passwordHash,
                nickname: nickname,
                avatarUrl: null,
                phone: null
            });
            
            await UserLog.create({
                userId: user.id,
                action: 'register',
                site,
                ipAddress,
                userAgent
            });
        } else {
            // 老用户，检查账号状态
            if (user.status !== 1) {
                return res.status(403).json({ success: false, message: '账号已被禁用' });
            }
        }
        
        // 删除已使用的验证码
        await EmailVerification.delete(email);
        
        // 创建会话
        const sessionToken = generateToken();
        const refreshToken = generateToken();
        const expiresAt = getExpiresAt();
        
        await Session.create({
            userId: user.id,
            sessionToken,
            refreshToken,
            deviceInfo: userAgent,
            ipAddress,
            site,
            expiresAt
        });
        
        setAuthCookies(res, sessionToken, refreshToken);
        
        await UserLog.create({
            userId: user.id,
            action: 'login',
            site,
            ipAddress,
            userAgent
        });
        
        res.json({
            success: true,
            message: isNewUser ? '注册并登录成功' : '登录成功',
            data: {
                isNewUser,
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
        console.error('验证码登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

module.exports = router;

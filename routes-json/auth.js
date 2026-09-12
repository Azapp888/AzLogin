const express = require('express');
const { body, validationResult } = require('express-validator');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const User = require('../models-json/User');
const Session = require('../models-json/Session');
const UserLog = require('../models-json/UserLog');
const EmailVerification = require('../models-json/EmailVerification');
const Client = require('../models-json/Client');
const AuthorizationCode = require('../models-json/AuthorizationCode');
const OAuthAuthorization = require('../models-json/OAuthAuthorization');
const { hashPassword, verifyPassword, generateToken, generateVerificationCode } = require('../utils/crypto');
const emailService = require('../utils/email');
const captcha = require('../utils/captcha');
const authMiddleware = require('../middleware/auth-json');
const { loginLimiter, registerLimiter, sendCodeLimiter, captchaMiddleware } = require('../middleware/security');
require('dotenv').config();

const router = express.Router();

// ===== 头像上传配置 =====
const AVATAR_DIR = path.join(__dirname, '..', 'public', 'uploads', 'avatars');
if (!fs.existsSync(AVATAR_DIR)) {
    fs.mkdirSync(AVATAR_DIR, { recursive: true });
}

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const avatarStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, AVATAR_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase() || '.png';
        cb(null, `avatar_${req.userId}_${Date.now()}${ext}`);
    }
});

const avatarUpload = multer({
    storage: avatarStorage,
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
    fileFilter: (req, file, cb) => {
        if (ALLOWED_MIME.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('仅支持 JPG/PNG/GIF/WebP 格式'));
        }
    }
});

const SESSION_EXPIRES_DAYS = 7;
const REFRESH_EXPIRES_DAYS = 30;
const MAX_FAILED_ATTEMPTS = 5;

function getExpiresAt(days) {
    const expires = new Date();
    expires.setDate(expires.getDate() + days);
    return expires;
}

function getClientInfo(req) {
    return {
        ipAddress: req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.connection.remoteAddress,
        userAgent: req.get('user-agent'),
        site: req.headers['x-site'] || 'unknown'
    };
}

function getCookieOptions() {
    return {
        httpOnly: true,
        secure: process.env.COOKIE_SECURE === 'true',
        sameSite: process.env.COOKIE_SAME_SITE || 'lax',
        domain: process.env.COOKIE_DOMAIN || undefined,
        path: '/'
    };
}

function setAuthCookies(res, sessionToken, refreshToken) {
    const cookieOptions = getCookieOptions();
    res.cookie('session_token', sessionToken, {
        ...cookieOptions,
        maxAge: SESSION_EXPIRES_DAYS * 24 * 60 * 60 * 1000
    });
    res.cookie('refresh_token', refreshToken, {
        ...cookieOptions,
        maxAge: REFRESH_EXPIRES_DAYS * 24 * 60 * 60 * 1000
    });
}

function clearAuthCookies(res) {
    const cookieOptions = getCookieOptions();
    res.clearCookie('session_token', cookieOptions);
    res.clearCookie('refresh_token', cookieOptions);
}

function publicUser(user) {
    return {
        id: user.id,
        account: user.account,
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
        email: user.email,
        phone: user.phone
    };
}

function createSessionForUser(userId, req) {
    const { ipAddress, userAgent, site } = getClientInfo(req);
    const sessionToken = generateToken();
    const refreshToken = generateToken();
    Session.create({
        userId,
        sessionToken,
        refreshToken,
        deviceInfo: userAgent,
        ipAddress,
        site,
        expiresAt: getExpiresAt(SESSION_EXPIRES_DAYS),
        refreshExpiresAt: getExpiresAt(REFRESH_EXPIRES_DAYS)
    });
    return { sessionToken, refreshToken };
}

/**
 * 获取 CAPTCHA 验证题
 */
router.get('/captcha', (req, res) => {
    const { captchaId, question } = captcha.generate();
    res.json({ success: true, data: { captchaId, question } });
});

/**
 * 用户注册
 */
router.post('/register', [
    registerLimiter,
    captchaMiddleware,
    body('account').trim().isLength({ min: 3, max: 50 }).withMessage('账号长度为3-50字符')
        .matches(/^[a-zA-Z0-9_]+$/).withMessage('账号只能包含字母、数字和下划线'),
    body('password').isLength({ min: 8, max: 100 }).withMessage('密码长度为8-100字符')
        .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('密码必须包含字母和数字'),
    body('nickname').trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符')
        .escape(),
    body('email').optional({ checkFalsy: true }).isEmail().withMessage('邮箱格式不正确').normalizeEmail(),
    body('phone').optional({ checkFalsy: true }).isMobilePhone('zh-CN').withMessage('手机号格式不正确')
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
            userAgent,
            details: { account }
        });

        const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
        setAuthCookies(res, sessionToken, refreshToken);

        res.json({
            success: true,
            message: '注册成功',
            data: { user: publicUser(user) }
        });
    } catch (error) {
        console.error('注册错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 密码登录
 */
router.post('/login', [
    loginLimiter,
    captchaMiddleware,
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

        const user = User.findByAccount(account) || User.findByEmail(account);
        if (!user) {
            // 不暴露账号是否存在,统一返回相同错误
            UserLog.create({
                userId: null,
                action: 'login_failed',
                site,
                ipAddress,
                userAgent,
                details: { account, reason: 'user_not_found' }
            });
            return res.status(401).json({ success: false, message: '账号或密码错误' });
        }

        // 封禁检查
        if (user.status !== 1) {
            UserLog.create({
                userId: user.id,
                action: 'login_blocked',
                site,
                ipAddress,
                userAgent,
                details: { reason: 'account_banned' }
            });
            return res.status(403).json({ success: false, message: '账号已被封禁,请联系管理员' });
        }

        // 账户锁定检查
        if (User.isLocked(user)) {
            const remainMs = new Date(user.locked_until) - new Date();
            const remainMin = Math.ceil(remainMs / 60000);
            UserLog.create({
                userId: user.id,
                action: 'login_blocked',
                site,
                ipAddress,
                userAgent
            });
            return res.status(429).json({
                success: false,
                message: `账号已被锁定,请 ${remainMin} 分钟后再试`
            });
        }

        const passwordValid = await verifyPassword(password, user.password_hash);
        if (!passwordValid) {
            const updated = User.recordFailedLogin(user.id);
            UserLog.create({
                userId: user.id,
                action: 'login_failed',
                site,
                ipAddress,
                userAgent,
                details: { account, attempts: updated.failed_login_count }
            });
            const remaining = MAX_FAILED_ATTEMPTS - (updated.failed_login_count || 0);
            if (remaining <= 0) {
                return res.status(429).json({
                    success: false,
                    message: '密码错误次数过多,账号已被锁定 15 分钟'
                });
            }
            return res.status(401).json({
                success: false,
                message: `账号或密码错误,剩余尝试次数 ${remaining} 次`
            });
        }

        User.resetFailedLogin(user.id);
        UserLog.create({
            userId: user.id,
            action: 'login',
            site,
            ipAddress,
            userAgent
        });

        const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
        setAuthCookies(res, sessionToken, refreshToken);

        res.json({
            success: true,
            message: '登录成功',
            data: { user: publicUser(user) }
        });
    } catch (error) {
        console.error('登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 发送邮箱验证码
 */
router.post('/send-code', [
    sendCodeLimiter,
    body('email').isEmail().withMessage('请输入有效的邮箱地址').normalizeEmail()
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { email } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);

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
            return res.status(500).json({ success: false, message: '邮件发送失败,请稍后重试' });
        }

        UserLog.create({
            userId: null,
            action: 'send_code',
            site,
            ipAddress,
            userAgent,
            details: { email }
        });

        res.json({
            success: true,
            message: '验证码已发送到您的邮箱'
        });
    } catch (error) {
        console.error('发送验证码错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 邮箱验证码登录/注册
 */
router.post('/login-with-code', [
    loginLimiter,
    body('email').isEmail().withMessage('请输入有效的邮箱地址').normalizeEmail(),
    body('code').isLength({ min: 6, max: 6 }).withMessage('请输入6位验证码'),
    body('nickname').optional({ checkFalsy: true }).trim().isLength({ max: 50 }).withMessage('昵称最多50字符').escape()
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
            UserLog.create({
                userId: null,
                action: 'login_with_code_failed',
                site,
                ipAddress,
                userAgent,
                details: { email }
            });
            return res.status(400).json({ success: false, message: '验证码错误或已过期' });
        }

        let user = User.findByEmail(email);
        const isNewUser = !user;

        if (isNewUser) {
            if (!nickname || nickname.trim() === '') {
                return res.status(400).json({ success: false, message: '新用户请输入昵称' });
            }

            // 邮箱注册用户使用随机强密码占位,后续可通过修改密码或邮箱验证码登录
            const passwordHash = await hashPassword(generateToken(48));
            user = User.create({
                account: email,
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
                userAgent,
                details: { email }
            });
        }

        // 封禁检查(老用户)
        if (!isNewUser && user.status !== 1) {
            UserLog.create({
                userId: user.id,
                action: 'login_blocked',
                site,
                ipAddress,
                userAgent,
                details: { reason: 'account_banned' }
            });
            return res.status(403).json({ success: false, message: '账号已被封禁,请联系管理员' });
        }

        UserLog.create({
            userId: user.id,
            action: 'login_email',
            site,
            ipAddress,
            userAgent
        });

        const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
        setAuthCookies(res, sessionToken, refreshToken);

        res.json({
            success: true,
            message: isNewUser ? '注册并登录成功' : '登录成功',
            data: { user: publicUser(user), isNewUser }
        });
    } catch (error) {
        console.error('邮箱验证码登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 登出
 */
router.post('/logout', authMiddleware, (req, res) => {
    try {
        const sessionToken = req.cookies.session_token;
        if (sessionToken) {
            Session.delete(sessionToken);
        }
        clearAuthCookies(res);

        UserLog.create({
            userId: req.userId,
            action: 'logout',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: getClientInfo(req).ipAddress,
            userAgent: req.get('user-agent')
        });

        res.json({ success: true, message: '登出成功' });
    } catch (error) {
        console.error('登出错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 获取用户信息
 */
router.get('/profile', authMiddleware, (req, res) => {
    try {
        const user = User.findById(req.userId);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        res.json({ success: true, data: { user: publicUser(user) } });
    } catch (error) {
        console.error('获取用户信息错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 上传头像(文件上传)
 */
router.post('/avatar', authMiddleware, (req, res, next) => {
    avatarUpload.single('avatar')(req, res, (err) => {
        if (err) {
            const msg = err instanceof multer.MulterError
                ? (err.code === 'LIMIT_FILE_SIZE' ? '文件大小不能超过 2MB' : err.message)
                : (err.message || '上传失败');
            return res.status(400).json({ success: false, message: msg });
        }
        next();
    });
}, (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: '请选择图片文件' });
        }

        const user = User.findById(req.userId);
        if (!user) {
            // 清理已上传的文件
            fs.unlink(req.file.path, () => {});
            return res.status(404).json({ success: false, message: '用户不存在' });
        }

        // 删除旧头像文件(如果是本地上传的)
        if (user.avatar_url && user.avatar_url.startsWith('/uploads/avatars/')) {
            const oldPath = path.join(__dirname, '..', 'public', user.avatar_url);
            fs.unlink(oldPath, () => {});
        }

        // 保存相对路径,由前端静态服务提供
        const avatarUrl = '/uploads/avatars/' + req.file.filename;
        const updated = User.update(req.userId, { avatarUrl });
        if (!updated) {
            return res.status(500).json({ success: false, message: '更新失败' });
        }

        const { ipAddress, userAgent, site } = getClientInfo(req);
        UserLog.create({
            userId: user.id,
            action: 'update_avatar',
            site,
            ipAddress,
            userAgent
        });

        res.json({ success: true, message: '头像上传成功', data: { avatarUrl } });
    } catch (error) {
        console.error('头像上传错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 更新用户资料
 */
router.put('/profile', authMiddleware, [
    body('nickname').optional({ checkFalsy: true }).trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符').escape(),
    body('avatarUrl').optional({ checkFalsy: true }).isURL().withMessage('头像URL格式不正确'),
    body('email').optional({ checkFalsy: true }).isEmail().withMessage('邮箱格式不正确').normalizeEmail()
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { nickname, avatarUrl, email } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);

        // 如果提供了邮箱,检查是否已被其他用户占用
        if (email) {
            const existing = User.findByEmail(email);
            if (existing && existing.id !== req.userId) {
                return res.status(400).json({ success: false, message: '该邮箱已被其他账号使用' });
            }
        }

        const user = User.update(req.userId, { nickname, avatarUrl, email });
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }

        UserLog.create({
            userId: user.id,
            action: 'update_profile',
            site,
            ipAddress,
            userAgent,
            details: { nickname: !!nickname, avatarUrl: !!avatarUrl, email: !!email }
        });

        res.json({ success: true, message: '更新成功', data: { user: publicUser(user) } });
    } catch (error) {
        console.error('更新用户信息错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 修改密码(敏感操作,记录日志)
 */
router.put('/password', authMiddleware, [
    body('currentPassword').notEmpty().withMessage('请输入当前密码'),
    body('newPassword').isLength({ min: 8, max: 100 }).withMessage('新密码长度为8-100字符')
        .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('新密码必须包含字母和数字')
        .custom((value, { req }) => value !== req.body.currentPassword).withMessage('新密码不能与旧密码相同')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { currentPassword, newPassword } = req.body;
        const { ipAddress, userAgent, site } = getClientInfo(req);

        const user = User.findById(req.userId);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }

        const valid = await verifyPassword(currentPassword, user.password_hash);
        if (!valid) {
            UserLog.create({
                userId: user.id,
                action: 'change_password_failed',
                site,
                ipAddress,
                userAgent
            });
            return res.status(401).json({ success: false, message: '当前密码错误' });
        }

        const newPasswordHash = await hashPassword(newPassword);
        User.update(user.id, { passwordHash: newPasswordHash });

        // 修改密码后吊销该用户所有其它会话,强制重新登录
        Session.deleteByUserId(user.id);
        clearAuthCookies(res);

        const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
        setAuthCookies(res, sessionToken, refreshToken);

        UserLog.create({
            userId: user.id,
            action: 'change_password',
            site,
            ipAddress,
            userAgent
        });

        res.json({ success: true, message: '密码修改成功,其他设备已登出' });
    } catch (error) {
        console.error('修改密码错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 刷新会话(使用 refresh token,独立于 session 过期)
 */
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

        // 使用 refresh token 自己的过期时间校验
        const nowTime = new Date();
        const refreshExpires = new Date(session.refresh_expires_at || session.expires_at);
        if (refreshExpires < nowTime) {
            Session.delete(session.session_token);
            return res.status(401).json({ success: false, message: '会话已过期' });
        }

        const user = User.findById(session.user_id);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }

        // 轮换 session token(refresh token 可保留以支持连续刷新)
        const newSessionToken = generateToken();
        const { ipAddress, userAgent, site } = getClientInfo(req);
        Session.create({
            userId: user.id,
            sessionToken: newSessionToken,
            refreshToken: session.refresh_token,
            deviceInfo: session.device_info,
            ipAddress,
            site,
            expiresAt: getExpiresAt(SESSION_EXPIRES_DAYS),
            refreshExpiresAt: getExpiresAt(REFRESH_EXPIRES_DAYS)
        });
        Session.delete(session.session_token);

        setAuthCookies(res, newSessionToken, session.refresh_token);

        res.json({
            success: true,
            data: { user: publicUser(user) }
        });
    } catch (error) {
        console.error('刷新会话错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 检查登录状态
 */
router.get('/check', authMiddleware, (req, res) => {
    try {
        const user = User.findById(req.userId);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        res.json({ success: true, data: { user: publicUser(user) } });
    } catch (error) {
        console.error('检查登录状态错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 第一方应用 OAuth 简化登录
 * GET /api/auth/oauth/login?code=xxx&client_id=xxx&redirect_uri=xxx
 *
 * 消费 OAuth 授权码并直接签发会话(免 client_secret,面向第一方应用如 Azkpop/Azmusic)。
 * 与标准流程 /api/oauth/token + /api/oauth/userinfo 等价,但一步完成并建立本服务会话。
 */
router.get('/oauth/login', async (req, res) => {
    try {
        const { code, client_id, redirect_uri } = req.query;
        if (!code || !client_id || !redirect_uri) {
            return res.status(400).json({ success: false, message: '缺少必填参数' });
        }

        const client = Client.findByClientId(client_id);
        if (!client) {
            return res.status(404).json({ success: false, message: '应用不存在' });
        }
        if (!Client.validateRedirectUri(client, redirect_uri)) {
            return res.status(400).json({ success: false, message: '重定向地址未授权' });
        }

        // 消费授权码(单次使用/过期/客户端匹配/URI 一致校验)
        const result = AuthorizationCode.consume(code, client_id, redirect_uri);
        if (!result.valid) {
            const errorMap = {
                code_not_found: '授权码不存在',
                code_expired: '授权码已过期',
                client_mismatch: '授权码与客户端不匹配',
                redirect_uri_mismatch: '重定向地址与授权时不一致',
                code_replayed: '授权码已被使用(请重新授权)'
            };
            return res.status(400).json({ success: false, message: errorMap[result.reason] || '授权码无效' });
        }

        const user = User.findById(result.record.user_id);
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }

        // 记录授权关系 + 签发会话 Cookie
        OAuthAuthorization.record(user.id, client_id, result.record.scope);
        const { ipAddress, userAgent, site } = getClientInfo(req);
        const { sessionToken, refreshToken } = createSessionForUser(user.id, req);
        setAuthCookies(res, sessionToken, refreshToken);

        UserLog.create({
            userId: user.id,
            action: 'oauth_first_party_login',
            site,
            ipAddress,
            userAgent,
            details: { clientId: client_id }
        });

        res.json({
            success: true,
            message: '登录成功',
            data: {
                user: publicUser(user),
                token: sessionToken,
                refreshToken
            }
        });
    } catch (error) {
        console.error('OAuth 简化登录错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

module.exports = router;

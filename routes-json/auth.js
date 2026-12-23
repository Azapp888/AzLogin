// /api/auth 的三种存储共用同一份实现。
// 模型是 Promise 契约,即使 JSON/SQLite 同步返回也统一 await:
// 漏 await 会令 bcrypt 校验恒真(任意密码可登录)或把 Promise 写进库(账号之后无法登录)。
// 入口:server-json.js 用本文件默认导出;server.js / server-sqlite.js 分别经 routes/auth.js、routes-sqlite/auth.js。
const express = require('express');
const { body } = require('express-validator');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { hashPassword, verifyPassword, generateToken, generateVerificationCode } = require('../utils/crypto');
const { detectImageExt } = require('../utils/image-sniff');
const { hasUsablePasswordHash, NO_PASSWORD_MESSAGE, getRefreshAbsoluteExpiry, emailsMatch } = require('../utils/auth-guards');
const emailService = require('../utils/email');
const captchaService = require('../utils/captcha');
const { loginLimiter, registerLimiter, sendCodeLimiter, captchaMiddleware } = require('../middleware/security');
const { validRoute } = require('../middleware/respond');
const common = require('../utils/auth-common');

const MAX_FAILED_ATTEMPTS = 5;
const AVATAR_DIR = path.join(__dirname, '..', 'public', 'uploads', 'avatars');
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
// 先收进内存:扩展名只能由 magic bytes 决定,磁盘上的文件名绝不能取自 originalname
const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, cb) => ALLOWED_MIME.includes(file.mimetype) ? cb(null, true) : cb(new Error('仅支持 JPG/PNG/GIF/WebP 格式'))
});

// 在 router 上注册全部 /api/auth 端点。
// models: {User, Session, UserLog, EmailVerification};options: {authMiddleware, captcha?, avatar?, passwordField?}
function registerAuthRoutes(router, models, options) {
    const { User, Session, UserLog, EmailVerification } = models;
    const authMiddleware = options.authMiddleware;
    const passwordField = options.passwordField || 'currentPassword';
    const log = (data, req) => UserLog.create({ ...data, ...common.getClientInfo(req) });
    const startSession = (res, req, userId) => common.startSession({ Session }, res, req, userId);
    const serverError = (res, label, error) => {
        console.error(`${label}:`, error);
        res.status(500).json({ success: false, message: '服务器错误' });
    };

    router.get('/captcha', (req, res) => {
        const { captchaId, question } = captchaService.generate();
        res.json({ success: true, data: { captchaId, question } });
    });

    router.post('/register', [
        registerLimiter,
        ...(options.captcha ? [captchaMiddleware] : []),
        body('account').trim().isLength({ min: 3, max: 50 }).withMessage('账号长度为3-50字符')
            .matches(/^[a-zA-Z0-9_]+$/).withMessage('账号只能包含字母、数字和下划线'),
        body('password').isLength({ min: 8, max: 100 }).withMessage('密码长度为8-100字符')
            .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('密码必须包含字母和数字'),
        body('nickname').trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符').escape(),
        body('email').optional({ checkFalsy: true }).isEmail().withMessage('邮箱格式不正确').normalizeEmail(),
        body('phone').optional({ checkFalsy: true }).isMobilePhone('zh-CN').withMessage('手机号格式不正确'),
        body('avatarUrl').optional({ checkFalsy: true }).isURL({ require_protocol: true }).withMessage('头像URL格式不正确')
    ], validRoute('注册错误', async (req, res) => {
        const { password, nickname, email, phone, avatarUrl } = req.body;
        // 账号/邮箱统一小写存取,避免 Test / test 绕过唯一性判断
        const account = String(req.body.account).toLowerCase();
        const normalizedEmail = email ? String(email).toLowerCase() : null;
        if (await User.exists(account)) {
            return res.status(400).json({ success: false, message: '账号已存在' });
        }
        // 邮箱唯一:否则攻击者可以抢注他人邮箱,占住验证码登录入口
        if (normalizedEmail && await User.findByEmail(normalizedEmail)) {
            return res.status(400).json({ success: false, message: '该邮箱已被使用' });
        }
        const passwordHash = await hashPassword(password);
        const user = await User.create({ account, email: normalizedEmail, phone, nickname, avatarUrl, passwordHash });
        await log({ userId: user.id, action: 'register', details: { account } }, req);
        await startSession(res, req, user.id);
        res.json({ success: true, message: '注册成功', data: { user: common.publicUser(user) } });
    }));

    router.post('/login', [
        loginLimiter,
        ...(options.captcha ? [captchaMiddleware] : []),
        body('account').trim().notEmpty().withMessage('请输入账号'),
        body('password').notEmpty().withMessage('请输入密码')
    ], validRoute('登录错误', async (req, res) => {
            const { account, password } = req.body;
            const user = (await User.findByAccount(account)) || (await User.findByEmail(account));
            if (!user) {
                // 不暴露账号是否存在
                await log({ userId: null, action: 'login_failed', details: { account, reason: 'user_not_found' } }, req);
                return res.status(401).json({ success: false, message: '账号或密码错误' });
            }
            if (user.status !== 1) {
                await log({ userId: user.id, action: 'login_blocked', details: { reason: 'account_banned' } }, req);
                return res.status(403).json({ success: false, message: '账号已被封禁,请联系管理员' });
            }
            if (User.isLocked(user)) {
                const remainMin = Math.ceil((new Date(user.locked_until) - new Date()) / 60000);
                await log({ userId: user.id, action: 'login_blocked' }, req);
                return res.status(429).json({ success: false, message: `账号已被锁定,请 ${remainMin} 分钟后再试` });
            }
            // 历史污染数据(如 password_hash={})给明确提示,不计失败次数、不 500
            if (!hasUsablePasswordHash(user)) {
                await log({ userId: user.id, action: 'login_no_password', details: { reason: 'password_hash_missing' } }, req);
                return res.status(400).json({ success: false, message: NO_PASSWORD_MESSAGE });
            }
            // 必须 await:verifyPassword 返回 Promise,`!Promise` 恒为 false → 任意密码都能登录
            const passwordValid = await verifyPassword(password, user.password_hash);
            if (!passwordValid) {
                const updated = await User.recordFailedLogin(user.id);
                await log({ userId: user.id, action: 'login_failed', details: { account, attempts: updated.failed_login_count } }, req);
                const remaining = MAX_FAILED_ATTEMPTS - (updated.failed_login_count || 0);
                if (remaining <= 0) {
                    return res.status(429).json({ success: false, message: '密码错误次数过多,账号已被锁定 15 分钟' });
                }
                return res.status(401).json({ success: false, message: `账号或密码错误,剩余尝试次数 ${remaining} 次` });
            }
            await User.resetFailedLogin(user.id);
            await log({ userId: user.id, action: 'login' }, req);
            await startSession(res, req, user.id);
            res.json({ success: true, message: '登录成功', data: { user: common.publicUser(user) } });
    }));

    router.post('/send-code', [
        sendCodeLimiter,
        body('email').isEmail().withMessage('请输入有效的邮箱地址').normalizeEmail()
    ], validRoute('发送验证码错误', async (req, res) => {
        const { email } = req.body;
        if (!await EmailVerification.canSend(email)) {
            return res.status(400).json({ success: false, message: '请等待60秒后再试' });
        }
        const code = generateVerificationCode();
        await EmailVerification.createOrUpdate(email, code, new Date(Date.now() + 5 * 60 * 1000));
        try {
            await emailService.sendVerificationCode(email, code);
        } catch (emailError) {
            console.error('发送邮件错误:', emailError);
            return res.status(500).json({ success: false, message: '邮件发送失败,请稍后重试' });
        }
        await log({ userId: null, action: 'send_code', details: { email } }, req);
        res.json({ success: true, message: '验证码已发送到您的邮箱' });
    }));

    router.post('/login-with-code', [
        loginLimiter,
        body('email').isEmail().withMessage('请输入有效的邮箱地址').normalizeEmail(),
        body('code').isLength({ min: 6, max: 6 }).withMessage('请输入6位验证码'),
        body('nickname').optional({ checkFalsy: true }).trim().isLength({ max: 50 }).withMessage('昵称最多50字符').escape()
    ], validRoute('邮箱验证码登录错误', async (req, res) => {
            const { email, code, nickname } = req.body;
            if (!await EmailVerification.verify(email, code)) {
                await log({ userId: null, action: 'login_with_code_failed', details: { email } }, req);
                return res.status(400).json({ success: false, message: '验证码错误或已过期' });
            }
            let user = null;
            const matches = await User.findAllByEmail(email);
            if (matches.length > 1) {
                // 邮箱不唯一时无法判定是谁的账号,直接拒绝而不是随机落进某个账号
                await log({ userId: null, action: 'login_with_code_failed', details: { email, reason: 'email_ambiguous', matched: matches.length } }, req);
                return res.status(400).json({ success: false, message: '该邮箱关联多个账号,请联系管理员' });
            }
            if (matches.length === 1) {
                const candidate = matches[0];
                // 命中账号的邮箱必须与输入一字不差(大小写/命名空间差异都算不一致)
                if (!emailsMatch(candidate.email, email)) {
                    await log({ userId: null, action: 'login_with_code_failed', details: { email, reason: 'email_mismatch' } }, req);
                    return res.status(400).json({ success: false, message: '该邮箱与账号记录不一致,请联系管理员' });
                }
                user = candidate;
            }
            const isNewUser = !user;
            if (isNewUser) {
                if (!nickname || nickname.trim() === '') {
                    return res.status(400).json({ success: false, message: '新用户请输入昵称' });
                }
                // 随机强密码占位,后续可通过改密或验证码登录
                const passwordHash = await hashPassword(generateToken(48));
                user = await User.create({ account: String(email).toLowerCase(), email: String(email).toLowerCase(), passwordHash, nickname: nickname.trim(), avatarUrl: null });
                await log({ userId: user.id, action: 'register_email', details: { email } }, req);
            } else if (user.status !== 1) {
                await log({ userId: user.id, action: 'login_blocked', details: { reason: 'account_banned' } }, req);
                return res.status(403).json({ success: false, message: '账号已被封禁,请联系管理员' });
            }
            await log({ userId: user.id, action: 'login_email' }, req);
            await startSession(res, req, user.id);
            res.json({
                success: true,
                message: isNewUser ? '注册并登录成功' : '登录成功',
                data: { user: common.publicUser(user), isNewUser }
            });
    }));

    router.post('/logout', authMiddleware, async (req, res) => {
        try {
            await log({ userId: req.userId, action: 'logout' }, req);
            await common.endSession({ Session }, res, req.cookies.session_token);
            res.json({ success: true, message: '登出成功' });
        } catch (error) {
            serverError(res, '登出错误', error);
        }
    });

    const currentUser = async (req, res) => {
        try {
            const user = await User.findById(req.userId);
            if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
            res.json({ success: true, data: { user: common.publicUser(user) } });
        } catch (error) {
            serverError(res, '获取用户信息错误', error);
        }
    };
    router.get('/profile', authMiddleware, currentUser);

    router.put('/profile', authMiddleware, [
        body('nickname').optional({ checkFalsy: true }).trim().isLength({ min: 1, max: 50 }).withMessage('昵称长度为1-50字符').escape(),
        body('avatarUrl').optional({ checkFalsy: true }).isURL().withMessage('头像URL格式不正确'),
        body('email').optional({ checkFalsy: true }).isEmail().withMessage('邮箱格式不正确').normalizeEmail()
    ], validRoute('更新用户信息错误', async (req, res) => {
            const { nickname, avatarUrl, email } = req.body;
            if (email) {
                const existing = await User.findByEmail(email);
                if (existing && existing.id !== req.userId) {
                    return res.status(400).json({ success: false, message: '该邮箱已被其他账号使用' });
                }
            }
            const user = await User.update(req.userId, { nickname, avatarUrl, email });
            if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
            await log({ userId: user.id, action: 'update_profile', details: { nickname: !!nickname, avatarUrl: !!avatarUrl, email: !!email } }, req);
            res.json({ success: true, message: '更新成功', data: { user: common.publicUser(user) } });
    }));

    router.put('/password', authMiddleware, [
        body(passwordField).notEmpty().withMessage('请输入当前密码'),
        body('newPassword').isLength({ min: 8, max: 100 }).withMessage('新密码长度为8-100字符')
            .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('新密码必须包含字母和数字')
            .custom((value, { req }) => value !== req.body[passwordField]).withMessage('新密码不能与旧密码相同')
    ], validRoute('修改密码错误', async (req, res) => {
            const user = await User.findById(req.userId);
            if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
            // 必须 await:否则旧密码校验恒真,任何人都能改他人的密码
            const oldValid = await verifyPassword(req.body[passwordField], user.password_hash);
            if (!oldValid) {
                await log({ userId: user.id, action: 'change_password_failed' }, req);
                return res.status(401).json({ success: false, message: '当前密码错误' });
            }
            const passwordHash = await hashPassword(req.body.newPassword);
            await User.update(user.id, { passwordHash });
            // 改密后吊销该用户所有会话,强制其它设备重新登录
            await Session.deleteByUserId(user.id);
            common.clearAuthCookies(res);
            await startSession(res, req, user.id);
            await log({ userId: user.id, action: 'change_password' }, req);
            res.json({ success: true, message: '密码修改成功,其他设备已登出' });
    }));

    router.post('/refresh', async (req, res) => {
        try {
            const refreshToken = req.cookies?.refresh_token || req.body.refreshToken;
            if (!refreshToken) return res.status(401).json({ success: false, message: '未登录' });
            const session = await Session.findByRefreshToken(refreshToken);
            if (!session) return res.status(401).json({ success: false, message: '会话已过期' });

            // 绝对上限从会话创建时刻算,不随刷新顺延(旧实现每次 now+30d = 永不过期)
            const absoluteExpiry = getRefreshAbsoluteExpiry(session, common.REFRESH_EXPIRES_DAYS);
            if (absoluteExpiry < new Date()) {
                await Session.delete(session.session_token);
                return res.status(401).json({ success: false, message: '会话已过期,请重新登录' });
            }
            const user = await User.findById(session.user_id);
            if (!user) {
                await Session.delete(session.session_token);
                return res.status(404).json({ success: false, message: '用户不存在' });
            }
            // 封禁用户不允许续期
            if (user.status !== 1) {
                await Session.delete(session.session_token);
                return res.status(401).json({ success: false, message: '账号已被禁用' });
            }
            // 轮换:旧 session/refresh 立即失效(一次性使用)
            const newSessionToken = generateToken();
            const newRefreshToken = generateToken();
            const { ipAddress, site } = common.getClientInfo(req);
            await Session.create({
                userId: user.id, sessionToken: newSessionToken, refreshToken: newRefreshToken,
                deviceInfo: session.device_info, ipAddress, site,
                expiresAt: common.getExpiresAt(common.SESSION_EXPIRES_DAYS), refreshExpiresAt: absoluteExpiry
            });
            await Session.delete(session.session_token);
            common.setAuthCookies(res, newSessionToken, newRefreshToken);
            res.json({ success: true, data: { user: common.publicUser(user), refreshToken: newRefreshToken } });
        } catch (error) {
            serverError(res, '刷新会话错误', error);
        }
    });

    router.get('/check', authMiddleware, currentUser);

    // 头像上传:扩展名只由文件头决定。
    // 已移除 GET /api/auth/oauth/login(免 client_secret 换会话,S1-8);标准入口是 /api/oauth/token + /api/oauth/userinfo。
    if (options.avatar) {
        fs.mkdirSync(AVATAR_DIR, { recursive: true });
        router.post('/avatar', authMiddleware, (req, res, next) => {
            avatarUpload.single('avatar')(req, res, (err) => {
                if (!err) return next();
                const msg = err instanceof multer.MulterError
                    ? (err.code === 'LIMIT_FILE_SIZE' ? '文件大小不能超过 2MB' : err.message)
                    : (err.message || '上传失败');
                res.status(400).json({ success: false, message: msg });
            });
        }, async (req, res) => {
            try {
                if (!req.file) return res.status(400).json({ success: false, message: '请选择图片文件' });
                // 只认文件头:改名成 .png 的 HTML/纯文本在这里被拒
                const ext = detectImageExt(req.file.buffer);
                if (!ext) {
                    return res.status(400).json({ success: false, message: '仅支持 JPG/PNG/GIF/WebP 图片文件(内容校验失败)' });
                }
                const user = await User.findById(req.userId);
                if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
                const filename = `avatar_${req.userId}_${crypto.randomBytes(8).toString('hex')}${ext}`;
                fs.writeFileSync(path.join(AVATAR_DIR, filename), req.file.buffer);
                // 删除旧头像文件(如果是本地上传的)
                if (user.avatar_url && user.avatar_url.startsWith('/uploads/avatars/')) {
                    fs.unlink(path.join(__dirname, '..', 'public', user.avatar_url), () => {});
                }
                const avatarUrl = '/uploads/avatars/' + filename;
                if (!await User.update(req.userId, { avatarUrl })) {
                    return res.status(500).json({ success: false, message: '更新失败' });
                }
                await log({ userId: user.id, action: 'update_avatar' }, req);
                res.json({ success: true, message: '头像上传成功', data: { avatarUrl } });
            } catch (error) {
                serverError(res, '头像上传错误', error);
            }
        });
    }

    return router;
}

const jsonModels = require('../models-json');
const jsonAuthMiddleware = require('../middleware/auth-json');
const defaultRouter = express.Router();
registerAuthRoutes(defaultRouter, jsonModels, { authMiddleware: jsonAuthMiddleware, captcha: true, avatar: true });

module.exports = defaultRouter;
module.exports.registerAuthRoutes = registerAuthRoutes;

const rateLimit = require('express-rate-limit');
const captcha = require('../utils/captcha');

/**
 * 通用 API 速率限制:每个 IP 每分钟最多 60 次请求
 */
const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: '请求过于频繁,请稍后再试' }
});

/**
 * 登录接口速率限制:每个 IP 每分钟最多 10 次登录尝试
 */
const loginLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: '登录尝试过于频繁,请稍后再试' }
});

/**
 * 注册接口速率限制:与登录分离,每个 IP 每分钟最多 5 次注册
 */
const registerLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: '注册请求过于频繁,请稍后再试' }
});

/**
 * 发送验证码速率限制:每个 IP 每分钟最多 3 次
 */
const sendCodeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 3,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: '验证码发送过于频繁,请稍后再试' }
});

/**
 * CAPTCHA 校验中间件
 * 要求请求体携带 captchaId 和 captchaAnswer
 */
function captchaMiddleware(req, res, next) {
    const { captchaId, captchaAnswer } = req.body || {};
    if (!captchaId || captchaAnswer == null) {
        return res.status(400).json({
            success: false,
            message: '请完成验证码校验',
            requireCaptcha: true
        });
    }
    if (!captcha.verify(captchaId, captchaAnswer)) {
        return res.status(400).json({
            success: false,
            message: '验证码错误或已过期',
            requireCaptcha: true
        });
    }
    next();
}

module.exports = {
    apiLimiter,
    loginLimiter,
    registerLimiter,
    sendCodeLimiter,
    captchaMiddleware
};

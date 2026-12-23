const rateLimit = require('express-rate-limit');
const captcha = require('../utils/captcha');

/** 限流器工厂:统一响应体与标准头 */
const limiter = (max, message) => rateLimit({
    windowMs: 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message }
});

// 每个 IP 每分钟:通用 API 60、登录 10、注册 5、发码 3
const apiLimiter = limiter(60, '请求过于频繁,请稍后再试');
const loginLimiter = limiter(10, '登录尝试过于频繁,请稍后再试');
const registerLimiter = limiter(5, '注册请求过于频繁,请稍后再试');
const sendCodeLimiter = limiter(3, '验证码发送过于频繁,请稍后再试');

/**
 * CAPTCHA 校验中间件:要求请求体携带 captchaId 与 captchaAnswer
 */
function captchaMiddleware(req, res, next) {
    const { captchaId, captchaAnswer } = req.body || {};
    if (!captchaId || captchaAnswer == null) {
        return res.status(400).json({ success: false, message: '请完成验证码校验', requireCaptcha: true });
    }
    if (!captcha.verify(captchaId, captchaAnswer)) {
        return res.status(400).json({ success: false, message: '验证码错误或已过期', requireCaptcha: true });
    }
    next();
}

module.exports = { apiLimiter, loginLimiter, registerLimiter, sendCodeLimiter, captchaMiddleware };

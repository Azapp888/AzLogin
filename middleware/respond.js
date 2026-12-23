/**
 * Express 路由公共部件:参数校验结果 → 400,统一错误捕获,以及统一的响应辅助。
 * 所有路由段(JSON / SQL / 前端)共用同一套返回体契约。
 */
const { validationResult } = require('express-validator');

/** 返回 true 表示已响应(调用方应立即 return) */
function rejectInvalid(req, res) {
    const errors = validationResult(req);
    if (errors.isEmpty()) return false;
    res.status(400).json({ success: false, message: errors.array()[0].msg });
    return true;
}

/**
 * 统一错误捕获:处理器抛错时记录日志并回 500;响应已发出则交给错误中间件。
 * 用法: router.get('/x', route('X 错误', async (req, res) => { ... }));
 */
function route(label, fn) {
    return async (req, res, next) => {
        try {
            await fn(req, res, next);
        } catch (error) {
            console.error(`${label}:`, error);
            if (res.headersSent) return next(error);
            res.status(500).json({ success: false, message: '服务器错误' });
        }
    };
}

/** 带参数校验的错误捕获(校验失败直接 400,不再进入处理器) */
function validRoute(label, fn) {
    return route(label, async (req, res, next) => {
        if (rejectInvalid(req, res)) return;
        await fn(req, res, next);
    });
}

module.exports = { rejectInvalid, route, validRoute };

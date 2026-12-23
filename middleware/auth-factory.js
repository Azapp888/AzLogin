/**
 * 会话鉴权中间件。
 *
 * 顺序固定为:无 token → 401;会话不存在/已吊销 → 401;会话过期 → 删会话并 401;
 * 用户不存在 → 删会话并 401;账号封禁 → 删会话并 401。
 * 每次请求都回查用户:封禁/删号必须立即生效,不能等会话自然过期。
 *
 * 三个入口共用这一份判定,只是注入的模型不同(JSON / MySQL / SQLite)。
 */
module.exports = function createAuthMiddleware(models) {
    const { Session, User } = models;

    return async function authMiddleware(req, res, next) {
        try {
            const token = req.cookies?.session_token || req.headers.authorization?.replace('Bearer ', '');
            if (!token) {
                return res.status(401).json({ success: false, message: '未登录' });
            }
            const session = await Session.findBySessionToken(token);
            if (!session) {
                return res.status(401).json({ success: false, message: '会话无效或已过期' });
            }
            if (new Date(session.expires_at) < new Date()) {
                await Session.delete(token);
                return res.status(401).json({ success: false, message: '会话已过期' });
            }
            // 每次请求都回查账号状态:封禁必须立即生效,而不是等会话自然过期
            const user = await User.findById(session.user_id);
            if (!user) {
                await Session.delete(token);
                return res.status(401).json({ success: false, message: '用户不存在' });
            }
            if (user.status !== 1) {
                await Session.delete(token);
                return res.status(401).json({ success: false, message: '账号已被禁用' });
            }
            req.userId = session.user_id;
            req.user = user;
            req.session = session;
            next();
        } catch (error) {
            // async 中间件必须兜住拒绝,否则存储抖动会变成未捕获拒绝并打挂进程
            next(error);
        }
    };
};

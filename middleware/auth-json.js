const Session = require('../models-json/Session');
const User = require('../models-json/User');

function authMiddleware(req, res, next) {
    try {
        const sessionToken = req.cookies.session_token;
        if (!sessionToken) {
            return res.status(401).json({ success: false, message: '未登录' });
        }

        const session = Session.findBySessionToken(sessionToken);
        if (!session) {
            return res.status(401).json({ success: false, message: '会话已过期' });
        }

        const nowTime = new Date();
        if (new Date(session.expires_at) < nowTime) {
            Session.delete(sessionToken);
            return res.status(401).json({ success: false, message: '会话已过期' });
        }

        // 每次请求都回查账号状态:封禁必须立即生效,而不是等会话自然过期
        const user = User.findById(session.user_id);
        if (!user) {
            Session.delete(sessionToken);
            return res.status(401).json({ success: false, message: '用户不存在' });
        }
        if (user.status !== 1) {
            Session.delete(sessionToken);
            return res.status(401).json({ success: false, message: '账号已被禁用' });
        }

        req.userId = session.user_id;
        req.user = user;
        req.session = session;
        next();
    } catch (error) {
        console.error('认证中间件错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
}

module.exports = authMiddleware;

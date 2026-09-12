const Session = require('../models-json/Session');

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
        
        req.userId = session.user_id;
        req.session = session;
        next();
    } catch (error) {
        console.error('认证中间件错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
}

module.exports = authMiddleware;

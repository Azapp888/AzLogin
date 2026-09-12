const { verifyToken } = require('../utils/jwt');
const Session = require('../models/Session');
const User = require('../models/User');

async function authMiddleware(req, res, next) {
    const token = req.cookies?.session_token || req.headers['authorization']?.replace('Bearer ', '');
    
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
    
    const user = await User.findById(session.user_id);
    if (!user) {
        return res.status(401).json({ success: false, message: '用户不存在' });
    }
    
    if (user.status !== 1) {
        return res.status(403).json({ success: false, message: '账号已被禁用' });
    }
    
    req.user = user;
    req.session = session;
    next();
}

module.exports = authMiddleware;

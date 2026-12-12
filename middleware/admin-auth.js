const authMiddleware = require('./auth-json');
const User = require('../models-json/User');

/**
 * 判断用户是否为管理员
 *
 * 唯一的判定依据是用户记录里的 role 字段。
 * 不再支持 ADMIN_ACCOUNTS 环境变量匹配 —— 账号名来自可自注册的 /api/auth/register,
 * 用账号名判定等于"谁先注册谁就是管理员"(审计 S1-5)。
 */
function isAdminUser(user) {
    if (!user) return false;
    return user.role === 'admin';
}

/**
 * 管理员中间件:先校验登录会话(含封禁检查),再校验管理员身份
 */
function adminMiddleware(req, res, next) {
    authMiddleware(req, res, () => {
        const user = User.findById(req.userId);
        if (!user || !isAdminUser(user)) {
            return res.status(403).json({ success: false, message: '无管理员权限' });
        }
        req.adminUser = user;
        next();
    });
}

module.exports = adminMiddleware;
module.exports.isAdminUser = isAdminUser;

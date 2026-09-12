const authMiddleware = require('./auth-json');
const User = require('../models-json/User');

/**
 * 管理员账号列表(环境变量 ADMIN_ACCOUNTS,逗号分隔)
 * 例如: ADMIN_ACCOUNTS=1325109145@qq.com,admin
 */
function getAdminAccounts() {
    return (process.env.ADMIN_ACCOUNTS || '')
        .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

/**
 * 判断用户是否为管理员
 * 两种途径:
 * 1. 用户记录的 role === 'admin' 或 is_admin === true
 * 2. 账号出现在 ADMIN_ACCOUNTS 环境变量中
 */
function isAdminUser(user) {
    if (!user) return false;
    if (user.role === 'admin' || user.is_admin === true) return true;
    const accounts = getAdminAccounts();
    return accounts.includes(String(user.account || '').toLowerCase());
}

/**
 * 管理员中间件:先校验登录会话,再校验管理员身份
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

/**
 * 管理员鉴权中间件:先校验登录会话(含封禁检查),再校验管理员身份。
 *
 * 管理员唯一判定依据是用户记录里的 role 字段。不支持 ADMIN_ACCOUNTS 环境变量
 * 匹配账号名:账号来自可自注册的注册接口,用账号名判定等于"谁先注册谁就是管理员"(S1-5)。
 */
const authMiddleware = require('./auth-json');
const User = require('../models-json/User');

function isAdminUser(user) {
    if (!user) return false;
    return user.role === 'admin';
}

function adminMiddleware(req, res, next) {
    authMiddleware(req, res, () => {
        const user = User.findById(req.userId);
        if (!isAdminUser(user)) {
            return res.status(403).json({ success: false, message: '无管理员权限' });
        }
        req.adminUser = user;
        next();
    });
}

module.exports = adminMiddleware;
module.exports.isAdminUser = isAdminUser;

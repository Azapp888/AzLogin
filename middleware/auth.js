/**
 * 会话鉴权中间件(MySQL 存储):判定逻辑在 auth-factory.js,这里注入 MySQL 模型。
 */
const createAuthMiddleware = require('./auth-factory');
const models = require('../models');

module.exports = createAuthMiddleware(models);

/**
 * 会话鉴权中间件(SQLite 存储):判定逻辑在 auth-factory.js,这里注入 SQLite 模型。
 */
const createAuthMiddleware = require('./auth-factory');
const models = require('../models-sqlite');

module.exports = createAuthMiddleware(models);

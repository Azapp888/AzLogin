/**
 * 会话鉴权中间件(JSON 存储):判定逻辑在 auth-factory.js,这里注入 JSON 模型。
 */
const createAuthMiddleware = require('./auth-factory');
const models = require('../models-json');

module.exports = createAuthMiddleware(models);

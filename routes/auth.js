/**
 * /api/auth 路由(MySQL 入口,异步 mysql2 模型)。
 *
 * 处理器与 JSON/SQLite 入口共用 routes-json/auth.js 的 registerAuthRoutes;
 * 本入口的密码字段沿用既有契约 oldPassword。
 */
const express = require('express');
const models = require('../models');
const authMiddleware = require('../middleware/auth');
const registerAuthRoutes = require('../routes-json/auth').registerAuthRoutes;

const router = express.Router();
registerAuthRoutes(router, models, { authMiddleware, passwordField: 'oldPassword' });

module.exports = router;

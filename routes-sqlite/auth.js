/**
 * /api/auth 路由(SQLite 入口)。
 *
 * 处理器与 JSON 入口共用 routes-json/auth.js 的 registerAuthRoutes(统一 await 的 Promise 契约),
 * 本入口不提供 CAPTCHA 与头像上传,密码字段沿用既有契约 oldPassword。
 */
const express = require('express');
const models = require('../models-sqlite');
const authMiddleware = require('../middleware/auth-sqlite');
const registerAuthRoutes = require('../routes-json/auth').registerAuthRoutes;

const router = express.Router();
registerAuthRoutes(router, models, { authMiddleware, passwordField: 'oldPassword' });

module.exports = router;

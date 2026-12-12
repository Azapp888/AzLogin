const express = require('express');
const { body, validationResult } = require('express-validator');
const Client = require('../models-json/Client');
const UserLog = require('../models-json/UserLog');
const authMiddleware = require('../middleware/auth-json');
const { apiLimiter } = require('../middleware/security');

const router = express.Router();

/**
 * 创建新的 OAuth 客户端应用
 * POST /api/clients
 */
router.post('/', [
    authMiddleware,
    apiLimiter,
    body('appName').trim().isLength({ min: 1, max: 50 }).withMessage('应用名称长度为1-50字符'),
    body('redirectUris').isArray({ min: 1 }).withMessage('至少需要一个重定向地址'),
    body('redirectUris.*').custom((value) => {
        // 宽松 URL 校验,支持 localhost 和内网地址
        try {
            const url = new URL(value);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                throw new Error('仅支持 http/https 协议');
            }
            return true;
        } catch {
            throw new Error('重定向地址必须是合法的 http(s) URL');
        }
    }),
    body('allowedScopes').optional().isArray().withMessage('权限列表格式错误')
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { appName, description, redirectUris, allowedScopes, logoUrl } = req.body;
        const client = Client.create({
            ownerId: req.userId,
            appName,
            description,
            redirectUris,
            allowedScopes: allowedScopes || ['read'],
            logoUrl
        });

        UserLog.create({
            userId: req.userId,
            action: 'oauth_client_create',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { clientId: client.client_id, appName }
        });

        res.json({
            success: true,
            message: '客户端创建成功,请妥善保管 client_secret(仅显示一次)',
            data: {
                client_id: client.client_id,
                client_secret: client.client_secret,
                app_name: client.app_name,
                redirect_uris: client.redirect_uris,
                allowed_scopes: client.allowed_scopes
            }
        });
    } catch (error) {
        console.error('创建客户端错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 获取客户端列表
 * GET /api/clients
 */
router.get('/', authMiddleware, (req, res) => {
    try {
        const clients = Client.list(req.userId);
        res.json({ success: true, data: { clients } });
    } catch (error) {
        console.error('获取客户端列表错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 重新生成 client_secret
 * POST /api/clients/:clientId/regenerate
 */
router.post('/:clientId/regenerate', [
    authMiddleware,
    apiLimiter
], async (req, res) => {
    try {
        const { clientId } = req.params;
        // 属主校验:非属主一律按"不存在"处理,避免用状态码差异枚举他人 client_id
        if (!Client.isOwner(clientId, req.userId)) {
            return res.status(404).json({ success: false, message: '客户端不存在' });
        }
        const result = await Client.regenerateSecret(clientId);
        if (!result) {
            return res.status(404).json({ success: false, message: '客户端不存在' });
        }

        UserLog.create({
            userId: req.userId,
            action: 'oauth_client_regenerate_secret',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { clientId }
        });

        res.json({
            success: true,
            message: 'client_secret 已重新生成,旧密钥立即失效',
            data: result
        });
    } catch (error) {
        console.error('重新生成 secret 错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 吊销客户端
 * POST /api/clients/:clientId/revoke
 */
router.post('/:clientId/revoke', [
    authMiddleware,
    apiLimiter
], (req, res) => {
    try {
        const { clientId } = req.params;
        if (!Client.isOwner(clientId, req.userId)) {
            return res.status(404).json({ success: false, message: '客户端不存在' });
        }
        const revoked = Client.revoke(clientId);
        if (!revoked) {
            return res.status(404).json({ success: false, message: '客户端不存在' });
        }

        UserLog.create({
            userId: req.userId,
            action: 'oauth_client_revoke',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { clientId }
        });

        res.json({ success: true, message: '客户端已吊销' });
    } catch (error) {
        console.error('吊销客户端错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 获取单个客户端详情(不返回 secret)
 * GET /api/clients/:clientId
 */
router.get('/:clientId', authMiddleware, (req, res) => {
    try {
        const { clientId } = req.params;
        if (!Client.isOwner(clientId, req.userId)) {
            return res.status(404).json({ success: false, message: '客户端不存在' });
        }
        const client = Client.findByClientId(clientId);
        if (!client) {
            return res.status(404).json({ success: false, message: '客户端不存在' });
        }
        res.json({
            success: true,
            data: {
                client_id: client.client_id,
                app_name: client.app_name,
                description: client.description,
                logo_url: client.logo_url,
                redirect_uris: client.redirect_uris,
                allowed_scopes: client.allowed_scopes,
                status: client.status
            }
        });
    } catch (error) {
        console.error('获取客户端详情错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

module.exports = router;

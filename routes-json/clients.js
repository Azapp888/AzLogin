const express = require('express');
const { body } = require('express-validator');
const Client = require('../models-json/Client');
const UserLog = require('../models-json/UserLog');
const { getClientInfo, publicClient } = require('../utils/auth-common');
const { route, validRoute } = require('../middleware/respond');
const authMiddleware = require('../middleware/auth-json');
const { apiLimiter } = require('../middleware/security');

const router = express.Router();
const log = (data, req) => UserLog.create({ ...data, ...getClientInfo(req) });

const guarded = [authMiddleware, apiLimiter];

// 非属主一律按"不存在"处理,避免用状态码差异枚举他人的 client_id
function ownedOr404(req, res) {
    const { clientId } = req.params;
    const client = Client.isOwner(clientId, req.userId) ? Client.findByClientId(clientId) : null;
    if (!client) res.status(404).json({ success: false, message: '客户端不存在' });
    return client;
}

router.post('/', [
    ...guarded,
    body('appName').trim().isLength({ min: 1, max: 50 }).withMessage('应用名称长度为1-50字符'),
    body('redirectUris').isArray({ min: 1 }).withMessage('至少需要一个重定向地址'),
    body('redirectUris.*').custom((value) => {
        // 宽松 URL 校验,支持 localhost 和内网地址
        try {
            const url = new URL(value);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error();
            return true;
        } catch {
            throw new Error('重定向地址必须是合法的 http(s) URL');
        }
    }),
    body('allowedScopes').optional({ checkFalsy: true }).isArray().withMessage('权限列表格式错误')
], validRoute('创建客户端错误', (req, res) => {
    const { appName, description, redirectUris, allowedScopes, logoUrl } = req.body;
    // admin scope 只对管理员开放:否则任意用户可注册"可管理账户"的应用诱导他人授权(S1-12)
    const scopes = Array.isArray(allowedScopes) && allowedScopes.length ? allowedScopes : ['read'];
    if (scopes.includes('admin') && (!req.user || req.user.role !== 'admin')) {
        return res.status(403).json({ success: false, message: 'admin 权限仅管理员可申请' });
    }
    const client = Client.create({ ownerId: req.userId, appName, description, redirectUris, allowedScopes: scopes, logoUrl });
    log({ userId: req.userId, action: 'oauth_client_create', details: { clientId: client.client_id, appName } }, req);
    res.json({
        success: true,
        message: '客户端创建成功,请妥善保管 client_secret(仅显示一次)',
        data: {
            client_id: client.client_id, client_secret: client.client_secret, app_name: client.app_name,
            redirect_uris: client.redirect_uris, allowed_scopes: client.allowed_scopes
        }
    });
}));

router.get('/', authMiddleware, route('获取客户端列表错误', (req, res) => {
    res.json({ success: true, data: { clients: Client.list(req.userId) } });
}));

router.post('/:clientId/regenerate', guarded, route('重新生成 secret 错误', async (req, res) => {
    if (!ownedOr404(req, res)) return;
    const result = await Client.regenerateSecret(req.params.clientId);
    if (!result) return res.status(404).json({ success: false, message: '客户端不存在' });
    log({ userId: req.userId, action: 'oauth_client_regenerate_secret', details: { clientId: req.params.clientId } }, req);
    res.json({ success: true, message: 'client_secret 已重新生成,旧密钥立即失效', data: result });
}));

router.post('/:clientId/revoke', guarded, route('吊销客户端错误', (req, res) => {
    if (!ownedOr404(req, res)) return;
    Client.revoke(req.params.clientId);
    log({ userId: req.userId, action: 'oauth_client_revoke', details: { clientId: req.params.clientId } }, req);
    res.json({ success: true, message: '客户端已吊销' });
}));

router.get('/:clientId', authMiddleware, route('获取客户端详情错误', (req, res) => {
    const client = ownedOr404(req, res);
    if (client) res.json({ success: true, data: publicClient(client) });
}));

module.exports = router;

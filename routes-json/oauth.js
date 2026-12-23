const express = require('express');
const { body } = require('express-validator');
const Client = require('../models-json/Client');
const AuthorizationCode = require('../models-json/AuthorizationCode');
const OAuthAuthorization = require('../models-json/OAuthAuthorization');
const User = require('../models-json/User');
const Session = require('../models-json/Session');
const UserLog = require('../models-json/UserLog');
const TokenRevocation = require('../models-json/TokenRevocation');
const { generateOAuthAccessToken, buildOAuthTokenResponse, verifyOAuthAccessToken } = require('../utils/jwt');
const { filterGrantedScopes } = require('../utils/oauth-scopes');
const { getClientInfo } = require('../utils/auth-common');
const { route, validRoute } = require('../middleware/respond');
const authMiddleware = require('../middleware/auth-json');
const { apiLimiter, loginLimiter } = require('../middleware/security');
require('dotenv').config();

const router = express.Router();

const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3001';
const PUBLIC_BASE = process.env.PUBLIC_BASE || 'https://azapplogin.azayu.top';
// access_token 上限:remember 免登录不得越过会话/refresh 的有效期(S1-13)
const MAX_REMEMBER_DAYS = 7;

const SCOPE_DESCRIPTIONS = {
    read: '读取你的公开信息(昵称、头像)',
    read_email: '读取你的邮箱地址',
    read_phone: '读取你的手机号',
    write: '修改你的账户信息',
    admin: '管理你的账户(危险权限)'
};

const log = (data, req) => UserLog.create({ ...data, ...getClientInfo(req) });
const escapeHtml = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function errorPage(title, message) {
    const t = escapeHtml(title);
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${t}</title><style>body{font-family:system-ui,sans-serif;max-width:500px;margin:80px auto;padding:0 20px;text-align:center;color:#333}
    h1{color:#e91429;font-size:24px}p{color:#666;margin-top:16px;overflow-wrap:anywhere}</style></head>
    <body><h1>${t}</h1><p>${escapeHtml(message)}</p></body></html>`;
}

// 授权确认页:列出请求的 scope 及是否被该应用允许
function consentPage(client, redirectUri, state, requested, allowed, user) {
    const scopeRows = requested.map(s => {
        const ok = allowed.includes(s);
        return `<div class="scope" style="background:${ok ? '#f0fdf4' : '#fef2f2'}"><span>${escapeHtml(SCOPE_DESCRIPTIONS[s] || s)}</span>
        <b style="color:${ok ? '#0a7d33' : '#e91429'}">${ok ? '✓ 允许' : '✗ 未授权'}</b></div>`;
    }).join('');
    const avatar = user.avatar_url
        ? `<img src="${escapeHtml(user.avatar_url.startsWith('http') ? user.avatar_url : PUBLIC_BASE + user.avatar_url)}" alt="">`
        : escapeHtml((user.nickname || user.account || '?').charAt(0).toUpperCase());
    const logo = client.logo_url
        ? `<img src="${escapeHtml(client.logo_url)}" alt="${escapeHtml(client.app_name)}">`
        : escapeHtml(client.app_name.charAt(0).toUpperCase());
    const hidden = (name, value) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>授权确认 - ${escapeHtml(client.app_name)}</title><style>
*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f5f5f5;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{background:#fff;border-radius:16px;padding:40px;max-width:480px;width:100%;box-shadow:0 2px 12px rgba(0,0,0,.08)}
.app{display:flex;align-items:center;gap:16px;margin-bottom:24px;padding-bottom:20px;border-bottom:1px solid #e0e0e0}
.logo{width:48px;height:48px;border-radius:8px;background:#1DB954;display:flex;align-items:center;justify-content:center;color:#000;font-weight:700;font-size:20px;overflow:hidden;flex-shrink:0}
.logo img,.avatar img{width:100%;height:100%;object-fit:cover;display:block}
.name{font-size:18px;font-weight:700}.desc{font-size:13px;color:#767676;margin-top:4px}
.me{display:flex;align-items:center;gap:12px;margin-bottom:24px;padding:12px;background:#f5f5f5;border-radius:8px}
.avatar{width:36px;height:36px;border-radius:50%;background:#1DB954;display:flex;align-items:center;justify-content:center;color:#000;font-weight:700;overflow:hidden;flex-shrink:0}
.scope{padding:10px 14px;border-radius:6px;margin-bottom:8px;display:flex;justify-content:space-between;gap:12px;font-size:14px}
.title{font-size:14px;font-weight:600;margin-bottom:12px}
.actions{display:flex;gap:12px;margin-top:24px}.btn{flex:1;padding:14px;border:none;border-radius:500px;font-size:14px;font-weight:700;cursor:pointer}
.btn-cancel{background:#f5f5f5;color:#333}.btn-approve{background:#1DB954;color:#000}
.remember{display:flex;align-items:center;gap:8px;margin-bottom:16px;padding:8px 12px;background:#f0f7ff;border-radius:8px;cursor:pointer;font-size:13px}
.warning{color:#e91429;font-size:13px;margin-bottom:16px;text-align:center}
</style></head><body><div class="card">
<div class="app"><div class="logo">${logo}</div><div><div class="name">${escapeHtml(client.app_name)}</div>
<div class="desc">${escapeHtml(client.description || '请求访问你的账户')}</div></div></div>
<div class="me"><div class="avatar">${avatar}</div><div><div>${escapeHtml(user.nickname || user.account)}</div>
<div class="desc">已登录为 Azapp 用户</div></div></div>
<div class="title">该应用请求以下权限:</div>
${allowed.length < requested.length ? '<div class="warning">部分权限未被该应用授权</div>' : ''}
${scopeRows}
<form method="POST" action="/api/oauth/authorize">
${hidden('client_id', client.client_id)}${hidden('redirect_uri', redirectUri)}${hidden('scope', allowed.join(' '))}${hidden('state', state || '')}
<label class="remember"><input type="checkbox" name="remember" value="true" style="width:16px;height:16px;accent-color:#1DB954">
<span>7天内免登录 — 下次自动授权,无需再次确认</span></label>
<div class="actions">
<button type="submit" name="approved" value="false" class="btn btn-cancel">拒绝</button>
<button type="submit" name="approved" value="true" class="btn btn-approve">授权</button>
</div></form></div></body></html>`;
}

// 追加 query 参数(保留原有查询串,空值不追加)
function appendQuery(url, params) {
    const sep = url.includes('?') ? '&' : '?';
    const qs = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return qs ? url + sep + qs : url;
}

router.get('/authorize', (req, res) => {
    const { response_type, client_id, redirect_uri, scope, state } = req.query;
    if (response_type !== 'code') return res.status(400).send(errorPage('不支持的授权类型', '仅支持 response_type=code'));
    if (!client_id || !redirect_uri) return res.status(400).send(errorPage('参数不完整', '缺少 client_id 或 redirect_uri'));
    const client = Client.findByClientId(client_id);
    if (!client) return res.status(404).send(errorPage('应用不存在', `client_id: ${client_id}`));
    if (!Client.validateRedirectUri(client, redirect_uri)) {
        return res.status(400).send(errorPage('重定向地址未授权', `redirect_uri: ${redirect_uri}`));
    }

    // 已登录 → 确认页;未登录 → 跳登录页并带回原授权地址
    let user = null;
    const sessionToken = req.cookies.session_token;
    if (sessionToken) {
        const session = Session.findBySessionToken(sessionToken);
        if (session && new Date(session.expires_at) > new Date()) user = User.findById(session.user_id);
    }
    if (!user) return res.redirect(FRONTEND_ORIGIN + '/login?redirect=' + encodeURIComponent(req.originalUrl));
    // 封禁立即生效:这里手工解析会话(没过 authMiddleware),必须自己补 status 校验
    if (user.status !== 1) return res.status(401).send(errorPage('账号已被禁用', '该账号已被禁用,请联系管理员'));

    const requested = String(scope || 'read').split(/\s+/).filter(Boolean);
    // 实际可授予的 scope 必须与 client.allowed_scopes 求交,而不是直接回传请求值
    const allowed = filterGrantedScopes(client, scope || 'read');
    res.send(consentPage(client, redirect_uri, state, requested, allowed, user));
});

router.post('/authorize', [
    authMiddleware,
    apiLimiter,
    body('client_id').notEmpty(),
    body('redirect_uri').notEmpty(),
    body('scope').optional(),
    body('state').optional(),
    body('approved').custom(v => ['true', 'false', true, false].includes(v)).withMessage('approved 必须是 true 或 false')
], validRoute('授权处理错误', (req, res) => {
    const { client_id, redirect_uri, scope, state, approved } = req.body;
    const client = Client.findByClientId(client_id);
    if (!client) return res.status(404).json({ success: false, message: '应用不存在' });
    if (!Client.validateRedirectUri(client, redirect_uri)) {
        return res.status(400).json({ success: false, message: '重定向地址未授权' });
    }
    if (String(approved) !== 'true') {
        log({ userId: req.userId, action: 'oauth_denied', details: { clientId: client_id } }, req);
        return res.redirect(appendQuery(redirect_uri, { error: 'access_denied', state }));
    }
    // scope 一律按 client.allowed_scopes 求交,不信任表单回传的原始集合
    const requestedScopes = String(scope || 'read').split(/\s+/).filter(Boolean);
    const grantedScopes = filterGrantedScopes(client, scope || 'read');
    const codeRecord = AuthorizationCode.create({
        clientId: client_id, userId: req.userId, redirectUri: redirect_uri,
        scope: grantedScopes.join(' '), state, remember: req.body.remember === 'true'
    });
    log({
        userId: req.userId, action: 'oauth_approved',
        details: {
            clientId: client_id, scope: grantedScopes.join(' '), requestedScope: requestedScopes.join(' '),
            deniedScopes: requestedScopes.filter(s => !grantedScopes.includes(s)).join(' ')
        }
    }, req);
    res.redirect(appendQuery(redirect_uri, { code: codeRecord.code, state }));
}));

router.post('/token', loginLimiter, route('Token 交换错误', async (req, res) => {
        const { grant_type, code, redirect_uri, client_id, client_secret } = req.body || {};
        if (grant_type !== 'authorization_code') return res.status(400).json({ error: 'unsupported_grant_type' });
        if (!code || !client_id || !client_secret || !redirect_uri) {
            return res.status(400).json({ error: 'invalid_request', error_description: '缺少必填参数' });
        }
        const client = Client.findByClientId(client_id);
        if (!client) return res.status(401).json({ error: 'invalid_client', error_description: '客户端不存在' });
        if (!await Client.validateSecret(client_id, client_secret)) {
            return res.status(401).json({ error: 'invalid_client', error_description: 'client_secret 错误' });
        }

        // 消费授权码(码、客户端、redirect_uri 三重校验,单次使用)
        const result = AuthorizationCode.consume(code, client_id, redirect_uri);
        if (!result.valid) {
            const errorMap = {
                code_not_found: '授权码不存在', code_expired: '授权码已过期', client_mismatch: '授权码与客户端不匹配',
                redirect_uri_mismatch: '重定向 URI 与授权时不一致', code_replayed: '授权码已被使用(重放攻击)'
            };
            if (result.reason === 'code_replayed' && result.userId) {
                log({ userId: result.userId, action: 'oauth_replay_attack', details: { clientId: client_id } }, req);
            }
            return res.status(400).json({ error: 'invalid_grant', error_description: errorMap[result.reason] || '授权码无效' });
        }

        // remember 免登录也不得越过会话/refresh 的有效期上限(S1-13)
        const tokenExpiresIn = result.record.remember ? `${MAX_REMEMBER_DAYS}d` : undefined;
        const accessToken = generateOAuthAccessToken(result.record.user_id, client_id, result.record.scope, tokenExpiresIn);
        log({ userId: result.record.user_id, action: 'oauth_token_issued', details: { clientId: client_id } }, req);
        OAuthAuthorization.record(result.record.user_id, client_id, result.record.scope);
        res.json(buildOAuthTokenResponse(accessToken));
}));

router.get('/userinfo', route('UserInfo 错误', (req, res) => {
        const authHeader = req.headers.authorization || req.headers.Authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'invalid_token', error_description: '缺少 Bearer Token' });
        }
        const payload = verifyOAuthAccessToken(authHeader.slice(7));
        if (!payload) return res.status(401).json({ error: 'invalid_token', error_description: 'access_token 无效或已过期' });
        // 客户端被吊销后其 token 立即失效
        if (!Client.findByClientId(payload.aud)) {
            return res.status(401).json({ error: 'invalid_token', error_description: '客户端不存在或已被吊销' });
        }
        // 已撤销的 token 即使未过期也必须拒绝
        if (TokenRevocation.isRevoked(payload.jti)) {
            return res.status(401).json({ error: 'invalid_token', error_description: 'access_token 已被撤销' });
        }
        const user = User.findById(parseInt(payload.sub, 10));
        if (!user) return res.status(404).json({ error: 'user_not_found' });
        // 封禁必须立即生效:bearer 是无状态 JWT,不查 status 等于封禁对第三方完全无效
        if (user.status !== 1) {
            return res.status(401).json({ error: 'invalid_token', error_description: '账号已被禁用' });
        }

        const scopes = String(payload.scope || 'read').split(' ');
        const userInfo = { id: user.id, account: user.account, nickname: user.nickname, avatar_url: user.avatar_url };
        if (scopes.includes('read_email')) userInfo.email = user.email;
        if (scopes.includes('read_phone')) userInfo.phone = user.phone;
        if (scopes.includes('admin')) {
            userInfo.status = user.status;
            userInfo.created_at = user.created_at;
        }
        res.json(userInfo);
}));

router.post('/revoke', authMiddleware, route('撤销 token 错误', (req, res) => {
        const authHeader = req.headers.authorization || req.headers.Authorization || '';
        const token = (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null) || req.body?.token;
        if (!token) return res.status(400).json({ success: false, message: '缺少 token' });
        const payload = verifyOAuthAccessToken(token);
        if (!payload || !payload.jti) return res.status(400).json({ success: false, message: 'token 无效或已过期' });
        // 只允许撤销自己的 token(否则任意登录用户能把别人定向踢下线);文案不泄露归属
        if (String(payload.sub) !== String(req.userId)) {
            return res.status(403).json({ success: false, message: '无权执行该撤销操作' });
        }
        const ttlSeconds = payload.exp ? Math.max(0, payload.exp - Math.floor(Date.now() / 1000)) : 3600;
        TokenRevocation.revoke(payload.jti, ttlSeconds);
        log({ userId: req.userId, action: 'oauth_token_revoke', details: { clientId: payload.aud, jti: payload.jti } }, req);
        res.json({ success: true, revoked: true });
}));

router.get('/my-apps', authMiddleware, route('获取授权应用列表错误', (req, res) => {
    res.json({ success: true, data: { apps: OAuthAuthorization.listByUserId(req.userId) } });
}));

router.post('/revoke-app', authMiddleware, [
    body('client_id').notEmpty().withMessage('缺少 client_id')
], (req, res) => {
    const { client_id } = req.body;
    if (!OAuthAuthorization.revoke(req.userId, client_id)) {
        return res.status(404).json({ success: false, message: '未找到该应用的授权记录' });
    }
    log({ userId: req.userId, action: 'oauth_revoke_app', details: { clientId: client_id } }, req);
    res.json({ success: true, message: '授权已撤销' });
});

module.exports = router;

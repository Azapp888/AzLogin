const express = require('express');
const { body, validationResult } = require('express-validator');
const Client = require('../models-json/Client');
const AuthorizationCode = require('../models-json/AuthorizationCode');
const OAuthAuthorization = require('../models-json/OAuthAuthorization');
const User = require('../models-json/User');
const Session = require('../models-json/Session');
const UserLog = require('../models-json/UserLog');
const TokenRevocation = require('../models-json/TokenRevocation');
const { generateOAuthAccessToken, buildOAuthTokenResponse, verifyOAuthAccessToken } = require('../utils/jwt');
const { filterGrantedScopes } = require('../utils/oauth-scopes');
const authMiddleware = require('../middleware/auth-json');
const { apiLimiter, loginLimiter } = require('../middleware/security');
require('dotenv').config();

const router = express.Router();

// 前端源地址(用于 OAuth 流程中跳转登录页)
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3001';
// 对外可访问基础地址(用于头像等静态资源的完整 URL)
const PUBLIC_BASE = process.env.PUBLIC_BASE || 'https://azapplogin.azayu.top';

// 请求的 scope 与描述映射
const SCOPE_DESCRIPTIONS = {
    read: '读取你的公开信息(昵称、头像)',
    read_email: '读取你的邮箱地址',
    read_phone: '读取你的手机号',
    write: '修改你的账户信息',
    admin: '管理你的账户(危险权限)'
};

function getClientInfo(req) {
    return {
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.get('user-agent'),
        site: req.headers['x-site'] || 'unknown'
    };
}

/**
 * 授权端点(GET):展示授权确认页面
 * ?response_type=code&client_id=xxx&redirect_uri=xxx&scope=read&state=xxx
 */
router.get('/authorize', (req, res) => {
    const { response_type, client_id, redirect_uri, scope, state } = req.query;

    // OAuth 2.0 基本校验
    if (response_type !== 'code') {
        return res.status(400).send(getErrorPage('不支持的授权类型', '仅支持 response_type=code'));
    }
    if (!client_id || !redirect_uri) {
        return res.status(400).send(getErrorPage('参数不完整', '缺少 client_id 或 redirect_uri'));
    }

    const client = Client.findByClientId(client_id);
    if (!client) {
        return res.status(404).send(getErrorPage('应用不存在', `client_id: ${escapeHtml(client_id)}`));
    }
    if (!Client.validateRedirectUri(client, redirect_uri)) {
        return res.status(400).send(getErrorPage('重定向地址未授权', `redirect_uri: ${escapeHtml(redirect_uri)}`));
    }

    // 已登录 → 展示授权确认页(未登录则跳转登录)
    let user = null;
    const sessionToken = req.cookies.session_token;
    if (sessionToken) {
        const session = Session.findBySessionToken(sessionToken);
        if (session && new Date(session.expires_at) > new Date()) {
            user = User.findById(session.user_id);
        }
    }
    if (!user) {
        // 跳转前端登录页,登录后通过 redirect 参数回到 OAuth 授权流程
        const oauthUrl = req.originalUrl;
        const loginUrl = FRONTEND_ORIGIN + '/login?redirect=' + encodeURIComponent(oauthUrl);
        return res.redirect(loginUrl);
    }
    // 封禁立即生效:这段是手工解析会话(没用 authMiddleware),必须自己补 status 校验,
    // 否则禁用账号仍能看到授权页并走完授权。未登录→跳登录的行为保持不变。
    if (user.status !== 1) {
        return res.status(401).send(getErrorPage('账号已被禁用', '该账号已被禁用,请联系管理员'));
    }
    const requestedScope = scope || 'read';
    const requested = requestedScope.split(/\s+/).filter(Boolean);
    // 关键:实际可授予的 scope 必须与 client.allowed_scopes 求交,而不是直接回传请求值
    const allowed = filterGrantedScopes(client, requestedScope);
    console.log(`[oauth] authorize requested=${requested.join(' ') || '-'} granted=${allowed.join(' ') || '-'} client=${client.client_id}`);

    res.send(renderConsentPage(client, redirect_uri, state, requested, allowed, user));
});

/**
 * 授权端点(POST):用户确认授权后,生成授权码并重定向
 */
router.post('/authorize', [
    authMiddleware,
    apiLimiter,
    body('client_id').notEmpty(),
    body('redirect_uri').notEmpty(),
    body('scope').optional(),
    body('state').optional(),
    body('approved').custom(v => v === true || v === 'true' || v === false || v === 'false').withMessage('approved 必须是 true 或 false')
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { client_id, redirect_uri, scope, state, approved } = req.body;
        const client = Client.findByClientId(client_id);
        if (!client) {
            return res.status(404).json({ success: false, message: '应用不存在' });
        }
        if (!Client.validateRedirectUri(client, redirect_uri)) {
            return res.status(400).json({ success: false, message: '重定向地址未授权' });
        }

        if (String(approved) !== 'true') {
            // 用户拒绝授权
            UserLog.create({
                userId: req.userId,
                action: 'oauth_denied',
                site: req.headers['x-site'] || 'unknown',
                ipAddress: getClientInfo(req).ipAddress,
                userAgent: req.get('user-agent'),
                details: { clientId: client_id }
            });
            const separator = redirect_uri.includes('?') ? '&' : '?';
            return res.redirect(`${redirect_uri}${separator}error=access_denied${state ? '&state=' + encodeURIComponent(state) : ''}`);
        }

        // 生成授权码:scope 一律按 client.allowed_scopes 求交,不信任表单回传的原始集合
        const requestedScopes = String(scope || 'read').split(/\s+/).filter(Boolean);
        const grantedScopes = filterGrantedScopes(client, scope || 'read');
        console.log(`[oauth] approve requested=${requestedScopes.join(' ') || '-'} granted=${grantedScopes.join(' ') || '-'} client=${client_id} user=${req.userId}`);

        const codeRecord = AuthorizationCode.create({
            clientId: client_id,
            userId: req.userId,
            redirectUri: redirect_uri,
            scope: grantedScopes.join(' '),
            state,
            remember: req.body.remember === 'true'
        });

        UserLog.create({
            userId: req.userId,
            action: 'oauth_approved',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: getClientInfo(req).ipAddress,
            userAgent: req.get('user-agent'),
            details: {
                clientId: client_id,
                scope: grantedScopes.join(' '),
                requestedScope: requestedScopes.join(' '),
                deniedScopes: requestedScopes.filter(s => !grantedScopes.includes(s)).join(' ')
            }
        });

        const separator = redirect_uri.includes('?') ? '&' : '?';
        const redirectUrl = `${redirect_uri}${separator}code=${encodeURIComponent(codeRecord.code)}${state ? '&state=' + encodeURIComponent(state) : ''}`;
        res.redirect(redirectUrl);
    } catch (error) {
        console.error('授权处理错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * Token 端点:授权码换 access_token
 * POST /api/oauth/token (application/x-www-form-urlencoded)
 * grant_type=authorization_code&code=xxx&redirect_uri=xxx&client_id=xxx&client_secret=xxx
 *
 * 也支持 JSON body:
 * { "grant_type": "authorization_code", "code": "xxx", "redirect_uri": "xxx", "client_id": "xxx", "client_secret": "xxx" }
 */
router.post('/token', loginLimiter, async (req, res) => {
    try {
        // express 中间件已自动解析 JSON 和 form-urlencoded 到 req.body
        const { grant_type, code, redirect_uri, client_id, client_secret } = req.body;

        if (grant_type !== 'authorization_code') {
            return res.status(400).json({ error: 'unsupported_grant_type' });
        }
        if (!code || !client_id || !client_secret || !redirect_uri) {
            return res.status(400).json({ error: 'invalid_request', error_description: '缺少必填参数' });
        }

        const client = Client.findByClientId(client_id);
        if (!client) {
            return res.status(401).json({ error: 'invalid_client', error_description: '客户端不存在' });
        }

        // 校验 client_secret
        const secretValid = await Client.validateSecret(client_id, client_secret);
        if (!secretValid) {
            return res.status(401).json({ error: 'invalid_client', error_description: 'client_secret 错误' });
        }

        // 消费授权码(含三重校验:码匹配、客户端匹配、redirect_uri 匹配)
        const result = AuthorizationCode.consume(code, client_id, redirect_uri);
        if (!result.valid) {
            const errorMap = {
                code_not_found: { error: 'invalid_grant', error_description: '授权码不存在' },
                code_expired: { error: 'invalid_grant', error_description: '授权码已过期' },
                client_mismatch: { error: 'invalid_grant', error_description: '授权码与客户端不匹配' },
                redirect_uri_mismatch: { error: 'invalid_grant', error_description: '重定向 URI 与授权时不一致' },
                code_replayed: { error: 'invalid_grant', error_description: '授权码已被使用(重放攻击)' }
            };
            if (result.reason === 'code_replayed' && result.userId) {
                UserLog.create({
                    userId: result.userId,
                    action: 'oauth_replay_attack',
                    site: req.headers['x-site'] || 'unknown',
                    ipAddress: getClientInfo(req).ipAddress,
                    userAgent: req.get('user-agent'),
                    details: { clientId: client_id }
                });
            }
            return res.status(400).json(errorMap[result.reason] || { error: 'invalid_grant' });
        }

                // 生成 access_token（7天免登录: remember=true 时有效期7天）
        const tokenExpiresIn = result.record.remember ? '7d' : undefined;
        const accessToken = generateOAuthAccessToken(
            result.record.user_id,
            client_id,
            result.record.scope,
            tokenExpiresIn
        );

        UserLog.create({
            userId: result.record.user_id,
            action: 'oauth_token_issued',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: getClientInfo(req).ipAddress,
            userAgent: req.get('user-agent'),
            details: { clientId: client_id }
        });

        // 记录授权关系,供用户在个人资料页查看
        OAuthAuthorization.record(result.record.user_id, client_id, result.record.scope);

        res.json(buildOAuthTokenResponse(accessToken));
    } catch (error) {
        console.error('Token 交换错误:', error);
        res.status(500).json({ error: 'server_error' });
    }
});

/**
 * UserInfo 端点:第三方用 access_token 获取用户信息
 * GET /api/oauth/userinfo  Authorization: Bearer <access_token>
 */
router.get('/userinfo', (req, res) => {
    try {
        const authHeader = req.headers.authorization || req.headers.Authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'invalid_token', error_description: '缺少 Bearer Token' });
        }

        const token = authHeader.slice(7);
        const payload = verifyOAuthAccessToken(token);
        if (!payload) {
            return res.status(401).json({ error: 'invalid_token', error_description: 'access_token 无效或已过期' });
        }

        // token 必须属于一个仍然存在的活跃客户端(客户端被吊销后其 token 立即失效)
        const client = Client.findByClientId(payload.aud);
        if (!client) {
            return res.status(401).json({ error: 'invalid_token', error_description: '客户端不存在或已被吊销' });
        }

        // 已撤销的 token 即使未过期也必须拒绝
        if (TokenRevocation.isRevoked(payload.jti)) {
            return res.status(401).json({ error: 'invalid_token', error_description: 'access_token 已被撤销' });
        }

        const user = User.findById(parseInt(payload.sub, 10));
        if (!user) {
            return res.status(404).json({ error: 'user_not_found' });
        }

        // 封禁必须立即生效:bearer 是无状态 JWT(remember=true 时最长 7 天),
        // 不查 status 就等于封禁对第三方应用完全无效。口径与 middleware/auth-json.js 一致。
        if (user.status !== 1) {
            return res.status(401).json({ error: 'invalid_token', error_description: '账号已被禁用' });
        }

        // 根据 scope 返回不同级别的信息
        const scopes = (payload.scope || 'read').split(' ');
        const userInfo = {
            id: user.id,
            account: user.account,
            nickname: user.nickname,
            avatar_url: user.avatar_url
        };

        if (scopes.includes('read_email')) {
            userInfo.email = user.email;
        }
        if (scopes.includes('read_phone')) {
            userInfo.phone = user.phone;
        }
        if (scopes.includes('admin')) {
            userInfo.status = user.status;
            userInfo.created_at = user.created_at;
        }

        res.json(userInfo);
    } catch (error) {
        console.error('UserInfo 错误:', error);
        res.status(500).json({ error: 'server_error' });
    }
});

/**
 * Token 撤销端点:用户或客户端可撤销 access_token
 * POST /api/oauth/revoke
 */
router.post('/revoke', authMiddleware, (req, res) => {
    try {
        const authHeader = req.headers.authorization || req.headers.Authorization || '';
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        const token = bearer || req.body?.token;
        if (!token) return res.status(400).json({ success: false, message: '缺少 token' });

        const payload = verifyOAuthAccessToken(token);
        if (!payload || !payload.jti) {
            return res.status(400).json({ success: false, message: 'token 无效或已过期' });
        }

        // 只允许撤销自己名下的 token:否则任何登录用户拿别人的 token 来 revoke,
        // 就能定向把对方踢下线(定向 DoS)。sub 是字符串、req.userId 可能为数字,统一 String 比较。
        // 文案不区分"token 不存在/不属于你",避免回显 token 归属。
        if (String(payload.sub) !== String(req.userId)) {
            return res.status(403).json({ success: false, message: '无权执行该撤销操作' });
        }

        // 真实落库:jti 进撤销名单,保留到原 token 过期为止
        const ttlSeconds = payload.exp ? Math.max(0, payload.exp - Math.floor(Date.now() / 1000)) : 3600;
        TokenRevocation.revoke(payload.jti, ttlSeconds);

        UserLog.create({
            userId: req.userId,
            action: 'oauth_token_revoke',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: getClientInfo(req).ipAddress,
            userAgent: req.get('user-agent'),
            details: { clientId: payload.aud, jti: payload.jti }
        });

        res.json({ success: true, revoked: true });
    } catch (error) {
        console.error('撤销 token 错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 获取当前用户已授权的应用列表
 * GET /api/oauth/my-apps
 */
router.get('/my-apps', authMiddleware, (req, res) => {
    try {
        const authorizations = OAuthAuthorization.listByUserId(req.userId);
        res.json({ success: true, data: { apps: authorizations } });
    } catch (error) {
        console.error('获取授权应用列表错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 撤销对某应用的授权
 * POST /api/oauth/revoke-app
 */
router.post('/revoke-app', authMiddleware, [
    body('client_id').notEmpty().withMessage('缺少 client_id')
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }

        const { client_id } = req.body;
        const revoked = OAuthAuthorization.revoke(req.userId, client_id);
        if (!revoked) {
            return res.status(404).json({ success: false, message: '未找到该应用的授权记录' });
        }

        UserLog.create({
            userId: req.userId,
            action: 'oauth_revoke_app',
            site: req.headers['x-site'] || 'unknown',
            ipAddress: getClientInfo(req).ipAddress,
            userAgent: req.get('user-agent'),
            details: { clientId: client_id }
        });

        // 只撤销"该用户对该应用的授权",不动用户在其它站点的登录会话
        // (旧实现这里还调用了 Session.deleteByUserId,撤销一个应用就把用户全站踢下线)
        res.json({ success: true, message: '授权已撤销' });
    } catch (error) {
        console.error('撤销授权错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

// 辅助:错误 HTML 页面(内部统一转义,调用方可再转一次作双保险)
function getErrorPage(title, message) {
    const safeTitle = escapeHtml(title);
    const safeMessage = escapeHtml(message);
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeTitle}</title>
    <style>body{font-family:Arial,sans-serif;max-width:500px;margin:80px auto;text-align:center;color:#333}
    h1{color:#e91429;font-size:24px}p{color:#666;margin-top:16px}</style></head>
    <body><h1>${safeTitle}</h1><p>${safeMessage}</p></body></html>`;
}

// 辅助:授权确认页面
function renderConsentPage(client, redirectUri, state, requestedScopes, allowedScopes, user) {
    const scopeHtml = requestedScopes.map(s => {
        const desc = SCOPE_DESCRIPTIONS[s] || s;
        const allowed = allowedScopes.includes(s);
        return `<div style="padding:10px 14px;background:${allowed ? '#f0fdf4' : '#fef2f2'};border-radius:6px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center">
            <span style="font-size:14px">${desc}</span>
            <span style="font-size:12px;color:${allowed ? '#1DB954' : '#e91429'}">${allowed ? '✓ 允许' : '✗ 未授权'}</span>
        </div>`;
    }).join('');

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
    <title>授权确认 - ${escapeHtml(client.app_name)}</title>
    <style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f5f5f5;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
    .card{background:#fff;border-radius:16px;padding:40px;max-width:480px;width:100%;box-shadow:0 2px 12px rgba(0,0,0,.08)}
    .app-header{display:flex;align-items:center;gap:16px;margin-bottom:24px;padding-bottom:20px;border-bottom:1px solid #e0e0e0}
    .app-logo{width:48px;height:48px;border-radius:8px;background:#1DB954;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:20px;overflow:hidden;flex-shrink:0}
    .app-logo img{width:100%;height:100%;object-fit:cover;display:block}
    .app-name{font-size:18px;font-weight:700;color:#333}
    .app-desc{font-size:13px;color:#9a9a9a;margin-top:4px}
    .user-info{display:flex;align-items:center;gap:12px;margin-bottom:24px;padding:12px;background:#f5f5f5;border-radius:8px}
    .user-avatar{width:36px;height:36px;border-radius:50%;background:#1DB954;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;overflow:hidden;flex-shrink:0}
    .user-avatar img{width:100%;height:100%;object-fit:cover;display:block}
    .user-name{font-size:14px;font-weight:600;color:#333}
    .user-id{font-size:12px;color:#9a9a9a}
    .scope-list{margin-bottom:24px}.scope-title{font-size:14px;font-weight:600;color:#333;margin-bottom:12px}
    .actions{display:flex;gap:12px}.btn{flex:1;padding:14px;border:none;border-radius:500px;font-size:14px;font-weight:700;cursor:pointer;transition:all .2s}
    .btn-cancel{background:#f5f5f5;color:#333}.btn-cancel:hover{background:#e0e0e0}
    .btn-approve{background:#1DB954;color:#000}.btn-approve:hover{background:#1ed760}
    .btn-approve:disabled{opacity:.5;cursor:not-allowed}
    .warning{color:#e91429;font-size:13px;margin-bottom:16px;text-align:center}
    </style></head><body><div class="card">
    <div class="app-header">
        <div class="app-logo">${client.logo_url ? `<img src="${escapeHtml(client.logo_url)}" alt="${escapeHtml(client.app_name)}">` : escapeHtml(client.app_name.charAt(0).toUpperCase())}</div>
        <div><div class="app-name">${escapeHtml(client.app_name)}</div>
        <div class="app-desc">${escapeHtml(client.description || '请求访问你的账户')}</div></div>
    </div>
    <div class="user-info">
        <div class="user-avatar">${user.avatar_url ? `<img src="${escapeHtml(user.avatar_url.startsWith('http') ? user.avatar_url : PUBLIC_BASE + user.avatar_url)}" alt="${escapeHtml(user.nickname || user.account || '')}">` : escapeHtml((user.nickname || user.account || '?').charAt(0).toUpperCase())}</div>
        <div><div class="user-name">${escapeHtml(user.nickname || user.account)}</div>
        <div class="user-id">已登录为 Azapp 用户</div></div>
    </div>
    <div class="scope-list">
        <div class="scope-title">该应用请求以下权限:</div>
        ${allowedScopes.length < requestedScopes.length ? '<div class="warning">部分权限未被该应用授权</div>' : ''}
        ${scopeHtml}
    </div>
    <form method="POST" action="/api/oauth/authorize">
        <input type="hidden" name="client_id" value="${escapeHtml(client.client_id)}">
        <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
        <input type="hidden" name="scope" value="${escapeHtml(allowedScopes.join(' '))}">
        <input type="hidden" name="state" value="${escapeHtml(state || '')}">
        <label style="display:flex;align-items:center;gap:8px;margin-bottom:16px;padding:8px 12px;background:#f0f7ff;border-radius:8px;cursor:pointer">
            <input type="checkbox" name="remember" value="true" style="width:16px;height:16px;accent-color:#1DB954">
            <span style="font-size:13px;color:#333">7天内免登录 — 下次自动授权，无需再次确认</span>
        </label>
        <div class="actions">
            <button type="submit" name="approved" value="false" class="btn btn-cancel">拒绝</button>
            <button type="submit" name="approved" value="true" class="btn btn-approve">授权</button>
        </div>
    </form></div></body></html>`;
}

function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

module.exports = router;

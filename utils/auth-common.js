/**
 * 认证路由的共享部件:Cookie、客户端信息、用户/客户端公开视图、会话创建。
 * 三个存储后端(JSON / MySQL / SQLite)的认证语义完全一致,
 * 差异只在模型对象的读写方式上,因此这些逻辑必须只有一份。
 */
const { generateToken } = require('./crypto');

const SESSION_EXPIRES_DAYS = 7;
const REFRESH_EXPIRES_DAYS = 30;

function getExpiresAt(days) {
    const expires = new Date();
    expires.setDate(expires.getDate() + days);
    return expires;
}

function getClientInfo(req) {
    return {
        ipAddress: req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.connection.remoteAddress,
        userAgent: req.get('user-agent'),
        site: req.headers['x-site'] || 'unknown'
    };
}

function getCookieOptions() {
    return {
        httpOnly: true,
        secure: process.env.COOKIE_SECURE === 'true',
        sameSite: process.env.COOKIE_SAME_SITE || 'lax',
        domain: process.env.COOKIE_DOMAIN || undefined,
        path: '/'
    };
}

function setAuthCookies(res, sessionToken, refreshToken) {
    const cookieOptions = getCookieOptions();
    res.cookie('session_token', sessionToken, { ...cookieOptions, maxAge: SESSION_EXPIRES_DAYS * 24 * 3600 * 1000 });
    res.cookie('refresh_token', refreshToken, { ...cookieOptions, maxAge: REFRESH_EXPIRES_DAYS * 24 * 3600 * 1000 });
}

function clearAuthCookies(res) {
    const cookieOptions = getCookieOptions();
    res.clearCookie('session_token', cookieOptions);
    res.clearCookie('refresh_token', cookieOptions);
}

/** 对外可见的用户字段(不含密码哈希等内部字段) */
function publicUser(user) {
    return {
        id: user.id,
        account: user.account,
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
        email: user.email,
        phone: user.phone
    };
}

/** 客户端对外视图(绝不包含 secret 或哈希) */
function publicClient(client) {
    return {
        client_id: client.client_id,
        app_name: client.app_name,
        description: client.description,
        logo_url: client.logo_url,
        redirect_uris: client.redirect_uris,
        allowed_scopes: client.allowed_scopes,
        status: client.status
    };
}

/** 创建会话并下发 Cookie */
function startSession(models, res, req, userId) {
    const { ipAddress, userAgent, site } = getClientInfo(req);
    const sessionToken = generateToken();
    const refreshToken = generateToken();
    const session = models.Session.create({
        userId,
        sessionToken,
        refreshToken,
        deviceInfo: userAgent,
        ipAddress,
        site,
        expiresAt: getExpiresAt(SESSION_EXPIRES_DAYS),
        refreshExpiresAt: getExpiresAt(REFRESH_EXPIRES_DAYS)
    });
    setAuthCookies(res, sessionToken, refreshToken);
    return { session, sessionToken, refreshToken };
}

/** 注销会话并清 Cookie */
function endSession(models, res, sessionToken) {
    if (sessionToken) models.Session.delete(sessionToken);
    clearAuthCookies(res);
}

module.exports = {
    SESSION_EXPIRES_DAYS,
    REFRESH_EXPIRES_DAYS,
    getExpiresAt,
    getClientInfo,
    getCookieOptions,
    setAuthCookies,
    clearAuthCookies,
    publicUser,
    publicClient,
    startSession,
    endSession
};

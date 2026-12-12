const jwt = require('jsonwebtoken');
const crypto = require('crypto');
require('dotenv').config();

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const JWT_REFRESH_EXPIRES_IN = process.env.JWT_REFRESH_EXPIRES_IN || '30d';
const OAUTH_ACCESS_TOKEN_EXPIRES_IN = process.env.OAUTH_ACCESS_TOKEN_EXPIRES_IN || '1h';
const OAUTH_ISSUER = process.env.OAUTH_ISSUER || 'azapp-auth';

// ===== 密钥 fail-fast =====
// 缺失或过短时模块加载即抛错,服务直接启动失败;绝不回退到公开占位密钥。
const JWT_SECRET = process.env.JWT_SECRET || '';
if (JWT_SECRET.length < 32) {
    throw new Error(
        'JWT_SECRET 缺失或长度不足 32 字符,服务拒绝启动。生成方式:\n' +
        '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n' +
        '把输出的 64 位十六进制串写入 .env 的 JWT_SECRET=...'
    );
}

// 验签约束:固定算法 + 固定发行者,拒绝算法混淆与外部签发
const VERIFY_OPTIONS = { algorithms: ['HS256'], issuer: OAUTH_ISSUER };

function generateAccessToken(payload) {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN, issuer: OAUTH_ISSUER });
}

function generateRefreshToken(payload) {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_REFRESH_EXPIRES_IN, issuer: OAUTH_ISSUER });
}

function verifyToken(token) {
    try {
        return jwt.verify(token, JWT_SECRET, VERIFY_OPTIONS);
    } catch (error) {
        return null;
    }
}

/**
 * 生成 OAuth2 access_token(JWT)
 * 包含: sub(用户ID)、aud(客户端ID)、scope、iss(发行者)、exp(过期)
 * 免查库验证,资源服务器可直接解析
 */
function generateOAuthAccessToken(userId, clientId, scope = 'read', expiresIn = null) {
    const exp = expiresIn || OAUTH_ACCESS_TOKEN_EXPIRES_IN;
    return jwt.sign({
        sub: String(userId),
        aud: clientId,
        scope,
        iss: OAUTH_ISSUER,
        jti: crypto.randomBytes(16).toString('hex')
    }, JWT_SECRET, { expiresIn: exp });
}

/**
 * 验证 OAuth access_token
 * @returns {object|null} 解析后的 payload 或 null
 */
function verifyOAuthAccessToken(token) {
    try {
        const payload = jwt.verify(token, JWT_SECRET, VERIFY_OPTIONS);
        // 必须是 OAuth token(有 iss 和 aud 字段)
        if (!payload.iss || !payload.aud) return null;
        return payload;
    } catch (e) {
        return null;
    }
}

/**
 * 生成 OAuth2 标准 token 响应
 */
function buildOAuthTokenResponse(accessToken) {
    const payload = jwt.decode(accessToken);
    return {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: payload.exp - Math.floor(Date.now() / 1000),
        scope: payload.scope || 'read'
    };
}

module.exports = {
    generateAccessToken,
    generateRefreshToken,
    verifyToken,
    generateOAuthAccessToken,
    verifyOAuthAccessToken,
    buildOAuthTokenResponse
};

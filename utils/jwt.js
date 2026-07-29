const jwt = require('jsonwebtoken');
const crypto = require('crypto');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const JWT_REFRESH_EXPIRES_IN = process.env.JWT_REFRESH_EXPIRES_IN || '30d';
const OAUTH_ACCESS_TOKEN_EXPIRES_IN = process.env.OAUTH_ACCESS_TOKEN_EXPIRES_IN || '1h';
const OAUTH_ISSUER = process.env.OAUTH_ISSUER || 'azapp-auth';

function generateAccessToken(payload) {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function generateRefreshToken(payload) {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_REFRESH_EXPIRES_IN });
}

function verifyToken(token) {
    try {
        return jwt.verify(token, JWT_SECRET);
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
        const payload = jwt.verify(token, JWT_SECRET);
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

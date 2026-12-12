const crypto = require('crypto');
const { readData, writeData, getNextId, now } = require('./db');
const { hashPassword, verifyPassword } = require('../utils/crypto');

class Client {
    /**
     * 创建新的客户端应用
     * client_secret 仅在创建时返回一次,之后不可逆
     */
    static create(data) {
        // 归属必须有主:没有 owner_id 就无法做"我的应用"与属主校验
        if (data.ownerId === undefined || data.ownerId === null || data.ownerId === '') {
            throw new Error('创建客户端必须指定 ownerId');
        }
        const clients = readData('clients');
        const clientId = 'cl_' + crypto.randomBytes(16).toString('hex');
        const clientSecret = 'cs_' + crypto.randomBytes(32).toString('hex');

        const client = {
            id: getNextId('clients'),
            client_id: clientId,
            client_secret_hash: null, // 异步设置
            owner_id: Number(data.ownerId),
            app_name: data.appName || '未命名应用',
            description: data.description || null,
            redirect_uris: data.redirectUris || [],
            logo_url: data.logoUrl || null,
            allowed_scopes: data.allowedScopes || ['read'],
            status: 'active', // active | revoked
            created_at: now(),
            updated_at: now()
        };

        // 哈希存储 secret,仅返回明文一次
        const saltedHash = hashPasswordSync(clientSecret);
        client.client_secret_hash = saltedHash;

        clients.push(client);
        writeData('clients', clients);

        return { ...client, client_secret: clientSecret };
    }

    static findByClientId(clientId) {
        const clients = readData('clients');
        return clients.find(c => c.client_id === clientId && c.status === 'active') || null;
    }

    /**
     * 校验 client_secret(使用 bcrypt 异步校验)
     */
    static async validateSecret(clientId, secret) {
        const client = this.findByClientId(clientId);
        if (!client) return false;
        if (client.status !== 'active') return false;
        return verifyPassword(secret, client.client_secret_hash);
    }

    /**
     * 校验 redirect_uri 是否在白名单内(严格匹配,防开放重定向)
     */
    static validateRedirectUri(client, redirectUri) {
        if (!client || !redirectUri) return false;
        const allowedUris = client.redirect_uris || [];
        // 精确匹配
        if (allowedUris.includes(redirectUri)) return true;
        // 允许本地开发时的 http 协议
        return allowedUris.some(uri => {
            if (uri === redirectUri) return true;
            // 支持末尾通配符(如 https://app.example.com/callback/*)
            if (uri.endsWith('/*')) {
                const prefix = uri.slice(0, -2);
                return redirectUri.startsWith(prefix + '/') || redirectUri === prefix;
            }
            return false;
        });
    }

    /**
     * 列出某用户自己的客户端(此前 userId 被忽略,任何人能看全量应用清单)
     */
    static list(userId) {
        const clients = readData('clients');
        return clients
            .filter(c => c.owner_id === Number(userId))
            .map(c => ({
                id: c.id,
                client_id: c.client_id,
                app_name: c.app_name,
                description: c.description,
                logo_url: c.logo_url,
                redirect_uris: c.redirect_uris,
                allowed_scopes: c.allowed_scopes,
                status: c.status,
                created_at: c.created_at,
                updated_at: c.updated_at
            }));
    }

    /**
     * 判断某用户是否为该客户端的属主
     */
    static isOwner(clientId, userId) {
        const clients = readData('clients');
        const client = clients.find(c => c.client_id === clientId);
        if (!client) return false;
        return client.owner_id === Number(userId);
    }

    static revoke(clientId) {
        const clients = readData('clients');
        const index = clients.findIndex(c => c.client_id === clientId);
        if (index === -1) return false;
        clients[index].status = 'revoked';
        clients[index].updated_at = now();
        writeData('clients', clients);
        return true;
    }

    /**
     * 重新生成 client_secret(旧 secret 立即失效)
     */
    static async regenerateSecret(clientId) {
        const clients = readData('clients');
        const index = clients.findIndex(c => c.client_id === clientId);
        if (index === -1) return null;

        const newSecret = 'cs_' + crypto.randomBytes(32).toString('hex');
        clients[index].client_secret_hash = hashPasswordSync(newSecret);
        clients[index].updated_at = now();
        writeData('clients', clients);

        return { client_id: clientId, client_secret: newSecret };
    }
}

/**
 * 同步版哈希(创建时使用,避免 await 复杂度)
 * 实际生产应使用异步版本,此处保持接口一致性
 */
function hashPasswordSync(password) {
    // 使用固定 salt rounds,与 async 版本保持一致
    const bcrypt = require('bcryptjs');
    const salt = bcrypt.genSaltSync(12);
    return bcrypt.hashSync(password, salt);
}

module.exports = Client;

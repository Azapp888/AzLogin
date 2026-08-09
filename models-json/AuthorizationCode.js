const crypto = require('crypto');
const { readData, writeData, getNextId, now } = require('./db');

const CODE_TTL_SECONDS = 600; // 10 分钟

class AuthorizationCode {
    static generateCode() {
        return crypto.randomBytes(32).toString('hex');
    }

    /**
     * 创建授权码,以哈希形式存储(授权码本身仅在创建时返回)
     */
    static create(data) {
        const codes = readData('authorization_codes');
        const rawCode = this.generateCode();
        const codeHash = crypto.createHash('sha256').update(rawCode).digest('hex');

        const expiresAt = new Date();
        expiresAt.setSeconds(expiresAt.getSeconds() + CODE_TTL_SECONDS);

        const record = {
            id: getNextId('authorization_codes'),
            code_hash: codeHash,
            client_id: data.clientId,
            user_id: data.userId,
            redirect_uri: data.redirectUri,
            scope: data.scope || 'read',
            state: data.state || null,
            remember: data.remember || false,
            expires_at: expiresAt.toISOString(),
            used: false,
            created_at: now()
        };

        codes.push(record);
        writeData('authorization_codes', codes);

        return { ...record, code: rawCode };
    }

    /**
     * 消费授权码(单次使用)
     * @param {string} rawCode - 明文授权码
     * @param {string} clientId - 客户端 ID
     * @param {string} redirectUri - 重定向 URI(必须与创建时一致)
     */
    static consume(rawCode, clientId, redirectUri) {
        const codes = readData('authorization_codes');
        const codeHash = crypto.createHash('sha256').update(rawCode).digest('hex');

        const index = codes.findIndex(c => c.code_hash === codeHash);
        if (index === -1) return { valid: false, reason: 'code_not_found' };

        const record = codes[index];

        if (record.used) {
            // 检测到重放攻击!立即删除此码及该用户所有未使用码
            codes.length = 0; // 清空所有码,防止进一步滥用
            writeData('authorization_codes', codes);
            return { valid: false, reason: 'code_replayed', userId: record.user_id };
        }

        // 过期检查
        if (new Date(record.expires_at) < new Date()) {
            codes.splice(index, 1);
            writeData('authorization_codes', codes);
            return { valid: false, reason: 'code_expired' };
        }

        // 客户端匹配检查
        if (record.client_id !== clientId) {
            codes.splice(index, 1);
            writeData('authorization_codes', codes);
            return { valid: false, reason: 'client_mismatch' };
        }

        // 重定向 URI 必须完全匹配(防开放重定向)
        if (record.redirect_uri !== redirectUri) {
            codes.splice(index, 1);
            writeData('authorization_codes', codes);
            return { valid: false, reason: 'redirect_uri_mismatch' };
        }

        // 标记为已用
        record.used = true;
        codes[index] = record;
        writeData('authorization_codes', codes);

        return { valid: true, record };
    }

    /**
     * 清理过期码
     */
    static cleanupExpired() {
        const codes = readData('authorization_codes');
        const nowTime = new Date();
        const valid = codes.filter(c => new Date(c.expires_at) >= nowTime);
        writeData('authorization_codes', valid);
    }
}

module.exports = AuthorizationCode;
module.exports.CODE_TTL_SECONDS = CODE_TTL_SECONDS;

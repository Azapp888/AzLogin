const { readData, writeData, now } = require('./db');

const COLLECTION = 'revoked_tokens';

/**
 * access_token 撤销名单(按 jti 记录)
 *
 * 存储为 data/revoked_tokens.json,与其它 JSON 集合一致通过 db.js 读写。
 * 记录只在原 token 的过期时刻之后才有意义,过期记录由 cleanupExpired 清掉。
 */
class TokenRevocation {
    /**
     * 撤销一个 jti(幂等)
     * @param {string} jti token 的唯一标识
     * @param {number} ttlSeconds 该 token 剩余的存活秒数(过期后记录可清)
     */
    static revoke(jti, ttlSeconds) {
        if (!jti) return false;
        const records = readData(COLLECTION);
        const ttl = Math.max(0, Number(ttlSeconds) || 0);
        const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();

        const existing = records.find(r => r.jti === jti);
        if (existing) {
            // 幂等:已撤销则不再重复写入,只把过期时间延到更晚的那个
            if (new Date(existing.expires_at) < new Date(expiresAt)) {
                existing.expires_at = expiresAt;
                writeData(COLLECTION, records);
            }
            return true;
        }

        records.push({ jti, expires_at: expiresAt, revoked_at: now() });
        writeData(COLLECTION, records);
        return true;
    }

    static isRevoked(jti) {
        if (!jti) return false;
        const records = readData(COLLECTION);
        const record = records.find(r => r.jti === jti);
        if (!record) return false;
        // 记录存活期已过:token 本身也已过期,不再当作撤销命中
        if (new Date(record.expires_at) < new Date()) return false;
        return true;
    }

    /**
     * 清理已过期记录
     * @returns {number} 清理条数
     */
    static cleanupExpired() {
        const records = readData(COLLECTION);
        const nowTime = new Date();
        const kept = records.filter(r => new Date(r.expires_at) >= nowTime);
        if (kept.length !== records.length) {
            writeData(COLLECTION, kept);
        }
        return records.length - kept.length;
    }
}

module.exports = TokenRevocation;

const crypto = require('crypto');
const { readData, writeData, getNextId, now } = require('./db');
const { hashVerificationCode } = require('../utils/crypto');

class EmailVerification {
    /**
     * 创建或更新验证码(以 SHA-256 哈希形式存储,防止数据泄露后被反查)
     */
    static createOrUpdate(email, code, expiresAt) {
        let verifications = readData('email_verifications');
        const hashedCode = hashVerificationCode(code);
        const existingIndex = verifications.findIndex(v => v.email === email);

        if (existingIndex !== -1) {
            verifications[existingIndex] = {
                ...verifications[existingIndex],
                code_hash: hashedCode,
                attempts: 0,
                expires_at: expiresAt.toISOString(),
                created_at: now()
            };
            delete verifications[existingIndex].code;
        } else {
            verifications.push({
                id: getNextId('email_verifications'),
                email,
                code_hash: hashedCode,
                attempts: 0,
                expires_at: expiresAt.toISOString(),
                created_at: now()
            });
        }

        writeData('email_verifications', verifications);
    }

    static findByEmail(email) {
        const verifications = readData('email_verifications');
        return verifications.find(v => v.email === email) || null;
    }

    /**
     * 常数时间字符串比较,防止时序攻击
     */
    static safeEqual(a, b) {
        if (typeof a !== 'string' || typeof b !== 'string') return false;
        if (a.length !== b.length) return false;
        try {
            return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
        } catch (e) {
            return false;
        }
    }

    /**
     * 校验验证码,同时记录尝试次数,超过 5 次自动作废
     */
    static verify(email, code) {
        const verification = this.findByEmail(email);
        if (!verification) return false;

        const nowTime = new Date();
        const expires = new Date(verification.expires_at);
        if (expires < nowTime) return false;

        const attempts = (verification.attempts || 0) + 1;
        if (attempts > 5) {
            this.delete(email);
            return false;
        }

        const hashedInput = hashVerificationCode(code);
        const storedHash = verification.code_hash;
        const isValid = storedHash && this.safeEqual(hashedInput, storedHash);

        const verifications = readData('email_verifications');
        const idx = verifications.findIndex(v => v.email === email);
        if (idx !== -1) {
            verifications[idx].attempts = attempts;
            writeData('email_verifications', verifications);
        }

        if (isValid) {
            this.delete(email);
            return true;
        }
        return false;
    }

    static delete(email) {
        let verifications = readData('email_verifications');
        verifications = verifications.filter(v => v.email !== email);
        writeData('email_verifications', verifications);
    }

    static cleanupExpired() {
        let verifications = readData('email_verifications');
        const nowTime = new Date();
        verifications = verifications.filter(v => new Date(v.expires_at) >= nowTime);
        writeData('email_verifications', verifications);
    }

    /**
     * 发送频率限制:同一邮箱 60 秒内只能发送一次
     */
    static canSend(email) {
        const verification = this.findByEmail(email);
        if (!verification) return true;

        const lastSent = new Date(verification.created_at);
        const nowTime = new Date();
        const diffSeconds = (nowTime - lastSent) / 1000;

        return diffSeconds > 60;
    }
}

module.exports = EmailVerification;

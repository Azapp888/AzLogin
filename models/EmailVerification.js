const pool = require('../config/database');

/**
 * 邮箱验证码模型
 */
class EmailVerification {
    /**
     * 创建或更新验证码
     * @param {string} email - 邮箱地址
     * @param {string} code - 验证码
     * @param {Date} expiresAt - 过期时间
     * @returns {Promise<void>}
     */
    static async createOrUpdate(email, code, expiresAt) {
        const [existing] = await pool.execute(
            'SELECT id FROM email_verifications WHERE email = ?',
            [email]
        );

        if (existing.length > 0) {
            // 更新已有记录
            await pool.execute(
                'UPDATE email_verifications SET code = ?, expires_at = ?, created_at = CURRENT_TIMESTAMP WHERE email = ?',
                [code, expiresAt, email]
            );
        } else {
            // 创建新记录
            await pool.execute(
                'INSERT INTO email_verifications (email, code, expires_at) VALUES (?, ?, ?)',
                [email, code, expiresAt]
            );
        }
    }

    /**
     * 根据邮箱查找验证码记录
     * @param {string} email - 邮箱地址
     * @returns {Promise<Object|null>}
     */
    static async findByEmail(email) {
        const [rows] = await pool.execute(
            'SELECT * FROM email_verifications WHERE email = ?',
            [email]
        );
        return rows[0] || null;
    }

    /**
     * 验证验证码是否正确且有效
     * @param {string} email - 邮箱地址
     * @param {string} code - 验证码
     * @returns {Promise<boolean>}
     */
    static async verify(email, code) {
        const record = await this.findByEmail(email);
        if (!record) return false;

        // 检查验证码是否匹配
        if (record.code !== code) return false;

        // 检查是否过期
        if (new Date(record.expires_at) < new Date()) return false;

        return true;
    }

    /**
     * 删除验证码记录
     * @param {string} email - 邮箱地址
     * @returns {Promise<void>}
     */
    static async delete(email) {
        await pool.execute(
            'DELETE FROM email_verifications WHERE email = ?',
            [email]
        );
    }

    /**
     * 清理过期验证码
     * @returns {Promise<void>}
     */
    static async cleanupExpired() {
        await pool.execute(
            'DELETE FROM email_verifications WHERE expires_at < CURRENT_TIMESTAMP'
        );
    }

    /**
     * 检查是否可以发送验证码（防止恶意刷取，60秒内只能发送一次）
     * @param {string} email - 邮箱地址
     * @returns {Promise<boolean>}
     */
    static async canSend(email) {
        const record = await this.findByEmail(email);
        if (!record) return true;

        // 检查距离上次发送是否超过60秒
        const lastSent = new Date(record.created_at);
        const now = new Date();
        const diffSeconds = (now - lastSent) / 1000;

        return diffSeconds > 60;
    }
}

module.exports = EmailVerification;

const crypto = require('crypto');

/**
 * 轻量级 CAPTCHA 服务
 * 使用数学题验证码,无需第三方依赖,适合自托管登录系统
 * 验证码 ID + 答案存储在内存中,5 分钟过期
 */
class CaptchaService {
    constructor() {
        this.store = new Map();
        // 每 10 分钟清理过期项
        setInterval(() => this.cleanup(), 10 * 60 * 1000).unref();
    }

    cleanup() {
        const now = Date.now();
        for (const [id, entry] of this.store) {
            if (entry.expiresAt < now) {
                this.store.delete(id);
            }
        }
    }

    /**
     * 生成一道数学验证题
     * @returns {{ captchaId: string, question: string }}
     */
    generate() {
        const a = crypto.randomInt(1, 20);
        const b = crypto.randomInt(1, 20);
        const op = ['+', '-', '×'][crypto.randomInt(0, 3)];
        let answer;
        let question;
        switch (op) {
            case '+':
                answer = a + b;
                question = `${a} + ${b} = ?`;
                break;
            case '-':
                // 保证结果非负
                const [big, small] = a >= b ? [a, b] : [b, a];
                answer = big - small;
                question = `${big} - ${small} = ?`;
                break;
            case '×':
                answer = a * b;
                question = `${a} × ${b} = ?`;
                break;
        }
        const captchaId = crypto.randomBytes(16).toString('hex');
        this.store.set(captchaId, {
            answer: String(answer),
            attempts: 0,
            expiresAt: Date.now() + 5 * 60 * 1000
        });
        return { captchaId, question };
    }

    /**
     * 校验验证码答案
     * @param {string} captchaId
     * @param {string} answer
     * @returns {boolean}
     */
    verify(captchaId, answer) {
        if (!captchaId || answer == null) return false;
        const entry = this.store.get(captchaId);
        if (!entry) return false;
        if (entry.expiresAt < Date.now()) {
            this.store.delete(captchaId);
            return false;
        }
        // 限制尝试次数
        entry.attempts++;
        if (entry.attempts > 3) {
            this.store.delete(captchaId);
            return false;
        }
        const ok = String(answer).trim() === entry.answer;
        if (ok || entry.attempts >= 3) {
            this.store.delete(captchaId);
        }
        return ok;
    }
}

module.exports = new CaptchaService();

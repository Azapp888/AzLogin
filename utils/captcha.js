const crypto = require('crypto');

const TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;

// 轻量级 CAPTCHA(数学题,无第三方依赖):captchaId + 答案存内存,5 分钟过期、最多 3 次尝试。
// 单实例部署足够;多实例需要粘性会话或外部存储。
class CaptchaService {
    constructor() {
        this.store = new Map();
        // 每 10 分钟清理过期项;unref 不阻止进程退出
        setInterval(() => this.cleanup(), 10 * 60 * 1000).unref();
    }

    cleanup() {
        const now = Date.now();
        for (const [id, entry] of this.store) if (entry.expiresAt < now) this.store.delete(id);
    }

    // 生成一道数学验证题,返回 { captchaId, question }
    generate() {
        const a = crypto.randomInt(1, 20);
        const b = crypto.randomInt(1, 20);
        const [op, answer] = [
            ['+', a + b],
            ['-', Math.abs(a - b)],
            ['×', a * b]
        ][crypto.randomInt(0, 3)];
        const [x, y] = op === '-' && b > a ? [b, a] : [a, b]; // 减法保证结果非负
        const captchaId = crypto.randomBytes(16).toString('hex');
        this.store.set(captchaId, { answer: String(answer), attempts: 0, expiresAt: Date.now() + TTL_MS });
        return { captchaId, question: `${x} ${op} ${y} = ?` };
    }

    // 校验验证码答案
    verify(captchaId, answer) {
        if (!captchaId || answer == null) return false;
        const entry = this.store.get(captchaId);
        if (!entry) return false;
        if (entry.expiresAt < Date.now()) {
            this.store.delete(captchaId);
            return false;
        }
        entry.attempts++;
        const ok = String(answer).trim() === entry.answer;
        if (ok || entry.attempts >= MAX_ATTEMPTS) this.store.delete(captchaId);
        return ok;
    }
}

module.exports = new CaptchaService();

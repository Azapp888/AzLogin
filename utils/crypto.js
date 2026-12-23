const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const SALT_ROUNDS = 12;

/**
 * 加密密码（bcrypt 加盐哈希）
 * 注意:此函数返回 Promise,调用方必须 await
 */
async function hashPassword(password) {
    const salt = await bcrypt.genSalt(SALT_ROUNDS);
    return bcrypt.hash(password, salt);
}

/**
 * 校验密码
 * 注意:此函数返回 Promise,调用方必须 await
 */
async function verifyPassword(password, hash) {
    if (!hash || typeof hash !== 'string' || !hash.startsWith('$2')) {
        return false;
    }
    return bcrypt.compare(password, hash);
}

/**
 * 同步版 bcrypt 哈希(客户端 secret 等非请求阻塞场景使用,与异步版同样 cost)
 */
function hashPasswordSync(password) {
    return bcrypt.hashSync(password, bcrypt.genSaltSync(SALT_ROUNDS));
}

/**
 * 生成随机 token(默认 64 字节,输出 128 位 hex)
 */
function generateToken(length = 32) {
    return crypto.randomBytes(length).toString('hex');
}

/**
 * 生成6位纯数字验证码(使用密码学安全的随机数)
 * 使用 crypto.randomInt 而非 Math.random,避免可预测性
 */
function generateVerificationCode() {
    let code = '';
    for (let i = 0; i < 6; i++) {
        code += crypto.randomInt(0, 10);
    }
    return code;
}

/**
 * 对验证码进行哈希存储(防止数据库泄露后被反查)
 */
function hashVerificationCode(code) {
    return crypto.createHash('sha256').update(code).digest('hex');
}

module.exports = {
    hashPassword,
    hashPasswordSync,
    verifyPassword,
    generateToken,
    generateVerificationCode,
    hashVerificationCode
};

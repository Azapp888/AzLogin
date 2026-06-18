const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const SALT_ROUNDS = 12;

async function hashPassword(password) {
    const salt = await bcrypt.genSalt(SALT_ROUNDS);
    return bcrypt.hash(password, salt);
}

async function verifyPassword(password, hash) {
    return bcrypt.compare(password, hash);
}

function generateToken(length = 64) {
    return crypto.randomBytes(length).toString('hex');
}

/**
 * 生成6位纯数字验证码
 * @returns {string} 6位数字验证码
 */
function generateVerificationCode() {
    let code = '';
    for (let i = 0; i < 6; i++) {
        code += Math.floor(Math.random() * 10);
    }
    return code;
}

module.exports = {
    hashPassword,
    verifyPassword,
    generateToken,
    generateVerificationCode
};

/**
 * 认证链路的小判定集合(独立成模块便于直接测)
 */

/**
 * 账号是否具备可用的密码哈希
 *
 * 历史数据里出现过 password_hash = {} (JSON.stringify(Promise) 的形状) 这类污染,
 * verifyPassword 会对其返回 false,于是登录表现成"密码错误"并累加失败次数,
 * 一直锁号也永远登不进去。这种情况应当直接给出明确提示,且不计失败次数。
 *
 * @param {object} user 用户记录
 * @returns {boolean}
 */
function hasUsablePasswordHash(user) {
    const hash = user && user.password_hash;
    return typeof hash === 'string' && hash.startsWith('$2');
}

const NO_PASSWORD_MESSAGE = '该账号未设置密码,请使用邮箱验证码登录';

/**
 * refresh token 的绝对过期时间:从会话创建时刻起 30 天,不随每次刷新顺延
 *
 * 轮换会新建一条会话(created_at = now),所以 created_at + 30d 会随每次刷新一起
 * 前移 —— 必须用会话上已有的 refresh_expires_at 把上限钉住,否则轮换等于永不过期。
 *
 * @param {object} session 会话记录
 * @param {number} days 绝对有效期天数
 * @returns {Date}
 */
function getRefreshAbsoluteExpiry(session, days) {
    const anchor = session && (session.created_at || session.expires_at);
    const base = anchor ? new Date(anchor) : new Date();
    const when = Number.isNaN(base.getTime()) ? new Date() : base;
    const fromCreated = new Date(when.getTime() + days * 24 * 60 * 60 * 1000);

    const carried = session && session.refresh_expires_at ? new Date(session.refresh_expires_at) : null;
    if (carried && !Number.isNaN(carried.getTime()) && carried < fromCreated) {
        return carried;
    }
    return fromCreated;
}

/**
 * 命中账号的邮箱必须与输入一字不差(大小写/命名空间差异都算不一致)
 *
 * @param {string} stored 账号记录里的邮箱
 * @param {string} input 请求里的邮箱(已被 normalizeEmail 归一)
 * @returns {boolean}
 */
function emailsMatch(stored, input) {
    return typeof stored === 'string' && typeof input === 'string' && stored === input;
}

module.exports = {
    hasUsablePasswordHash,
    NO_PASSWORD_MESSAGE,
    getRefreshAbsoluteExpiry,
    emailsMatch
};

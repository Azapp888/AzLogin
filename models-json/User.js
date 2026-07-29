const { readData, writeData, getNextId, now } = require('./db');

// 失败登录锁定阈值
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;
// UID 起始值(用户 ID 从此值开始递增,避免低 ID 显得"新号")
const UID_BASE = 1000000;

class User {
    static findById(id) {
        const users = readData('users');
        return users.find(u => u.id === id) || null;
    }

    static findByAccount(account) {
        const users = readData('users');
        if (!account) return null;
        return users.find(u => u.account === account) || null;
    }

    static findByEmail(email) {
        const users = readData('users');
        if (!email) return null;
        return users.find(u => u.email === email) || null;
    }

    static create(data) {
        const users = readData('users');
        // 首个用户 ID 从 UID_BASE(1000000)开始,后续按 max+1 递增
        const nextId = getNextId('users');
        const user = {
            id: nextId < UID_BASE ? UID_BASE : nextId,
            account: data.account,
            email: data.email || null,
            phone: data.phone || null,
            password_hash: data.passwordHash,
            nickname: data.nickname,
            avatar_url: data.avatarUrl || null,
            status: 1,
            failed_login_count: 0,
            locked_until: null,
            created_at: now(),
            updated_at: now()
        };
        users.push(user);
        writeData('users', users);
        return user;
    }

    static update(id, data) {
        const users = readData('users');
        const index = users.findIndex(u => u.id === id);
        if (index === -1) return null;

        const user = { ...users[index] };
        if (data.nickname !== undefined) user.nickname = data.nickname;
        if (data.avatarUrl !== undefined) user.avatar_url = data.avatarUrl;
        if (data.email !== undefined) user.email = data.email;
        if (data.phone !== undefined) user.phone = data.phone;
        if (data.passwordHash !== undefined) {
            user.password_hash = data.passwordHash;
            user.password_updated_at = now();
        }
        user.updated_at = now();

        users[index] = user;
        writeData('users', users);
        return user;
    }

    static exists(account) {
        const users = readData('users');
        return users.some(u => u.account === account);
    }

    /**
     * 检查账户是否被锁定
     */
    static isLocked(user) {
        if (!user.locked_until) return false;
        return new Date(user.locked_until) > new Date();
    }

    /**
     * 记录一次失败登录,达到阈值则锁定账户
     */
    static recordFailedLogin(userId) {
        const users = readData('users');
        const index = users.findIndex(u => u.id === userId);
        if (index === -1) return null;

        const user = { ...users[index] };
        user.failed_login_count = (user.failed_login_count || 0) + 1;
        if (user.failed_login_count >= MAX_FAILED_ATTEMPTS) {
            const lockedUntil = new Date();
            lockedUntil.setMinutes(lockedUntil.getMinutes() + LOCK_DURATION_MINUTES);
            user.locked_until = lockedUntil.toISOString();
        }
        user.updated_at = now();

        users[index] = user;
        writeData('users', users);
        return user;
    }

    /**
     * 登录成功后重置失败计数
     */
    static resetFailedLogin(userId) {
        const users = readData('users');
        const index = users.findIndex(u => u.id === userId);
        if (index === -1) return null;

        const user = { ...users[index] };
        user.failed_login_count = 0;
        user.locked_until = null;
        user.updated_at = now();

        users[index] = user;
        writeData('users', users);
        return user;
    }
}

module.exports = User;
module.exports.MAX_FAILED_ATTEMPTS = MAX_FAILED_ATTEMPTS;
module.exports.LOCK_DURATION_MINUTES = LOCK_DURATION_MINUTES;
module.exports.UID_BASE = UID_BASE;

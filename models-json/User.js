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
        const target = String(account).toLowerCase();
        return users.find(u => typeof u.account === 'string' && u.account.toLowerCase() === target) || null;
    }

    static findByEmail(email) {
        const users = readData('users');
        if (!email) return null;
        const target = String(email).toLowerCase();
        return users.find(u => typeof u.email === 'string' && u.email.toLowerCase() === target) || null;
    }

    /**
     * 按邮箱查全部命中(邮箱在 JSON 存储里没有唯一约束,重复绑定是真实存在的)
     * 登录/注册必须能判断"这个邮箱绑了多个账号",否则验证码登录会落进任意一个账号。
     */
    static findAllByEmail(email) {
        const users = readData('users');
        if (!email) return [];
        const target = String(email).toLowerCase();
        return users.filter(u => typeof u.email === 'string' && u.email.toLowerCase() === target);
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
        if (!account) return false;
        const target = String(account).toLowerCase();
        return users.some(u => typeof u.account === 'string' && u.account.toLowerCase() === target);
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

    /**
     * 分页查询用户列表(支持关键词/状态筛选)
     * keyword 匹配 账号/邮箱/昵称;status 传 0|1 精确筛选
     */
    static list({ keyword, status, page = 1, pageSize = 20 } = {}) {
        const users = readData('users');
        let filtered = users;

        if (keyword) {
            const kw = String(keyword).toLowerCase();
            filtered = filtered.filter(u =>
                (u.account && u.account.toLowerCase().includes(kw)) ||
                (u.email && u.email.toLowerCase().includes(kw)) ||
                (u.nickname && u.nickname.toLowerCase().includes(kw)) ||
                (u.phone && u.phone.toLowerCase().includes(kw))
            );
        }
        if (status !== undefined && status !== null && status !== '') {
            filtered = filtered.filter(u => u.status === Number(status));
        }

        // 新注册在前
        filtered = [...filtered].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        const total = filtered.length;
        const start = (Number(page) - 1) * Number(pageSize);
        const list = filtered.slice(start, start + Number(pageSize));
        return { list, total };
    }

    /**
     * 修改用户状态(1=正常 0=封禁)
     */
    static updateStatus(id, status) {
        const users = readData('users');
        const index = users.findIndex(u => u.id === id);
        if (index === -1) return null;
        const user = { ...users[index] };
        user.status = status;
        user.updated_at = now();
        users[index] = user;
        writeData('users', users);
        return user;
    }

    /**
     * 解除账户锁定(清空失败计数和锁定时间)
     */
    static unlock(id) {
        const users = readData('users');
        const index = users.findIndex(u => u.id === id);
        if (index === -1) return null;
        const user = { ...users[index] };
        user.failed_login_count = 0;
        user.locked_until = null;
        user.updated_at = now();
        users[index] = user;
        writeData('users', users);
        return user;
    }

    /**
     * 删除用户(同时会清除其所有会话,由调用方负责)
     */
    static remove(id) {
        let users = readData('users');
        const existed = users.some(u => u.id === id);
        if (!existed) return false;
        users = users.filter(u => u.id !== id);
        writeData('users', users);
        return true;
    }
}

module.exports = User;
module.exports.MAX_FAILED_ATTEMPTS = MAX_FAILED_ATTEMPTS;
module.exports.LOCK_DURATION_MINUTES = LOCK_DURATION_MINUTES;
module.exports.UID_BASE = UID_BASE;

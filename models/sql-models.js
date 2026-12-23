/**
 * SQL 模型层:MySQL(mysql2,异步)与 SQLite(better-sqlite3,同步)共用同一份 SQL 与语义。
 *
 * 驱动接口(两种实现都满足):
 *   run(sql, params) -> { lastId, changes }   写语句
 *   get(sql, params) -> row|null             一行
 *   all(sql, params) -> rows                多行
 * 占位符统一 ?,自增主键统一从 lastId 取。
 */
const { hashVerificationCode } = require('../utils/crypto');

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;
const UID_BASE = 1000000;
const USER_COLUMNS = 'id, account, email, phone, nickname, avatar_url, role, status, failed_login_count, locked_until, created_at, updated_at';

/** 分页 SQL 片段:where 子句 + 参数 + LIMIT/OFFSET */
function paginate(where, params, page, pageSize) {
    return {
        clause: where.length ? `WHERE ${where.join(' AND ')}` : '',
        params,
        limit: Number(pageSize),
        offset: (Number(page) - 1) * Number(pageSize)
    };
}

/** 把一个 driver 包装成与 JSON 模型同形的模型集合 */
function createSqlModels(driver) {
    const User = {
        findById: (id) => driver.get(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, [id]),
        findByAccount: (account) => driver.get('SELECT * FROM users WHERE account = ?', [String(account).toLowerCase()]),
        findByEmail: (email) => email ? driver.get('SELECT * FROM users WHERE email = ?', [String(email).toLowerCase()]) : null,
        /** 邮箱列有唯一索引,保持与 JSON 存储相同的数组契约 */
        async findAllByEmail(email) {
            const user = await this.findByEmail(email);
            return user ? [user] : [];
        },
        async create(data) {
            const r = await driver.run(
                'INSERT INTO users (account, email, phone, password_hash, nickname, avatar_url, birthday, gender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [data.account, data.email || null, data.phone || null, data.passwordHash, data.nickname, data.avatarUrl || null, data.birthday || null, data.gender || null]
            );
            return this.findById(r.lastId);
        },
        async update(id, data) {
            const columns = {
                nickname: 'nickname', avatarUrl: 'avatar_url', email: 'email', phone: 'phone',
                passwordHash: 'password_hash', status: 'status', lockedUntil: 'locked_until', failedLoginCount: 'failed_login_count'
            };
            const updates = [];
            const params = [];
            for (const [key, column] of Object.entries(columns)) {
                if (data[key] !== undefined) {
                    updates.push(`${column} = ?`);
                    params.push(data[key]);
                }
            }
            if (!updates.length) return null;
            params.push(id);
            await driver.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
            return this.findById(id);
        },
        async exists(account) {
            return !!(await driver.get('SELECT id FROM users WHERE account = ?', [String(account).toLowerCase()]));
        },
        isLocked: (user) => !!(user && user.locked_until && new Date(user.locked_until) > new Date()),
        async recordFailedLogin(userId) {
            const user = await this.findById(userId);
            if (!user) return null;
            const count = (user.failed_login_count || 0) + 1;
            const patch = { failedLoginCount: count };
            if (count >= MAX_FAILED_ATTEMPTS) patch.lockedUntil = new Date(Date.now() + LOCK_DURATION_MINUTES * 60000);
            return this.update(userId, patch);
        },
        resetFailedLogin: (userId) => User.update(userId, { failedLoginCount: 0, lockedUntil: null }),
        unlock: (userId) => User.update(userId, { failedLoginCount: 0, lockedUntil: null }),
        updateStatus: (id, status) => User.update(id, { status: Number(status) }),
        async remove(id) {
            return (await driver.run('DELETE FROM users WHERE id = ?', [id])).changes > 0;
        },
        /** 分页查询(keyword 匹配账号/邮箱/昵称/手机号,status 精确筛选) */
        async list({ keyword, status, page = 1, pageSize = 20 } = {}) {
            const where = [];
            const params = [];
            if (keyword) {
                where.push('(account LIKE ? OR email LIKE ? OR nickname LIKE ? OR phone LIKE ?)');
                params.push(...Array(4).fill(`%${keyword}%`));
            }
            if (status !== undefined && status !== null && status !== '') {
                where.push('status = ?');
                params.push(Number(status));
            }
            const q = paginate(where, params, page, pageSize);
            const { total } = await driver.get(`SELECT COUNT(*) AS total FROM users ${q.clause}`, q.params);
            const list = await driver.all(
                `SELECT ${USER_COLUMNS} FROM users ${q.clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
                [...q.params, q.limit, q.offset]
            );
            return { list, total: Number(total) };
        }
    };

    const Session = {
        async create(data) {
            const r = await driver.run(
                'INSERT INTO sessions (user_id, session_token, refresh_token, device_info, ip_address, site, expires_at, refresh_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [data.userId, data.sessionToken, data.refreshToken, data.deviceInfo || null, data.ipAddress || null, data.site, data.expiresAt, data.refreshExpiresAt || data.expiresAt]
            );
            return this.findById(r.lastId);
        },
        findBySessionToken: (token) => driver.get('SELECT * FROM sessions WHERE session_token = ?', [token]),
        findByRefreshToken: (token) => driver.get('SELECT * FROM sessions WHERE refresh_token = ?', [token]),
        findByUserId: (userId) => driver.all('SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC', [userId]),
        findById: (id) => driver.get('SELECT * FROM sessions WHERE id = ?', [id]),
        async delete(token) {
            await driver.run('DELETE FROM sessions WHERE session_token = ?', [token]);
        },
        async deleteById(id) {
            return (await driver.run('DELETE FROM sessions WHERE id = ?', [id])).changes > 0;
        },
        async deleteByUserId(userId) {
            await driver.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
        },
        async deleteExpired() {
            await driver.run('DELETE FROM sessions WHERE expires_at < CURRENT_TIMESTAMP AND (refresh_expires_at IS NULL OR refresh_expires_at < CURRENT_TIMESTAMP)');
        },
        async list({ page = 1, pageSize = 20 } = {}) {
            const { total } = await driver.get('SELECT COUNT(*) AS total FROM sessions');
            const list = await driver.all('SELECT * FROM sessions ORDER BY created_at DESC LIMIT ? OFFSET ?', [Number(pageSize), (Number(page) - 1) * Number(pageSize)]);
            return { list, total: Number(total) };
        },
        async update(token, data) {
            if (data.expiresAt === undefined) return;
            await driver.run('UPDATE sessions SET expires_at = ? WHERE session_token = ?', [data.expiresAt, token]);
        }
    };

    const EmailVerification = {
        async createOrUpdate(email, code, expiresAt) {
            const hash = hashVerificationCode(code);
            if (await driver.get('SELECT id FROM email_verifications WHERE email = ?', [email])) {
                await driver.run('UPDATE email_verifications SET code_hash = ?, attempts = 0, expires_at = ?, created_at = CURRENT_TIMESTAMP WHERE email = ?', [hash, expiresAt, email]);
            } else {
                await driver.run('INSERT INTO email_verifications (email, code_hash, expires_at) VALUES (?, ?, ?)', [email, hash, expiresAt]);
            }
        },
        findByEmail: (email) => driver.get('SELECT * FROM email_verifications WHERE email = ?', [email]),
        async verify(email, code) {
            const row = await this.findByEmail(email);
            if (!row || new Date(row.expires_at) < new Date()) return false;
            const attempts = (row.attempts || 0) + 1;
            const valid = row.code_hash === hashVerificationCode(code);
            if (valid || attempts >= MAX_FAILED_ATTEMPTS) {
                await this.delete(email);
                return valid;
            }
            await driver.run('UPDATE email_verifications SET attempts = ? WHERE email = ?', [attempts, email]);
            return false;
        },
        async delete(email) {
            await driver.run('DELETE FROM email_verifications WHERE email = ?', [email]);
        },
        async cleanupExpired() {
            await driver.run('DELETE FROM email_verifications WHERE expires_at < CURRENT_TIMESTAMP');
        },
        /** 发送频率限制:同一邮箱 60 秒内只能发送一次 */
        async canSend(email) {
            const row = await this.findByEmail(email);
            return !row || (new Date() - new Date(row.created_at)) / 1000 > 60;
        }
    };

    const UserLog = {
        async create(data) {
            const r = await driver.run(
                'INSERT INTO user_logs (user_id, action, site, ip_address, user_agent, details) VALUES (?, ?, ?, ?, ?, ?)',
                [data.userId || null, data.action, data.site, data.ipAddress || null, data.userAgent || null, data.details ? JSON.stringify(data.details) : null]
            );
            return r.lastId;
        },
        findByUserId: (userId, limit = 50) => driver.all('SELECT * FROM user_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', [userId, Number(limit)]),
        async list({ userId, action, page = 1, pageSize = 20 } = {}) {
            const where = [];
            const params = [];
            if (userId !== undefined && userId !== null && userId !== '') {
                where.push('user_id = ?');
                params.push(Number(userId));
            }
            if (action) {
                where.push('action = ?');
                params.push(action);
            }
            const q = paginate(where, params, page, pageSize);
            const { total } = await driver.get(`SELECT COUNT(*) AS total FROM user_logs ${q.clause}`, q.params);
            const list = await driver.all(`SELECT * FROM user_logs ${q.clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...q.params, q.limit, q.offset]);
            return { list, total: Number(total) };
        },
        async countByAction() {
            const rows = await driver.all('SELECT action, COUNT(*) AS n FROM user_logs GROUP BY action');
            return Object.fromEntries(rows.map(r => [r.action, Number(r.n)]));
        }
    };

    return { User, Session, UserLog, EmailVerification };
}

module.exports = { createSqlModels, MAX_FAILED_ATTEMPTS, LOCK_DURATION_MINUTES, UID_BASE };

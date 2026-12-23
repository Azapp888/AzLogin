// JSON 文件存储的集合模型:读走进程内缓存 + Map 索引,写在同一把跨进程文件锁内完成。
// 存储引擎(缓存、锁、原子写、损坏保护)在 ./db.js。
const crypto = require('crypto');
const { collection, readData } = require('./db');
const { hashPasswordSync, verifyPassword, hashVerificationCode } = require('../utils/crypto');

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : v);
const asList = (v) => (v ? (Array.isArray(v) ? v : [v]) : []);
const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at);
const timestamp = () => new Date().toISOString();
const maxId = (rows) => rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
const page = (rows, { page = 1, pageSize = 20 }) => rows.slice((Number(page) - 1) * Number(pageSize), Number(page) * Number(pageSize));

// 打开一个集合:索引按需缓存,写操作都在锁内。opts.lower 见 db.collection.index。
function open(name, spec, opts) {
    const store = collection(name);
    const idx = () => store.index(spec, opts);
    return {
        store,
        idx,
        rows: () => readData(name),
        one: (map, value) => asList(value === undefined || value === null ? undefined : map.get(value))[0] || null,
        // 在锁内按条件找到记录并改写,返回 fn 的结果(找不到返回 null)
        edit(match, fn) {
            return store.mutate((rows) => {
                const row = rows.find(match);
                return row ? fn(row) : null;
            });
        }
    };
}

// ===== 用户 =====
const users = open('users', { byId: 'id', byAccount: ['account'], byEmail: ['email'] }, { lower: true });
const UID_BASE = 1000000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;

// 在一把锁内替换用户记录,返回新记录(找不到返回 null)
const patchUser = (id, changes) => users.store.mutate((rows) => {
    const i = rows.findIndex(row => row.id === id);
    if (i === -1) return null;
    rows[i] = { ...rows[i], ...changes, updated_at: timestamp() };
    return rows[i];
});

const User = {
    findById(id) {
        return users.idx().byId.get(Number(id)) || null;
    },
    findByAccount(account) {
        return account ? users.one(users.idx().byAccount, lower(account)) : null;
    },
    findByEmail(email) {
        return email ? users.one(users.idx().byEmail, lower(email)) : null;
    },
// 按邮箱查全部命中:登录/注册必须能判断"这个邮箱绑了多个账号"
    findAllByEmail(email) {
        return email ? asList(users.idx().byEmail.get(lower(email))) : [];
    },
    create(data) {
        return users.store.mutate((rows) => {
            const nextId = maxId(rows) + 1;
            const at = timestamp();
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
                created_at: at,
                updated_at: at
            };
            rows.push(user);
            return user;
        });
    },
    update(id, data) {
        const changes = {};
        for (const [field, column] of [['nickname', 'nickname'], ['avatarUrl', 'avatar_url'], ['email', 'email'], ['phone', 'phone']]) {
            if (data[field] !== undefined) changes[column] = data[field];
        }
        if (data.passwordHash !== undefined) {
            changes.password_hash = data.passwordHash;
            changes.password_updated_at = timestamp();
        }
        return patchUser(id, changes);
    },
    exists(account) {
        return !!account && !!users.idx().byAccount.get(lower(account));
    },
    isLocked(user) {
        return !!(user && user.locked_until) && new Date(user.locked_until) > new Date();
    },
// 记录一次失败登录,达到阈值则锁定账户
    recordFailedLogin(userId) {
        const user = this.findById(userId);
        if (!user) return null;
        const count = (user.failed_login_count || 0) + 1;
        const changes = { failed_login_count: count };
        if (count >= MAX_FAILED_ATTEMPTS) changes.locked_until = new Date(Date.now() + LOCK_DURATION_MINUTES * 60000).toISOString();
        return patchUser(userId, changes);
    },
    resetFailedLogin(userId) {
        return patchUser(userId, { failed_login_count: 0, locked_until: null });
    },
// 分页查询(keyword 匹配账号/邮箱/昵称/手机号,status 精确筛选)
    list(query = {}) {
        const { keyword, status } = query;
        let filtered = users.rows();
        if (keyword) {
            const kw = String(keyword).toLowerCase();
            filtered = filtered.filter(u => ['account', 'email', 'nickname', 'phone'].some(f => u[f] && String(u[f]).toLowerCase().includes(kw)));
        }
        if (status !== undefined && status !== null && status !== '') filtered = filtered.filter(u => u.status === Number(status));
        // 新注册在前
        filtered = [...filtered].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        return { list: page(filtered, query), total: filtered.length };
    },
    updateStatus(id, status) {
        return patchUser(id, { status });
    },
    unlock(id) {
        return patchUser(id, { failed_login_count: 0, locked_until: null });
    },
    remove(id) {
        return users.store.removeWhere(u => u.id === id) > 0;
    }
};

// ===== 会话 =====
const sessions = open('sessions', { bySessionToken: 'session_token', byRefreshToken: 'refresh_token', byId: 'id', byUserId: ['user_id'] });
const isActive = (s) => !!s && !s.revoked;

const Session = {
    create(data) {
        return sessions.store.insert({
            user_id: data.userId,
            session_token: data.sessionToken,
            refresh_token: data.refreshToken,
            device_info: data.deviceInfo || null,
            ip_address: data.ipAddress || null,
            site: data.site,
            // 会话 token 过期时间(短时,默认 7 天)
            expires_at: data.expiresAt.toISOString(),
            // refresh token 过期时间(长时,默认 30 天),独立于会话过期
            refresh_expires_at: (data.refreshExpiresAt || data.expiresAt).toISOString(),
            revoked: false,
            created_at: timestamp(),
            updated_at: timestamp()
        });
    },
    findBySessionToken(token) {
        const s = token ? sessions.idx().bySessionToken.get(token) : null;
        return isActive(s) ? s : null;
    },
    findByRefreshToken(token) {
        const s = token ? sessions.idx().byRefreshToken.get(token) : null;
        return isActive(s) ? s : null;
    },
    findByUserId(userId) {
        return (sessions.idx().byUserId.get(userId) || []).filter(isActive).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    },
    delete(token) {
        if (token) sessions.store.removeWhere(s => s.session_token === token);
    },
    deleteByUserId(userId) {
        sessions.store.removeWhere(s => s.user_id === userId);
    },
    // 过期且 refresh 也过期才删除(同一时间基准,避免边界抖动)
    deleteExpired() {
        const nowTime = new Date();
        sessions.store.removeWhere(s => new Date(s.expires_at) < nowTime && new Date(s.refresh_expires_at || s.expires_at) < nowTime);
    },
    list(query = {}) {
        const sorted = [...sessions.rows()].sort(newestFirst);
        return { list: page(sorted, query), total: sorted.length };
    },
    findById(id) {
        return sessions.idx().byId.get(Number(id)) || null;
    },
    deleteById(id) {
        return sessions.store.removeWhere(s => s.id === Number(id)) > 0;
    }
};

// ===== OAuth 客户端 =====
const clients = open('clients', { byClientId: 'client_id', owners: ['owner_id'] });
const randomSecret = () => 'cs_' + crypto.randomBytes(32).toString('hex');
const findClient = (clientId) => clients.idx().byClientId.get(clientId) || null;
const editClient = (clientId, fn) => clients.edit(c => c.client_id === clientId, fn);

const Client = {
    create(data) {
        // 归属必须有主:没有 owner_id 就无法做"我的应用"与属主校验
        if (data.ownerId === undefined || data.ownerId === null || data.ownerId === '') {
            throw new Error('创建客户端必须指定 ownerId');
        }
        const clientId = 'cl_' + crypto.randomBytes(16).toString('hex');
        const clientSecret = randomSecret();
        const at = timestamp();
        const client = clients.store.mutate((rows) => {
            const record = {
                id: maxId(rows) + 1,
                client_id: clientId,
                // 哈希存储 secret,仅返回明文一次
                client_secret_hash: hashPasswordSync(clientSecret),
                owner_id: Number(data.ownerId),
                app_name: data.appName || '未命名应用',
                description: data.description || null,
                redirect_uris: data.redirectUris || [],
                logo_url: data.logoUrl || null,
                allowed_scopes: data.allowedScopes || ['read'],
                status: 'active', // active | revoked
                created_at: at,
                updated_at: at
            };
            rows.push(record);
            return record;
        });
        return { ...client, client_secret: clientSecret };
    },
    // 按 client_id 查活跃客户端(吊销后视为不存在)
    findByClientId(clientId) {
        const client = findClient(clientId);
        return client && client.status === 'active' ? client : null;
    },
    async validateSecret(clientId, secret) {
        const client = this.findByClientId(clientId);
        return !!client && verifyPassword(secret, client.client_secret_hash);
    },
// redirect_uri 白名单校验(精确匹配 + 末尾 /* 前缀通配),防开放重定向
    validateRedirectUri(client, redirectUri) {
        if (!client || !redirectUri) return false;
        return (client.redirect_uris || []).some(uri => {
            if (uri === redirectUri) return true;
            if (!uri.endsWith('/*')) return false;
            const prefix = uri.slice(0, -2);
            return redirectUri.startsWith(prefix + '/') || redirectUri === prefix;
        });
    },
    // 列出某用户自己的客户端(不回传 secret)
    list(userId) {
        const fields = ['id', 'client_id', 'app_name', 'description', 'logo_url', 'redirect_uris', 'allowed_scopes', 'status', 'created_at', 'updated_at'];
        return (clients.idx().owners.get(Number(userId)) || []).map(c => Object.fromEntries(fields.map(f => [f, c[f]])));
    },
    isOwner(clientId, userId) {
        const client = findClient(clientId);
        return !!client && client.owner_id === Number(userId);
    },
    revoke(clientId) {
        return !!editClient(clientId, (client) => {
            client.status = 'revoked';
            client.updated_at = timestamp();
            return true;
        });
    },
    // 重新生成 client_secret(旧 secret 立即失效)
    regenerateSecret(clientId) {
        const newSecret = randomSecret();
        const hash = hashPasswordSync(newSecret);
        return editClient(clientId, (client) => {
            client.client_secret_hash = hash;
            client.updated_at = timestamp();
            return { client_id: clientId, client_secret: newSecret };
        });
    }
};

// ===== 邮箱验证码 =====
const verifications = open('email_verifications', { byEmail: 'email' });
const RESEND_INTERVAL_SECONDS = 60;

const EmailVerification = {
    // 创建或更新验证码(以 SHA-256 哈希形式存储,防止数据泄露后被反查)
    createOrUpdate(email, code, expiresAt) {
        const codeHash = hashVerificationCode(code);
        verifications.store.mutate((rows) => {
            const existing = rows.find(v => v.email === email);
            if (!existing) {
                rows.push({ id: maxId(rows) + 1, email, code_hash: codeHash, attempts: 0, expires_at: expiresAt.toISOString(), created_at: timestamp() });
                return;
            }
            Object.assign(existing, { code_hash: codeHash, attempts: 0, expires_at: expiresAt.toISOString(), created_at: timestamp() });
            delete existing.code;
        });
    },
    findByEmail(email) {
        return verifications.idx().byEmail.get(email) || null;
    },
    // 校验验证码并记录尝试次数,超过上限作废(计数与删除在同一把锁内,并发猜码不多算)。
    verify(email, code) {
        return verifications.store.mutate((rows) => {
            const record = rows.find(v => v.email === email);
            if (!record || new Date(record.expires_at) < new Date()) return false;
            const attempts = (record.attempts || 0) + 1;
            const valid = record.code_hash === hashVerificationCode(code);
            if (valid || attempts >= MAX_FAILED_ATTEMPTS) {
                rows.splice(rows.indexOf(record), 1);
                return valid;
            }
            record.attempts = attempts;
            return false;
        });
    },
    delete(email) {
        verifications.store.removeWhere(v => v.email === email);
    },
    cleanupExpired() {
        verifications.store.removeWhere(v => new Date(v.expires_at) < new Date());
    },
    // 发送频率限制:同一邮箱 60 秒内只能发送一次
    canSend(email) {
        const record = this.findByEmail(email);
        return !record || (new Date() - new Date(record.created_at)) / 1000 > RESEND_INTERVAL_SECONDS;
    }
};

// ===== 授权码 =====
const codes = open('authorization_codes', { byHash: 'code_hash' });
const CODE_TTL_SECONDS = 600; // 10 分钟
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

const AuthorizationCode = {
    generateCode() {
        return crypto.randomBytes(32).toString('hex');
    },
    // 创建授权码,以哈希形式存储(授权码本身仅在创建时返回)
    create(data) {
        const rawCode = this.generateCode();
        const record = codes.store.insert({
            code_hash: sha256(rawCode),
            client_id: data.clientId,
            user_id: data.userId,
            redirect_uri: data.redirectUri,
            scope: data.scope || 'read',
            state: data.state || null,
            remember: data.remember || false,
            expires_at: new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString(),
            used: false,
            created_at: timestamp()
        });
        return { ...record, code: rawCode };
    },
    // 消费授权码(单次使用):查-校验-标记已用在同一把写锁内完成,并发兑换不会双花。
    consume(rawCode, clientId, redirectUri) {
        const codeHash = sha256(rawCode);
        return codes.store.mutate((rows) => {
            const record = rows.find(c => c.code_hash === codeHash);
            if (!record) return { valid: false, reason: 'code_not_found' };
            if (record.used) {
                // 重放:只作废这一条码(旧实现清空全库,任何人重放一次就能 DoS 所有授权流)
                rows.splice(rows.indexOf(record), 1);
                return { valid: false, reason: 'code_replayed', userId: record.user_id };
            }
            const reject = (reason) => {
                rows.splice(rows.indexOf(record), 1);
                return { valid: false, reason };
            };
            if (new Date(record.expires_at) < new Date()) return reject('code_expired');
            if (record.client_id !== clientId) return reject('client_mismatch');
            // 重定向 URI 必须完全匹配(防开放重定向)
            if (record.redirect_uri !== redirectUri) return reject('redirect_uri_mismatch');
            record.used = true;
            return { valid: true, record };
        });
    },
    cleanupExpired() {
        codes.store.removeWhere(c => new Date(c.expires_at) < new Date());
    }
};

// ===== OAuth 授权关系 =====
const authorizations = open('oauth_authorizations', { byUserClient: ['user_id', 'client_id'], byUser: ['user_id'] });
const keyOf = (userId, clientId) => `${userId}\u0000${clientId}`;

const OAuthAuthorization = {
    // 记录一次授权(token 交换成功时调用),已存在则更新
    record(userId, clientId, scope) {
        const client = Client.findByClientId(clientId);
        if (!client) return null;
        return authorizations.store.mutate((rows) => {
            const existing = rows.find(r => r.user_id === userId && r.client_id === clientId);
            const at = timestamp();
            if (existing) {
                existing.scope = scope;
                existing.last_authorized_at = at;
                return existing;
            }
            const record = {
                id: maxId(rows) + 1,
                user_id: userId, client_id: clientId, scope,
                app_name: client.app_name, app_logo_url: client.logo_url, app_description: client.description,
                authorized_at: at, last_authorized_at: at
            };
            rows.push(record);
            return record;
        });
    },
    // 某用户的全部授权记录(含客户端当前状态),按最近授权时间倒序
    listByUserId(userId) {
        return [...(authorizations.idx().byUser.get(userId) || [])]
            .sort((a, b) => new Date(b.last_authorized_at) - new Date(a.last_authorized_at))
            .map(r => {
                const client = Client.findByClientId(r.client_id);
                return {
                    id: r.id, client_id: r.client_id, app_name: r.app_name, app_logo_url: r.app_logo_url,
                    app_description: r.app_description, scope: r.scope, authorized_at: r.authorized_at,
                    last_authorized_at: r.last_authorized_at,
                    // 从 Client 记录当前状态(可能已被吊销)
                    client_status: client ? client.status : 'unknown'
                };
            });
    },
    revoke(userId, clientId) {
        return authorizations.store.removeWhere(r => r.user_id === userId && r.client_id === clientId) > 0;
    },
    hasAuthorized(userId, clientId) {
        return !!authorizations.idx().byUserClient.get(keyOf(userId, clientId));
    }
};

// ===== 操作日志 =====
const logs = open('user_logs', { byUser: ['user_id'], byAction: ['action'] });

const UserLog = {
    create(data) {
        return logs.store.insert({
            user_id: data.userId || null,
            action: data.action,
            site: data.site,
            ip_address: data.ipAddress || null,
            user_agent: data.userAgent || null,
            details: data.details || null,
            created_at: timestamp()
        });
    },
    findByUserId(userId, limit = 50) {
        return [...(logs.idx().byUser.get(userId) || [])].sort(newestFirst).slice(0, limit);
    },
    // 分页查询日志(按用户/动作筛选),按时间倒序
    list({ userId, action, ...query } = {}) {
        let filtered = logs.rows();
        if (userId !== undefined && userId !== null && userId !== '') filtered = filtered.filter(l => l.user_id === Number(userId));
        if (action) filtered = filtered.filter(l => l.action === action);
        filtered = [...filtered].sort(newestFirst);
        return { list: page(filtered, query), total: filtered.length };
    },
    // 按动作类型统计数量(供管理后台统计面板使用)
    countByAction() {
        const counts = {};
        for (const [action, rows] of logs.idx().byAction) counts[action] = rows.length;
        return counts;
    }
};

// ===== access_token 撤销名单 =====
// 记录只在原 token 的过期时刻之后才有意义,过期记录由 cleanupExpired 清掉。
const revoked = open('revoked_tokens', { byJti: 'jti' });

const TokenRevocation = {
    // 撤销一个 jti(幂等);ttlSeconds 是该 token 剩余存活秒数
    revoke(jti, ttlSeconds) {
        if (!jti) return false;
        const expiresAt = new Date(Date.now() + Math.max(0, Number(ttlSeconds) || 0) * 1000).toISOString();
        revoked.store.mutate((rows) => {
            const existing = rows.find(r => r.jti === jti);
            if (!existing) {
                rows.push({ jti, expires_at: expiresAt, revoked_at: timestamp() });
            } else if (new Date(existing.expires_at) < new Date(expiresAt)) {
                // 幂等:只把过期时间延到更晚的那个
                existing.expires_at = expiresAt;
            }
        });
        return true;
    },
    isRevoked(jti) {
        const record = jti ? revoked.idx().byJti.get(jti) : null;
        // 记录存活期已过:token 本身也已过期,不再当作撤销命中
        return !!record && new Date(record.expires_at) >= new Date();
    },
    // 清理已过期记录,返回清理条数
    cleanupExpired() {
        return revoked.store.removeWhere(r => new Date(r.expires_at) < new Date());
    }
};

module.exports = {
    User, Session, Client, EmailVerification, AuthorizationCode, OAuthAuthorization, UserLog, TokenRevocation,
    UID_BASE, MAX_FAILED_ATTEMPTS, LOCK_DURATION_MINUTES, CODE_TTL_SECONDS
};

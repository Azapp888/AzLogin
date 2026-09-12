const { readData, writeData, getNextId, now } = require('./db');

class UserLog {
    static create(data) {
        const logs = readData('user_logs');
        const log = {
            id: getNextId('user_logs'),
            user_id: data.userId || null,
            action: data.action,
            site: data.site,
            ip_address: data.ipAddress || null,
            user_agent: data.userAgent || null,
            details: data.details || null,
            created_at: now()
        };
        logs.push(log);
        writeData('user_logs', logs);
        return log;
    }

    static findByUserId(userId, limit = 50) {
        const logs = readData('user_logs');
        return logs.filter(l => l.user_id === userId)
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, limit);
    }

    /**
     * 分页查询日志(支持按用户/动作类型筛选),按时间倒序
     */
    static list({ userId, action, page = 1, pageSize = 20 } = {}) {
        const logs = readData('user_logs');
        let filtered = logs;
        if (userId !== undefined && userId !== null && userId !== '') {
            filtered = filtered.filter(l => l.user_id === Number(userId));
        }
        if (action) {
            filtered = filtered.filter(l => l.action === action);
        }
        filtered = [...filtered].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        const total = filtered.length;
        const start = (Number(page) - 1) * Number(pageSize);
        return { list: filtered.slice(start, start + Number(pageSize)), total };
    }

    /**
     * 按动作类型统计数量(供管理后台统计面板使用)
     */
    static countByAction() {
        const logs = readData('user_logs');
        const counts = {};
        logs.forEach(l => {
            counts[l.action] = (counts[l.action] || 0) + 1;
        });
        return counts;
    }
}

module.exports = UserLog;

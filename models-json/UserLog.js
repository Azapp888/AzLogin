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
}

module.exports = UserLog;

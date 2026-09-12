const db = require('../config/database-sqlite');

class UserLog {
    static create(data) {
        const { userId, action, site, ipAddress, userAgent, details } = data;
        const stmt = db.prepare(`
            INSERT INTO user_logs (user_id, action, site, ip_address, user_agent, details) 
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        const result = stmt.run(userId || null, action, site, ipAddress || null, userAgent || null, details || null);
        return result.lastInsertRowid;
    }

    static findByUserId(userId, limit = 50) {
        const stmt = db.prepare('SELECT * FROM user_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?');
        return stmt.all(userId, limit);
    }
}

module.exports = UserLog;

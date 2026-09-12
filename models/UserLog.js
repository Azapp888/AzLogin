const pool = require('../config/database');

class UserLog {
    static async create(data) {
        const { userId, action, site, ipAddress, userAgent, details } = data;
        const [result] = await pool.execute(
            'INSERT INTO user_logs (user_id, action, site, ip_address, user_agent, details) VALUES (?, ?, ?, ?, ?, ?)',
            [userId || null, action, site, ipAddress || null, userAgent || null, details || null]
        );
        return result.insertId;
    }

    static async findByUserId(userId, limit = 50) {
        const [rows] = await pool.execute(
            'SELECT * FROM user_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
            [userId, limit]
        );
        return rows;
    }
}

module.exports = UserLog;

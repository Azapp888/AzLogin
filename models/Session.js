const pool = require('../config/database');

class Session {
    static async create(data) {
        const { userId, sessionToken, refreshToken, deviceInfo, ipAddress, site, expiresAt } = data;
        const [result] = await pool.execute(
            'INSERT INTO sessions (user_id, session_token, refresh_token, device_info, ip_address, site, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [userId, sessionToken, refreshToken, deviceInfo || null, ipAddress || null, site, expiresAt]
        );
        return result.insertId;
    }

    static async findBySessionToken(sessionToken) {
        const [rows] = await pool.execute(
            'SELECT * FROM sessions WHERE session_token = ?',
            [sessionToken]
        );
        return rows[0] || null;
    }

    static async findByRefreshToken(refreshToken) {
        const [rows] = await pool.execute(
            'SELECT * FROM sessions WHERE refresh_token = ?',
            [refreshToken]
        );
        return rows[0] || null;
    }

    static async findByUserId(userId) {
        const [rows] = await pool.execute(
            'SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC',
            [userId]
        );
        return rows;
    }

    static async delete(sessionToken) {
        await pool.execute(
            'DELETE FROM sessions WHERE session_token = ?',
            [sessionToken]
        );
    }

    static async deleteByUserId(userId) {
        await pool.execute(
            'DELETE FROM sessions WHERE user_id = ?',
            [userId]
        );
    }

    static async deleteExpired() {
        await pool.execute(
            'DELETE FROM sessions WHERE expires_at < NOW()'
        );
    }

    static async update(sessionToken, data) {
        const updates = [];
        const values = [];
        
        if (data.expiresAt !== undefined) {
            updates.push('expires_at = ?');
            values.push(data.expiresAt);
        }
        
        if (updates.length === 0) return;
        
        values.push(sessionToken);
        
        await pool.execute(
            `UPDATE sessions SET ${updates.join(', ')} WHERE session_token = ?`,
            values
        );
    }
}

module.exports = Session;

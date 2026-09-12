const db = require('../config/database-sqlite');

class Session {
    static create(data) {
        const { userId, sessionToken, refreshToken, deviceInfo, ipAddress, site, expiresAt } = data;
        const stmt = db.prepare(`
            INSERT INTO sessions (user_id, session_token, refresh_token, device_info, ip_address, site, expires_at) 
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const result = stmt.run(userId, sessionToken, refreshToken, deviceInfo || null, ipAddress || null, site, expiresAt);
        return result.lastInsertRowid;
    }

    static findBySessionToken(sessionToken) {
        const stmt = db.prepare('SELECT * FROM sessions WHERE session_token = ?');
        return stmt.get(sessionToken) || null;
    }

    static findByRefreshToken(refreshToken) {
        const stmt = db.prepare('SELECT * FROM sessions WHERE refresh_token = ?');
        return stmt.get(refreshToken) || null;
    }

    static findByUserId(userId) {
        const stmt = db.prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC');
        return stmt.all(userId);
    }

    static delete(sessionToken) {
        const stmt = db.prepare('DELETE FROM sessions WHERE session_token = ?');
        stmt.run(sessionToken);
    }

    static deleteByUserId(userId) {
        const stmt = db.prepare('DELETE FROM sessions WHERE user_id = ?');
        stmt.run(userId);
    }

    static deleteExpired() {
        const stmt = db.prepare('DELETE FROM sessions WHERE expires_at < CURRENT_TIMESTAMP');
        stmt.run();
    }

    static update(sessionToken, data) {
        const updates = [];
        const params = [];
        
        if (data.expiresAt !== undefined) {
            updates.push('expires_at = ?');
            params.push(data.expiresAt);
        }
        
        if (updates.length === 0) return;
        
        updates.push('updated_at = CURRENT_TIMESTAMP');
        params.push(sessionToken);
        
        const stmt = db.prepare(`UPDATE sessions SET ${updates.join(', ')} WHERE session_token = ?`);
        stmt.run(...params);
    }
}

module.exports = Session;

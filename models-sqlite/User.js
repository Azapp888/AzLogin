const db = require('../config/database-sqlite');

class User {
    static findById(id) {
        const stmt = db.prepare('SELECT id, account, email, phone, nickname, avatar_url, status, created_at, updated_at FROM users WHERE id = ?');
        return stmt.get(id) || null;
    }

    static findByAccount(account) {
        const stmt = db.prepare('SELECT * FROM users WHERE account = ?');
        return stmt.get(account) || null;
    }

    static findByEmail(email) {
        const stmt = db.prepare('SELECT * FROM users WHERE email = ?');
        return stmt.get(email) || null;
    }

    static create(data) {
        const { account, email, phone, passwordHash, nickname, avatarUrl } = data;
        const stmt = db.prepare(`
            INSERT INTO users (account, email, phone, password_hash, nickname, avatar_url) 
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        const result = stmt.run(account, email || null, phone || null, passwordHash, nickname, avatarUrl || null);
        return this.findById(result.lastInsertRowid);
    }

    static update(id, data) {
        const updates = [];
        const params = [];
        
        if (data.nickname !== undefined) {
            updates.push('nickname = ?');
            params.push(data.nickname);
        }
        if (data.avatarUrl !== undefined) {
            updates.push('avatar_url = ?');
            params.push(data.avatarUrl);
        }
        if (data.email !== undefined) {
            updates.push('email = ?');
            params.push(data.email);
        }
        if (data.phone !== undefined) {
            updates.push('phone = ?');
            params.push(data.phone);
        }
        if (data.passwordHash !== undefined) {
            updates.push('password_hash = ?');
            params.push(data.passwordHash);
        }
        
        if (updates.length === 0) return null;
        
        updates.push('updated_at = CURRENT_TIMESTAMP');
        params.push(id);
        
        const stmt = db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`);
        stmt.run(...params);
        
        return this.findById(id);
    }

    static exists(account) {
        const stmt = db.prepare('SELECT id FROM users WHERE account = ?');
        const result = stmt.get(account);
        return result !== undefined;
    }
}

module.exports = User;

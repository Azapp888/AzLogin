const pool = require('../config/database');

class User {
    static async findById(id) {
        const [rows] = await pool.execute(
            'SELECT id, account, email, phone, nickname, avatar_url, status, created_at, updated_at FROM users WHERE id = ?',
            [id]
        );
        return rows[0] || null;
    }

    static async findByAccount(account) {
        const [rows] = await pool.execute(
            'SELECT * FROM users WHERE account = ?',
            [account]
        );
        return rows[0] || null;
    }

    static async findByEmail(email) {
        const [rows] = await pool.execute(
            'SELECT * FROM users WHERE email = ?',
            [email]
        );
        return rows[0] || null;
    }

    static async create(data) {
        const { account, email, phone, passwordHash, nickname, avatarUrl, birthday, gender } = data;
        const [result] = await pool.execute(
            'INSERT INTO users (account, email, phone, password_hash, nickname, avatar_url, birthday, gender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [account, email || null, phone || null, passwordHash, nickname, avatarUrl || null, birthday || null, gender || null]
        );
        return this.findById(result.insertId);
    }

    static async update(id, data) {
        const updates = [];
        const values = [];
        
        if (data.nickname !== undefined) {
            updates.push('nickname = ?');
            values.push(data.nickname);
        }
        if (data.avatarUrl !== undefined) {
            updates.push('avatar_url = ?');
            values.push(data.avatarUrl);
        }
        if (data.email !== undefined) {
            updates.push('email = ?');
            values.push(data.email);
        }
        if (data.phone !== undefined) {
            updates.push('phone = ?');
            values.push(data.phone);
        }
        if (data.passwordHash !== undefined) {
            updates.push('password_hash = ?');
            values.push(data.passwordHash);
        }
        
        if (updates.length === 0) return null;
        
        values.push(id);
        
        await pool.execute(
            `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
            values
        );
        
        return this.findById(id);
    }

    static async exists(account) {
        const [rows] = await pool.execute(
            'SELECT id FROM users WHERE account = ?',
            [account]
        );
        return rows.length > 0;
    }
}

module.exports = User;

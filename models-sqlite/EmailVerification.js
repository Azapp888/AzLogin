const db = require('../config/database-sqlite');

class EmailVerification {
    static createOrUpdate(email, code, expiresAt) {
        const existing = db.prepare('SELECT id FROM email_verifications WHERE email = ?').get(email);

        if (existing) {
            const stmt = db.prepare('UPDATE email_verifications SET code = ?, expires_at = ?, created_at = CURRENT_TIMESTAMP WHERE email = ?');
            stmt.run(code, expiresAt, email);
        } else {
            const stmt = db.prepare('INSERT INTO email_verifications (email, code, expires_at) VALUES (?, ?, ?)');
            stmt.run(email, code, expiresAt);
        }
    }

    static findByEmail(email) {
        const stmt = db.prepare('SELECT * FROM email_verifications WHERE email = ?');
        return stmt.get(email) || null;
    }

    static verify(email, code) {
        const row = this.findByEmail(email);
        if (!row) return false;

        if (row.code !== code) return false;

        const now = new Date();
        const expires = new Date(row.expires_at);
        if (expires < now) return false;

        return true;
    }

    static delete(email) {
        const stmt = db.prepare('DELETE FROM email_verifications WHERE email = ?');
        stmt.run(email);
    }

    static cleanupExpired() {
        const stmt = db.prepare('DELETE FROM email_verifications WHERE expires_at < CURRENT_TIMESTAMP');
        stmt.run();
    }

    static canSend(email) {
        const row = this.findByEmail(email);
        if (!row) return true;

        const lastSent = new Date(row.created_at);
        const now = new Date();
        const diffSeconds = (now - lastSent) / 1000;

        return diffSeconds > 60;
    }
}

module.exports = EmailVerification;

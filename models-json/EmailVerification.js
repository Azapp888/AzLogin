const { readData, writeData, getNextId, now } = require('./db');

class EmailVerification {
    static createOrUpdate(email, code, expiresAt) {
        let verifications = readData('email_verifications');
        const existingIndex = verifications.findIndex(v => v.email === email);
        
        if (existingIndex !== -1) {
            verifications[existingIndex] = {
                ...verifications[existingIndex],
                code,
                expires_at: expiresAt.toISOString(),
                created_at: now()
            };
        } else {
            verifications.push({
                id: getNextId('email_verifications'),
                email,
                code,
                expires_at: expiresAt.toISOString(),
                created_at: now()
            });
        }
        
        writeData('email_verifications', verifications);
    }

    static findByEmail(email) {
        const verifications = readData('email_verifications');
        return verifications.find(v => v.email === email) || null;
    }

    static verify(email, code) {
        const verification = this.findByEmail(email);
        if (!verification) return false;
        
        if (verification.code !== code) return false;
        
        const nowTime = new Date();
        const expires = new Date(verification.expires_at);
        if (expires < nowTime) return false;
        
        return true;
    }

    static delete(email) {
        let verifications = readData('email_verifications');
        verifications = verifications.filter(v => v.email !== email);
        writeData('email_verifications', verifications);
    }

    static cleanupExpired() {
        let verifications = readData('email_verifications');
        const nowTime = new Date();
        verifications = verifications.filter(v => new Date(v.expires_at) >= nowTime);
        writeData('email_verifications', verifications);
    }

    static canSend(email) {
        const verification = this.findByEmail(email);
        if (!verification) return true;
        
        const lastSent = new Date(verification.created_at);
        const nowTime = new Date();
        const diffSeconds = (nowTime - lastSent) / 1000;
        
        return diffSeconds > 60;
    }
}

module.exports = EmailVerification;

const { readData, writeData, getNextId, now } = require('./db');

class Session {
    static create(data) {
        const sessions = readData('sessions');
        const session = {
            id: getNextId('sessions'),
            user_id: data.userId,
            session_token: data.sessionToken,
            refresh_token: data.refreshToken,
            device_info: data.deviceInfo || null,
            ip_address: data.ipAddress || null,
            site: data.site,
            expires_at: data.expiresAt.toISOString(),
            created_at: now(),
            updated_at: now()
        };
        sessions.push(session);
        writeData('sessions', sessions);
        return session;
    }

    static findBySessionToken(sessionToken) {
        const sessions = readData('sessions');
        return sessions.find(s => s.session_token === sessionToken) || null;
    }

    static findByRefreshToken(refreshToken) {
        const sessions = readData('sessions');
        return sessions.find(s => s.refresh_token === refreshToken) || null;
    }

    static findByUserId(userId) {
        const sessions = readData('sessions');
        return sessions.filter(s => s.user_id === userId).sort((a, b) => 
            new Date(b.created_at) - new Date(a.created_at)
        );
    }

    static delete(sessionToken) {
        let sessions = readData('sessions');
        sessions = sessions.filter(s => s.session_token !== sessionToken);
        writeData('sessions', sessions);
    }

    static deleteByUserId(userId) {
        let sessions = readData('sessions');
        sessions = sessions.filter(s => s.user_id !== userId);
        writeData('sessions', sessions);
    }

    static deleteExpired() {
        let sessions = readData('sessions');
        const nowTime = new Date();
        sessions = sessions.filter(s => new Date(s.expires_at) >= nowTime);
        writeData('sessions', sessions);
    }
}

module.exports = Session;

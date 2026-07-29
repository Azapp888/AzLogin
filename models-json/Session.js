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
            // 会话 token 过期时间(短时,默认 7 天)
            expires_at: data.expiresAt.toISOString(),
            // refresh token 过期时间(长时,默认 30 天),独立于会话过期
            refresh_expires_at: (data.refreshExpiresAt || data.expiresAt).toISOString(),
            revoked: false,
            created_at: now(),
            updated_at: now()
        };
        sessions.push(session);
        writeData('sessions', sessions);
        return session;
    }

    static findBySessionToken(sessionToken) {
        const sessions = readData('sessions');
        return sessions.find(s => s.session_token === sessionToken && !s.revoked) || null;
    }

    static findByRefreshToken(refreshToken) {
        const sessions = readData('sessions');
        return sessions.find(s => s.refresh_token === refreshToken && !s.revoked) || null;
    }

    static findByUserId(userId) {
        const sessions = readData('sessions');
        return sessions.filter(s => s.user_id === userId && !s.revoked).sort((a, b) =>
            new Date(b.created_at) - new Date(a.created_at)
        );
    }

    /**
     * 吊销指定会话
     */
    static delete(sessionToken) {
        let sessions = readData('sessions');
        sessions = sessions.filter(s => s.session_token !== sessionToken);
        writeData('sessions', sessions);
    }

    /**
     * 吊销某用户的所有会话(用于修改密码、登出全部设备等场景)
     */
    static deleteByUserId(userId) {
        let sessions = readData('sessions');
        sessions = sessions.filter(s => s.user_id !== userId);
        writeData('sessions', sessions);
    }

    static deleteExpired() {
        let sessions = readData('sessions');
        const nowTime = new Date();
        // 同时清理过期会话和过期 refresh token
        sessions = sessions.filter(s =>
            new Date(s.expires_at) >= nowTime ||
            new Date(s.refresh_expires_at || s.expires_at) >= nowTime
        );
        writeData('sessions', sessions);
    }
}

module.exports = Session;

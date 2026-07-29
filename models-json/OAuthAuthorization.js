const { readData, writeData, getNextId, now } = require('./db');
const Client = require('./Client');

class OAuthAuthorization {
    /**
     * 记录一次授权(在 token 交换成功时调用)
     */
    static record(userId, clientId, scope) {
        const records = readData('oauth_authorizations');
        const client = Client.findByClientId(clientId);
        if (!client) return null;

        // 如果已存在同一用户+客户端的授权,则更新
        const existingIndex = records.findIndex(r => r.user_id === userId && r.client_id === clientId);
        if (existingIndex !== -1) {
            records[existingIndex].scope = scope;
            records[existingIndex].last_authorized_at = now();
            writeData('oauth_authorizations', records);
            return records[existingIndex];
        }

        const record = {
            id: getNextId('oauth_authorizations'),
            user_id: userId,
            client_id: clientId,
            scope,
            app_name: client.app_name,
            app_logo_url: client.logo_url,
            app_description: client.description,
            authorized_at: now(),
            last_authorized_at: now()
        };
        records.push(record);
        writeData('oauth_authorizations', records);
        return record;
    }

    /**
     * 获取某用户的所有授权记录(含客户端详情)
     */
    static listByUserId(userId) {
        const records = readData('oauth_authorizations');
        return records.filter(r => r.user_id === userId)
            .sort((a, b) => new Date(b.last_authorized_at) - new Date(a.last_authorized_at))
            .map(r => ({
                id: r.id,
                client_id: r.client_id,
                app_name: r.app_name,
                app_logo_url: r.app_logo_url,
                app_description: r.app_description,
                scope: r.scope,
                authorized_at: r.authorized_at,
                last_authorized_at: r.last_authorized_at,
                // 从 Client 记录当前状态(可能已被吊销)
                client_status: (() => {
                    const c = Client.findByClientId(r.client_id);
                    return c ? c.status : 'unknown';
                })()
            }));
    }

    /**
     * 撤销某用户对某应用的授权
     */
    static revoke(userId, clientId) {
        const records = readData('oauth_authorizations');
        const originalLength = records.length;
        const filtered = records.filter(r => !(r.user_id === userId && r.client_id === clientId));
        if (filtered.length === originalLength) return false;
        writeData('oauth_authorizations', filtered);
        return true;
    }

    /**
     * 检查某用户是否已授权某应用
     */
    static hasAuthorized(userId, clientId) {
        const records = readData('oauth_authorizations');
        return records.some(r => r.user_id === userId && r.client_id === clientId);
    }
}

module.exports = OAuthAuthorization;

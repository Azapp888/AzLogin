/**
 * OAuth scope 求交工具
 *
 * 授权端点必须把"用户请求的 scope"与"该应用被允许的 scope"求交:
 * 只有交集才能进授权码 —— 否则任意应用都能顺手拿到 read_email / read_phone / admin。
 */

/**
 * @param {object} client 客户端记录(需含 allowed_scopes)
 * @param {string|string[]} requestedScopeString 用户/应用请求的 scope(空格分隔字符串或数组)
 * @returns {string[]} 实际授予的 scope(去重、只保留白名单内、忽略空值)
 */
function filterGrantedScopes(client, requestedScopeString) {
    const allowed = Array.isArray(client && client.allowed_scopes) ? client.allowed_scopes : [];
    if (allowed.length === 0) return [];

    let requested = [];
    if (Array.isArray(requestedScopeString)) {
        requested = requestedScopeString;
    } else if (typeof requestedScopeString === 'string') {
        requested = requestedScopeString.split(/\s+/);
    } else {
        return [];
    }

    const granted = [];
    for (const raw of requested) {
        if (typeof raw !== 'string') continue;
        const scope = raw.trim();
        if (!scope) continue;
        if (!allowed.includes(scope)) continue;
        if (granted.includes(scope)) continue;
        granted.push(scope);
    }
    return granted;
}

module.exports = { filterGrantedScopes };

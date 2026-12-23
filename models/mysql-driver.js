/**
 * MySQL 驱动:把 mysql2/promise 连接池适配成 models/sql-models.js 需要的接口。
 *
 * mysql2 的 prepared statement 不接受 LIMIT ?/OFFSET ?,而所有分页查询都把这两个值放在
 * 参数末尾,这里把它们校验成整数后内联,其余参数仍走占位符绑定。
 */
const pool = require('../config/database');

function inlinePaging(sql, params) {
    let rest = params;
    let text = sql;
    if (/LIMIT \? OFFSET \?/.test(text)) {
        const offset = Math.trunc(Number(rest[rest.length - 1]));
        const limit = Math.trunc(Number(rest[rest.length - 2]));
        if (!Number.isFinite(limit) || !Number.isFinite(offset) || limit < 0 || offset < 0) {
            throw new Error('非法的分页参数');
        }
        text = text.replace('LIMIT ? OFFSET ?', `LIMIT ${limit} OFFSET ${offset}`);
        rest = rest.slice(0, -2);
    } else if (/LIMIT \?/.test(text)) {
        const limit = Math.trunc(Number(rest[rest.length - 1]));
        if (!Number.isFinite(limit) || limit < 0) throw new Error('非法的分页参数');
        text = text.replace('LIMIT ?', `LIMIT ${limit}`);
        rest = rest.slice(0, -1);
    }
    return [text, rest];
}

const query = async (sql, params) => {
    const [text, rest] = inlinePaging(sql, params);
    return text === sql ? pool.execute(text, rest) : pool.query(text, rest);
};

module.exports = {
    async run(sql, params = []) {
        const [result] = await query(sql, params);
        return { lastId: result.insertId, changes: result.affectedRows };
    },
    async get(sql, params = []) {
        const [rows] = await query(sql, params);
        return rows[0] || null;
    },
    async all(sql, params = []) {
        const [rows] = await query(sql, params);
        return rows;
    }
};

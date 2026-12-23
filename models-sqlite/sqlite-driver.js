/**
 * SQLite 驱动:把 better-sqlite3 适配成 models/sql-models.js 需要的接口(同步实现,返回 Promise 契约)。
 */
const db = require('../config/database-sqlite');

const run = (stmt, params) => {
    const result = stmt.run(...params);
    return { lastId: Number(result.lastInsertRowid), changes: result.changes };
};

module.exports = {
    async run(sql, params = []) {
        return run(db.prepare(sql), params);
    },
    async get(sql, params = []) {
        return db.prepare(sql).get(...params) || null;
    },
    async all(sql, params = []) {
        return db.prepare(sql).all(...params);
    }
};

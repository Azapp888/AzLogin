/**
 * SQLite 入口(依赖可选的 better-sqlite3)。
 * 缺依赖时 config/database-sqlite.js 给出可执行的中文提示;页面型入口装配在 middleware/sql-entry.js。
 */
require('dotenv').config();
require('./middleware/sql-entry').startSqlEntry({
    routes: require('./routes-sqlite/auth'),
    database: 'SQLite',
    label: 'SQLite 服务'
});

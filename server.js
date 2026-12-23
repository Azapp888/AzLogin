/**
 * MySQL 入口:npm run start:mysql。能力集与基线一致(仅 /api/auth + 静态页)。
 * 页面型入口的装配在 middleware/sql-entry.js。
 */
require('dotenv').config();
require('./middleware/sql-entry').startSqlEntry({
    routes: require('./routes/auth'),
    database: 'MySQL',
    label: 'Azapp统一认证服务'
});

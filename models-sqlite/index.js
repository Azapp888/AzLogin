/** SQLite 模型集合:SQL 与语义在 models/sql-models.js,这里只注入 better-sqlite3 驱动。 */
const { createSqlModels } = require('../models/sql-models');
const driver = require('./sqlite-driver');

module.exports = createSqlModels(driver);

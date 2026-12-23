/** MySQL 模型集合:SQL 与语义在 models/sql-models.js,这里只注入 mysql2 驱动。 */
const { createSqlModels } = require('./sql-models');
const driver = require('./mysql-driver');

module.exports = createSqlModels(driver);

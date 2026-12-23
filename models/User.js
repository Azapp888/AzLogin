/**
 * MySQL 用户模型(兼容入口)。
 * SQL 与语义在 models/sql-models.js;这里保留 user 表的 INSERT 列(birthday/gender,
 * 与 database_schema.sql 对齐),使单独 require 本文件的调用方也拿到同一份实现。
 */
const models = require('./index');

module.exports = models.User;
module.exports.INSERT_COLUMNS = 'INSERT INTO users (account, email, phone, password_hash, nickname, avatar_url, birthday, gender)';

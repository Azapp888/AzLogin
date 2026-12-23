/** JSON 存储模型集合(实现见 store.js) */
const store = require('./store');
const db = require('./db');

module.exports = { ...store, db };
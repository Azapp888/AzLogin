/** 兼容入口:实现见 store.js(常量一并转发,外部脚本依赖 USER 模型上的 UID_BASE)。 */
const store = require('./store');

module.exports = store.User;
module.exports.UID_BASE = store.UID_BASE;
module.exports.MAX_FAILED_ATTEMPTS = store.MAX_FAILED_ATTEMPTS;
module.exports.LOCK_DURATION_MINUTES = store.LOCK_DURATION_MINUTES;

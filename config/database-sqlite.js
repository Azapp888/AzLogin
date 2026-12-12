const path = require('path');
const fs = require('fs');
require('dotenv').config();

// better-sqlite3 是原生模块(optionalDependency):装不上时给出可执行的提示,而不是 MODULE_NOT_FOUND
let Database;
try {
    Database = require('better-sqlite3');
} catch (e) {
    throw new Error(
        '缺少 better-sqlite3,SQLite 版本无法启动。\n' +
        '  安装: npm i better-sqlite3\n' +
        '  或改用 JSON 版: node server-json.js\n' +
        '  或改用 MySQL 版: node server.js\n' +
        `原始错误: ${e.message}`
    );
}

// 数据库文件路径:DB_PATH 优先,其次 DATA_DIR/azapp_auth.db,最后项目根目录默认
function resolveDbPath() {
    if (process.env.DB_PATH) return path.resolve(process.env.DB_PATH);
    if (process.env.DATA_DIR) {
        const dir = path.resolve(process.env.DATA_DIR);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        return path.join(dir, 'azapp_auth.db');
    }
    return path.join(__dirname, '..', 'azapp_auth.db');
}

const dbPath = resolveDbPath();

// 创建数据库连接
let db;
try {
    db = new Database(dbPath);
} catch (e) {
    throw new Error(`打开 SQLite 数据库失败(${dbPath}): ${e.message}`);
}

// 设置更宽松的超时
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
// 外键约束默认关闭,必须显式打开,否则 sessions.user_id 之类的约束形同虚设
db.pragma('foreign_keys = ON');

// 初始化数据库表
function initDatabase() {
    // 用户表
    db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE,
            phone TEXT UNIQUE,
            password_hash TEXT NOT NULL,
            nickname TEXT NOT NULL,
            avatar_url TEXT,
            status INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // 会话表
    db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            session_token TEXT UNIQUE NOT NULL,
            refresh_token TEXT UNIQUE NOT NULL,
            device_info TEXT,
            ip_address TEXT,
            site TEXT NOT NULL,
            expires_at DATETIME NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
    `);

    // 用户操作日志表
    db.exec(`
        CREATE TABLE IF NOT EXISTS user_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            action TEXT NOT NULL,
            site TEXT NOT NULL,
            ip_address TEXT,
            user_agent TEXT,
            details TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
    `);

    // 邮箱验证码表
    db.exec(`
        CREATE TABLE IF NOT EXISTS email_verifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT UNIQUE NOT NULL,
            code TEXT NOT NULL,
            expires_at DATETIME NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // 站点配置表
    db.exec(`
        CREATE TABLE IF NOT EXISTS site_config (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            site_key TEXT UNIQUE NOT NULL,
            site_name TEXT NOT NULL,
            domain TEXT NOT NULL,
            enabled INTEGER DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // 插入默认站点配置
    const insertSiteConfig = db.prepare('INSERT OR IGNORE INTO site_config (site_key, site_name, domain) VALUES (?, ?, ?)');
    insertSiteConfig.run('azapp', 'Azapp主站', 'azapp.com');
    insertSiteConfig.run('azkpop', 'AzKpop附属站', 'azkpop.com');

    console.log('数据库表初始化完成');
}

initDatabase();

module.exports = db;

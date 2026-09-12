const fs = require('fs');
const path = require('path');

// 支持通过 DATA_DIR 环境变量覆盖数据目录(便于测试隔离)
const DB_PATH = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(__dirname, '..', 'data');

if (!fs.existsSync(DB_PATH)) {
    fs.mkdirSync(DB_PATH, { recursive: true });
}

function getFilePath(name) {
    return path.join(DB_PATH, `${name}.json`);
}

function readData(name) {
    const filePath = getFilePath(name);
    if (!fs.existsSync(filePath)) {
        return [];
    }
    try {
        const data = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(data);
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        console.error(`读取 ${name}.json 失败:`, e.message);
        return [];
    }
}

/**
 * 原子化写入:先写入临时文件再重命名,防止写入过程中崩溃导致数据损坏
 */
function writeData(name, data) {
    const filePath = getFilePath(name);
    const tmpPath = filePath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
}

/**
 * 动态获取下一个 ID(基于当前数据最大值 +1)
 * 避免启动时缓存 ID 计数器导致的 ID 冲突问题
 */
function getNextId(name) {
    const data = readData(name);
    if (data.length === 0) return 1;
    return Math.max(...data.map(item => item.id || 0)) + 1;
}

function now() {
    return new Date().toISOString();
}

module.exports = {
    readData,
    writeData,
    getNextId,
    now
};

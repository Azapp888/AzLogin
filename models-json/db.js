const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data');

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
        return JSON.parse(data);
    } catch (e) {
        return [];
    }
}

function writeData(name, data) {
    const filePath = getFilePath(name);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

let idCounters = {
    users: 1,
    sessions: 1,
    user_logs: 1,
    email_verifications: 1
};

try {
    const users = readData('users');
    if (users.length > 0) {
        idCounters.users = Math.max(...users.map(u => u.id)) + 1;
    }
} catch (e) {}

module.exports = {
    readData,
    writeData,
    getNextId: (name) => idCounters[name]++,
    now: () => new Date().toISOString()
};

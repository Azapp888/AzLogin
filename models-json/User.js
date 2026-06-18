const { readData, writeData, getNextId, now } = require('./db');

class User {
    static findById(id) {
        const users = readData('users');
        return users.find(u => u.id === id) || null;
    }

    static findByAccount(account) {
        const users = readData('users');
        return users.find(u => u.account === account) || null;
    }

    static findByEmail(email) {
        const users = readData('users');
        return users.find(u => u.email === email) || null;
    }

    static create(data) {
        const users = readData('users');
        const user = {
            id: getNextId('users'),
            account: data.account,
            email: data.email || null,
            phone: data.phone || null,
            password_hash: data.passwordHash,
            nickname: data.nickname,
            avatar_url: data.avatarUrl || null,
            status: 1,
            created_at: now(),
            updated_at: now()
        };
        users.push(user);
        writeData('users', users);
        return user;
    }

    static update(id, data) {
        const users = readData('users');
        const index = users.findIndex(u => u.id === id);
        if (index === -1) return null;
        
        const user = { ...users[index] };
        if (data.nickname !== undefined) user.nickname = data.nickname;
        if (data.avatarUrl !== undefined) user.avatar_url = data.avatarUrl;
        if (data.email !== undefined) user.email = data.email;
        if (data.phone !== undefined) user.phone = data.phone;
        if (data.passwordHash !== undefined) user.password_hash = data.passwordHash;
        user.updated_at = now();
        
        users[index] = user;
        writeData('users', users);
        return user;
    }

    static exists(account) {
        const users = readData('users');
        return users.some(u => u.account === account);
    }
}

module.exports = User;

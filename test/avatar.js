/**
 * 头像上传测试
 * 运行: node test/avatar.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PORT = 8201;
const BASE = `http://localhost:${PORT}`;
const TEST_DATA_DIR = path.resolve(__dirname, 'test-data-avatar');

if (fs.existsSync(TEST_DATA_DIR)) {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

// 本测试自己创建的联传文件(只清理这些,绝不动整个生产目录)
const createdAvatarFiles = [];

let serverProc;
let passed = 0, failed = 0;
const cookies = {};

function assert(cond, msg) {
    if (cond) {
        console.log(`  ✓ ${msg}`);
        passed++;
    } else {
        console.error(`  ✗ ${msg}`);
        failed++;
    }
}

function request(method, urlPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const opts = {
            method,
            hostname: 'localhost',
            port: PORT,
            path: urlPath,
            headers: { ...headers }
        };
        const cookieStr = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
        if (cookieStr) opts.headers['cookie'] = cookieStr;

        const r = http.request(opts, res => {
            const setCookies = res.headers['set-cookie'] || [];
            for (const sc of setCookies) {
                const m = sc.match(/^([^=]+)=([^;]*)/);
                if (m) cookies[m[1]] = m[2];
            }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                const text = buf.toString('utf8');
                let data;
                try { data = JSON.parse(text); } catch { data = text; }
                resolve({ status: res.statusCode, data, headers: res.headers });
            });
        });
        r.on('error', reject);
        if (body) r.write(body);
        r.end();
    });
}

// 构造 multipart/form-data
function buildMultipart(fieldName, fileBuffer, filename, contentType) {
    const boundary = '----FormBoundary' + Math.random().toString(36).slice(2);
    const parts = [];

    const header = `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`;
    parts.push(Buffer.from(header, 'utf8'));
    parts.push(fileBuffer);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));

    return {
        buffer: Buffer.concat(parts),
        contentType: `multipart/form-data; boundary=${boundary}`
    };
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// 1x1 红色 PNG (base64)
const PNG_1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
);

(async () => {
    console.log('\n=== 头像上传测试 ===\n');

    // 启动服务器
    serverProc = spawn('node', ['server-json.js'], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, PORT: String(PORT), DATA_DIR: TEST_DATA_DIR, CORS_ORIGINS: '' },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    serverProc.stderr.on('data', d => process.stderr.write(d));

    for (let i = 0; i < 30; i++) {
        try {
            const r = await fetch(BASE + '/api/health');
            if (r.ok) break;
        } catch {}
        await sleep(200);
    }

    // 注册用户
    console.log('--- 步骤 1:注册用户 ---');
    let r = await request('GET', '/api/auth/captcha');
    const cap = r.data.data;
    const m = cap.question.match(/(\d+)\s*([+\-×])\s*(\d+)/);
    const a = parseInt(m[1]), b = parseInt(m[3]);
    const ans = m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b;

    r = await request('POST', '/api/auth/register', JSON.stringify({
        account: 'avatartest', password: 'Pass1234', nickname: 'AvatarTester',
        captchaId: cap.captchaId, captchaAnswer: String(ans)
    }), { 'Content-Type': 'application/json' });
    assert(r.status === 200 && r.data.success, '注册成功');

    r = await request('GET', '/api/auth/profile');
    const userId = r.data.data.user.id;
    assert(userId >= 1000000, `UID 从 1000000 开始 (实际: ${userId})`);
    assert(!r.data.data.user.avatarUrl, '初始无头像');

    // 上传头像
    console.log('\n--- 步骤 2:上传头像 ---');
    const multipart = buildMultipart('avatar', PNG_1x1, 'test.png', 'image/png');
    r = await request('POST', '/api/auth/avatar', multipart.buffer, {
        'Content-Type': multipart.contentType
    });
    assert(r.status === 200 && r.data.success, '头像上传成功');
    assert(r.data.data.avatarUrl && r.data.data.avatarUrl.startsWith('/uploads/avatars/'), '返回正确的头像路径');

    // 验证文件存在
    const avatarUrl = r.data.data.avatarUrl;
    const filePath = path.join(__dirname, '..', 'public', avatarUrl);
    createdAvatarFiles.push(filePath);
    assert(fs.existsSync(filePath), '头像文件已保存到磁盘');

    // 验证数据库已更新
    r = await request('GET', '/api/auth/profile');
    assert(r.data.data.user.avatarUrl === avatarUrl, '数据库已更新头像路径');

    // 再次上传(测试旧文件删除)
    console.log('\n--- 步骤 3:再次上传(旧文件应删除) ---');
    const multipart2 = buildMultipart('avatar', PNG_1x1, 'test2.png', 'image/png');
    r = await request('POST', '/api/auth/avatar', multipart2.buffer, {
        'Content-Type': multipart2.contentType
    });
    assert(r.status === 200 && r.data.success, '第二次上传成功');
    createdAvatarFiles.push(path.join(__dirname, '..', 'public', r.data.data.avatarUrl));
    const oldFileExists = fs.existsSync(filePath);
    assert(!oldFileExists, '旧头像文件已被删除');

    // 测试大文件拒绝
    console.log('\n--- 步骤 4:大文件被拒绝 ---');
    const bigBuf = Buffer.alloc(3 * 1024 * 1024, 0xFF);
    const multipart3 = buildMultipart('avatar', bigBuf, 'big.png', 'image/png');
    r = await request('POST', '/api/auth/avatar', multipart3.buffer, {
        'Content-Type': multipart3.contentType
    });
    assert(r.status === 400, '大文件被拒绝');
    assert(/2MB/.test(r.data.message), '错误信息提到大小限制');

    // 测试非图片拒绝
    console.log('\n--- 步骤 5:非图片文件被拒绝 ---');
    const multipart4 = buildMultipart('avatar', Buffer.from('not an image'), 'test.txt', 'text/plain');
    r = await request('POST', '/api/auth/avatar', multipart4.buffer, {
        'Content-Type': multipart4.contentType
    });
    assert(r.status === 400, '非图片文件被拒绝');
    assert(/格式/.test(r.data.message), '错误信息提到格式限制');

    // 测试未认证
    console.log('\n--- 步骤 6:未认证被拒绝 ---');
    Object.keys(cookies).forEach(k => delete cookies[k]);
    const multipart5 = buildMultipart('avatar', PNG_1x1, 'test.png', 'image/png');
    r = await request('POST', '/api/auth/avatar', multipart5.buffer, {
        'Content-Type': multipart5.contentType
    });
    assert(r.status === 401, '未认证时被拒绝');

    console.log(`\n========================================`);
    console.log(`头像上传测试结果: ${passed} 通过, ${failed} 失败`);
    console.log(`========================================\n`);

    // 只删本测试创建的上传文件,不再 rm -rf 生产 public/uploads/avatars
    for (const p of createdAvatarFiles) {
        try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* 忽略 */ }
    }
    console.log(`已清理本测试创建的头像文件 ${createdAvatarFiles.length} 个`);

    serverProc.kill();
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => {
    console.error('测试异常:', e);
    if (serverProc) serverProc.kill();
    process.exit(1);
});

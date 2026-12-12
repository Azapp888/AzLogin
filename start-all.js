/**
 * 一键启动脚本:npm start / npm run dev
 * 同时启动后端 API(server-json.js,端口 8001)与前端静态服务(server-frontend.js,端口 3001)
 * 按 Ctrl+C 同时停止两个进程。
 */
const { spawn } = require('child_process');
const path = require('path');

const root = __dirname;
const children = [];

function start(name, script) {
    const child = spawn(process.execPath, [script], {
        cwd: root,
        stdio: ['inherit', 'inherit', 'inherit'],
        env: { ...process.env }
    });
    child.on('exit', (code) => {
        console.log(`[${name}] 进程退出, code=${code}`);
    });
    children.push(child);
    return child;
}

// 先启动后端,再启动前端(前端代理需要后端就绪)
const backend = start('backend', 'server-json.js');
setTimeout(() => {
    start('frontend', 'server-frontend.js');
}, 800);

process.on('SIGINT', () => {
    console.log('\n正在停止所有服务...');
    children.forEach(c => c.kill('SIGTERM'));
    process.exit(0);
});

process.on('exit', () => {
    children.forEach(c => c.kill('SIGTERM'));
});

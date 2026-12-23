/**
 * SQL 后端的页面型入口(MySQL 与 SQLite 共用)。
 *
 * 两个入口除了模型集合、路由与数据库标签外完全一致:都提供 public 页面与
 * /uploads 硬化,都放开内联脚本与 onclick 的 CSP。server.js 与 server-sqlite.js
 * 只负责选择模型并调用本文件,避免两份实现互相漂移。
 */
const core = require('./app-core');
const { apiLimiter } = require('./security');

/**
 * @param {object} options
 *   routes        /api/auth 路由(已绑定该存储的模型)
 *   database      健康检查里展示的数据库名
 *   label         启动日志里的服务名
 */
function startSqlEntry({ routes, database, label }) {
    const app = core.express();
    const PORT = process.env.PORT || 3000;

    core.corsMiddleware(app);
    core.securityHeaders(app, 'page');
    core.bodyParsers(app);
    app.use('/api/', apiLimiter);
    core.staticPages(app);
    core.sendPage(app, '/', 'login.html');
    core.sendPage(app, '/login', 'login.html');
    app.use('/api/auth', routes);
    app.get('/api/health', (req, res) => res.json({ success: true, message: '服务正常运行', database }));

    core.errorHandlers(app);
    core.processGuards();
    core.listen(app, PORT, label);
    return app;
}

module.exports = { startSqlEntry };

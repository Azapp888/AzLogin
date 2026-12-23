// 生产主入口(JSON 文件存储):API + 授权页;public/ 静态页由 server-frontend.js 提供。
require('dotenv').config();
const core = require('./middleware/app-core');
const { apiLimiter } = require('./middleware/security');
const Session = require('./models-json/Session');
const EmailVerification = require('./models-json/EmailVerification');
const AuthorizationCode = require('./models-json/AuthorizationCode');
const TokenRevocation = require('./models-json/TokenRevocation');
const fs = require('fs');
const path = require('path');

const app = core.express();
const PORT = process.env.PORT || 8001;
const SERVICE_VERSION = require('./package.json').version;
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3001';

// 信任反向代理:仅当 TRUST_PROXY 显式为 'false' 才关闭,否则按 true/跳数,缺省 1。
// (只有前面确实有反代时才可信;直接暴露公网时应显式设为 false)
if (process.env.TRUST_PROXY !== 'false') {
    const raw = process.env.TRUST_PROXY;
    if (raw === undefined || raw === '' || raw === 'true') {
        app.set('trust proxy', 1);
    } else if (/^\d+$/.test(raw)) {
        app.set('trust proxy', Number(raw));
    } else {
        app.set('trust proxy', raw);
    }
}

core.securityHeaders(app, 'apiOnly');

const DEFAULT_CORS_ORIGINS = [
    FRONTEND_ORIGIN,
    process.env.SITE_AZMUSIC_DOMAIN || 'https://azmusic.azayu.top',
    'https://localhost'
].join(',');
core.corsMiddleware(app, (process.env.CORS_ORIGINS || DEFAULT_CORS_ORIGINS).split(',').map(s => s.trim()).filter(Boolean));

core.bodyParsers(app, '100kb');
app.use('/api/', apiLimiter);

app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
        console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms ${req.ip}`);
    });
    next();
});

app.use('/api/auth', require('./routes-json/auth'));
app.use('/api/oauth', require('./routes-json/oauth'));
app.use('/api/clients', require('./routes-json/clients'));
app.use('/api/admin', require('./routes-json/admin'));

app.get('/api', (req, res) => {
    res.json({ success: true, service: 'azapp-unified-auth', version: SERVICE_VERSION });
});

app.get('/api/openapi.yaml', (req, res) => {
    const specPath = path.join(__dirname, 'openapi.yaml');
    if (!fs.existsSync(specPath)) return res.status(404).json({ success: false, message: 'openapi.yaml 不存在' });
    res.type('application/yaml').send(fs.readFileSync(specPath, 'utf8'));
});

app.get('/api/health', (req, res) => {
    res.json({ success: true, message: '后端服务正常运行', database: 'JSON 文件存储', frontend: FRONTEND_ORIGIN });
});

app.get('/', (req, res) => res.redirect(FRONTEND_ORIGIN + '/login'));

core.errorHandlers(app);
core.processGuards(true);

setInterval(() => {
    try {
        Session.deleteExpired();
        EmailVerification.cleanupExpired();
        AuthorizationCode.cleanupExpired();
        TokenRevocation.cleanupExpired();
    } catch (e) {
        console.error('清理过期数据失败:', e.message);
    }
}, 60 * 60 * 1000).unref();

core.listen(app, PORT, '后端 API 服务');

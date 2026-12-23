/**
 * 前端静态服务器(默认端口 3001):提供 public 页面,并把 /api 代理到后端,
 * 这样浏览器看到的是同源请求,Cookie 不存在跨域问题。启动: node server-frontend.js
 */
require('dotenv').config();
const core = require('./middleware/app-core');

const app = core.express();
const PORT = process.env.FRONTEND_PORT || 3001;
const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8001';

// 自己前面若还有一层反代(nginx),需要信任它才能取到真实客户端 IP
app.set('trust proxy', 1);

// 页面含内联脚本/样式与 onclick 属性,CSP 暂时允许 'unsafe-inline'(外置脚本后可收紧)
core.securityHeaders(app, 'page');
core.staticPages(app);
core.sendPage(app, '/', 'index.html');
core.sendPage(app, '/login', 'login.html');
core.apiProxy(app, BACKEND_URL);

core.listen(app, PORT, '前端服务');

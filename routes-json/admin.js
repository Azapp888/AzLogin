const express = require('express');
const { body, query } = require('express-validator');
const User = require('../models-json/User');
const Session = require('../models-json/Session');
const UserLog = require('../models-json/UserLog');
const adminMiddleware = require('../middleware/admin-auth');
const { apiLimiter } = require('../middleware/security');
const { hashPassword } = require('../utils/crypto');
const { readData } = require('../models-json/db');
const { getClientInfo } = require('../utils/auth-common');
const { route, validRoute } = require('../middleware/respond');

const router = express.Router();
// 管理后台所有接口都需要管理员身份 + 速率限制
router.use(adminMiddleware, apiLimiter);

// 去掉敏感字段后的用户信息(管理视图)
const adminUserView = (user) => ({
    id: user.id, account: user.account, email: user.email, phone: user.phone, nickname: user.nickname,
    avatar_url: user.avatar_url, status: user.status, role: user.role || 'user',
    failed_login_count: user.failed_login_count || 0, locked_until: user.locked_until || null,
    created_at: user.created_at, updated_at: user.updated_at
});

// 日志动作中文描述(覆盖所有后端写入的 action)
const ACTION_LABELS = {
    register: '注册', register_email: '邮箱注册', login: '登录', login_email: '邮箱验证码登录',
    login_failed: '登录失败', login_blocked: '登录被拦截', login_no_password: '无密码登录',
    login_with_code_failed: '验证码登录失败', logout: '登出', send_code: '发送验证码',
    update_profile: '更新资料', update_avatar: '更新头像', update_password: '修改密码',
    change_password: '修改密码', change_password_failed: '修改密码失败',
    oauth_approved: 'OAuth 授权', oauth_denied: 'OAuth 拒绝', oauth_token_issued: '签发 Token',
    oauth_replay_attack: '授权码重放', oauth_token_revoke: '撤销 Token', oauth_revoke_app: '撤销应用授权',
    oauth_client_create: '创建应用', oauth_client_regenerate_secret: '重置密钥', oauth_client_revoke: '吊销应用',
    admin_update_status: '管理员改状态', admin_unlock_user: '管理员解锁', admin_reset_password: '管理员重置密码',
    admin_delete_user: '管理员删用户', admin_revoke_session: '管理员吊销会话', admin_revoke_user_sessions: '管理员吊销全部会话'
};

const label = (action) => ACTION_LABELS[action] || action;
const log = (data, req) => UserLog.create({ ...data, ...getClientInfo(req) });
const pageMeta = (page, pageSize) => ({ page: Number(page), pageSize: Number(pageSize) });
const targetUser = (req, res) => {
    const user = User.findById(Number(req.params.id));
    if (!user) res.status(404).json({ success: false, message: '用户不存在' });
    return user;
};

router.get('/stats', route('获取统计错误', (req, res) => {
    const nowTime = new Date();
    const todayStart = new Date(nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate());
    res.json({
        success: true,
        data: {
            totalUsers: User.list({ page: 1, pageSize: 1 }).total,
            totalSessions: Session.list({ page: 1, pageSize: 1 }).total,
            totalLogs: UserLog.list({ page: 1, pageSize: 1 }).total,
            todayRegisters: readData('users').filter(u => new Date(u.created_at) >= todayStart).length,
            actionCounts: UserLog.countByAction()
        }
    });
}));

router.get('/users', [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('status').optional().isIn(['0', '1'])
], validRoute('获取用户列表错误', (req, res) => {
    const { keyword, status, page = 1, pageSize = 20 } = req.query;
    const result = User.list({ keyword, status, page, pageSize });
    res.json({ success: true, data: { list: result.list.map(adminUserView), total: result.total, ...pageMeta(page, pageSize) } });
}));

router.get('/users/:id', [
    query('logLimit').optional().isInt({ min: 1, max: 100 }).toInt()
], validRoute('获取用户详情错误', (req, res) => {
    const user = User.findById(Number(req.params.id));
    if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
    const sessions = Session.findByUserId(user.id).map(s => ({
        id: s.id, device_info: s.device_info, ip_address: s.ip_address, site: s.site,
        created_at: s.created_at, expires_at: s.expires_at
    }));
    const logs = UserLog.findByUserId(user.id, req.query.logLimit || 20).map(l => ({
        id: l.id, action: l.action, action_label: label(l.action), ip_address: l.ip_address,
        site: l.site, details: l.details, created_at: l.created_at
    }));
    res.json({ success: true, data: { user: adminUserView(user), sessions, logs } });
}));

/** 封禁/解封:封禁必须立即断掉该用户现存会话 */
router.put('/users/:id/status', [
    body('status').isIn([0, 1]).withMessage('状态值只能为 0 或 1')
], validRoute('修改用户状态错误', (req, res) => {
    const user = targetUser(req, res);
    if (!user) return;
    if (user.id === req.userId && req.body.status !== 1) {
        return res.status(400).json({ success: false, message: '不能封禁自己的账号' });
    }
    const updated = User.updateStatus(user.id, req.body.status);
    if (Number(updated.status) !== 1) Session.deleteByUserId(user.id);
    log({ userId: req.userId, action: 'admin_update_status', details: { targetUserId: user.id, status: req.body.status } }, req);
    res.json({ success: true, message: req.body.status === 1 ? '用户已解封' : '用户已封禁', data: { user: adminUserView(updated) } });
}));

router.post('/users/:id/unlock', route('解除锁定错误', (req, res) => {
    const user = targetUser(req, res);
    if (!user) return;
    const updated = User.unlock(user.id);
    log({ userId: req.userId, action: 'admin_unlock_user', details: { targetUserId: user.id } }, req);
    res.json({ success: true, message: '账户锁定已解除', data: { user: adminUserView(updated) } });
}));

/** 重置用户密码:成功后吊销该用户全部会话 */
router.post('/users/:id/reset-password', [
    body('newPassword').isLength({ min: 8, max: 100 }).withMessage('新密码长度为8-100字符')
        .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('新密码必须包含字母和数字')
], validRoute('重置密码错误', async (req, res) => {
    const user = targetUser(req, res);
    if (!user) return;
    const updated = User.update(user.id, { passwordHash: await hashPassword(req.body.newPassword) });
    Session.deleteByUserId(user.id);
    log({ userId: req.userId, action: 'admin_reset_password', details: { targetUserId: user.id } }, req);
    res.json({ success: true, message: '密码已重置,该用户所有会话已失效', data: { user: adminUserView(updated) } });
}));

/** 删除用户(同时清除其所有会话) */
router.delete('/users/:id', route('删除用户错误', (req, res) => {
    const user = targetUser(req, res);
    if (!user) return;
    if (user.id === req.userId) return res.status(400).json({ success: false, message: '不能删除自己的账号' });
    Session.deleteByUserId(user.id);
    User.remove(user.id);
    log({ userId: req.userId, action: 'admin_delete_user', details: { targetUserId: user.id, account: user.account } }, req);
    res.json({ success: true, message: '用户已删除' });
}));

router.get('/sessions', [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt()
], validRoute('获取会话列表错误', (req, res) => {
    const { page = 1, pageSize = 20 } = req.query;
    const result = Session.list({ page, pageSize });
    const list = result.list.map(s => {
        const user = User.findById(s.user_id);
        return {
            id: s.id, user_id: s.user_id, account: user ? user.account : null, nickname: user ? user.nickname : null,
            device_info: s.device_info, ip_address: s.ip_address, site: s.site, created_at: s.created_at,
            expires_at: s.expires_at, revoked: s.revoked
        };
    });
    res.json({ success: true, data: { list, total: result.total, ...pageMeta(page, pageSize) } });
}));

router.post('/sessions/:id/revoke', route('吊销会话错误', (req, res) => {
    const session = Session.findById(Number(req.params.id));
    if (!session) return res.status(404).json({ success: false, message: '会话不存在' });
    Session.deleteById(session.id);
    log({ userId: req.userId, action: 'admin_revoke_session', details: { sessionId: session.id, targetUserId: session.user_id } }, req);
    res.json({ success: true, message: '会话已吊销' });
}));

router.post('/users/:id/revoke-sessions', route('吊销用户会话错误', (req, res) => {
    const user = targetUser(req, res);
    if (!user) return;
    Session.deleteByUserId(user.id);
    log({ userId: req.userId, action: 'admin_revoke_user_sessions', details: { targetUserId: user.id } }, req);
    res.json({ success: true, message: '该用户所有会话已吊销' });
}));

router.get('/logs', [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('userId').optional().isInt({ min: 1 }).toInt()
], validRoute('获取日志列表错误', (req, res) => {
    const { userId, action, page = 1, pageSize = 20 } = req.query;
    const result = UserLog.list({ userId, action, page, pageSize });
    const list = result.list.map(l => {
        const user = User.findById(l.user_id);
        return {
            id: l.id, user_id: l.user_id, account: user ? user.account : null, action: l.action,
            action_label: label(l.action), ip_address: l.ip_address, site: l.site,
            details: l.details, created_at: l.created_at
        };
    });
    res.json({ success: true, data: { list, total: result.total, ...pageMeta(page, pageSize) } });
}));

module.exports = router;
module.exports.ACTION_LABELS = ACTION_LABELS;

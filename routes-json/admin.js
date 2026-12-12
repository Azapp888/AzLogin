const express = require('express');
const { body, query, validationResult } = require('express-validator');
const User = require('../models-json/User');
const Session = require('../models-json/Session');
const UserLog = require('../models-json/UserLog');
const Client = require('../models-json/Client');
const adminMiddleware = require('../middleware/admin-auth');
const { apiLimiter } = require('../middleware/security');
const { hashPassword } = require('../utils/crypto');

const router = express.Router();

// 管理后台所有接口都需要管理员身份 + 速率限制
router.use(adminMiddleware, apiLimiter);

/** 去掉敏感字段后的用户信息(管理视图) */
function adminUserView(user) {
    return {
        id: user.id,
        account: user.account,
        email: user.email,
        phone: user.phone,
        nickname: user.nickname,
        avatar_url: user.avatar_url,
        status: user.status,
        role: user.role || 'user',
        failed_login_count: user.failed_login_count || 0,
        locked_until: user.locked_until || null,
        created_at: user.created_at,
        updated_at: user.updated_at
    };
}

/** 日志动作中文描述 */
const ACTION_LABELS = {
    register: '注册',
    register_email: '邮箱注册',
    login: '登录',
    login_email: '邮箱验证码登录',
    login_failed: '登录失败',
    login_blocked: '登录被拦截',
    login_with_code_failed: '验证码登录失败',
    logout: '登出',
    send_code: '发送验证码',
    profile_update: '更新资料',
    password_change: '修改密码',
    oauth_authorize: 'OAuth授权',
    oauth_client_create: '创建应用',
    oauth_client_regenerate_secret: '重置密钥',
    oauth_client_revoke: '吊销应用'
};

/**
 * 管理后台概览统计
 * GET /api/admin/stats
 */
router.get('/stats', (req, res) => {
    try {
        const users = User.list({ page: 1, pageSize: 1 });
        const sessions = Session.list({ page: 1, pageSize: 1 });
        const logs = UserLog.list({ page: 1, pageSize: 1 });
        const actionCounts = UserLog.countByAction();

        // 今日注册数
        const nowTime = new Date();
        const todayStart = new Date(nowTime.getFullYear(), nowTime.getMonth(), nowTime.getDate());
        const allUsers = require('../models-json/db').readData('users');
        const todayRegisters = allUsers.filter(u => new Date(u.created_at) >= todayStart).length;

        res.json({
            success: true,
            data: {
                totalUsers: users.total,
                totalSessions: sessions.total,
                totalLogs: logs.total,
                todayRegisters,
                actionCounts
            }
        });
    } catch (error) {
        console.error('获取统计错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 用户列表(支持关键词/状态/分页)
 * GET /api/admin/users?keyword=&status=&page=&pageSize=
 */
router.get('/users', [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('status').optional().isIn(['0', '1'])
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        const { keyword, status, page = 1, pageSize = 20 } = req.query;
        const result = User.list({ keyword, status, page, pageSize });
        res.json({
            success: true,
            data: {
                list: result.list.map(adminUserView),
                total: result.total,
                page: Number(page),
                pageSize: Number(pageSize)
            }
        });
    } catch (error) {
        console.error('获取用户列表错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 用户详情(含会话与近期日志)
 * GET /api/admin/users/:id
 */
router.get('/users/:id', [
    query('logLimit').optional().isInt({ min: 1, max: 100 }).toInt()
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        const { id } = req.params;
        const user = User.findById(Number(id));
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        const sessions = Session.findByUserId(user.id).map(s => ({
            id: s.id,
            device_info: s.device_info,
            ip_address: s.ip_address,
            site: s.site,
            created_at: s.created_at,
            expires_at: s.expires_at
        }));
        const logLimit = req.query.logLimit || 20;
        const logs = UserLog.findByUserId(user.id, logLimit).map(l => ({
            id: l.id,
            action: l.action,
            action_label: ACTION_LABELS[l.action] || l.action,
            ip_address: l.ip_address,
            site: l.site,
            details: l.details,
            created_at: l.created_at
        }));
        res.json({
            success: true,
            data: { user: adminUserView(user), sessions, logs }
        });
    } catch (error) {
        console.error('获取用户详情错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 修改用户状态(封禁/解封)
 * PUT /api/admin/users/:id/status  body: { status: 0|1 }
 */
router.put('/users/:id/status', [
    body('status').isIn([0, 1]).withMessage('状态值只能为 0 或 1')
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        const { id } = req.params;
        const user = User.findById(Number(id));
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        if (user.id === req.userId && req.body.status !== 1) {
            return res.status(400).json({ success: false, message: '不能封禁自己的账号' });
        }
        const updated = User.updateStatus(user.id, req.body.status);
        // 封禁必须立即生效:直接删掉该用户现存会话,不让它带着旧会话继续访问
        if (Number(updated.status) !== 1) {
            Session.deleteByUserId(user.id);
        }
        UserLog.create({
            userId: req.userId,
            action: 'admin_update_status',
            site: req.headers['x-site'] || 'admin',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { targetUserId: user.id, status: req.body.status }
        });
        res.json({
            success: true,
            message: req.body.status === 1 ? '用户已解封' : '用户已封禁',
            data: { user: adminUserView(updated) }
        });
    } catch (error) {
        console.error('修改用户状态错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 解除用户锁定(清空失败计数)
 * POST /api/admin/users/:id/unlock
 */
router.post('/users/:id/unlock', (req, res) => {
    try {
        const { id } = req.params;
        const user = User.findById(Number(id));
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        const updated = User.unlock(user.id);
        UserLog.create({
            userId: req.userId,
            action: 'admin_unlock_user',
            site: req.headers['x-site'] || 'admin',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { targetUserId: user.id }
        });
        res.json({
            success: true,
            message: '账户锁定已解除',
            data: { user: adminUserView(updated) }
        });
    } catch (error) {
        console.error('解除锁定错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 管理员重置用户密码
 * POST /api/admin/users/:id/reset-password  body: { newPassword }
 */
router.post('/users/:id/reset-password', [
    body('newPassword').isLength({ min: 8, max: 100 }).withMessage('新密码长度为8-100字符')
        .matches(/^(?=.*[a-zA-Z])(?=.*[0-9]).+$/).withMessage('新密码必须包含字母和数字')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        const { id } = req.params;
        const user = User.findById(Number(id));
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        const passwordHash = await hashPassword(req.body.newPassword);
        const updated = User.update(user.id, { passwordHash });
        // 重置密码后吊销该用户所有会话,强制重新登录
        Session.deleteByUserId(user.id);
        UserLog.create({
            userId: req.userId,
            action: 'admin_reset_password',
            site: req.headers['x-site'] || 'admin',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { targetUserId: user.id }
        });
        res.json({
            success: true,
            message: '密码已重置,该用户所有会话已失效',
            data: { user: adminUserView(updated) }
        });
    } catch (error) {
        console.error('重置密码错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 删除用户(同时清除其所有会话)
 * DELETE /api/admin/users/:id
 */
router.delete('/users/:id', (req, res) => {
    try {
        const { id } = req.params;
        const user = User.findById(Number(id));
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        if (user.id === req.userId) {
            return res.status(400).json({ success: false, message: '不能删除自己的账号' });
        }
        Session.deleteByUserId(user.id);
        User.remove(user.id);
        UserLog.create({
            userId: req.userId,
            action: 'admin_delete_user',
            site: req.headers['x-site'] || 'admin',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { targetUserId: user.id, account: user.account }
        });
        res.json({ success: true, message: '用户已删除' });
    } catch (error) {
        console.error('删除用户错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 会话列表(全部用户,分页)
 * GET /api/admin/sessions?page=&pageSize=
 */
router.get('/sessions', [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt()
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        const { page = 1, pageSize = 20 } = req.query;
        const result = Session.list({ page, pageSize });
        const users = require('../models-json/db').readData('users');
        const list = result.list.map(s => {
            const user = users.find(u => u.id === s.user_id);
            return {
                id: s.id,
                user_id: s.user_id,
                account: user ? user.account : null,
                nickname: user ? user.nickname : null,
                device_info: s.device_info,
                ip_address: s.ip_address,
                site: s.site,
                created_at: s.created_at,
                expires_at: s.expires_at,
                revoked: s.revoked
            };
        });
        res.json({
            success: true,
            data: { list, total: result.total, page: Number(page), pageSize: Number(pageSize) }
        });
    } catch (error) {
        console.error('获取会话列表错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 吊销指定会话
 * POST /api/admin/sessions/:id/revoke
 */
router.post('/sessions/:id/revoke', (req, res) => {
    try {
        const { id } = req.params;
        const session = Session.findById(Number(id));
        if (!session) {
            return res.status(404).json({ success: false, message: '会话不存在' });
        }
        Session.deleteById(session.id);
        UserLog.create({
            userId: req.userId,
            action: 'admin_revoke_session',
            site: req.headers['x-site'] || 'admin',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { sessionId: session.id, targetUserId: session.user_id }
        });
        res.json({ success: true, message: '会话已吊销' });
    } catch (error) {
        console.error('吊销会话错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 吊销某用户全部会话
 * POST /api/admin/users/:id/revoke-sessions
 */
router.post('/users/:id/revoke-sessions', (req, res) => {
    try {
        const { id } = req.params;
        const user = User.findById(Number(id));
        if (!user) {
            return res.status(404).json({ success: false, message: '用户不存在' });
        }
        Session.deleteByUserId(user.id);
        UserLog.create({
            userId: req.userId,
            action: 'admin_revoke_user_sessions',
            site: req.headers['x-site'] || 'admin',
            ipAddress: req.ip || req.connection.remoteAddress,
            userAgent: req.get('user-agent'),
            details: { targetUserId: user.id }
        });
        res.json({ success: true, message: '该用户所有会话已吊销' });
    } catch (error) {
        console.error('吊销用户会话错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

/**
 * 日志列表(支持按用户/动作筛选,分页)
 * GET /api/admin/logs?userId=&action=&page=&pageSize=
 */
router.get('/logs', [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('userId').optional().isInt({ min: 1 }).toInt()
], (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ success: false, message: errors.array()[0].msg });
        }
        const { userId, action, page = 1, pageSize = 20 } = req.query;
        const result = UserLog.list({ userId, action, page, pageSize });
        const users = require('../models-json/db').readData('users');
        const list = result.list.map(l => {
            const user = users.find(u => u.id === l.user_id);
            return {
                id: l.id,
                user_id: l.user_id,
                account: user ? user.account : null,
                action: l.action,
                action_label: ACTION_LABELS[l.action] || l.action,
                ip_address: l.ip_address,
                site: l.site,
                details: l.details,
                created_at: l.created_at
            };
        });
        res.json({
            success: true,
            data: { list, total: result.total, page: Number(page), pageSize: Number(pageSize) }
        });
    } catch (error) {
        console.error('获取日志列表错误:', error);
        res.status(500).json({ success: false, message: '服务器错误' });
    }
});

module.exports = router;

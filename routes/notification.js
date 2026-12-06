const express = require('express');
const router = express.Router();
const {
    getAllNotifications,
    getUnreadNotificationCount,
    addNotification,
    markNotificationRead,
    markAllNotificationsRead,
    deleteNotification,
    deleteAllNotifications
} = require('../utils/db');
const notifyBus = require('../utils/notify');

// 获取所有通知
router.get('/', (req, res) => {
    try {
        const list = getAllNotifications.all();
        const unreadCount = getUnreadNotificationCount.get();
        res.json({
            code: 0,
            data: {
                list,
                unreadCount: unreadCount?.count || 0
            }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取未读数量
router.get('/unread-count', (req, res) => {
    try {
        const result = getUnreadNotificationCount.get();
        res.json({ code: 0, data: result?.count || 0 });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 标记已读
router.post('/read/:id', (req, res) => {
    try {
        markNotificationRead.run(req.params.id);
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 全部标记已读
router.post('/read-all', (req, res) => {
    try {
        markAllNotificationsRead.run();
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// round85：一键清空全部站内信（★ 必须注册在 DELETE /:id 之前，否则 'all' 被当成 id）
router.delete('/all', (req, res) => {
    try {
        const info = deleteAllNotifications.run();
        res.json({ code: 0, msg: 'ok', data: { deleted: info.changes || 0 } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 删除通知
router.delete('/:id', (req, res) => {
    try {
        deleteNotification.run(req.params.id);
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 手动添加通知（测试用）
router.post('/add', (req, res) => {
    try {
        const { type, title, content, url, cover, extra } = req.body;
        addNotification.run(type || 'info', title, content || '', url || '', cover || '', extra ? JSON.stringify(extra) : '', Date.now());
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// —— round34 批次B：即时 toast 通道（不落库的短时通知在这里被前端轮询拉走） ——
router.get('/live', (req, res) => {
    try {
        res.json({ code: 0, data: notifyBus.pollLive(req.query.since) });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// —— round34 批次B：通知偏好读取/保存 ——
router.get('/prefs', (req, res) => {
    res.json({ code: 0, data: notifyBus.getPrefs() });
});

router.post('/prefs', (req, res) => {
    try {
        const saved = notifyBus.setPrefs(req.body || {});
        res.json({ code: 0, data: saved });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

/* ==================================================================
   通知分组视图（库务面板「通知」tab）
   ------------------------------------------------------------------
   问题：2805 条未读全是「发现新作」流水，列表只取最近 100 条，用户看到
   「99+」点进去却是一屏同质内容或干脆空白（面板里 .notification-panel
   默认 display:none，没人加 .show → 永远空）。

   这里的接口把通知按 type 归组，让用户按「类别」处理而不是按条处理：
     GET /api/notification/groups          各类型的未读/总数 + 最新一条
     GET /api/notification/list?type=&unread=&limit=&offset=   按类型分页取
   type 用白名单常量过滤，不拼 SQL。
   ================================================================== */
const TYPE_LABEL = {
    newItem: '发现新作',
    new_release: '新作监视',
    scanDone: '扫描完成',
    scrapeFailed: '刮削失败',
    posterMissing: '海报缺失',
    dbHeal: '数据库自愈',
    update: '应用更新',
    operation: '操作反馈',
    animeUpdate: '追番更新',
    account: '账号提醒'      // v6.9.26：登录态失效提醒（点进去可回设置重新登录）
};

router.get('/groups', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const rows = db.prepare(
            'SELECT type, COUNT(*) AS total, SUM(CASE WHEN read = 0 THEN 1 ELSE 0 END) AS unread,'
            + ' MAX(createdAt) AS latestAt'
            + ' FROM notifications GROUP BY type ORDER BY unread DESC, latestAt DESC'
        ).all();
        const groups = rows.map((r) => ({
            type: r.type,
            label: TYPE_LABEL[r.type] || r.type,
            total: Number(r.total) || 0,
            unread: Number(r.unread) || 0,
            latestAt: Number(r.latestAt) || 0
        }));
        const unreadTotal = groups.reduce((a, g) => a + g.unread, 0);
        res.json({ code: 0, data: { groups, unreadTotal, total: groups.reduce((a, g) => a + g.total, 0) } });
    } catch (e) {
        res.json({ code: -1, msg: e.message, data: { groups: [], unreadTotal: 0, total: 0 } });
    }
});

router.get('/list', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const type = String(req.query.type || '').trim();
        const onlyUnread = req.query.unread === '1';
        const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
        const offset = Math.max(0, Number(req.query.offset) || 0);
        // type 走白名单：只允许表里真实存在的类型，防注入
        const allowed = Object.keys(TYPE_LABEL);
        const useType = type && allowed.includes(type) ? type : '';
        const conds = [];
        const args = [];
        if (useType) { conds.push('type = ?'); args.push(useType); }
        if (onlyUnread) conds.push('read = 0');
        const where = conds.length ? ' WHERE ' + conds.join(' AND ') : '';
        const list = db.prepare(
            'SELECT id, type, title, content, url, read, createdAt, cover'
            + ' FROM notifications' + where
            + ' ORDER BY createdAt DESC LIMIT ? OFFSET ?'
        ).all(...args, limit, offset);
        const cnt = db.prepare('SELECT COUNT(*) AS n FROM notifications' + where).get(...args);
        res.json({
            code: 0,
            data: { list, total: Number(cnt && cnt.n) || 0, limit, offset, type: useType, unreadOnly: onlyUnread }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message, data: { list: [], total: 0 } });
    }
});

/** 按类型批量已读（比「全部已读」更可控：只清掉用户当前在看的那一类） */
router.post('/read-type', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const type = String((req.body && req.body.type) || '').trim();
        const allowed = Object.keys(TYPE_LABEL);
        if (!type || !allowed.includes(type)) return res.json({ code: -1, msg: '未知通知类型' });
        const r = db.prepare('UPDATE notifications SET read = 1 WHERE read = 0 AND type = ?').run(type);
        res.json({ code: 0, data: { type, marked: r.changes } });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

/** 按类型批量删除 */
router.delete('/type/:type', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const type = String(req.params.type || '').trim();
        const allowed = Object.keys(TYPE_LABEL);
        if (!type || !allowed.includes(type)) return res.json({ code: -1, msg: '未知通知类型' });
        const r = db.prepare('DELETE FROM notifications WHERE type = ?').run(type);
        res.json({ code: 0, data: { type, deleted: r.changes } });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

module.exports = router;

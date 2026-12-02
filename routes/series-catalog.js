/**
 * routes/series-catalog.js —— 追剧 / 追漫剧 / 追番的在线库存浏览
 *   GET  /api/series/catalog?view=&area=&year=&type=&page=
 *   GET  /api/series/catalog/filters?view=
 *   GET  /api/series/catalog/status?view=      库存索引进度
 *   POST /api/series/catalog/index             后台开始/续跑库存索引
 *   GET  /api/series/catalog/search?view=&q=   本地缓存搜索（离线兜底）
 *
 * 网络出口全部在 utils/series-catalog.js（含 http(s) + 公网地址校验），
 * 本文件只做参数收敛与响应封装。
 */
const express = require('express');
const router = express.Router();
const catalog = require('../utils/series-catalog');

const VIEWS = ['drama', 'comicdrama', 'cartoon'];

function viewOf(raw) {
    const v = String(raw || '');
    return VIEWS.includes(v) ? v : 'drama';
}

router.get('/catalog/filters', (req, res) => {
    try {
        res.json({ code: 0, data: catalog.filters(viewOf(req.query.view)) });
    } catch (e) { res.json({ code: -1, msg: e.message, data: null }); }
});

router.get('/catalog/status', (req, res) => {
    try {
        res.json({ code: 0, data: catalog.syncStatus(viewOf(req.query.view)) });
    } catch (e) { res.json({ code: -1, msg: e.message, data: null }); }
});

router.post('/catalog/index', (req, res) => {
    try {
        const v = viewOf(req.body && req.body.view);
        /* 索引只对 MacCMS 有目录能力；追番走 TMDB 实时筛选，不需要本地全量扫 */
        if (v === 'cartoon') return res.json({ code: 0, data: { skipped: true, reason: '追番库存按筛选实时查询，无需索引' } });
        catalog.indexView(v);
        res.json({ code: 0, data: catalog.syncStatus(v) });
    } catch (e) { res.json({ code: -1, msg: e.message, data: null }); }
});

router.get('/catalog', async (req, res) => {
    try {
        const view = viewOf(req.query.view);
        const data = await catalog.browse(view, {
            area: String(req.query.area || '').trim() === '全部' ? '' : String(req.query.area || '').trim(),
            year: String(req.query.year || '').trim() === '全部' ? '' : String(req.query.year || '').trim(),
            type: String(req.query.type || '').trim() || '全部',
            page: req.query.page,
            limit: req.query.limit,
        });
        res.json({ code: 0, data });
    } catch (e) {
        res.json({ code: -1, msg: e.message || '库存加载失败', data: { items: [], sources: [], hasMore: false } });
    }
});

router.get('/catalog/search', (req, res) => {
    try {
        const view = viewOf(req.query.view);
        const q = String(req.query.q || '').trim();
        if (!q) return res.json({ code: 0, data: { items: [], total: 0, hasMore: false } });
        res.json({ code: 0, data: catalog.browseLocal(view, {
            q,
            area: String(req.query.area || '').trim(),
            year: String(req.query.year || '').trim(),
            type: String(req.query.type || '').trim(),
            page: req.query.page,
            limit: req.query.limit,
        }) });
    } catch (e) { res.json({ code: -1, msg: e.message, data: { items: [] } }); }
});

module.exports = router;

// ================================================================
// routes/series-search.js —— 追番页「在线番剧库」搜索（v6.9.2）
//   GET /api/series/search-online?kw=&limit=
//
// 为什么独立成 router：
//   1) 搜索是输入即搜，缓存与并发合流都封在自己的模块里，不和追番主路由混在一起；
//   2) 网络出口只在 utils/bangumi-search.js（含协议/主机/私网白名单），
//      本文件不发请求、不拼 URL，只做「登记关键词 → 落库 → 返回」。
// ================================================================
const express = require('express');
const router = express.Router();
const sdb = require('../utils/series-db');
const bangumiSearch = require('../utils/bangumi-search');

/** 把 Bangumi subject 落成 series（provider=bangumi，幂等），并带上追番状态 */
function toSeriesRows(list) {
    const out = [];
    for (const it of (Array.isArray(list) ? list : [])) {
        const title = String(it.name_cn || it.name || '').trim();
        if (!title) continue;
        const cover = (it.images && (it.images.large || it.images.common || it.images.medium)) || '';
        // 先按 Bangumi id 查，再按标题查重（放送表导入的 provider 不是 bangumi）
        let row = sdb.getSeriesByProvider('bangumi', String(it.id))
            || sdb.findSeriesByTitle(title, String(it.name || ''));
        if (!row) {
            row = sdb.upsertSeries({
                title,
                originalTitle: String(it.name || ''),
                provider: 'bangumi',
                providerId: String(it.id),
                type: 'cartoon',
                overview: String(it.summary || ''),
                posterPath: cover,
                airDate: String(it.date || ''),
                status: 'ongoing',
                episodeCount: Number(it.eps || 0)
            });
        }
        if (!row) continue;
        out.push({
            seriesId: row.id,
            bangumiId: it.id,
            title,
            originalTitle: String(it.name || ''),
            cover,
            airDate: String(it.date || ''),
            score: Number(it.rating && it.rating.score) || 0,
            episodeCount: Number(it.eps || 0),
            summary: String(it.summary || '').slice(0, 140),
            followStatus: sdb.getFollowStatus(row.id)
        });
    }
    return out;
}

router.get('/search-online', async (req, res) => {
    try {
        // 只登记关键词，拿到服务端生成的 job id；网络层只认 id，不接触 req.*
        const jobId = bangumiSearch.prepare(req.query.kw || req.query.q || '');
        if (!jobId) return res.json({ code: 0, data: [] });
        const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 12));
        const list = await bangumiSearch.run(jobId, limit);
        res.json({ code: 0, data: toSeriesRows(list) });
    } catch (e) {
        res.json({ code: -1, msg: '番剧库搜索不可用：' + e.message });
    }
});

module.exports = router;

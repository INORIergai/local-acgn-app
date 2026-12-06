// ================================================================
// routes/series-search.js —— 追番页「在线番剧库」搜索（v6.9.2，6.9.24 加次元城源）
//   GET /api/series/search-online?kw=&limit=
//
// 数据源优先级（2026-12-06 调整）：
//   ① 次元城（cycani.org）—— 追番主源，中文标题最全；实测「和没有信徒的女神大人」
//      这类当季新番只有它能搜到。失败/无结果才往下走。
//   ② Bangumi —— 老源，本机 bgm.tv 常超时、当季新番收录不全，作为兜底。
//
// 为什么独立成 router：
//   1) 搜索是输入即搜，缓存与并发合流都封在自己的模块里，不和追番主路由混在一起；
//   2) 网络出口只在 utils/cycanime-search.js 与 utils/bangumi-search.js
//      （端点写死 / 含 SSRF 白名单），本文件不发请求、不拼 URL，只做「落库 → 返回」。
// ================================================================
const express = require('express');
const router = express.Router();
const sdb = require('../utils/series-db');
const bangumiSearch = require('../utils/bangumi-search');
const cycanimeSearch = require('../utils/cycanime-search');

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
            source: 'bangumi',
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

/**
 * 把次元城搜到的条目落成 series（provider=cycanime，幂等），并带上追番状态。
 * providerId 用次元城的 video_id —— 周表导入（from-calendar）也是这个 id，
 * 所以同一部番在「搜到」与「周表导入」两条路径上会收敛到同一行。
 */
function cycToSeriesRows(list) {
    const out = [];
    for (const it of (Array.isArray(list) ? list : [])) {
        const title = String(it.title || '').trim();
        if (!title || !it.cycId) continue;
        let row = sdb.getSeriesByProvider('cycanime', String(it.cycId))
            || sdb.findSeriesByTitle(title, '');
        if (!row) {
            row = sdb.upsertSeries({
                title,
                originalTitle: '',
                provider: 'cycanime',
                providerId: String(it.cycId),
                type: 'cartoon',
                overview: '',
                posterPath: String(it.cover || ''),
                airDate: it.year ? (String(it.year) + '-01-01') : '',
                status: 'ongoing',
                episodeCount: Number(it.totalEps) || 0
            });
        }
        if (!row) continue;
        out.push({
            seriesId: row.id,
            source: 'cycanime',
            cycId: it.cycId,
            title,
            originalTitle: '',
            cover: String(it.cover || ''),
            airDate: it.year ? (String(it.year) + '-01-01') : '',
            score: Number(it.score) || 0,
            episodeCount: Number(it.totalEps) || 0,
            // 次元城的 remarks 带「集号|周X HH:mm后」，对用户有信息量，当 summary 展示
            summary: [it.area, it.year, it.remarks].filter(Boolean).join(' · '),
            followStatus: sdb.getFollowStatus(row.id)
        });
    }
    return out;
}

router.get('/search-online', async (req, res) => {
    const kw = String(req.query.kw || req.query.q || '').trim();
    const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 12));
    if (!kw) return res.json({ code: 0, data: [], source: '' });

    let cycError = '';
    // ① 次元城优先：追番主源，中文标题最全
    try {
        const cycList = await cycanimeSearch.search(kw, { limit });
        if (cycList.length) {
            return res.json({ code: 0, data: cycToSeriesRows(cycList), source: 'cycanime' });
        }
    } catch (e) {
        cycError = e.message || '次元城搜索失败';
    }

    // ② Bangumi 兜底（本机常超时，所以放第二）
    try {
        // 只登记关键词，拿到服务端生成的 job id；网络层只认 id，不接触 req.*
        const jobId = bangumiSearch.prepare(kw);
        if (!jobId) return res.json({ code: 0, data: [], source: '' });
        const list = await bangumiSearch.run(jobId, limit);
        return res.json({ code: 0, data: toSeriesRows(list), source: 'bangumi' });
    } catch (e) {
        // 两个源都失败才报错；只错次元城时给出更具体的原因方便排查
        const both = cycError ? ('次元城：' + cycError + '；Bangumi：' + e.message) : ('番剧库搜索不可用：' + e.message);
        res.json({ code: -1, msg: both });
    }
});

module.exports = router;

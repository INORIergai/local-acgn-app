/**
 * routes/online.js —— 手机端「在线优先」聚合门面
 * ------------------------------------------------------------------
 *   GET  /api/online/continue   跨媒体继续观看：追番/追剧/追漫剧 + 漫画/小说 + 番剧解析 + 在线阅读
 *   GET  /api/online/search?q=&media=  跨媒体聚合搜索：anime / drama / manga / novel
 *   GET  /api/online/suggest?q=  搜索联想（本地索引 top-k + 搜索历史）
 *   GET  /api/online/hot        热搜词（搜索历史频次 + 近期观看标题）
 *
 * 只做读库聚合与转发既有搜索链路，不发新网络请求到未授权目标。
 */
'use strict';

const express = require('express');
const router = express.Router();
const sdb = require('../utils/series-db');
const { db, getSearchHistory } = require('../utils/db');
const onlineHistory = require('../utils/online-history');
const readingStore = require('../utils/reading-store');
const { normalizeText, queryTokens } = require('../utils/fuzzy-search');

const CONTINUE_LIMIT = 20;
const SUGGEST_LIMIT = 10;

function cleanQuery(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

router.get('/continue', (req, res) => {
    try {
        // 1) 系列（动画/剧集/漫剧）最近观看：getRecentEpisodes('') 不过滤 type = 全部
        const series = sdb.getRecentEpisodes(CONTINUE_LIMIT, '').map((it) => ({
            ...it,
            key: 'series:' + it.seriesId,
            media: 'series'
        }));

        // 2) 漫画/小说最近在读：media_progress 有进度或 still reading
        const books = db.prepare(
            `SELECT m.id, m.title, m.posterPath, m.type, p.percent, p.state, p.updatedAt
             FROM media_progress p
             JOIN movies m ON m.id = p.movieId
             WHERE m.type IN ('comic', 'novel')
               AND (p.state = 'reading' OR p.percent > 0)
             ORDER BY p.updatedAt DESC
             LIMIT ?`
        ).all(CONTINUE_LIMIT).map((b) => ({
            id: b.id, title: b.title, posterPath: b.posterPath, type: b.type,
            percent: b.percent, state: b.state, updatedAt: b.updatedAt,
            key: 'book:' + b.id + ':' + b.type,
            media: 'book'
        }));

        // 3) 番剧解析/私密流在线观看历史（online_history）
        const online = onlineHistory.list(CONTINUE_LIMIT).map((it) => ({
            ...it,
            percent: it.duration > 0 ? Math.min(100, Math.round(it.position / it.duration * 100)) : 0,
            key: 'online:' + it.sourceId + '|' + it.url,
            media: 'online'
        }));

        // 4) 在线阅读进度（reading_positions）
        const reading = readingStore.listPositions(CONTINUE_LIMIT).map((p) => ({
            adapter: p.adapter, bookUrl: p.bookUrl, title: p.bookName, cover: p.cover,
            kind: p.kind, chapterIndex: p.chapterIndex, chapterName: p.chapterName,
            fraction: p.fraction, totalChapters: p.totalChapters, updatedAt: p.updatedAt,
            percent: Math.round(p.fraction * 100),
            key: 'reading:' + p.adapter + '|' + p.bookUrl,
            media: 'reading'
        }));

        // 5) 跨媒体合流：key 带命名空间前缀互不碰撞
        const all = [...series, ...books, ...online, ...reading];

        /* D4.3 回访预测排序（Netflix Continue Watching ranker 思路）：
           纯时间倒序会被「看一半弃坑的」污染前排，所以叠加三个信号——
             · 未完成（+2）：position/duration 或 fraction 明显没到头
             · 有下一集（+1.5）：还能继续看才有回访价值
             · 近期活跃衰减：越近分越高，7 天前的内容几乎不再前置
           默认仍按时间倒序；加 ?rank=1 才启用预测排序（避免改动既有移动端行为）。 */
        const useRank = req.query.rank === '1';
        const now = Date.now();
        const rankResume = (it) => {
            const ageDays = Math.max(0, (now - (it.updatedAt || 0)) / 86400000);
            const recency = Math.max(0, 6 - ageDays);          // 0~6 分，当天最高
            let score = recency;
            const pct = Number(it.percent) || 0;
            if (pct > 0 && pct < 95) score += 2;               // 未完成
            if (it.hasNext) score += 1.5;                      // 有下一集
            return score;
        };

        // hasNext 判定：各类账本字段不同，分别判断
        for (const it of all) {
            if (it.media === 'online') {
                it.hasNext = Array.isArray(it.episodes) && it.index < it.episodes.length - 1;
            } else if (it.media === 'reading') {
                it.hasNext = it.totalChapters > 0 && it.chapterIndex < it.totalChapters - 1;
            } else if (it.media === 'series') {
                // series 账本不带总集数，用 episodeNo>0 近似「不是最后一集」的弱信号
                it.hasNext = Number(it.episodeNo) > 0;
            } else {
                it.hasNext = pctLessThan(it.percent);
            }
        }

        const merged = (useRank
            ? all.slice().sort((a, b) => rankResume(b) - rankResume(a))
            : all.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        ).slice(0, CONTINUE_LIMIT);

        res.json({ code: 0, data: { series, books, online, reading, merged, ranked: useRank } });
    } catch (e) {
        res.json({
            code: -1, msg: e.message,
            data: { series: [], books: [], online: [], reading: [], merged: [], ranked: false }
        });
    }
});

/** 本地书：进度没到头就算「还能继续」 */
function pctLessThan(p) {
    const n = Number(p) || 0;
    return n > 0 && n < 95;
}

router.get('/search', async (req, res) => {
    const q = cleanQuery(req.query.q);
    const media = ['anime', 'drama', 'manga', 'novel'].includes(String(req.query.media || ''))
        ? String(req.query.media) : 'anime';
    if (!q) return res.json({ code: -1, msg: '缺少搜索关键词', data: { media, items: [] } });

    try {
        if (media === 'drama') {
            const d = await require('../utils/drama-calendar').search(q);
            const items = (d.items || []).map((it) => ({
                title: it.title, cover: it.cover || '', url: '',
                sourceId: 'tmdb', sourceName: 'TMDB', providerId: it.providerId || '', kind: 'drama',
                year: it.year || '', overview: it.overview || '',
            }));
            return res.json({ code: 0, data: { media, items } });
        }

        if (media === 'manga' || media === 'novel') {
            const reading = require('../utils/media-sources/reading');
            const kind = media === 'novel' ? 'novel' : 'manga';
            const groups = await reading.searchAll(q, { kind });
            const items = [];
            for (const g of groups || []) {
                if (!g.ok) continue;
                for (const it of (g.items || [])) {
                    items.push({
                        title: it.name || it.title || '', cover: it.cover || it.pic || '',
                        url: it.url || it.href || '', sourceId: g.adapter || '', sourceName: g.name || '',
                        providerId: '', kind: g.kind || kind,
                    });
                }
            }
            return res.json({ code: 0, data: { media, items } });
        }

        // anime：复用现成多源搜索，返回「每个源的匹配条目」拍平
        const online = require('../utils/series-online');
        const found = await online.searchAllWeb(q, { media: 'anime', timeout: 12000 });
        const items = [];
        for (const h of (found.hits || [])) {
            for (const it of (h.items || [])) {
                items.push({
                    title: it.name || it.title || '', cover: it.cover || '',
                    url: it.url || '', sourceId: h.sourceId || '', sourceName: h.sourceName || '',
                    providerId: '', kind: 'anime',
                });
            }
        }
        return res.json({ code: 0, data: { media, items } });
    } catch (e) {
        return res.json({ code: -1, msg: e.message, data: { media, items: [] } });
    }
});

/* ==================================================================
   D4.1 搜索联想 + 热搜
   ------------------------------------------------------------------
   suggest：本地索引（series.title + movies.title）按相关度 top-k，
            混合搜索历史（最近搜过的词优先）。空 q → 直接给历史。
   hot：    搜索历史按频次聚合 + 近期观看标题，作为「大家都在搜」。
   全部读本地库，不发任何外部请求。
   ================================================================== */

/** 相关度打分：完全匹配 > 前缀 > 包含 > token 全命中 */
function scoreTitle(title, qNorm, qTokens) {
    const t = normalizeText(title);
    if (!t) return 0;
    if (t === qNorm) return 100;
    if (t.startsWith(qNorm)) return 80;
    if (t.includes(qNorm)) return 60;
    if (qTokens.length && qTokens.every((tk) => t.includes(tk))) return 40;
    return 0;
}

router.get('/suggest', (req, res) => {
    try {
        const q = cleanQuery(req.query.q);
        const limit = Math.min(20, Math.max(1, Number(req.query.limit) || SUGGEST_LIMIT));

        // 1) 搜索历史（最近 50 条去重）
        let history = [];
        try {
            history = (getSearchHistory.all(50) || [])
                .map((r) => String(r.keyword || '').trim())
                .filter(Boolean);
        } catch (e) { /* 表未建时忽略 */ }
        const seenH = new Set();
        history = history.filter((k) => { const n = normalizeText(k); if (seenH.has(n)) return false; seenH.add(n); return true; });

        // 空 q：直接给历史
        if (!q) {
            return res.json({
                code: 0,
                data: { q: '', items: history.slice(0, limit).map((k) => ({ text: k, kind: 'history' })) }
            });
        }

        const qNorm = normalizeText(q);
        const qTokens = queryTokens(q);
        const out = [];
        const seen = new Set();
        const push = (text, kind, score) => {
            const n = normalizeText(text);
            if (!n || seen.has(n)) return;
            seen.add(n);
            out.push({ text, kind, score });
        };

        // 2) 历史里命中的优先（用户搜过 → 更可能想再搜）
        for (const k of history) {
            const s = scoreTitle(k, qNorm, qTokens);
            if (s > 0) push(k, 'history', s + 15);
        }

        // 3) 本地片库标题
        try {
            const rows = db.prepare(
                `SELECT title FROM movies WHERE title IS NOT NULL AND title != '' ORDER BY id DESC LIMIT 3000`
            ).all();
            for (const r of rows) {
                const s = scoreTitle(r.title, qNorm, qTokens);
                if (s > 0) push(r.title, 'movie', s);
            }
        } catch (e) { /* movies 表异常不影响联想 */ }

        // 4) 追番/追剧标题
        try {
            const rows = db.prepare(
                `SELECT title FROM series WHERE title IS NOT NULL AND title != '' ORDER BY id DESC LIMIT 2000`
            ).all();
            for (const r of rows) {
                const s = scoreTitle(r.title, qNorm, qTokens);
                if (s > 0) push(r.title, 'series', s);
            }
        } catch (e) { /* series 表异常不影响联想 */ }

        out.sort((a, b) => b.score - a.score);
        res.json({
            code: 0,
            data: { q, items: out.slice(0, limit).map((x) => ({ text: x.text, kind: x.kind })) }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message, data: { q: '', items: [] } });
    }
});

router.get('/hot', (req, res) => {
    try {
        const limit = Math.min(20, Math.max(1, Number(req.query.limit) || SUGGEST_LIMIT));
        const out = [];
        const seen = new Set();
        const push = (text, kind) => {
            const t = String(text || '').trim();
            const n = normalizeText(t);
            if (!t || !n || seen.has(n)) return;
            seen.add(n);
            out.push({ text: t, kind });
        };

        // 1) 搜索历史按频次（近 200 条）
        try {
            const rows = (getSearchHistory.all(200) || []);
            const freq = new Map();
            for (const r of rows) {
                const k = String(r.keyword || '').trim();
                if (!k) continue;
                freq.set(k, (freq.get(k) || 0) + 1);
            }
            [...freq.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, limit)
                .forEach(([k]) => push(k, 'search'));
        } catch (e) { /* 忽略 */ }

        // 2) 近期观看标题补位（大家都在看）
        try {
            for (const it of sdb.getRecentEpisodes(limit, '')) push(it.title, 'watching');
        } catch (e) { /* 忽略 */ }

        res.json({ code: 0, data: { items: out.slice(0, limit) } });
    } catch (e) {
        res.json({ code: -1, msg: e.message, data: { items: [] } });
    }
});

module.exports = router;
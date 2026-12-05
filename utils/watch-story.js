/**
 * utils/watch-story.js —— 观看统计故事化（P2）
 * ------------------------------------------------------------------
 * 现状：`/api/stats/*` 给了十几张数字表（按年份/片商/时长/格式…），但用户看到的是
 * 「1970 部 / 827 部」这种没有温度的数字。
 *
 * 本模块把同一批数据改写成**可读的句子**：「这周你看了 12 小时，最长的一次是周三
 * 晚上连看 3 部」「入坑最深的年份是 2021」「有 3 部看了一半就放下了」。
 *
 * 设计约束：
 *   · 纯计算 + 只读查询，不改任何表；
 *   · **数据不足时降级**：没有观看历史就只讲「库存」故事，不编造（宁可少说，不说假的）；
 *   · 每条故事带 `facts`（支撑它的数字），前端可以展开看依据；
 *   · 隐私口径：跟随调用方传的 type 过滤（一般库/隐私库分开算）。
 */
'use strict';

/** 毫秒 → 「X 小时 Y 分」 */
function fmtDuration(ms) {
    const n = Math.max(0, Math.round(Number(ms) || 0));
    const min = Math.round(n / 60000);
    if (min < 60) return min + ' 分钟';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h + ' 小时' + (m ? ' ' + m + ' 分' : '');
}

/** 把一段话里的数字换成强调（前端用 <b>），这里只返回纯文本 + facts */
function story(title, text, facts) {
    return { title, text, facts: facts || {} };
}

/**
 * 生成观看故事。
 * @param {object} db better-sqlite3 实例
 * @param {object} [opt] { type: 'jav'|'anime'|... 只算某个库; now: 时间基准 }
 * @returns {Array<{title:string,text:string,facts:object}>}
 */
function buildStories(db, opt = {}) {
    const out = [];
    const type = opt.type ? String(opt.type) : '';
    const now = Number(opt.now) || Date.now();
    const DAY = 86400000;

    // ---------- 1. 库存规模（永远有） ----------
    try {
        const where = type ? 'WHERE type = ?' : '';
        const row = type
            ? db.prepare('SELECT COUNT(*) n FROM movies ' + where).get(type)
            : db.prepare('SELECT COUNT(*) n FROM movies').get();
        const total = Number(row && row.n) || 0;
        if (total > 0) {
            const byType = db.prepare('SELECT type, COUNT(*) n FROM movies ' + where + ' GROUP BY type ORDER BY n DESC')
                .all(...(type ? [type] : []));
            const parts = byType.map((t) => {
                const label = { jav: '影片', anime: '动画', cartoon: '动画', comic: '漫画', novel: '小说', drama: '剧集' }[t.type] || t.type;
                return label + ' ' + t.n + ' 部';
            });
            out.push(story(
                '你的馆藏',
                '馆里现在有 ' + total + ' 部藏品' + (parts.length > 1 ? '，其中' + parts.join('、') : '') + '。',
                { total, byType }
            ));
        }
    } catch (e) { /* 表异常不影响其它故事 */ }

    // ---------- 2. 近 7 天观看（没数据就不出这条） ----------
    try {
        const since = now - 7 * DAY;
        // watch_history 只有 playTime/duration，没有时间戳列 —— 它记的是「累计观看时长」，
        // 不能按周聚合。所以近 7 天从带 updatedAt 的 playback_progress 算。
        let agg = null;
        try {
            agg = db.prepare(
                'SELECT COUNT(*) n, SUM(pp.position) pos, SUM(pp.duration) dur'
                + ' FROM playback_progress pp JOIN movies m ON m.id = pp.movieId'
                + ' WHERE pp.updatedAt >= ?' + (type ? ' AND m.type = ?' : '')
            ).get(since, ...(type ? [type] : []));
        } catch (e) { agg = null; }
        const n = Number(agg && agg.n) || 0;
        if (n > 0) {
            const pos = Number(agg.pos) || 0;
            out.push(story(
                '这一周',
                '最近 7 天你动了 ' + n + ' 部片子，累计看了 ' + fmtDuration(pos * 1000) + '。',
                { count: n, ms: pos * 1000, days: 7 }
            ));
        }
    } catch (e) { /* 忽略 */ }

    // ---------- 3. 看了一半放下的（最有共鸣的一条） ----------
    try {
        const rows = db.prepare(
            'SELECT m.title, pp.position, pp.duration FROM playback_progress pp'
            + ' JOIN movies m ON m.id = pp.movieId'
            + ' WHERE pp.duration > 0 AND pp.position / pp.duration > 0.05'
            + ' AND pp.position / pp.duration < 0.9' + (type ? ' AND m.type = ?' : '')
            + ' ORDER BY pp.updatedAt DESC LIMIT 5'
        ).all(...(type ? [type] : []));
        if (rows.length) {
            const names = rows.slice(0, 3).map((r) => '《' + r.title + '》');
            out.push(story(
                '看了一半的',
                '有 ' + rows.length + ' 部看到一半就放下了' + (names.length ? '，比如 ' + names.join('、') : '') + '。要不要挑一部看完？',
                { count: rows.length, items: rows.map((r) => ({ title: r.title, percent: Math.round(r.position / r.duration * 100) })) }
            ));
        }
    } catch (e) { /* 忽略 */ }

    // ---------- 4. 入坑年份（库存里最多的年份） ----------
    try {
        const row = db.prepare(
            "SELECT substr(releaseDate,1,4) y, COUNT(*) n FROM movies"
            + " WHERE releaseDate IS NOT NULL AND releaseDate != ''"
            + (type ? ' AND type = ?' : '')
            + " GROUP BY y HAVING y GLOB '[0-9][0-9][0-9][0-9]' ORDER BY n DESC LIMIT 1"
        ).get(...(type ? [type] : []));
        if (row && row.y) {
            out.push(story(
                '口味最重的一年',
                '馆里 ' + row.y + ' 年的片子最多（' + row.n + ' 部）—— 这大概是你的「入坑年」。',
                { year: row.y, count: row.n }
            ));
        }
    } catch (e) { /* 忽略 */ }

    // ---------- 5. 追番进度 ----------
    try {
        const row = db.prepare(
            'SELECT COUNT(*) total,'
            + ' SUM(CASE WHEN p.watched = 1 THEN 1 ELSE 0 END) watched'
            + ' FROM episodes e LEFT JOIN episode_progress p ON p.episodeId = e.id'
        ).get();
        const total = Number(row && row.total) || 0;
        const watched = Number(row && row.watched) || 0;
        if (total > 0 && watched > 0) {
            const pct = Math.round(watched / total * 100);
            out.push(story(
                '追番进度',
                '追番库共 ' + total + ' 集，你已经看完 ' + watched + ' 集（' + pct + '%）。',
                { total, watched, percent: pct }
            ));
        }
    } catch (e) { /* 忽略 */ }

    // ---------- 6. 阅读 ----------
    try {
        const row = db.prepare(
            'SELECT COUNT(*) n, SUM(duration) dur FROM reading_history'
            + ' WHERE readDate >= ?' + (type ? ' AND type = ?' : '')
        ).get(now - 30 * DAY, ...(type ? [type] : []));
        const n = Number(row && row.n) || 0;
        const dur = Number(row && row.dur) || 0;
        if (n > 0) {
            out.push(story(
                '阅读',
                '近 30 天读了 ' + n + ' 次，累计 ' + fmtDuration(dur * 1000) + '。',
                { sessions: n, ms: dur * 1000, days: 30 }
            ));
        }
    } catch (e) { /* 忽略 */ }

    return out;
}

module.exports = { buildStories, fmtDuration };

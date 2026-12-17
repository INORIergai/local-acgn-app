const express = require('express');
const router = express.Router();
const {
  getStats,
  getStatsByType,
  getStatsByProducer,
  getStatsByYear,
  getTopActresses,
  getTopTags,
  getWatchHistory,
  getStatsByResolution,
  getStatsByDuration,
  getStatsByFormat
} = require('../utils/db');

// 总览统计（支持 ?type=jav/anime/comic/novel 按库过滤）
router.get('/overview', (req, res) => {
    try {
        const type = req.query.type;
        const stats = type ? getStatsByType.get(type) : getStats.get();
        res.json({ code: 0, data: stats });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// P2 观看统计故事化：把数字表改写成可读句子（数据不足的条目直接不出，不编造）
router.get('/story', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const { buildStories } = require('../utils/watch-story');
        const type = req.query.type ? String(req.query.type) : '';
        const stories = buildStories(db, { type });
        res.json({ code: 0, data: { stories, count: stories.length } });
    } catch (e) {
        res.json({ code: -1, msg: e.message, data: { stories: [], count: 0 } });
    }
});

// 按片商统计
router.get('/by-producer', (req, res) => {
    try {
        const list = getStatsByProducer.all();
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 按年份统计
router.get('/by-year', (req, res) => {
    try {
        const list = getStatsByYear.all();
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 女优排行
router.get('/top-actresses', (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 20;
        const list = getTopActresses.all().slice(0, limit);
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 标签排行
router.get('/top-tags', (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 30;
        const list = getTopTags.all().slice(0, limit);
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 观看历史
router.get('/watch-history', (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 50;
        const offset = parseInt(req.query.offset) || 0;
        const list = getWatchHistory.all(limit, offset);
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 按分辨率统计
router.get('/by-resolution', (req, res) => {
    try {
        const list = getStatsByResolution.all();
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 按时长统计
router.get('/by-duration', (req, res) => {
    try {
        const list = getStatsByDuration.all();
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 按文件格式统计
router.get('/by-format', (req, res) => {
    try {
        const list = getStatsByFormat.all();
        res.json({ code: 0, data: list });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ========== 年度观影报告 ==========
// 汇总指定年份：播放/入库按月分布、总时长、TOP女优/标签/影片、收藏、阅读时长
router.get('/annual', (req, res) => {
    try {
        const db = require('../utils/db').db;
        const year = parseInt(req.query.year) || new Date().getFullYear();
        const yearStart = new Date(`${year}-01-01T00:00:00`).getTime();
        const yearEnd = new Date(`${year + 1}-01-01T00:00:00`).getTime();

        // round34 批次B：type 分册（jav/anime/film/cartoon/comic/novel），不传 = 全部
        // ★ 2026-11-28：新增 adult 分册（jav+anime 合并口径，隐私版年度报告专用）。
        //   口径与 recommend.js 一致：NULL type 按 jav（adult）归类。
        const type = (req.query.type || '').toString();
        const validTypes = ['jav', 'anime', 'film', 'cartoon', 'comic', 'novel'];
        const isAdultScope = type === 'adult';
        // ★ 2026-11-28：exclude 口径 —— 一般向年度报告与「刮削失败/海报健康/新作监视」
        //   的一般版保持一致：只统计非 AV/里番。此前不传 type 等于全量，
        //   会让一般向页面把成人入库也算进去（实测一般版 2340 与隐私版 2516 几乎重叠）。
        const isExcludeScope = type === 'exclude';
        const typeOn = validTypes.includes(type);
        const mTypeCond = typeOn ? ' AND m.type = ? '
            : isAdultScope ? " AND (m.type IN ('jav','anime') OR m.type IS NULL) "
            : isExcludeScope ? " AND m.type NOT IN ('jav','anime') AND m.type IS NOT NULL "
            : '';
        const mTypeParam = typeOn ? [type] : [];
        // 无别名表（movies / reading_history）用的条件片段
        const plainTypeCond = typeOn ? ' AND type = ? '
            : isAdultScope ? " AND (type IN ('jav','anime') OR type IS NULL) "
            : isExcludeScope ? " AND type NOT IN ('jav','anime') AND type IS NOT NULL "
            : '';

        // 播放次数按月分布
        const playsByMonth = db.prepare(`
            SELECT strftime('%m', datetime(playTime / 1000, 'unixepoch', 'localtime')) as month,
                   COUNT(*) as plays, COUNT(DISTINCT movieId) as uniqueMovies
            FROM watch_history wh
            JOIN movies m ON m.id = wh.movieId
            WHERE playTime >= ? AND playTime < ? ${mTypeCond}
            GROUP BY month ORDER BY month
        `).all(yearStart, yearEnd, ...mTypeParam);

        // 入库量按月分布
        const addedByMonth = db.prepare(`
            SELECT strftime('%m', datetime(addedTime / 1000, 'unixepoch', 'localtime')) as month,
                   COUNT(*) as added
            FROM movies
            WHERE addedTime >= ? AND addedTime < ? ${plainTypeCond}
            GROUP BY month ORDER BY month
        `).all(yearStart, yearEnd, ...mTypeParam);

        // 年度观看总时长（按影片时长累计）
        // ★ movies.duration 存的是**秒**（见扫描入库），字段名却叫 totalMinutes。
        //   这里除以 60 换算成分钟再输出，否则前端按分钟再除以 60 会得到天文数字
        //   （实测 222 次播放显示「30474 小时」）。桌面 insights-v2.js 同样按分钟消费，
        //   所以这是两端共有的老 bug，在服务端修一次即可。
        const watchSummary = db.prepare(`
            SELECT COUNT(*) as totalPlays,
                   COUNT(DISTINCT wh.movieId) as uniqueMovies,
                   COALESCE(SUM(m.duration), 0) / 60.0 as totalMinutes
            FROM watch_history wh
            JOIN movies m ON m.id = wh.movieId
            WHERE wh.playTime >= ? AND wh.playTime < ? ${mTypeCond}
        `).get(yearStart, yearEnd, ...mTypeParam);

        // TOP 女优（按年内播放次数）
        const topActresses = db.prepare(`
            SELECT a.id, a.name, a.avatar, COUNT(wh.id) as playCount
            FROM watch_history wh
            JOIN movies m ON m.id = wh.movieId
            JOIN movie_actress ma ON ma.movieId = wh.movieId
            JOIN actresses a ON a.id = ma.actressId
            WHERE wh.playTime >= ? AND wh.playTime < ? ${mTypeCond}
            GROUP BY a.id ORDER BY playCount DESC LIMIT 10
        `).all(yearStart, yearEnd, ...mTypeParam);

        // TOP 标签
        const topTags = db.prepare(`
            SELECT t.id, t.name, COUNT(wh.id) as playCount
            FROM watch_history wh
            JOIN movies m ON m.id = wh.movieId
            JOIN movie_tag mt ON mt.movieId = wh.movieId
            JOIN tags t ON t.id = mt.tagId
            WHERE wh.playTime >= ? AND wh.playTime < ? ${mTypeCond}
            GROUP BY t.id ORDER BY playCount DESC LIMIT 10
        `).all(yearStart, yearEnd, ...mTypeParam);

        // 最常播放的影片
        const topMovies = db.prepare(`
            SELECT wh.movieId as id, m.title, m.avid, m.localPosterPath, m.posterPath,
                   COUNT(wh.id) as playCount
            FROM watch_history wh
            JOIN movies m ON m.id = wh.movieId
            WHERE wh.playTime >= ? AND wh.playTime < ? ${mTypeCond}
            GROUP BY wh.movieId ORDER BY playCount DESC LIMIT 10
        `).all(yearStart, yearEnd, ...mTypeParam);

        // 年内新增按库分布（type 分册时无意义，仍然给出全库分布作参照）
        const addedByType = db.prepare(`
            SELECT type, COUNT(*) as count FROM movies
            WHERE addedTime >= ? AND addedTime < ?
            GROUP BY type
        `).all(yearStart, yearEnd);

        // 年内阅读时长（分钟）按类型（type 分册时只给对应类型）
        const readingSummary = db.prepare(`
            SELECT type, COALESCE(SUM(duration), 0) as totalMinutes
            FROM reading_history
            WHERE readDate >= ? AND readDate < ? ${plainTypeCond}
            GROUP BY type
        `).all(yearStart, yearEnd, ...mTypeParam);

        // 有记录的年份列表（供年份切换）
        const availableYears = db.prepare(`
            SELECT DISTINCT CAST(strftime('%Y', datetime(playTime / 1000, 'unixepoch', 'localtime')) AS INTEGER) as year
            FROM watch_history UNION
            SELECT DISTINCT CAST(strftime('%Y', datetime(addedTime / 1000, 'unixepoch', 'localtime')) AS INTEGER) as year
            FROM movies WHERE addedTime > 0
            ORDER BY year DESC
        `).all().map(r => r.year).filter(Boolean);

        res.json({
            code: 0,
            data: {
                year,
                type: typeOn ? type : (isAdultScope ? 'adult' : 'all'),
                playsByMonth,
                addedByMonth,
                watchSummary,
                topActresses,
                topTags,
                topMovies,
                addedByType,
                readingSummary,
                availableYears
            }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

/* ============================================================
   2026-11-28 · 统计扩展（防注入写法：SQL 整句常量 + 绑定参数）
   ① /notify-unread    按类型未读通知数（新作监视徽标专用）
   ② /ingest-calendar  按月入库日历（海报像素格 + 当日一览数据源）
   ③ /watch-history    观看记录聚合（隐私观看记录页数据源）
   ============================================================ */

// ① 按类型未读通知数：?types=new_release,comic_new_release
//    逐类型查询后求和：类型走白名单校验，SQL 无任何拼接。
router.get('/notify-unread', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const wanted = String(req.query.types || '')
            .split(',').map(s => s.trim())
            .filter(t => ['new_release', 'comic_new_release', 'novel_new_release'].includes(t));
        if (!wanted.length) return res.json({ code: 0, data: 0 });
        let total = 0;
        for (const t of wanted) {
            const row = db.prepare(
                'SELECT COUNT(*) AS c FROM notifications WHERE read = 0 AND type = ?'
            ).get(t);
            total += row ? (Number(row.c) || 0) : 0;
        }
        res.json({ code: 0, data: total });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ② 入库日历：?month=YYYY-MM &privacy=all|adult|exclude &types=csv &perDay=9
//    返回当月每天 {count, items[≤perDay]}（像素格取前 N 张封面）+ typeCounts 供分类页签。
//    全部口径过滤（privacy/types）在 JS 侧完成，SQL 只有一条固定语句 + 绑定参数。
router.get('/ingest-calendar', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const parts = String(req.query.month || '').split('-');
        const now = new Date();
        let year = now.getFullYear();
        let month = now.getMonth() + 1;
        if (parts.length === 2) {
            const y = Number(parts[0]);
            const m = Number(parts[1]);
            if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) { year = y; month = m; }
        }
        const perDay = Math.min(Math.max(parseInt(req.query.perDay) || 9, 1), 12);
        const privacy = String(req.query.privacy || 'all').toLowerCase();

        let types = String(req.query.types || '')
            .split(',').map(s => s.trim().toLowerCase())
            .filter(t => ['jav', 'anime', 'film', 'cartoon', 'comic', 'novel'].includes(t));
        if (!types.length && privacy === 'adult') types = ['jav', 'anime'];

        const start = new Date(year, month - 1, 1).getTime();
        const end = new Date(year, month, 1).getTime();

        const rowsAll = db.prepare(
            'SELECT id, type, title, avid, fileName, posterPath, localPosterPath, addedTime FROM movies WHERE addedTime >= ? AND addedTime < ?'
        ).all(start, end);

        const isAdultType = (t) => (t === 'jav' || t === 'anime' || t === '');
        const rows = types.length
            ? rowsAll.filter(r => types.includes(String(r.type || 'jav').toLowerCase()))
            : privacy === 'adult'
                ? rowsAll.filter(r => isAdultType(String(r.type || '').toLowerCase()))
                : privacy === 'exclude'
                    ? rowsAll.filter(r => !isAdultType(String(r.type || '').toLowerCase()))
                    : rowsAll;

        const days = {};
        const typeCounts = {};
        let total = 0;
        for (const r of rows) {
            const d = new Date(r.addedTime);
            const key = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
            const bucket = days[key] || (days[key] = { count: 0, items: [] });
            bucket.count++;
            if (bucket.items.length < perDay) {
                bucket.items.push({
                    id: r.id, type: r.type || 'jav',
                    title: r.title || r.fileName || '', avid: r.avid || '',
                    posterPath: r.posterPath || '', localPosterPath: r.localPosterPath || '',
                    addedTime: r.addedTime,
                });
            }
            const t = r.type || 'jav';
            typeCounts[t] = (typeCounts[t] || 0) + 1;
            total++;
        }

        res.json({
            code: 0,
            data: {
                year, month,
                prev: month === 1 ? (year - 1) + '-12' : year + '-' + pad2(month - 1),
                next: month === 12 ? (year + 1) + '-01' : year + '-' + pad2(month + 1),
                today: now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()),
                total, days, typeCounts,
            },
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

function pad2(n) {
    return String(n).padStart(2, '0');
}

// ③ 观看记录聚合（隐私内容观看记录页 / 通用观看档案）
//    ★ 命名 /watch-history-report：文件上方已有分页版 /watch-history（原始行），
//      Express 先注册先匹配，同名会让新路由永远被遮蔽（实机踩到过）。
//    ?privacy=adult|exclude|all &days=90 &limit=500
//    summary：总次数 / 总时长 / 活跃天数 / 连续天数 / 重看率
//    groups：按天分组的播放明细；continueWatching：没看完的（播了时长 < 影片时长 95%）
//    SQL 只有一条固定语句 + 绑定参数；adult/exclude 口径在 JS 侧过滤。
router.get('/watch-history-report', (req, res) => {
    try {
        const { db } = require('../utils/db');
        const days = Math.min(Math.max(parseInt(req.query.days) || 90, 7), 3650);
        const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 50), 2000);
        const privacy = String(req.query.privacy || 'adult').toLowerCase();
        const since = Date.now() - days * 24 * 60 * 60 * 1000;

        const rowsAll = db.prepare(
            'SELECT wh.id, wh.movieId, wh.playTime, wh.duration,' +
            ' m.title, m.avid, m.type, m.duration AS movieDuration,' +
            ' m.posterPath, m.localPosterPath, m.watched, m.favorite' +
            ' FROM watch_history wh JOIN movies m ON m.id = wh.movieId' +
            ' WHERE wh.playTime >= ? ORDER BY wh.playTime DESC LIMIT ?'
        ).all(since, Math.min(limit * 3, 2000));

        const isAdultType = (t) => (t === 'jav' || t === 'anime' || t === '');
        let rows = rowsAll;
        if (privacy === 'adult') rows = rowsAll.filter(r => isAdultType(String(r.type || '').toLowerCase()));
        else if (privacy === 'exclude') rows = rowsAll.filter(r => !isAdultType(String(r.type || '').toLowerCase()));
        rows = rows.slice(0, limit);

        // 按天分组
        const byDay = new Map();
        const perMovie = new Map();
        let totalMinutes = 0;
        for (const r of rows) {
            const d = new Date(r.playTime);
            const key = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
            if (!byDay.has(key)) byDay.set(key, []);
            byDay.get(key).push(r);
            const mins = r.duration > 0 ? r.duration / 60 : (r.movieDuration || 0) / 60;
            totalMinutes += mins;
            const agg = perMovie.get(r.movieId) || { movieId: r.movieId, plays: 0, minutes: 0 };
            agg.plays++;
            agg.minutes += mins;
            perMovie.set(r.movieId, agg);
        }

        // 连续观看天数（streak）：今天没看不打断（昨天有记录仍算连续中）
        const dayKeys = [...byDay.keys()].sort().reverse();
        let streak = 0;
        {
            const cur = new Date();
            let cursor = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate()).getTime();
            const have = new Set(dayKeys);
            if (!have.has(dayKeyOf(cursor))) cursor -= 86400000;
            while (have.has(dayKeyOf(cursor))) { streak++; cursor -= 86400000; }
        }

        // 重看率：播放 ≥2 次的影片占比
        let rewatched = 0;
        for (const agg of perMovie.values()) if (agg.plays >= 2) rewatched++;

        // 继续观看：最近的「没看完」记录（按影片去重，保留最近一次）
        const continueWatching = [];
        const seenMovie = new Set();
        for (const r of rows) {
            if (seenMovie.has(r.movieId)) continue;
            const dur = r.movieDuration || 0;
            const played = r.duration > 0 ? r.duration : 0;
            if (dur > 60 && played < dur * 0.95) {
                continueWatching.push({ ...r, progress: Math.min(100, Math.round(played / dur * 100)) });
                seenMovie.add(r.movieId);
            }
        }

        res.json({
            code: 0,
            data: {
                privacy, days, since,
                summary: {
                    totalPlays: rows.length,
                    totalMinutes: Math.round(totalMinutes),
                    uniqueMovies: perMovie.size,
                    activeDays: dayKeys.length,
                    streak,
                    rewatchRate: perMovie.size ? Math.round(rewatched / perMovie.size * 100) : 0,
                },
                byDay: dayKeys.map(k => ({
                    date: k,
                    count: byDay.get(k).length,
                    minutes: Math.round(byDay.get(k).reduce((s, r) => s + (r.duration > 0 ? r.duration / 60 : (r.movieDuration || 0) / 60), 0)),
                })),
                groups: dayKeys.map(k => ({ date: k, items: byDay.get(k) })),
                continueWatching: continueWatching.slice(0, 12),
            },
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

function dayKeyOf(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

module.exports = router;

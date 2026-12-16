const express = require('express');
const router = express.Router();
const path = require('path');
const { cacheSub } = require('../utils/cache-paths');
const { recoverPosterFromSource } = require('../utils/poster-recover');
const fs = require('fs');
const { cleanMovieName } = require('../utils/poster-fetcher');
const { spawn } = require('child_process');
const { toHostPath, pathMappings } = require('../utils/path-map');
const { isPathAllowed } = require('../utils/path-guard');
const config = require('../utils/config');
const { retirePoster } = require('../utils/poster-gc');   // round37：换封面时回收旧缓存图
const { recomputeSerials } = require('../utils/series-group');   // round75：系列归类

/* ---------------- round75 · 系列归类接口 ----------------
 * GET  /api/series?types=comic,novel   → [{serial, count, coverId}]（count≥2 的系列）
 * POST /api/series/recompute           → 手动重算 movies.serial（存量库回填用）
 * ★ 必须放在任何裸 /:id 之前（本项目铁律 6）。
 */
router.get('/series', (req, res) => {
    try {
        const types = String(req.query.types || 'comic,novel,cartoon,film')
            .split(',').map(s => s.trim()).filter(Boolean);
        if (!types.length) return res.json({ code: 0, data: [] });
        const ph = types.map(() => '?').join(',');
        const rows = db.prepare(
            `SELECT serial, COUNT(*) AS count, MIN(id) AS coverId, GROUP_CONCAT(id) AS idCsv
             FROM movies WHERE type IN (${ph}) AND serial IS NOT NULL AND serial != ''
             GROUP BY serial HAVING COUNT(*) >= 2 ORDER BY COUNT(*) DESC, serial`
        ).all(...types);
        /* round75b：附成员 id 列表（根级胶囊展开用） */
        rows.forEach(r => {
            r.ids = String(r.idCsv || '').split(',').map(Number).filter(Number.isFinite);
            delete r.idCsv;
        });
        res.json({ code: 0, data: rows });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

/**
 * round75b：某系列的成员明细（根级系列胶囊点开后铺卡用）。
 * GET /api/movie/series/items?serial=不道德公会&types=comic
 */
router.get('/series/items', (req, res) => {
    try {
        const serial = String(req.query.serial || '').trim();
        const types = String(req.query.types || 'comic,novel')
            .split(',').map(s => s.trim()).filter(Boolean);
        if (!serial || !types.length) return res.json({ code: 0, data: [] });
        const ph = types.map(() => '?').join(',');
        const rows = db.prepare(
            `SELECT id, title, fileName, type, favorite, watched,
                    posterPath, localPosterPath, addedTime, lastPlayTime
             FROM movies WHERE serial = ? AND type IN (${ph})
             ORDER BY title, id`
        ).all(serial, ...types);
        res.json({ code: 0, data: rows });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

router.post('/series/recompute', (req, res) => {
    try {
        const types = (req.body && req.body.types) || ['comic', 'novel', 'cartoon', 'film'];
        const r = recomputeSerials(db, types);
        console.log(`[系列] 手动重算：${r.series} 个系列，更新 ${r.changed} 条`);
        res.json({ code: 0, data: r });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});
/* ============================================================
 * v6.9.47 · 批量操作：多选 → 一键处理
 * ============================================================
 * 为什么要重做这一块：
 *   ① 桌面端其实**没有多选入口** —— selectedMovies / batchToolbar 这套
 *      早就存在，但 toggleSelect() 只有移动端在调；桌面端点卡片永远是
 *      「打开详情」，批量栏永远不弹。用户看到的现象就是「没有多选」。
 *   ② 已有的「⭐ 收藏 / ✓ 标记已看」是 **toggle 语义**：逐条调
 *      POST /favorite/:id。选中的条目里有的已收藏、有的没收藏时，
 *      批量点一下，已收藏的反而被取消 —— 越批量越乱。
 *
 * 所以批量动作统一改成「设为语义」：要收藏就都收藏，要已看就都已看。
 * 一个入口 POST /api/movie/batch：action 决定动作，ids 是条目 id 列表。
 * 铁律：本路由必须排在任何 /:id 之前（Express 先匹配先赢）。
 */

const BATCH_MAX = 500;

function batchIds(raw) {
    const arr = Array.isArray(raw) ? raw : (raw == null ? [] : [raw]);
    const out = [];
    for (const v of arr) {
        const n = Number(v);
        if (!Number.isInteger(n) || n <= 0) continue;
        if (out.indexOf(n) < 0) out.push(n);
        if (out.length >= BATCH_MAX) break;
    }
    return out;
}

/** 关联表清理：表或列不存在就跳过（不同版本的库表结构不完全一样） */
function clearMovieRelations(ids) {
    const ph = ids.map(() => '?').join(',');
    const targets = [
        ['movie_tag', 'movieId'],
        ['movie_actress', 'movieId'],
        ['watch_history', 'movieId'],
        ['media_progress', 'movieId'],
        ['playback_progress', 'movieId'],
        ['playlist_items', 'movieId'],
        ['scrape_failures', 'movieId'],
    ];
    for (const t of targets) {
        try {
            const info = db.prepare('PRAGMA table_info(' + t[0] + ')').all();
            if (!info.length || !info.some(c => c.name === t[1])) continue;
            db.prepare('DELETE FROM ' + t[0] + ' WHERE ' + t[1] + ' IN (' + ph + ')').run(...ids);
        } catch (e) { /* 表不存在 / 结构不同 → 跳过，不挡删片 */ }
    }
}

/** 批量刮削封面（选中条目统一刮一遍）的任务状态；进度挂到全局任务中心 */
let _batchCoverJob = { running: false, done: 0, total: 0, ok: 0, fail: 0, lastTitle: '', failures: [] };

router.post('/batch', async (req, res) => {
    try {
        const body = req.body || {};
        const action = String(body.action || '');
        const ids = batchIds(body.ids);
        if (!ids.length) return res.json({ code: -1, msg: '没有选中任何条目' });
        const ph = ids.map(() => '?').join(',');

        /* ① 收藏 / 取消收藏 —— 设为语义 */
        if (action === 'favorite') {
            const on = body.on === undefined ? true : !!body.on;
            db.prepare('UPDATE movies SET favorite = ? WHERE id IN (' + ph + ')').run(on ? 1 : 0, ...ids);
            try { ids.forEach(id => recalcHotScore(id)); } catch (e) { /* 热度重算失败不影响主结果 */ }
            return res.json({ code: 0, msg: (on ? '已收藏 ' : '已取消收藏 ') + ids.length + ' 条', data: { affected: ids.length, on } });
        }

        /* ② 已看 / 未看 —— 设为语义 */
        if (action === 'watched') {
            const on = body.on === undefined ? true : !!body.on;
            db.prepare('UPDATE movies SET watched = ? WHERE id IN (' + ph + ')').run(on ? 1 : 0, ...ids);
            try { ids.forEach(id => recalcHotScore(id)); } catch (e) { }
            return res.json({ code: 0, msg: (on ? '已标记 ' : '已取消标记 ') + ids.length + ' 条为' + (on ? '已看' : '未看'), data: { affected: ids.length, on } });
        }

        /* ③ 打标签（按名字新建或复用） */
        if (action === 'tag-add') {
            const name = String(body.name || '').trim();
            if (!name) return res.json({ code: -1, msg: '标签名不能为空' });
            let tag = getTagByName.get(name);
            if (!tag) {
                /* upsertTag 是命名参数语句（@name/@category），传裸字符串会抛
                   "Too many parameter values were provided"（v6.9.47 引入的 bug）。
                   创建后按名字回查，别依赖 lastInsertRowid —— ON CONFLICT 分支下它是旧行号。 */
                upsertTag.run({ name, category: null });
                tag = getTagByName.get(name);
            }
            if (!tag) return res.json({ code: -1, msg: '标签创建失败' });
            const add = db.prepare('INSERT OR IGNORE INTO movie_tag (movieId, tagId) VALUES (?, ?)');
            let n = 0;
            for (const id of ids) { try { add.run(id, tag.id); n++; } catch (e) { } }
            db.prepare('UPDATE tags SET movieCount = (SELECT COUNT(*) FROM movie_tag WHERE tagId = ?) WHERE id = ?')
                .run(tag.id, tag.id);
            return res.json({ code: 0, msg: '已给 ' + n + ' 条加上标签「' + name + '」', data: { affected: n, tag } });
        }

        /* ④ 去标签 */
        if (action === 'tag-remove') {
            const tagId = Number(body.tagId);
            if (!tagId) return res.json({ code: -1, msg: '缺少 tagId' });
            const r = db.prepare('DELETE FROM movie_tag WHERE tagId = ? AND movieId IN (' + ph + ')').run(tagId, ...ids);
            db.prepare('UPDATE tags SET movieCount = (SELECT COUNT(*) FROM movie_tag WHERE tagId = ?) WHERE id = ?')
                .run(tagId, tagId);
            return res.json({ code: 0, msg: '已从 ' + r.changes + ' 条移除该标签', data: { affected: r.changes } });
        }

        /* ⑤ 移出媒体库。默认**只删记录、保留本地文件**（用户最怕丢文件）；
              明确传 deleteFiles=true 才连磁盘文件一起删。 */
        if (action === 'remove') {
            const deleteFiles = !!body.deleteFiles;
            const rows = db.prepare('SELECT id, filePath, posterPath, localPosterPath FROM movies WHERE id IN (' + ph + ')').all(...ids);
            clearMovieRelations(ids);
            db.prepare('DELETE FROM movies WHERE id IN (' + ph + ')').run(...ids);
            let removedFiles = 0;
            for (const m of rows) {
                if (deleteFiles && m.filePath) {
                    const ext = path.extname(m.filePath);
                    const targets = [m.filePath, m.filePath.replace(ext, '.nfo'), m.filePath.replace(ext, '.jpg')];
                    for (const t of targets) {
                        try { if (t && fs.existsSync(t)) { fs.unlinkSync(t); removedFiles++; } } catch (e) { }
                    }
                }
                try { retirePoster([m.posterPath, m.localPosterPath], ''); } catch (e) { }
            }
            return res.json({
                code: 0,
                msg: '已移出 ' + rows.length + ' 条' + (deleteFiles ? '（含本地文件）' : '（保留本地文件）'),
                data: { affected: rows.length, removedFiles }
            });
        }

        /* ⑥ 批量刮削/修复封面：异步跑，进度挂任务中心 */
        if (action === 'cover-repair') {
            if (_batchCoverJob.running) {
                return res.json({ code: -1, msg: '已有批量封面任务在跑', data: _batchCoverJob });
            }
            const posterHealth = require('../utils/poster-health');
            const rows = db.prepare('SELECT * FROM movies WHERE id IN (' + ph + ')').all(...ids);
            const force = body.force !== false;
            _batchCoverJob = {
                running: true, startedAt: Date.now(), finishedAt: 0,
                total: rows.length, done: 0, ok: 0, fail: 0, lastTitle: '', failures: []
            };
            res.json({ code: 0, msg: '已开始批量刮削 ' + rows.length + ' 张封面', data: _batchCoverJob });
            (async () => {
                for (let i = 0; i < rows.length; i++) {
                    const m = rows[i];
                    _batchCoverJob.done = i + 1;
                    _batchCoverJob.lastTitle = (m.title || m.fileName || '').slice(0, 40);
                    let r;
                    try {
                        r = await posterHealth.repairOne(db, m, { force, log: s => console.log('[批量刮削] ' + s) });
                    } catch (e) {
                        r = { ok: false, strategy: 'error', reason: e.message };
                    }
                    if (r && r.ok && r.strategy === 'replaced') {
                        _batchCoverJob.ok++;
                    } else if (r && r.ok) {
                        _batchCoverJob.ok++;
                    } else {
                        _batchCoverJob.fail++;
                        if (_batchCoverJob.failures.length < 40) {
                            _batchCoverJob.failures.push({
                                id: m.id, fileName: m.fileName,
                                strategy: (r && r.strategy) || 'unknown',
                                reason: (r && r.reason) || ''
                            });
                        }
                    }
                }
                _batchCoverJob.running = false;
                _batchCoverJob.finishedAt = Date.now();
                console.log('[批量刮削] 完成：成功 ' + _batchCoverJob.ok + ' / 失败 ' + _batchCoverJob.fail);
            })();
            return;
        }

        return res.json({ code: -1, msg: '未知的批量动作：' + action });
    } catch (e) {
        console.log('[批量操作] 异常', e.message);
        res.json({ code: -1, msg: e.message });
    }
});

/** 批量刮削封面进度 */
router.get('/batch/cover-repair/status', (req, res) => {
    res.json({ code: 0, data: _batchCoverJob || { running: false, done: 0, total: 0, ok: 0, fail: 0 } });
});



/**
 * round37：把一部片的封面标记为「用户手动设定」。
 * 一旦置 1，之后所有自动写封面的链路（扫描 upsert / 补封面 / 批量换海报 / 重刮）
 * 都必须跳过它 —— 这是「我上传过的封面又被还原」那个 bug 的根治点。
 * 用户要再改，仍可从详情弹窗手动上传/更换（会再次置 1）。
 */
function lockPoster(id) {
    try {
        db.prepare('UPDATE movies SET posterLocked = 1 WHERE id = ?').run(id);
    } catch (e) {
        console.log('[封面锁定] 失败:', e.message);
    }
}

function unlockPoster(id) {
    try {
        db.prepare('UPDATE movies SET posterLocked = 0 WHERE id = ?').run(id);
    } catch (e) {
        console.log('[封面解锁] 失败:', e.message);
    }
}

const {
    db,
    getAllMovies,
    getMoviesByHot,
    getMoviesByRecent,
    getMoviesByPlayCount,
    getMoviesByRelease,
    getUnwatchedMovies,
    getFavoriteMovies,
    getMovieSearchKeys,
    clearScrapeFailure,
    getMovieById,
    updatePlayRecord,
    addWatchHistory,
    toggleFavorite,
    toggleWatched,
    updateRating,
    updateNote,
    getMovieTags,
    getMovieActresses,
    recalcHotScore,
    deleteMovieByPath,
    upsertTag,
    addMovieTag,
    removeMovieTags,
    getTagByName,
    getPlaybackProgress,
    setPlaybackProgress,
    clearPlaybackProgress,
    getAllPlaybackProgress
} = require('../utils/db');
const { withFtsHeal } = require('../utils/db');
const { fuzzyFilter } = require('../utils/fuzzy-search');

/* ===== round41 #4：搜索结果排序 =====
 * sort=name|addedTime|releaseDate|score|hotScore|playCount|relevance
 * order=asc|desc（数值/日期默认 desc，name 默认 asc）
 * name 排序：title 优先、cleanName 兜底，localeCompare 中文拼音序。 */
/* v6.9.35：番号排序 —— AV 的 title 通常不含番号（番号在 cleanName），
   按 title 排只能得到"首字母序"，番号数字看着是乱的。
   这里取 cleanName 做自然排序（numeric:true → MIMK-9 < MIMK-10），
   cleanName 缺失时退回 fileName/title。 */
function searchCodeKey(m) {
    const c = String(m.cleanName || '').trim();
    if (c) return c;
    return String(m.fileName || m.title || '');
}
const SEARCH_SORTERS = {
    name: (a, b) => String(a.title || a.cleanName || '').localeCompare(
        String(b.title || b.cleanName || ''), 'zh-Hans-CN', { numeric: true }),
    code: (a, b) => searchCodeKey(a).localeCompare(searchCodeKey(b), 'zh-Hans-CN', { numeric: true }),
    addedTime: (a, b) => (a.addedTime || 0) - (b.addedTime || 0),
    releaseDate: (a, b) => String(a.releaseDate || '').localeCompare(String(b.releaseDate || '')),
    score: (a, b) => (a.score || 0) - (b.score || 0),
    hotScore: (a, b) => (a.hotScore || 0) - (b.hotScore || 0),
    playCount: (a, b) => (a.playCount || 0) - (b.playCount || 0),
    relevance: (a, b) => (a._rank != null ? a._rank : 1e12) - (b._rank != null ? b._rank : 1e12)
};
function applySearchSort(arr, sort, order) {
    const fn = SEARCH_SORTERS[sort] || SEARCH_SORTERS.name;
    const asc = order === 'asc' || (!order && sort === 'name');
    const out = arr.slice().sort(fn);
    return asc ? out : out.reverse();
}

/* ===== round127：模糊搜索 =====
 * 用户原话：「搜索时输入的内容一定要连标点符号也要输入，不能进行模糊搜索」。
 * 旧实现是 `title LIKE '%q%'`（utils/db.js 的 searchMovies）——标点必须一字不差照抄。
 * 现在先按 id/文本列投影做归一化匹配（标点、空格、全半角全部无关），再把命中的 id 取回完整行，
 * 所以输出结构与旧版完全一致，前端零改动。空查询保持旧行为（返回全量，供纯筛选用）。 */
function fuzzySearchList(q) {
    const needle = String(q || '').trim();
    if (!needle) return getAllMovies.all();
    const hits = fuzzyFilter(getMovieSearchKeys.all(), needle);
    if (!hits.length) return [];
    return hits.map(r => getMovieById.get(r.id)).filter(Boolean);
}

// HEVC 等设备不支持编码的实时转码降级：
// 手机端 AVPlayer 遇到 HEVC(H.265) 源会报 VID_DEC_ERR（本机解码器不支持），
// 客户端捕获后追加 transcode=1 重试，服务端用 ffmpeg 实时转成 H.264 fMP4 流。
// 注意：转码流不支持 Range/拖动进度条（顺序播放），起播有数秒转码预热。
function startTranscode(filePath, req, res) {
    const { spawn } = require('child_process');
    const args = [
        // 注意：不能加 -re。转码速度远超实时（~12x），-re 会让 ffmpeg 把
        // 编码结果无限堆积在内存缓冲（实测 1.6GB），播放器却迟迟等不到数据。
        // 去掉 -re 后由 TCP 反压自然限速，播放器读多快转多快。
        '-i', filePath,
        '-map', '0:v:0', '-map', '0:a:0?',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-vf', 'scale=min(1920\\,iw):-2',
        '-c:a', 'aac', '-b:a', '192k',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4',
        'pipe:1'
    ];
    let child;
    try {
        child = spawn('ffmpeg', args, { windowsHide: true });
    } catch (e) {
        return res.status(500).json({ code: -1, msg: '主机缺少 ffmpeg，无法转码：' + e.message });
    }
    let started = false;
    child.on('error', (e) => {
        if (!started && !res.headersSent) {
            res.status(500).json({ code: -1, msg: '主机缺少 ffmpeg，无法转码：' + e.message });
        }
    });
    child.stderr.on('data', () => { /* 丢弃 ffmpeg 进度日志 */ });
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'none' });
    started = true;
    child.stdout.pipe(res);
    req.on('close', () => {
        try { child.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
    });
    child.on('exit', () => {
        if (!res.writableEnded) res.end();
    });
}

// 视频文件流（支持 Range 请求）
router.get('/stream', (req, res) => {
    try {
        const filePath = decodeURIComponent(req.query.path || '');
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(404).json({ code: -1, msg: '文件不存在' });
        }
        // 路径白名单：只允许访问 config.json 登记的扫描目录内的文件，
        // 防止任意路径读取（此前该接口可读取服务器上任意文件）
        if (!isPathAllowed(filePath)) {
            return res.status(403).json({ code: -1, msg: '路径不在允许的媒体目录内' });
        }

        if (String(req.query.transcode) === '1') {
            return startTranscode(filePath, req, res);
        }

        const stat = fs.statSync(filePath);
        const fileSize = stat.size;
        const range = req.headers.range;

        if (range) {
            // Range 请求，支持断点续传和拖动进度条
            // 必须支持三种形式：bytes=A-B、bytes=A-、bytes=-N（后缀）。
            // 移动端 AVPlayer 读 MP4 尾部 moov atom 时常发 bytes=-N，
            // 旧实现 parseInt('') = NaN 会直接 500，导致播一段后
            // demux 报 IO Error（DEM_PARSE_ERR）。
            const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).replace(/\s+/g, ''));
            if (!m || (m[1] === '' && m[2] === '')) {
                res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
                return res.end();
            }
            let start;
            let end;
            if (m[1] === '') {
                const suffix = parseInt(m[2], 10);
                start = Number.isFinite(suffix) ? Math.max(0, fileSize - suffix) : 0;
                end = fileSize - 1;
            } else {
                start = parseInt(m[1], 10);
                end = m[2] === '' ? fileSize - 1 : parseInt(m[2], 10);
            }
            if (!Number.isFinite(start) || start < 0) start = 0;
            if (!Number.isFinite(end) || end > fileSize - 1) end = fileSize - 1;
            if (start > end) {
                res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
                return res.end();
            }
            const chunkSize = (end - start) + 1;
            console.log(`[stream] ${req.headers.range || '(none)'} -> 206 ${start}-${end}/${fileSize}`);

            const file = fs.createReadStream(filePath, { start, end });
            file.on('error', (err) => {
                console.log(`[stream] read error: ${err.message}`);
                if (!res.headersSent) {
                    res.writeHead(500);
                }
                res.destroy();
            });
            res.on('close', () => {
                console.log(`[stream] conn closed ${start}-${end} (writableFinished=${res.writableFinished})`);
            });
            const head = {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': 'video/mp4'
            };

            res.writeHead(206, head);
            file.pipe(res);
        } else {
            // 完整文件
            const head = {
                'Content-Length': fileSize,
                'Content-Type': 'video/mp4',
                'Accept-Ranges': 'bytes'
            };
            res.writeHead(200, head);
            fs.createReadStream(filePath).pipe(res);
        }
    } catch (e) {
        res.status(500).json({ code: -1, msg: e.message });
    }
});

// ==========【新增】唤起 PotPlayer 播放器接口 ==========
// PotPlayer 常见安装路径候选（按顺序探测），解决 config 里没配
// player.potPlayerPath 时硬编码路径不存在导致"打开失败"的问题
const POT_CANDIDATES = [
    'D:\\PotPlayer\\PotPlayerMini64.exe',
    'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe',
    'C:\\Program Files\\PotPlayer\\PotPlayerMini64.exe',
    'C:\\Program Files (x86)\\DAUM\\PotPlayer\\PotPlayerMini64.exe',
    'D:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe',
    'D:\\Program Files\\PotPlayer\\PotPlayerMini64.exe'
];

function findPotPlayerPath() {
    const configured = config?.player?.potPlayerPath;
    const candidates = configured ? [configured, ...POT_CANDIDATES] : POT_CANDIDATES;
    for (const p of candidates) {
        try { if (p && fs.existsSync(p)) return p; } catch (e) { }
    }
    return null;
}

router.post('/open-player/:id', (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });
        const filePath = movie.filePath;
        if (!fs.existsSync(filePath)) {
            return res.json({ code: -1, msg: '视频文件不存在（网盘在线视频请先下载到本地）' });
        }
        const potPlayerPath = findPotPlayerPath();
        if (!potPlayerPath) {
            return res.json({ code: -1, msg: '未找到PotPlayer，请在设置页填写安装路径' });
        }
        // spawn数组传参，自动安全处理带空格路径，禁止字符串拼接命令行
        spawn(potPlayerPath, [filePath], { detached: true, stdio: 'ignore' }).unref();
        res.json({ code: 0, msg: '已唤起PotPlayer' });
    } catch (err) {
        console.error('[PotPlayer唤起失败]', err);
        res.json({ code: -1, msg: '唤起播放器失败：' + err.message });
    }
});

// 打开文件所在文件夹（并选中文件）
router.post('/open-folder/:id', (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });
        const filePath = movie.filePath;
        if (!fs.existsSync(filePath)) {
            return res.json({ code: -1, msg: '文件不存在' });
        }
        // Windows: explorer /select,"文件路径"
        // ⚠️ windowsVerbatimArguments 必须加：默认 Node 会把含空格参数整体加引号成
        //    explorer "/select,E:\a b\c.mp4"，Explorer 解析失败会回退打开「文档」
        spawn('explorer', ['/select,' + filePath], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
        res.json({ code: 0, msg: '已打开文件所在文件夹' });
    } catch (err) {
        console.error('[打开文件夹失败]', err);
        res.json({ code: -1, msg: '打开文件夹失败：' + err.message });
    }
});

// 手动上传封面图片（base64方式）
router.post('/:id/upload-poster', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        const { imageData } = req.body;
        if (!imageData) {
            return res.json({ code: -1, msg: '图片数据不能为空' });
        }

        // 解析base64图片
        const matches = imageData.match(/^data:image\/(\w+);base64,(.+)$/);
        if (!matches) {
            return res.json({ code: -1, msg: '图片格式不正确，需要base64编码' });
        }

        const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
        const buffer = Buffer.from(matches[2], 'base64');

        // 生成文件名
        const crypto = require('crypto');
        const timestamp = Date.now();
        const fileHash = crypto.createHash('md5').update(movie.filePath + timestamp).digest('hex');
        const posterFileName = `${fileHash}.${ext}`;
        const posterSavePath = path.join(cacheSub('posters'), posterFileName);

        // 保存到缓存目录
        fs.writeFileSync(posterSavePath, buffer);

        // 同时保存到影片所在目录（poster.jpg 和 与视频同名的封面）
        try {
            const videoDir = path.dirname(movie.filePath);
            const videoExt = path.extname(movie.fileName);
            const baseName = movie.fileName.replace(videoExt, '');

            // 保存为 poster.jpg
            const localPoster1 = path.join(videoDir, 'poster.jpg');
            fs.writeFileSync(localPoster1, buffer);

            // 保存为 folder.jpg
            const localPoster2 = path.join(videoDir, 'folder.jpg');
            fs.writeFileSync(localPoster2, buffer);

            // 保存为与视频同名的 jpg
            const localPoster3 = path.join(videoDir, `${baseName}.jpg`);
            fs.writeFileSync(localPoster3, buffer);
        } catch (e) {
            console.log('[上传封面] 保存到影片目录失败:', e.message);
        }

        // 更新数据库
        const updateStmt = db.prepare('UPDATE movies SET posterPath = ?, localPosterPath = ? WHERE id = ?');
        updateStmt.run(posterFileName, posterSavePath, movie.id);
        lockPoster(movie.id);   // round37：手动上传 → 锁定，防被自动刮削还原
        // round37：回收这部片上一张缓存封面（别人还在引用的不会被删）
        try { retirePoster([movie.posterPath, movie.localPosterPath], posterFileName); } catch (e) { }

        res.json({
            code: 0,
            msg: '封面上传成功',
            data: {
                posterPath: posterFileName,
                posterUrl: `/api/movie/poster/${posterFileName}?t=${timestamp}`,
                avatarQueue: (function () {
                    // round141：换海报时搭车补女优头像（不阻塞响应）
                    try { return require('../utils/actress-avatar-queue').queueForMovie(movie.id, { source: 'poster' }); }
                    catch (e) { return 0; }
                })()
            }
        });
    } catch (err) {
        console.error('[上传封面失败]', err);
        res.json({ code: -1, msg: '上传封面失败：' + err.message });
    }
});

// 按绝对路径读取作品目录里的封面（漫画/小说的 `xxx-poster.jpg` 存在作品旁边，不在 cache）
// ★ 为什么需要它：/poster/:hash 只在 cache/posters 里找，磁盘路径的封面必然 404。
//   安全阀：不是「任意文件读取」——路径必须真的被某条 movies 记录引用过才放行。
router.get('/poster-file', (req, res) => {
    try {
        const p = String(req.query.path || '');
        if (!p || p.length > 400) return res.status(400).end();
        if (!/^[A-Za-z]:[\\/]/.test(p)) return res.status(400).end();
        if (p.includes('..')) return res.status(400).end();
        if (!/\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(p)) return res.status(400).end();
        const norm = p.replace(/\\/g, '/');
        // ★ 这里的 db 是原生 better-sqlite3 句柄：utils/db 导出的是模块对象，句柄在 .db 上
        const sqlite = require('../utils/db').db;
        const hit = sqlite.prepare(
            `SELECT 1 FROM movies WHERE REPLACE(localPosterPath, '\\', '/') = ?
                OR REPLACE(posterPath, '\\', '/') = ? LIMIT 1`
        ).get(norm, norm);
        if (!hit) return res.status(403).end();
        if (!fs.existsSync(p)) return res.status(404).end();
        res.sendFile(p);
    } catch (e) {
        res.status(500).end();
    }
});

// 代理预览URL图片（绕过防盗链）
router.get('/poster/proxy', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url || !url.startsWith('http')) {
            return res.status(400).json({ code: -1, msg: '无效的图片URL' });
        }

        const config = require('../utils/config');
        const proxyOpts = {};
        if (config.network?.proxyServer) {
            // round37：fetch 是 undici，`agent` 会被静默忽略 → 一直直连被墙。
            // 改用 ProxyAgent dispatcher（webview-proxy.js 同款已验证方案）。
            const { ProxyAgent } = require('undici');
            proxyOpts.dispatcher = new ProxyAgent(config.network.proxyServer);
        }
        const pxHeaders = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            // 部分图床认Referer：91动漫图床(pic.tuafjz.cn)要用站点根，
            // 其它按自身 origin 兜底即可
            'Referer': /tuafjz\.cn|iffuglfyc/.test(url)
                ? (require('../utils/config').sources?.dongman?.baseUrl || 'https://91dongman.net') + '/'
                : new URL(url).origin + '/',
            'Accept': 'image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        };

        // round37 #5：代理挂了/被图床拦时直连补一发 ——
        // 「刮削源候选里另两个源的海报加载不出来」多半是死代理或单路被拦所致
        let resp;
        try {
            resp = await fetch(url, { ...proxyOpts, headers: pxHeaders, signal: AbortSignal.timeout(15000) });
            if (!resp.ok && proxyOpts.agent) throw new Error('proxy HTTP ' + resp.status);
        } catch (e) {
            resp = await fetch(url, { headers: pxHeaders, signal: AbortSignal.timeout(15000) });
        }

        if (!resp.ok) {
            return res.status(resp.status).json({ code: -1, msg: `下载失败 HTTP ${resp.status}` });
        }

        const arrayBuffer = await resp.arrayBuffer();
        const rawBuf = Buffer.from(arrayBuffer);

        // ★ 必须过「是不是真图片」这一关：91动漫图床返回的是 **AES-128-CBC 密文**，
        //   原样转发给浏览器 → 前端显示破图（实测海报候选面板全是白框）。
        //   能解密就解密，不能就当作失败（别把密文当图片发出去）。
        const { ensureRealImage, imageKind } = require('../utils/crawler/image-guard');
        const realBuf = ensureRealImage(rawBuf);
        if (!realBuf) {
            return res.status(502).json({ code: -1, msg: `返回内容不是图片（${rawBuf.length}B，加密或防盗链页）` });
        }
        if (realBuf !== rawBuf) {
            console.log(`[图片代理] AES 解密成功: ${url.split('?')[0].slice(-52)}`);
        }

        const kind = imageKind(realBuf);
        res.setHeader('Content-Type', kind === 'png' ? 'image/png' : kind === 'gif' ? 'image/gif' : kind === 'webp' ? 'image/webp' : 'image/jpeg');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(realBuf);
    } catch (e) {
        console.error('[图片代理] 失败:', e.message);
        res.status(500).json({ code: -1, msg: '代理下载失败: ' + e.message });
    }
});

// ============================================================================
// 宿主机「海报中转」(tools/poster-relay.js)
// 容器出网被掐得很死（打外网域名 ~5s 后 RST），而宿主机出网明显更宽：
// 实测宿主机可达 api.anilist.co / api.jikan.moe / anime1.me，容器全不通。
// 所以这里把抓取请求交给宿主机代发，容器只做转发 + 解析。
// 中转没启动时全部静默降级（relayRequest 返回 null），不影响原有链路。
// ⚠️ 这几个路由必须注册在 `/:id` 之前，否则会被 /:id 吞掉。
// ============================================================================
function relayCfg() {
    const cfg = require('../utils/config');
    const r = (cfg.network && cfg.network.relay) || {};
    return {
        enabled: r.enabled !== false && !!r.url,
        url: String(r.url || '').replace(/\/+$/, ''),
        token: r.token || '',
        timeout: Number(r.timeout || 15000),
    };
}

/** 打中转；不可用返回 null（不抛） */
async function relayRequest(pathname, timeoutMs) {
    const r = relayCfg();
    if (!r.enabled) return null;
    try {
        const res = await fetch(r.url + pathname, {
            headers: r.token ? { 'x-relay-token': r.token } : {},
            signal: AbortSignal.timeout(timeoutMs || r.timeout),
        });
        if (!res.ok) {
            console.log('[海报中转] HTTP ' + res.status + ' ' + pathname.slice(0, 80));
            return null;
        }
        return res;
    } catch (e) {
        console.log('[海报中转] 不可用（' + (e.code || e.name || e.message) + '），走原链路');
        return null;
    }
}

// 把任意图片经宿主机中转回来（浏览器不用能连外网，图走容器出）
router.get('/poster/relay', async (req, res) => {
    try {
        const { url, referer } = req.query;
        if (!url || !/^https?:/i.test(url)) return res.status(400).json({ code: -1, msg: '无效的图片URL' });
        let r = ref => relayRequest('/proxy?url=' + encodeURIComponent(url) + (ref ? '&referer=' + encodeURIComponent(ref) : ''), 25000);
        let out = await r(referer);
        if (!out) out = await r();                    // 带 referer 失败就裸取
        if (!out) return res.status(502).json({ code: -1, msg: '中转不可用，先启动 tools/start-poster-relay.bat' });
        const buf = Buffer.from(await out.arrayBuffer());
        res.setHeader('Content-Type', out.headers.get('content-type') || 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
    } catch (e) {
        console.error('[图片中转] 失败:', e.message);
        res.status(500).json({ code: -1, msg: e.message });
    }
});

// 动画海报搜索：走宿主机的 AniList（跨站抓封面时容器自己够不着）
// 返回结构与 hanime-proxy-search 一致，前端可直接复用「更换海报」的渲染
router.get('/anime-search', async (req, res) => {
    try {
        const q = (req.query.q || '').trim();
        if (!q) return res.json({ code: -1, msg: '关键词不能为空', data: [] });
        const limit = Math.min(Math.max(Number(req.query.limit || 6), 1), 20);
        const out = await relayRequest('/anilist?q=' + encodeURIComponent(q) + '&limit=' + limit, 20000);
        if (!out) return res.json({ code: -1, msg: 'AniList 中转不可用（先启动 tools/start-poster-relay.bat）', data: [] });
        const j = await out.json();
        const list = (j.data || []).map(it => Object.assign({}, it, {
            // 封面也走容器中转，避免用户浏览器直连 anilist 图床失败
            cover: '/api/movie/poster/relay?url=' + encodeURIComponent(it.cover),
            coverRaw: it.cover,
        }));
        return res.json({ code: 0, data: list, source: 'anilist' });
    } catch (e) {
        console.log('[AniList 搜索异常]', e.message);
        return res.json({ code: -1, msg: e.message, data: [] });
    }
});

// hanime1.me 搜索（HTML 经宿主机中转取回，容器只负责解析）
// 老接口 /hanime-proxy-search 注册在 /:id 之后，其实一直被 /:id 吞掉，这里补一个能用的
router.get('/hanime-search', async (req, res) => {
    try {
        const keyword = (req.query.q || '').trim();
        if (!keyword) return res.json({ code: -1, msg: '关键词不能为空', data: [] });

        const baseUrl = (require('../utils/config').sources?.hanime?.baseUrl || 'https://hanime1.me').replace(/\/+$/, '');
        const searchUrl = `${baseUrl}/search?q=${encodeURIComponent(keyword)}`;

        // ① 优先走宿主机中转
        let html = null;
        const out = await relayRequest('/proxy?url=' + encodeURIComponent(searchUrl) + '&referer=' + encodeURIComponent(baseUrl), 25000);
        if (out) html = await out.text();

        // ② 中转不可用 → 原样直连（容器能通的话）
        if (!html) {
            const fetchNF = (...a) => import('node-fetch').then(({ default: fetch }) => fetch(...a));
            const resp = await fetchNF(searchUrl, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                    'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8',
                    'Referer': baseUrl,
                },
                timeout: 15000,
            });
            html = await resp.text();
        }
        if (!html) return res.json({ code: -1, msg: 'hanime1.me 取不到（中转未启动且容器直连不通）', data: [] });

        const cheerio = require('cheerio');
        const $ = cheerio.load(html);
        const resultList = [];
        const isAdHref = (href) => !href || /erodalabs|juicyads|exoclick/i.test(href) || !(href.includes('/watch/') || href.includes('/watch?v='));
        $('div.video-item-container').each((_, el) => {
            const $el = $(el);
            const $a = $el.find('a.video-link').first();
            let href = $a.attr('href') || '';
            if (isAdHref(href)) return;
            const title = $el.attr('title') || $a.find('.title').text().trim();
            const img = $el.find('img.main-thumb').first();
            let cover = img.attr('data-src') || img.attr('src') || '';
            if (!title || !href || !cover) return;
            if (cover.startsWith('//')) cover = 'https:' + cover;
            else if (cover.startsWith('/')) cover = baseUrl + cover;
            if (href.startsWith('//')) href = 'https:' + href;
            else if (href.startsWith('/')) href = baseUrl + href;
            resultList.push({ title, cover, url: href, source: 'hanime' });
        });
        return res.json({ code: 0, data: resultList });
    } catch (e) {
        console.log('[hanime 搜索异常]', e.message);
        return res.json({ code: -1, msg: e.message, data: [] });
    }
});

// 通过URL上传封面（后端自动下载）
router.post('/:id/upload-poster-url', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        const { url } = req.body;
        if (!url || !url.startsWith('http')) {
            return res.json({ code: -1, msg: '请输入有效的图片URL' });
        }

        console.log(`[URL上传封面] 正在下载: ${url}`);

        // 下载图片
        const config = require('../utils/config');
        const downloadOptions = {};
        if (config.network?.proxyServer) {
            // round37：同 poster/proxy，undici fetch 只认 dispatcher
            const { ProxyAgent } = require('undici');
            downloadOptions.dispatcher = new ProxyAgent(config.network.proxyServer);
        }

        const resp = await fetch(url, {
            ...downloadOptions,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Referer': new URL(url).origin + '/'
            }
        });

        if (!resp.ok) {
            return res.json({ code: -1, msg: `下载失败 HTTP ${resp.status}` });
        }

        const arrayBuffer = await resp.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        // 检测文件类型
        const contentType = resp.headers.get('content-type') || '';
        let ext = 'jpg';
        if (contentType.includes('png')) ext = 'png';
        else if (contentType.includes('webp')) ext = 'webp';
        else if (contentType.includes('gif')) ext = 'gif';
        else {
            // 从URL推断
            const urlExt = url.split('?')[0].split('.').pop().toLowerCase();
            if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(urlExt)) {
                ext = urlExt === 'jpeg' ? 'jpg' : urlExt;
            }
        }

        // 生成文件名
        const crypto = require('crypto');
        const timestamp = Date.now();
        const fileHash = crypto.createHash('md5').update(movie.filePath + timestamp).digest('hex');
        const posterFileName = `${fileHash}.${ext}`;
        const posterSavePath = path.join(cacheSub('posters'), posterFileName);

        // 保存到缓存目录
        fs.writeFileSync(posterSavePath, buffer);

        // 同时保存到影片所在目录
        try {
            const videoDir = path.dirname(movie.filePath);
            const videoExt = path.extname(movie.fileName);
            const baseName = movie.fileName.replace(videoExt, '');

            fs.writeFileSync(path.join(videoDir, 'poster.jpg'), buffer);
            fs.writeFileSync(path.join(videoDir, 'folder.jpg'), buffer);
            fs.writeFileSync(path.join(videoDir, `${baseName}.jpg`), buffer);
        } catch (e) {
            console.log('[URL上传封面] 保存到影片目录失败:', e.message);
        }

        // 更新数据库
        const updateStmt = db.prepare('UPDATE movies SET posterPath = ?, localPosterPath = ? WHERE id = ?');
        updateStmt.run(posterFileName, posterSavePath, movie.id);
        lockPoster(movie.id);   // round37：手动上传（URL）→ 锁定
        // round37：回收这部片上一张缓存封面
        try { retirePoster([movie.posterPath, movie.localPosterPath], posterFileName); } catch (e) { }

        console.log(`[URL上传封面] 成功: ${posterFileName}`);

        res.json({
            code: 0,
            msg: '封面下载并保存成功',
            data: {
                posterPath: posterFileName,
                posterUrl: `/api/movie/poster/${posterFileName}?t=${timestamp}`,
                avatarQueue: (function () {
                    // round141：换海报（搜图/贴 URL）时搭车补女优头像
                    try { return require('../utils/actress-avatar-queue').queueForMovie(movie.id, { source: 'poster' }); }
                    catch (e) { return 0; }
                })()
            }
        });
    } catch (err) {
        console.error('[URL上传封面失败]', err);
        res.json({ code: -1, msg: '下载封面失败：' + err.message });
    }
});

// 获取影片列表（支持排序和筛选）
router.get('/', (req, res) => {
    try {
        const sort = req.query.sort || 'hot';
        const filter = req.query.filter || 'all';
        const type = req.query.type || 'all';
        const page = parseInt(req.query.page) || 1;
        const pageSize = parseInt(req.query.pageSize) || 50;
        const limit = pageSize;
        const offset = (page - 1) * pageSize;

        let list = [];
        let total = 0;

        // 先获取全部（用于计算总数和筛选）
        let allList = [];
        if (filter === 'favorite') {
            allList = getFavoriteMovies.all();
        } else if (filter === 'unwatched') {
            allList = getUnwatchedMovies.all(999999, 0);
        } else {
            allList = getAllMovies.all();
        }

        // 按类型筛选（确保严格匹配，容错处理NULL和空字符串）
        if (type && type !== 'all') {
            const typeLower = String(type).toLowerCase();
            // round42c 隐私分割器：type=adult = 隐私内容组专用的「全部内容」（只看 AV/里番，
            // type 为 NULL/空 的旧数据按 jav 归类，因此也算隐私内容）
            if (typeLower === 'adult') {
                allList = allList.filter(m => {
                    const mType = (m.type || 'jav').toLowerCase();
                    return mType === 'jav' || mType === 'anime';
                });
            } else {
                allList = allList.filter(m => {
                    const mType = (m.type || 'jav').toLowerCase();
                    return mType === typeLower;
                });
            }
        } else if (req.query.privacy === 'exclude') {
            // round42c 隐私分割器：公开聚合视图（全部影片/最近观看等）默认不展示隐私内容
            allList = allList.filter(m => {
                const mType = (m.type || 'jav').toLowerCase();
                return mType !== 'jav' && mType !== 'anime';
            });
        }

        // 按女优筛选
        if (req.query.actressId) {
            const { getMovieActresses } = require('../utils/db');
            const actressId = parseInt(req.query.actressId);
            allList = allList.filter(m => {
                const actresses = getMovieActresses.all(m.id);
                return actresses.some(a => a.id === actressId);
            });
        }

        // 按标签筛选
        if (req.query.tagId) {
            const { getMovieTags } = require('../utils/db');
            const tagId = parseInt(req.query.tagId);
            allList = allList.filter(m => {
                const tags = getMovieTags.all(m.id);
                return tags.some(t => t.id === tagId);
            });
        }

        total = allList.length;

        // 排序
        switch (sort) {
            case 'hot':
                allList.sort((a, b) => (b.hotScore || 0) - (a.hotScore || 0));
                break;
            case 'code':
                /* v6.9.36：整库番号序 —— AV 的 title 不含番号（在 cleanName），
                   自然排序保证 MIMK 9 < MIMK 10 < MIMK 100。 */
                allList.sort((a, b) => searchCodeKey(a).localeCompare(
                    searchCodeKey(b), 'zh-Hans-CN', { numeric: true }));
                break;
            case 'code_desc':
                allList.sort((a, b) => searchCodeKey(b).localeCompare(
                    searchCodeKey(a), 'zh-Hans-CN', { numeric: true }));
                break;
            case 'recent':
                allList.sort((a, b) => (b.addedTime || 0) - (a.addedTime || 0));
                break;
            case 'play':
                allList.sort((a, b) => (b.playCount || 0) - (a.playCount || 0));
                break;
            case 'lastplay':
                // 最近观看：按最后播放时间倒序（没看过的自然沉底，前端再过滤）
                allList.sort((a, b) => (b.lastPlayTime || 0) - (a.lastPlayTime || 0));
                break;
            case 'release':
                allList.sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
                break;
        }

        // 分页
        list = allList.slice(offset, offset + limit);
        list.forEach(m => { m.hostPath = toHostPath(m.filePath); });

        res.json({
            code: 0,
            data: list,
            total: total,
            page: page,
            pageSize: pageSize,
            totalPages: Math.ceil(total / pageSize)
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 搜索影片
router.get('/search', (req, res) => {
    try {
        const q = req.query.q || '';
        const type = req.query.type || 'all';
        const year = String(req.query.year || '').trim();       // round36 P0-3：年份筛选
        const season = String(req.query.season || '').trim();   // round36 P0-3：季度筛选(1冬2春3夏4秋)
        let data = fuzzySearchList(q);                          // round127：标点/空格无关的模糊匹配

        // 按类型筛选
        if (type && type !== 'all') {
            const typeLower = String(type).toLowerCase();
            data = data.filter(m => {
                const mType = (m.type || 'jav').toLowerCase();
                return mType === typeLower;
            });
        }

        // r126：搜索结果隐私过滤 —— 顶栏 🔒 总开关处于「隐藏」时前端带 privacy=exclude，
        // 剔除 AV/里番（口径与 /api/movies 的 privacy=exclude 完全一致）
        if (String(req.query.privacy || '').toLowerCase() === 'exclude') {
            data = data.filter(m => {
                const mType = (m.type || 'jav').toLowerCase();
                return mType !== 'jav' && mType !== 'anime';
            });
        }

        // 年份：releaseDate 前 4 位
        if (year && /^\d{4}$/.test(year)) {
            data = data.filter(m => String(m.releaseDate || '').slice(0, 4) === year);
        }
        // 季度：releaseDate 月份 → 1冬(1-3) 2春(4-6) 3夏(7-9) 4秋(10-12)
        if (season && /^[1-4]$/.test(season)) {
            const ranges = { 1: [1, 3], 2: [4, 6], 3: [7, 9], 4: [10, 12] };
            const [lo, hi] = ranges[season];
            data = data.filter(m => {
                const mm = parseInt(String(m.releaseDate || '').slice(5, 7), 10);
                return Number.isFinite(mm) && mm >= lo && mm <= hi;
            });
        }

        // round41 #4：排序（默认名称 A→Z）
        const sortKey = req.query.sort || 'name';
        data = applySearchSort(data, sortKey === 'relevance' ? 'name' : sortKey, req.query.order);

        // 记录搜索历史（关键词长度>=2才记录）
        if (q && q.length >= 2) {
            try {
                const { addSearchHistory } = require('../utils/db');
                addSearchHistory.run(q, Date.now(), data.length);
            } catch (e) {
                console.log('[搜索历史] 记录失败:', e.message);
            }
        }

        data.forEach(m => { m.hostPath = toHostPath(m.filePath); });
        res.json({ code: 0, data, filters: { q, type, year, season, sort: sortKey, order: req.query.order || 'asc' } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ========== 剧照（round36 P0-4：影视/动漫卡片 hover 剧照） ==========
// GET /api/movie/stills/:id → { code, data: [url, ...] }（只对有 tmdbId 的 film/cartoon 返回内容）
router.get('/stills/:id', async (req, res) => {
    try {
        const m = getMovieById.get(req.params.id);
        if (!m || !m.tmdbId) return res.json({ code: 0, data: [] });
        const { fetchStills } = require('../utils/film-scraper');
        const urls = await fetchStills(m.tmdbId);
        res.json({ code: 0, data: urls });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ========== 播放进度（续播） ==========
// 保存进度：position >= 95% 视为看完，自动标记已看并清除续播点
router.post('/progress/:id', (req, res) => {
    try {
        const { position, duration } = req.body || {};
        const pos = parseFloat(position) || 0;
        const dur = parseFloat(duration) || 0;
        if (dur > 0 && pos / dur >= 0.95) {
            clearPlaybackProgress.run(req.params.id);
            db.prepare('UPDATE movies SET watched = 1 WHERE id = ?').run(req.params.id);
            // 第一档①：看完自动增量上报 Bangumi（异步、静默，不影响进度响应）
            setImmediate(() => {
                try { require('../utils/auto-sync-bangumi').onMovieCompleted(parseInt(req.params.id)); }
                catch (e) { /* 自动同步失败绝不影响播放进度 */ }
            });
            return res.json({ code: 0, data: { completed: true } });
        }
        setPlaybackProgress.run({
            movieId: parseInt(req.params.id),
            position: pos,
            duration: dur,
            updatedAt: Date.now()
        });
        res.json({ code: 0, data: { completed: false } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 查询单部进度
router.get('/progress/:id', (req, res) => {
    try {
        const row = getPlaybackProgress.get(req.params.id);
        res.json({ code: 0, data: row || null });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 批量查询进度（卡片进度条用），返回 movieId -> percent 映射
router.get('/progress-map', (req, res) => {
    try {
        const rows = getAllPlaybackProgress.all();
        const map = {};
        for (const r of rows) {
            if (r.duration > 0) {
                map[r.movieId] = Math.min(100, Math.round((r.position / r.duration) * 100));
            }
        }
        res.json({ code: 0, data: map });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 清除进度（不标记已看）
router.post('/progress/:id/clear', (req, res) => {
    try {
        clearPlaybackProgress.run(req.params.id);
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ========== 海报健康检测（缺失 / 多部共用同一张封面） ==========
// 找出：① 完全没有海报的影片；② 封面图片内容完全相同的多部影片（同一张图下给多部）。
// 注意：数据库路径本身不重复，但不同文件里可能是同一张图片，故按图片字节 hash 去重。
/* ★ round26 #10：入库时间线查询
 * GET /api/movie/added-timeline?days=7&q=&limit=300&type=
 * 返回「最近 N 天入库」的影片（按入库时间倒序）+ 按天分桶计数。
 * 既给前端时间线用，也给 AI/agent 当工具用（用户要求「让 AI 也能提出」）。
 * ⚠️ 必须注册在 /:id 之前，否则 'added-timeline' 会被当成影片 id。
 */
router.get('/added-timeline', (req, res) => {
    try {
        const days = Math.max(0, parseInt(req.query.days) || 0);
        const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit) || 300));
        const q = String(req.query.q || '').trim();
        const type = String(req.query.type || '').trim();
        const since = days > 0 ? Date.now() - days * 86400000 : 0;

        const where = ['IFNULL(addedTime,0) >= ?'];
        const args = [since];
        if (type && type !== 'all') {
            where.push("COALESCE(NULLIF(type,''),'jav') = ?");
            args.push(type);
        }
        if (q) {
            where.push("(IFNULL(title,'') LIKE ? OR IFNULL(fileName,'') LIKE ? OR IFNULL(avid,'') LIKE ?)");
            const like = '%' + q + '%';
            args.push(like, like, like);
        }

        const sql = `SELECT * FROM movies WHERE ${where.join(' AND ')} ORDER BY IFNULL(addedTime,0) DESC LIMIT ?`;
        const list = db.prepare(sql).all(...args, limit);
        list.forEach(m => { m.hostPath = toHostPath(m.filePath); });

        // 按天分桶：日期 → 条数（时间线分组用）
        const buckets = {};
        for (const m of list) {
            const d = new Date(Number(m.addedTime) || 0);
            if (isNaN(d.getTime())) continue;
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            buckets[key] = (buckets[key] || 0) + 1;
        }

        res.json({ code: 0, data: list, total: list.length, days: days, buckets: buckets });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

router.get('/poster-health', (req, res) => {
    try {
        const fs = require('fs');
        const crypto = require('crypto');
        const path = require('path');
        const cacheDir = path.join(cacheSub('posters'));

        // 解析某部影片实际海报文件路径（兼容 Docker /app 前缀、Windows 反斜杠、相对路径）
        const resolvePosterFile = (movie) => {
            const candidates = [];
            if (movie.localPosterPath) candidates.push(movie.localPosterPath);
            if (movie.posterPath) {
                if (path.isAbsolute(movie.posterPath)) candidates.push(movie.posterPath);
                else candidates.push(path.join(cacheDir, movie.posterPath));
            }
            for (const c of candidates) {
                // 统一分隔符：Windows 存的是反斜杠，Linux 需转成 / 才能命中
                const normalized = c.replace(/\\/g, '/');
                const variants = [
                    normalized,
                    normalized.replace(/^\/app\//, ''),
                    path.join(cacheDir, path.basename(normalized))
                ];
                for (const cand of variants) {
                    try { if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand; } catch (e) {}
                }
            }
            return null;
        };

        let all = db.prepare("SELECT id, title, fileName, type, posterPath, localPosterPath FROM movies").all();
        // ★ 2026-11-28：?privacy=adult|exclude —— 隐私版/一般版海报健康页共用同一端点，
        //   adult 只出 AV/里番（NULL type 归 adult，与 recommend.js 口径一致），exclude 反之。
        const phPrivacy = String(req.query.privacy || '').toLowerCase();
        if (phPrivacy === 'adult' || phPrivacy === 'exclude') {
            const isAdultType = (t) => (t === 'jav' || t === 'anime' || t === '' || t == null);
            all = all.filter(m => {
                const adult = isAdultType(String(m.type || '').toLowerCase());
                return phPrivacy === 'adult' ? adult : !adult;
            });
        }
        const missing = [];
        const byHash = new Map();

        for (const m of all) {
            const file = resolvePosterFile(m);
            if (!file) { missing.push({ ...m, posterUrl: '' }); continue; }
            let hash;
            try {
                hash = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
            } catch (e) {
                missing.push({ ...m, posterUrl: '' });
                continue;
            }
            if (!byHash.has(hash)) byHash.set(hash, []);
            byHash.get(hash).push({ ...m, posterFile: file });
        }

        // 内容相同的分组（>1 部共用同一张封面）
        const duplicateGroups = [];
        for (const [hash, group] of byHash) {
            if (group.length > 1) {
                duplicateGroups.push({
                    hash,
                    count: group.length,
                    movies: group.map(g => ({ id: g.id, title: g.title, fileName: g.fileName, type: g.type }))
                });
            }
        }
        duplicateGroups.sort((a, b) => b.count - a.count);

        res.json({ code: 0, data: { missing, duplicateGroups, missingCount: missing.length, dupGroupsCount: duplicateGroups.length } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});
router.get('/fts-search', (req, res) => {
    try {
        const q = (req.query.q || '').trim();
        const type = req.query.type || 'all';
        if (!q) return res.json({ code: 0, data: [] });
        // 用户输入按普通词处理，避免裸冒号等 FTS 语法字符导致报错
        const safe = q.replace(/["'()\[\]{}:*^]/g, ' ').split(/\s+/).filter(Boolean).map(w => `"${w}"`).join(' ');
        if (!safe) return res.json({ code: 0, data: [] });
        let rows;
        try {
            rows = db.prepare(`
                SELECT m.*, bm25(movies_fts) as rank
                FROM movies_fts f
                JOIN movies m ON m.id = f.rowid
                WHERE movies_fts MATCH ?
                ORDER BY rank
                LIMIT 30
            `).all(safe);
        } catch (e) {
            // FTS 不可用时回退模糊匹配（round127：与 /search 同一套口径，标点无关）
            rows = fuzzyFilter(getMovieSearchKeys.all(), q)
                .slice(0, 30)
                .map(r => getMovieById.get(r.id))
                .filter(Boolean);
        }
        if (type && type !== 'all') {
            const typeLower = String(type).toLowerCase();
            rows = rows.filter(m => (m.type || 'jav').toLowerCase() === typeLower);
        }
        // round41 #4：排序（默认名称 A→Z；relevance=bm25 相关度）
        rows.forEach(m => { m._rank = m.rank; delete m.rank; });
        rows = applySearchSort(rows, req.query.sort || 'name', req.query.order);
        rows.forEach(m => { delete m._rank; m.hostPath = toHostPath(m.filePath); });
        res.json({ code: 0, data: rows });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

/* ===== 全文索引（FTS）体检 / 修复 —— 2026-09-25 round27 =====
 * 背景：movies_fts 的影子表坏掉时，`PRAGMA integrity_check` 依然返回 ok，
 *   但**任何触发 movies_fts_update 触发器的 UPDATE 都会报 `database disk image is malformed`**
 *   ⇒ 「编辑标题 / 重命名 / 重新刮削写片名」全部失败，前端只看到「保存失败」，
 *   看起来像前端 bug，实际是库坏了。
 * 前端在「保存失败」时可调 /fts-repair 自愈一次再重试。
 * ⚠️ 必须注册在裸 `/:id`（本文件 L842 附近）**之前**：实测放到后面会被 `/:id` 吃掉，
 *    返回 `{"code":-1,"msg":"影片不存在"}`（round27 活体验证踩到）。 */
router.get('/fts-health', (req, res) => {
    try {
        const { ftsIsWritable } = require('../utils/db');
        res.json({ code: 0, data: ftsIsWritable() });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

/* ==========================================================================
   round71 · 海报体检与一键修复
   背景：此前判断「封面健康」的唯一标准是 posterPath 非空（cover-fallback.js:410/481），
        于是库里 1100 张视频抽帧截图（420x236 / 800x450）被当成健康，任何自动补封面
        都跳过它们，「一键补封面」实际只能处理 30 条 posterPath 为空的记录。
   体检：纯本地读图片头判（宽/高/比例/体积），3042 条约 1.5s，只读不写。
   修复：只换判定为 bad 的；新图必须先过健康判定才写入 —— 宁缺勿错，
        绝不把已经正常的官方封套换成更差的图（旧 batch-poster 就是这个毛病）。
   ⚠️ 必须注册在裸 `/:id` 之前，否则会被 `/:id` 吃掉（同 /fts-health 的教训）。
   ========================================================================== */

// 体检 / 修复任务状态
let _healthJob = null;

/** 把体检结果批量落库（后续流程可直接读 posterHealth 列，不用每次重算） */
function saveHealthToDb(db, judged) {
    try {
        const stmt = db.prepare('UPDATE movies SET posterHealth = ?, posterHealthReason = ?, posterHealthAt = ? WHERE id = ?');
        const now = Date.now();
        const tx = db.transaction((rows) => {
            for (const r of rows) stmt.run(r.level, r.reason || '', now, r.id);
        });
        tx(judged || []);
    } catch (e) {
        console.log('[海报体检] 结果落库失败（不影响本次报告）:', e.message);
    }
}

// 体检（只读，秒级）
router.get('/poster-health/report', async (req, res) => {
    try {
        const posterHealth = require('../utils/poster-health');
        const types = (req.query.types ? String(req.query.types).split(',') : []).filter(Boolean);
        // ★ 2026-11-28：?privacy=adult|exclude —— 隐私版海报健康体检走类型口径过滤
        const phPrivacy = String(req.query.privacy || '').toLowerCase();
        if (phPrivacy === 'adult' || phPrivacy === 'exclude') {
            const rowTypes = db.prepare('SELECT DISTINCT type FROM movies').all()
                .map(r => String(r.type || '').toLowerCase()).filter(Boolean);
            const ADULT_SET = ['jav', 'anime'];
            const want = phPrivacy === 'adult'
                ? ADULT_SET.filter(t => rowTypes.includes(t))
                : rowTypes.filter(t => !ADULT_SET.includes(t));
            if (want.length) types.push(...want);
            else if (phPrivacy === 'adult') types.push('jav');   // 库里暂时没有该类型时兜底
            /* exclude 且库里没有任何非成人类型：必须返回空报告，不能落到
             * types=[] → auditAll(null) 的全量分支 —— 那会让「一般向」页显示
             * 含 AV/里番的全库体检结果（实测 2412 张 vs 隐私版 2520，两者几乎重叠）。 */
            else return res.json({
                code: 0,
                data: { total: 0, ok: 0, suspect: 0, bad: 0, missing: 0, noField: 0, byType: {}, items: [], judged: [] },
            });
        }
        const r = await posterHealth.auditAll(db, {
            types: types.length ? [...new Set(types)] : null,
            log: s => console.log('[海报体检] ' + s),
        });
        saveHealthToDb(db, r.judged || []);
        res.json({ code: 0, data: r });
    } catch (e) {
        console.log('[海报体检] 异常', e.message);
        res.json({ code: -1, msg: e.message });
    }
});

// 一键修复：只换判定为 bad 的
router.post('/poster-health/repair', (req, res) => {
    try {
        if (_healthJob && _healthJob.running) {
            return res.json({ code: -1, msg: '已有修复任务在跑', data: _healthJob });
        }
        const posterHealth = require('../utils/poster-health');
        const body = req.body || {};
        const types = (Array.isArray(body.types) && body.types.length) ? body.types : null;
        const includeLocked = !!body.includeLocked;
        const limit = Number(body.limit) || 0;
        const onlyIds = (Array.isArray(body.ids) && body.ids.length)
            ? body.ids.map(Number).filter(n => n > 0) : null;

        let rows;
        if (onlyIds) {
            const marks = onlyIds.map(() => '?').join(',');
            rows = db.prepare('SELECT * FROM movies WHERE id IN (' + marks + ')').all(...onlyIds);
        } else {
            let sql = 'SELECT * FROM movies';
            const where = [], params = [];
            if (types) { where.push('type IN (' + types.map(() => '?').join(',') + ')'); params.push(...types); }
            if (!includeLocked) where.push('COALESCE(posterLocked, 0) = 0');
            if (where.length) sql += ' WHERE ' + where.join(' AND ');
            rows = db.prepare(sql + ' ORDER BY id').all(...params);
        }

        // 修复前再判一次：只挑 bad。体检和修复之间库可能已变，不能信赖缓存的判定
        const targets = [];
        for (const m of rows) {
            let j;
            try { j = posterHealth.judgeMovie(m); } catch (e) { continue; }
            if (j && j.level === 'bad') targets.push(m);
        }
        if (limit > 0 && targets.length > limit) targets.length = limit;

        if (!targets.length) {
            return res.json({ code: 0, msg: '没有需要修复的封面', data: { total: 0, done: 0, ok: 0, fail: 0, running: false } });
        }

        _healthJob = {
            running: true, startedAt: Date.now(), finishedAt: 0,
            total: targets.length, done: 0, ok: 0, fail: 0,
            lastTitle: '', failures: [],
            includeLocked, types: types || [],
        };
        res.json({ code: 0, data: _healthJob, msg: '已开始修复 ' + targets.length + ' 张' });

        (async () => {
            for (let i = 0; i < targets.length; i++) {
                const m = targets[i];
                _healthJob.done = i + 1;
                _healthJob.lastTitle = (m.title || m.fileName || '').slice(0, 40);
                let r;
                try {
                    r = await posterHealth.repairOne(db, m, { log: s => console.log('[海报修复] ' + s) });
                } catch (e) {
                    r = { ok: false, strategy: 'error', reason: e.message };
                }
                if (r && r.ok && r.strategy === 'replaced') {
                    _healthJob.ok++;
                } else {
                    _healthJob.fail++;
                    if (_healthJob.failures.length < 40) {
                        _healthJob.failures.push({
                            id: m.id, fileName: m.fileName,
                            strategy: (r && r.strategy) || 'unknown',
                            reason: (r && r.reason) || '',
                        });
                    }
                }
            }
            _healthJob.running = false;
            _healthJob.finishedAt = Date.now();
            console.log(`[海报修复] 完成：成功 ${_healthJob.ok} / 失败 ${_healthJob.fail}`);
        })();
    } catch (e) {
        console.log('[海报修复] 启动异常', e.message);
        res.json({ code: -1, msg: e.message });
    }
});

// 修复进度
router.get('/poster-health/repair/status', (req, res) => {
    res.json({ code: 0, data: _healthJob || { running: false, done: 0, total: 0, ok: 0, fail: 0 } });
});

// ★ 漫画/小说全量重刮一次封面：force 模式跑 repairOne（刮一遍，
//   但只有新候选严格更优才替换，宁缺勿错不回退）。与 /poster-health/repair
//   的区别：那个只处理判定为 bad 的；这个对指定类型每一条都刮一遍。
let _coverRescrapeJob = { running: false, done: 0, total: 0, replaced: 0, kept: 0, fail: 0 };
router.post('/poster-health/rescrape-covers', (req, res) => {
    try {
        if (_coverRescrapeJob.running) {
            return res.json({ code: -1, msg: '已有重刮任务在跑', data: _coverRescrapeJob });
        }
        const posterHealth = require('../utils/poster-health');
        const body = req.body || {};
        const types = (Array.isArray(body.types) && body.types.length)
            ? body.types.map(String) : ['comic', 'novel'];
        const limit = Number(body.limit) || 0;
        // 可选：只处理判定等级命中的条目（如 ['missing']，补白框不惊动已有好封面的）
        const levels = (Array.isArray(body.levels) && body.levels.length) ? body.levels.map(String) : null;
        // 条与条之间歇口气，kmoe/zlibrary 对连打都敏感
        const interval = Math.max(0, Number(body.interval) ?? 600);

        let rows = db.prepare(
            `SELECT * FROM movies WHERE type IN (${types.map(() => '?').join(',')}) ORDER BY id`
        ).all(...types);
        if (levels) {
            const posterHealth = require('../utils/poster-health');
            rows = rows.filter(m => {
                try { return levels.includes(posterHealth.judgeMovie(m).level); } catch (e) { return false; }
            });
        }
        if (limit > 0 && rows.length > limit) rows.length = limit;

        _coverRescrapeJob = {
            running: true, startedAt: Date.now(), finishedAt: 0,
            total: rows.length, done: 0, replaced: 0, kept: 0, fail: 0,
            lastTitle: '', failures: [], types,
        };
        res.json({ code: 0, msg: '已开始重刮 ' + rows.length + ' 个封面', data: _coverRescrapeJob });

        (async () => {
            // inlineOnly：跳过网络搜索，直接用「内容页兜底」（PDF 首页/EPUB 内封）
            // 补白框。kmoe/zlibrary 会话失效时先用它止血，凭据修好后再跑完整版
            //（force 模式下官方封面分会赢过内容页兜底）。
            const inlineOnly = !!body.inlineOnly;
            const { inlineContentCover, resetInlineBudget } = require('../utils/cover-fallback');
            // 本任务就是显式要兜底全部白框，把扫描器那套「每轮 40 张」的防连跑预算放开
            if (inlineOnly) resetInlineBudget(Infinity);
            for (let i = 0; i < rows.length; i++) {
                const m = rows[i];
                _coverRescrapeJob.done = i + 1;
                _coverRescrapeJob.lastTitle = (m.title || m.fileName || '').slice(0, 40);
                let r;
                if (inlineOnly) {
                    try {
                        const ir = await inlineContentCover(db, m.filePath, s => console.log('[封面兜底] ' + s));
                        if (ir && ir.ok && ir.posterPath) {
                            // inlineContentCover 内部已写 posterPath/localPosterPath，这里补健康判定字段
                            const abs = path.join(cacheSub('posters'), ir.posterPath);
                            let h = { level: 'ok', reason: '内容封面' };
                            try {
                                const posterHealth2 = require('../utils/poster-health');
                                h = posterHealth2.healthOf(abs, { isVideo: false, type: m.type, looseMinWidth: Number(body.minWidth) || undefined });
                            } catch (e) { /* 判定失败按 ok 记 */ }
                            db.prepare('UPDATE movies SET posterHealth = ?, posterHealthReason = ?, posterHealthAt = ? WHERE id = ?')
                                .run(h.level, h.reason, Date.now(), m.id);
                            r = { ok: true, strategy: 'replaced', reason: h.reason };
                        } else {
                            r = { ok: false, strategy: 'inline-fail', reason: (ir && (ir.skipped || ir.error)) || '内容页兜底失败' };
                        }
                    } catch (e) {
                        r = { ok: false, strategy: 'error', reason: e.message };
                    }
                } else {
                    try {
                        r = await posterHealth.repairOne(db, m, {
                            force: true,
                            // acceptOk：官方刮削结果 ≥ 现有分即替换（把 PDF 兜底图/本地图升级成官方封面）
                            acceptOk: !!body.acceptOk,
                            // minWidth：放宽内容封面的最小宽判据（kmoe 官方 !cover_l 是 280x400）
                            looseMinWidth: Number(body.minWidth) || undefined,
                            log: s => console.log('[封面重刮] ' + s),
                        });
                    } catch (e) {
                        r = { ok: false, strategy: 'error', reason: e.message };
                    }
                }
                if (r && r.ok && r.strategy === 'replaced') _coverRescrapeJob.replaced++;
                else if (r && r.ok) _coverRescrapeJob.kept++;
                else {
                    _coverRescrapeJob.fail++;
                    if (_coverRescrapeJob.failures.length < 40) {
                        _coverRescrapeJob.failures.push({
                            id: m.id, fileName: m.fileName,
                            strategy: (r && r.strategy) || 'unknown',
                            reason: (r && r.reason) || '',
                        });
                    }
                }
                if (interval > 0 && i < rows.length - 1) {
                    await new Promise(resolve => setTimeout(resolve, interval));
                }
            }
            _coverRescrapeJob.running = false;
            _coverRescrapeJob.finishedAt = Date.now();
            console.log(`[封面重刮] 完成：替换 ${_coverRescrapeJob.replaced} / 保留 ${_coverRescrapeJob.kept} / 失败 ${_coverRescrapeJob.fail}`);
        })();
    } catch (e) {
        console.log('[封面重刮] 启动异常', e.message);
        res.json({ code: -1, msg: e.message });
    }
});

// 重刮进度
router.get('/poster-health/rescrape-covers/status', (req, res) => {
    res.json({ code: 0, data: _coverRescrapeJob });
});

// 单张修复（详情弹窗用）：forceCheck=true 时忽略已锁定
router.post('/:id/poster-health/repair', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });
        const posterHealth = require('../utils/poster-health');
        const r = await posterHealth.repairOne(db, movie, {
            log: s => console.log(`[海报修复 #${movie.id}] ` + s),
        });
        res.json({ code: r.ok ? 0 : -1, data: r, msg: r.ok ? (r.strategy === 'replaced' ? '已换上' + (r.source || '') + '的封面' : r.reason) : (r.reason || '修复失败') });
    } catch (e) {
        console.log('[海报修复] 单张异常', e.message);
        res.json({ code: -1, msg: e.message });
    }
});


// 获取影片详情
router.get('/:id', (req, res) => {
    try {
        const item = getMovieById.get(req.params.id);
        if (!item) return res.json({ code: -1, msg: '影片不存在' });

        const tags = getMovieTags.all(req.params.id);
        const actresses = getMovieActresses.all(req.params.id);
        item.tags = tags;
        item.actresses = actresses;
        item.hostPath = toHostPath(item.filePath);

        res.json({ code: 0, data: item });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 记录播放
/* ★ round73：漫画 / 小说不再走这条「播放记录」。
   实测真库有 4 条漫画 watched=1，全部只带 lastPlayTime、没有阅读进度 ——
   因为 app.js 的 playMovie() 打开**详情弹窗**就会打这个接口，而 updatePlayRecord
   是硬写 watched=1（utils/db.js:581）。等于「点开看一眼」被当成「看完了」。
   漫画/小说的看完判定改由 media_progress 负责（见 utils/media-progress.js），
   这里直接放行、不写 watched。 */
const PLAY_KINDS = ['jav', 'film', 'cartoon', 'anime'];
router.post('/play/:id', (req, res) => {
    try {
        const row = getMovieById.get(req.params.id);
        if (!row || PLAY_KINDS.indexOf(row.type || 'jav') === -1) {
            return res.json({ code: 0, msg: 'ok' });
        }
        const now = Date.now();
        updatePlayRecord.run({ id: req.params.id, time: now });
        addWatchHistory.run(req.params.id, now, 0);
        recalcHotScore(req.params.id);
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 切换收藏
router.post('/favorite/:id', (req, res) => {
    try {
        toggleFavorite.run(req.params.id);
        recalcHotScore(req.params.id);
        const movie = getMovieById.get(req.params.id);
        res.json({ code: 0, data: { favorite: movie?.favorite === 1 } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 切换已看/未看
router.post('/watched/:id', (req, res) => {
    try {
        toggleWatched.run(req.params.id);
        recalcHotScore(req.params.id);
        const movie = getMovieById.get(req.params.id);
        res.json({ code: 0, data: { watched: movie?.watched === 1 } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 更新评分
router.post('/rating/:id', (req, res) => {
    try {
        const { rating } = req.body;
        updateRating.run({ id: req.params.id, rating: parseFloat(rating) || 0 });
        recalcHotScore(req.params.id);
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 更新备注
router.post('/note/:id', (req, res) => {
    try {
        const { note } = req.body;
        updateNote.run({ id: req.params.id, note: note || '' });
        res.json({ code: 0, msg: 'ok' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 更新元数据（标题、简介等）
// ========== round132：编辑不再只活在数据库里 ==========
// 用户报的 bug：详情 → 编辑 → 刮削并填入 → 保存，界面标题变了，磁盘文件名没变，
// 也没有任何提示；下一次扫描还会把标题按文件名推回去（复现脚本 _r132-repro.js）。
// 这里的原则是「应用内改了什么，原文件就必须跟着变」：
//   ① 写库 → ② 记下用户手改过的字段（manualFields，扫描时让路）→ ③ 落盘同步（改名 + 写 NFO）。
const { syncOneMovie } = require('../utils/disk-sync');

router.post('/update/:id', async (req, res) => {
    try {
        const { title, originalTitle, overview, releaseDate, producer, serial, director } = req.body;
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        withFtsHeal(() => db.prepare(`
            UPDATE movies SET
                title = COALESCE(?, title),
                originalTitle = COALESCE(?, originalTitle),
                overview = COALESCE(?, overview),
                releaseDate = COALESCE(?, releaseDate),
                producer = COALESCE(?, producer),
                serial = COALESCE(?, serial),
                director = COALESCE(?, director)
            WHERE id = ?
        `).run(title, originalTitle, overview, releaseDate, producer, serial, director, req.params.id), '编辑标题');

        // 【round47】女优编辑：显式传了才动（actresses === undefined → 不碰）。
        // 支持数组或分隔串；空数组 = 清空该影片全部女优（用户在输入框里删光即清空）。
        if (req.body.actresses !== undefined) {
            const raw = req.body.actresses;
            const names = (Array.isArray(raw) ? raw : String(raw).split(/[,，、\s]+/))
                .map(s => String(s).trim()).filter(Boolean);
            const uniqueNames = [...new Set(names)];
            const {
                removeMovieActresses, upsertActress, getActressByName, addMovieActress, _invalidateActressNameCache
            } = require('../utils/db');
            withFtsHeal(() => db.transaction(() => {
                removeMovieActresses.run(req.params.id);
                for (const name of uniqueNames) {
                    upsertActress.run({ name, originalName: name });
                    const actress = getActressByName.get(name);
                    if (actress) addMovieActress.run(req.params.id, actress.id);
                }
            })(), '编辑女优');
            // 女优表可能有新增，文本兜底匹配的名称缓存需要刷新
            try { _invalidateActressNameCache(); } catch (e) { /* 缓存刷新失败不影响保存 */ }
        }

        // 【round50】标签编辑：与女优同款纪律 —— 显式传了才动，空数组=清空。
        // 编辑弹窗「选源刮削」会把刮到的标签一并回填让用户确认，所以这里必须能写。
        if (req.body.tags !== undefined) {
            const rawTags = req.body.tags;
            const tagNames = (Array.isArray(rawTags) ? rawTags : String(rawTags).split(/[,，、\s]+/))
                .map(s => String(s).trim()).filter(Boolean);
            const uniqueTags = [...new Set(tagNames)];
            const {
                removeMovieTags, upsertTag, getTagByName, addMovieTag
            } = require('../utils/db');
            withFtsHeal(() => db.transaction(() => {
                removeMovieTags.run(req.params.id);
                for (const name of uniqueTags) {
                    upsertTag.run({ name, category: 'genre' });
                    const tag = getTagByName.get(name);
                    if (tag) addMovieTag.run(req.params.id, tag.id);
                }
            })(), '编辑标签');
        }

        // ★ round132：标记「用户手改过的字段」
        // 只认请求里显式出现且**值真的变了**的键（清空也算一次改动）；
        // 没改动的字段不加锁，避免「打开编辑随手保存」把整条记录锁死。
        const EDITABLE = ['title', 'originalTitle', 'overview', 'releaseDate', 'producer', 'serial', 'director'];
        const touched = EDITABLE.filter(k => {
            if (!Object.prototype.hasOwnProperty.call(req.body || {}, k)) return false;
            const a = String(req.body[k] == null ? '' : req.body[k]).trim();
            const b = String(movie[k] == null ? '' : movie[k]).trim();
            return a !== b;
        });
        if (touched.length) {
            const prev = String(movie.manualFields || '').split(',').map(s => s.trim()).filter(Boolean);
            const merged = [...new Set([...prev, ...touched])].join(',');
            try {
                db.prepare('UPDATE movies SET manualFields = ? WHERE id = ?').run(merged, req.params.id);
            } catch (e) { /* 列尚未迁移成功也不阻塞保存 */ }
        }

        // ★ round132 第三步：落盘同步（改名 + 写 NFO）
        // body.syncToDisk === false 时前端可以选择只改库（例如 NAS 掉线时先存字段）。
        // 默认跟随 config.editSync.syncToDisk（默认开）——这是用户明确要求的行为。
        let disk = null;
        const wantSync = (req.body && req.body.syncToDisk === false)
            ? false
            : (req.body && req.body.syncToDisk === true) ? true : undefined;
        if (wantSync !== false) {
            try {
                disk = await syncOneMovie(req.params.id, wantSync === true ? { renameFile: true, writeNfo: true } : {});
            } catch (e) {
                disk = { ok: false, error: e.message, skipped: [] };
            }
        } else {
            disk = { ok: true, renamed: false, skipped: ['本次选择不改动磁盘文件'] };
        }

        /* ★ round141：女优头像「搭车」——编辑保存时把这部片子女优里**还没有头像**的
           顺手排进后台队列（串行 700ms，只补缺，不覆盖已有头像）。
           用户反馈「女优标签里有些没头像，只有去演员库点 ⟳ 才补得上」。
           这里不 await：保存必须立刻返回，头像在后台慢慢抓，抓到了发一条 toast。 */
        let avatarQueue = 0;
        try {
            const { queueForMovie } = require('../utils/actress-avatar-queue');
            avatarQueue = queueForMovie(req.params.id, { source: 'edit' });
        } catch (e) {
            console.warn('[女优头像] 编辑搭车入队失败:', e.message);
        }

        res.json({ code: 0, msg: '更新成功', data: { disk, avatarQueue } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 手动重新刮削
router.post('/rescrape/:id', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        // 异步执行刮削
        res.json({ code: 0, msg: '已开始重新刮削' });

        // 【round47】重新挖掘=增量补正：默认 merge（已有真数据不被覆盖、新数据只补空、
        // 标签/女优取并集）；显式传 mode=overwrite 才走老的全覆盖行为。
        // 后台执行刮削
        // round37 #5：① forceWeb 强制联网 —— 本地有 NFO+封面就「本地命中」短路，
        //            这是「点了重刮却永远刮不到」的头号原因；
        //            ② 必须传 type，否则动漫/影视记录会被写回 jav
        const { processSingleFile } = require('../utils/scanner');
        const mergeMode = (req.body && req.body.mode === 'overwrite') ? 'overwrite' : 'merge';
        // round132：显式 overwrite（用户就是要新刮结果覆盖手改值）时放行 manualFields 保护
        processSingleFile(movie.filePath, movie.type || 'jav', { forceWeb: true, mergeMode, ignoreManual: mergeMode === 'overwrite' }).catch(e => {
            console.log(`重新刮削失败 [${movie.fileName}]:`, e.message);
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ==================================================================
// 【round50】按源刮削预览（dry-run，不写库不落盘）
// 给编辑弹窗做「选源 → 刮 → 回填输入框 → 用户肉眼确认 → 点保存才入库」。
// 为什么单独开一个接口：/rescrape 是异步写库的，没法拿来「先看看结果」。
// ★ 注册顺序：必须排在裸 /:id 之前（项目铁律）。
// ==================================================================
// URL 形如 /api/movie/scrape-preview/<id>（动词在前，与 /update/:id、/rescrape/:id 同风格）
router.post('/scrape-preview/:id', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        const { scrapeMetadataPreview, extractAvId } = require('../utils/poster-fetcher');
        // 番号来源：库里已存的 avid → 文件名（round48 起 extractAvId 已含父目录回溯语义的上游处理）
        let avid = String(movie.avid || '').trim();
        if (!avid) {
            const hit = extractAvId(movie.fileName || '');
            avid = (hit && hit.avid) || '';
        }
        if (!avid) {
            return res.json({
                code: -1,
                msg: '这条记录没有番号，无法按源精确刮削。请先在编号/标题里填上番号（如 POW-095）再试。'
            });
        }

        const source = String((req.body && req.body.source) || 'auto');
        const out = await scrapeMetadataPreview({ avid, source });
        if (!out) return res.json({ code: -1, msg: '缺少番号' });

        if (!out.fields) {
            const why = (out.tried || []).map(t => `${t.label}：${t.error}`).join('；') || '未知原因';
            return res.json({
                code: -2,
                msg: `没刮到：${why}`,
                data: { avid: out.avid, tried: out.tried }
            });
        }
        return res.json({
            code: 0,
            data: { avid: out.avid, source: out.source, label: out.label, fields: out.fields, tried: out.tried }
        });
    } catch (e) {
        return res.json({ code: -1, msg: String(e.message || e) });
    }
});

// 搜索番号的所有可用海报（用于手动更换）
router.get('/:id/search-posters', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        const path = require('path');
        const { detectTypeByPath, searchAllPosters } = require('../utils/poster-fetcher');

        // 根据文件路径判断资源类型（优先于数据库中的type字段）
        const detectedType = detectTypeByPath(movie.filePath);
        const finalType = movie.type || detectedType;

        console.log(`[搜索海报] 影片: ${movie.fileName}, 路径: ${movie.filePath}, 数据库type: ${movie.type}, 路径检测type: ${detectedType}, 最终使用: ${finalType}`);

        let realFileName = movie.fileName;
        if (!realFileName && movie.filePath) {
            realFileName = path.basename(movie.filePath);
        }

        const posters = await searchAllPosters(movie.avid, movie.cleanName, realFileName, finalType, movie.filePath);
        res.json({ code: 0, data: posters });
    } catch (e) {
        console.log("search-posters异常", e);
        res.json({ code: -1, msg: e.message });
    }
});

/* ==========================================================================
   封面兜底（2026-09-22）
   漫画 178 部（PDF）+ 小说 5 部（EPUB）此前 posterPath 全空，在线搜也常搜不到。
   链路：在线搜（kmoe / zlibrary）→ 内容截图（PDF 第 1 页 / EPUB 内封面图）。
   详见 utils/cover-fallback.js
   ========================================================================== */

// 单部：给指定影片补封面
router.post('/:id/auto-cover', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        const { autoCover } = require('../utils/cover-fallback');
        const r = await autoCover(db, movie.id, {
            searchFirst: req.body && req.body.searchFirst !== false,
            force: !!(req.body && req.body.force),
            log: s => console.log(`[补封面 #${movie.id}]${s}`),
        });
        res.json({ code: r.ok ? 0 : -1, data: r, msg: r.ok ? '已生成封面' : (r.error || '失败') });
    } catch (e) {
        console.log('auto-cover 异常', e);
        res.json({ code: -1, msg: e.message });
    }
});

// 批量：补齐所有缺封面的漫画 / 小说（后台跑，立即返回）
let _coverJob = null;
router.post('/auto-cover/batch', async (req, res) => {
    if (_coverJob && _coverJob.running) {
        return res.json({ code: 0, data: _coverJob, msg: '已有任务在跑' });
    }
    const { autoCoverBatch } = require('../utils/cover-fallback');
    const opts = (req.body || {});
    _coverJob = {
        running: true, startedAt: Date.now(),
        total: 0, done: 0, ok: 0, fail: 0, lastTitle: '', failures: [],
        types: Array.isArray(opts.types) && opts.types.length ? opts.types : null,
    };
    res.json({ code: 0, data: _coverJob, msg: '已开始后台补齐' });

    autoCoverBatch(db, {
        // ★ round27：默认 null → 由 cover-fallback 按库内实况探测「谁缺封面补谁」。
        //   原来写死 ['comic','novel']，而缺封面的往往是 anime ⇒ 扫完 0 条、点了没反应。
        types: (Array.isArray(opts.types) && opts.types.length) ? opts.types : null,
        limit: opts.limit || 0,
        searchFirst: !!opts.searchFirst,
        force: !!opts.force,
        log: s => console.log('[补封面]' + s),
        onProgress: (done, total, movie, r) => {
            _coverJob.done = done;
            _coverJob.total = total;
            _coverJob.lastTitle = (movie.title || movie.fileName || '').slice(0, 40);
            if (r.ok) _coverJob.ok++;
            else { _coverJob.fail++; if (_coverJob.failures.length < 30) _coverJob.failures.push({ id: movie.id, fileName: movie.fileName, error: r.error }); }
        },
    }).then(r => {
        _coverJob.running = false;
        _coverJob.finishedAt = Date.now();
        _coverJob.total = r.total;
        _coverJob.types = r.types || _coverJob.types;
        console.log(`[补封面] 完成 成功${r.ok} 失败${r.fail}（类型 ${(_coverJob.types || []).join(',') || '-'}）`);
    }).catch(e => {
        _coverJob.running = false;
        _coverJob.error = e.message;
        console.log('[补封面] 异常', e);
    });
});

// 批量进度
router.get('/auto-cover/status', (req, res) => {
    res.json({ code: 0, data: _coverJob || { running: false, done: 0, total: 0 } });
});

/* ===== 全文索引（FTS）修复 —— 2026-09-25 round27 =====
 * 背景与「保存失败」的因果见上方 `GET /fts-health` 处注释块。
 * ⚠️ GET /fts-health 必须注册在裸 `/:id` **之前**（实测被 `/:id` 吃掉会返回「影片不存在」）；
 *    本 POST 版是两段以上静态路径，不受裸 `/:id` 影响，留在原位即可。 */
router.post('/fts-repair', (req, res) => {
    try {
        const { rebuildFts } = require('../utils/db');
        const r = rebuildFts('前端手动触发');
        res.json({ code: r.ok ? 0 : -1, data: r, msg: r.ok ? '全文索引已重建，请重试刚才的操作' : r.error });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});
// 新增：hanime搜索代理接口，给前端更换海报使用，无playwright，纯http代理
router.get('/hanime-proxy-search', async (req, res) => {
    try {
        const keyword = req.query.q?.trim();
        if (!keyword) return res.json({ code: -1, msg: "关键词不能为空" });
        const baseUrl = (require('../utils/config').sources?.hanime?.baseUrl || 'https://hanime1.me').replace(/\/+$/, '');
        const searchUrl = `${baseUrl}/search?q=${encodeURIComponent(keyword)}`;

        // 使用node-fetch简单http请求，不需要playwright
        const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
        const resp = await fetch(searchUrl, {
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                "Accept-Language": "zh-CN,zh;q=0.9,ja;q=0.8",
                "Referer": baseUrl
            },
            timeout: 15000
        });
        const html = await resp.text();
        const cheerio = require('cheerio');
        const $ = cheerio.load(html);
        const resultList = [];

        // 解析搜索卡片（前端代理接口使用的解析器）
        // 当前 hanime1.me 结构：div.video-item-container > .horizontal-card > a.video-link + img.main-thumb
        const isAdHref = (href) => !href || /erodalabs|juicyads|exoclick/i.test(href) || !(href.includes('/watch/') || href.includes('/watch?v='));
        $('div.video-item-container').each((_, el) => {
            const $el = $(el);
            const $a = $el.find('a.video-link').first();
            const href = $a.attr('href') || '';
            if (isAdHref(href)) return;

            const title = $el.attr('title') || $a.find('.title').text().trim();
            const img = $el.find('img.main-thumb').first();
            let cover = img.attr('data-src') || img.attr('src') || '';
            if (!title || !href || !cover) return;

            if (cover.startsWith('//')) cover = 'https:' + cover;
            else if (cover.startsWith('/')) cover = baseUrl + cover;
            if (href.startsWith('//')) href = 'https:' + href;
            else if (href.startsWith('/')) href = baseUrl + href;

            resultList.push({
                title,
                cover,
                url: href,
                source: "hanime"
            });
        });
        return res.json({ code: 0, data: resultList });
    } catch (e) {
        console.log("[hanime代理搜索异常]", e.message);
        return res.json({ code: -1, msg: e.message, data: [] });
    }
});
// 更换海报
// 视频截帧候选：没刮到封面时，让用户从视频里挑一帧当海报
// ponytail: 每次请求现截 4 帧落盘缓存（同名直接复用），够用；要更多候选就加 OFFSETS
const FRAME_OFFSETS = [0.1, 0.35, 0.6, 0.85];
router.get('/:id/frame-candidates', async (req, res) => {
    const { captureVideoThumb } = require('../utils/metadata');
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });
        if (!fs.existsSync(movie.filePath)) return res.json({ code: 0, data: [] });

        const ext = path.extname(movie.filePath).toLowerCase();

        /* ★ round25 修复 #105（第二半）：
         * 漫画（PDF）/ 小说（EPUB）根本没有视频帧可截，此前这个接口对它们
         * 直接返回空数组 ⇒ 用户在「选封面」弹窗里看不到任何候选。
         * 这里按类型给出「内容截图」候选：
         *   · PDF  → 用 pdf.js 渲染前 4 页（浏览器内截图，无需 poppler）
         *   · EPUB → 抽出内封面图
         * 复用 utils/cover-fallback，不重复造轮子。 */
        if (ext === '.pdf' || ext === '.epub') {
            const data = [];
            const crypto = require('crypto');
            const { renderPdfFirstPage, extractEpubCover } = require('../utils/cover-fallback');
            const cacheDir = path.join(cacheSub('posters'));
            if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

            if (ext === '.pdf') {
                // PDF：前 4 页各出一张，让用户挑一页最像封面的
                const pages = [1, 2, 3, 4];
                for (const p of pages) {
                    const file = 'pdfpage-' + crypto.createHash('md5')
                        .update(movie.filePath + ':p' + p).digest('hex') + '.jpg';
                    const dest = path.join(cacheDir, file);
                    try {
                        if (!fs.existsSync(dest)) {
                            const buf = await renderPdfFirstPage(movie.filePath, { page: p });
                            if (buf && buf.length > 2048) fs.writeFileSync(dest, buf);
                        }
                        if (fs.existsSync(dest)) {
                            data.push({ source: '内容页', kind: 'pdf', page: p, url: `/api/movie/poster/${file}`, title: `第 ${p} 页` });
                        }
                    } catch (e) { /* 这一页渲不出来就跳过 */ }
                }
            } else {
                // EPUB：内封面（若内封面太小或不存在，cover-fallback 会自动退到最大图）
                const file = 'epubcover-' + crypto.createHash('md5')
                    .update(movie.filePath).digest('hex') + '.jpg';
                const dest = path.join(cacheDir, file);
                try {
                    if (!fs.existsSync(dest)) {
                        const buf = extractEpubCover(movie.filePath);
                        if (buf && buf.length > 2048) fs.writeFileSync(dest, buf);
                    }
                    if (fs.existsSync(dest)) {
                        data.push({ source: '内封面', kind: 'epub', url: `/api/movie/poster/${file}`, title: 'EPUB 内封面' });
                    }
                } catch (e) { /* 取不到就算了 */ }
            }
            return res.json({ code: 0, data });
        }

        // —— 视频：原有逻辑（按时长比例取 4 个时间点）——
        const duration = Number(movie.duration) || 0;
        const times = duration > 0
            ? FRAME_OFFSETS.map(t => Math.max(1, Math.round(duration * t)))
            : [1, 10, 30, 60];

        const data = [];
        for (const t of times) {
            const file = `frame-${movie.id}-${t}.jpg`;
            const dest = path.join(cacheSub('posters'), file);
            try {
                // 自愈修复：若历史缓存存在但属于纯黑帧残余（<2500B），主动清除重新智能避让截取
                if (fs.existsSync(dest) && fs.statSync(dest).size < 2500) {
                    try { fs.unlinkSync(dest); } catch (e) {}
                }
                if (!fs.existsSync(dest)) await captureVideoThumb(movie.filePath, dest, duration, t);
                if (fs.existsSync(dest) && fs.statSync(dest).size >= 1500) {
                    data.push({
                        source: '截帧',
                        kind: 'video',
                        url: `/api/movie/poster/${file}`,
                        title: `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
                    });
                }
            } catch (e) { /* 这一帧截不出来就跳过 */ }
        }
        return res.json({ code: 0, data });
    } catch (e) {
        return res.json({ code: -1, msg: e.message });
    }
});

// round37：锁定 / 解锁封面（前端「锁定封面」开关用；解锁后自动流程才会再动它）
router.post('/:id/lock-poster', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });
        const locked = req.body && req.body.locked === 0 ? 0 : 1;
        if (locked) lockPoster(movie.id); else unlockPoster(movie.id);
        res.json({ code: 0, msg: locked ? '已锁定封面' : '已解锁封面', data: { posterLocked: locked } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

router.post('/:id/change-poster', async (req, res) => {
    try {
        const { posterUrl } = req.body;
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });
        if (!posterUrl) return res.json({ code: -1, msg: '海报地址不能为空' });

        const { downloadPoster } = require('../utils/poster-fetcher');
        const crypto = require('crypto');
        const fs = require('fs');
        const path = require('path');

        // 生成新的海报文件名（带时间戳防止缓存）
        const timestamp = Date.now();
        const fileHash = crypto.createHash('md5').update(movie.filePath + timestamp).digest('hex');
        const posterFileName = fileHash + '.jpg';
        const posterSavePath = path.join(cacheSub('posters'), posterFileName);

        /* round37：旧的「先删后下载」搬到这里之后做——
           ① 先删的话，万一下载失败这部片就直接没封面了；
           ② localPosterPath 常存成绝对路径，path.join(routes/../, 'D:/xxx') 拼出个不存在的路径，
              那份其实一直删不掉（也就是缓存只增不减的元凶之一）。
           现在统一走 retirePoster()，用 basename 归一 + 引用检查。 */

        // 本应用自己缓存里的图（例如「截帧」候选）直接复制，不走网络
        const localMatch = /^\/api\/movie\/poster\/([^?]+)/.exec(posterUrl);
        const localSrc = localMatch
            ? path.join(cacheSub('posters'), path.basename(decodeURIComponent(localMatch[1])))
            : null;
        if (localSrc && fs.existsSync(localSrc)) {
            fs.copyFileSync(localSrc, posterSavePath);
        } else {
            // 下载新海报
            await downloadPoster(posterUrl, posterSavePath);
        }

        // 更新数据库（同时更新两个字段）
        const updatePoster = db.prepare('UPDATE movies SET posterPath = ?, localPosterPath = ? WHERE id = ?');
        updatePoster.run(posterFileName, 'cache/posters/' + posterFileName, movie.id);
        lockPoster(movie.id);   // round37：手动更换（含截帧候选/在线候选）→ 锁定
        // round37：新海报落盘成功后再回收上一张
        try { retirePoster([movie.posterPath, movie.localPosterPath], posterFileName); } catch (e) { }

        // 同步更新本地封面图（保存到影片目录）
        try {
            const config = require('../utils/config');
            const videoDir = path.dirname(movie.filePath);
            // round37 #3：目录级 poster.jpg/folder.jpg 只在单影片目录写（扁平目录会串封面）
            const { isSingleVideoDir } = require('../utils/nfo_utils');
            const posterNames = isSingleVideoDir(videoDir, movie.filePath)
                ? (config.export?.posterNames || ['poster.jpg', 'folder.jpg'])
                : [];

            for (const name of posterNames) {
                const destPath = path.join(videoDir, name);
                try {
                    fs.copyFileSync(posterSavePath, destPath);
                } catch (e) { }
            }

            // 同时复制同名封面
            const stem = path.basename(movie.filePath, path.extname(movie.filePath));
            const sameNamePath = path.join(videoDir, `${stem}.jpg`);
            try {
                fs.copyFileSync(posterSavePath, sameNamePath);
            } catch (e) { }
        } catch (e) {
            console.log(`  本地封面同步失败: ${e.message}`);
        }

        res.json({
            code: 0,
            msg: '海报更换成功',
            data: {
                posterPath: posterFileName,
                timestamp: timestamp
            }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 删除海报
router.post('/:id/delete-poster', async (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        /* v6.9.44：海报文件只认「缓存根 + basename」。
           旧写法 path.join(__dirname,'../', localPosterPath) 对绝对路径和扫描目录路径
           都拼不出真实文件 ⇒ 删不掉（缓存只增不减的元凶之一）；
           更糟的是它会顺着扫描目录路径去删用户媒体库里的原图。
           现在统一从 cacheSub('posters') 里删缓存副本，媒体目录一概不动。 */
        const delNames = [];
        if (movie.posterPath) delNames.push(path.basename(String(movie.posterPath).replace(/\\/g, '/')));
        if (movie.localPosterPath) delNames.push(path.basename(String(movie.localPosterPath).replace(/\\/g, '/')));
        for (const name of delNames) {
            if (!name || name === '.' || name === '..') continue;
            const cachePosterPath = path.join(cacheSub('posters'), name);
            if (fs.existsSync(cachePosterPath)) {
                try { fs.unlinkSync(cachePosterPath); } catch (e) { }
            }
        }

        // 清空数据库中的海报字段
        const updateStmt = db.prepare('UPDATE movies SET posterPath = NULL, localPosterPath = NULL WHERE id = ?');
        updateStmt.run(req.params.id);
        lockPoster(req.params.id);   // round37：用户主动删封面 → 也锁定，别被「一键补封面」又贴回来

        res.json({ code: 0, msg: '海报已删除' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 清空所有海报
router.post('/clear-all-posters', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');

        // 清空数据库
        const updateStmt = db.prepare('UPDATE movies SET posterPath = NULL, localPosterPath = NULL');
        updateStmt.run();

        // 删除缓存目录所有文件
        const cacheDir = path.join(cacheSub('posters'));
        if (fs.existsSync(cacheDir)) {
            const files = fs.readdirSync(cacheDir);
            for (const file of files) {
                try { fs.unlinkSync(path.join(cacheDir, file)); } catch (e) { }
            }
        }

        res.json({ code: 0, msg: '所有海报已清空' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 批量更换海报状态
let batchPosterStatus = {
    running: false,
    total: 0,
    current: 0,
    success: 0,
    failed: 0,
    currentFile: ''
};

// 获取批量更换海报状态
router.get('/batch-poster/status', (req, res) => {
    res.json({ code: 0, data: batchPosterStatus });
});

// 一键更换所有海报【修复：增加事务，参数化，解决no such column报错】
router.post('/batch-poster/start', async (req, res) => {
    try {
        if (batchPosterStatus.running) {
            return res.json({ code: -1, msg: '批量更换正在进行中' });
        }

        const { searchIndex = 0 } = req.body; // 0=第一个, 2=第三个

        // 异步执行
        res.json({ code: 0, msg: '已开始批量更换海报' });

        const { searchAllPosters, downloadPoster, detectTypeByPath } = require('../utils/poster-fetcher');
        const crypto = require('crypto');
        const fs = require('fs');
        const path = require('path');
        const config = require('../utils/config');

        batchPosterStatus = {
            running: true,
            total: 0,
            current: 0,
            success: 0,
            failed: 0,
            currentFile: ''
        };

        // 获取所有有番号的影片
        const movies = db.prepare(
            "SELECT * FROM movies WHERE avid IS NOT NULL AND avid != '' AND COALESCE(posterLocked, 0) = 0"
        ).all();   // round37：跳过用户手动锁定过封面的条目
        batchPosterStatus.total = movies.length;

        console.log(`[批量更换海报] 开始，共 ${movies.length} 部影片，使用第 ${searchIndex + 1} 个搜索结果`);

        // 批量更新预处理stmt，复用，全部参数化，杜绝SQL拼接
        const updatePosterStmt = db.prepare('UPDATE movies SET posterPath = ?, localPosterPath = ? WHERE id = ?');

        for (let i = 0; i < movies.length; i++) {
            const movie = movies[i];
            batchPosterStatus.current = i + 1;
            batchPosterStatus.currentFile = movie.avid || movie.fileName;

            try {
                // 根据文件路径判断资源类型，确保使用正确的刮削源
                const detectedType = detectTypeByPath(movie.filePath);
                const finalType = movie.type || detectedType;

                // 搜索海报
                const posters = await searchAllPosters(movie.avid, movie.cleanName, movie.fileName, finalType, movie.filePath);

                if (posters && posters.length > searchIndex) {
                    const posterUrl = posters[searchIndex].url;

                    // 生成新的海报文件名
                    const timestamp = Date.now();
                    const fileHash = crypto.createHash('md5').update(movie.filePath + timestamp).digest('hex');
                    const posterFileName = fileHash + '.jpg';
                    const posterSavePath = path.join(cacheSub('posters'), posterFileName);

                    // 下载新海报
                    await downloadPoster(posterUrl, posterSavePath);

                    // 参数化更新数据库，完全避免字符串拼接空值报错
                    updatePosterStmt.run(posterFileName, 'cache/posters/' + posterFileName, movie.id);
                    // round37：批量换海报每部片都换文件名，是最主要的孤儿来源；换完立刻回收上一张
                    try { retirePoster([movie.posterPath, movie.localPosterPath], posterFileName); } catch (e) { }

                    // 同步更新本地封面图
                    try {
                        const videoDir = path.dirname(movie.filePath);
                        const posterNames = config.export?.posterNames || ['poster.jpg', 'folder.jpg'];

                        for (const name of posterNames) {
                            const destPath = path.join(videoDir, name);
                            try {
                                fs.copyFileSync(posterSavePath, destPath);
                            } catch (e) { }
                        }

                        // 同时复制同名封面
                        const stem = path.basename(movie.filePath, path.extname(movie.filePath));
                        const sameNamePath = path.join(videoDir, `${stem}.jpg`);
                        try {
                            fs.copyFileSync(posterSavePath, sameNamePath);
                        } catch (e) { }
                    } catch (e) {
                        console.log(`  本地封面同步失败: ${e.message}`);
                    }

                    batchPosterStatus.success++;
                } else {
                    batchPosterStatus.failed++;
                }
            } catch (e) {
                batchPosterStatus.failed++;
                console.log(`[批量更换海报] 失败 ${movie.avid}: ${e.message}`);
            }

            // 限流
            await new Promise(resolve => setTimeout(resolve, 500));
        }

        batchPosterStatus.running = false;
        console.log(`[批量更换海报] 完成！成功 ${batchPosterStatus.success}，失败 ${batchPosterStatus.failed}`);

    } catch (e) {
        batchPosterStatus.running = false;
        console.log('[批量更换海报] 异常:', e.message);
    }
});

// 海报代理访问（hash 参数只允许安全字符，防止 ../ 目录穿越）
router.get('/poster/:hash', async (req, res) => {
    const hash = req.params.hash;
    /* ★ 旧正则 /^[\w.-]+$/ 不认中文：漫画的缓存文件名带「阿南小姐…第10话」这类中文，
     *   一律被 400 拒掉（实测 25 次请求全是 400，浏览器只显示碎图）。
     *   改成「只禁目录穿越」——这里本来就只取 basename，不需要字符白名单。 */
    if (!hash || hash.length > 200 || hash.includes('/') || hash.includes('\\') || hash.includes('..')) {
        return res.status(400).end();
    }
    const posterPath = path.join(cacheSub('posters'), hash);
    if (fs.existsSync(posterPath)) {
        return res.sendFile(posterPath);
    }
    /* v6.9.42：缓存被误删时按需从源文件恢复（utils/poster-recover.js，不联网） */
    const recovered = await recoverPosterFromSource(hash);
    if (recovered) {
        return res.sendFile(recovered);
    }
    res.status(404).end();
});

// 重命名文件
// ==========round52：改名落盘核心已抽到 utils/rename-service.js（renameOneMovie）==========
// 单片改名与多选批量改名走同一套落盘口径：磁盘视频 + 同目录同名 .nfo + 同名 .jpg
// + 库内 filePath/fileName/cleanName（带 FTS 自愈）+ 标题跟随策略（round26 #2）。
const { renameOneMovie } = require('../utils/rename-service');

router.post('/:id/rename', async (req, res) => {
    const body = req.body || {};
    return res.json(await renameOneMovie(req.params.id, body.newName, body.updateTitle));
});

// 批量重命名（多选工具栏 → 预览确认抽屉）：前端先用与单片同规则的
// suggestFileNameStem 生成「番号 标题」预览并让用户勾选，这里逐条落盘。
// 顺序执行（本地磁盘足够快），每条独立成功/失败互不影响。
router.post('/batch-rename', async (req, res) => {
    try {
        const body = req.body || {};
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) return res.json({ code: -1, msg: '没有需要重命名的影片' });
        if (items.length > 500) return res.json({ code: -1, msg: '单次最多 500 部，请分批操作' });

        const results = [];
        let success = 0, unchanged = 0, failed = 0;
        for (const it of items) {
            const id = it ? it.id : null;
            const r = await renameOneMovie(id, it ? it.newName : '', undefined);
            results.push({ id, code: r.code, msg: r.msg, fileName: (r.data && r.data.fileName) || '' });
            if (r.code === 0) {
                if (r.msg === '名称未改变') unchanged++; else success++;
            } else {
                failed++;
            }
        }
        console.log(`[批量重命名] 完成：成功 ${success}，未变 ${unchanged}，失败 ${failed}`);
        return res.json({ code: 0, msg: '批量重命名完成', data: { results, success, unchanged, failed } });
    } catch (e) {
        return res.json({ code: -1, msg: e.message });
    }
});

// 删除文件（从磁盘删除）
router.delete('/:id', (req, res) => {
    try {
        const movie = getMovieById.get(req.params.id);
        if (!movie) return res.json({ code: -1, msg: '影片不存在' });

        const filePath = movie.filePath;
        const ext = path.extname(filePath);

        // 删除视频文件
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        // 删除 NFO 文件
        const nfoPath = filePath.replace(ext, '.nfo');
        if (fs.existsSync(nfoPath)) {
            fs.unlinkSync(nfoPath);
        }

        // 删除封面文件
        const posterPath = filePath.replace(ext, '.jpg');
        if (fs.existsSync(posterPath)) {
            fs.unlinkSync(posterPath);
        }

        // 删除数据库记录
        deleteMovieByPath.run(filePath);

        /* round127：删片必须连带清掉它的刮削失败记录。
         * 用户原话：「刮削失败的功能页，就算是已经删除的内容也还是会在这里面展示，点击刷新也没有用」。
         * 真因：scrape_failures 是独立的表，只按 filePath 记，删片时没有任何人清理它，
         * 而失败清单查询用的是 LEFT JOIN movies → 影片没了，记录照样被列出来。
         * 刷新只是重新查同一张表，所以「怎么刷都在」。 */
        try { clearScrapeFailure.run(filePath); } catch (e) { /* 清理失败不该挡住删片 */ }

        res.json({ code: 0, msg: '删除成功' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 给影片添加标签
router.post('/:id/add-tag', (req, res) => {
    try {
        const { tagName } = req.body;
        const movieId = req.params.id;

        if (!tagName) return res.json({ code: -1, msg: '标签名不能为空' });

        // 查找或创建标签
        let tag = getTagByName.get(tagName);
        if (!tag) {
            // 同上：upsertTag 走命名参数，创建后回查拿真实 id
            upsertTag.run({ name: tagName, category: null });
            tag = getTagByName.get(tagName);
        }
        if (!tag) return res.json({ code: -1, msg: '标签创建失败' });

        // 添加关联
        addMovieTag.run(movieId, tag.id);

        // 更新标签计数
        db.prepare('UPDATE tags SET movieCount = (SELECT COUNT(*) FROM movie_tag WHERE tagId = ?) WHERE id = ?')
            .run(tag.id, tag.id);

        res.json({ code: 0, msg: '标签添加成功', data: tag });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 移除影片标签
router.post('/:id/remove-tag', (req, res) => {
    try {
        const { tagId } = req.body;
        const movieId = req.params.id;

        db.prepare('DELETE FROM movie_tag WHERE movieId = ? AND tagId = ?').run(movieId, tagId);

        // 更新标签计数
        db.prepare('UPDATE tags SET movieCount = (SELECT COUNT(*) FROM movie_tag WHERE tagId = ?) WHERE id = ?')
            .run(tagId, tagId);

        res.json({ code: 0, msg: '标签已移除' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

module.exports = router;

/* ============================================================
 * round72 · 注册到全局任务中心（右上角进度胶囊 / AI 查任务状态共用）
 * 状态变量是本文件的模块级 let，外部读不到，故在此显式注册。
 * ============================================================ */
try {
    const __taskStatus = require('../utils/task-status');
    __taskStatus.registerRouteTask('batch-poster', { name: '批量更换海报', icon: '🔄' }, () => batchPosterStatus);
    __taskStatus.registerRouteTask('auto-cover', { name: '封面批量补齐', icon: '⚡' }, () => _coverJob);
    __taskStatus.registerRouteTask('poster-repair', { name: '海报体检修复', icon: '🩹' }, () => _healthJob);
} catch (e) { /* 任务中心不可用不应影响主流程 */ }

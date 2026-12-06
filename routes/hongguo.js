/**
 * routes/hongguo.js —— 红果短剧 API（v6.9.27）
 * ------------------------------------------------------------------
 *   GET    /api/hongguo/status                设备档案 + 缓存统计
 *   GET    /api/hongguo/search?q=&page=       搜索
 *   GET    /api/hongguo/discover?channel=     发现频道
 *   GET    /api/hongguo/hot                   热搜
 *   GET    /api/hongguo/suggest?q=            搜索联想
 *   GET    /api/hongguo/series/:id            短剧详情
 *   GET    /api/hongguo/series/:id/episodes   分集列表
 *   GET    /api/hongguo/series/:id/seasons    多季
 *   GET    /api/hongguo/episode/:id/danmaku?seriesId=   弹幕
 *   POST   /api/hongguo/episode/:id/prepare   解密（立即返回文件名，后台跑）
 *   GET    /api/hongguo/prepare-status?name=  解密进度
 *   GET    /api/hongguo/stream?name=          播放本地缓存（支持 Range）
 *   POST   /api/hongguo/reset-device          重置匿名设备
 *   DELETE /api/hongguo/cache                 清空解密缓存
 *
 * 安全：
 *   · 所有外网请求都发生在 openhongguo SDK 内部（固定官方域名），本路由不接受 URL 参数
 *   · /stream 只接受白名单文件名，并用 Express 的 root 选项二次约束（不可越出缓存目录）
 */
'use strict';

const express = require('express');
const router = express.Router();
const hongguo = require('../utils/hongguo');
const hp = require('../utils/hongguo-play');
const cover = require('../utils/hongguo-cover');

const NAME_RE = /^ep-[0-9]+-[0-9a-zA-Z]+-(copy|h264)\.mp4$/;
const ID_RE = /^[0-9]{1,24}$/;

function ok(res, data, msg) { res.json({ code: 0, data, msg: msg || '' }); }
function fail(res, msg, code, extra) {
    res.json(Object.assign({ code: code || -1, msg: String(msg || '') }, extra ? { data: extra } : {}));
}

/** 统一异常出口：保留 SDK 的 code 便于前端区分「配额用尽 / 签名失效」 */
function onErr(res, e) {
    fail(res, (e && e.message) || '红果接口失败', -1, { code: (e && e.code) || 'UNKNOWN' });
}

router.get('/status', (req, res) => {
    try {
        const st = hongguo.status();
        ok(res, {
            device: st.profile,
            lastError: st.lastError,
            ready: st.ready,
            /* 安装包不附带 ffmpeg，没装的话红果整块不可用（解密与封面都依赖它）。
               前端据此显示明确引导，而不是让用户对着 spawn ENOENT 猜。 */
            ffmpeg: hp.ffmpegAvailable(),
            cache: hp.cacheStats(),
            coverCache: cover.coverStats(),
        });
    } catch (e) { onErr(res, e); }
});

router.get('/search', async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        if (!q) return fail(res, '请输入搜索关键词');
        const page = await hongguo.search(q, {});
        /* ★ 搜索接口（SeriesSummary）不带封面，只有 cover_expires_at。
           补封面要走 getSeriesBatch（约 0.8s），会拖慢首屏 ——
           所以默认不补，前端渲染完再调 /covers 异步贴图。
           传 ?cover=1 时同步补（给需要一次到位的场景）。 */
        const items = (page.items || []).map(toCard);
        if (String(req.query.cover || '') === '1') {
            await fillCovers(items);
        }
        ok(res, {
            items,
            cursor: page.cursor || '',
            hasMore: !!page.has_more,
        });
    } catch (e) { onErr(res, e); }
});

/** 批量补封面：ids 逗号分隔，返回 { seriesId: coverUrl } */
router.get('/covers', async (req, res) => {
    const ids = String(req.query.ids || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => ID_RE.test(s))
        .slice(0, 24);
    if (!ids.length) return ok(res, {});
    try {
        const batch = await hongguo.getSeriesBatch(ids);
        const map = {};
        for (const b of (batch || [])) {
            const s = b && b.series;
            if (s && s.id) map[String(s.id)] = s.cover_url || '';
        }
        ok(res, map);
    } catch (e) { onErr(res, e); }
});

/** 给卡片数组补封面（失败不影响主流程） */
async function fillCovers(items) {
    const need = (items || []).filter((c) => !c.cover && c.id).slice(0, 20);
    if (!need.length) return;
    try {
        const batch = await hongguo.getSeriesBatch(need.map((c) => c.id));
        const map = {};
        for (const b of (batch || [])) {
            const s = b && b.series;
            if (s && s.id) map[String(s.id)] = s.cover_url || '';
        }
        for (const c of items) {
            if (!c.cover && map[String(c.id)]) c.cover = map[String(c.id)];
        }
    } catch (e) { /* 忽略 */ }
}

router.get('/discover', async (req, res) => {
    try {
        /* v6.9.32：推荐页要能翻页 —— SDK 的 DiscoverOptions 有 cursor/channel */
        const cursor = String(req.query.cursor || '');
        const channel = String(req.query.channel || '');
        const opts = {};
        if (cursor) opts.cursor = cursor;
        if (channel) opts.channel = channel;
        const page = await hongguo.discover(opts);
        ok(res, {
            items: (page.items || []).map(toCard),
            cursor: page.cursor || '',
            hasMore: !!page.has_more,
        });
    } catch (e) { onErr(res, e); }
});

router.get('/hot', async (req, res) => {
    try { ok(res, await hongguo.hotSearch()); } catch (e) { onErr(res, e); }
});

router.get('/suggest', async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        if (!q) return ok(res, []);
        ok(res, await hongguo.suggest(q));
    } catch (e) { onErr(res, e); }
});

router.get('/series/:id', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!ID_RE.test(id)) return fail(res, '短剧 ID 不合法');
        const s = await hongguo.getSeries(id);
        /* ★ 必须归一化：SDK 的 Series 字段是 cover_url / heat / content_type，
           原样透传时前端读 c.cover / c.score / c.showType 全是 undefined，
           详情页因此永远显示「无封面」（审查 P1-3）。 */
        ok(res, {
            id: s.id || id,
            title: s.title || '',
            cover: s.cover_url || s.cover || '',
            score: Number(s.heat) || Number(s.score) || 0,
            playCount: Number(s.play_count) || 0,
            followCount: Number(s.follow_count) || 0,
            description: s.description || '',
            episodeCount: Number(s.episode_count) || 0,
            showType: s.content_type != null ? String(s.content_type) : '',
            status: s.status != null ? String(s.status) : '',
            platform: s.platform != null ? String(s.platform) : '',
            isMultiSeason: !!s.is_multi_season,
            seasonIndex: Number(s.season_index) || 0,
            albumId: s.related_album_id || '',
            subtitles: s.subtitles || '',
        });
    } catch (e) { onErr(res, e); }
});

router.get('/series/:id/episodes', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!ID_RE.test(id)) return fail(res, '短剧 ID 不合法');
        const page = await hongguo.listEpisodes(id, {});
        ok(res, {
            items: (page.items || []).map((ep) => ({
                id: ep.id,
                title: ep.title || '',
                // SDK 的 Episode 是 number / cover_url / playable（审查 P2-2）
                number: Number(ep.number) || 0,
                cover: ep.cover_url || ep.cover || '',
                playable: ep.playable !== false,
            })),
            cursor: page.cursor || '',
            hasMore: !!page.has_more,
        });
    } catch (e) { onErr(res, e); }
});

router.get('/series/:id/seasons', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!ID_RE.test(id)) return fail(res, '短剧 ID 不合法');
        ok(res, await hongguo.seasons(id));
    } catch (e) { onErr(res, e); }
});

router.get('/episode/:id/danmaku', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        const sid = String(req.query.seriesId || '');
        if (!ID_RE.test(id)) return fail(res, '分集 ID 不合法');
        if (!ID_RE.test(sid)) return fail(res, '缺少短剧 ID');
        const page = await hongguo.listDanmaku(sid, id, {});
        ok(res, page);
    } catch (e) { onErr(res, e); }
});

/**
 * 开始解密。立即返回文件名（前端拿它轮询 + 拼 stream 地址），
 * ffmpeg 在后台跑；前端不要在这个请求上等。
 */
router.post('/episode/:id/prepare', async (req, res) => {
    const epId = String(req.params.id || '');
    if (!ID_RE.test(epId)) return fail(res, '分集 ID 不合法');
    const body = req.body || {};
    const quality = String(body.quality || '720p').slice(0, 8);
    const mode = body.mode === 'h264' ? 'h264' : 'copy';

    let settled = false;
    const outcome = new Promise((resolve) => {
        const task = hp.prepare(epId, {
            quality, mode,
            onName: (name) => { if (!settled) { settled = true; resolve({ ok: true, name }); } },
        });
        // SDK/网络失败的快路径：直接拿到错误而不是干等
        task.catch((e) => { if (!settled) { settled = true; resolve({ ok: false, error: e }); } });
        const timer = setTimeout(() => {
            if (!settled) { settled = true; resolve({ ok: false, timeout: true }); }
        }, 20000);
        if (timer.unref) timer.unref();
    });

    const r = await outcome;
    if (r.ok) return ok(res, { name: r.name, quality, mode }, '已开始解密');
    if (r.error) {
        if (r.error.code === 'FFMPEG_MISSING') {
            return fail(res,
                '这台机器上没有可用的 ffmpeg —— 红果解密依赖它。请把 ffmpeg.exe 放进数据目录的 bin 文件夹，或安装到系统 PATH 后重启应用。',
                -1, { code: 'FFMPEG_MISSING' });
        }
        return onErr(res, r.error);
    }
    fail(res, '红果响应太慢（20 秒内没拿到播放地址），请重试');
});

router.get('/prepare-status', (req, res) => {
    const name = String(req.query.name || '');
    if (!NAME_RE.test(name)) return fail(res, '文件名不合法');
    const st = hp.jobStatus(name);
    if (!st) return ok(res, { state: 'unknown', percent: 0 });
    ok(res, st);
});

/** 播放本地缓存：Express 的 sendFile 原生支持 Range/断点 */
router.get('/stream', (req, res) => {
    const name = String(req.query.name || '');
    if (!NAME_RE.test(name)) return fail(res, '文件名不合法');
    const root = hp._cacheDir();
    res.sendFile(name, {
        root,
        headers: {
            'Content-Type': 'video/mp4',
            'Cache-Control': 'private, max-age=86400',
        },
    }, (err) => {
        if (err && !res.headersSent) {
            res.status(404).json({ code: -1, msg: '缓存不存在，请重新解密' });
        }
    });
});

/**
 * 封面代理：红果封面是 HEIC，Chromium 不解 → 后端转 JPEG 并缓存。
 * 只接受白名单域名（utils/hongguo-cover.js 里校验），且必须是 https。
 */
router.get('/cover', async (req, res) => {
    const raw = String(req.query.u || '');
    if (!raw || raw.length > 1200) return fail(res, '封面地址不合法');
    try {
        const file = await cover.ensureJpeg(raw);
        // file 来自 ensureJpeg 的受控路径，这里再确认它在缓存目录内
        const root = cover._cacheDir();
        if (!file || file.indexOf(root) !== 0) return fail(res, '封面路径不合法');
        res.sendFile(file, {
            headers: {
                'Content-Type': 'image/jpeg',
                'Cache-Control': 'private, max-age=604800',
            },
        }, (err) => {
            if (err && !res.headersSent) res.status(404).json({ code: -1, msg: '封面不可用' });
        });
    } catch (e) {
        res.status(404).json({ code: -1, msg: e.message });
    }
});

router.post('/reset-device', async (req, res) => {    try {
        const okReset = await hongguo.resetDevice();
        if (!okReset) return fail(res, '重置失败：' + (hongguo.status().lastError || '未知原因'));
        ok(res, hongguo.status().profile, '已重置匿名设备');
    } catch (e) { onErr(res, e); }
});

router.delete('/cache', (req, res) => {
    try {
        const r = hp.clearCache();
        // 封面缓存一起清（原来只清解密缓存，用户点「清空」后封面还在）
        const c = cover.clearCovers();
        ok(res, {
            removed: r.removed,
            freed: r.freed,
            coversRemoved: c.removed,
            coversFreed: c.freed,
        }, '已清空 ' + r.removed + ' 个解密缓存、' + c.removed + ' 张封面');
    } catch (e) { onErr(res, e); }
});

/** SDK 的卡片字段名不完全统一，这里做一次归一，前端只认这套 */
function toCard(it) {
    if (!it) return null;
    return {
        id: it.id || it.series_id || '',
        title: it.title || '',
        cover: it.cover || it.cover_url || it.series_cover || it.series_cover_url || '',
        score: it.score || it.heat || 0,
        tags: it.tags || [],
        episodeCount: it.episode_count || it.total_episodes || 0,
        description: it.description || it.desc || '',
        showType: it.show_type || '',
    };
}

module.exports = router;

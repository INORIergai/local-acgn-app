'use strict';
/**
 * utils/bilibili-source.js —— B 站作为「在线源」的三段实现
 * ------------------------------------------------------------------
 * 为什么单独成文件：engine.js 已经很长，B 站这套有自己的 URL scheme 与协议
 * （wbi 签名 / 分P / playurl），单独放便于维护与单测。
 *
 * URL scheme（内部约定，不出网）：
 *   bili://bangumi/<seasonId>        番剧（PGC）作品
 *   bili://ugc/<bvid>                用户上传（UGC）作品
 *   bili://ep/<epId>                 番剧的某一集
 *   bili://ugc/<bvid>/<cid>          UGC 的某一分P
 *
 * 三个入口对应 engine 的 searchOn / episodesOf / resolveVideo，
 * 返回结构与其它 factory 完全一致，所以追番页、番剧解析页、源选择器无需改动。
 */
const bili = require('./bilibili');
const config = require('./config');

const SCHEME = 'bili://';

/** 解析内部 URL → { kind, id, cid } */
function parseUrl(raw) {
    const s = String(raw || '').trim();
    if (!s.startsWith(SCHEME)) return null;
    const rest = s.slice(SCHEME.length);
    const seg = rest.split('/').filter(Boolean);
    if (!seg.length) return null;
    const kind = seg[0];
    if (kind === 'bangumi') return { kind: 'bangumi', id: Number(seg[1]) || 0, cid: 0 };
    if (kind === 'ep') return { kind: 'ep', id: Number(seg[1]) || 0, cid: 0 };
    if (kind === 'ugc') {
        return {
            kind: seg[2] ? 'ugc-ep' : 'ugc',
            id: String(seg[1] || ''),
            cid: Number(seg[2]) || 0
        };
    }
    return null;
}

/** 构造内部 URL（纯字符串拼，不出网，不受 URL 拼接限制影响） */
function makeUrl(kind, id, cid) {
    if (kind === 'bangumi') return SCHEME + 'bangumi/' + Number(id);
    if (kind === 'ep') return SCHEME + 'ep/' + Number(id);
    if (kind === 'ugc') return SCHEME + 'ugc/' + String(id);
    if (kind === 'ugc-ep') return SCHEME + 'ugc/' + String(id) + '/' + Number(cid);
    return '';
}

/**
 * 搜索：同时搜番剧（PGC）与用户上传（UGC）。
 * 两类结果混在一起按「番剧优先」排 —— 番剧有完整集列表，UGC 是投稿。
 * @returns {Promise<{items:Array, error:string, state:string}>}
 */
async function searchOn(source, keyword, opts = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) return { items: [], error: '缺少关键词', state: 'error' };
    const limit = Math.min(30, Math.max(1, Number(opts.limit) || 12));

    let pgc = [];
    let ugc = [];
    let pgcErr = '';
    let ugcErr = '';

    // 两个源并行；任一成功就算成功（B 站 API 偶发单侧风控）
    const [r1, r2] = await Promise.all([
        bili.searchBangumi(kw, { limit }).catch((e) => { pgcErr = e.message; return []; }),
        bili.searchUgc(kw, { limit }).catch((e) => { ugcErr = e.message; return []; })
    ]);
    pgc = r1;
    ugc = r2;

    const items = [];
    for (const it of pgc) {
        items.push({
            name: it.title,
            url: makeUrl('bangumi', it.seasonId),
            cover: it.cover,
            sourceId: source.id,
            sourceName: source.name,
            tier: source.tier,
            kind: 'web',
            badge: '番剧',
            remark: it.indexShow || (it.eps ? ('全 ' + it.eps + ' 集') : '')
        });
    }
    for (const it of ugc) {
        items.push({
            name: it.title,
            url: makeUrl('ugc', it.bvid),
            cover: it.cover,
            sourceId: source.id,
            sourceName: source.name,
            tier: source.tier,
            kind: 'web',
            badge: 'UP主',
            remark: [it.author, it.duration].filter(Boolean).join(' · ')
        });
    }

    if (!items.length) {
        const why = pgcErr || ugcErr || 'B站没有匹配结果';
        return { items: [], error: why, state: pgcErr && ugcErr ? 'error' : 'noResult' };
    }
    return { items, error: '', state: 'success' };
}

/**
 * 取剧集列表。
 *   bili://bangumi/<seasonId> → PGC 集列表（ep_id）
 *   bili://ugc/<bvid>         → UGC 分P（cid）
 */
async function episodesOf(source, detailUrl, opts = {}) {
    const u = parseUrl(detailUrl);
    if (!u) return { episodes: [], error: 'B站地址无法识别', state: 'error' };

    if (u.kind === 'bangumi') {
        let s;
        try { s = await bili.getSeason(u.id); }
        catch (e) { return { episodes: [], error: e.message, state: 'error' }; }
        const episodes = s.episodes.map((e, i) => ({
            name: (e.title ? ('第 ' + e.title + ' 集') : ('第 ' + (i + 1) + ' 集'))
                + (e.longTitle ? ' · ' + e.longTitle : '')
                + (e.badge ? ' [' + e.badge + ']' : ''),
            sort: Number(e.title) || (i + 1),
            url: makeUrl('ep', e.epId),
            channel: source.name,
            channelTier: source.tier,
            badge: e.badge || ''
        }));
        return {
            episodes,
            error: episodes.length ? '' : '该番剧暂无可播放集',
            state: episodes.length ? 'success' : 'noResult'
        };
    }

    if (u.kind === 'ugc') {
        let pages;
        try { pages = await bili.getPages(u.id); }
        catch (e) { return { episodes: [], error: e.message, state: 'error' }; }
        const episodes = pages.map((p, i) => ({
            name: p.title ? ('P' + p.page + ' · ' + p.title) : ('P' + p.page),
            sort: Number(p.page) || (i + 1),
            url: makeUrl('ugc-ep', u.id, p.cid),
            channel: source.name,
            channelTier: source.tier,
            badge: ''
        }));
        return {
            episodes,
            error: episodes.length ? '' : '该投稿没有分P',
            state: episodes.length ? 'success' : 'noResult'
        };
    }

    return { episodes: [], error: '该地址不是作品页', state: 'error' };
}

/**
 * 解析播放地址：拿 durl 合流 mp4，交给 /resolve 路由统一包成同源代理。
 * B 站播放 URL 带 e= 签名会过期，所以每次播放都要重新调 playurl。
 *
 * ★ 这里返回**原始 https 地址 + headers**，而不是自己包代理 ——
 *   /resolve 路由会用 newToken 统一处理（与其它 factory 一致），
 *   否则代理 URL 会被路由的「必须是 http(s)」检查拒掉。
 */
/** 默认画质：优先用户设置（config.bilibili.quality），否则 80 = 1080P。
 *  每次调用现读 config，设置页改完即时生效（config 是内存对象引用）。 */
function defaultQn() {
    try {
        const q = Number(config.bilibili && config.bilibili.quality);
        // B 站 qn：6=240P 16=360P 32=480P 64=720P 74=720P60 80=1080P
        //          112=1080P+ 116=1080P60 120=4K 125=HDR 126=杜比 127=8K
        if (Number.isFinite(q) && q >= 6 && q <= 127) return q;
    } catch (e) { /* 忽略 */ }
    return 80;
}

async function resolveVideo(source, episodeUrl, opts = {}) {
    const u = parseUrl(episodeUrl);
    if (!u) return { url: '', error: 'B站地址无法识别' };

    try {
        const qn = Number(opts.qn) || defaultQn();
        let play;
        if (u.kind === 'ep') {
            play = await bili.playPgc(u.id, { qn: qn });
        } else if (u.kind === 'ugc-ep') {
            play = await bili.playUgc(u.id, u.cid, { qn: qn });
        } else {
            return { url: '', error: '该地址不是单集页' };
        }
        return {
            url: play.url,
            headers: bili.streamHeaders(),
            cookie: bili.userCookie(),
            via: 'direct',
            quality: play.qualityName,
            format: play.format,
            error: ''
        };
    } catch (e) {
        return { url: '', error: e.message };
    }
}

module.exports = {
    SCHEME, parseUrl, makeUrl,
    searchOn, episodesOf, resolveVideo
};

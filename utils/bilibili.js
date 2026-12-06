'use strict';
/**
 * utils/bilibili.js —— B 站（bilibili.com）搜索 / 详情 / 播放地址
 * ------------------------------------------------------------------
 * 调研结论（2026-12-06 实测）：
 *
 *   | 能力 | 无登录（仅 buvid3） | 有 SESSDATA |
 *   |---|---|---|
 *   | 番剧搜索（PGC，wbi 签名） | ✅ | ✅ |
 *   | 用户上传搜索（UGC） | ✅ | ✅ |
 *   | PGC 播放（合流 mp4） | 360P | 1080P+ / 4K（会员番需大会员） |
 *   | UGC 播放（合流 mp4） | 720P | 1080P+ / 4K |
 *
 * 三个必须知道的点：
 *   1) **搜索不带 buvid3 会 412 banned** —— 先调 `/x/frontend/finger/spi` 拿 buvid3/buvid4；
 *   2) **番剧搜索（media_bangumi）要 wbi 签名** —— `/x/web-interface/wbi/search/type`
 *      需要 wimg 的 img_key + sub_key 重排出 mixinKey 再算 w_rid（B 站协议强制 MD5，
 *      这里不是安全用途，只是复现官方签名）；
 *   3) **播放要 fnval=1（durl 合流 mp4）** —— fnval=16 是 DASH，音视频分离（.m4s），
 *      项目播放器不支持 MSE 拼装；fnval=1 直接给 `video/mp4`，可以走现有 seg 代理。
 *
 * 防盗链：拉流必须带 `Referer: https://www.bilibili.com/`（实测 206 成功）；
 *         播放 URL 带 `e=` 签名会过期，所以**每次播放前都要重新调 playurl**。
 *
 * 登录态：复用项目既有的按 host 落盘机制（`host-bilibili.com.json`）——
 *         用户在设置里粘一次 SESSDATA，之后自动读。
 */
const crypto = require('crypto');
const { URL } = require('url');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const TIMEOUT = 12000;

/* B 站 wbi mixin 重排表（官方前端常量） */
const MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
    26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
    20, 34, 44, 52
];

/* ---- 进程内缓存 ---- */
const cache = {
    buvid: { at: 0, b3: '', b4: '' },
    wbi: { at: 0, imgKey: '', subKey: '' }
};
const BUVID_TTL = 12 * 3600 * 1000;
const WBI_TTL = 6 * 3600 * 1000;

/* ================= 登录态（复用 host cookie 存储） ================= */

/** 读用户配置的 B 站 cookie（host-bilibili.com.json）；没配返回空串 */
function userCookie() {
    try {
        const engine = require('./media-sources/engine');
        return engine.hostCookieHeader('bilibili.com') || '';
    } catch (e) { return ''; }
}

/** 是否已配置登录态（前端设置页用来显示「已登录 / 未登录」） */
function hasLogin() {
    const c = userCookie();
    return /SESSDATA=/.test(c);
}

/* ================= 基础请求 ================= */

function requestJson(url, opts = {}) {
    const headers = {
        'User-Agent': UA,
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Referer': REFERER
    };
    if (opts.cookie) headers.Cookie = opts.cookie;
    Object.assign(headers, opts.headers || {});
    return fetch(url, {
        headers,
        signal: AbortSignal.timeout(opts.timeout || TIMEOUT)
    }).then(async (r) => {
        if (!r.ok) throw new Error('B站 HTTP ' + r.status);
        const j = await r.json();
        /* allowCodes：/x/web-interface/nav 未登录返回 -101，但 data.wbi_img 仍然有效，
           取 wbi keys 必须放行这一类「非 0 但有数据」的响应。 */
        const allow = Array.isArray(opts.allowCodes) ? opts.allowCodes : [];
        if (j && Number(j.code) !== 0 && !allow.includes(Number(j.code))) {
            throw new Error('B站 ' + (j.message || ('code=' + j.code)));
        }
        return j;
    });
}

/* ================= buvid3 / buvid4 ================= */

async function getBuvid() {
    if (cache.buvid.b3 && Date.now() - cache.buvid.at < BUVID_TTL) return cache.buvid;
    try {
        const j = await requestJson('https://api.bilibili.com/x/frontend/finger/spi');
        const d = (j && j.data) || {};
        cache.buvid = { at: Date.now(), b3: String(d.b_3 || ''), b4: String(d.b_4 || '') };
    } catch (e) {
        // 拿不到就沿用旧值（哪怕是空的），搜索会退化但不应崩
        cache.buvid.at = Date.now();
    }
    return cache.buvid;
}

/** 基础 cookie：buvid3/buvid4 + 用户 SESSDATA（如果有） */
async function baseCookie() {
    const b = await getBuvid();
    const parts = [];
    if (b.b3) parts.push('buvid3=' + b.b3);
    if (b.b4) parts.push('buvid4=' + b.b4);
    const u = userCookie();
    if (u) parts.push(u);
    return parts.join('; ');
}

/* ================= wbi 签名 ================= */

function keyFromUrl(u) {
    const m = String(u || '').match(/\/([^/]+)\.(png|jpg|webp)$/i);
    return m ? m[1] : '';
}

function mixinKey(imgKey, subKey) {
    const raw = imgKey + subKey;
    return MIXIN_TAB.map((i) => raw[i] || '').join('').slice(0, 32);
}

/** B 站 wbi 协议强制 MD5（非安全用途，仅复现官方签名算法） */
function wbiMd5(s) {
    return crypto.createHash('md5').update(s).digest('hex');
}

async function getWbiKeys() {
    if (cache.wbi.imgKey && Date.now() - cache.wbi.at < WBI_TTL) return cache.wbi;
    try {
        const cookie = await baseCookie();
        // 未登录时 nav 返回 code=-101，但 wbi_img 在 data 里仍然有效 → 放行 -101
        const j = await requestJson('https://api.bilibili.com/x/web-interface/nav', {
            cookie, allowCodes: [-101]
        });
        const w = j && j.data && j.data.wbi_img;
        const imgKey = keyFromUrl(w && w.img_url);
        const subKey = keyFromUrl(w && w.sub_url);
        if (imgKey && subKey) cache.wbi = { at: Date.now(), imgKey, subKey };
    } catch (e) {
        cache.wbi.at = Date.now();
    }
    return cache.wbi;
}

/** 给参数加 wts + w_rid（返回 query string） */
function signedQuery(params, mk) {
    const p = Object.assign({}, params, { wts: String(Math.floor(Date.now() / 1000)) });
    const qs = Object.keys(p).sort().map((k) => {
        const v = String(p[k]).replace(/[!'()*]/g, '');
        return encodeURIComponent(k) + '=' + encodeURIComponent(v);
    }).join('&');
    return qs + '&w_rid=' + wbiMd5(qs + mk);
}

/* ================= 搜索 ================= */

function cleanKw(raw) {
    return String(raw || '')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
}

const stripTags = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/**
 * 搜番剧（PGC，B 站自己买的）。
 * ★ 走 wbi 签名接口；不带 buvid3 会 412，不带 wbi 会返回空。
 * @returns {Promise<Array<{seasonId, mediaId, title, cover, eps, typeName, indexShow}>>}
 */
async function searchBangumi(keyword, opt = {}) {
    const kw = cleanKw(keyword);
    if (!kw) return [];
    const w = await getWbiKeys();
    if (!w.imgKey || !w.subKey) throw new Error('B站 wbi 签名不可用');
    const qs = signedQuery({ search_type: 'media_bangumi', keyword: kw, page: 1 }, mixinKey(w.imgKey, w.subKey));
    const j = await requestJson('https://api.bilibili.com/x/web-interface/wbi/search/type?' + qs, {
        cookie: await baseCookie()
    });
    const list = (j.data && Array.isArray(j.data.result)) ? j.data.result : [];
    const limit = Math.min(30, Math.max(1, Number(opt.limit) || 12));
    return list.slice(0, limit).map((it) => ({
        seasonId: Number(it.season_id) || 0,
        mediaId: Number(it.media_id) || 0,
        title: stripTags(it.title),
        cover: String(it.cover || '').replace(/^\/\//, 'https://'),
        eps: Number(it.ep_size) || 0,
        typeName: String(it.season_type_name || ''),
        indexShow: String(it.index_show || '')
    })).filter((x) => x.seasonId > 0 && x.title);
}

/**
 * 搜用户上传（UGC）。
 * 用户上传的往往是「全集」投稿（如「【和没有信徒的女神大人】全12话 超清中字」），
 * 所以播放时要先取分P，多集就在分P 里。
 */
async function searchUgc(keyword, opt = {}) {
    const kw = cleanKw(keyword);
    if (!kw) return [];
    const j = await requestJson(
        'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword='
        + encodeURIComponent(kw) + '&page=1',
        { cookie: await baseCookie() }
    );
    const list = (j.data && Array.isArray(j.data.result)) ? j.data.result : [];
    const limit = Math.min(30, Math.max(1, Number(opt.limit) || 12));
    return list.slice(0, limit).map((it) => ({
        bvid: String(it.bvid || ''),
        aid: Number(it.aid) || 0,
        title: stripTags(it.title),
        cover: String(it.pic || '').replace(/^\/\//, 'https://'),
        author: String(it.author || ''),
        duration: String(it.duration || ''),
        play: Number(it.play) || 0,
        pubdate: Number(it.pubdate) || 0
    })).filter((x) => x.bvid && x.title);
}

/* ================= 详情 ================= */

/** 番剧详情：返回集列表（ep_id / 标题 / 是否会员） */
async function getSeason(seasonId) {
    const sid = Number(seasonId);
    if (!sid) throw new Error('seasonId 非法');
    const j = await requestJson('https://api.bilibili.com/pgc/view/web/season?season_id=' + sid, {
        cookie: await baseCookie()
    });
    const r = j.result || {};
    const episodes = (r.episodes || []).map((e) => ({
        epId: Number(e.id) || 0,
        title: String(e.title || ''),
        longTitle: String(e.long_title || ''),
        cover: String(e.cover || '').replace(/^\/\//, 'https://'),
        // badge: 会员/付费标记（"会员" / "付费" / ""）
        badge: String(e.badge || ''),
        duration: Number(e.duration) || 0
    })).filter((e) => e.epId > 0);
    return {
        seasonId: Number(r.season_id) || sid,
        title: String(r.title || ''),
        cover: String(r.cover || '').replace(/^\/\//, 'https://'),
        overview: String(r.evaluate || ''),
        // payment.price === 0 表示免费；但有 badge 的集仍可能是会员专享
        pay: Number(r.payment && r.payment.price) || 0,
        episodes
    };
}

/** UGC 分P 列表 */
async function getPages(bvid) {
    const bv = String(bvid || '').trim();
    if (!/^BV[0-9A-Za-z]+$/.test(bv)) throw new Error('bvid 非法');
    const j = await requestJson('https://api.bilibili.com/x/player/pagelist?bvid=' + encodeURIComponent(bv), {
        cookie: await baseCookie()
    });
    const list = Array.isArray(j.data) ? j.data : [];
    return list.map((p) => ({
        cid: Number(p.cid) || 0,
        page: Number(p.page) || 0,
        title: String(p.part || ''),
        duration: Number(p.duration) || 0
    })).filter((p) => p.cid > 0);
}

/* ================= 播放地址 ================= */

const QN_NAME = { 120: '4K', 116: '1080P60', 112: '1080P+', 80: '1080P', 74: '720P60', 64: '720P', 32: '480P', 16: '360P' };

/** 从 playurl 响应里取第一条 durl（合流 mp4）；没有 durl 返回 null */
function pickDurl(data) {
    const d = data || {};
    if (Array.isArray(d.durl) && d.durl.length && d.durl[0].url) {
        return { url: String(d.durl[0].url), quality: Number(d.quality) || 0, format: String(d.format || '') };
    }
    return null;
}

/**
 * PGC 番剧播放地址（fnval=1 合流 mp4）。
 * @returns {Promise<{url, quality, qualityName, format, isVipOnly}>}
 */
async function playPgc(epId, opt = {}) {
    const id = Number(epId);
    if (!id) throw new Error('epId 非法');
    const qn = Number(opt.qn) || 80;
    const j = await requestJson(
        'https://api.bilibili.com/pgc/player/web/playurl?ep_id=' + id
        + '&qn=' + qn + '&fnval=1&fnver=0&fourk=0&platform=pc',
        { cookie: await baseCookie() }
    );
    const r = j.result || j.data || {};
    const picked = pickDurl(r);
    if (!picked) {
        throw new Error('B站未返回可播放地址（该集可能需要大会员，或地区限制）');
    }
    return {
        url: picked.url,
        quality: picked.quality,
        qualityName: QN_NAME[picked.quality] || String(picked.quality),
        format: picked.format,
        // 番剧库整体是否付费（price>0）；单集 badge 由调用方从 getSeason 拿到
        isVipOnly: Number(r.payment && r.payment.price) > 0
    };
}

/**
 * UGC 播放地址（fnval=1 合流 mp4）。
 * @returns {Promise<{url, quality, qualityName, format}>}
 */
async function playUgc(bvid, cid, opt = {}) {
    const bv = String(bvid || '').trim();
    const c = Number(cid);
    if (!/^BV[0-9A-Za-z]+$/.test(bv)) throw new Error('bvid 非法');
    if (!c) throw new Error('cid 非法');
    const qn = Number(opt.qn) || 80;
    const j = await requestJson(
        'https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bv)
        + '&cid=' + c + '&qn=' + qn + '&fnval=1&fnver=0&fourk=0',
        { cookie: await baseCookie() }
    );
    const picked = pickDurl(j.data || {});
    if (!picked) throw new Error('B站未返回可播放地址');
    return {
        url: picked.url,
        quality: picked.quality,
        qualityName: QN_NAME[picked.quality] || String(picked.quality),
        format: picked.format
    };
}

/** 播放需要的请求头（seg 代理会用 token 存下来） */
function streamHeaders() {
    return { 'User-Agent': UA, 'Referer': REFERER, 'Origin': 'https://www.bilibili.com' };
}

module.exports = {
    UA, REFERER, QN_NAME,
    hasLogin, userCookie, baseCookie,
    searchBangumi, searchUgc,
    getSeason, getPages,
    playPgc, playUgc,
    streamHeaders,
    // 纯函数，供单测
    cleanKw, mixinKey, signedQuery, keyFromUrl, pickDurl
};

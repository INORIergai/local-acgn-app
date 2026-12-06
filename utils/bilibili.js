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

/** 把 playurl/详情里常见的 `//i0.hdslb.com/...` 补成 https */
function httpsPic(u) {
    return String(u || '').replace(/^\/\//, 'https://');
}

/**
 * 搜影视（PGC：电影 / 电视剧 / 纪录片 / 综艺）（v6.9.31）
 * ------------------------------------------------------------------
 * ★ search_type=media_ft 就是「影视」，对应 season_type：
 *   2=电影 3=纪录片 5=电视剧 7=综艺
 * 而 media_bangumi 是 1=番剧 4=国创。两者字段结构一致，所以共用一套映射。
 *
 * 注意：media_ft / media_bangumi 在短时间高频请求时会偶发返回 0 条（风控），
 * 这不是「真的没有」，调用方要做重试/降级，不能把空结果永久缓存。
 */
async function searchFt(keyword, opt = {}) {
    const kw = cleanKw(keyword);
    if (!kw) return [];
    const w = await getWbiKeys();
    if (!w.imgKey || !w.subKey) throw new Error('B站 wbi 签名不可用');
    const page = Math.max(1, Number(opt.page) || 1);
    const qs = signedQuery({ search_type: 'media_ft', keyword: kw, page: page }, mixinKey(w.imgKey, w.subKey));
    const j = await requestJson('https://api.bilibili.com/x/web-interface/wbi/search/type?' + qs, {
        cookie: await baseCookie()
    });
    const list = (j.data && Array.isArray(j.data.result)) ? j.data.result : [];
    const limit = Math.min(30, Math.max(1, Number(opt.limit) || 18));
    return list.slice(0, limit).map((it) => ({
        seasonId: Number(it.season_id) || Number(it.pgc_season_id) || 0,
        mediaId: Number(it.media_id) || 0,
        title: stripTags(it.title),
        originalTitle: stripTags(it.org_title || ''),
        cover: httpsPic(it.cover),
        areas: String(it.areas || ''),
        styles: String(it.styles || ''),
        staff: String(it.staff || ''),
        cv: String(it.cv || ''),
        desc: String(it.desc || ''),
        // season_type: 2 电影 / 3 纪录片 / 5 电视剧 / 7 综艺
        seasonType: Number(it.season_type) || 0,
        typeName: String(it.season_type_name || ''),
        eps: Number(it.ep_size) || 0,
        pubtime: Number(it.pubtime) || 0,
        score: Number(it.media_score && it.media_score.score) || 0,
        scoreCount: Number(it.media_score && it.media_score.user_count) || 0,
        badges: Array.isArray(it.badges) ? it.badges.map((b) => String(b && b.text || '')).filter(Boolean) : [],
        gotoUrl: String(it.goto_url || ''),
        indexShow: String(it.index_show || ''),
    })).filter((x) => x.seasonId > 0 && x.title);
}

/**
 * PGC 索引 / 筛选（v6.9.31）——这是「影视库」语义的关键
 * ------------------------------------------------------------------
 * 与搜索不同，这个接口支持 地区/类型/年份/付费/排序，等价于 B 站官方索引页。
 *
 * @param {object} o
 *   seasonType  1番剧 2电影 3纪录片 4国创 5电视剧 7综艺（必填）
 *   page/pageSize
 *   area        地区代码（见 AREA_MAP），可逗号分隔
 *   styleId     类型代码（剧情=10050 等；用 conditions() 取，别硬编码）
 *   year        番剧/国创用 year=[2024,2025)
 *   releaseDate 电影/电视剧/纪录片用 [2024-01-01 00:00:00,2025-01-01 00:00:00)
 *   seasonStatus 1免费 2,6付费 4,6大会员
 *   order       0更新时间 1弹幕 2播放 3追剧 4评分 5开播 6上映
 *   sort        0降序 1升序
 */
async function getIndex(o = {}) {
    const st = Number(o.seasonType);
    if (!st) throw new Error('seasonType 必填');
    const p = new URLSearchParams();
    p.set('season_type', String(st));
    // ★ type=1 必传，否则 condition 接口返回 -400；result 也保持一致
    p.set('type', '1');
    p.set('page', String(Math.max(1, Number(o.page) || 1)));
    p.set('pagesize', String(Math.min(50, Math.max(1, Number(o.pageSize) || 20))));
    if (o.area) p.set('area', String(o.area));
    if (o.styleId) p.set('style_id', String(o.styleId));
    if (o.year) p.set('year', String(o.year));
    if (o.releaseDate) p.set('release_date', String(o.releaseDate));
    if (o.seasonStatus) p.set('season_status', String(o.seasonStatus));
    if (o.order !== undefined) p.set('order', String(o.order));
    if (o.sort !== undefined) p.set('sort', String(o.sort));
    if (o.seasonVersion) p.set('season_version', String(o.seasonVersion));

    const url = 'https://api.bilibili.com/pgc/season/index/result?' + p.toString();
    /* ★ 短时间连打多个 season_type 会被风控返回空 list（但 code 仍是 0、total 仍是真实值）。
       实测：串行连查 6 个类型时，第 7 类「综艺」偶发 items=0 而 total=600。
       所以看到 total>0 但 list 为空时重试一次（退避 600ms）。 */
    let last = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        const j = await requestJson(url, { cookie: await baseCookie() });
        const d = j.data || {};
        const list = Array.isArray(d.list) ? d.list : [];
        const total = Number(d.total) || 0;
        last = { d, list, total };
        if (list.length || total === 0) break;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 600));
    }
    const d = last ? last.d : {};
    const list = last ? last.list : [];
    return {
        total: Number(d.total) || 0,
        hasMore: !!d.has_next || (Number(d.total) || 0) > ((Number(o.page) || 1) * (Number(o.pageSize) || 20)),
        items: list.map((it) => ({
            seasonId: Number(it.season_id) || 0,
            mediaId: Number(it.media_id) || 0,
            title: stripTags(it.title || ''),
            subTitle: stripTags(it.subTitle || ''),
            cover: httpsPic(it.cover),
            seasonType: Number(it.season_type) || st,
            indexShow: String(it.index_show || ''),
            badge: String(it.badge || ''),
            score: Number(it.score) || 0,
            isFinish: Number(it.is_finish) || 0,
            firstEpId: Number(it.first_ep && it.first_ep.ep_id) || 0,
            link: String(it.link || ''),
        })).filter((x) => x.seasonId > 0 && x.title),
    };
}

/** 索引筛选选项（缓存 6 小时；不传 type=1 会 -400） */
const _condCache = new Map();
async function getIndexConditions(seasonType) {
    const st = Number(seasonType);
    if (!st) throw new Error('seasonType 必填');
    const hit = _condCache.get(st);
    if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.data;
    const j = await requestJson(
        'https://api.bilibili.com/pgc/season/index/condition?season_type=' + st + '&type=1',
        { cookie: await baseCookie() }
    );
    const d = j.data || {};
    const filters = (Array.isArray(d.filter) ? d.filter : []).map((f) => ({
        field: String(f.field || ''),
        name: String(f.name || ''),
        values: (Array.isArray(f.values) ? f.values : []).map((v) => ({
            keyword: String(v.keyword || ''),
            name: String(v.name || ''),
        })),
    }));
    const data = { seasonType: st, filters: filters };
    _condCache.set(st, { at: Date.now(), data: data });
    return data;
}

/**
 * 番剧/影视详情（完整版，v6.9.31）
 * ------------------------------------------------------------------
 * 相比 getSeason 多返回：评分/地区/类型/演职员/开播信息/多季/权限，
 * 并给每集补 showTitle / sectionType / aid / bvid / cid。
 *
 * ★ 只保留 section_type===0 的正片；花絮/相关视频在 section[] 里。
 * ★ 电影常有「普通话/方言」多个 ep，调用方要选默认（episodes[0] 或 first_ep）。
 */
async function getSeasonFull(seasonIdOrOpts) {
    let qs;
    let sid = 0;
    if (typeof seasonIdOrOpts === 'object' && seasonIdOrOpts) {
        if (seasonIdOrOpts.epId) {
            qs = 'ep_id=' + Number(seasonIdOrOpts.epId);
        } else {
            sid = Number(seasonIdOrOpts.seasonId) || 0;
            if (!sid) throw new Error('seasonId 非法');
            qs = 'season_id=' + sid;
        }
    } else {
        sid = Number(seasonIdOrOpts) || 0;
        if (!sid) throw new Error('seasonId 非法');
        qs = 'season_id=' + sid;
    }
    const j = await requestJson('https://api.bilibili.com/pgc/view/web/season?' + qs, {
        cookie: await baseCookie()
    });
    const r = j.result || {};
    const allEps = (Array.isArray(r.episodes) ? r.episodes : []);
    const episodes = allEps
        // section_type 0 = 正片；非 0 是花絮/预告/相关视频
        .filter((e) => Number(e.section_type || 0) === 0)
        .map((e) => ({
            epId: Number(e.id) || 0,
            aid: Number(e.aid) || 0,
            bvid: String(e.bvid || ''),
            cid: Number(e.cid) || 0,
            title: String(e.title || ''),
            longTitle: String(e.long_title || ''),
            showTitle: String(e.show_title || e.long_title || e.title || ''),
            cover: httpsPic(e.cover),
            badge: String(e.badge || ''),
            // duration 是毫秒
            duration: Number(e.duration) || 0,
            pubTime: Number(e.pub_time) || 0,
            sectionType: Number(e.section_type) || 0,
        }))
        .filter((e) => e.epId > 0);

    const pub = r.publish || {};
    return {
        seasonId: Number(r.season_id) || sid,
        mediaId: Number(r.media_id) || 0,
        title: String(r.title || r.season_title || ''),
        // jp_title/alias 实测经常为空，原名建议从搜索结果的 org_title 取
        originalTitle: String(r.jp_title || ''),
        cover: httpsPic(r.cover),
        bkgCover: httpsPic(r.bkg_cover),
        overview: String(r.evaluate || ''),
        areas: (Array.isArray(r.areas) ? r.areas : []).map((a) => String(a && a.name || '')).filter(Boolean),
        styles: (Array.isArray(r.styles) ? r.styles : []).map(String),
        actors: String(r.actors || ''),
        staff: String(r.staff || ''),
        score: Number(r.rating && r.rating.score) || 0,
        scoreCount: Number(r.rating && r.rating.count) || 0,
        isFinish: Number(pub.is_finish) || 0,
        pubTime: String(pub.pub_time || ''),
        pubTimeShow: String(pub.pub_time_show || ''),
        // rights.is_preview=1 表示整季含会员/试看内容
        isPreviewSeason: Number(r.rights && r.rights.is_preview) || 0,
        total: Number(r.total),
        // 多季导航（不要自动全导入：柯南有几十季）
        seasons: (Array.isArray(r.seasons) ? r.seasons : []).map((s) => ({
            seasonId: Number(s.season_id) || 0,
            title: String(s.season_title || s.title || ''),
            cover: httpsPic(s.cover),
        })).filter((s) => s.seasonId > 0),
        // 花絮/相关视频（不是正片，单独给出）
        sections: (Array.isArray(r.section) ? r.section : []).map((s) => ({
            title: String(s.title || ''),
            type: Number(s.type) || 0,
            count: Array.isArray(s.episodes) ? s.episodes.length : 0,
        })),
        episodes: episodes,
    };
}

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
 * 判断返回的是不是「试看片段」（v6.9.31）
 * ------------------------------------------------------------------
 * 大会员内容在未登录/非会员时，playurl 仍返回 code=0 + 一个 durl，
 * 但 is_preview=1，且 durl[0].length（毫秒）只有 3~6 分钟。
 * 原实现只判断「有没有 durl」，于是会员集静默播 3 分钟就断 —— 用户以为播放器坏了。
 *
 * 双判据：is_preview==1 或 分段总长 < 完整时长 * 0.95（后者兜住 is_preview 缺失）。
 */
function detectPreview(r) {
    const data = r || {};
    const fullMs = Number(data.timelength) || 0;
    const segMs = Array.isArray(data.durl)
        ? data.durl.reduce((n, d) => n + (Number(d && d.length) || 0), 0)
        : 0;
    const byFlag = Number(data.is_preview) === 1;
    const byLength = fullMs > 0 && segMs > 0 && segMs < fullMs * 0.95;
    return {
        isPreview: !!(byFlag || byLength),
        previewMs: (byFlag || byLength) ? segMs : 0,
        fullMs: fullMs,
    };
}

/**
 * PGC 番剧/影视播放地址（fnval=1 合流 mp4）。
 * @returns {Promise<{url, quality, qualityName, format, isPreview, previewMs, fullMs, acceptQuality}>}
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
    const pv = detectPreview(r);
    return {
        url: picked.url,
        quality: picked.quality,
        qualityName: QN_NAME[picked.quality] || String(picked.quality),
        format: picked.format,
        // 试看标记要一路透传到前端，否则用户不知道「为什么只有 3 分钟」
        isPreview: pv.isPreview,
        previewMs: pv.previewMs,
        fullMs: pv.fullMs,
        acceptQuality: Array.isArray(r.accept_quality) ? r.accept_quality : [],
        /* 备注：payment.price 对大会员内容也是 0（实测），不能用它判断付费。
           保持字段存在只为兼容旧调用方。 */
        isVipOnly: false
    };
}

/**
 * UGC 播放地址（fnval=1 合流 mp4）。
 * @returns {Promise<{url, quality, qualityName, format, isPreview, previewMs, fullMs}>}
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
    const data = j.data || {};
    const picked = pickDurl(data);
    if (!picked) throw new Error('B站未返回可播放地址');
    const pv = detectPreview(data);
    return {
        url: picked.url,
        quality: picked.quality,
        qualityName: QN_NAME[picked.quality] || String(picked.quality),
        format: picked.format,
        isPreview: pv.isPreview,
        previewMs: pv.previewMs,
        fullMs: pv.fullMs,
        acceptQuality: Array.isArray(data.accept_quality) ? data.accept_quality : []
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
    searchFt, getIndex, getIndexConditions,
    getSeason, getSeasonFull, getPages,
    playPgc, playUgc,
    streamHeaders,
    // 纯函数，供单测
    cleanKw, mixinKey, signedQuery, keyFromUrl, pickDurl, detectPreview
};

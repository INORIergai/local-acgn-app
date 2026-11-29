/**
 * MacCMS（苹果 CMS / 苹果cms v10）JSON 接口解析层（v6.9.9）
 * ------------------------------------------------------------------
 * 这是「追剧」页的源适配核心，纯函数、不碰网络，方便单测与复用。
 *
 * 协议（TVBox 生态的事实标准，见 docs/reports/multisource-drama-research-2026-11-30.md）：
 *   搜索   GET {api}?ac=detail&wd=<关键词>&pg=<页>
 *   详情   GET {api}?ac=detail&ids=<vod_id>
 *   分集   vod_play_from / vod_play_url 两个平行字符串：
 *            线路之间用 $$$ 分隔
 *            同线路内集之间用 # 分隔
 *            每集「名称$播放值」，只按第一个 $ 切
 *
 * 为什么只做 type=1（JSON）：
 *   TVBox 的 Spider（JAR/JS/Python）需要四套运行时，对 Electron 应用是不可接受
 *   的安全与维护负担；MacCMS JSON 接口协议稳定、字段统一，头部项目 LibreTV
 *   导入 TVBox 配置时也只收 type=1。
 */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 视频直链后缀（命中即认为可以直接播，不需要网页嗅探） */
const DIRECT_RE = /\.(m3u8|mp4|mkv|flv|mpd|ts)(\?|$)/i;

function isDirectVideo(url) {
    return DIRECT_RE.test(String(url || ''));
}

/**
 * 构造搜索地址。
 * @param {string} api   形如 https://host/api.php/provide/vod
 * @param {string} kw    关键词（只进 query）
 * @param {number} page  页码（1 起）
 * @param {object} opt   { ac: 'detail'|'videolist', param: 'wd', pageParam: 'pg', extend: '' }
 */
function buildSearchUrl(api, kw, page, opt) {
    const o = opt || {};
    const u = new URL(String(api));
    u.searchParams.set('ac', o.ac || 'detail');
    u.searchParams.set(o.param || 'wd', String(kw || ''));
    const pg = Math.max(1, Number(page) || 1);
    if (pg > 1) u.searchParams.set(o.pageParam || 'pg', String(pg));
    if (o.extend) u.searchParams.set('extend', String(o.extend));
    return u.href;
}

/** 构造详情地址（ids 支持逗号分隔批量） */
function buildDetailUrl(api, ids) {
    const u = new URL(String(api));
    u.searchParams.set('ac', 'detail');
    u.searchParams.set('ids', String(ids || ''));
    return u.href;
}

/** 构造分类列表地址（首页/分类页用） */
function buildListUrl(api, opt) {
    const o = opt || {};
    const u = new URL(String(api));
    u.searchParams.set('ac', o.ac || 'detail');
    if (o.typeId) u.searchParams.set('t', String(o.typeId));
    const pg = Math.max(1, Number(o.page) || 1);
    if (pg > 1) u.searchParams.set(o.pageParam || 'pg', String(pg));
    return u.href;
}

/**
 * 解析列表/搜索响应。
 * @returns {{ok:boolean, items:Array, page:number, pageCount:number, total:number, error:string}}
 */
function parseList(json) {
    const out = { ok: false, items: [], page: 1, pageCount: 1, total: 0, error: '' };
    if (!json || typeof json !== 'object') {
        out.error = '接口没有返回 JSON';
        return out;
    }
    /* MacCMS 成功码是 1；也有源用 200。list 为 null 表示「查无结果」，不是错误。 */
    const code = json.code;
    if (code !== undefined && code !== 1 && code !== 200) {
        out.error = String(json.msg || ('接口返回 code=' + code));
        return out;
    }
    const list = Array.isArray(json.list) ? json.list : [];
    out.ok = true;
    out.page = Number(json.page) || 1;
    out.pageCount = Number(json.pagecount) || 1;
    out.total = Number(json.total) || list.length;
    out.items = list.map((it) => ({
        vodId: String(it.vod_id || ''),
        name: String(it.vod_name || '').trim(),
        pic: String(it.vod_pic || ''),
        typeName: String(it.type_name || ''),
        year: String(it.vod_year || ''),
        area: String(it.vod_area || ''),
        remarks: String(it.vod_remarks || ''),
        actor: String(it.vod_actor || ''),
        director: String(it.vod_director || ''),
        content: String(it.vod_content || ''),
        updatedAt: String(it.vod_time || ''),
        playFrom: String(it.vod_play_from || ''),
        playUrl: String(it.vod_play_url || ''),
    })).filter((it) => it.name && it.vodId);
    return out;
}

/**
 * 解析播放串。
 *
 * @param {string} playFrom  vod_play_from（$$$ 分隔）
 * @param {string} playUrl   vod_play_url（$$$ 分隔线路，# 分集，$ 分名称/地址）
 * @returns {Array<{channel:string, channelIndex:number, name:string, url:string, direct:boolean}>}
 */
function parsePlayUrl(playFrom, playUrl) {
    const urlGroups = String(playUrl || '').split('$$$');
    const fromGroups = String(playFrom || '').split('$$$');
    const out = [];
    urlGroups.forEach((group, gi) => {
        const raw = String(group || '').trim();
        if (!raw) return;
        /* 线路名可能为空（部分源不填 vod_play_from），补一个默认名，
           否则前端会出现「空线路」无法选择。 */
        const channel = String(fromGroups[gi] || '').trim() || ('线路' + (gi + 1));
        const parts = raw.split('#');
        parts.forEach((part, pi) => {
            const seg = String(part || '').trim();
            if (!seg) return;
            /* 只按第一个 $ 切：集名里可能带 $，URL 里也可能带 $ */
            const cut = seg.indexOf('$');
            let name = '';
            let url = '';
            if (cut >= 0) {
                name = seg.slice(0, cut).trim();
                url = seg.slice(cut + 1).trim();
            } else {
                url = seg;   // 没有 $ 时整串就是播放值
            }
            if (!/^https?:\/\//i.test(url)) return;   // 非 http 播放值（自定义协议）直接跳过
            out.push({
                channel,
                channelIndex: gi,
                name: name || String(pi + 1).padStart(2, '0'),
                url,
                direct: isDirectVideo(url),
            });
        });
    });
    return out;
}

/**
 * 从分集里挑一条默认线路：
 *   1) 优先「全部是直链且含 m3u8」的线路（最稳，能直接播）
 *   2) 其次任意含 m3u8 的线路
 *   3) 再次直链线路
 *   4) 最后第一条
 * 返回该线路的集数组（按 channel 分组后的第一条）。
 */
function pickBestChannel(episodes) {
    if (!Array.isArray(episodes) || !episodes.length) return [];
    const groups = new Map();
    episodes.forEach((e) => {
        if (!groups.has(e.channel)) groups.set(e.channel, []);
        groups.get(e.channel).push(e);
    });
    const list = Array.from(groups.values());
    const allM3u8 = list.find((g) => g.every((e) => /\.m3u8(\?|$)/i.test(e.url)));
    if (allM3u8) return allM3u8;
    const someM3u8 = list.find((g) => g.some((e) => /\.m3u8(\?|$)/i.test(e.url)));
    if (someM3u8) return someM3u8;
    const direct = list.find((g) => g.every((e) => e.direct));
    if (direct) return direct;
    return list[0];
}

/**
 * 把列表项转成我们 series-online 期望的搜索条目。
 * url 用「详情接口地址」，episodesOf 再按 vodId 取分集。
 */
function toSearchItem(it, api) {
    return {
        name: it.name,
        url: buildDetailUrl(api, it.vodId),
        cover: it.pic,
        latest: it.remarks || it.updatedAt || '',
        author: it.actor || it.director || '',
        vodId: it.vodId,
        typeName: it.typeName,
        year: it.year,
        area: it.area,
        remarks: it.remarks,
        overview: it.content,
        api,
    };
}

/** 默认请求头（多数 MacCMS 源不校验 Referer，少数校验，带上更稳） */
function defaultHeaders(referer) {
    const h = { 'User-Agent': UA, Accept: 'application/json, text/plain, */*' };
    if (referer) h.Referer = referer;
    return h;
}

module.exports = {
    UA,
    isDirectVideo,
    buildSearchUrl,
    buildDetailUrl,
    buildListUrl,
    parseList,
    parsePlayUrl,
    pickBestChannel,
    toSearchItem,
    defaultHeaders,
};

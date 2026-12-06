'use strict';
/**
 * utils/cycanime-search.js —— 追番页「在线番剧库」搜索 · 次元城源
 * ------------------------------------------------------------------
 * 为什么加这个源（2026-12-06 用户实测）：
 *   追番搜索原来只走 Bangumi，本机 bgm.tv 常超时，且 Bangumi 对当季新番收录不全，
 *   于是「次元城网站能搜到的番，应用里搜不到」。
 *   次元城（cycani.org）本来就是追番主源（周表 / 导入 / 封面都用它），
 *   它的搜索接口中文标题最全 —— 实测「和没有信徒的女神大人」精确命中。
 *
 * 端点（实测，2026-12-06）：
 *   GET https://www.cycani.org/api/videos/search?q=<kw>&page=1&page_size=24
 *   → { code:0, data:{ list:[{video_id,title,cover_url,score,total,year,area,remarks,...}], pager } }
 *
 * 安全边界：
 *   · 端点写死字面量，不接受任何外部 URL（无 SSRF 面）；
 *   · 关键词只进 query（`new URL` + `searchParams.set`），不参与字符串拼接；
 *   · 必须带次元城前端同款 headers（X-App-Name 等），否则站点返回 403。
 */
const config = require('./config');
const { ProxyAgent } = require('undici');

const ENDPOINT = 'https://www.cycani.org/api/videos/search';
const KW_MAX = 60;
const TIMEOUT = 9000;

const CYC_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept': 'application/json',
    'X-App-Name': 'cyc_web',
    'X-Time-Zone': 'Asia/Shanghai',
    'X-App-Version': 'cycweb'
};

/* 代理/直连双路：与 acg-calendar / bangumi-search 同构。
   次元城本机直连可达，但配置了代理时先走代理（用户可能全局走代理）。 */
let _proxyAgent = null;
function candidateDispatchers() {
    const px = config.network && config.network.proxyServer;
    const list = [];
    if (px) {
        try {
            if (!_proxyAgent) _proxyAgent = new ProxyAgent(px);
            list.push(_proxyAgent);
        } catch (e) { /* 代理串坏就只走直连 */ }
    }
    list.push(undefined);
    return list;
}

/** 收敛关键词：去控制字符、限长 */
function cleanKeyword(raw) {
    return String(raw || '')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, KW_MAX);
}

/** 构造搜索 URL（端点写死，关键词只进 searchParams） */
function buildSearchUrl(kw, page, pageSize) {
    const u = new URL(ENDPOINT);
    u.searchParams.set('q', kw);
    u.searchParams.set('page', String(Math.max(1, Number(page) || 1)));
    u.searchParams.set('page_size', String(Math.min(30, Math.max(1, Number(pageSize) || 24))));
    return u.href;
}

async function fetchJson(url, timeoutMs) {
    let lastErr = null;
    for (const dispatcher of candidateDispatchers()) {
        try {
            const res = await fetch(url, {
                headers: CYC_HEADERS,
                ...(dispatcher ? { dispatcher } : {}),
                signal: AbortSignal.timeout(timeoutMs)
            });
            if (!res.ok) throw new Error('次元城 HTTP ' + res.status);
            return await res.json();
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('请求失败');
}

/**
 * 搜次元城。
 * @param {string} keyword
 * @param {{limit?:number, timeout?:number}} [opt]
 * @returns {Promise<Array<{cycId:number,title,cover,score,totalEps,year,area,remarks,zoneId}>>}
 */
async function search(keyword, opt = {}) {
    const kw = cleanKeyword(keyword);
    if (!kw) return [];
    const limit = Math.min(30, Math.max(1, Number(opt.limit) || 12));
    const url = buildSearchUrl(kw, 1, Math.max(limit, 12));
    const j = await fetchJson(url, Number(opt.timeout) || TIMEOUT);
    if (!j || Number(j.code) !== 0) {
        throw new Error('次元城返回 code=' + (j && j.code));
    }
    const list = (j.data && Array.isArray(j.data.list)) ? j.data.list : [];
    const out = [];
    const seen = new Set();
    for (const v of list) {
        if (!v || !v.video_id) continue;
        const title = String(v.title || '').trim();
        if (!title) continue;
        const key = String(v.video_id);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
            cycId: Number(v.video_id),
            title,
            cover: String(v.cover_url || ''),
            score: Number(v.score) || 0,
            totalEps: Number(v.total) || 0,
            year: String(v.year || ''),
            area: String(v.area || ''),
            remarks: String(v.remarks || ''),
            zoneId: Number(v.zone_id) || 0
        });
        if (out.length >= limit) break;
    }
    return out;
}

module.exports = { search, cleanKeyword, buildSearchUrl, ENDPOINT };

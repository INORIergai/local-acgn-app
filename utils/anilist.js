/**
 * utils/anilist.js —— AniList 关系链（D5.2）
 * ------------------------------------------------------------------
 * 用途：给「追番关系图」提供**权威**的作品关系（续作/前传/番外/改编/衍生），
 * 替代原来只靠标题互含猜测的做法（后者分不清「同季」「续作」「同名不同作」）。
 *
 * 安全边界：
 *   · 端点是**写死的字面量** `https://graphql.anilist.co`，不接受任何外部 URL，
 *     因此没有 SSRF 面（与计划书 D5.2 一致）。
 *   · variables 只放 AniList 的 Int 变量，值经 Number() + 范围校验后才发出。
 *   · 代理优先、失败直连重试（与 acg-rank.js anilistQuery 同构：本机代理常被 AniList 风控）。
 *
 * 缓存：6h 内存缓存（AniList 限流敏感；关系链几乎不变，缓存可以更久）。
 */
'use strict';

const ENDPOINT = 'https://graphql.anilist.co';
const UA = 'CinemaVault/1.0 (local app)';
const TTL = 6 * 60 * 60 * 1000;

const cache = new Map();   // anilistId → { at, data }

/* 只取关系图真正用得到的字段；relationType(version:2) 才是新版枚举
   （不带 version 时 SEQUEL/PREQUEL 会退化成旧的 OTHER）。 */
const RELATIONS_QUERY = [
    'query ($id: Int) {',
    '  Media(id: $id, type: ANIME) {',
    '    id',
    '    title { romaji native english }',
    '    relations {',
    '      edges {',
    '        relationType(version: 2)',
    '        node {',
    '          id',
    '          type',
    '          format',
    '          status',
    '          episodes',
    '          seasonYear',
    '          coverImage { large }',
    '          title { romaji native english }',
    '        }',
    '      }',
    '    }',
    '  }',
    '}'
].join('\n');

/* 关系类型 → 前端展示用的中文标签 + 权重（决定关系图里边的粗细/排序） */
const RELATION_LABEL = {
    SEQUEL: '续作',
    PREQUEL: '前传',
    PARENT: '正篇',
    SIDE_STORY: '番外',
    ALTERNATIVE: '平行',
    SPIN_OFF: '衍生',
    SUMMARY: '总集篇',
    SOURCE: '改编自',
    ADAPTATION: '改编',
    FULL_STORY: '完整版',
    CHARACTER: '登场角色',
    OTHER: '其他'
};

/** 只保留对「作品关系图」有意义的关系；CHARACTER 之类不是作品节点，丢掉 */
const RELATION_KEEP = new Set([
    'SEQUEL', 'PREQUEL', 'PARENT', 'SIDE_STORY', 'ALTERNATIVE',
    'SPIN_OFF', 'SUMMARY', 'SOURCE', 'ADAPTATION', 'FULL_STORY', 'OTHER'
]);

async function post(query, variables, timeoutMs) {
    const body = JSON.stringify({ query, variables });
    const headers = {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
    };
    let lastErr = '';
    // 路径 1：走应用配置的代理（config.network.proxyServer）
    try {
        const config = require('./config');
        const px = config.network && config.network.proxyServer;
        if (px) {
            const { ProxyAgent } = require('undici');
            const dispatcher = new ProxyAgent(px);
            const r = await fetch(ENDPOINT, {
                method: 'POST', headers, body, dispatcher,
                signal: AbortSignal.timeout(timeoutMs)
            });
            if (r.ok) return await r.json();
            lastErr = '代理路径 HTTP ' + r.status;
        }
    } catch (e) { lastErr = '代理路径 ' + e.message; }

    // 路径 2：直连（本机代理出口常被 AniList 静默风控，返回空池）
    try {
        const r = await fetch(ENDPOINT, {
            method: 'POST', headers, body,
            signal: AbortSignal.timeout(timeoutMs)
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
    } catch (e) {
        throw new Error(lastErr ? (lastErr + '；直连 ' + e.message) : ('直连 ' + e.message));
    }
}

/**
 * 取某部 AniList 作品的真实关系链。
 * @param {number} anilistId AniList Media id
 * @param {{force?:boolean, timeout?:number}} [opts]
 * @returns {Promise<{id:number, title:string, relations:Array}>}
 *   relations 每项：{ relationType, label, id, type, format, status, episodes, year, cover, title }
 */
async function getRelations(anilistId, opts = {}) {
    const id = Number(anilistId);
    if (!Number.isInteger(id) || id <= 0) throw new Error('anilistId 非法');

    const hit = cache.get(id);
    if (!opts.force && hit && Date.now() - hit.at < TTL) return hit.data;

    const j = await post(RELATIONS_QUERY, { id }, Number(opts.timeout) || 20000);
    if (j && j.errors && j.errors.length) {
        throw new Error('AniList: ' + (j.errors[0].message || '查询失败'));
    }
    const media = j && j.data && j.data.Media;
    if (!media) throw new Error('AniList 未返回该作品');

    const titleOf = (t) => (t && (t.native || t.romaji || t.english)) || '';
    const edges = (media.relations && media.relations.edges) || [];
    const relations = [];
    for (const e of edges) {
        const rt = String(e && e.relationType || '').toUpperCase();
        const node = e && e.node;
        if (!node || !RELATION_KEEP.has(rt)) continue;
        relations.push({
            relationType: rt,
            label: RELATION_LABEL[rt] || rt,
            id: Number(node.id) || 0,
            type: node.type || '',
            format: node.format || '',
            status: node.status || '',
            episodes: Number(node.episodes) || 0,
            year: Number(node.seasonYear) || 0,
            cover: (node.coverImage && node.coverImage.large) || '',
            title: titleOf(node.title)
        });
    }

    const data = { id: Number(media.id) || id, title: titleOf(media.title), relations };
    cache.set(id, { at: Date.now(), data });
    return data;
}

function clearCache() { cache.clear(); searchCache.clear(); }

/* ---------- 按标题搜索（关系链的 id 来源） ----------
   库里 94 部追番几乎都是 cycanime 导入、只有中文标题、没有 AniList id，
   所以要先按中文标题搜 AniList 换 id（实测中文标题可搜到：药屋少女的呢喃/桃源暗鬼均命中；
   冷门译名如「冰之城墙」搜不到 → 返回空，交由调用方降级到标题启发式）。
   搜索结果同样进 6h 缓存：同一部番不会反复打接口。 */
const SEARCH_QUERY = [
    'query ($s: String, $n: Int) {',
    '  Page(page: 1, perPage: $n) {',
    '    media(search: $s, type: ANIME, isAdult: false) {',
    '      id',
    '      format',
    '      episodes',
    '      seasonYear',
    '      title { romaji native english }',
    '    }',
    '  }',
    '}'
].join('\n');

const searchCache = new Map();   // keyword → { at, hits }

/**
 * 按关键词搜 AniList 动画。
 * @param {string} keyword
 * @param {{limit?:number, force?:boolean, timeout?:number}} [opts]
 * @returns {Promise<Array<{id:number,title:string,romaji:string,native:string,format:string,episodes:number,year:number}>>}
 */
async function searchAnime(keyword, opts = {}) {
    const kw = String(keyword || '').trim().slice(0, 120);
    if (!kw) return [];
    const hit = searchCache.get(kw);
    if (!opts.force && hit && Date.now() - hit.at < TTL) return hit.hits;

    const n = Math.min(10, Math.max(1, Number(opts.limit) || 5));
    const j = await post(SEARCH_QUERY, { s: kw, n }, Number(opts.timeout) || 20000);
    if (j && j.errors && j.errors.length) {
        throw new Error('AniList: ' + (j.errors[0].message || '搜索失败'));
    }
    const list = (j && j.data && j.data.Page && j.data.Page.media) || [];
    const hits = list.map((m) => ({
        id: Number(m.id) || 0,
        title: (m.title && (m.title.native || m.title.romaji || m.title.english)) || '',
        romaji: (m.title && m.title.romaji) || '',
        native: (m.title && m.title.native) || '',
        format: m.format || '',
        episodes: Number(m.episodes) || 0,
        year: Number(m.seasonYear) || 0
    })).filter((x) => x.id > 0);
    searchCache.set(kw, { at: Date.now(), hits });
    return hits;
}

/**
 * 标题候选：AniList 的 media(search:) 对中文译名覆盖很差
 * （实测「葬送的芙莉莲」→0 条，而「Frieren」/「葬送のフリーレン」→5 条），
 * 但带季数/副标题的长标题裁剪掉修饰后常能命中（如「无职转生 第三季 ～…」→「无职转生 ～…」）。
 * 因此命中失败时按下面顺序逐个回退，只保留长度 ≥2 的候选。
 */
function titleVariants(title) {
    const out = [];
    const push = (x) => {
        const v = String(x || '').trim().replace(/\s+/g, ' ');
        if (v.length >= 2 && !out.includes(v)) out.push(v);
    };
    const noSeason = (s) => s.replace(/\s*(第[一二三四五六七八九十\d]+季|Season\s*\d+|第\s*\d+\s*期)\s*/gi, ' ');
    push(title);
    push(title.replace(/[～~][^～~]*[～~]/g, ''));      // 去 ～副标题～
    push(noSeason(title));                               // 去季数
    push(title.replace(/[：:].*$/, ''));                 // 去冒号后段
    push(title.replace(/[（(][^）)]*[）)]/g, ''));       // 去括号注释
    push(noSeason(title.replace(/[～~][^～~]*[～~]/g, '')));
    return out;
}

/** 某关键词搜到的第一个 AniList id（没搜到返回 null，不抛） */
async function resolveId(keyword, opts = {}) {
    // 逐个候选尝试；任一命中即返回。全 MISS 才返回 null（调用方静默降级）。
    for (const v of titleVariants(keyword)) {
        try {
            const hits = await searchAnime(v, opts);
            if (hits.length) return hits[0].id;
        } catch (e) { /* 单个候选失败不影响后续 */ }
    }
    return null;
}

module.exports = { getRelations, searchAnime, resolveId, titleVariants, clearCache, RELATION_LABEL, ENDPOINT };

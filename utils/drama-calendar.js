/**
 * 追剧元数据（v6.9.9）
 * ------------------------------------------------------------------
 * 追番页的「本周放送」来自 ACG 日历（Bangumi/AniList），「热门排行」来自 Bangumi。
 * 追剧需要等价物：剧集的新剧表与热门榜。这里用 TMDB（项目已配置 apiKey，
 * 且 film-scraper.js 里已有「api.tmdb.org 优先」的双域名回退，大陆网络可达）。
 *
 * 设计原则：
 *   · 全部只读、失败降级为空数组 —— 元数据拿不到不能阻塞追剧页的搜索与看板
 *   · 不缓存到磁盘：新剧表按天变化，内存缓存 30 分钟足够
 *   · 只暴露「标题/封面/年份/首播日/评分/简介/集数提示」，不搬运 TMDB 全量字段
 */
'use strict';

const config = require('./config');

const TMDB_BASES = ['https://api.tmdb.org', 'https://api.themoviedb.org'];
/* 2026-12：w500 在 5 列海报墙上放大后发虚（用户反馈「列表上一层模糊」）。
   统一用 w780，单张多 ~30KB，但对 2x 屏明显更锐。 */
const IMG_BASE = 'https://image.tmdb.org/t/p/w780';
const TIMEOUT = 15000;

function tmdbKey() {
    return (config.sources && config.sources.tmdb && config.sources.tmdb.apiKey) || config.tmdbApiKey || '';
}

async function tmdbGet(pathname, params) {
    const key = tmdbKey();
    if (!key) throw new Error('未配置 TMDB API Key');
    const qs = new URLSearchParams();
    qs.set('api_key', key);
    /* 统一要中文标题：TMDB 默认返回英文，中文剧会变成 "The Melody of Love" 这种，
       列表里根本认不出来。originalTitle 仍保留原名。 */
    qs.set('language', 'zh-CN');
    Object.keys(params || {}).forEach((k) => {
        const v = params[k];
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    });
    let lastErr = null;
    for (const base of TMDB_BASES) {
        try {
            const res = await fetch(base + '/3' + pathname + '?' + qs.toString(), {
                headers: { Accept: 'application/json', 'User-Agent': 'CinemaVault/1.0' },
                signal: AbortSignal.timeout(TIMEOUT),
            });
            if (!res.ok) throw new Error('TMDB HTTP ' + res.status);
            return await res.json();
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('TMDB 请求失败');
}

/** TMDB 剧集条目 → 我们页面用的统一结构 */
function toItem(tv) {
    if (!tv || !tv.id) return null;
    const date = String(tv.first_air_date || '');
    return {
        provider: 'tmdb',
        providerId: String(tv.id),
        title: String(tv.name || tv.original_name || ''),
        originalTitle: String(tv.original_name || ''),
        cover: tv.poster_path ? IMG_BASE + tv.poster_path : '',
        year: date.slice(0, 4),
        airDate: date,
        score: Number(tv.vote_average) || 0,
        overview: String(tv.overview || '').slice(0, 400),
        originCountry: Array.isArray(tv.origin_country) ? tv.origin_country.join('/') : '',
        language: String(tv.original_language || ''),
        episodeHint: '',
    };
}

const cache = new Map();
const TTL = 30 * 60 * 1000;

async function cached(key, fn) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.data;
    const data = await fn();
    cache.set(key, { at: Date.now(), data });
    return data;
}

/**
 * 新剧表：最近首播的中文剧 + 正在播出的剧。
 * kind='animation' 时只取动画类（追漫剧用），否则取全类型（追剧用）。
 */
async function calendar(kind) {
    const isAnim = kind === 'animation';
    return cached(isAnim ? 'calendar-anim' : 'calendar', async () => {
        const out = { recent: [], onAir: [], error: '' };
        try {
            const langs = isAnim ? ['ja', 'zh'] : ['zh', 'ko', 'ja'];
            const groups = await Promise.all(langs.map(async (lang) => {
                try {
                    const params = {
                        with_original_language: lang,
                        sort_by: 'first_air_date.desc',
                        'first_air_date.gte': isoDaysAgo(45),
                        'first_air_date.lte': isoToday(),
                        include_adult: 'false',
                        page: 1,
                    };
                    /* 追漫剧只保留动画类型（TMDB genre 16 = Animation） */
                    if (isAnim) params.with_genres = '16';
                    const j = await tmdbGet('/discover/tv', params);
                    return (j.results || []).map(toItem).filter(Boolean);
                } catch (e) { return []; }
            }));
            out.recent = groups.flat().sort((a, b) => String(b.airDate).localeCompare(String(a.airDate))).slice(0, 60);
        } catch (e) { out.error = e.message; }
        try {
            const j = await tmdbGet('/tv/on_the_air', { page: 1 });
            let list = (j.results || []).map(toItem).filter(Boolean);
            if (isAnim) {
                /* on_the_air 不带类型筛选，这里按 genre_ids 过滤动画 */
                const ids = (j.results || []).filter((tv) => Array.isArray(tv.genre_ids) && tv.genre_ids.includes(16)).map((tv) => tv.id);
                const set = new Set(ids.map(String));
                list = list.filter((it) => set.has(String(it.providerId)));
            }
            out.onAir = list.slice(0, 40);
        } catch (e) { if (!out.error) out.error = e.message; }
        return out;
    });
}

/** 热门剧集榜（本周趋势，限定 tv）。kind='animation' 时只留动画。 */
async function rank(kind) {
    const isAnim = kind === 'animation';
    return cached(isAnim ? 'rank-anim' : 'rank', async () => {
        try {
            const j = await tmdbGet('/trending/tv/week', { page: 1 });
            let rows = (j.results || []);
            if (isAnim) rows = rows.filter((tv) => Array.isArray(tv.genre_ids) && tv.genre_ids.includes(16));
            return { items: rows.map(toItem).filter(Boolean).slice(0, 30), error: '' };
        } catch (e) {
            return { items: [], error: e.message };
        }
    });
}

/** 搜索剧集（元数据层；播放源仍由 series-online 的多源搜索提供） */
async function search(keyword) {
    const kw = String(keyword || '').trim();
    if (!kw) return { items: [], error: '' };
    try {
        const j = await tmdbGet('/search/tv', { query: kw, include_adult: 'false', page: 1 });
        return { items: (j.results || []).map(toItem).filter(Boolean).slice(0, 30), error: '' };
    } catch (e) {
        return { items: [], error: e.message };
    }
}

/** 剧集详情 + 季/集数（用于「加入追剧」时补 totalEpisodes） */
async function detail(tvId) {
    const id = Number(tvId);
    if (!id) return null;
    try {
        const j = await tmdbGet('/tv/' + id, {});
        const item = toItem(j);
        if (!item) return null;
        item.seasonCount = Number(j.number_of_seasons) || 0;
        item.episodeCount = Number(j.number_of_episodes) || 0;
        item.status = String(j.status || '');
        item.genres = (j.genres || []).map((g) => g.name);
        return item;
    } catch (e) {
        return null;
    }
}

function isoToday() {
    return new Date().toISOString().slice(0, 10);
}
function isoDaysAgo(n) {
    return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

module.exports = { calendar, rank, search, detail, tmdbKey, tmdbGet };

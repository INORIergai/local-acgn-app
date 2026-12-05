/**
 * utils/danmaku.js — 弹弹play 开放 API 客户端（round36 P0-1）
 *
 * 协议参照 animeko danmaku/dandanplay 客户端实现：
 *   POST /api/v2/match            按文件名匹配剧集 → episodeId
 *   GET  /api/v2/comment/{id}     拉取弹幕池（含聚合源）
 *
 * 鉴权（弹弹play 开放平台，免费申请：https://www.dandanplay.com/dpa.html）：
 *   X-AppId:      申请的 appId
 *   X-Timestamp:  Unix 秒
 *   X-Signature:  Base64( SHA256( appId + timestamp + path + appSecret ) )
 *   path = URL 路径（不含 query），与 animeko generateSignature 一致。
 *
 * 凭据存 config.danmaku = { appId, appSecret }；未配置时接口返回明确提示，
 * 前端弹幕层降级为隐藏（不报错打扰）。
 */
const crypto = require('crypto');
const { ProxyAgent } = require('undici');
const config = require('./config');

const BASE = 'https://api.dandanplay.net';
const UA = 'CinemaVault/1.0 (local media library)';

// 代理/直连双路（与 routes/webview.js probeDispatcher 同构；代理失效时直连补一发）
let _proxyAgent = null;
function candidateDispatchers() {
    const px = config.network?.proxyServer;
    const list = [];
    if (px) {
        if (!_proxyAgent) _proxyAgent = new ProxyAgent(px);
        list.push(_proxyAgent);
    }
    list.push(undefined); // 直连兜底
    return list;
}

// 弹幕池内存缓存：episodeId -> { at, comments }
const commentCache = new Map();
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6h
// 匹配结果缓存：fileName -> { at, result }
const matchCache = new Map();

function creds() {
    // ★ 每次调用重读配置文件：凭据在设置页保存后无需重启即可生效
    //   （utils/config.js 是启动快照，其余配置项仍遵循「重启后生效」惯例）
    try {
        const d = JSON.parse(require('fs').readFileSync(config.configPath, 'utf8')).danmaku || {};
        return { appId: (d.appId || '').trim(), appSecret: (d.appSecret || '').trim() };
    } catch (e) {
        const d = config.danmaku || {};
        return { appId: (d.appId || '').trim(), appSecret: (d.appSecret || '').trim() };
    }
}

function isConfigured() {
    const { appId, appSecret } = creds();
    return !!(appId && appSecret);
}

/** 按弹弹play 规范生成签名头 */
function authHeaders(path) {
    const { appId, appSecret } = creds();
    const ts = Math.floor(Date.now() / 1000);
    const data = appId + ts + path + appSecret;
    const sig = crypto.createHash('sha256').update(data, 'utf8').digest('base64');
    return {
        'X-AppId': appId,
        'X-Timestamp': String(ts),
        'X-Signature': sig,
        'User-Agent': UA,
        'Content-Type': 'application/json',
    };
}

/**
 * 请求代理/直连双路（round35 probeFetch 经验：配置代理可能失效）
 */
async function ddpFetch(path, options = {}) {
    const dispatchers = candidateDispatchers();
    let lastErr = '';
    for (let i = 0; i < dispatchers.length; i++) {
        try {
            const r = await fetch(BASE + path, {
                ...options,
                headers: { ...authHeaders(path.split('?')[0]), ...(options.headers || {}) },
                ...(dispatchers[i] ? { dispatcher: dispatchers[i] } : {}),
                signal: AbortSignal.timeout(15000),
            });
            const body = await r.json().catch(() => ({}));
            if (r.status === 200 && body.success !== false) return body;
            lastErr = `HTTP ${r.status} ${body.errorMessage || ''}`.trim();
        } catch (e) {
            lastErr = e.message;
        }
        if (i < dispatchers.length - 1) await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(lastErr || '请求失败');
}

/* ==================================================================
   S6.3 匹配精度
   ------------------------------------------------------------------
   原来只发一次 `matchMode: 'fileNameOnly'` 拿 matches[0] 就完事，问题：
     · 多季同名番（第二季/第三季）经常匹配到第一季；
     · 标题里带「第01话」时，弹弹play 的文件名解析未必认中文集号；
     · 匹配不到就彻底没弹幕，没有降级。
   现在做三段：
     ① 带 hash（调用方有文件哈希时最准）
     ② 纯文件名（现状）
     ③ 文件名去掉集号后缀再试（很多文件名带发布组/分辨率尾巴，干扰解析）
   并在拿到多个 matches 时，用**集号**从 matches 里挑最接近的那一条，
   而不是无脑取 [0]。
   ================================================================== */

/** 从标题/文件名里提取集号（1 起）；提取不到返回 0 */
function extractEpisodeNo(text) {
    const s = String(text || '');
    let m = s.match(/[Ss]\d{1,2}[\s._-]*[Ee](\d{1,3})/);
    if (m) return Number(m[1]);
    m = s.match(/第\s*(\d{1,3})\s*[话話集]/);
    if (m) return Number(m[1]);
    m = s.match(/(?:^|[\s._-])[Ee][Pp]?[\s._-]?(\d{1,3})(?:[\s._-]|$)/);
    if (m) return Number(m[1]);
    m = s.match(/\[(\d{1,3})\]/);
    if (m) return Number(m[1]);
    return 0;
}

/**
 * 从 matches 里挑最合适的一条。
 * 有目标集号时优先挑集号相等的；都没有相等的就挑集号最接近的；
 * 完全没集号信息时退回 matches[0]。
 */
function pickBestMatch(matches, wantEp) {
    if (!Array.isArray(matches) || !matches.length) return null;
    if (!wantEp) return matches[0];
    let best = null;
    let bestDiff = Number.MAX_SAFE_INTEGER;
    for (const m of matches) {
        if (!m || m.episodeId == null) continue;
        const ep = Number(m.episodeTitle != null ? extractEpisodeNo(m.episodeTitle) : 0) ||
            Number(m.episodeNo) || 0;
        const diff = ep ? Math.abs(ep - wantEp) : 9999;
        if (diff < bestDiff) { bestDiff = diff; best = m; }
        if (diff === 0) break;      // 精确命中，无需再找
    }
    return best || matches[0];
}

/** 去掉文件名里的发布组/分辨率/编码尾巴，让弹弹play 更容易解析 */
function stripNoise(name) {
    return String(name || '')
        .replace(/\[[^\]]*\]/g, ' ')                  // [字幕组] [1080P] [简繁]
        .replace(/\([^)]*\)/g, ' ')                   // (2024) (内封)
        .replace(/\b(1080p|720p|2160p|4k|x264|x265|hevc|h264|aac|flac|bdrip|webrip|web-dl|bluray|hdtv)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * 按文件名匹配剧集。
 * @param {string} fileName
 * @param {{hash?:string, episodeNo?:number}} [opts]
 *   hash      文件哈希（有则走最准的 hashAndFileName）
 *   episodeNo 目标集号（有则从多个 matches 里挑集号最接近的）
 * @returns {Promise<{episodeId:number, animeTitle:string, episodeTitle:string, mode:string}|null>}
 */
async function matchEpisode(fileName, opts = {}) {
    if (!isConfigured()) throw new Error('弹弹play 未配置：请在设置中填入 AppId / AppSecret');
    const cacheKey = String(fileName || '').trim();
    if (!cacheKey) throw new Error('文件名为空，无法匹配');
    const wantEp = Number(opts.episodeNo) || extractEpisodeNo(cacheKey) || 0;
    const ck = cacheKey + '|' + (opts.hash || '') + '|' + wantEp;
    const hit = matchCache.get(ck);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.result;

    // 三段降级：hash+文件名 → 纯文件名 → 去噪后的文件名
    const tries = [];
    if (opts.hash) tries.push({ fileName: cacheKey, hash: String(opts.hash), matchMode: 'hashAndFileName' });
    tries.push({ fileName: cacheKey, matchMode: 'fileNameOnly' });
    const clean = stripNoise(cacheKey);
    if (clean && clean !== cacheKey) tries.push({ fileName: clean, matchMode: 'fileNameOnly' });

    let result = null;
    let lastErr = '';
    for (const t of tries) {
        let body;
        try {
            body = await ddpFetch('/api/v2/match', { method: 'POST', body: JSON.stringify(t) });
        } catch (e) {
            lastErr = e.message;
            continue;                                   // 这一档网络失败，试下一档
        }
        const m = pickBestMatch(body.matches || [], wantEp);
        if (m && m.episodeId != null) {
            result = {
                episodeId: m.episodeId,
                animeTitle: m.animeTitle,
                episodeTitle: m.episodeTitle,
                mode: t.matchMode + (t.hash ? '' : (clean === t.fileName ? '+clean' : ''))
            };
            break;
        }
    }
    if (!result && lastErr) throw new Error(lastErr);
    matchCache.set(ck, { at: Date.now(), result });
    return result;
}

/**
 * 拉取并规范化弹幕
 * @returns {Promise<Array<{t:number, mode:number, color:number, text:string}>>}
 *   t=毫秒, mode: 1滚动 4底部 5顶部（弹弹play 编码 1-3滚动/4底部/5顶部）
 */
async function getComments(episodeId, chConvert = 1) {
    if (!isConfigured()) throw new Error('弹弹play 未配置');
    const hit = commentCache.get(episodeId);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.comments;

    const body = await ddpFetch(`/api/v2/comment/${encodeURIComponent(episodeId)}?chConvert=${chConvert}&withRelated=true`);
    const raw = Array.isArray(body.comments) ? body.comments : [];
    const comments = [];
    for (const c of raw) {
        // p = "时间(秒),模式,颜色[,来源]"；文本在 c.m
        if (!c || typeof c.p !== 'string' || typeof c.m !== 'string') continue;
        const parts = c.p.split(',');
        const t = Math.round(parseFloat(parts[0]) * 1000);
        if (!Number.isFinite(t) || t < 0) continue;
        let mode = parseInt(parts[1], 10) || 1;
        mode = (mode <= 3) ? 1 : (mode === 4 ? 4 : 5);
        const color = parseInt(parts[2], 10) || 0xffffff;
        const text = c.m.trim();
        if (!text) continue;
        comments.push({ t, mode, color, text });
    }
    comments.sort((a, b) => a.t - b.t);
    commentCache.set(episodeId, { at: Date.now(), comments });
    return comments;
}

module.exports = {
    matchEpisode,
    getComments,
    isConfigured,
    // S6.3：纯函数导出供单测
    extractEpisodeNo,
    pickBestMatch,
    stripNoise
};

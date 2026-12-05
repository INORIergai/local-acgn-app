/**
 * utils/media-sources/alist.js —— AList 私有源解析层（S6.2）
 * ------------------------------------------------------------------
 * AList 是自建网盘列表服务（https://alist.nn.ci），把网盘/本地目录挂成可浏览的
 * HTTP 目录树。用它当「私有源」的意义：用户自己的资源库也能进追番/追剧搜索，
 * 不必再依赖公网采集站。
 *
 * 协议（AList v3，POST + JSON）：
 *   登录   POST {base}/api/auth/login      { username, password } → { code:200, data:{ token } }
 *   列目录 POST {base}/api/fs/list         { path, password, page, per_page, refresh }
 *                                            → { code:200, data:{ content:[{name,size,is_dir,modified,sign,type}] } }
 *   取直链 POST {base}/api/fs/get          { path, password }
 *                                            → { code:200, data:{ raw_url, sign, name, ... } }
 *   直链   GET  {base}/d{path}?sign=...    （需要 Authorization 或 ?token=）
 *
 * 安全边界（AList 通常跑在用户自己的内网，所以这里比公网源更严）：
 *   · base 必须 http/https，且**必须过 hostBlocked**（禁 localhost/127./10./192.168./
 *     172.16-31/169.254./0./.local/.internal）—— 防止订阅里塞一个内网地址当源。
 *   · path 一律以 `/` 开头并做 `..` 归一化，拒绝跳出挂载根。
 *   · token 只放请求头，不拼进 URL（避免落进日志/Referer）。
 *   · 本模块**纯函数 + 单次请求**，不做任何落盘；凭据由调用方（engine）按源存。
 *
 * 全部纯解析函数可直接 require 单测，不碰网络。
 */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 可直接播放的视频后缀（AList 里其它文件一律不返回给播放链路） */
const VIDEO_RE = /\.(mkv|mp4|avi|mov|wmv|flv|m4v|ts|rmvb|rm|webm|m3u8|mpd)$/i;

/** 字幕/附属文件 —— 只用于「同目录找字幕」，不进播放列表 */
const SUBTITLE_RE = /\.(srt|ass|ssa|vtt|sub|idx|smi)$/i;

/**
 * 归一化 AList 路径：必须以 `/` 开头，折叠重复斜杠，**拒绝任何 `..` 段**。
 * @returns {string} 合法返回归一化路径；非法返回 ''
 */
function normalizePath(p) {
    const raw = String(p == null ? '/' : p).replace(/\\/g, '/');
    if (raw.includes('\0')) return '';
    const segs = raw.split('/').filter((s) => s.length > 0);
    for (const s of segs) {
        if (s === '..') return '';              // 跳出根目录
    }
    return '/' + segs.join('/');
}

/** 拼目录路径（base + name），name 里的 `/` 与 `..` 都被清洗 */
function joinPath(base, name) {
    const b = normalizePath(base);
    if (!b) return '';
    const parts = String(name == null ? '' : name).replace(/\\/g, '/').split('/');
    const segs = [];
    for (const s of parts) {
        const t = s.trim();
        if (!t || t === '.') continue;
        if (t === '..') return '';              // 名字里带 .. 直接判非法（不做「上跳」）
        segs.push(t);
    }
    if (!segs.length) return b;
    return (b === '/' ? '' : b) + '/' + segs.join('/');
}

/** 是否是视频文件 */
function isVideo(name) {
    return VIDEO_RE.test(String(name || ''));
}

/** 是否是字幕文件 */
function isSubtitle(name) {
    return SUBTITLE_RE.test(String(name || ''));
}

/**
 * 校验 base 地址。AList 常跑在用户内网，但订阅是外部可控内容，
 * 所以仍按公网源标准拦内网/保留地址。
 * @returns {{ok:boolean, base:string, reason:string}}
 */
function checkBase(base, hostBlocked) {
    const raw = String(base || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(raw)) return { ok: false, base: '', reason: 'AList 地址必须是 http/https' };
    let u;
    try { u = new URL(raw); } catch (e) { return { ok: false, base: '', reason: 'AList 地址无法解析' }; }
    if (typeof hostBlocked === 'function' && hostBlocked(raw)) {
        return { ok: false, base: '', reason: 'AList 地址指向内网/保留地址，已拒绝' };
    }
    // 只保留 origin + 路径（丢掉 query/hash，避免注入）
    return { ok: true, base: u.origin + u.pathname.replace(/\/+$/, ''), reason: '' };
}

/** 构造 fs/list 请求体 */
function buildListBody(path, opts) {
    const o = opts || {};
    return {
        path: normalizePath(path) || '/',
        password: String(o.password || ''),
        page: Math.max(1, Number(o.page) || 1),
        per_page: Math.min(500, Math.max(1, Number(o.perPage) || 100)),
        refresh: !!o.refresh
    };
}

/** 构造 fs/get 请求体 */
function buildGetBody(path, opts) {
    const o = opts || {};
    return { path: normalizePath(path) || '/', password: String(o.password || '') };
}

/**
 * 解析 fs/list 响应。
 * AList v3 成功是 code:200；失败是 code:500 + message。
 * @returns {{ok:boolean, items:Array, error:string}}
 *   items 每项：{ name, path, isDir, size, modified, video, subtitle }
 */
function parseList(json, basePath) {
    if (!json || typeof json !== 'object') return { ok: false, items: [], error: '响应不是 JSON' };
    const code = Number(json.code);
    if (code !== 200) {
        return { ok: false, items: [], error: 'AList 返回 ' + (json.message || ('code=' + code)) };
    }
    const content = (json.data && Array.isArray(json.data.content)) ? json.data.content : [];
    const root = normalizePath(basePath) || '/';
    const items = [];
    for (const c of content) {
        if (!c || typeof c.name !== 'string' || !c.name) continue;
        const full = joinPath(root, c.name);
        if (!full) continue;                     // 名字带 .. 之类非法段，跳过
        items.push({
            name: c.name,
            path: full,
            isDir: !!c.is_dir,
            size: Number(c.size) || 0,
            modified: String(c.modified || ''),
            video: !c.is_dir && isVideo(c.name),
            subtitle: !c.is_dir && isSubtitle(c.name)
        });
    }
    return { ok: true, items, error: '' };
}

/**
 * 解析 fs/get 响应，取直链。
 * AList 返回 raw_url 时优先用它（已带 sign）；否则用 `/d{path}?sign=` 拼。
 * @returns {{ok:boolean, url:string, name:string, error:string}}
 */
function parseGet(json, base, path, token) {
    if (!json || typeof json !== 'object') return { ok: false, url: '', name: '', error: '响应不是 JSON' };
    const code = Number(json.code);
    if (code !== 200) {
        return { ok: false, url: '', name: '', error: 'AList 返回 ' + (json.message || ('code=' + code)) };
    }
    const d = json.data || {};
    const name = String(d.name || '');
    let url = String(d.raw_url || '');
    if (!url) {
        const p = normalizePath(path);
        if (!p) return { ok: false, url: '', name, error: '路径非法' };
        // 手工编码路径段，保留 `/` 分隔
        const enc = p.split('/').map((s) => encodeURIComponent(s)).join('/');
        url = String(base || '').replace(/\/+$/, '') + '/d' + enc;
        const sign = String(d.sign || '');
        if (sign) {
            try {
                const u = new URL(url);
                u.searchParams.set('sign', sign);
                url = u.href;
            } catch (e) { /* base 非法时上面 checkBase 已拦，这里兜底不拼 */ }
        }
    }
    void token;   // token 走 Authorization 头，不进 URL（见模块头安全说明）
    if (!/^https?:\/\//i.test(url)) return { ok: false, url: '', name, error: '直链不是 http/https' };
    return { ok: true, url, name, error: '' };
}

/** 构造请求头（token 只进 Authorization） */
function buildHeaders(token) {
    const h = {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
    };
    const t = String(token || '').trim();
    if (t) h.Authorization = t;
    return h;
}

/** 把目录内容转成引擎的搜索结果条目（只取视频文件 + 目录） */
function toSearchItems(listItems, base, args) {
    const a = args || {};
    const out = [];
    for (const it of listItems) {
        if (it.isDir) {
            out.push({
                name: it.name,
                url: it.path,                 // 目录用路径当 url，episodesOf 再列一层
                cover: '',
                kind: 'dir',
                sourceId: a.id || '',
                size: it.size,
                modified: it.modified
            });
            continue;
        }
        if (!it.video) continue;
        out.push({
            name: it.name,
            url: it.path,
            cover: '',
            kind: 'video',
            sourceId: a.id || '',
            size: it.size,
            modified: it.modified
        });
    }
    void base;
    return out;
}

/** 把目录里的视频转成引擎的剧集列表（按文件名里的集号排序） */
function toEpisodes(listItems, base, args) {
    const a = args || {};
    const vids = listItems.filter((it) => it.video);
    const eps = vids.map((it, i) => ({
        name: it.name,
        episodeNo: extractEpisodeNo(it.name) || (i + 1),
        url: it.path,
        size: it.size,
        sourceId: a.id || ''
    }));
    eps.sort((x, y) => x.episodeNo - y.episodeNo || x.name.localeCompare(y.name));
    void base;
    return eps;
}

/** 从文件名提取集号：S01E02 / 第03集 / EP04 / [05] / 裸数字 */
function extractEpisodeNo(name) {
    const s = String(name || '');
    let m = s.match(/[Ss]\d{1,2}[\s._-]*[Ee](\d{1,3})/);
    if (m) return Number(m[1]);
    m = s.match(/第\s*(\d{1,3})\s*[集话話]/);
    if (m) return Number(m[1]);
    m = s.match(/(?:^|[\s._-])[Ee][Pp]?[\s._-]?(\d{1,3})(?:[\s._-]|$)/);
    if (m) return Number(m[1]);
    m = s.match(/\[(\d{1,3})\]/);
    if (m) return Number(m[1]);
    m = s.match(/(?:^|[\s._-])(\d{1,3})(?:[\s._-]|$)/);
    if (m) return Number(m[1]);
    return 0;
}

module.exports = {
    VIDEO_RE,
    SUBTITLE_RE,
    normalizePath,
    joinPath,
    isVideo,
    isSubtitle,
    checkBase,
    buildListBody,
    buildGetBody,
    buildHeaders,
    parseList,
    parseGet,
    toSearchItems,
    toEpisodes,
    extractEpisodeNo
};

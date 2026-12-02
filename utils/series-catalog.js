/**
 * utils/series-catalog.js —— 追剧 / 追漫剧 / 追番的「在线库存」
 * ------------------------------------------------------------------
 * 需求（2026-12）：三个页面都要能按 地区 / 年份 / 类型 筛选，并且把
 * 链接站点里能看到的库存都变成可点、可搜、可播的条目，而不是只展示
 * 一张「本周放送」的静态表。
 *
 * 两个数据面：
 *   · 追剧 / 追漫剧 —— MacCMS JSON 源（api/maccms/*）。协议原生支持
 *     `t`（分类）、`year`、`area`、`pg`，所以筛选直接下推到源站，
 *     不需要先爬完几十万条才能过滤。
 *   · 追番 —— TMDB discover（动画 genre=16），支持
 *     with_origin_country / first_air_date_year / 电影或剧集。
 *
 * 另附一个**轻量库存索引**：用 `ac=list`（约 6KB/页）把每个分类的
 * 条目名/分类/更新时间分页写入 catalog_items，供离线搜索和「已收录
 * N 部」进度展示；`ac=detail`（约 100KB/页）只在前 2 页用，用来补
 * 封面/年份/地区。索引在后台串行跑，不阻塞任何页面请求。
 *
 * 安全边界：
 *   · 请求地址只来自随包发布的源定义；每次发请求前仍然校验
 *     http/https + 非本机 / 非私网 / 非保留地址（SSRF 防护）；
 *   · 所有 URL 用 new URL + searchParams 构造，不拼接用户输入。
 */
'use strict';

const net = require('node:net');
const { db } = require('./db');
const engine = require('./media-sources/engine');
const maccms = require('./media-sources/maccms');

// ==================================================================
// 建表（幂等；不依赖 db/schema.sql 的迁移顺序）
// ==================================================================
function ensureSql(sql) {
    db.prepare(sql).run();
}
ensureSql(`CREATE TABLE IF NOT EXISTS catalog_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    view        TEXT NOT NULL DEFAULT '',
    sourceId    TEXT NOT NULL DEFAULT '',
    itemId      TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL DEFAULT '',
    cover       TEXT DEFAULT '',
    typeName    TEXT DEFAULT '',
    year        TEXT DEFAULT '',
    area        TEXT DEFAULT '',
    remarks     TEXT DEFAULT '',
    overview    TEXT DEFAULT '',
    updatedAt   TEXT DEFAULT '',
    fetchedAt   INTEGER DEFAULT 0,
    UNIQUE(view, sourceId, itemId)
)`);
ensureSql(`CREATE INDEX IF NOT EXISTS idx_catalog_view_year ON catalog_items(view, year)`);
ensureSql(`CREATE INDEX IF NOT EXISTS idx_catalog_view_area ON catalog_items(view, area)`);
ensureSql(`CREATE INDEX IF NOT EXISTS idx_catalog_view_type ON catalog_items(view, typeName)`);
ensureSql(`CREATE INDEX IF NOT EXISTS idx_catalog_name ON catalog_items(name)`);
ensureSql(`CREATE TABLE IF NOT EXISTS catalog_sync (
    view         TEXT NOT NULL DEFAULT '',
    sourceId     TEXT NOT NULL DEFAULT '',
    categoryId   TEXT NOT NULL DEFAULT '',
    categoryName TEXT DEFAULT '',
    page         INTEGER DEFAULT 0,
    pageCount    INTEGER DEFAULT 0,
    total        INTEGER DEFAULT 0,
    done         INTEGER DEFAULT 0,
    updatedAt    INTEGER DEFAULT 0,
    PRIMARY KEY(view, sourceId, categoryId)
)`);

const upsertStmt = db.prepare(`
  INSERT INTO catalog_items
    (view, sourceId, itemId, name, cover, typeName, year, area, remarks, overview, updatedAt, fetchedAt)
  VALUES (@view, @sourceId, @itemId, @name, @cover, @typeName, @year, @area, @remarks, @overview, @updatedAt, @fetchedAt)
  ON CONFLICT(view, sourceId, itemId) DO UPDATE SET
    name      = CASE WHEN excluded.name <> '' THEN excluded.name ELSE catalog_items.name END,
    cover     = CASE WHEN excluded.cover <> '' THEN excluded.cover ELSE catalog_items.cover END,
    typeName  = CASE WHEN excluded.typeName <> '' THEN excluded.typeName ELSE catalog_items.typeName END,
    year      = CASE WHEN excluded.year <> '' THEN excluded.year ELSE catalog_items.year END,
    area      = CASE WHEN excluded.area <> '' THEN excluded.area ELSE catalog_items.area END,
    remarks   = CASE WHEN excluded.remarks <> '' THEN excluded.remarks ELSE catalog_items.remarks END,
    overview  = CASE WHEN excluded.overview <> '' THEN excluded.overview ELSE catalog_items.overview END,
    updatedAt = CASE WHEN excluded.updatedAt <> '' THEN excluded.updatedAt ELSE catalog_items.updatedAt END,
    fetchedAt = excluded.fetchedAt
`);
const upsertMany = db.transaction((rows) => {
  for (const r of rows) upsertStmt.run(r);
});

// ==================================================================
// 安全校验：只允许公网 http(s)
// ==================================================================
function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::' || h === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(h)) return true;      // fc00::/7
  if (/^fe80:/i.test(h)) return true;                  // link-local
  const ip = net.isIP(h);
  if (ip === 4) {
    const [a, b] = h.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;   // CGNAT
    if (a >= 224) return true;                           // 组播/保留
  }
  return false;
}

function assertPublicUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch (e) { throw new Error('源地址无效'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('源地址协议不允许');
  if (u.username || u.password) throw new Error('源地址不允许携带凭据');
  if (isPrivateHost(u.hostname)) throw new Error('源地址指向内网，已拒绝');
  return u;
}

async function grabJson(url, opts = {}) {
  const safe = assertPublicUrl(url);
  const r = await engine.grab(safe.href, opts);
  if (!r.ok) return { ok: false, status: r.status, error: r.error || ('HTTP ' + r.status) };
  try {
    return { ok: true, json: JSON.parse(r.text), text: r.text };
  } catch (e) {
    return { ok: false, status: r.status, error: '源站返回的不是 JSON（可能被拦截或已改版）' };
  }
}

function headersOf(source) {
  const args = (source.def && source.def.arguments) || {};
  return Object.assign(maccms.defaultHeaders(args.detail || ''), args.headers || {});
}

function apiOf(source) {
  const args = (source.def && source.def.arguments) || {};
  return String(args.api || '');
}

// ==================================================================
// 分类（每源一次，缓存 6 小时）
// ==================================================================
const classCache = new Map();   // sourceId -> { at, list }
const CLASS_TTL = 6 * 3600 * 1000;

async function classesOf(source, force) {
    const hit = classCache.get(source.id);
    if (!force && hit && Date.now() - hit.at < CLASS_TTL) return hit.list;
    const api = apiOf(source);
    if (!api) return [];
    const u = assertPublicUrl(api);
    u.searchParams.set('ac', 'list');
    const r = await grabJson(u.href, { timeout: 15000, headers: headersOf(source), referer: api });
    if (!r.ok) return (hit && hit.list) || [];
    const list = Array.isArray(r.json && r.json.class) ? r.json.class : [];
    const out = list
        .map((c) => ({
            typeId: String(c.type_id || c.typeId || ''),
            typePid: String(c.type_pid || c.typePid || ''),
            typeName: String(c.type_name || c.typeName || '').trim(),
        }))
        .filter((c) => c.typeId && c.typeName);
    classCache.set(source.id, { at: Date.now(), list: out });
    return out;
}

// 视图 -> 源分类别名（MacCMS 各站命名不完全一致）
const TYPE_ALIASES = {
    drama: {
        '国产剧': [/国产剧/, /大陆剧/],
        '香港剧': [/香港剧/, /港剧/],
        '台湾剧': [/台湾剧/, /台剧/],
        '日本剧': [/日本剧/, /日剧/],
        '韩国剧': [/韩国剧/, /韩剧/],
        '欧美剧': [/欧美剧/, /美剧/],
        '泰国剧': [/泰国剧/, /泰剧/],
        '海外剧': [/海外剧/],
        '短剧': [/短剧/],
    },
    comicdrama: {
        '国产动漫': [/国产动漫/, /国产动画/],
        '日本动漫': [/日本动漫/, /日韩动漫/, /日漫/],
        '欧美动漫': [/欧美动漫/],
        '港台动漫': [/港台动漫/],
        '海外动漫': [/海外动漫/],
        '动画片': [/动画片/],
        '短剧': [/短剧/],
    },
};

/* 只认「剧集/动漫」叶子分类。
 * ★ 不能简单写 /剧/：MacCMS 的电影子分类里有「喜剧片」「剧情片」，会被误收进来
 *   （索引第一版把 电影天堂·喜剧片 当成追剧分类扫了）。这里用精确白名单。 */
const VIEW_TYPE_PATTERNS = {
    drama: /(国产剧|大陆剧|香港剧|港剧|台湾剧|台剧|日本剧|日剧|韩国剧|韩剧|欧美剧|美剧|泰国剧|泰剧|海外剧|短剧)/,
    comicdrama: /(国产动漫|国产动画|日本动漫|日韩动漫|日漫|欧美动漫|港台动漫|海外动漫|动画片)/,
};

function matchTypeId(classes, view, typeName) {
    if (!typeName || typeName === '全部') return '';
    const aliases = (TYPE_ALIASES[view] && TYPE_ALIASES[view][typeName]) || [new RegExp(String(typeName))];
    const exact = classes.find((c) => c.typeName === typeName);
    if (exact) return exact.typeId;
    for (const re of aliases) {
        const hit = classes.find((c) => re.test(c.typeName));
        if (hit) return hit.typeId;
    }
    return '';
}

function itemAllowed(view, typeName) {
    const re = VIEW_TYPE_PATTERNS[view];
    if (!re) return true;
    return re.test(String(typeName || ''));
}

// ==================================================================
// MacCMS 库存：按筛选条件实时拉取 + 写入本地缓存
// ==================================================================
function stripTags(html) {
    return String(html || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

function mapItem(view, source, it) {
    const api = apiOf(source);
    return {
        view,
        sourceId: source.id,
        sourceName: source.name,
        itemId: String(it.vodId || ''),
        name: String(it.name || '').trim(),
        cover: String(it.pic || ''),
        typeName: String(it.typeName || ''),
        year: String(it.year || ''),
        area: String(it.area || ''),
        remarks: String(it.remarks || ''),
        overview: stripTags(it.content).slice(0, 400),
        updatedAt: String(it.updatedAt || ''),
        detailUrl: it.vodId ? maccms.buildDetailUrl(api, it.vodId) : '',
        provider: source.id,
        providerId: String(it.vodId || ''),
        factory: source.factoryId || 'maccms',
    };
}

async function browseMacCms(view, opts = {}) {
    const page = Math.max(1, Number(opts.page) || 1);
    const area = String(opts.area || '').trim();
    const year = String(opts.year || '').trim();
    const typeName = String(opts.type || '').trim();
    const sources = engine.loadSources().filter((s) => s.factoryId === 'maccms' && engine.isSourceEnabled(s.id));
    const groups = await Promise.all(sources.map(async (source) => {
        const base = { sourceId: source.id, sourceName: source.name, ok: false, error: '', total: 0, pageCount: 0, items: [] };
        const api = apiOf(source);
        if (!api) { base.error = '源没有配置 api'; return base; }
        try {
            const classes = await classesOf(source, false);
            const typeId = matchTypeId(classes, view, typeName);
            if (typeName && typeName !== '全部' && !typeId) {
                base.error = '该源没有「' + typeName + '」分类';
                return base;
            }
            /* 「全部」没有跨分类参数：
               · 追剧：直接抓 2 个全站页，再按剧集分类过滤（最近更新里剧很多）；
               · 追漫剧：全站最新页里动漫占比很低，改成每个动漫叶子分类各抓一页；
               · 指定类型：一次请求就够。 */
            let queries;
            if (typeId) {
                queries = [{ typeId, page }];
            } else if (view === 'comicdrama') {
                const re = VIEW_TYPE_PATTERNS.comicdrama;
                const leaves = classes.filter((c) => c.typePid && c.typePid !== '0' && re.test(c.typeName)).slice(0, 8);
                queries = leaves.length
                    ? leaves.map((c) => ({ typeId: c.typeId, page }))
                    : [{ typeId: '', page: page * 2 - 1 }, { typeId: '', page: page * 2 }];
            } else {
                queries = [{ typeId: '', page: page * 2 - 1 }, { typeId: '', page: page * 2 }];
            }
            let items = [];
            let total = 0;
            let pageCount = 0;
            for (const q of queries) {
                const u = assertPublicUrl(api);
                u.searchParams.set('ac', 'detail');
                if (q.typeId) u.searchParams.set('t', q.typeId);
                if (year) u.searchParams.set('year', year);
                if (area) u.searchParams.set('area', area);
                u.searchParams.set('pg', String(q.page));
                const r = await grabJson(u.href, { timeout: 15000, headers: headersOf(source), referer: api });
                if (!r.ok) { base.error = r.error || '请求失败'; break; }
                const parsed = maccms.parseList(r.json);
                if (!parsed.ok) { base.error = parsed.error || '返回格式不对'; break; }
                total += q.typeId ? (parsed.total || 0) : 0;
                if (!q.typeId) total = Math.max(total, parsed.total || 0);
                pageCount = Math.max(pageCount, parsed.pageCount || 0);
                const rows = parsed.items
                    .filter((it) => q.typeId || itemAllowed(view, it.typeName))
                    .map((it) => mapItem(view, source, it))
                    .filter((it) => it.itemId && it.name);
                items = items.concat(rows);
            }
            base.ok = true;
            base.items = items;
            base.total = total;
            base.pageCount = pageCount;
            return base;
        } catch (e) {
            base.error = e.message || '请求异常';
            return base;
        }
    }));

    /* 合并去重：同名 + 同一年视为同一部（换源时保留每条源信息） */
    const seen = new Set();
    const merged = [];
    const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    for (const g of groups.slice().sort((a, b) => (a.ok === b.ok ? 0 : a.ok ? -1 : 1))) {
        for (const it of g.items) {
            const key = norm(it.name) + '|' + String(it.year || '');
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(it);
        }
    }
    merged.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    try {
        if (merged.length) {
            const now = Date.now();
            upsertMany(merged.map((it) => Object.assign({}, it, { fetchedAt: now })));
        }
    } catch (e) { /* 缓存写失败只影响离线搜索 */ }

    const okGroups = groups.filter((g) => g.ok);
    const isAll = !typeName || typeName === '全部';
    /* 追剧「全部」每次推进 2 个源页（无分类参数时），追漫剧/指定类型按 1 页推进 */
    const sourcePageCursor = (isAll && view !== 'comicdrama') ? page * 2 : page;
    return {
        view,
        page,
        items: merged,
        sources: groups.map((g) => ({
            sourceId: g.sourceId, sourceName: g.sourceName, ok: g.ok,
            error: g.error, total: g.total, pageCount: g.pageCount, count: g.items.length,
        })),
        total: okGroups.reduce((n, g) => n + (g.total || 0), 0),
        hasMore: okGroups.some((g) => !g.pageCount || g.pageCount > sourcePageCursor),
        fallback: false,
    };
}

// ==================================================================
// 本地缓存查询（源站全挂时兜底 / 离线搜索）
// ==================================================================
function browseLocal(view, opts = {}) {
    const page = Math.max(1, Number(opts.page) || 1);
    const limit = Math.min(60, Math.max(1, Number(opts.limit) || 24));
    const where = ['view = ?'];
    const args = [String(view)];
    if (opts.area) { where.push('area LIKE ?'); args.push('%' + opts.area + '%'); }
    if (opts.year) { where.push('year = ?'); args.push(String(opts.year)); }
    if (opts.type && opts.type !== '全部') { where.push('typeName LIKE ?'); args.push('%' + opts.type + '%'); }
    if (opts.q) { where.push('name LIKE ?'); args.push('%' + String(opts.q) + '%'); }
    const total = db.prepare(`SELECT COUNT(*) AS n FROM catalog_items WHERE ${where.join(' AND ')}`).get(...args).n;
    const rows = db.prepare(`
      SELECT * FROM catalog_items WHERE ${where.join(' AND ')}
      ORDER BY updatedAt DESC, id DESC LIMIT ? OFFSET ?
    `).all(...args, limit, (page - 1) * limit);
    return {
        view, page, items: rows.map((r) => ({
            view: r.view, sourceId: r.sourceId, sourceName: r.sourceId.split('/').pop(),
            itemId: r.itemId, name: r.name, cover: r.cover, typeName: r.typeName,
            year: r.year, area: r.area, remarks: r.remarks, overview: r.overview,
            updatedAt: r.updatedAt, provider: r.sourceId, providerId: r.itemId,
            factory: 'maccms', detailUrl: '',
        })),
        total, hasMore: (page - 1) * limit + rows.length < total, fallback: true, sources: [],
    };
}

// ==================================================================
// 追番库存：TMDB 动画 discover（地区/年份/剧集或电影）
// ==================================================================
const TMDB_AREA = {
    '日本': 'JP', '中国': 'CN', '国产': 'CN', '韩国': 'KR', '美国': 'US', '台湾': 'TW', '香港': 'HK',
};

function tmdbYearParam(type, year) {
    if (!year) return null;
    return type === 'movie' ? { key: 'primary_release_year', value: String(year) }
        : { key: 'first_air_date_year', value: String(year) };
}

async function browseTmdb(view, opts = {}) {
    const dc = require('./drama-calendar');
    const page = Math.max(1, Number(opts.page) || 1);
    const area = String(opts.area || '').trim();
    const year = String(opts.year || '').trim();
    const kind = String(opts.type || '全部');
    const country = TMDB_AREA[area] || '';
    const wantTv = kind !== '动画电影';
    const wantMovie = kind !== 'TV动画';
    const tasks = [];
    if (wantTv) {
        const params = {
            with_genres: '16',
            sort_by: 'popularity.desc',
            include_adult: 'false',
            page,
        };
        if (country) params.with_origin_country = country;
        const y = tmdbYearParam('tv', year);
        if (y) params[y.key] = y.value;
        tasks.push(dc.tmdbGet('/discover/tv', params).then((j) => ({ kind: 'tv', j })).catch((e) => ({ kind: 'tv', error: e.message })));
    }
    if (wantMovie) {
        const params = {
            with_genres: '16',
            sort_by: 'popularity.desc',
            include_adult: 'false',
            page,
        };
        if (country) params.with_origin_country = country;
        const y = tmdbYearParam('movie', year);
        if (y) params[y.key] = y.value;
        tasks.push(dc.tmdbGet('/discover/movie', params).then((j) => ({ kind: 'movie', j })).catch((e) => ({ kind: 'movie', error: e.message })));
    }
    const settled = await Promise.all(tasks);
    const items = [];
    let totalPages = 0;
    let error = '';
    for (const t of settled) {
        if (t.error) { error = error || t.error; continue; }
        totalPages = Math.max(totalPages, Number(t.j.total_pages) || 0);
        for (const raw of (t.j.results || [])) {
            const isMovie = t.kind === 'movie';
            const date = String(isMovie ? raw.release_date : raw.first_air_date || '');
            const title = String(isMovie ? raw.title : raw.name || '').trim();
            if (!title || !raw.id) continue;
            items.push({
                view,
                sourceId: 'tmdb',
                sourceName: 'TMDB',
                itemId: String(raw.id),
                name: title,
                cover: raw.poster_path ? 'https://image.tmdb.org/t/p/w780' + raw.poster_path : '',
                typeName: isMovie ? '动画电影' : 'TV动画',
                year: date.slice(0, 4),
                area: Array.isArray(raw.origin_country) ? raw.origin_country.join('/') : '',
                remarks: raw.vote_average ? '★ ' + Number(raw.vote_average).toFixed(1) : '',
                overview: String(raw.overview || '').slice(0, 400),
                updatedAt: date,
                provider: 'tmdb',
                providerId: String(raw.id),
                factory: 'tmdb',
                detailUrl: '',
                airDate: date,
                score: Number(raw.vote_average) || 0,
            });
        }
    }
    const seen = new Set();
    const dedup = items.filter((it) => {
        const key = it.name + '|' + it.year;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    dedup.sort((a, b) => (b.score || 0) - (a.score || 0));
    return {
        view, page, items: dedup, totalPages,
        hasMore: totalPages > page,
        sources: settled.map((t) => ({ sourceId: 'tmdb', sourceName: t.kind === 'movie' ? 'TMDB 电影' : 'TMDB 剧集', ok: !t.error, error: t.error || '' })),
        total: 0,
        error,
    };
}

// ==================================================================
// 对外：库存浏览
// ==================================================================
const memCache = new Map();   // key -> {at, data}
const MEM_TTL = 60 * 1000;

async function browse(view, opts = {}) {
    const v = ['drama', 'comicdrama', 'cartoon'].includes(String(view)) ? String(view) : 'drama';
    const page = Math.max(1, Number(opts.page) || 1);
    const key = [v, opts.area || '', opts.year || '', opts.type || '', page].join('|');
    const hit = memCache.get(key);
    if (hit && Date.now() - hit.at < MEM_TTL) return hit.data;

    let data;
    if (v === 'cartoon') {
        data = await browseTmdb(v, opts);
        /* TMDB 失败时退回本周放送里已经拿到的条目？交给前端：空数组 + error */
    } else {
        data = await browseMacCms(v, opts);
        if (!data.items.length && data.sources.every((s) => !s.ok)) {
            const local = browseLocal(v, opts);
            if (local.items.length) data = local;
        }
    }
    memCache.set(key, { at: Date.now(), data });
    if (memCache.size > 120) memCache.delete(memCache.keys().next().value);
    return data;
}

// ==================================================================
// 筛选选项
// ==================================================================
/* MacCMS 的 vod_area 是国家/地区字段：实测「欧美」查不到（0 条），
   必须用「美国」。这里按数据库里真实出现的值给选项，避免用户选了永远空。 */
const AREAS = ['全部', '大陆', '香港', '台湾', '日本', '韩国', '美国', '泰国'];
const AREAS_ANIME = ['全部', '日本', '中国', '韩国', '美国'];
const TYPES = {
    drama: ['全部', '国产剧', '香港剧', '台湾剧', '日本剧', '韩国剧', '欧美剧', '泰国剧', '短剧', '海外剧'],
    comicdrama: ['全部', '国产动漫', '日本动漫', '欧美动漫', '港台动漫', '海外动漫', '动画片', '短剧'],
    cartoon: ['全部', 'TV动画', '动画电影'],
};

function years() {
    const now = new Date().getFullYear();
    const out = ['全部'];
    for (let y = now + 1; y >= 1990; y--) out.push(String(y));
    return out;
}

function filters(view) {
    const v = ['drama', 'comicdrama', 'cartoon'].includes(String(view)) ? String(view) : 'drama';
    return {
        view: v,
        areas: v === 'cartoon' ? AREAS_ANIME : AREAS,
        years: years(),
        types: TYPES[v] || TYPES.drama,
    };
}

// ==================================================================
// 后台库存索引（轻量：ac=list 全量扫，前 20 页用 ac=detail 补元数据）
// ==================================================================
const jobs = new Map();   // view -> { running, startedAt, current, doneTasks, totalTasks, indexed, error }

function syncTasks(view) {
    const v = ['drama', 'comicdrama'].includes(String(view)) ? String(view) : 'drama';
    return engine.loadSources()
        .filter((s) => s.factoryId === 'maccms' && engine.isSourceEnabled(s.id))
        .map((s) => ({ source: s, view: v }));
}

function syncStatus(view) {
    const raw = String(view || '');
    const v = ['drama', 'comicdrama'].includes(raw) ? raw : 'drama';
    /* 追番没有 MacCMS 索引；不能把 cartoon 默认成 drama，
       否则追番页会显示追剧的「电影天堂·短剧」进度。 */
    if (raw === 'cartoon') {
        return { view: 'cartoon', indexed: 0, categories: 0, doneCategories: 0, running: false, current: '', error: '' };
    }
    const row = db.prepare('SELECT COUNT(*) AS n FROM catalog_items WHERE view = ?').get(v);
    const tasks = db.prepare('SELECT COUNT(*) AS n, SUM(done) AS done FROM catalog_sync WHERE view = ?').get(v);
    const job = jobs.get(v) || null;
    return {
        view: v,
        indexed: row ? row.n : 0,
        categories: tasks ? tasks.n : 0,
        doneCategories: tasks ? (tasks.done || 0) : 0,
        running: !!(job && job.running),
        current: job ? job.current || '' : '',
        error: job ? job.error || '' : '',
    };
}

async function indexView(view) {
    const v = ['drama', 'comicdrama'].includes(String(view)) ? String(view) : 'drama';
    const existing = jobs.get(v);
    if (existing && existing.running) return existing;
    const job = { running: true, startedAt: Date.now(), current: '', doneTasks: 0, totalTasks: 0, indexed: 0, error: '' };
    jobs.set(v, job);
    (async () => {
        for (const { source } of syncTasks(v)) {
            const api = apiOf(source);
            if (!api) continue;
            let classes = [];
            try { classes = await classesOf(source, true); } catch (e) { continue; }
            const re = VIEW_TYPE_PATTERNS[v];
            const leaf = classes.filter((c) => {
                if (!c.typePid || c.typePid === '0') return false;
                return !!re && re.test(c.typeName);
            });
            for (const cat of leaf) {
                const key = db.prepare('SELECT * FROM catalog_sync WHERE view = ? AND sourceId = ? AND categoryId = ?')
                    .get(v, source.id, cat.typeId);
                if (key && key.done) { job.doneTasks++; continue; }
                let page = key ? Number(key.page) || 0 : 0;
                let pageCount = key ? Number(key.pageCount) || 0 : 0;
                let failures = 0;
                job.current = source.name + ' · ' + cat.typeName;
                while (true) {
                    page++;
                    if (pageCount && page > pageCount) break;
                    try {
                        const u = assertPublicUrl(api);
                        /* 只给每个分类最近 40 条补封面/年份/地区（detail 页约 100KB）；
                           更老的页用 list（约 6KB）只收名字，避免后台索引把代理出口
                           和源站带宽吃满、拖慢前台搜索/图片。 */
                        const useDetail = page <= 2;
                        u.searchParams.set('ac', useDetail ? 'detail' : 'list');
                        u.searchParams.set('t', cat.typeId);
                        u.searchParams.set('pg', String(page));
                        const r = await grabJson(u.href, { timeout: 20000, headers: headersOf(source), referer: api });
                        if (!r.ok) throw new Error(r.error || 'HTTP');
                        const parsed = maccms.parseList(r.json);
                        if (!parsed.ok) throw new Error(parsed.error || '解析失败');
                        pageCount = parsed.pageCount || pageCount;
                        const rows = parsed.items.map((it) => mapItem(v, source, it)).filter((it) => it.itemId && it.name);
                        if (rows.length) {
                            const now = Date.now();
                            upsertMany(rows.map((it) => Object.assign({}, it, { fetchedAt: now })));
                            job.indexed += rows.length;
                        }
                        db.prepare(`INSERT INTO catalog_sync (view, sourceId, categoryId, categoryName, page, pageCount, total, done, updatedAt)
                          VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
                          ON CONFLICT(view, sourceId, categoryId) DO UPDATE SET
                            page = excluded.page, pageCount = excluded.pageCount,
                            total = excluded.total, updatedAt = excluded.updatedAt`)
                            .run(v, source.id, cat.typeId, cat.typeName, page, pageCount, parsed.total || 0, Date.now());
                        failures = 0;
                        await new Promise((r2) => setTimeout(r2, 300));
                    } catch (e) {
                        failures++;
                        job.error = e.message || '请求失败';
                        if (failures >= 3) break;
                        await new Promise((r2) => setTimeout(r2, 1200));
                    }
                }
                /* 只有真的翻到最后一页才标记完成；连续失败 3 次保留 done=0，
                   下次启动索引会从断点续跑，而不是把整类永久跳过。 */
                const finished = (!pageCount || page >= pageCount) ? 1 : 0;
                db.prepare(`UPDATE catalog_sync SET done = ?, updatedAt = ? WHERE view = ? AND sourceId = ? AND categoryId = ?`)
                    .run(finished, Date.now(), v, source.id, cat.typeId);
                job.doneTasks++;
                await new Promise((r2) => setTimeout(r2, 260));
            }
        }
        job.running = false;
    })().catch((e) => { job.error = e.message || '索引失败'; job.running = false; });
    return job;
}

module.exports = {
    browse,
    browseLocal,
    filters,
    indexView,
    syncStatus,
    classesOf,
    assertPublicUrl,
    isPrivateHost,
};

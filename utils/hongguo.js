/**
 * utils/hongguo.js —— 红果短剧接入层（v6.9.27）
 * ==================================================================
 * 为什么接这个
 * ------------------------------------------------------------------
 * 红果短剧是抖音旗下的免费短剧平台，没有官方桌面端。它的协议已经被开源
 * 项目 openhongguo 完整逆向（Go SDK，多语言绑定），而且：
 *   · 匿名设备即可用，**不需要任何账号登录**
 *   · 能拿到播放地址 + 内容密钥（CENC AES-128-CTR，密钥本地计算）
 *   · 一部短剧常有几百集（实测一部 785 集），正好补我们的「追剧」库
 *
 * Node 侧的 SDK 是 **Go 编译的 WASM**（5.1 MB，无原生依赖），
 * 实测在打包后的 Electron Node 22 里正常（见 docs/reports/mydouyin-*.md）。
 *
 * 设备档案
 * ------------------------------------------------------------------
 * 首次请求会注册一台匿名设备（默认机型小米 14），档案存到 data/hongguo/anonymous.json。
 * 服务端 2026-10-29 起对每台设备限制播放模型次数，SDK 内部会自动换设备（默认 2 台），
 * 我们在 resolve 失败时再补一次「硬重置」（删档案重注册）作为逃生舱。
 *
 * 注意
 * ------------------------------------------------------------------
 * · data/ 目录在 packaging/prepare-export.js 的排除列表里，档案不会打进发布包。
 * · 所有方法都返回 SDK 原始结构，路由层负责裁剪；错误统一转成带 code 的中文 Error。
 * ================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

/* 数据目录：与 engine 的 data/media-sources 同级，打包后落在 <DATA_ROOT>/data */
const DATA_DIR = path.join(__dirname, '..', 'data', 'hongguo');
const PROFILE_FILE = path.join(DATA_DIR, 'anonymous.json');

/** SDK 模块是 ESM，且体积大；只加载一次 */
let sdkPromise = null;
let clientPromise = null;
/** 最近一次失败原因，给 /status 展示用 */
let lastError = '';

const ERR_CN = {
    CONTENT_UNAVAILABLE: '这部短剧已下架或不可用',
    RATE_LIMITED: '请求太频繁，请稍后再试',
    ANONYMOUS_LIMITED: '匿名设备配额用尽（已尝试更换设备）',
    DEVICE_REJECTED: '匿名设备被拒绝（已尝试更换设备）',
    SIGNATURE_REJECTED: '签名被拒绝 —— 红果可能更新了风控，请等 SDK 升级',
    CHALLENGE_REQUIRED: '红果要求人工验证，当前无法自动完成',
    SIGNER_UNAVAILABLE: '签名服务不可用',
    DRM_PROTECTED: '这一集是加密的，需要内容密钥',
    NOT_PROTECTED: '这一集不需要内容密钥',
    TRANSPORT: '网络请求失败',
    INVALID_OPTIONS: '参数不合法',
    PARAM_INVALID: '服务端认为参数无效',
    ALBUM_UNAVAILABLE: '读不到这个合集',
    END_OF_LIST: '没有更多了',
    PROFILE_NOT_FOUND: '还没有保存过设备档案',
};

/** SDK 原始错误 → 带 code 的中文 Error */
function toCn(e) {
    const code = String((e && e.code) || 'UNKNOWN');
    const err = new Error(ERR_CN[code] || (e && e.message) || '红果接口调用失败');
    err.code = code;
    err.retryable = !!(e && e.retryable);
    err.raw = e;
    lastError = code + ': ' + err.message;
    return err;
}

function loadSdk() {
    if (!sdkPromise) {
        // openhongguo 是 ESM 包，CommonJS 里只能用动态 import
        sdkPromise = import('openhongguo').catch((e) => {
            sdkPromise = null;
            const err = new Error('红果 SDK 加载失败：' + e.message);
            err.code = 'SDK_LOAD_FAILED';
            throw err;
        });
    }
    return sdkPromise;
}

/** 懒初始化客户端（首次调用会注册匿名设备）
 *  ★ 选项名是 profile（不是 profilePath）：SDK 的 ClientOptions 里它同时接受
 *    「文件路径字符串」或自定义 ProfileStore；传错名字会被静默忽略，
 *    档案就落到默认的 %APPDATA%\openhongguo\anonymous.json（踩过一次）。 */
function getClient() {
    if (!clientPromise) {
        clientPromise = (async () => {
            fs.mkdirSync(DATA_DIR, { recursive: true });
            const mod = await loadSdk();
            return mod.createClient({ profile: PROFILE_FILE });
        })().catch((e) => {
            clientPromise = null;
            throw toCn(e);
        });
    }
    return clientPromise;
}

/** 丢弃当前匿名设备，重新注册一台（SDK 自带方法） */
async function resetDevice() {
    try {
        const c = await getClient();
        await c.resetDevice();
        lastError = '';
        return true;
    } catch (e) {
        // 连客户端都坏了：清掉 promise + 档案，下次重新来
        clientPromise = null;
        try { if (fs.existsSync(PROFILE_FILE)) fs.unlinkSync(PROFILE_FILE); } catch (e2) { /* 忽略 */ }
        lastError = (e && e.message) || String(e);
        return false;
    }
}

/** 设备档案现状（给设置页/状态接口看） */
function deviceInfo() {
    try {
        if (!fs.existsSync(PROFILE_FILE)) return { has: false, bytes: 0, mtime: 0 };
        const st = fs.statSync(PROFILE_FILE);
        return { has: true, bytes: st.size, mtime: st.mtimeMs };
    } catch (e) {
        return { has: false, bytes: 0, mtime: 0 };
    }
}

/* ------------------------------------------------------------------
   业务方法（都做统一错误转换）
   ------------------------------------------------------------------ */
async function search(query, opts) {
    const q = String(query || '').trim();
    if (!q) throw Object.assign(new Error('请输入搜索关键词'), { code: 'EMPTY_QUERY' });
    try {
        const c = await getClient();
        return await c.search(q, opts || {});
    } catch (e) { throw toCn(e); }
}

async function searchAll(query, opts, walk) {
    const q = String(query || '').trim();
    if (!q) throw Object.assign(new Error('请输入搜索关键词'), { code: 'EMPTY_QUERY' });
    const c = await getClient();
    const out = [];
    const max = Math.min(Number((walk && walk.maxPages)) || 2, 5);
    try {
        for await (const item of c.searchAll(q, opts || {}, { maxPages: max })) {
            out.push(item);
            if (out.length >= 200) break;
        }
        return out;
    } catch (e) { throw toCn(e); }
}

async function discover(opts) {
    try {
        const c = await getClient();
        return await c.discover(opts || {});
    } catch (e) { throw toCn(e); }
}

async function hotSearch() {
    try {
        const c = await getClient();
        return await c.hotSearch();
    } catch (e) { throw toCn(e); }
}

async function suggest(prefix) {
    try {
        const c = await getClient();
        return await c.suggest(String(prefix || ''));
    } catch (e) { throw toCn(e); }
}

async function getSeries(seriesId) {
    try {
        const c = await getClient();
        return await c.getSeries(String(seriesId || ''));
    } catch (e) { throw toCn(e); }
}

async function listEpisodes(seriesId, opts) {
    try {
        const c = await getClient();
        return await c.listEpisodes(String(seriesId || ''), opts || {});
    } catch (e) { throw toCn(e); }
}

/** 一次拿多部剧的详情（列表页补齐封面/简介用） */
async function getSeriesBatch(ids) {
    try {
        const c = await getClient();
        return await c.getSeriesBatch((ids || []).map(String));
    } catch (e) { throw toCn(e); }
}

async function listDanmaku(seriesId, episodeId, opts) {
    try {
        const c = await getClient();
        return await c.listDanmaku(String(seriesId || ''), String(episodeId || ''), opts || {});
    } catch (e) { throw toCn(e); }
}

async function seasons(seriesId) {
    try {
        const c = await getClient();
        return await c.seasons(String(seriesId || ''));
    } catch (e) { throw toCn(e); }
}

async function categories(categoryId) {
    try {
        const c = await getClient();
        return await c.categories(categoryId ? String(categoryId) : undefined);
    } catch (e) { throw toCn(e); }
}

async function shortRank(opts) {
    try {
        const c = await getClient();
        return await c.shortRank(opts || {});
    } catch (e) { throw toCn(e); }
}

async function newReleases(opts) {
    try {
        const c = await getClient();
        return await c.newReleases(opts || {});
    } catch (e) { throw toCn(e); }
}

async function person(userId) {
    try {
        const c = await getClient();
        return await c.person(String(userId || ''));
    } catch (e) { throw toCn(e); }
}

async function personWorks(userId, cursor) {
    try {
        const c = await getClient();
        return await c.personWorks(String(userId || ''), cursor);
    } catch (e) { throw toCn(e); }
}

/**
 * 拿播放模型 + 内容密钥。
 * ★ 播放地址有效期约 1 小时（playback.expires_at），**每次都现取**，不要长期缓存。
 * 匿名配额用尽时做一次硬重置再试（SDK 内部已自动换 2 台，这里兜最后一层）。
 */
async function resolvePlayback(episodeId) {
    const id = String(episodeId || '');
    if (!id) throw Object.assign(new Error('缺少分集 ID'), { code: 'EMPTY_ID' });
    let firstErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const c = await getClient();
            const pb = await c.resolvePlayback(id);
            const play = (pb && pb.playback) || {};
            if (!(play.streams || []).length) {
                const err = new Error('这一集没有可用的播放地址');
                err.code = 'NO_STREAM';
                throw err;
            }
            lastError = '';
            return {
                episodeId: play.episode_id || id,
                videoId: play.video_id || '',
                duration: Number(play.duration_seconds) || 0,
                expiresAt: Number(play.expires_at) || 0,
                protected: !!play.protected,
                streams: (play.streams || []).map((s) => ({
                    definition: String(s.definition || ''),
                    quality: String(s.quality || ''),
                    codec: String(s.codec || ''),
                    width: Number(s.width) || 0,
                    height: Number(s.height) || 0,
                    bitrate: Number(s.bitrate) || 0,
                    size: Number(s.size) || 0,
                    url: String(s.url || ''),
                    backupUrl: String(s.backup_url || ''),
                    protected: !!s.protected,
                    encryption: String(s.encryption || ''),
                })),
                contentKey: pb && pb.contentKey ? String(pb.contentKey.key || '') : '',
                keyVersion: pb && pb.contentKey ? String(pb.contentKey.version || '') : '',
            };
        } catch (e) {
            const cn = toCn(e);
            if (!firstErr) firstErr = cn;
            const retryable = cn.code === 'ANONYMOUS_LIMITED' || cn.code === 'DEVICE_REJECTED';
            if (!retryable || attempt > 0) throw cn;
            await resetDevice();
        }
    }
    throw firstErr;
}

/** 健康状态（前端/设置页用） */
function status() {
    return {
        profile: deviceInfo(),
        lastError: lastError,
        ready: !!clientPromise,
    };
}

module.exports = {
    search,
    searchAll,
    discover,
    hotSearch,
    suggest,
    getSeries,
    getSeriesBatch,
    listEpisodes,
    listDanmaku,
    seasons,
    categories,
    shortRank,
    newReleases,
    person,
    personWorks,
    resolvePlayback,
    resetDevice,
    status,
    // 测试用
    _profileFile: PROFILE_FILE,
};

/**
 * utils/hongguo-play.js —— 红果短剧播放准备（CENC 解密 + 本地缓存）（v6.9.27）
 * ==================================================================
 * 红果所有清晰度都是 HEVC(bytevc1) + cenc-aes-ctr 加密。我们不走「纯 Go 回环解密」
 * 那条路（那是 MyDouyin 为了不依赖 ffmpeg 的选择），而是直接用 ffmpeg：
 *
 *   ffmpeg -decryption_key <contentKey> -i <签名URL> -c copy out.mp4
 *
 * 实测（2026-12-06）5 秒样本 → exit=0 → ffprobe 得到 hevc/hvc1 + aac，标准 mp4。
 *
 * 两种产物
 * ------------------------------------------------------------------
 *   · copy  ：只解密不重编码，保持 HEVC。体积小、耗时短（一集 1-3 秒）。
 *             绝大多数机器能播（Electron 38 实测 canPlayType('hvc1')=probably）。
 *   · h264  ：解密 + 转 H.264。给没装 HEVC 解码器的机器兜底，
 *             一集 1.5-3 分钟的短剧约 20-60 秒（x264 veryfast）。
 *
 * 缓存
 * ------------------------------------------------------------------
 *   cacheSub('hongguo')/ep-<集ID>-<清晰度>-<mode>.mp4
 *   · 先写 .tmp 再 rename，避免半截文件被当成有效缓存
 *   · 总大小超过 MAX_CACHE_BYTES 时按 mtime 删最旧的（LRU）
 *   · 用户可在设置页一键清空（走 /api/hongguo/cache DELETE）
 *
 * 播放地址有效期约 1 小时（playback.expires_at），所以：
 *   · 缓存文件可以长期留着（已解密）
 *   · 但**生成缓存时必须现取 URL**，不能用上一次的
 * ================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const hongguo = require('./hongguo');
const config = require('./config');
const { cacheSub } = require('./cache-paths');

const DEFAULT_QUALITY = '720p';
const MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024;   // 2 GB
const PREPARE_TIMEOUT_MS = 240000;                 // 转码最慢给 4 分钟

/** 正在跑的 job：key -> { state, percent, file, error, startedAt, definition } */
const jobs = new Map();
/** 同一 key 的并发去重：key -> Promise */
const inflight = new Map();

function cacheDir() {
    return cacheSub('hongguo');
}

function ensureCacheDir() {
    const dir = cacheDir();
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

/**
 * 文件名白名单：集 ID 只留数字，清晰度只留数字+字母+p，mode 只允许 copy/h264。
 * 这样拼出来的 basename 里不可能出现 .. 或路径分隔符。
 */
function safeName(episodeId, definition, mode) {
    const e = String(episodeId || '').replace(/[^0-9]/g, '').slice(0, 24);
    const d = String(definition || '').replace(/[^0-9a-zA-Z]/g, '').slice(0, 8) || 'auto';
    const m = mode === 'h264' ? 'h264' : 'copy';
    if (!e) return '';
    return 'ep-' + e + '-' + d + '-' + m + '.mp4';
}

/** ffmpeg 可执行文件：优先配置的 binPath，否则交给 PATH（与 utils/metadata.js 同规则） */
function ffmpegBin() {
    const dir = config.ffmpeg && config.ffmpeg.binPath;
    if (!dir) return 'ffmpeg';
    const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const full = path.join(String(dir), name);
    try { return fs.existsSync(full) ? full : 'ffmpeg'; } catch (e) { return 'ffmpeg'; }
}

/** 缓存探测结果（ffmpeg 有没有装，整个进程生命周期只查一次） */
let _ffOk = null;

/**
 * ffmpeg 是否可用。
 * ★ 红果的解密与封面转码都依赖它 —— 但安装包**不附带 ffmpeg**（用户没放 bin/ 且
 *   PATH 里也没有时，红果整块功能不可用）。所以 /status 和 /prepare 都要能报这个，
 *   前端才能给出「请装 ffmpeg」而不是一句 spawn ENOENT。
 */
function ffmpegAvailable() {
    if (_ffOk !== null) return _ffOk;
    const bin = ffmpegBin();
    // 配置路径：只做存在性检查（不 spawn 变量，避免命令注入面）
    if (bin !== 'ffmpeg') {
        try {
            if (fs.existsSync(bin)) { _ffOk = true; return _ffOk; }
        } catch (e) { /* 继续走 PATH 探测 */ }
    }
    // PATH 回退：字面量可执行名 + 参数数组
    try {
        const r = spawnSync('ffmpeg', ['-version'], { timeout: 8000, windowsHide: true });
        _ffOk = !!(r && r.status === 0);
    } catch (e) {
        _ffOk = false;
    }
    return _ffOk;
}

/** 从 streams 里挑一档：优先精确匹配，否则挑不超过目标高度的最高档 */
function pickStream(streams, want) {
    const list = (streams || []).filter((s) => s && s.url);
    if (!list.length) return null;
    const byDef = list.find((s) => String(s.definition).toLowerCase() === String(want).toLowerCase());
    if (byDef) return byDef;
    const byQuality = list.find((s) => String(s.quality).toLowerCase() === String(want).toLowerCase());
    if (byQuality) return byQuality;
    const targetH = parseInt(String(want).replace(/[^0-9]/g, ''), 10) || 720;
    const sorted = list.slice().sort((a, b) => (b.height || 0) - (a.height || 0));
    const fit = sorted.find((s) => (s.height || 0) <= targetH);
    return fit || sorted[sorted.length - 1];
}

/** 解析 result：拿到 streams + key（每次都现取） */
async function resolveFor(episodeId, want) {
    const pb = await hongguo.resolvePlayback(episodeId);
    const stream = pickStream(pb.streams, want);
    if (!stream) {
        const err = new Error('没有可用的清晰度');
        err.code = 'NO_STREAM';
        throw err;
    }
    const needKey = !!(stream.protected || pb.protected);
    if (needKey && !pb.contentKey) {
        const err = new Error('这一集需要密钥，但没拿到（红果可能更新了风控）');
        err.code = 'NO_KEY';
        throw err;
    }
    return { pb, stream, key: needKey ? pb.contentKey : '' };
}

/** 用 ffmpeg 解密（可选转码）到目标文件 */
function runFfmpeg(args, onProgress) {
    return new Promise((resolve, reject) => {
        // shell:false + 参数数组：不存在 shell 解释，参数里的 URL/key 不会被当成命令
        const child = spawn(ffmpegBin(), args, { windowsHide: true, shell: false });
        let stderr = '';
        let finished = false;
        const timer = setTimeout(() => {
            if (finished) return;
            finished = true;
            try { child.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
            const err = new Error('解密超时（' + Math.round(PREPARE_TIMEOUT_MS / 1000) + ' 秒）');
            err.code = 'TIMEOUT';
            reject(err);
        }, PREPARE_TIMEOUT_MS);
        if (timer.unref) timer.unref();

        child.stdout.on('data', (d) => {
            // -progress pipe:1 的输出形如 out_time_ms=12345
            const s = String(d);
            const m = /out_time_ms=(\d+)/.exec(s);
            if (m && onProgress) onProgress(Number(m[1]) / 1e6);
        });
        child.stderr.on('data', (d) => {
            stderr += String(d);
            if (stderr.length > 6000) stderr = stderr.slice(-3000);
        });
        child.on('error', (e) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            const err = new Error('ffmpeg 启动失败：' + e.message);
            err.code = 'FFMPEG_MISSING';
            reject(err);
        });
        child.on('close', (code) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (code === 0) return resolve();
            const tail = stderr.split('\n').filter(Boolean).slice(-4).join(' | ');
            const err = new Error('解密失败（ffmpeg exit=' + code + '）：' + tail);
            err.code = 'FFMPEG_FAILED';
            reject(err);
        });
    });
}

/**
 * 在缓存目录里找这一集已有的解密产物。
 * @param {object} [opts] { exactOnly:true 只认目标清晰度 }
 * @returns {{file,name,bytes,definition,mtime}|null}
 *   默认「精确清晰度优先，否则回退最近的一个」；exactOnly 时没有精确就返回 null。
 */
function findCached(episodeId, mode, want, opts) {
    const exactOnly = !!(opts && opts.exactOnly);
    const dir = cacheDir();
    const prefix = 'ep-' + episodeId + '-';
    const suffix = '-' + mode + '.mp4';
    let exact = null;
    let any = null;
    let files = [];
    try { files = fs.readdirSync(dir); } catch (e) { return null; }
    for (const f of files) {
        if (!f.startsWith(prefix) || !f.endsWith(suffix)) continue;
        const p = path.join(dir, f);
        let st;
        try { st = fs.statSync(p); } catch (e) { continue; }
        if (!st.isFile() || st.size <= 1024) continue;
        const def = f.slice(prefix.length, f.length - suffix.length);
        const item = { file: p, name: f, bytes: st.size, definition: def, mtime: st.mtimeMs };
        if (def === want) { exact = item; break; }
        if (!any || st.mtimeMs > any.mtime) any = item;
    }
    return exactOnly ? exact : (exact || any);
}

/**
 * 准备一集的可播文件。
 * @param {string} episodeId
 * @param {object} [opts] { quality:'720p', mode:'copy'|'h264', onName(name) }
 * @returns {Promise<{file:string, name:string, definition:string, mode:string, duration:number, cached:boolean, bytes:number}>}
 */
async function prepare(episodeId, opts) {
    const o = opts || {};
    const mode = o.mode === 'h264' ? 'h264' : 'copy';
    const want = String(o.quality || DEFAULT_QUALITY);
    const dir = ensureCacheDir();

    /* ★ 先查**精确匹配**的缓存（审查 P1-4）：
       已经解密过的同清晰度不该再消耗匿名配额，断网也能播。
       注意只认精确清晰度 —— 否则切 1080p 会命中旧的 360p 缓存，导致「切了没反应」。 */
    const hit = findCached(episodeId, mode, want, { exactOnly: true });
    if (hit) {
        jobs.set(hit.name, {
            state: 'done', percent: 100, file: hit.file, error: '',
            startedAt: Date.now(), definition: hit.definition, cached: true,
        });
        if (typeof o.onName === 'function') {
            try { o.onName(hit.name); } catch (e) { /* 忽略回调异常 */ }
        }
        return {
            file: hit.file, name: hit.name, definition: hit.definition,
            mode, duration: 0, cached: true, bytes: hit.bytes,
        };
    }

    /* 联网拿播放模型。若失败（断网 / 匿名配额用尽 / 风控），
       回退到任意清晰度的已有缓存 —— 至少让用户能继续看之前解密过的内容。 */
    let resolved = null;
    try {
        resolved = await resolveFor(episodeId, want);
    } catch (e) {
        const fallback = findCached(episodeId, mode, want);
        if (fallback) {
            jobs.set(fallback.name, {
                state: 'done', percent: 100, file: fallback.file, error: '',
                startedAt: Date.now(), definition: fallback.definition, cached: true,
            });
            if (typeof o.onName === 'function') {
                try { o.onName(fallback.name); } catch (e2) { /* 忽略 */ }
            }
            return {
                file: fallback.file, name: fallback.name, definition: fallback.definition,
                mode, duration: 0, cached: true, bytes: fallback.bytes,
            };
        }
        throw e;
    }
    const { pb, stream, key } = resolved;
    const name = safeName(episodeId, stream.definition || want, mode);
    if (!name) {
        const err = new Error('分集 ID 不合法');
        err.code = 'BAD_ID';
        throw err;
    }
    const target = path.join(dir, name);
    // 再确认一次落点确实在缓存目录里（basename 已经过白名单，这里只是双保险）
    if (path.dirname(path.resolve(target)) !== path.resolve(dir)) {
        const err = new Error('缓存路径越界');
        err.code = 'BAD_PATH';
        throw err;
    }

    /* 把文件名先交出去：路由据此立刻回「开始了」，前端再轮询 prepare-status。
       （解密/转码可能要几十秒，不能把 HTTP 请求挂在那里等） */
    if (typeof o.onName === 'function') {
        try { o.onName(name); } catch (e) { /* 忽略回调异常 */ }
    }

    // 已有缓存：直接复用（已解密，不受 URL 过期影响）
    try {
        const st = fs.statSync(target);
        if (st.isFile() && st.size > 1024) {
            jobs.set(name, {
                state: 'done', percent: 100, file: target, error: '',
                startedAt: Date.now(), definition: stream.definition || want, cached: true,
            });
            return {
                file: target, name, definition: stream.definition || want,
                mode, duration: pb.duration, cached: true, bytes: st.size,
            };
        }
    } catch (e) { /* 没有就继续生成 */ }

    const key2 = name;
    if (inflight.has(key2)) return inflight.get(key2);

    const job = { state: 'running', percent: 0, file: '', error: '', startedAt: Date.now(), definition: stream.definition || want };
    jobs.set(key2, job);

    const task = (async () => {
        const tmp = target + '.tmp';
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* 忽略 */ }

        const args = ['-hide_banner', '-nostdin', '-loglevel', 'error'];
        if (key) args.push('-decryption_key', key);
        args.push('-i', stream.url);
        if (mode === 'h264') {
            // -pix_fmt yuv420p 必须显式给：10-bit 源在部分 libx264 构建上会输出
            // High10，Chromium 解不了（审查 P2-5）
            args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p');
            args.push('-c:a', 'aac', '-b:a', '128k');
        } else {
            args.push('-c', 'copy');
        }
        // ★ 必须显式 -f mp4：临时文件名以 .tmp 结尾，ffmpeg 无法从扩展名推断容器格式
        args.push('-f', 'mp4', '-movflags', '+faststart', '-progress', 'pipe:1', '-y', tmp);

        const dur = Number(pb.duration) || 0;
        await runFfmpeg(args, (sec) => {
            if (dur > 0) job.percent = Math.min(99, Math.round((sec / dur) * 100));
        });

        const st = fs.statSync(tmp);
        if (!st.size) throw Object.assign(new Error('解密产物为空'), { code: 'EMPTY_OUTPUT' });
        fs.renameSync(tmp, target);
        job.state = 'done';
        job.percent = 100;
        job.file = target;
        return {
            file: target, name,
            definition: stream.definition || want,
            mode, duration: dur, cached: false, bytes: st.size,
        };
    })().catch((e) => {
        job.state = 'failed';
        job.error = e.message || String(e);
        try { const tmp = target + '.tmp'; if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { /* 忽略 */ }
        throw e;
    }).finally(() => {
        inflight.delete(key2);
    });

    inflight.set(key2, task);
    // 顺手做一次容量清理（失败不影响播放）
    task.then(() => { try { sweepCache(); } catch (e) { /* 忽略 */ } }).catch(() => {});
    return task;
}

/** 查某个文件的准备进度（前端轮询用） */
function jobStatus(name) {
    const j = jobs.get(String(name || ''));
    if (!j) return null;
    return { state: j.state, percent: j.percent, error: j.error, definition: j.definition, startedAt: j.startedAt };
}

/** 缓存盘点 */
function cacheStats() {
    const dir = cacheDir();
    let files = 0;
    let bytes = 0;
    try {
        for (const f of fs.readdirSync(dir)) {
            if (!/^ep-[0-9]+-[0-9a-zA-Z]+-(copy|h264)\.mp4$/.test(f)) continue;
            try {
                const st = fs.statSync(path.join(dir, f));
                if (st.isFile()) { files += 1; bytes += st.size; }
            } catch (e) { /* 忽略 */ }
        }
    } catch (e) { /* 目录不存在 */ }
    return { dir, files, bytes, limit: MAX_CACHE_BYTES };
}

/** 超出上限时按 mtime 删最旧的 */
function sweepCache() {
    const dir = cacheDir();
    let entries = [];
    try {
        for (const f of fs.readdirSync(dir)) {
            if (!/^ep-[0-9]+-[0-9a-zA-Z]+-(copy|h264)\.mp4$/.test(f)) continue;
            const p = path.join(dir, f);
            try {
                const st = fs.statSync(p);
                if (st.isFile()) entries.push({ p, size: st.size, mtime: st.mtimeMs });
            } catch (e) { /* 忽略 */ }
        }
    } catch (e) { return { removed: 0, freed: 0 }; }

    let total = entries.reduce((a, x) => a + x.size, 0);
    if (total <= MAX_CACHE_BYTES) return { removed: 0, freed: 0 };
    entries.sort((a, b) => a.mtime - b.mtime);
    let removed = 0;
    let freed = 0;
    for (const it of entries) {
        if (total <= MAX_CACHE_BYTES * 0.8) break;
        try { fs.unlinkSync(it.p); total -= it.size; removed += 1; freed += it.size; } catch (e) { /* 忽略 */ }
    }
    return { removed, freed };
}

/** 清空全部缓存（设置页按钮） */
function clearCache() {
    const dir = cacheDir();
    let removed = 0;
    let freed = 0;
    try {
        for (const f of fs.readdirSync(dir)) {
            const p = path.join(dir, f);
            try {
                const st = fs.statSync(p);
                if (!st.isFile()) continue;
                fs.unlinkSync(p);
                removed += 1;
                freed += st.size;
            } catch (e) { /* 忽略 */ }
        }
    } catch (e) { /* 目录不存在 */ }
    jobs.clear();
    return { removed, freed };
}

module.exports = {
    prepare,
    jobStatus,
    cacheStats,
    sweepCache,
    clearCache,
    pickStream,
    safeName,
    findCached,
    ffmpegAvailable,
    ffmpegBin,
    _cacheDir: cacheDir,
};

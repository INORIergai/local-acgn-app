/**
 * utils/hongguo-cover.js —— 红果封面转码（HEIC → JPEG）（v6.9.27）
 * ==================================================================
 * 红果的封面全是 HEIC（`*.fqnovelpic.com/…heic`），Chromium 不解这个格式，
 * 直接 <img> 会全部「无封面」。
 *
 * 做法：后端抓原图 → ffmpeg 转 JPEG → 落盘缓存 → 前端 <img> 指到本路由。
 *  · 只允许红果/字节的图片 CDN 域名（SSRF 白名单），且必须 https
 *  · 单张上限 6 MB，超时 15 秒
 *  · 缓存 key = URL 的 sha256 前 32 位（纯 hex），文件名不接受外部输入
 *  · 同一 URL 并发只转一次（inflight 去重）
 * ================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const config = require('./config');
const { cacheSub } = require('./cache-paths');

const MAX_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const COVER_W = 480;
/** 封面缓存上限（搜索一页 24 张，长期用必须设上限） */
const MAX_COVER_BYTES = 256 * 1024 * 1024;

/** 只允许这些图片 CDN 域（红果/字节静态资源） */
const HOST_RE = /^[a-z0-9][a-z0-9-]{0,40}\.(fqnovelpic|douyinpic|byteimg|ibytedtos|bytedance)\.com$/;
/** 缓存文件名格式（sha256 前 32 位 hex + .jpg） */
const NAME_RE = /^[0-9a-f]{32}\.jpg$/;

const inflight = new Map();

function cacheDir() {
    return cacheSub('hongguo-covers');
}

function ffmpegBin() {
    const dir = config.ffmpeg && config.ffmpeg.binPath;
    if (!dir) return 'ffmpeg';
    const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const full = path.join(String(dir), name);
    try { return fs.existsSync(full) ? full : 'ffmpeg'; } catch (e) { return 'ffmpeg'; }
}

/** 校验并归一化目标 URL（不合法直接抛） */
function safeUrl(raw) {
    let u;
    try { u = new URL(String(raw || '')); } catch (e) {
        throw Object.assign(new Error('封面地址无效'), { code: 'BAD_URL' });
    }
    if (u.protocol !== 'https:') throw Object.assign(new Error('封面地址必须是 https'), { code: 'BAD_SCHEME' });
    // 端口也限制：https://x.fqnovelpic.com:8443 不是图片 CDN 的正常形态
    if (u.port && u.port !== '443') throw Object.assign(new Error('封面地址端口不合法'), { code: 'BAD_PORT' });
    if (!HOST_RE.test(u.hostname.toLowerCase())) {
        throw Object.assign(new Error('不允许的封面域名：' + u.hostname), { code: 'BAD_HOST' });
    }
    return u.toString();
}

/**
 * URL → 缓存文件名（纯 hex，不含任何路径分隔符）。
 * ★ 只取 origin+pathname：红果封面 URL 带 x-expires / x-signature，同一张图每次
 *   签名都不同。用完整 URL 做 key 会让同一张图存成多份（审查实测：13 个文件里
 *   6 对内容完全相同），缓存无限膨胀。
 */
function cacheName(url) {
    let key = String(url || '');
    try {
        const u = new URL(key);
        key = u.origin + u.pathname;
    } catch (e) { /* 非法 URL 用原串（safeUrl 已经挡过一轮） */ }
    return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32) + '.jpg';
}

/**
 * 缓存目录内的绝对路径（唯一的路径拼接入口）。
 * 只接受 NAME_RE 形式的 basename，再用 path.resolve + startsWith 二次确认。
 */
function cachePath(name) {
    const base = String(name || '');
    if (!NAME_RE.test(base)) return '';
    const root = path.resolve(cacheDir());
    const target = path.resolve(root, base);
    if (target === root) return '';
    if (!target.startsWith(root + path.sep)) return '';
    if (path.dirname(target) !== root) return '';
    return target;
}

/** 同一目录下的派生文件（<name>.src / <name>.tmp） */
function siblingPath(mainPath, suffix) {
    const dir = path.dirname(mainPath);
    const p = path.resolve(dir, path.basename(mainPath) + String(suffix));
    if (!p.startsWith(dir + path.sep)) return '';
    if (path.dirname(p) !== dir) return '';
    return p;
}

function runFfmpegToJpeg(srcFile, outFile) {
    return new Promise((resolve, reject) => {
        const args = [
            '-hide_banner', '-nostdin', '-loglevel', 'error',
            '-i', srcFile,
            '-frames:v', '1',
            '-vf', 'scale=' + COVER_W + ':-2',
            '-q:v', '4',
            '-f', 'image2', '-y', outFile,
        ];
        const child = spawn(ffmpegBin(), args, { windowsHide: true, shell: false });
        let err = '';
        const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
            reject(Object.assign(new Error('封面转码超时'), { code: 'TIMEOUT' }));
        }, TIMEOUT_MS);
        if (timer.unref) timer.unref();
        child.stderr.on('data', (d) => { err += String(d); if (err.length > 2000) err = err.slice(-1000); });
        child.on('error', (e) => {
            clearTimeout(timer);
            reject(Object.assign(new Error('ffmpeg 启动失败：' + e.message), { code: 'FFMPEG_MISSING' }));
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) return resolve();
            reject(Object.assign(new Error('封面转码失败：' + err.split('\n').slice(-2).join(' ')), { code: 'FFMPEG_FAILED' }));
        });
    });
}

/**
 * 保证某张封面有本地 JPEG，返回绝对路径。
 * @param {string} rawUrl
 * @returns {Promise<string>}
 */
async function ensureJpeg(rawUrl) {
    const url = safeUrl(rawUrl);
    const name = cacheName(url);
    const out = cachePath(name);
    if (!out) throw Object.assign(new Error('缓存文件名不合法'), { code: 'BAD_NAME' });

    try {
        const st = fs.statSync(out);
        if (st.isFile() && st.size > 512) return out;
    } catch (e) { /* 继续生成 */ }

    if (inflight.has(name)) return inflight.get(name);

    const task = (async () => {
        fs.mkdirSync(path.dirname(out), { recursive: true });

        /* ★ 重定向必须逐跳校验（审查 P1-1）：
           用 redirect:'follow' 会让 undici 自己跟到 302 的目标 —— 就算最后再核对
           res.url，中间那一跳**已经打到内网了**。这里改成 manual，每一跳都重新过
           safeUrl（协议 + 端口 + 域名白名单），最多 3 跳。 */
        let target = url;
        let res = null;
        for (let hop = 0; hop < 4; hop++) {
            res = await fetch(target, {
                signal: AbortSignal.timeout(TIMEOUT_MS),
                redirect: 'manual',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
                    'Accept': 'image/avif,image/webp,image/heic,image/*,*/*',
                    'Referer': 'https://www.hongguo.com/',
                },
            });
            const code = res.status;
            const loc = res.headers.get('location');
            if (code >= 300 && code < 400 && loc) {
                if (hop >= 3) {
                    throw Object.assign(new Error('封面重定向次数过多'), { code: 'BAD_REDIRECT' });
                }
                // 消费掉 3xx 的 body，避免连接悬挂
                try { await res.arrayBuffer(); } catch (e) { /* 忽略 */ }
                // 相对 Location 要基于当前跳解析；safeUrl 会再校验一遍
                target = safeUrl(new URL(loc, target).toString());
                continue;
            }
            break;
        }
        if (!res) throw Object.assign(new Error('封面请求没有响应'), { code: 'NO_RESPONSE' });
        if (!res.ok) throw Object.assign(new Error('封面下载失败 HTTP ' + res.status), { code: 'HTTP_' + res.status });
        const len = Number(res.headers.get('content-length') || 0);
        if (len > MAX_BYTES) throw Object.assign(new Error('封面太大'), { code: 'TOO_BIG' });
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_BYTES) throw Object.assign(new Error('封面太大'), { code: 'TOO_BIG' });
        if (buf.length < 100) throw Object.assign(new Error('封面内容为空'), { code: 'EMPTY' });

        // 已经是 JPEG 就直接落盘（省一次 ffmpeg）
        if (buf[0] === 0xFF && buf[1] === 0xD8) {
            fs.writeFileSync(out, buf);
            return out;
        }

        const tmpSrc = siblingPath(out, '.src');
        const tmpOut = siblingPath(out, '.tmp');
        if (!tmpSrc || !tmpOut) throw Object.assign(new Error('临时路径不合法'), { code: 'BAD_PATH' });
        fs.writeFileSync(tmpSrc, buf);
        try {
            await runFfmpegToJpeg(tmpSrc, tmpOut);
            const st = fs.statSync(tmpOut);
            if (!st.size) throw Object.assign(new Error('转码产物为空'), { code: 'EMPTY_OUT' });
            fs.renameSync(tmpOut, out);
        } finally {
            try { if (fs.existsSync(tmpSrc)) fs.unlinkSync(tmpSrc); } catch (e) { /* 忽略 */ }
            try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (e) { /* 忽略 */ }
        }
        return out;
    })().finally(() => {
        inflight.delete(name);
        // 新转码完顺手做一次容量清理（缓存命中不走这里，不会每次请求都扫）
        try { sweepCovers(); } catch (e) { /* 忽略 */ }
    });

    inflight.set(name, task);
    return task;
}

/** 缓存盘点 */
function coverStats() {
    const dir = cacheDir();
    let files = 0;
    let bytes = 0;
    try {
        for (const f of fs.readdirSync(dir)) {
            if (!NAME_RE.test(f)) continue;
            try {
                const st = fs.statSync(path.join(dir, f));
                if (st.isFile()) { files += 1; bytes += st.size; }
            } catch (e) { /* 忽略 */ }
        }
    } catch (e) { /* 目录不存在 */ }
    return { dir, files, bytes, limit: MAX_COVER_BYTES };
}

/** 超过上限时按 mtime 删最旧（搜索一页 24 张，长期用会无限涨） */
function sweepCovers() {
    const dir = cacheDir();
    let entries = [];
    try {
        for (const f of fs.readdirSync(dir)) {
            if (!NAME_RE.test(f)) continue;
            const p = path.join(dir, f);
            try {
                const st = fs.statSync(p);
                if (st.isFile()) entries.push({ p, size: st.size, mtime: st.mtimeMs });
            } catch (e) { /* 忽略 */ }
        }
    } catch (e) { return { removed: 0, freed: 0 }; }
    let total = entries.reduce((a, x) => a + x.size, 0);
    if (total <= MAX_COVER_BYTES) return { removed: 0, freed: 0 };
    entries.sort((a, b) => a.mtime - b.mtime);
    let removed = 0;
    let freed = 0;
    for (const it of entries) {
        if (total <= MAX_COVER_BYTES * 0.8) break;
        try { fs.unlinkSync(it.p); total -= it.size; removed += 1; freed += it.size; } catch (e) { /* 忽略 */ }
    }
    return { removed, freed };
}

function clearCovers() {
    const dir = cacheDir();
    let removed = 0;
    let freed = 0;
    try {
        for (const f of fs.readdirSync(dir)) {
            if (!NAME_RE.test(f) && !/^[0-9a-f]{32}\.jpg\.(src|tmp)$/.test(f)) continue;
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
    return { removed, freed };
}

module.exports = { ensureJpeg, safeUrl, cacheName, cachePath, coverStats, clearCovers, sweepCovers, _cacheDir: cacheDir };

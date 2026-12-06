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
    if (!HOST_RE.test(u.hostname.toLowerCase())) {
        throw Object.assign(new Error('不允许的封面域名：' + u.hostname), { code: 'BAD_HOST' });
    }
    return u.toString();
}

/** URL → 缓存文件名（纯 hex，不含任何路径分隔符） */
function cacheName(url) {
    return crypto.createHash('sha256').update(url).digest('hex').slice(0, 32) + '.jpg';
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

        const res = await fetch(url, {
            signal: AbortSignal.timeout(TIMEOUT_MS),
            // 允许 CDN 重定向，但落点必须重新过白名单 —— 否则白名单域 302 到
            // 127.0.0.1 / 169.254.x 就能把本进程变成 SSRF 跳板
            redirect: 'follow',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
                'Accept': 'image/avif,image/webp,image/heic,image/*,*/*',
                'Referer': 'https://www.hongguo.com/',
            },
        });
        // 校验最终落点
        try {
            const finalHost = new URL(res.url || url).hostname.toLowerCase();
            if (!HOST_RE.test(finalHost)) {
                throw Object.assign(new Error('封面被重定向到不允许的域名：' + finalHost), { code: 'BAD_REDIRECT' });
            }
        } catch (e) {
            if (e && e.code === 'BAD_REDIRECT') throw e;
            throw Object.assign(new Error('封面响应地址无效'), { code: 'BAD_REDIRECT' });
        }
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
    })().finally(() => { inflight.delete(name); });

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
    return { dir, files, bytes };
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

module.exports = { ensureJpeg, safeUrl, cacheName, cachePath, coverStats, clearCovers, _cacheDir: cacheDir };

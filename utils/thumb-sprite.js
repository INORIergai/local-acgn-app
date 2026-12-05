/**
 * utils/thumb-sprite.js —— 进度条 hover 缩略图（P2）
 * ------------------------------------------------------------------
 * 方案（业界标准做法，YouTube/Bilibili 同款）：
 *   1. 用 ffmpeg 从视频里按固定间隔抽帧，缩到小尺寸，横向拼成一张 sprite 长图；
 *   2. 生成 WebVTT 文件，每条 cue 用 `#xywh=x,y,w,h` 指明该时间点对应 sprite 的哪一格；
 *   3. 前端 hover 进度条时按时间找到 cue，用 background-position 切出对应格。
 *
 * 为什么不用「hover 时实时截帧」：那需要解码到任意时间点，代价高且卡顿。
 * sprite 一次生成、之后纯静态读取，hover 零延迟。
 *
 * 约束：
 *   · 只对**本地文件**生效（在线 m3u8 流没有可寻址路径）；
 *   · 生成是**异步后台任务**，不阻塞播放；未生成完时 hover 静默不显示；
 *   · 结果缓存到磁盘（同一文件按 mtime+size 判脏），二次播放直接命中；
 *   · ffmpeg 不存在/失败时整体静默降级，不影响播放。
 *
 * ffmpeg 调用方式与 utils/anime-downloader.js 一致：`spawn('ffmpeg', 参数数组)`
 * —— 可执行文件名是字面量，参数是数组，不经过 shell。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

/* ---- 抽帧参数（改这里要同时改前端常量） ---- */
const THUMB_W = 160;          // 单格宽
const THUMB_H = 90;           // 单格高（16:9）
const COLS = 10;              // 每行格数
const INTERVAL = 10;          // 每隔多少秒一格
const MAX_CELLS = 600;        // 上限（600 格 = 100 分钟 @10s；更长的视频拉大间隔）

let _ffmpegOk = null;

/** ffmpeg 是否可用（探测一次，结果缓存） */
function ffmpegAvailable() {
    if (_ffmpegOk !== null) return _ffmpegOk;
    try {
        const r = spawnSync('ffmpeg', ['-version'], { timeout: 8000, windowsHide: true });
        _ffmpegOk = !!(r && r.status === 0);
    } catch (e) {
        _ffmpegOk = false;
    }
    return _ffmpegOk;
}

/** 缓存目录：跟数据目录走（与 cache-paths 同思路，避免落 C 盘） */
function cacheDir() {
    try {
        const config = require('./config');
        const base = config.cacheDir || config.dataDir || path.join(__dirname, '..', 'data');
        return path.join(base, 'thumb-sprites');
    } catch (e) {
        return path.join(__dirname, '..', 'data', 'thumb-sprites');
    }
}

/** 按「路径 + mtime + size」算缓存键 —— 文件改了自动失效。
 *  只用于文件命名去重，不承担任何安全职责，所以不需要加盐/慢哈希。 */
function cacheKeyOf(videoPath) {
    let st;
    try { st = fs.statSync(videoPath); } catch (e) { return ''; }
    const raw = videoPath + '|' + st.size + '|' + Math.round(st.mtimeMs);
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 20);
}

/** 读视频时长（秒）；失败返回 0 */
function probeDuration(videoPath) {
    try {
        const r = spawnSync('ffmpeg', ['-hide_banner', '-i', videoPath], {
            timeout: 20000, windowsHide: true, encoding: 'utf8'
        });
        const err = String((r && r.stderr) || '');
        const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (!m) return 0;
        return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    } catch (e) { return 0; }
}

/** 是否含视频流（纯音频文件抽不出帧，必须提前判） */
function hasVideoStream(videoPath) {
    try {
        const r = spawnSync('ffmpeg', ['-hide_banner', '-i', videoPath], {
            timeout: 20000, windowsHide: true, encoding: 'utf8'
        });
        return /Stream #\d+:\d+.*Video:/.test(String((r && r.stderr) || ''));
    } catch (e) { return false; }
}

/** 把秒格式化成 WebVTT 时间戳：HH:MM:SS.mmm */
function vttTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s - h * 3600 - m * 60;
    const pad = (n, w) => String(Math.floor(n)).padStart(w, '0');
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(r, 2) + '.' + pad(Math.round((r % 1) * 1000), 3);
}

/**
 * 生成 WebVTT（纯函数，可单测）。
 * @param {number} duration 视频时长（秒）
 * @param {number} interval 每格间隔（秒）
 * @returns {string} WebVTT 文本
 */
function buildVtt(duration, interval) {
    const dur = Math.max(0, Number(duration) || 0);
    const step = Math.max(1, Number(interval) || INTERVAL);
    const lines = ['WEBVTT', ''];
    const cells = Math.min(MAX_CELLS, Math.max(1, Math.ceil(dur / step)));
    for (let i = 0; i < cells; i++) {
        const start = i * step;
        const end = Math.min(dur, (i + 1) * step);
        const x = (i % COLS) * THUMB_W;
        const y = Math.floor(i / COLS) * THUMB_H;
        lines.push(String(i + 1));
        lines.push(vttTime(start) + ' --> ' + vttTime(end));
        lines.push('thumb.jpg#xywh=' + x + ',' + y + ',' + THUMB_W + ',' + THUMB_H);
        lines.push('');
    }
    return lines.join('\n');
}

/** 解析 WebVTT 里的一条 cue（纯函数，可单测）。返回 {x,y,w,h} 或 null */
function parseXywh(cueText) {
    const m = String(cueText || '').match(/#xywh=(\d+),(\d+),(\d+),(\d+)/);
    if (!m) return null;
    return { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) };
}

/** 解析 VTT 时间戳为秒（纯函数） */
function parseVttTime(t) {
    const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!m) return NaN;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number('0.' + m[4]) : 0);
}

/**
 * 解析整份 WebVTT，返回 cue 数组（纯函数，可单测）。
 * @returns {Array<{start:number,end:number,x:number,y:number,w:number,h:number}>}
 */
function parseVtt(text) {
    const out = [];
    const blocks = String(text || '').split(/\r?\n\r?\n/);
    for (const b of blocks) {
        const lines = b.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (!lines.length || /^WEBVTT/.test(lines[0])) continue;
        const ti = lines.findIndex((l) => l.includes('-->'));
        if (ti < 0) continue;
        const parts = lines[ti].split('-->');
        const start = parseVttTime(parts[0]);
        // parts[1] 形如 " 00:00:10.000"（前导空格），必须先 trim 再取第一段，
        // 否则 split(/\s+/)[0] 会拿到空串 → NaN → 整条 cue 被丢（实测踩过）
        const end = parseVttTime(String(parts[1] || '').trim().split(/\s+/)[0]);
        const xywh = parseXywh(lines[ti + 1] || '');
        if (!Number.isFinite(start) || !Number.isFinite(end) || !xywh) continue;
        out.push({ start, end, x: xywh.x, y: xywh.y, w: xywh.w, h: xywh.h });
    }
    return out;
}

/** 查某时间点对应的 cue（二分查找；cues 按 start 升序） */
function cueAt(cues, t) {
    if (!Array.isArray(cues) || !cues.length) return null;
    let lo = 0, hi = cues.length - 1, ans = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cues[mid].start <= t) { ans = cues[mid]; lo = mid + 1; }
        else { hi = mid - 1; }
    }
    return ans;
}

/* ---- 生成任务状态（同一文件不重复起任务） ---- */
const jobs = new Map();   // key → { status:'running'|'done'|'failed', error, at }

function spritePaths(videoPath) {
    const key = cacheKeyOf(videoPath);
    if (!key) return null;
    const dir = cacheDir();
    return { key, dir, jpg: path.join(dir, key + '.jpg'), vtt: path.join(dir, key + '.vtt') };
}

/** 缓存是否已就绪 */
function isReady(videoPath) {
    const p = spritePaths(videoPath);
    if (!p) return false;
    try { return fs.existsSync(p.jpg) && fs.existsSync(p.vtt); } catch (e) { return false; }
}

/**
 * 起一个后台生成任务（不阻塞）。
 * @returns {{status:string, error?:string}} 已在跑返回 running；已完成返回 done
 */
function ensureSprite(videoPath) {
    const p = spritePaths(videoPath);
    if (!p) return { status: 'failed', error: '文件不可访问' };
    if (isReady(videoPath)) return { status: 'done' };
    if (!ffmpegAvailable()) return { status: 'failed', error: '未安装 ffmpeg' };
    const cur = jobs.get(p.key);
    if (cur && cur.status === 'running') return { status: 'running' };

    const job = { status: 'running', error: '', at: Date.now() };
    jobs.set(p.key, job);

    try { fs.mkdirSync(p.dir, { recursive: true }); } catch (e) {
        job.status = 'failed'; job.error = e.message; return { status: 'failed', error: e.message };
    }

    const duration = probeDuration(videoPath);
    if (!duration) {
        job.status = 'failed'; job.error = '读不到时长';
        return { status: 'failed', error: '读不到视频时长' };
    }
    /* 没有视频流（纯音频封装 / 下载坏的文件）时 ffmpeg 会报
       "Output file does not contain any stream" —— 提前探一次给出可读错误，
       否则前端只会一直轮询到超时（实测踩过）。 */
    if (!hasVideoStream(videoPath)) {
        job.status = 'failed'; job.error = '文件没有视频流（纯音频或封装损坏）';
        return { status: 'failed', error: '文件没有视频流（纯音频或封装损坏）' };
    }
    // 超过上限时拉大间隔，保证格子数不超 MAX_CELLS
    const interval = Math.max(INTERVAL, Math.ceil(duration / MAX_CELLS));
    const cells = Math.min(MAX_CELLS, Math.max(1, Math.ceil(duration / interval)));
    const rows = Math.ceil(cells / COLS);

    /* ffmpeg：抽帧 → 缩放 → tile 拼图。一次编码搞定，不落中间帧。
       与 utils/anime-downloader.js 同构：可执行文件名是字面量，参数是数组，无 shell。 */
    const vf = 'fps=1/' + interval
        + ',scale=' + THUMB_W + ':' + THUMB_H + ':force_original_aspect_ratio=decrease'
        + ',pad=' + THUMB_W + ':' + THUMB_H + ':(ow-iw)/2:(oh-ih)/2:black'
        + ',tile=' + COLS + 'x' + rows;
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', videoPath,
        '-vf', vf, '-frames:v', '1', '-q:v', '4', p.jpg];

    const child = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    if (child.stderr) {
        child.stderr.on('data', (d) => { stderr += String(d); if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    }
    child.on('error', (e) => { job.status = 'failed'; job.error = e.message; });
    child.on('close', (code) => {
        if (code === 0 && fs.existsSync(p.jpg)) {
            try { fs.writeFileSync(p.vtt, buildVtt(duration, interval), 'utf8'); job.status = 'done'; }
            catch (e) { job.status = 'failed'; job.error = e.message; }
        } else {
            job.status = 'failed';
            job.error = stderr.trim().slice(-300) || ('ffmpeg exit ' + code);
            try { if (fs.existsSync(p.jpg)) fs.unlinkSync(p.jpg); } catch (e) { /* 忽略 */ }
        }
    });
    return { status: 'running' };
}

/** 读某个视频的 sprite 元信息（前端 hover 用） */
function getSpriteInfo(videoPath) {
    const p = spritePaths(videoPath);
    if (!p) return null;
    if (!isReady(videoPath)) return null;
    let cues = [];
    try { cues = parseVtt(fs.readFileSync(p.vtt, 'utf8')); } catch (e) { return null; }
    if (!cues.length) return null;
    return { key: p.key, cues, w: THUMB_W, h: THUMB_H, cols: COLS };
}

/** 查某视频的生成任务状态（前端据此决定是否继续轮询） */
function jobStatus(videoPath) {
    const p = spritePaths(videoPath);
    if (!p) return { status: 'failed', error: '文件不可访问' };
    const j = jobs.get(p.key);
    if (!j) return { status: 'idle', error: '' };
    return { status: j.status, error: j.error || '' };
}

module.exports = {
    THUMB_W, THUMB_H, COLS, INTERVAL, MAX_CELLS,
    ffmpegAvailable, cacheDir, cacheKeyOf,
    buildVtt, parseVtt, parseXywh, parseVttTime, cueAt,
    ensureSprite, isReady, getSpriteInfo, spritePaths, jobStatus, hasVideoStream
};

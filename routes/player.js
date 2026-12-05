// ================================================================
// routes/player.js —— round173g 播放器增强接口
//   GET /api/player/subtitles?path=<视频绝对路径>   扫描同名/子目录字幕
//   GET /api/player/subtitle-file?path=<字幕路径>   读字幕并转 WebVTT
//   ★ 路径一律过 isPathAllowed 白名单（防任意文件读取）；不用裸正则（中文路径坑）
// ================================================================

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { isPathAllowed } = require('../utils/path-guard');
const { toVtt } = require('../utils/subtitle-convert');
/* P2 字幕三段降级匹配：纯函数层在 utils/subtitle-match.js（可直接单测），
   这里只引用，不重复实现 —— 两份实现必然漂移。 */
const { SUB_EXT, subMatchLevel, isSubFor } = require('../utils/subtitle-match');

const SUB_DIRS = ['', '字幕', 'subs', 'subtitles'];

/* 字幕三段降级匹配的实现与说明见 utils/subtitle-match.js 顶部注释。
   常见命名都覆盖：番名.chs.srt / 番名 第01话.chs.srt / 番名.S01E02.zh.srt /
   番名 - 01.srt / 视频带 1080P 尾巴而字幕不带。 */

router.get('/subtitles', (req, res) => {
  try {
    const videoPath = decodeURIComponent(String(req.query.path || ''));
    if (!videoPath || !fs.existsSync(videoPath)) return res.json({ code: 0, data: [] });
    if (!isPathAllowed(videoPath)) return res.json({ code: 0, data: [] }); // 不在白名单 → 静默空，不报错打扰
    const dir = path.dirname(videoPath);
    const base = path.basename(videoPath, path.extname(videoPath));
    const found = [];
    const seen = new Set();
    for (const sub of SUB_DIRS) {
      const d = sub ? path.join(dir, sub) : dir;
      if (!fs.existsSync(d)) continue;
      let names = [];
      try { names = fs.readdirSync(d); } catch (e) { continue; }
      for (const n of names) {
        // P2：三段降级匹配，等级越低（数字越小）越精确
        const level = subMatchLevel(base, n);
        if (!level) continue;
        const full = path.join(d, n);
        if (seen.has(full)) continue;
        seen.add(full);
        found.push({
          path: full, name: n,
          lang: /\.chs|\.sc|\.zh|\.cn|简|中/.test(n) ? '中文' : (/\.en|\.eng|\.jp|\.ja/.test(n) ? '英文' : '默认'),
          ext: path.extname(n).toLowerCase().slice(1),
          level
        });
      }
    }
    // 精确匹配排前面，前端默认挂第一条
    found.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
    res.json({ code: 0, data: found });
  } catch (e) { res.json({ code: 0, data: [] }); }
});

/** v6.4.0②：本地字幕库搜索——按标题在媒体目录递归找 srt/ass/vtt（在线流也能挂本地字幕） */
router.get('/subtitle-library', (req, res) => {
    try {
        const kw = String(req.query.title || '').trim();
        if (kw.length < 2) return res.json({ code: 0, data: [] });
        const config = require('../utils/config');
        const roots = [];
        for (const key of ['scanFolders', 'animeFolders', 'filmFolders', 'cartoonFolders']) {
            for (const d of (config[key] || [])) if (d) roots.push(d);
        }
        const SUB_EXT = new Set(['.srt', '.ass', '.ssa', '.vtt']);
        const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '').trim();
        const key = norm(kw);
        const found = [];
        let scanned = 0;
        const MAX_SCAN = 12000;
        const walk = (dir, depth) => {
            if (depth > 4 || scanned > MAX_SCAN || found.length >= 30) return;
            let names;
            try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
            for (const ent of names) {
                if (scanned > MAX_SCAN || found.length >= 30) break;
                if (ent.isDirectory()) {
                    if (/^(node_modules|\.git|__pycache__|\.cache)$/i.test(ent.name)) continue;
                    walk(path.join(dir, ent.name), depth + 1);
                } else if (ent.isFile() && SUB_EXT.has(path.extname(ent.name).toLowerCase())) {
                    scanned++;
                    const stem = norm(path.basename(ent.name, path.extname(ent.name)));
                    // 标题互相包含（字幕名含番名，或番名含字幕名前缀）
                    if (stem && (stem.includes(key) || key.includes(stem))) {
                        const full = path.join(dir, ent.name);
                        if (isPathAllowed(full)) found.push({ path: full, name: ent.name, ext: path.extname(ent.name).toLowerCase().slice(1) });
                    }
                }
            }
        };
        for (const root of roots) { if (scanned > MAX_SCAN || found.length >= 30) break; walk(root, 0); }
        res.json({ code: 0, data: found, scanned });
    } catch (e) { res.json({ code: 0, data: [], msg: e.message }); }
});

/** v6.4.0①：ASS 结构化样式（前端 HTML 字幕层用），非 ASS 返回空 cues */
router.get('/subtitle-styled', (req, res) => {
  try {
    const subPath = decodeURIComponent(String(req.query.path || ''));
    if (!subPath || !fs.existsSync(subPath)) return res.json({ code: 0, data: { cues: [] } });
    if (!isPathAllowed(subPath)) return res.json({ code: 0, data: { cues: [] } });
    const ext = path.extname(subPath).toLowerCase();
    if (!['.ass', '.ssa'].includes(ext)) return res.json({ code: 0, data: { cues: [] } });
    const { parseAssStyles } = require('../utils/ass-style');
    const raw = fs.readFileSync(subPath, 'utf8');
    res.json({ code: 0, data: parseAssStyles(raw) });
  } catch (e) { res.json({ code: 0, data: { cues: [] }, msg: e.message }); }
});

router.get('/subtitle-file', (req, res) => {
  try {
    const subPath = decodeURIComponent(String(req.query.path || ''));
    if (!subPath || !fs.existsSync(subPath)) return res.status(404).send('字幕文件不存在');
    if (!isPathAllowed(subPath)) return res.status(403).send('路径不在允许范围');
    if (!SUB_EXT.has(path.extname(subPath).toLowerCase())) return res.status(400).send('不支持的字幕格式');
    const vtt = toVtt(subPath);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(vtt);
  } catch (e) { res.status(500).send('字幕转换失败: ' + e.message); }
});

/* ==================================================================
   P2 进度条 hover 缩略图
   ------------------------------------------------------------------
   GET  /api/player/thumb-sprite?path=      查 sprite 元信息（未生成返回 ready:false 并顺手触发生成）
   POST /api/player/thumb-sprite            显式触发生成（异步，不阻塞）
   GET  /api/player/thumb-sprite.jpg?key=   读 sprite 图（key 是服务端算的哈希，客户端无法构造路径）
   ================================================================== */
const thumb = require('../utils/thumb-sprite');

router.get('/thumb-sprite', (req, res) => {
  try {
    const videoPath = decodeURIComponent(String(req.query.path || ''));
    if (!videoPath || !fs.existsSync(videoPath)) return res.json({ code: 0, data: { ready: false, reason: '文件不存在' } });
    if (!isPathAllowed(videoPath)) return res.json({ code: 0, data: { ready: false, reason: '路径不在允许范围' } });
    const info = thumb.getSpriteInfo(videoPath);
    if (!info) {
      // 未生成：先看任务是否已明确失败（无视频流/无 ffmpeg）→ 直接告诉前端别轮询
      const prev = thumb.jobStatus(videoPath);
      if (prev.status === 'failed') {
        return res.json({ code: 0, data: { ready: false, status: 'failed', reason: prev.error } });
      }
      // 否则顺手触发生成（异步），前端拿 ready:false 后轮询
      const st = thumb.ensureSprite(videoPath);
      return res.json({ code: 0, data: { ready: false, status: st.status, reason: st.error || '' } });
    }
    res.json({ code: 0, data: { ready: true, key: info.key, cues: info.cues, w: info.w, h: info.h, cols: info.cols } });
  } catch (e) { res.json({ code: -1, msg: e.message, data: { ready: false } }); }
});

router.post('/thumb-sprite', (req, res) => {
  try {
    const videoPath = decodeURIComponent(String((req.body && req.body.path) || req.query.path || ''));
    if (!videoPath || !fs.existsSync(videoPath)) return res.json({ code: -1, msg: '文件不存在' });
    if (!isPathAllowed(videoPath)) return res.json({ code: -1, msg: '路径不在允许范围' });
    const st = thumb.ensureSprite(videoPath);
    res.json({ code: 0, data: st });
  } catch (e) { res.json({ code: -1, msg: e.message }); }
});

// sprite 图只按 key 取（key 是 hash，客户端无法构造任意路径）
router.get('/thumb-sprite.jpg', (req, res) => {
  try {
    const key = String(req.query.key || '');
    if (!/^[0-9a-f]{20}$/.test(key)) return res.status(400).json({ code: -1, msg: 'bad key' });
    const f = path.join(thumb.cacheDir(), key + '.jpg');
    if (!fs.existsSync(f)) return res.status(404).json({ code: -1, msg: 'not found' });
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');   // 内容按 key 不可变
    res.sendFile(f);
  } catch (e) { res.status(500).json({ code: -1, msg: '读取失败' }); }
});

module.exports = router;

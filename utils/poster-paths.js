/**
 * v6.9.44 · 海报路径口径（全项目唯一）
 * ------------------------------------------------------------------
 * 背景：数据库里 localPosterPath 历史上混了三种写法 ——
 *   ① 'cache/posters/xxx.jpg'                      相对路径（正确）
 *   ② 'C:\...\CinemaVault-Cache\posters\xxx.jpg' 绝对路径（换机即废）
 *   ③ 'D:\媒体库\...\xxx.jpg'                     扫描目录里的原图（媒体库一挪就废）
 *
 * 现在统一成 ①：**只记文件名，文件本身放在缓存根下**。
 * 缓存根由 utils/cache-paths.js 决定（跟着安装目录走），服务端 /poster/:hash
 * 按「缓存根 + basename」解析，所以应用搬到别的盘、缓存跟着走都不会坏。
 *
 * 库里的 localPosterPath 只表达「缓存里的哪一张」；
 * 媒体目录里的原图由 utils/poster-recover.js 在需要时现找，不入库。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { cacheSub } = require('./cache-paths');

/** 库里 localPosterPath 的规范前缀 */
const REL_PREFIX = 'cache/posters/';

/** 取文件名（兼容 Windows 反斜杠 / URL / 绝对路径） */
function baseName(v) {
    if (!v) return '';
    let s = String(v).trim();
    if (/^https?:\/\//i.test(s)) s = s.split('?')[0];
    s = s.replace(/\\/g, '/');
    const b = s.split('/').pop() || '';
    return (b === '.' || b === '..') ? '' : b;
}

/** 缓存根下这张图的绝对路径 */
function cacheAbs(v) {
    const b = baseName(v);
    return b ? path.join(cacheSub('posters'), b) : '';
}

/** 库里应该写的相对路径 */
function posterRel(v) {
    const b = baseName(v);
    return b ? REL_PREFIX + b : '';
}

/** 这张图是不是真的在缓存里 */
function inCache(v) {
    const abs = cacheAbs(v);
    if (!abs) return false;
    try { return fs.existsSync(abs); } catch (e) { return false; }
}

/**
 * 归一化要写进库的 localPosterPath。
 * 在缓存里 → 相对路径；
 * 不在缓存里、但原路径真实存在 → 原样保留（当离线重建源，poster-recover 靠它恢复）；
 * 都不行 → 相对路径（悬空引用，体检会标 missing，/poster/:hash 会尝试重建）。
 */
function normalizeLocalPosterPath(v) {
    const raw = String(v || '').trim();
    if (!raw) return '';
    if (inCache(raw)) return posterRel(raw);
    try {
        if (path.isAbsolute(raw) && fs.existsSync(raw)) return raw;
    } catch (e) { /* 忽略 */ }
    return posterRel(raw);
}

module.exports = {
    REL_PREFIX, baseName, cacheAbs, posterRel, inCache, normalizeLocalPosterPath,
};

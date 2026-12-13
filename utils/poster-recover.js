'use strict';
/**
 * v6.9.42 · 海报缓存按需恢复
 * ------------------------------------------------------------------
 * 背景：6.9.37 的安装器误删过一次 CinemaVault-Cache，数据库里 posterPath
 * 仍留着文件名，但文件已经不在 → 首页/书架所有封面 404，前端只能显示黑块
 * 占位，卡片的环境色（从封面取色）也随之消失。
 *
 * 这个模块只做本地文件恢复，不联网、不接受完整路径：
 *   1) localPosterPath 指向缓存之外的本地文件 → 复制进缓存；
 *   2) 视频同目录的 sidecar（-poster.jpg / poster.jpg / 同名图）→ 复制进缓存。
 * comic / novel 的内嵌封面交给后台「补封面」任务（utils/enrich-covers.js）。
 *
 * 入参 hash 只当作文件名使用：先做 basename，再限制字符集；所有落盘路径都由
 * 缓存根 + basename 拼出，不会跟随请求里的目录分隔符。
 */

const fs = require('fs');
const path = require('path');
const { cacheSub } = require('./cache-paths');
const { db } = require('./db');

const SAFE_NAME = /^[A-Za-z0-9._\-\u4e00-\u9fa5]{1,200}$/;

/* 漫画/小说按需重建封面要渲染 PDF，比较吃内存 —— 用一条串行链兜住，
   避免首页同时请求 7 张封面时把 7 个 PDF 同时喂给浏览器。 */
let _genChain = Promise.resolve();
function serial(fn) {
    const p = _genChain.then(fn, fn);
    _genChain = p.then(() => {}, () => {});
    return p;
}

function copyIntoCache(src, dest) {
    try {
        if (!src || !fs.existsSync(src)) return null;
        const st = fs.statSync(src);
        if (!st.isFile() || st.size < 256) return null;   // 0 字节/坏图不恢复
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        return fs.existsSync(dest) ? dest : null;
    } catch (e) {
        return null;
    }
}

/**
 * @param {string} hash 缓存文件名（来自 /api/movie/poster/:hash）
 * @returns {Promise<string|null>} 恢复后的缓存绝对路径；无法恢复返回 null
 */
async function recoverPosterFromSource(hash) {
    try {
        const name = path.basename(String(hash || ''));
        if (!SAFE_NAME.test(name)) return null;

        const row = db.prepare(
            `SELECT id, type, filePath, posterPath, localPosterPath
             FROM movies
             WHERE posterPath = ? OR localPosterPath LIKE ?
             LIMIT 1`
        ).get(name, '%' + name);
        if (!row) return null;

        const dest = path.join(cacheSub('posters'), name);

        /* 1) localPosterPath 指向缓存之外的本地文件
           ★ v6.9.44：判据从「路径里有没有 cache/posters」改成「解析后的绝对路径在不在
             当前缓存根里」。旧写法会把**旧缓存目录的绝对路径**（…\runtime\cache\posters\x.jpg）
             误判成「已经在缓存里」而跳过恢复 —— 而那个文件恰恰是缓存被搬走后仅存的副本。 */
        const lp = row.localPosterPath ? String(row.localPosterPath) : '';
        if (lp) {
            const abs = path.isAbsolute(lp) ? lp : path.resolve(__dirname, '..', lp);
            const cacheRootNow = path.resolve(cacheSub('posters')) + path.sep;
            const inCacheRoot = path.resolve(abs).startsWith(cacheRootNow);
            if (!inCacheRoot && fs.existsSync(abs)) {
                const hit = copyIntoCache(abs, dest);
                if (hit) return hit;
            }
        }

        const type = String(row.type || 'jav').toLowerCase();

        /* 2) 视频同目录 sidecar（漫画/小说文件本身不是图片，跳过） */
        if (row.filePath && type !== 'comic' && type !== 'novel') {
            try {
                const { findLocalCover } = require('./nfo_utils');
                const hit = copyIntoCache(findLocalCover(row.filePath), dest);
                if (hit) return hit;
            } catch (e) { /* 忽略 */ }
        }

        /* 3) 漫画/小说：按需从内容页重建（EPUB 解压 / PDF 首页渲染），串行执行 */
        if (row.filePath && (type === 'comic' || type === 'novel')) {
            try {
                const r = await serial(async () => {
                    const { autoCover } = require('./cover-fallback');
                    return autoCover(db, row.id, { searchFirst: false, force: true });
                });
                if (r && r.ok && r.posterPath) {
                    const p = path.join(cacheSub('posters'), path.basename(String(r.posterPath)));
                    if (fs.existsSync(p)) return p;
                }
            } catch (e) { /* 忽略 */ }
        }
    } catch (e) { /* 恢复失败就当没有，交给前端占位 */ }
    return null;
}

module.exports = { recoverPosterFromSource };

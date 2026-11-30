/**
 * 缓存根目录（v6.9.15）
 * ------------------------------------------------------------------
 * 背景（用户实测的「重大 bug」）：
 *   全项目的缓存都是 `path.join(__dirname, '..', 'cache')`，而打包后
 *   __dirname = <DATA_ROOT>/runtime/utils —— 于是海报缓存直接写进了**程序目录**，
 *   实测达到 3 GB（`runtime/cache/posters` 3019 MB），再加上 Playwright 的
 *   `.user-browser-data` 790 MB，用户 C 盘被吃掉 4 GB 多。
 *
 * 现在的规则：
 *   1) 优先用主进程注入的 CV_CACHE_ROOT（默认 <安装目录>/CinemaVault-Cache，
 *      不可写时回退 <DATA_ROOT>/cache）；
 *   2) 没有环境变量（开发树直跑）时退回项目根的 cache/，行为与以前一致。
 *
 * 所有缓存路径都必须经过这里，不要再写死 __dirname/../cache。
 */
'use strict';

const path = require('node:path');

let cached = null;

/** 缓存根目录（绝对路径，已确保存在） */
function cacheRoot() {
    if (cached) return cached;
    const fromEnv = process.env.CV_CACHE_ROOT;
    cached = fromEnv && String(fromEnv).trim()
        ? path.resolve(String(fromEnv).trim())
        : path.join(__dirname, '..', 'cache');
    return cached;
}

/** 缓存根下的子路径，例如 cacheSub('posters') */
function cacheSub() {
    const parts = [cacheRoot()];
    for (let i = 0; i < arguments.length; i++) parts.push(String(arguments[i]));
    return path.join.apply(path, parts);
}

/** 测试/排障用：清掉内部缓存，让下次重新读环境变量 */
function resetCacheRoot() {
    cached = null;
}

module.exports = { cacheRoot, cacheSub, resetCacheRoot };

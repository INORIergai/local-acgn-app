'use strict';
/**
 * 缓存根与 runtime 旧路径的对齐（v6.9.34）
 * ------------------------------------------------------------------
 * 背景：6.9.15 把缓存根从 <DATA_ROOT>/runtime/cache 下沉到跟程序同盘的
 * CinemaVault-Cache，并在原处建 junction 兼容仍写 `__dirname/../cache`
 * 的老代码。但旧实现有两个洞（本机实测踩中）：
 *
 *   1) migrateOneDir 见到 legacy 已经是链接就直接 return，从不校验指向。
 *      用户换安装目录 / 移动便携版后，junction 仍指着**旧**缓存根 ——
 *      新代码写 A、老代码写 B，长出两套缓存；旧目录一删链接就悬空。
 *   2) 悬空 junction 下 fs.existsSync=false，而 poster-fetcher 在 require
 *      阶段就 mkdirSync，Windows 上对悬空链接 mkdir 直接 ENOENT ——
 *      后端起不来（打开只看到「服务启动失败」）。
 *
 * 现在的规则（每次启动都跑一遍，幂等）：
 *   · 目标是链接且指向当前 CACHE_ROOT → 什么都不做；
 *   · 目标是链接但指向别处（还活着）→ 先把旧目标内容归并进新位置，
 *     再把链接重指到新位置（旧目标在 CinemaVault-Cache 下才 move，
 *     否则只 copy，不动别人的目录）；
 *   · 目标是悬空链接 → 直接删链重建；
 *   · 目标还是真实目录（6.9.15 以前的老数据）→ 归并后用链接替换；
 *   · 目标不存在 → 直接建链。
 *
 * 另外：legacy 的 `cache` 现在映射到**CACHE_ROOT 本身**（而不是
 * <CACHE_ROOT>/cache），这样老路径 runtime/cache/posters 和新路径
 * cacheSub('posters') 收敛到同一个目录，不再各存一份海报。
 *
 * 纯 fs + child_process，不依赖 Electron，可单独跑测试。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT_DIR_NAME = 'CinemaVault-Cache';
const fsp = fs.promises;

/** legacy 目录名 → 它应该指向的位置 */
function desiredTarget(name, cacheRoot) {
    return name === 'cache' ? cacheRoot : path.join(cacheRoot, name);
}

function samePath(a, b) {
    if (!a || !b) return false;
    try {
        const na = path.resolve(a);
        const nb = path.resolve(b);
        return process.platform === 'win32'
            ? na.toLowerCase() === nb.toLowerCase()
            : na === nb;
    } catch (e) {
        return false;
    }
}

function lstatSafe(p) {
    try { return fs.lstatSync(p); } catch (e) { return null; }
}

/** 是链接（Windows 上是 junction）即为 true —— 悬空也算 */
function isJunction(p) {
    const st = lstatSafe(p);
    return !!st && st.isSymbolicLink();
}

/**
 * 链接当前指向哪里；悬空（目标已不存在）返回 null。
 * 用 realpath 而不是 readlink：junction 的 reparse 数据是 NT 路径，
 * Node 的 readlink 返回 `\\?\D:\...`，还要自己剥前缀，容易出错。
 */
function junctionTarget(p) {
    if (!isJunction(p)) return null;
    try { return fs.realpathSync(p); } catch (e) { return null; }
}

/** 删除链接本身，绝不递归目标目录 */
function removeJunction(p) {
    try { fs.unlinkSync(p); return true; } catch (e) { /* 继续 */ }
    try { fs.rmdirSync(p); return true; } catch (e) { /* 继续 */ }
    try {
        execFileSync('cmd.exe', ['/c', 'rmdir', p], { windowsHide: true, stdio: 'ignore' });
        return !isJunction(p);
    } catch (e) {
        return false;
    }
}

/**
 * 建 junction。为什么不用 fs.symlinkSync(..., 'junction')：实测它会
 * **报告成功但链接并不存在**（之后 lstat/readdir 直接 ENOENT）。
 * 系统自带 `mklink /J` 可靠（可读可写可穿透），失败再退回 Node API。
 */
function makeJunction(linkPath, targetPath) {
    try { fs.mkdirSync(targetPath, { recursive: true }); } catch (e) { /* 已存在 */ }
    try {
        execFileSync('cmd.exe', ['/c', 'mklink', '/J', linkPath, targetPath],
            { windowsHide: true, stdio: 'ignore' });
    } catch (e) { /* 落到下面的 Node API */ }
    if (isJunction(linkPath)) return true;
    try { fs.symlinkSync(targetPath, linkPath, 'junction'); } catch (e2) { /* 忽略 */ }
    return isJunction(linkPath);
}

/** 路径里是否包含 CinemaVault-Cache 这一级（决定迁移时能否 move） */
function isUnderCacheRoot(p) {
    return String(p || '').split(/[\\/]+/)
        .some((seg) => seg.toLowerCase() === ROOT_DIR_NAME.toLowerCase());
}

/**
 * 把 src 目录树合并进 dst。同名文件一律跳过（保留目标里已有的/更新的），
 * move=true 时优先整目录 rename（同盘瞬间完成），跨盘 rename 失败退回复制。
 * 返回 { moved, copied, skipped, failed }。
 */
async function mergeDir(src, dst, opts) {
    const o = opts || {};
    const log = typeof o.log === 'function' ? o.log : () => {};
    const move = !!o.move;
    const stats = { moved: 0, copied: 0, skipped: 0, failed: 0 };
    const visited = new Set();

    async function walk(from, to) {
        let real;
        try { real = await fsp.realpath(from); } catch (e) { stats.failed++; return; }
        if (visited.has(real)) return;          // 防环（junction 套 junction）
        visited.add(real);

        try { await fsp.mkdir(to, { recursive: true }); } catch (e) { stats.failed++; return; }

        let entries = [];
        try { entries = await fsp.readdir(from, { withFileTypes: true }); }
        catch (e) { stats.failed++; return; }

        for (let i = 0; i < entries.length; i++) {
            const ent = entries[i];
            if (i > 0 && i % 40 === 0) await new Promise((r) => setTimeout(r, 0)); // 让出事件循环
            const s = path.join(from, ent.name);
            const d = path.join(to, ent.name);

            if (ent.isSymbolicLink()) { stats.skipped++; continue; }

            if (ent.isDirectory()) {
                if (move && !fs.existsSync(d)) {
                    try { await fsp.rename(s, d); stats.moved++; continue; }
                    catch (e) { /* EXDEV/占用 → 递归 */ }
                }
                await walk(s, d);
                continue;
            }
            if (!ent.isFile()) { stats.skipped++; continue; }

            if (fs.existsSync(d)) {
                /* 目标已有同名文件：保留目标（新代码写的可能更新）。
                   特例：目标 0 字节（上次复制被打断）→ 用源覆盖。 */
                let keep = true;
                try {
                    const dstStat = await fsp.stat(d);
                    const srcStat = await fsp.stat(s);
                    if (dstStat.size === 0 && srcStat.size > 0) keep = false;
                } catch (e) { keep = true; }
                if (keep) { stats.skipped++; continue; }
            }
            try {
                if (move) {
                    try { await fsp.rename(s, d); stats.moved++; }
                    catch (e) { await fsp.copyFile(s, d); stats.copied++; try { await fsp.unlink(s); } catch (e2) { /* 忽略 */ } }
                } else {
                    await fsp.copyFile(s, d);
                    stats.copied++;
                }
            } catch (e) {
                stats.failed++;
                log(`归并失败 ${s}: ${e && (e.code || e.message)}`);
            }
        }
    }

    await walk(src, dst);
    return stats;
}

/** 自底向上删空目录（不含非空目录），用于 move 之后清理旧位置 */
async function removeEmptyDirs(root) {
    let entries = [];
    try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
        if (ent.isDirectory() && !ent.isSymbolicLink()) {
            await removeEmptyDirs(path.join(root, ent.name));
        }
    }
    try { await fsp.rmdir(root); } catch (e) { /* 非空就留着 */ }
}

/** 重指 junction：先删链（绝不碰目标），再建到 desired */
async function repoint(linkPath, targetPath, log) {
    if (!removeJunction(linkPath)) {
        log(`junction 占用中，删除失败（${linkPath}）`);
        return false;
    }
    return makeJunction(linkPath, targetPath);
}

/**
 * 处理单个 legacy 名字（'cache' 或 '.user-browser-data'）。
 * 幂等：返回 { action, ... } 便于单测断言。
 */
async function ensureOneDir(name, runtimeDir, cacheRoot, log) {
    const legacy = path.join(runtimeDir, name);
    const desired = desiredTarget(name, cacheRoot);

    try { await fsp.mkdir(desired, { recursive: true }); } catch (e) { /* 目标不可写时下面会报 */ }

    const target = junctionTarget(legacy);

    if (target) {
        if (samePath(target, desired)) return { action: 'ok', target };
        /* 指向别处（换安装目录/移动便携版）→ 归并后重指 */
        const move = isUnderCacheRoot(target);
        const stats = await mergeDir(target, desired, { move, log });
        if (move) await removeEmptyDirs(target);
        const ok = await repoint(legacy, desired, log);
        log(`旧缓存根 ${target} → ${desired}（moved=${stats.moved} copied=${stats.copied} skipped=${stats.skipped} failed=${stats.failed}）${ok ? '，已重指' : '，重指失败'}`);
        return { action: ok ? 'repointed' : 'repoint-failed', from: target, to: desired, ...stats };
    }

    if (isJunction(legacy)) {
        /* 悬空链接：目标没了，只能重建 */
        log(`junction 悬空（${legacy}），重建 → ${desired}`);
        const ok = await repoint(legacy, desired, log);
        return { action: ok ? 'recreated' : 'recreate-failed', to: desired };
    }

    if (lstatSafe(legacy)) {
        /* 6.9.15 以前留下的真实目录 */
        const stats = await mergeDir(legacy, desired, { move: true, log });
        await removeEmptyDirs(legacy);
        if (fs.existsSync(legacy)) {
            log(`旧目录迁移不完整，保留原目录不建链（${legacy}）`);
            return { action: 'migrate-partial', ...stats };
        }
        const ok = makeJunction(legacy, desired);
        log(`旧目录迁移完成 → ${desired}（moved=${stats.moved} copied=${stats.copied} skipped=${stats.skipped}）${ok ? '，已建链' : '，建链失败'}`);
        return { action: ok ? 'migrated' : 'migrate-junction-failed', ...stats };
    }

    const ok = makeJunction(legacy, desired);
    return { action: ok ? 'created' : 'create-failed', to: desired };
}

/**
 * 入口：对齐 runtime 下的两个 legacy 名字。
 * 任何一步失败只记日志，绝不阻断启动（缓存丢了只是重新下载）。
 */
async function ensureLegacyLayout(opts) {
    const o = opts || {};
    const runtimeDir = o.runtimeDir;
    const cacheRoot = o.cacheRoot;
    const log = typeof o.log === 'function' ? o.log : () => {};
    const result = {};
    if (!runtimeDir || !cacheRoot) return result;
    for (const name of ['cache', '.user-browser-data']) {
        try {
            result[name] = await ensureOneDir(name, runtimeDir, cacheRoot, log);
        } catch (e) {
            result[name] = { action: 'error', message: e && (e.code || e.message) };
            log(`对齐 ${name} 失败: ${e && (e.code || e.message)}`);
        }
    }
    return result;
}

module.exports = {
    ROOT_DIR_NAME,
    desiredTarget,
    samePath,
    isJunction,
    junctionTarget,
    removeJunction,
    makeJunction,
    isUnderCacheRoot,
    mergeDir,
    ensureOneDir,
    ensureLegacyLayout,
};
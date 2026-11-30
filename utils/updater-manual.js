/**
 * 手动更新通道（v6.9.11）
 * ------------------------------------------------------------------
 * 背景：镜像和 GitHub 原站会同时不可达（用户实测 4 个通道全挂，增量与全量都失败）。
 * 这时候应用里唯一能给的就是「你该下哪个文件、下完放哪儿」。
 *
 * 三件事：
 *   1) 把仓库/版本/资产名交给前端，由前端拼 Release 页面与下载链接给用户；
 *   2) 给一个明确的落地目录（updateDir），下载好丢进去就能被识别；
 *   3) 扫描该目录里比当前版本新的安装包，直接走既有的启动安装流程。
 *
 * 为什么链接由前端拼：本模块只产出「数据」（repo、tag、资产名），
 * 不把外部取得的字符串拼进 URL —— 尽量减少「外部数据 → 出站地址」的数据流。
 *
 * 安全：
 *   · 只认 updateDir 内的文件，文件名必须是我们自己的命名（白名单正则）
 *   · 路径解析后必须仍在该目录内（防 ../ 穿越）
 *   · 不在这里起进程：安装仍由 updater.installDownloaded 负责
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const INSTALLER_RE = /^CinemaVault-(Setup|Portable)-([\d.]+)\.exe$/i;
const MIN_BYTES = 50 * 1024 * 1024;   // 小于 50MB 基本是下坏的半截文件

/** 手动更新的原始数据；链接由前端按 repo/tag/name 拼 */
function manualUpdateInfo(u) {
    const cfg = u.updaterConfig();
    const chk = u.lastCheckResult ? u.lastCheckResult() : null;
    const cur = u.localVersion();
    const ver = (chk && chk.version) || cur;
    const tag = (chk && chk.tag) || `v${ver}`;
    const assets = ((chk && chk.assets) || []).map((a) => ({
        name: a.name,
        size: a.size || 0,
        /* GitHub API 已经给了真实下载地址就直接用；没有就留空，前端按 repo/tag/name 拼 */
        url: a.downloadUrl || '',
    }));
    return {
        repo: cfg.repo,
        tag,
        version: ver,
        assets,
        downloadDir: u.updateDir(),
        localVersion: cur,
        portable: u.isPortable(),
    };
}

/** 从文件名里抠版本号：CinemaVault-Setup-6.9.10.exe → 6.9.10 */
function versionFromInstallerName(name) {
    const m = INSTALLER_RE.exec(String(name || ''));
    return m ? m[2] : '';
}

/** 在给定目录里定位一个白名单内的安装包；名字不合规或越出目录就返回 null */
function resolveInstaller(dir, name) {
    const base = path.basename(String(name || ''));
    if (!INSTALLER_RE.test(base)) return null;
    const full = path.resolve(dir, base);
    if (path.dirname(full) !== path.resolve(dir)) return null;
    return full;
}

/**
 * 扫描 updateDir 里可用的安装包（用户手动下载后放进来的）。
 * 只收录比当前版本新的，按版本降序。
 */
function scanLocalInstaller(u) {
    const dir = u.updateDir();
    const cur = u.localVersion();
    const out = [];
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) {
        return {
            ok: false, found: [], currentVersion: cur,
            msg: '下载目录不可读', detail: String((e && e.message) || ''),
        };
    }
    for (const entry of names) {
        if (!INSTALLER_RE.test(entry)) continue;
        const full = resolveInstaller(dir, entry);
        if (!full) continue;
        const ver = versionFromInstallerName(entry);
        if (!ver || u.cmpVersion(ver, cur) <= 0) continue;   // 不比当前新就不收
        let size = 0;
        try { size = fs.statSync(full).size; } catch (e) { continue; }
        if (size < MIN_BYTES) continue;
        out.push({ name: entry, version: ver, size });
    }
    out.sort((a, b) => u.cmpVersion(b.version, a.version));
    return { ok: true, found: out, currentVersion: cur, downloadDir: dir };
}

/**
 * 安装 updateDir 里指定的安装包。
 * 只接受该目录下的合法文件名；安装动作仍交给 updater.installDownloaded。
 */
function installLocalInstaller(u, name) {
    const dir = u.updateDir();
    const full = resolveInstaller(dir, name);
    if (!full) return { ok: false, msg: '文件名或路径不合法' };
    if (!fs.existsSync(full)) return { ok: false, msg: '文件不存在' };
    return u.installDownloaded(path.basename(full));
}

module.exports = { manualUpdateInfo, scanLocalInstaller, installLocalInstaller, versionFromInstallerName };

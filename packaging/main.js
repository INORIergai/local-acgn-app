/**
 * Cinema Vault 桌面版 —— Electron 主进程
 * ==========================================================================
 * 结构：
 *   packaging/main.js            ← 本文件（Electron 主进程 = GUI 壳）
 *   packaging/app/               ← prepare-export.js 生成的脱敏应用副本（随包发布，只读）
 *   <数据目录>/runtime/          ← 首次启动时把 app/ 复制到这里，之后一直跑这里（可写）
 *   <数据目录>/server.log        ← 后端日志
 *
 * 数据目录：
 *   · 便携版（portable exe）→ 与 exe 同级的 CinemaVault-Data\（真正绿色，可放 U 盘）
 *   · 安装版              → %APPDATA%\CinemaVault\
 *
 * 【为什么必须复制一份再跑】
 * 这个应用的数据（db/movie.db、posters/、cache/、config.json）都是相对
 * `__dirname` 写的，而打包后的程序目录是**只读**的（NSIS 安装到
 * %LOCALAPPDATA%\Programs、便携版每次解压到随机临时目录）。
 * 直接在原位跑 = 一写库就崩 / 便携版每次重启库就没了。
 * 所以首次启动把代码复制到可写的数据目录，之后从那里跑；升级时按版本号重新同步，
 * 但**永远不动用户数据**（config.json / db / posters / cache / data 一律保留）。
 *
 * 后端进程用 ELECTRON_RUN_AS_NODE 起（Electron 自带 Node，不用另装运行时），
 * 依赖里的 better-sqlite3 已按 Electron ABI 预编译（见 build-exe.bat）。
 */
'use strict';

const { app, BrowserWindow, shell, dialog, Menu, screen, Tray, globalShortcut, nativeImage, powerSaveBlocker } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');   // buildStamp 算代码指纹用（round80）
const incrementalSwitch = require('./incremental-switch');   // M3：主进程原子切换 + 回滚（不占 runtime 源码文件）

/* ---------------------------------------------------------------- 启动日志
 * 桌面版最难查的就是「双击没反应」：GUI 子系统没有控制台，Electron 主进程一抛异常
 * 就只弹个错误框，外部什么都看不到。所以这里第一步就落盘一份 boot 日志
 * （放在临时目录，保证一定能写），每一步都记一笔，异常也记。
 * 用户报「打不开」时，让对方把这个文件发过来即可。
 */
const BOOT_LOG = path.join(os.tmpdir(), 'cinemavault-boot.log');
function blog(msg) {
    try {
        fs.appendFileSync(BOOT_LOG, `[${new Date().toISOString()}] ${msg}\r\n`);
    } catch (e) { /* 日志都写不了就只能忍了 */ }
}
try { fs.writeFileSync(BOOT_LOG, ''); } catch (e) { /* 忽略 */ }
blog('=== CinemaVault boot ===');
blog(`electron=${process.versions.electron} node=${process.versions.node} chrome=${process.versions.chrome}`);
blog(`argv=${JSON.stringify(process.argv)}`);
blog(`isPackaged=${app.isPackaged} resourcesPath=${process.resourcesPath}`);
blog(`__dirname=${__dirname} cwd=${process.cwd()}`);
process.on('uncaughtException', (e) => {
    blog('!!! uncaughtException: ' + (e && (e.stack || e.message || e)));
});
process.on('unhandledRejection', (e) => {
    blog('!!! unhandledRejection: ' + (e && (e.stack || e.message || e)));
});

/* ------------------------------------------------------------------ 路径 */
/**
 * 应用代码的位置。
 *
 * 打包后走 `resources/payload`（由 package.json 的 extraResources 原样铺过去），
 * 而不是 `resources/app/payload`。
 * 【为什么】electron-builder 对 `files` 里的 `node_modules` 有特殊规则 ——
 * 不管你怎么写 glob，它都会把 `node_modules` 与 `package-lock.json` 过滤掉
 * （它认为依赖应该由自己的依赖集合来收集）。结果 exe 一启动就
 * `Cannot find module 'better-sqlite3'`。
 * 改用 extraResources 是「原样复制，不走 files 过滤」，一劳永逸。
 */
const PAYLOAD = app.isPackaged
    ? path.join(process.resourcesPath, 'payload')
    : path.join(__dirname, 'payload');
blog(`PAYLOAD=${PAYLOAD} exists=${fs.existsSync(PAYLOAD)}`);
const IS_PORTABLE = !!process.env.PORTABLE_EXECUTABLE_DIR;   // electron-builder 便携版会注入
/* 开机自启时带 --hidden：启动后停在托盘，不弹窗、不打断登录 */
const START_HIDDEN = process.argv.includes('--hidden');

/* Electron 的 app.getPath('userData') 默认取 package.json 的 name，也就是
 * `cinema-vault-desktop` —— 于是用户会在自己的 AppData 里看到一个 kebab-case
 * 的包名，菜单「打开数据文件夹」也指到那儿，很不成样子。
 * （顶层加 productName 没用：打包后 resources/app/package.json 是 electron-builder
 *  自己生成的，只带 name / version / main。）
 * 所以直接改路径。必须在 app ready 之前调用，这里正好是最早的时机。
 *
 * CINEMAVAULT_USER_DATA 是排障/多实例用的覆盖项：单实例锁按 userData 目录区分，
 * 指定一个独立目录就能和已安装版同时运行（也方便打包后做交互验证）。
 */
try {
    const uo = process.env.CINEMAVAULT_USER_DATA;
    const userDataDir = uo ? path.resolve(uo) : path.join(app.getPath('appData'), 'CinemaVault');
    app.setPath('userData', userDataDir);
    if (uo) blog('userData 覆盖: ' + userDataDir);
} catch (e) {
    blog('设置 userData 路径失败，沿用默认: ' + e.message);
}

/** 选一个真的可写的根目录；便携版优先「跟着 exe 走」，失败再退回 %APPDATA% */
function pickDataRoot() {
    const list = [];
    if (IS_PORTABLE) list.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'CinemaVault-Data'));
    list.push(app.getPath('userData'));
    for (const dir of list) {
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.accessSync(dir, fs.constants.W_OK);
            return dir;
        } catch (e) { /* 换下一个候选 */ }
    }
    return app.getPath('userData');
}

const DATA_ROOT = pickDataRoot();
blog(`DATA_ROOT=${DATA_ROOT} (portable=${IS_PORTABLE})`);

/* ------------------------------------------------------- 缓存根（v6.9.15）
 * 【为什么要有这个】用户实测 C 盘被吃掉 4.5 GB：
 *   %APPDATA%\CinemaVault\runtime\cache\posters   3019 MB   ← 海报缓存
 *   %APPDATA%\CinemaVault\runtime\.user-browser-data 790 MB  ← Playwright 配置
 * 根因：全项目缓存都写 `__dirname/../cache`，而打包后 __dirname 是
 * <DATA_ROOT>/runtime/utils —— 缓存直接落在**程序目录**里，而程序目录在 C 盘的
 * AppData（runtime 是 payload 的副本，必须可写才能增量更新）。
 *
 * 规则：
 *   1) 安装版优先把缓存放到**安装目录**下的 CinemaVault-Cache（跟程序一起在 D 盘）；
 *      装到 Program Files 等只读位置时自动退回 <DATA_ROOT>/cache。
 *   2) 老用户的 runtime/cache 会被搬到新位置（move，跨盘也能用），
 *      搬完在原处建一个 junction 指向新位置 —— 这样即使有旧代码/旧路径
 *      仍然写 runtime/cache，也会自动落到新盘。
 *   3) 通过 CV_CACHE_ROOT 注入给后端；后端统一用 utils/cache-paths.js。
 */
function pickCacheRoot() {
    const list = [];
    if (process.env.CV_CACHE_ROOT) list.push(path.resolve(process.env.CV_CACHE_ROOT));
    if (IS_PORTABLE && process.env.PORTABLE_EXECUTABLE_DIR) {
        list.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'CinemaVault-Cache'));
    } else {
        /* 安装版：跟 exe 走（用户在 D 盘装的就在这里） */
        try { list.push(path.join(path.dirname(process.execPath), 'CinemaVault-Cache')); } catch (e) { /* 忽略 */ }
    }
    list.push(path.join(DATA_ROOT, 'cache'));
    for (const dir of list) {
        try {
            fs.mkdirSync(dir, { recursive: true });
            fs.accessSync(dir, fs.constants.W_OK);
            return dir;
        } catch (e) { /* 换下一个候选 */ }
    }
    return path.join(DATA_ROOT, 'cache');
}

const CACHE_ROOT = pickCacheRoot();
blog(`CACHE_ROOT=${CACHE_ROOT}`);

/* v6.9.16：Windows 上创建目录链接。
 * 为什么不用 fs.symlinkSync(..., 'junction')：实测它会**报告成功但链接并不存在**
 * （之后 lstat/readdir 直接 ENOENT），属于 Node 在 Windows 上的老问题。
 * 系统自带的 `mklink /J` 实测可靠（可读可写可穿透），失败再退回 Node API。 */
function makeDirJunction(linkPath, targetPath) {
    try {
        const { execFileSync } = require('child_process');
        execFileSync('cmd.exe', ['/c', 'mklink', '/J', linkPath, targetPath],
            { windowsHide: true, stdio: 'ignore' });
        if (fs.existsSync(linkPath)) return true;
    } catch (e) { /* 落到下面的 Node API */ }
    try {
        fs.symlinkSync(targetPath, linkPath, 'junction');
        return fs.existsSync(linkPath);
    } catch (e2) {
        blog('创建目录链接失败: ' + (e2 && e2.message));
        return false;
    }
}

/**
 * 把老的 runtime 里的「大件缓存目录」搬到 CACHE_ROOT，并在原处留 junction。
 * 覆盖两类：cache（海报/ACG 封面/站点 cookie）与 .user-browser-data（Playwright profile）。
 * 只做一次（搬完原目录变链接）。任何一步失败都不抛：缓存丢了只是重新下载，
 * 不能因为搬缓存把应用搞得起不来。
 */
function migrateOneDir(name) {
    const legacy = path.join(RUNTIME, name);
    const target = path.join(CACHE_ROOT, name);
    if (path.resolve(legacy) === path.resolve(target)) return;
    try {
        let isLink = false;
        try { isLink = fs.lstatSync(legacy).isSymbolicLink(); } catch (e) { isLink = false; }
        if (isLink) return;                       // 已经是链接，无需再搬

        if (fs.existsSync(legacy)) {
            try { fs.mkdirSync(target, { recursive: true }); } catch (e) { /* 已存在 */ }
            const entries = fs.readdirSync(legacy);
            let moved = 0;
            for (const entry of entries) {
                const from = path.join(legacy, entry);
                const to = path.join(target, entry);
                if (fs.existsSync(to)) continue;   // 目标已有同名内容，保留新的
                try { fs.renameSync(from, to); moved++; } catch (e) {
                    /* 跨盘 rename 会 EXDEV：退化成递归复制再删 */
                    try {
                        fs.cpSync(from, to, { recursive: true });
                        fs.rmSync(from, { recursive: true, force: true });
                        moved++;
                    } catch (e2) { blog('迁移跳过 ' + name + '/' + entry + ': ' + (e2 && e2.message)); }
                }
            }
            blog(`迁移 ${name}: ${moved}/${entries.length} 项 → ${target}`);
            try { fs.rmSync(legacy, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
        }
        /* 原处建 junction，兼容仍按老路径写的代码（旧版 runtime 或第三方脚本） */
        if (makeDirJunction(legacy, target)) {
            blog('已建立 ' + name + ' → CACHE_ROOT 的 junction');
        } else {
            blog('junction 未建立（' + name + '），仅新代码可用新位置');
        }
    } catch (e) {
        blog('migrateOneDir 失败（' + name + '）: ' + (e && e.message));
    }
}

function migrateRuntimeCache() {
    migrateOneDir('cache');
    migrateOneDir('.user-browser-data');
}

/**
 * v6.9.16 · 异步版迁移（不阻塞主进程）。
 * 逐个文件用 fs.promises 搬，进度写日志；任何失败只跳过那一项。
 * 为什么不用 fs.cpSync：几个 GB 的同步复制会把主进程事件循环堵死，
 * 窗口直接「未响应」，用户会以为程序崩了。
 */
async function migrateOneDirAsync(name) {
    const legacy = path.join(RUNTIME, name);
    const target = path.join(CACHE_ROOT, name);
    if (path.resolve(legacy) === path.resolve(target)) return;
    const fsp = fs.promises;
    let isLink = false;
    try { isLink = fs.lstatSync(legacy).isSymbolicLink(); } catch (e) { isLink = false; }
    if (isLink) return;

    if (fs.existsSync(legacy)) {
        try { await fsp.mkdir(target, { recursive: true }); } catch (e) { /* 已存在 */ }
        let entries = [];
        try { entries = await fsp.readdir(legacy); } catch (e) { entries = []; }
        let moved = 0;
        let n = 0;
        for (const entry of entries) {
            /* v6.9.17：每搬 20 项让出 80ms。
               3.8GB 缓存里有大量小文件，一口气复制会把磁盘占满 ——
               用户这时正在播放，视频流读盘被挤到队尾，表现就是「播到一半卡住」。
               限速后总量不变，但播放不再被拖死。 */
            if (++n % 20 === 0) await new Promise((r) => setTimeout(r, 80));
            const from = path.join(legacy, entry);
            const to = path.join(target, entry);
            try {
                if (fs.existsSync(to)) continue;         // 目标已有，保留新的
                try {
                    await fsp.rename(from, to);          // 同盘瞬间完成
                } catch (e) {
                    /* 跨盘 EXDEV → 递归复制（异步）+ 删除源 */
                    await fsp.cp(from, to, { recursive: true });
                    await fsp.rm(from, { recursive: true, force: true });
                }
                moved++;
            } catch (e2) {
                blog('迁移跳过 ' + name + '/' + entry + ': ' + (e2 && e2.message));
            }
        }
        blog(`迁移 ${name}: ${moved}/${entries.length} 项 → ${target}`);
        try { await fsp.rm(legacy, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
    }
    if (makeDirJunction(legacy, target)) {
        blog('已建立 ' + name + ' → CACHE_ROOT 的 junction');
    } else {
        blog('junction 未建立（' + name + '），仅新代码可用新位置');
    }
}

async function migrateRuntimeCacheAsync() {
    await migrateOneDirAsync('cache');
    await migrateOneDirAsync('.user-browser-data');
}

/* ------------------------------------------------------- GPU 崩溃自动降级
 * Chromium 的 GPU 进程在下面这些环境里会反复崩溃（exitCode -1073741819
 * = 0xC0000005 访问违例）：远程桌面 / 虚拟机 / 老旧或异常的显卡驱动 /
 * 没有真实显示器的会话。症状极其隐蔽 —— GUI 程序没有控制台，用户看到的
 * 只有「双击后闪一下就没了」，连错误框都来不及弹。
 *
 * 处理办法：默认仍然开启硬件加速（视频播放要靠它），但一旦 GPU 进程连续崩溃
 * 就落一个标记文件，**下次启动自动改用软件渲染**。用户无感，也不会因为
 * 默认关掉硬件加速而牺牲所有正常机器的播放性能。
 *
 * 想手动强制软件渲染（排查用）：设 CV_SOFTWARE_RENDER=1，或删/建
 * 数据目录下的 .software-render 文件。
 */
const GPU_FLAG = path.join(DATA_ROOT, '.software-render');
if (process.env.CV_SOFTWARE_RENDER === '1' || fs.existsSync(GPU_FLAG)) {
    app.disableHardwareAcceleration();
    blog('已禁用硬件加速（software-render 标记或 CV_SOFTWARE_RENDER=1）');
} else {
    // CPU/GPU 加速与内存瘦身优化：启用硬件光栅化与显存零拷贝，大幅降低主线程内存拷贝开销
    app.commandLine.appendSwitch('enable-gpu-rasterization');
    app.commandLine.appendSwitch('enable-zero-copy');
    app.commandLine.appendSwitch('ignore-gpu-blocklist');
    app.commandLine.appendSwitch('enable-hardware-overlays', 'single-fullscreen,single-on-top,underlay');
    // 限制渲染进程 V8 堆内存上限并开启 GC 暴露，防止内存无节制膨胀
    app.commandLine.appendSwitch('js-flags', '--max-old-space-size=384 --expose-gc');
    blog('已配置 GPU 硬件光栅化与零拷贝内存瘦身开关');
}

/* ---------------------------------------------------- 沙箱不可用自动降级
 * 和上面的 GPU 崩溃是两回事，但症状一模一样（双击闪一下就没）。
 *
 * 实测（packaging/_test-flags.py 跑过 15 组组合）：同一个 exe
 *   · 不带开关                → 主进程 0.1 秒内直接死，窗口永远不会出现
 *   · 只关 GPU 沙箱的各种组合  → 进程能活 12 秒，但窗口建不出来
 *   · 加 --no-sandbox         → 3 秒内正常出窗口 ✓
 * 也就是说「Chromium 沙箱在这个环境起不来」，而 GPU/渲染子进程一崩，
 * 主进程会被连环崩溃拖死，GUI 程序还没有控制台可看，用户只能看到「没反应」。
 *
 * 触发条件常见于：第三方杀软拦截、企业安全策略、远程桌面 / 无头会话、
 * 部分精简版系统。**正常桌面机不会触发**。
 *
 * 所以策略是：默认**保留沙箱**（安全优先，也保住反代第三方站点的隔离），
 * 一旦真的崩了就写下标记并自动重启，之后每次启动都带 --no-sandbox。
 * 用户侧的感受只是「第一次启动稍慢一点」。
 *
 * 想手动指定：环境变量 CV_NO_SANDBOX=1，或删/建数据目录下的 .no-sandbox。
 */
const SANDBOX_FLAG = path.join(DATA_ROOT, '.no-sandbox');
const SANDBOX_OFF = process.env.CV_NO_SANDBOX === '1' || fs.existsSync(SANDBOX_FLAG);
if (SANDBOX_OFF) {
    app.commandLine.appendSwitch('no-sandbox');
    blog('已启用 --no-sandbox（no-sandbox 标记或 CV_NO_SANDBOX=1）');
}
const RUNTIME = path.join(DATA_ROOT, 'runtime');
const CONFIG_FILE = path.join(RUNTIME, 'config.json');
const SERVER_LOG = path.join(DATA_ROOT, 'server.log');
const FFMPEG_DIR = path.join(DATA_ROOT, 'bin');               // 用户可把 ffmpeg.exe / ffprobe.exe 丢这里

/* ------------------------------------------------- 版本号交给后端（round31）
 * 「设置 → 版本」要比对 GitHub 上的版本号，后端必须知道当前跑的是哪一版。
 * 但后端的 package.json 是从开发树同步过去的根 package.json（恒为 1.0.0），
 * **不是 exe 的真实版本** —— 真版本只有 app.getVersion() 知道（读的是
 * packaging/package.json）。
 * 所以这里双管齐下：写一份 app-version.json 到 runtime，并在 spawn 后端时
 * 注入环境变量。写文件是主渠道（同步脚本不会碰它，重启后依然在），
 * 环境变量是兜底（万一 runtime 只读，仍能拿到）。 */
const APP_VERSION = {
    version: app.getVersion(),
    portable: IS_PORTABLE,
    writtenAt: new Date().toISOString(),
};
const VERSION_FILE = path.join(RUNTIME, 'app-version.json');

/* 语义化版本比较（这里只需要「谁更新」）。
 * ★ round192：增量热更新只替换 runtime 文件，EXE 本体的 app.getVersion() 仍是旧版；
 *   启动时若无条件把 EXE 版本写回 app-version.json，会把刚升上去的版本号打回旧值 ——
 *   界面一直显示旧版、更新检查永远「有新版本」、下次增量还会按旧 baseline 算。
 *   所以这里取 max(EXE, 已有文件)，并在增量切换成功后由主进程主动抬版本号。 */
function cmpVersionNum(a, b) {
    const pa = String(a || '0').trim().replace(/^[vV]/, '').split(/[.\-+]/);
    const pb = String(b || '0').trim().replace(/^[vV]/, '').split(/[.\-+]/);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
        const x = parseInt(pa[i], 10), y = parseInt(pb[i], 10);
        const xv = Number.isFinite(x) ? x : 0, yv = Number.isFinite(y) ? y : 0;
        if (xv !== yv) return xv > yv ? 1 : -1;
    }
    return 0;
}
try {
    const prev = readJson(VERSION_FILE);
    if (prev && prev.version && cmpVersionNum(prev.version, APP_VERSION.version) > 0) {
        blog(`保留增量更新后的版本号 v${prev.version}（EXE 本体 v${APP_VERSION.version}）`);
        APP_VERSION.version = String(prev.version);
    }
} catch (e) { /* 读不到就按 EXE 版本走 */ }
try {
    fs.mkdirSync(RUNTIME, { recursive: true });
    fs.writeFileSync(VERSION_FILE, JSON.stringify(APP_VERSION, null, 2));
    blog(`写入版本文件 ${VERSION_FILE} → v${APP_VERSION.version} (portable=${IS_PORTABLE})`);
} catch (e) {
    blog('写入版本文件失败（后端将退化读 package.json）: ' + e.message);
}

/* 增量更新验签公钥：payload 里随包携带（公开信息，非凭据），每次启动都同步到
 * 数据目录 updates/，后端 updater.js 从同一路径读取。用户双击 EXE 无需设任何
 * 环境变量即可启用增量更新；公钥缺失时后端自动回退全量下载，不影响使用。
 * ★每次覆盖：确保从旧版本升级上来时，数据目录里的旧公钥被新版公钥刷新——
 * 否则换了签名密钥后旧用户会验不过新 patch。需要手动轮换时用 CV_UPDATE_PUBLIC_KEY
 * 环境变量（后端 readUpdatePublicKey 里 env 优先）覆盖即可。 */
try {
    const srcKey = path.join(PAYLOAD, 'update-public-key.pem');
    const dstDir = path.join(DATA_ROOT, 'updates');
    const dstKey = path.join(dstDir, 'update-public-key.pem');
    if (fs.existsSync(srcKey)) {
        fs.mkdirSync(dstDir, { recursive: true });
        // 内容不同才写，避免每次启动都刷新 mtime
        const same = fs.existsSync(dstKey) && fs.readFileSync(dstKey).equals(fs.readFileSync(srcKey));
        if (!same) {
            fs.copyFileSync(srcKey, dstKey);
            blog('已同步增量验签公钥 → ' + dstKey);
        }
    } else {
        blog('payload 未带验签公钥，增量更新将回退全量下载');
    }
} catch (e) {
    blog('部署验签公钥失败（增量更新可能不可用，全量下载不受影响）: ' + e.message);
}

/**
 * 「用户数据」永不覆盖：升级同步时这些名字一律跳过（目标已存在就保留）。
 * 没在第一次出现（目标不存在）时会正常复制过去，比如 db/schema.sql。
 */
const PRESERVE = new Set(['config.json', 'db', 'posters', 'cache', 'data', 'tmp-render', 'backups', 'logs']);

let serverProc = null;
let win = null;
let BASE = '';

/* ------------------------------------------------ 启动动画窗口（round39）
 * 需求：动画在「双击 EXE」那一刻就播，而不是登录/加载完之后。
 * 做法：主进程立刻建一个无边框全屏窗口播视频，后端在动画背后预热；
 * 动画播完/点击/按键/异常 → 关掉动画窗 → 显示主窗口。
 * 开关与自定义素材都读 runtime 的 config.json / data/custom（与服务端同源）。 */
let splashWin = null;
let splashDone = true;   // true = 无动画或已结束（主窗口可直接显示）
let mainWinCreated = false;  // round55：主窗口是否已创建（window-all-closed 守卫用）
let splashWatchdog = null;   // round55：启动期看门狗（防后端卡死导致无窗僵尸进程）

/* round143：后端自愈。
 * 背景（用户 m01872 期间实测）：后端在长时间刮削（女优头像 287s / 补封面 4095 条）后
 * 因堆上限太低 FATAL ERROR 直接死掉，主进程只在日志里记了一行，**不做任何补救** ——
 * 于是客户端还开着，但 3517 端口没了，所有页面都变成白屏/请求失败，用户只能手动重启整个 exe。
 * 这里补上：非主动退出（崩溃/被杀）时按 1s → 3s → 8s 退避重启，最多 5 次；
 * 主动退出（before-quit / 换后端 / 用户点重启）走 intentionalStop 标记，不重启。 */
let intentionalStop = false;
let serverRestarts = 0;
const MAX_SERVER_RESTARTS = 5;
let serverRestartTimer = null;

/* ------------------------------------------------ 系统托盘
 * Windows/Linux：Ctrl+Shift+Space 切换主窗口显隐（被占用时回退 Ctrl+Shift+F12）；
 *               点窗口 × 最小化到托盘，托盘单击切换显隐、双击显示；
 * macOS：Cmd+Shift+Space 切换；Dock 图标 activate 时恢复窗口；
 * 托盘右键菜单：显示/隐藏、打开数据文件夹、重启后端、退出 */
let tray = null;
let quitting = false;   // 真正退出时置 true，绕过 close-to-tray

function showMainWindow() {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}

function toggleMainWindow() {
    if (!win || win.isDestroyed()) {
        blog('切换窗口：窗口不存在（mainWinCreated=' + mainWinCreated + '）');
        if (mainWinCreated) createWindow();
        return;
    }
    blog('切换窗口：visible=' + win.isVisible() + ' focused=' + win.isFocused());
    if (win.isVisible() && win.isFocused()) {
        win.hide();
    } else {
        showMainWindow();
    }
}

let _restartingBackend = false;
let backendGaveUp = false;
/* 自愈额度用完后的兜底：不能让用户对着一片打不开的界面干等 */
function showBackendGaveUpDialog() {
    const opts = {
        type: 'error',
        title: '后端服务已停止',
        message: '后端多次异常退出，自动重启已暂停',
        detail: '影片信息、扫描、播放等功能会暂时不可用。\n\n' +
            '你可以先手动重启一次后端；若仍失败，查看日志并把最后几行反馈给开发者。',
        buttons: ['重启后端', '打开日志', '稍后处理'],
        defaultId: 0,
        cancelId: 2,
    };
    const p = (win && !win.isDestroyed())
        ? dialog.showMessageBox(win, opts)
        : dialog.showMessageBox(opts);
    (p || Promise.resolve({ response: 2 })).then(async ({ response }) => {
        if (response === 0) {
            blog('用户选择手动重启后端');
            serverRestarts = 0;
            backendGaveUp = false;
            startServer();
            try { await waitServer(40000); } catch (e) { blog('手动重启后端失败: ' + e.message); }
            if (win && !win.isDestroyed()) {
                try { win.reload(); } catch (e) { /* 忽略 */ }
            }
        } else if (response === 1) {
            shell.openPath(SERVER_LOG).catch(() => {});
        }
    }).catch(() => {});
}

async function restartBackend(opts) {
    const o = opts || {};
    if (_restartingBackend) return;
    _restartingBackend = true;
    try {
        blog('菜单/托盘触发：重启后端');
        intentionalStop = true;
        killServer();
        serverRestarts = 0;
        backendGaveUp = false;
        startServer();
        try { await waitServer(40000); } catch (e) { blog('重启后端后等待就绪失败: ' + e.message); }
        intentionalStop = false;
        /* ★ round192：切网页面的 reload 由调用方决定。增量切换失败时若也 reload，
         *   用户看到的就是「页面每 15 秒强制刷新一次」—— 失败路径必须保持安静。 */
        if (o.reload !== false && win && !win.isDestroyed()) win.reload();
    } finally {
        _restartingBackend = false;
    }
}

/* 等一个子进程真正退出，返回 true/false。
 * ★ round192 关键修复：不能拿 child.exitCode 判断「是否退出」—— 被 signal 终止的
 *   进程在 Node 里 exitCode === null、signalCode === 'SIGTERM'/'SIGKILL'。旧代码在
 *   'exit' 事件之后仍检查 exitCode === null，于是**即使进程已经退出**也判失败：
 *   每次增量切换都以「旧后端进程无法退出」回滚，回滚重启再次失败 → pending 保留 →
 *   15s 轮询无限重试 + 每轮 reload（用户侧：更新装不上、版本不变、界面反复刷新）。 */
function waitChildExit(child, ms) {
    return new Promise((resolve) => {
        if (!child) return resolve(true);
        if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
        let settled = false;
        const done = (v) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { child.removeListener('exit', onExit); } catch (e) { /* 忽略 */ }
            resolve(v);
        };
        const onExit = () => done(true);
        const timer = setTimeout(() => done(false), ms);
        child.once('exit', onExit);
    });
}

/* restartBackend() 内部把 waitServer 失败只记日志、不抛出（菜单重启可以容忍
 * 暂时不可用），但增量切换必须把「新后端没起来」当成失败并回滚 —— 否则会留下
 * 一套已覆盖、却跑不起来的 runtime。这里包一层：
 *   1) 等旧后端进程真正退出（Windows 上文件占用释放后才能安全覆盖；也避免旧进程
 *      残留导致「旧后端还在应答 → 误判健康」）；
 *   2) 重启（不在这里 reload，健康检查通过后由主流程刷新一次）；
 *   3) 独立 ping 健康接口（2xx 才算健康），单请求 2.5s 超时。
 * 总等待上限 15s（含 restartBackend 内部等待），不堆叠两个 40s 循环（review #3c）。 */
async function verifiedRestartForSwitch() {
    const oldProc = serverProc;
    if (oldProc && oldProc.exitCode === null && oldProc.signalCode === null) {
        /* 先发终止信号再等；这次退出是我们主动的，必须标记 intentionalStop，
         * 否则 exit 钩子会把它当成后端崩溃，累计 5 次后「放弃自愈」把后端永久停掉
         * （进而所有 API、包括「检查更新」都失败）。 */
        intentionalStop = true;
        try { oldProc.kill(); } catch (e) { /* 忽略：进程可能刚好自己退出 */ }
        let exited = await waitChildExit(oldProc, 3000);
        if (!exited) {
            // 后端退出钩子里有 DB checkpoint，SIGTERM 未必能在窗口内完成；超时强杀
            try { oldProc.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
            exited = await waitChildExit(oldProc, 3000);
        }
        if (!exited) {
            intentionalStop = false;
            throw new Error('增量切换：旧后端进程无法退出');
        }
        /* 切换失败会把计数留给下一次自愈；这里清零，避免多次切换把额度耗尽。 */
        serverRestarts = 0;
        backendGaveUp = false;
    }
    await restartBackend({ reload: false });
    if (!BASE) throw new Error('重启后端后无可用 BASE');
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
        if (await pingOnce(BASE + '/api/auth/status')) {
            blog('[switch] 新后端重启后健康应答正常');
            return;
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('增量切换：新后端重启后 15s 内未就绪');
}

/* ------------------------------------- M3：增量热更新（主进程原子切换 + 回滚）
 * pending-switch.json 由后端 Task3 写出；后端不能覆盖自己正在执行的 runtime 文件，
 * 所以由主进程轮询并通过 verifiedRestartForSwitch() 停旧起新。
 * 只在启动流程走完（后端就绪、窗口已建）后才真正检查一次，避免与启动期
 * 自己的 startServer()/waitServer() 抢后端。 */
const UPDATES_DIR = path.join(DATA_ROOT, 'updates');
let switchTimer = null;
/* 全量安装：后端拉起 NSIS 后写 quit-for-install.json。主进程看到就退出自己，
 * 释放 exe 占用让 NSIS 顺利完成安装；NSIS runAfterFinish=true 会自动启动新版。
 * 只在真正退出时才删信号，避免定时器重叠导致重复响应。 */
let _quittingForInstall = false;
function checkQuitForInstall() {
    if (_quittingForInstall) return;
    let sig;
    try { sig = JSON.parse(fs.readFileSync(path.join(UPDATES_DIR, 'quit-for-install.json'), 'utf8')); }
    catch (e) { return; }
    const age = Date.now() - (Number(sig && sig.at) || 0);
    if (!Number.isFinite(age) || age < 0 || age > 5 * 60 * 1000) {
        try { fs.unlinkSync(path.join(UPDATES_DIR, 'quit-for-install.json')); } catch (e) { /* 忽略 */ }
        return;
    }
    _quittingForInstall = true;
    blog('全量安装已启动，应用即将退出以释放文件占用');
    // 给安装程序约 2 秒完成握手，然后退出本应用（不 relaunch：安装程序会启动新版）
    setTimeout(() => { try { app.exit(0); } catch (e) { blog('退出失败: ' + e.message); } }, 2000);
}

function checkPendingSwitch() {
    checkQuitForInstall();
    return incrementalSwitch.checkAndApply({
        runtimeDir: RUNTIME,
        updatesDir: UPDATES_DIR,
        restart: verifiedRestartForSwitch,
        blog,
    }).then((r) => {
        if (r && r.applied) {
            /* 增量完成后立刻抬版本号：否则后端仍报旧版，界面显示旧版本、
             * 「检查更新」永远提示有新版本，下一次增量的 baseline 也会算错。 */
            const target = String(r.target || '').trim();
            if (target && cmpVersionNum(target, APP_VERSION.version) > 0) {
                APP_VERSION.version = target;
                try {
                    fs.writeFileSync(VERSION_FILE, JSON.stringify(APP_VERSION, null, 2), 'utf8');
                    blog(`增量切换完成 → 版本号更新为 v${target}`);
                } catch (e) { blog('增量完成后写版本文件失败: ' + e.message); }
            }
            /* 注意：成功分支**不停轮询**。停掉的话，本次会话里再来的新 patch 就不会被消费，
             * 用户得手动重启应用；而失败分支有 3 次上限兜底，不会出现历史那种无限刷新。 */
            if (win && !win.isDestroyed()) {
                blog('增量切换完成 → 刷新界面一次（让新前端生效）');
                try { win.reload(); } catch (e) { /* 忽略 */ }
            }
        } else if (r && r.exhausted) {
            /* 多次重试仍失败：必须停掉轮询。旧行为是 pending 永远保留、每 15s
             * 重来一次并 reload 窗口，用户侧就是「界面被反复强制刷新」。 */
            stopSwitchPolling();
            blog('[switch] 已达重试上限，停止自动重试；请在设置页下载全量安装包');
        }
        return r;
    }).catch((e) => blog('!!! 增量切换未捕获异常: ' + (e && (e.stack || e.message || e))));
}
function stopSwitchPolling() {
    if (switchTimer) {
        clearInterval(switchTimer);
        switchTimer = null;
    }
}
function startSwitchPolling() {
    if (switchTimer) return;
    checkPendingSwitch();                       // 启动时检查一次
    switchTimer = setInterval(checkPendingSwitch, 15000);
    if (switchTimer && typeof switchTimer.unref === 'function') switchTimer.unref();
}

function buildTrayMenu() {
    const visible = !!(win && !win.isDestroyed() && win.isVisible());
    return Menu.buildFromTemplate([
        {
            label: visible ? '隐藏主窗口' : '显示主窗口',
            click: () => toggleMainWindow(),
        },
        { type: 'separator' },
        {
            label: '打开数据文件夹',
            click: () => shell.openPath(DATA_ROOT).catch(() => {}),
        },
        ...(autoLaunchSupported() ? [{
            label: '开机自动启动',
            type: 'checkbox',
            checked: isAutoLaunchEnabled(),
            click: (item) => { setAutoLaunch(item.checked); },
        }] : []),
        {
            label: '重启后端服务',
            click: () => { restartBackend(); },
        },
        { type: 'separator' },
        {
            label: '退出 Cinema Vault',
            click: () => {
                quitting = true;
                app.quit();
            },
        },
    ]);
}

function createTray() {
    if (tray) return tray;
    try {
        const pngPath = path.join(__dirname, 'build', 'icon.png');
        const icoPath = path.join(__dirname, 'build', 'icon.ico');
        let icon = null;
        if (process.platform === 'win32' && fs.existsSync(icoPath)) {
            // Windows 下直接用 ICO：自带 16/24/32/48/256 多尺寸，托盘更清晰
            icon = icoPath;
        } else {
            icon = nativeImage.createFromPath(pngPath);
            if (icon.isEmpty()) {
                blog('托盘图标加载失败: ' + pngPath);
                return null;
            }
            if (process.platform === 'win32') icon = icon.resize({ width: 16, height: 16 });
        }
        tray = new Tray(icon);
        tray.setToolTip('Cinema Vault');
        tray.setContextMenu(buildTrayMenu());
        tray.on('click', () => toggleMainWindow());
        tray.on('double-click', () => showMainWindow());
        blog('系统托盘已创建');
        return tray;
    } catch (e) {
        blog('创建托盘失败: ' + (e && (e.stack || e.message || e)));
        return null;
    }
}

/* 第一次关闭到托盘时给一次系统气泡提示，避免用户以为「关了但进程还在」 */
let trayHintShown = false;
function maybeShowTrayHint() {
    if (trayHintShown || process.platform !== 'win32' || !tray) return;
    trayHintShown = true;
    try {
        tray.displayBalloon({
            title: 'Cinema Vault 仍在运行',
            content: '已最小化到系统托盘。点击托盘图标可恢复窗口，右键可选择「退出」。',
        });
    } catch (e) { /* 系统不支持气泡时忽略 */ }
}

function destroyTray() {
    if (!tray) return;
    try { tray.destroy(); } catch (e) { /* 忽略 */ }
    tray = null;
}

function refreshTrayMenu() {
    if (!tray) return;
    try { tray.setContextMenu(buildTrayMenu()); } catch (e) { /* 忽略 */ }
}

/* ------------------------------------------------ 开机自启（可选，默认关）
 * Windows 写当前用户的 Run 项，macOS 写登录项；只在打包版出现。
 * 便携版必须用 PORTABLE_EXECUTABLE_FILE（原始 exe），否则会登记到临时解压目录。 */
const LOGIN_ARGS = ['--hidden'];
function loginExePath() {
    if (IS_PORTABLE && process.env.PORTABLE_EXECUTABLE_FILE) {
        return process.env.PORTABLE_EXECUTABLE_FILE;
    }
    return process.execPath;
}
function autoLaunchSupported() {
    return app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin');
}
function isAutoLaunchEnabled() {
    if (!autoLaunchSupported()) return false;
    try {
        return !!app.getLoginItemSettings({ path: loginExePath(), args: LOGIN_ARGS }).openAtLogin;
    } catch (e) {
        blog('读取开机自启状态失败: ' + e.message);
        return false;
    }
}
function setAutoLaunch(on) {
    if (!autoLaunchSupported()) return false;
    try {
        app.setLoginItemSettings({
            openAtLogin: !!on,
            path: loginExePath(),
            args: on ? LOGIN_ARGS : [],
        });
        blog('开机自启已' + (on ? '开启' : '关闭') + ': ' + loginExePath());
        refreshTrayMenu();
        refreshAppMenu();
        return true;
    } catch (e) {
        blog('设置开机自启失败: ' + e.message);
        dialog.showMessageBox(win, {
            type: 'error',
            title: '设置失败',
            message: '无法修改开机自启设置',
            detail: String(e.message || e),
        }).catch(() => {});
        return false;
    }
}
function refreshAppMenu() {
    try {
        Menu.setApplicationMenu(buildMenu(() => (readJson(CONFIG_FILE) || {}).auth || {}));
    } catch (e) { /* 忽略 */ }
}

/* ------------------------------------------------ 播放时阻止显示器休眠
 * 桌面版用户经常全屏看片，默认电源计划 10~15 分钟息屏会打断播放。
 * 用 webContents 的媒体事件判断，比轮询页面状态可靠，也不需要 preload/IPC。 */
let powerBlockerId = null;
function holdDisplayAwake(reason) {
    if (powerBlockerId !== null) return;
    try {
        powerBlockerId = powerSaveBlocker.start('prevent-display-sleep');
        blog('阻止显示器休眠（' + reason + '）');
    } catch (e) {
        blog('阻止显示器休眠失败: ' + e.message);
    }
}
function releaseDisplayAwake(reason) {
    if (powerBlockerId === null) return;
    try { powerSaveBlocker.stop(powerBlockerId); } catch (e) { /* 忽略 */ }
    powerBlockerId = null;
    blog('恢复显示器休眠（' + reason + '）');
}

const SHORTCUT_NOTICE_FILE = path.join(DATA_ROOT, 'shortcut-notice.json');
/* 提示只在「第一次遇到」时弹：Space 组合被输入法占用很常见，每次启动都弹模态框会很烦。
   菜单里始终显示实际生效的快捷键，日志也记录了回退过程。 */
function shortcutNoticeShown() {
    return !!readJson(SHORTCUT_NOTICE_FILE);
}
function markShortcutNoticeShown() {
    try {
        fs.writeFileSync(SHORTCUT_NOTICE_FILE, JSON.stringify({
            at: new Date().toISOString(),
            active: activeShortcut,
        }, null, 2), 'utf8');
    } catch (e) { /* 写不了就下次再提示 */ }
}

let globalShortcutWarned = false;
/* 候选快捷键：Space 组合在部分输入法/效率工具下会被长期占用（实测本机
   Ctrl+Shift+Space、Ctrl+Alt+Space 都注册失败），所以准备一个功能键回退，
   避免「文档里写了快捷键，实际却永远不生效」。 */
const SHORTCUT_CANDIDATES = [
    'CommandOrControl+Shift+Space',
    'CommandOrControl+Shift+F12',
];
let activeShortcut = SHORTCUT_CANDIDATES[0];

function prettyShortcut(accel) {
    return String(accel || '')
        .replace(/CommandOrControl/, process.platform === 'darwin' ? 'Cmd' : 'Ctrl')
        .replace(/\+/g, ' + ');
}

function showShortcutDialog(type, title, message, detail) {
    if (START_HIDDEN) {
        blog('--hidden 启动：跳过快捷键提示弹窗（菜单中仍显示实际生效键）');
        return false;
    }
    setTimeout(() => {
        try {
            const opts = { type, title, message, detail };
            const p = (win && !win.isDestroyed())
                ? dialog.showMessageBox(win, opts)
                : dialog.showMessageBox(opts);
            if (p && p.catch) p.catch(() => {});
        } catch (e) { /* 忽略提示失败 */ }
    }, 1200);
    return true;
}

function registerGlobalShortcuts() {
    try {
        for (const accelerator of SHORTCUT_CANDIDATES) {
            let ok = false;
            try { ok = globalShortcut.register(accelerator, () => toggleMainWindow()); }
            catch (e) { blog('注册快捷键异常 ' + accelerator + ': ' + e.message); }
            if (!ok) {
                blog('全局快捷键被占用: ' + accelerator);
                continue;
            }
            activeShortcut = accelerator;
            blog('全局快捷键已注册: ' + accelerator);
            if (accelerator !== SHORTCUT_CANDIDATES[0] && !shortcutNoticeShown()) {
                const shown = showShortcutDialog(
                    'info',
                    '快捷键已调整',
                    '默认快捷键被占用，已自动改用备用键',
                    `「${prettyShortcut(SHORTCUT_CANDIDATES[0])}」被其他程序占用，` +
                    `本次已改用「${prettyShortcut(accelerator)}」显示 / 隐藏主窗口。\n\n` +
                    '你也可以随时点击系统托盘图标完成同样操作。'
                );
                if (shown) markShortcutNoticeShown();
            }
            return;
        }
        if (!globalShortcutWarned) {
            globalShortcutWarned = true;
            activeShortcut = null;   // 全部失败：菜单不显示一个实际无效的快捷键
            if (!shortcutNoticeShown()) {
                const shown = showShortcutDialog(
                    'warning',
                    '快捷键不可用',
                    '全局快捷键注册失败',
                    '候选快捷键都被其他程序占用。\n\n' +
                    '你仍可通过系统托盘或菜单「显示 / 隐藏主窗口」切换窗口。'
                );
                if (shown) markShortcutNoticeShown();
            }
        }
    } catch (e) {
        blog('注册全局快捷键异常: ' + (e && (e.stack || e.message || e)));
    }
}

function unregisterGlobalShortcuts() {
    try { globalShortcut.unregisterAll(); } catch (e) { /* 忽略 */ }
}

function findCustomStartupAnim() {
    try {
        const dir = path.join(RUNTIME, 'data', 'custom');
        for (const f of fs.readdirSync(dir)) {
            if (f.startsWith('anim-startup.')) return path.join(dir, f);
        }
    } catch (e) { /* 目录不存在等，忽略 */ }
    return null;
}

function maybeShowMain() {
    if (!splashDone) return;
    if (START_HIDDEN) {
        blog('--hidden 启动：主窗口保持隐藏，驻留托盘');
        return;
    }
    if (win && !win.isDestroyed() && !win.isVisible()) {
        blog('启动动画结束 → 显示主窗口');
        win.show();
    }
}

function createSplashWindow() {
    if (START_HIDDEN) {
        blog('--hidden 启动：跳过启动动画');
        return;
    }
    const cfg = readJson(CONFIG_FILE) || {};
    if (cfg.animations && cfg.animations.splashOff) {
        blog('启动动画已在设置中关闭 → 跳过');
        return;
    }
    const custom = findCustomStartupAnim();
    const videoPath = custom || path.join(PAYLOAD, 'public', 'media', 'animations', 'startup.mp4');
    if (!fs.existsSync(videoPath)) {
        blog('启动动画素材缺失 → 跳过: ' + videoPath);
        return;
    }
    const html = path.join(PAYLOAD, 'public', 'media', 'animations', 'splash.html');
    if (!fs.existsSync(html)) {
        blog('splash.html 缺失 → 跳过');
        return;
    }
    splashDone = false;
    try {
        const wa = screen.getPrimaryDisplay().workAreaSize;
        /* r42b：默认小窗播放（用户点名）—— 宽=工作区一半（上限 1024、下限 560），16:9 居中偏上，
         * 无边框置顶；播完/点击跳过 → closed → maybeShowMain 显示主窗 */
        const W = Math.min(1024, Math.max(560, Math.round(wa.width * 0.5)));
        const H = Math.round(W * 9 / 16);
        splashWin = new BrowserWindow({
            x: Math.round((wa.width - W) / 2),
            y: Math.round((wa.height - H) * 0.36),
            width: W,
            height: H,
            center: true,
            frame: false,
            resizable: false,
            movable: false,
            alwaysOnTop: true,
            backgroundColor: '#0e0c0a',
            show: false,
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                spellcheck: false,
            },
        });
        splashWin.once('ready-to-show', () => {
            blog('启动动画窗口就绪');
            try { if (splashWin && !splashWin.isDestroyed()) splashWin.show(); } catch (e) { /* 忽略 */ }
        });
        splashWin.on('closed', () => {
            blog('启动动画窗口关闭');
            splashWin = null;
            splashDone = true;
            maybeShowMain();
        });
        splashWin.loadFile(html, {
            query: { src: 'file:///' + videoPath.replace(/\\/g, '/') },
        });
        /* 保底：素材坏掉 / 事件全不触发时，25 秒后无论如何收掉 */
        setTimeout(() => {
            try {
                if (splashWin && !splashWin.isDestroyed()) {
                    blog('启动动画保底超时 → 强制关闭');
                    splashWin.close();
                }
            } catch (e) { /* 忽略 */ }
        }, 25000);
        blog('启动动画窗口已创建: ' + (custom ? '自定义素材' : '默认素材'));
    } catch (e) {
        blog('启动动画窗口创建失败（继续正常启动）: ' + e.message);
        splashWin = null;
        splashDone = true;
    }
}

/* -------------------------------------------------------------- 小工具 */
function log(...a) { console.log('[cv]', ...a); }

function rotateLog(maxBytes = 5 * 1024 * 1024) {
    try {
        if (fs.existsSync(SERVER_LOG) && fs.statSync(SERVER_LOG).size > maxBytes) {
            fs.renameSync(SERVER_LOG, SERVER_LOG + '.old');
        }
    } catch (e) { /* 忽略 */ }
}

/* ============================================================ 代码同步（round80 重写）
 *
 * 【v4.0.0 实测踩的坑：EBUSY 启动崩溃】
 * 用户从源码路径（exe\免安装目录\win-unpacked）双击启动，弹：
 *   EBUSY: resource busy or locked, copyfile
 *     ...\payload\node_modules\better-sqlite3\build\Release\better_sqlite3.node
 *     -> %APPDATA%\CinemaVault\runtime\node_modules\...\better_sqlite3.node
 *     at copyTree (main.js:316) ← at ensureRuntime (main.js:337)
 * 整个应用起不来。
 *
 * 【根因（三层叠加，缺一层都还会炸）】
 *  ① buildStamp() 只看 app.js / polish.css / server.js 三个文件的 mtime。
 *     本轮改了 public/js/paper-curl.js（不在指纹里）却顺带碰了 app.js
 *     ⇒ prev !== stamp ⇒ 判定「版本变化」⇒ 触发全量copyTree。
 *  ② copyTree 是「闭着眼全覆盖」：payload 里每个文件都往 runtime 盖一遍，
 *     不管内容是否相同。两个 .node 明明 size+mtime 完全一致（实测同），
 *     照样去写 → 撞上文件锁。
 *  ③ preserve=true 只保护 PRESERVE 名单里的**用户数据**（db/config/posters…），
 *     **完全不保护 node_modules**。而 Windows 上 .node 被进程 load 进内存后
 *     就被独占锁定，fs.copyFileSync / renameSync 一律 EPERM/EBUSY。
 *     实测：rename 覆盖同样失败，不是「换个写法就能绕过」的问题。
 *
 * 【修法（四层，逐层兜底）】
 *  L1 指纹覆盖全量代码：不再只看三个文件，改为对 payload 的 public/ + 根级 js
 *     + routes/ + utils/ 做「相对路径 + size + mtime」的稳定哈希。
 *     —— 只有代码真的变了才同步，不会在「只改了指纹外文件」时误触发。
 *  L2 copyTree 幂等：size 与 mtime 都相同就跳过。原生模块绝大多数启动
 *     根本不会被写 ⇒ 从根上避开文件锁。
 *  L3 文件锁降级：真要写却被锁（EBUSY/EPERM/EACCES），**记进pending 清单
 *     并继续**，而不是让整个启动崩掉。runtime 里已有的那份是可用版本。
 *  L4 ensureRuntime 兜底：即使 copyTree 整体抛异常，只要 runtime 里
 *     server.js + node_modules 在，就用旧 runtime 继续启动（它本来是好的），
 *     并给用户一句人话提示，而不是甩一个 EBUSY 堆栈。
 *
 * 【为什么不用「先杀占用进程再复制」】
 * 占用者可能是用户自己开着的正常实例（用户正在用），静默杀掉不可接受。
 * 而且 .node 只在**进程运行时**被锁 —— 下次启动（进程已退）同步自然成功。
 * L3 的 pending 清单就是为此存在：这次没写进去的，下次启动补上。
 */

/** L1：全量代码指纹。跳过 node_modules（体积大且与代码无关）与 PRESERVE（用户数据）。 */
function buildStamp() {
    const SKIP_DIRS = new Set(['node_modules', '.git']);
    const parts = [];

    const walk = (dir, rel, depth) => {
        // public/ 递归到底；根级只扫一层（避免把整个 payload 都走一遍）
        if (depth > 4) return;
        let names;
        try { names = fs.readdirSync(dir); } catch (e) { return; }
        for (const name of names) {
            if (SKIP_DIRS.has(name) || PRESERVE.has(name)) continue;
            const s = path.join(dir, name);
            const r = rel ? rel + '/' + name : name;
            let st;
            try { st = fs.lstatSync(s); } catch (e) { continue; }
            if (st.isDirectory()) { walk(s, r, depth + 1); continue; }
            if (!st.isFile()) continue;
            parts.push(`${r}:${st.size}:${Math.round(st.mtimeMs)}`);
        }
    };
    walk(PAYLOAD, '', 0);
    parts.sort();   // ★ 必须排序：readdirSync 的顺序在不同机器/文件系统上不保证一致，
                    //   不排序会算出不同指纹 → 每次启动都误判「版本变化」全量重拷。
    const h = crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
    return `${app.getVersion()}:${parts.length}:${h}`;
}

/** L2 + L3：幂等复制。返回 { written, skipped, locked: [相对路径] } */
function copyTree(src, dst, preserve, rel, stat) {
    const out = stat || { written: 0, skipped: 0, locked: [] };
    fs.mkdirSync(dst, { recursive: true });
    let names;
    try { names = fs.readdirSync(src); } catch (e) { return out; }
    for (const name of names) {
        const s = path.join(src, name);
        const d = path.join(dst, name);
        if (preserve && PRESERVE.has(name) && fs.existsSync(d)) continue;
        let st;
        try { st = fs.lstatSync(s); } catch (e) { continue; }
        /* 相对路径统一用 POSIX 分隔符：pending 清单要落盘成 JSON，
           混进 path.join 的反斜杠会让「跨机器/跨平台复用清单」变得脆弱，
           也让日志里的路径和清单对不上。只用于显示与清单，不参与 fs 调用。 */
        const r = rel ? rel + '/' + name : name;
        if (st.isDirectory()) {
            copyTree(s, d, preserve, r, out);
            continue;
        }
        if (!st.isFile()) continue;

        /* L2 幂等：size + mtime 都相同 → 内容必然相同（copyFileSync 保留 mtime，
           实测已验证）→ 直接跳过。★ 这是本轮修复里最关键的一条：
           .node 原生模块绝大多数启动根本不会被写，压根碰不到文件锁。 */
        try {
            const dt = fs.statSync(d);
            if (dt.size === st.size && Math.round(dt.mtimeMs) === Math.round(st.mtimeMs)) {
                out.skipped++;
                continue;
            }
        } catch (e) { /* 目标不存在 → 正常写 */ }

        try {
            fs.copyFileSync(s, d);
            out.written++;
        } catch (e) {
            /* L3 文件锁降级：占用中的 .node / dll / exe。
               实测 Windows 上 renameSync 也一样 EPERM，所以只能跳过。
               runtime 里已有的那份是**上一个可用版本**，继续用它应用照常跑。 */
            if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
                out.locked.push(r);
                continue;
            }
            throw e;   // 其它错误（磁盘满/路径非法）仍然上报
        }
    }
    return out;
}

const PENDING_FILE = path.join(RUNTIME, '.sync-pending.json');

function ensureRuntime() {
    const stampFile = path.join(RUNTIME, '.build-stamp');
    let prev = '';
    try { prev = fs.readFileSync(stampFile, 'utf8').trim(); } catch (e) { /* 首次 */ }
    const stamp = buildStamp();
    const hasServer = fs.existsSync(path.join(RUNTIME, 'server.js'));
    const hasNm = fs.existsSync(path.join(RUNTIME, 'node_modules'));
    const missing = !hasServer || !hasNm;

    /* 上次因文件锁没写进去的，这次先补（进程已退出，锁通常已释放）。
       注意：即使 stamp 没变也要走这一步，否则被跳过的文件永远补不上。 */
    let pending = [];
    try { pending = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8')) || []; } catch (e) { /* 无 */ }

    if (!missing && prev === stamp && pending.length === 0) return { copied: false, locked: [] };

    log(missing ? '首次启动：展开运行目录 →' : '检测到代码变化：同步 →', RUNTIME);

    let r = { written: 0, skipped: 0, locked: [] };
    try {
        r = copyTree(PAYLOAD, RUNTIME, true, '', null);
    } catch (e) {
        /* L4 兜底：整体失败，但 runtime 里已有可用副本 → 照常启动，只提示。
           只有 runtime 根本不完整（首次启动就崩）才让异常继续往上抛。 */
        blog('!!! copyTree 整体失败: ' + (e && (e.stack || e.message || e)));
        if (!hasServer || !hasNm) throw e;
        log('同步失败，但运行目录已可用，继续以现有代码启动');
        try { fs.writeFileSync(stampFile, stamp, 'utf8'); } catch (e2) { /* 忽略 */ }
        return { copied: true, failed: true, locked: [], error: String(e.message || e) };
    }

    // pending 清单落盘：这些文件下次启动再补
    try {
        if (r.locked.length) fs.writeFileSync(PENDING_FILE, JSON.stringify(r.locked), 'utf8');
        else if (fs.existsSync(PENDING_FILE)) fs.unlinkSync(PENDING_FILE);
    } catch (e) { /* 忽略 */ }

    try { fs.writeFileSync(stampFile, stamp, 'utf8'); } catch (e) { /* 忽略 */ }

    if (r.locked.length) {
        const first = r.locked.slice(0, 3).join(', ');
        blog(`部分文件被占用未更新（${r.locked.length} 个，下次启动自动补齐）: ${first}`);
        log(`⚠ ${r.locked.length} 个文件正被占用，本次未更新（${first} …）——通常是另一个实例还在跑`);
    }
    log(`同步完成：写入 ${r.written}，跳过 ${r.skipped}，被占用 ${r.locked.length}`);
    blog(`copyTree done written=${r.written} skipped=${r.skipped} locked=${r.locked.length}`);
    return { copied: true, locked: r.locked };
}

/** 从 start 起找一个空闲端口 */
/** round98：端口选择不能只靠 bind 探测 —— Windows 允许同端口双绑，上次异常退出留下的
 * 孤儿后端进程会让 bind 测试假通过 ⇒ 新后端 EADDRINUSE，用户看到「有进程、无窗口」。
 * 现在：先 HTTP ping 候选口 —— 有活后端 = 上次异常退出的孤儿 → 直接收编（跳过派生，
 * 避免双后端抢 SQLite）；无响应再 bind 测试，绑不上也跳过。 */
async function findFreePort(start) {
    for (let p = start; p <= start + 40; p++) {
        if (await pingOnce(`http://127.0.0.1:${p}/api/auth/status`)) {
            blog('端口 ' + p + ' 已有存活后端（疑似上次异常退出的孤儿）→ 收编复用');
            return { port: p, adopt: true };
        }
        const free = await new Promise((resolve) => {
            const srv = net.createServer();
            srv.unref();
            srv.once('error', () => resolve(false));
            srv.once('listening', () => srv.close(() => resolve(true)));
            srv.listen(p, '127.0.0.1');
        });
        if (free) return { port: p, adopt: false };
    }
    return { port: 0, adopt: false };
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

/** 读文件尾部若干字符（诊断用，顺便把换行压成 ⏎ 便于单行日志） */
function readTail(file, n) {
    try {
        const s = fs.readFileSync(file, 'utf8');
        return s.slice(-n).replace(/\r?\n/g, ' ⏎ ');
    } catch (e) { return '(读不到: ' + e.message + ')'; }
}

/**
 * 准备 config.json。
 * 首次运行：以 config.example.json 为模板，但把路径类字段清空、端口换成实际端口、
 * 口令换成随机 6 位数 —— 公开下载的陌生人拿到的是一个能跑、且口令唯一的配置。
 */
function ensureConfig(port) {
    const existed = fs.existsSync(CONFIG_FILE);
    let cfg = readJson(CONFIG_FILE);
    let firstRun = false;

    if (!cfg) {
        const base = readJson(path.join(RUNTIME, 'config.example.json')) || {};
        cfg = base;
        cfg.scanFolders = [];
        cfg.animeFolders = [];
        cfg.comicFolders = [];
        cfg.novelFolders = [];
        cfg.lan = Object.assign({}, base.lan, { host: '', port });
        /* 访问密码默认**不开启** —— 桌面版是个人软件，双击就该能直接用。
         * 想加密码：设置 → 🔒 安全与通知 → 打开「进入影库需要输入密码」。
         * （早期版本在这里随机生成 6 位口令，强制的，用户反馈太别扭。） */
        cfg.auth = { enabled: false, password: '' };
        firstRun = true;
    }
    if (cfg.serverPort !== port) cfg.serverPort = port;

    // ffmpeg 不是必需品：有就用（截帧封面 / 读时长），没有就退回 PATH 查找
    if (fs.existsSync(path.join(FFMPEG_DIR, 'ffmpeg.exe'))) {
        const prev = cfg.ffmpeg;
        cfg.ffmpeg = Object.assign(
            { screenshotTime: 10, thumbnailWidth: 420 },
            typeof prev === 'object' ? prev : {},
            { binPath: FFMPEG_DIR }
        );
    }

    try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
    } catch (e) {
        log('写 config.json 失败：' + e.message);
    }
    return { cfg, firstRun, existed };
}

/* ==================================================================
   登录桥（v6.9.26）—— Electron 自带 Chromium 做「点验证 → 登录 → 自动抓 Cookie」
   ------------------------------------------------------------------
   【为什么要做】现有 utils/media-sources/verify.js 用 Playwright 的 Chromium，
   但**浏览器本体没打包进 EXE**（payload 里只有 playwright 的 JS 包，没有
   ms-playwright 下的 chrome.exe），安装版点「验证登录」直接报
   Executable doesn't exist —— 等于这个功能在发行版里是坏的。

   【为什么用文件桥而不是 IPC】server 是 spawn 的子进程，stdio 里没有 'ipc' 通道；
   加 'ipc' 会影响现有后端（需要回归）。文件桥与项目既有的 pending-switch.json
   是同一套模式：后端写请求 → 主进程轮询 → 写结果 → 后端读走。
     RUNTIME/login-bridge/req-<id>.json  { id, host, label, loginUrl, cookieKeys }
     RUNTIME/login-bridge/res-<id>.json  { id, ok, cookies, error, savedAt }
   两边读完即删，避免重复处理。
   ================================================================== */
const LOGIN_BRIDGE_DIR = path.join(RUNTIME, 'login-bridge');
const LOGIN_PARTITION_PREFIX = 'persist:cv-login-';
const LOGIN_SWEEP_MS = 800;
let loginWin = null;
let loginTimer = null;
let loginTicks = 0;

/** 登录地址校验：只允许 http/https，拒绝本机/私网/保留地址（与后端同一条铁律） */
function assertLoginUrl(raw) {
    let u;
    try { u = new URL(String(raw || '')); } catch (e) { throw new Error('登录地址无效'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('登录地址必须是 http/https');
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '::1' || h === '[::1]'
        || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)
        || /^0\./.test(h) || /\.local$/.test(h) || /\.internal$/.test(h)) {
        throw new Error('拒绝访问内网地址');
    }
    return u;
}

/**
 * 桥文件绝对路径（本文件里唯一允许拼桥路径的入口）。
 * 只接受「单段安全文件名」，再用 path.resolve + startsWith 二次确认没越界；
 * 任何不合规输入一律返回空串，调用方据此放弃操作。
 */
function bridgePath(name) {
    const base = String(name || '');
    if (!/^[A-Za-z0-9_.-]{1,96}$/.test(base)) return '';
    if (base === '.' || base === '..') return '';
    if (base.indexOf('..') >= 0) return '';
    const root = path.resolve(LOGIN_BRIDGE_DIR);
    const target = path.resolve(root, base);
    if (target === root) return '';
    if (!target.startsWith(root + path.sep)) return '';
    if (path.dirname(target) !== root) return '';   // 只允许一层，不许下钻
    return target;
}

/** 桥文件名安全 id：只允许字母数字下划线短横 */
function safeBridgeId(id) {
    const s = String(id || '');
    return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : '';
}

function startLoginBridge() {
    try { fs.mkdirSync(LOGIN_BRIDGE_DIR, { recursive: true }); } catch (e) { /* 忽略 */ }
    // 清掉上一轮残留（上次进程崩溃留下的，不能重复开窗）
    try {
        for (const f of fs.readdirSync(LOGIN_BRIDGE_DIR)) {
            if (!/^(req|res)-[A-Za-z0-9_-]+\.json$/.test(f)) continue;
            const p = bridgePath(f);
            if (!p) continue;
            try { fs.unlinkSync(p); } catch (e) { /* 忽略 */ }
        }
    } catch (e) { /* 忽略 */ }
    if (loginTimer) clearInterval(loginTimer);
    loginTimer = setInterval(sweepLoginRequests, LOGIN_SWEEP_MS);
    blog('登录桥已启动: ' + LOGIN_BRIDGE_DIR);
}

function sweepLoginRequests() {
    /* 心跳：后端据此判断「主进程在跑 + 桥可用」。开发树直跑 server.js 时没有主进程，
       后端 6s 读不到新鲜心跳就直接回「请手动填写」，不会让用户干等 3 分钟。 */
    loginTicks += 1;
    if (loginTicks % 8 === 1) {
        const hb = bridgePath('alive.json');
        if (hb) { try { fs.writeFileSync(hb, String(Date.now()), 'utf8'); } catch (e) { /* 忽略 */ } }
    }
    if (loginWin) return;
    let files = [];
    try {
        files = fs.readdirSync(LOGIN_BRIDGE_DIR).filter((f) => /^req-[A-Za-z0-9_-]+\.json$/.test(f));
    } catch (e) { return; }
    if (!files.length) return;
    const full = bridgePath(files[0]);
    if (!full) return;
    let req = null;
    try { req = JSON.parse(fs.readFileSync(full, 'utf8')); }
    catch (e) { return; }   // 半截文件：下一轮再试
    try { fs.unlinkSync(full); } catch (e) { /* 忽略 */ }
    if (!req || !safeBridgeId(req.id) || !req.loginUrl) return;
    try {
        openLoginWindow(req);
    } catch (e) {
        writeLoginResult(req.id, { ok: false, cookies: [], error: e.message });
    }
}

/** 写回结果给后端：res-<id>.json（原子写，避免后端读到半截） */
function writeLoginResult(id, payload) {
    const safe = safeBridgeId(id);
    if (!safe) return false;
    const name = 'res-' + safe + '.json';
    const target = bridgePath(name);
    if (!target) return false;
    const tmp = bridgePath(name + '.tmp');
    if (!tmp) return false;
    const body = JSON.stringify(Object.assign({ id: safe, savedAt: Date.now() }, payload || {}));
    try {
        fs.writeFileSync(tmp, body, 'utf8');
        fs.renameSync(tmp, target);
        return true;
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch (e2) { /* 忽略 */ }
        blog('写登录结果失败: ' + e.message);
        return false;
    }
}

/** 打开登录窗；抓到目标 cookie 就落盘并允许用户随时关窗 */
function openLoginWindow(req) {
    const u = assertLoginUrl(req.loginUrl);
    const host = String(req.host || u.hostname).toLowerCase();
    /* 只收集目标域及其子域/父域（.bilibili.com 这种），其余第三方 cookie 不保存。
       ★ 归一化 www：注册表里写的是 www.esjzone.cc，而站点 Cookie 域通常是 .esjzone.cc；
       不做这一步，ESJ / 文库永远抓不到（表现为「窗口关了但一直没结果」）。
       双向比对再兜一层：quark 的 Cookie 域是 .quark.cn，而注册表 host 是 pan.quark.cn。 */
    const wantHost = host.replace(/^www\./, '');
    const cookieKeys = Array.isArray(req.cookieKeys) && req.cookieKeys.length
        ? req.cookieKeys.map((k) => String(k)).filter((k) => /^[A-Za-z0-9_.-]{1,64}$/.test(k))
        : [];
    const partition = LOGIN_PARTITION_PREFIX + safeBridgeId(req.id);
    if (!partition || partition === LOGIN_PARTITION_PREFIX) throw new Error('请求 id 非法');

    const label = String(req.label || host);
    const win = new BrowserWindow({
        width: 1120, height: 820, show: true,
        title: '登录 · ' + label,
        autoHideMenuBar: true,
        backgroundColor: '#111318',
        webPreferences: {
            partition,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
        },
    });
    loginWin = win;
    try { win.setMenuBarVisibility(false); } catch (e) { /* 忽略 */ }
    /* 页面加载完会用自己的 document.title 覆盖窗口标题，用户就再也看不出
       这是「登录窗口」了。拦住默认行为，标题由我们自己管。 */
    win.on('page-title-updated', (e) => { e.preventDefault(); });

    /* ★ session 必须提前抓住：窗口 close/closed 之后 webContents 会被销毁，
     *   那时再取 win.webContents.session 会抛 "Object has been destroyed"。
     *   Electron 里同一 partition 的 session 在主进程生命周期内是稳定的。 */
    const ses = win.webContents.session;

    let saved = false;
    /** Cookie 是否属于目标站点（父域/子域/双向 www 都算） */
    function domainMatches(rawDomain) {
        const d = String(rawDomain || '').replace(/^\./, '').toLowerCase().replace(/^www\./, '');
        if (!d || !wantHost) return false;
        if (d === wantHost) return true;
        if (d.endsWith('.' + wantHost)) return true;   // 子域：passport.bilibili.com
        if (wantHost.endsWith('.' + d)) return true;   // 父域：pan.quark.cn → .quark.cn
        return false;
    }
    function saveOnce(reason) {
        if (saved) return;
        saved = true;
        ses.cookies.get({})
            .then((all) => {
                const scoped = (all || []).filter((c) => {
                    if (!domainMatches(c.domain)) return false;
                    if (!cookieKeys.length) return true;
                    return cookieKeys.includes(c.name);
                });
                const cookies = scoped.map((c) => ({
                    name: c.name, value: c.value, domain: c.domain,
                    path: c.path, secure: !!c.secure,
                    httpOnly: !!c.httpOnly,
                    expirationDate: c.expirationDate || 0,
                }));
                const ok = cookies.length > 0;
                writeLoginResult(req.id, {
                    ok,
                    reason,
                    host: wantHost,
                    cookies,
                    error: ok ? '' : '没抓到登录 cookie，可能还没登录完成',
                });
                if (ok && !win.isDestroyed()) {
                    const n = cookies.length;
                    try { win.setTitle('✓ 已保存登录态 · ' + label + '（' + n + ' 个 cookie，可关闭此窗口）'); } catch (e) { /* 忽略 */ }
                    try { win.flashFrame(true); } catch (e) { /* 忽略 */ }
                }
                return ok;
            })
            .catch((e) => {
                writeLoginResult(req.id, { ok: false, cookies: [], error: e.message });
            });
    }

    // 轮询：用户登录成功后通常几秒内就能看到关键 cookie（SESSDATA 等），
    // 一旦命中就立刻落盘，不必等用户手动关窗（很多人登录完直接关掉，会丢）。
    let polls = 0;
    const timer = setInterval(() => {
        polls += 1;
        if (saved || !win || win.isDestroyed()) { clearInterval(timer); return; }
        if (!cookieKeys.length) return;
        ses.cookies.get({})
            .then((all) => {
                const hit = (all || []).some((c) => domainMatches(c.domain) && cookieKeys.includes(c.name));
                if (hit) { clearInterval(timer); saveOnce('cookie-detected'); }
            })
            .catch(() => { /* 忽略 */ });
        if (polls > 400) { clearInterval(timer); }  // 1500ms × 400 = 10 分钟兜底
    }, 1500);

    /* 关窗兜底（★这里踩过一个坑）：
       原来只在 'closed' 里判断 win.isDestroyed() —— 但 closed 触发时窗口**必然已销毁**，
       那个条件永远为真，于是「登录完直接关窗」的兜底抓取从来没执行过（实测关窗后
       后端一直等到 180s 超时才返回）。
       现在：'close' 先抓一次（此时窗口还在，最可靠），'closed' 再补一次（幂等）。
       saveOnce 只用前面抓好的 ses，所以窗口销毁后调用也安全。 */
    win.on('close', () => {
        if (!saved) saveOnce('window-close');
    });
    win.on('closed', () => {
        clearInterval(timer);
        if (!saved) saveOnce('window-closed');
        loginWin = null;
    });

    /* 加载失败要给出人能看懂的原因（v6.9.30）
       —— 之前只在日志里留一行，用户面对的是一个纯黑窗口，完全不知道为什么。
       实测 ESJ Zone 在国内 DNS 被污染（返回 199.59.149.204 假地址），
       表现就是 ERR_CONNECTION_TIMED_OUT + 黑屏。 */
    win.webContents.on('did-fail-load', (e, code, desc) => {
        const KNOWN = {
            '-118': '连接超时 —— 该域名可能被墙或被 DNS 污染（国内访问 esjzone.cc 常见）',
            '-105': '域名解析失败 —— 检查网络或 DNS',
            '-106': '网络断开',
            '-101': '连接被重置',
            '-102': '连接被拒绝',
            '-7': '连接超时（可尝试开代理）',
            '-202': '证书错误（系统时间不对，或代理在中间拦截）',
            '-501': '证书无效',
        };
        const why = KNOWN[String(code)] || (desc || '未知错误');
        blog('登录页加载失败 code=' + code + ' ' + desc);
        // 在黑窗口里渲染一块可读的说明，而不是让用户对着空白
        const html = '<!doctype html><meta charset="utf-8">'
            + '<body style="margin:0;font:14px/1.7 system-ui,-apple-system,\'Microsoft YaHei\',sans-serif;'
            + 'background:#111318;color:#e6e8ee;display:flex;align-items:center;justify-content:center;height:100vh;">'
            + '<div style="max-width:560px;padding:28px 32px;">'
            + '<div style="font-size:18px;font-weight:600;margin-bottom:12px;">打不开这个登录页</div>'
            + '<div style="color:#9aa4b2;margin-bottom:14px;">' + why.replace(/[<>&]/g, '') + '</div>'
            + '<div style="color:#9aa4b2;margin-bottom:18px;">错误码 ' + code + (desc ? ' · ' + String(desc).replace(/[<>&]/g, '') : '') + '</div>'
            + '<div style="border-top:1px solid #2a2f3a;padding-top:16px;color:#9aa4b2;">'
            + '<div style="margin-bottom:8px;">可以这样做：</div>'
            + '<div>· 在「设置 → 代理」里配好代理后重试（海外站点通常必须走代理）</div>'
            + '<div>· 或关掉这个窗口，用「高级：手动填 Cookie」的方式保存登录态</div>'
            + '</div></div></body>';
        try {
            win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
        } catch (err) { /* 忽略 */ }
    });

    win.loadURL(u.toString()).catch((e) => {
        writeLoginResult(req.id, { ok: false, cookies: [], error: '打开登录页失败: ' + e.message });
        // 不立刻关窗：让用户看到上面那块说明，自己决定要不要重试
    });
}

/* ------------------------------------------------------------ 后端进程 */
function startServer() {
    rotateLog();
    /* round143：每次真正拉起后端时复位「主动停止」标记与重启计数由调用方决定；
     * 这里只复位标记，否则 killServer()→startServer() 这条「用户点重启」路径会被
     * exit 回调误判成主动退出而不再自愈。 */
    intentionalStop = false;
    backendGaveUp = false;

    /* ★★ 这里有一个非常隐蔽、但会让整个应用「双击没反应」的坑：
     *
     * 依赖里有 ESM-only 的包（cheerio@1.2.0、https-proxy-agent@9.1.0），
     * 而源码是用 CommonJS 的 require() 引它们的（routes/movie.js 等）。
     * `require()` 加载 ESM 需要 Node >= 20.19（那之后才默认开启 require(esm)）。
     *
     *   · Docker 容器      → Node 20.20.2  ✅ 满足，所以一直跑得好好的
     *   · Electron 33 内置 → Node 20.18.3  ❌ 差一点点，require 直接抛
     *                                      ERR_REQUIRE_ESM
     *
     * 而 routes/movie.js 是核心路由 —— 这个 require 一崩，server.js 的加载链
     * 就断了，app.listen 和建库都不会执行，表现就是「exe 起来了但什么服务都没有」。
     *
     * `--experimental-require-module` 在 Node 20.17 就存在了，正好能把
     * require(esm) 提前打开（只会多打一行 ExperimentalWarning，不影响功能）。
     * 这里**显式覆盖** NODE_OPTIONS 而不是追加，顺便把宿主机可能存在的
     * NODE_OPTIONS 污染（某些 IDE / 工具链会往里塞 --require 垫片）一起挡掉。
     */
    const childEnv = Object.assign({}, process.env, {
        ELECTRON_RUN_AS_NODE: '1',      // 用 Electron 自带 Node 跑 Express（ABI 与原生模块一致）
        NODE_ENV: 'production',
        CONFIG_FILE,
        CINEMAVAULT_VERSION: APP_VERSION.version,                      // round31：真实版本号
        PORTABLE_EXECUTABLE_DIR: IS_PORTABLE ? (process.env.PORTABLE_EXECUTABLE_DIR || '') : '',
        /* v6.9.15：缓存根下沉（默认跟 exe 同盘），后端所有缓存都读这个变量。
           见 utils/cache-paths.js 与上面的 pickCacheRoot/migrateRuntimeCache。 */
        CV_CACHE_ROOT: CACHE_ROOT,
        /* v6.9.26：登录桥目录 —— 后端把「要登录哪个站」写成 req-*.json，
           主进程轮询后开 Electron 窗口，用户登录完把 cookie 写回 res-*.json。
           直接注入路径，后端不必自己推导 RUNTIME（开发树与打包树规则不同）。 */
        CV_LOGIN_BRIDGE_DIR: LOGIN_BRIDGE_DIR,
        /* ★round143：--max-old-space-size 原来写死 160(MB)，太小了。
         * 实测 %APPDATA%\CinemaVault\server.log 里后端在「女优头像刮削」跑了 17 分钟后
         * 直接 FATAL ERROR: Reached heap limit（136.9 → 161.2 MB 就顶到 160 的上限），
         * 进程整个没了 → 3517 端口不再监听 → 客户端表现就是「exe 开着但什么都打不开」。
         * 库有 9000+ 影片、2000+ 漫画、4000+ 小说，160MB 根本不够日常爬取与图片处理。
         * 这里放宽到 512MB（Electron 主进程那边是 384MB，两者互不影响）；
         * 同时下面的 exit 回调里补了自动重启，即使再 OOM 也能自愈而不是静默死掉。 */
        NODE_OPTIONS: '--experimental-require-module --max-old-space-size=512',
    });
    blog(`spawn 后端: execPath=${process.execPath}`);
    blog(`  cwd=${RUNTIME}  server.js 存在=${fs.existsSync(path.join(RUNTIME, 'server.js'))}`);

    /* stdio 用 pipe + 手动落盘，而不是直接把 fs.openSync 的 fd 交给子进程 ——
     * 后者在某些环境下子进程拿到的句柄是坏的，症状是「server.log 一直是 0 字节」，
     * 排查时会被误导成「后端没启动」。pipe 一定能拿到内容。 */
    serverProc = spawn(process.execPath, [path.join(RUNTIME, 'server.js')], {
        cwd: RUNTIME,
        env: childEnv,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    blog(`后端 pid=${serverProc.pid}`);

    try {
        const outStream = fs.createWriteStream(SERVER_LOG, { flags: 'a' });
        const tee = (tag) => (d) => {
            try { outStream.write(d); } catch (e) { /* 忽略 */ }
            blog(tag + String(d).slice(0, 500).replace(/\r?\n/g, ' ⏎ '));
        };
        serverProc.stdout.on('data', tee('  [后端] '));
        serverProc.stderr.on('data', tee('  [后端!] '));
    } catch (e) {
        blog('落盘后端日志失败: ' + e.message);
    }

    const thisProc = serverProc;
    const spawnedAt = Date.now();
    serverProc.on('exit', (code, sig) => {
        blog(`后端进程退出 code=${code} sig=${sig}`);
        log(`后端进程退出 code=${code}`);
        /* round143：崩溃自愈（详见文件上方 intentionalStop 注释）。
         * ★先确认退出的是「当前」后端：killServer()→startServer() 的换后端路径里，
         *   旧进程的 exit 可能晚于新进程的 spawn 才到达，若不比对就会把旧进程的退出
         *   当成新进程崩溃，反复叠加重启。 */
        if (thisProc !== serverProc) return;
        if (intentionalStop) return;
        if (code === 0 && !sig) return;                 // 正常退出不重启
        /* 稳定运行超过 10 分钟后再崩溃，视为新的故障周期，重置自愈额度；
         * 否则跨天累计 5 次就把自愈永久关掉了。 */
        if (Date.now() - spawnedAt > 10 * 60 * 1000) {
            if (serverRestarts > 0) blog(`后端稳定运行超过 10 分钟 → 重置自愈计数（原 ${serverRestarts} 次）`);
            serverRestarts = 0;
        }
        if (serverRestarts >= MAX_SERVER_RESTARTS) {
            blog(`后端已连续重启 ${serverRestarts} 次，放弃自愈`);
            log(`后端连续崩溃 ${serverRestarts} 次，已停止自动重启。请查看 server.log`);
            if (!backendGaveUp) {
                backendGaveUp = true;
                showBackendGaveUpDialog();
            }
            return;
        }
        serverRestarts++;
        const delay = [1000, 3000, 8000, 8000, 8000][Math.min(serverRestarts - 1, 4)];
        blog(`后端异常退出 → ${delay}ms 后第 ${serverRestarts} 次自动重启`);
        log(`后端异常退出（code=${code} sig=${sig}），${delay}ms 后自动重启（第 ${serverRestarts}/${MAX_SERVER_RESTARTS} 次）`);
        if (serverRestartTimer) clearTimeout(serverRestartTimer);
        serverRestartTimer = setTimeout(async () => {
            serverRestartTimer = null;
            if (intentionalStop) return;
            try {
                startServer();
                /* 等新后端真的能应答，再让界面重连 —— 否则页面里那些已经断掉的
                 * SSE / fetch 会一直停在半死状态，用户看到的是「转圈不停」。 */
                try { await waitServer(40000); } catch (e) { blog('自愈后等待后端就绪失败: ' + e.message); }
                if (win && !win.isDestroyed()) {
                    blog('自愈完成 → 重载界面');
                    try { win.reload(); } catch (e) { /* 忽略 */ }
                }
            } catch (e) { blog('自动重启后端失败: ' + e.message); }
        }, delay);
    });
    serverProc.on('error', (e) => {
        blog('后端进程启动失败：' + (e.stack || e.message));
        log('后端进程启动失败：' + e.message);
    });
}

function killServer() {
    /* round143：主动停止（退出应用 / 换后端 / 用户点重启）时打标记，
     * 避免 exit 回调把它当成崩溃又拉起来，形成「关不掉的僵尸后端」。 */
    intentionalStop = true;
    if (serverRestartTimer) { clearTimeout(serverRestartTimer); serverRestartTimer = null; }
    if (!serverProc) return;
    try { serverProc.kill(); } catch (e) { /* 忽略 */ }
    serverProc = null;
}

/* 后端健康探测。注意：只在 2xx 时算健康 —— 500/404 等虽是「有响应」，
 * 但说明新后端不健康，不能据此认为切换成功（review Important #3a）。
 * 单次请求超时 2.5s，整段等待由调用方设总上限。 */
function pingOnce(url) {
    return new Promise((resolve) => {
        const req = http.get(url, (res) => {
            res.resume();
            resolve(res.statusCode >= 200 && res.statusCode < 300 ? res.statusCode : 0);
        });
        req.on('error', () => resolve(0));
        req.setTimeout(2500, () => { req.destroy(); resolve(0); });
    });
}

/** 等后端就绪（最多 ~75 秒；首次启动要建库，慢一点正常） */
async function waitServer(timeoutMs = 75000) {
    const url = BASE + '/api/auth/status';
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        if (serverProc && serverProc.exitCode !== null) {
            throw new Error(`后端进程已退出（code=${serverProc.exitCode}）`);
        }
        if (await pingOnce(url)) return true;
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('后端启动超时');
}

/* ------------------------------------------------ 窗口位置/大小/缩放持久化
 * round174（2026-11-21）：此前每次启动都是固定 1560×940，用户拖动、最大化、
 * Ctrl+滚轮缩放后重开全部丢失 —— PC 端最常被抱怨的「不像原生应用」之一。
 * 状态文件跟着 DATA_ROOT 走：便携版落在 CinemaVault-Data，安装版落在 %APPDATA%。
 * 读取时做两层保护：最小尺寸夹紧 + 必须和某个显示器工作区有足够重叠，
 * 防止拔掉副屏后窗口开在看不见的地方。 */
const WIN_STATE_FILE = path.join(DATA_ROOT, 'window-state.json');
const WIN_MIN_WIDTH = 1024;
const WIN_MIN_HEIGHT = 640;

function loadWinState() {
    try {
        const st = JSON.parse(fs.readFileSync(WIN_STATE_FILE, 'utf8'));
        if (!st || typeof st !== 'object') return null;
        const zoom = Number(st.zoom);
        const validZoom = Number.isFinite(zoom) && zoom > 0
            ? Math.min(5, Math.max(0.25, zoom))   // Electron 的缩放范围
            : 1;
        const b = st.bounds;
        const hasBounds = b && [b.x, b.y, b.width, b.height].every((n) => Number.isFinite(n));
        if (!hasBounds) {
            return { zoom: validZoom, maximized: !!st.maximized };
        }
        return {
            bounds: {
                x: Math.round(b.x),
                y: Math.round(b.y),
                width: Math.max(WIN_MIN_WIDTH, Math.round(b.width)),
                height: Math.max(WIN_MIN_HEIGHT, Math.round(b.height)),
            },
            maximized: !!st.maximized,
            zoom: validZoom,
        };
    } catch (e) { return null; }
}

function boundsOnScreen(b) {
    try {
        return screen.getAllDisplays().some((d) => {
            const a = d.workArea;
            const ix = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x);
            const iy = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y);
            // 至少要露出一块标题栏，否则用户没法用鼠标把它拖回来
            return ix >= 160 && iy >= 80;
        });
    } catch (e) { return false; }
}

let _saveWinTimer = null;
function saveWinState() {
    if (!win || win.isDestroyed()) return;
    try {
        const b = win.getNormalBounds();   // 最大化时也能拿到还原后的尺寸
        fs.writeFileSync(WIN_STATE_FILE, JSON.stringify({
            bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
            maximized: win.isMaximized(),
            zoom: win.webContents.getZoomFactor(),
        }, null, 2));
    } catch (e) {
        blog('保存窗口状态失败: ' + e.message);
    }
}
function scheduleSaveWinState() {
    if (_saveWinTimer) clearTimeout(_saveWinTimer);
    _saveWinTimer = setTimeout(() => { _saveWinTimer = null; saveWinState(); }, 500);
}

/* ---------------------------------------------------------------- 窗口 */
function createWindow() {
    mainWinCreated = true;   // round55：主窗口开始创建即置位（window-all-closed 守卫依据）
    const saved = loadWinState();
    const useSavedBounds = !!(saved && saved.bounds && boundsOnScreen(saved.bounds));
    const initialZoom = (saved && saved.zoom) || 1;
    const winOpts = {
        width: useSavedBounds ? saved.bounds.width : 1560,
        height: useSavedBounds ? saved.bounds.height : 940,
        minWidth: WIN_MIN_WIDTH,
        minHeight: WIN_MIN_HEIGHT,
        backgroundColor: '#0e0c0a',
        autoHideMenuBar: true,          // 菜单按 Alt 才出现
        show: false,
        icon: path.join(__dirname, 'build', 'icon.png'),
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            spellcheck: false,
            // 首帧就按上次的缩放渲染，避免「先 100% 再跳一下」
            zoomFactor: initialZoom,
        },
    };
    if (useSavedBounds) {
        winOpts.x = saved.bounds.x;
        winOpts.y = saved.bounds.y;
    }
    win = new BrowserWindow(winOpts);

    /* 缩放（Ctrl+滚轮 / 菜单 放大缩小）也一并记住。
     * currentZoom 是内存里的最新值：页面内跳转/刷新时 dom-ready 会重新应用，
     * 避免「缩放后点进阅读器再返回又变回 100%」。 */
    let currentZoom = initialZoom;
    if (saved && saved.maximized) {
        try { win.maximize(); } catch (e) { /* 某些远程桌面会话不允许最大化 */ }
    }
    win.webContents.on('dom-ready', () => {
        if (Math.abs(currentZoom - 1) < 0.001) return;
        try { win.webContents.setZoomFactor(currentZoom); } catch (e) { /* 忽略 */ }
    });
    win.webContents.on('zoom-changed', () => {
        setTimeout(() => {
            try {
                currentZoom = win.webContents.getZoomFactor();
                scheduleSaveWinState();
            } catch (e) { /* 忽略 */ }
        }, 50);
    });
    win.on('resize', scheduleSaveWinState);
    win.on('move', scheduleSaveWinState);
    win.on('maximize', scheduleSaveWinState);
    win.on('unmaximize', scheduleSaveWinState);

    /* round39：ready-to-show 不再直接 show —— 有启动动画时等动画窗关闭
     * （splash 'closed' 回调 → maybeShowMain）。无动画时 splashDone=true 照旧立即显示 */
    win.once('ready-to-show', () => maybeShowMain());

    /* ★ 窗口显示兜底。
     * 正常路径是等 ready-to-show（首帧渲染完）再 show，避免白屏闪烁。
     * 但这个事件在少数环境下**根本不会触发** —— 典型就是 GPU/驱动异常，
     * 页面永远等不到首帧，于是窗口一直藏在后台，用户看到的就是
     * 「双击了，任务管理器里有进程，但就是没窗口」。实测便携版上真的复现了。
     * 所以给一个硬兜底：4 秒还没显示就强行显示（哪怕内容是白的也比没窗口强）。
     * round39：启动动画播放期间不强行显示（等动画窗关闭时显示）。 */
    const forceShow = setTimeout(() => {
        if (START_HIDDEN) return;   // 开机自启只驻留托盘，不强行弹窗
        if (splashDone && win && !win.isDestroyed() && !win.isVisible()) {
            blog('ready-to-show 未触发 → 兜底强制显示窗口');
            win.show();
        }
    }, 4000);
    win.once('show', () => clearTimeout(forceShow));

    // 页面加载失败也要留痕，否则只会表现为「窗口空着」
    win.webContents.on('did-fail-load', (e, code, desc, url) => {
        blog(`did-fail-load code=${code} desc=${desc} url=${url}`);
    });

    /* 「界面突然卡死」自愈：渲染主线程失去响应（用户表现＝刷新/点哪都没反应，
     * 窗口白屏或僵住）时，先自动强崩渲染进程并立即重载恢复现场；
     * 反复发生（≥2 次）则大概率是 GPU/驱动问题 → 写入 software-render 标记
     * （下次启动走软件渲染），并提供「立即重启」。不处理的话 Chromium 会弹
     * 英文的 "Pages aren't responding" 系统框，用户只能干等或杀进程。 */
    let unresponsiveCount = 0;
    let lastUnresponsiveAt = 0;
    let recoveringUnresponsive = false;
    win.webContents.on('unresponsive', () => {
        if (recoveringUnresponsive) return;
        // 距上次太久的不累计 —— 否则相隔几天/几周的两回卡死也会凑满 2 次误降级
        const now = Date.now();
        if (now - lastUnresponsiveAt > 30 * 60 * 1000) unresponsiveCount = 0;
        lastUnresponsiveAt = now;
        recoveringUnresponsive = true;
        blog(`渲染进程无响应（第 ${unresponsiveCount} 次）→ 自动强崩并重载恢复`);
        try {
            win.webContents.forcefullyCrashRenderer();
        } catch (e) {
            try { win.webContents.reload(); } catch (e2) { /* 忽略 */ }
        }
        if (unresponsiveCount >= 2 && !fs.existsSync(GPU_FLAG)) {
            try {
                fs.writeFileSync(GPU_FLAG,
                    `渲染进程反复无响应 ${unresponsiveCount} 次（${new Date().toISOString()}）。\n` +
                    '已自动切换为软件渲染。删除本文件即可恢复硬件加速。\n');
                blog('反复无响应 → 写入 software-render 标记，下次启动走软件渲染');
            } catch (e2) { /* 忽略 */ }
            dialog.showMessageBox(win, {
                type: 'warning',
                title: '界面无响应已自动恢复',
                message: '界面刚发生了卡死，已自动恢复正常。',
                detail: '这已是本次运行第 ' + unresponsiveCount + ' 次。多为显卡驱动/硬件加速兼容问题，' +
                    '已自动切换为软件渲染（下次启动生效）。\n\n建议立即重启应用让降级生效。',
                buttons: ['立即重启', '下次再说'],
                defaultId: 0,
                cancelId: 1,
            }).then(({ response }) => {
                if (response !== 0) return;
                blog('用户选择立即重启（无响应降级）');
                killServer();
                app.releaseSingleInstanceLock();
                app.relaunch({ args: process.argv.slice(1) });
                app.exit(0);
            }).catch(() => {});
        }
    });
    win.webContents.on('responsive', () => {
        if (recoveringUnresponsive) {
            recoveringUnresponsive = false;
            blog('渲染进程已恢复响应');
        }
    });
    win.webContents.on('render-process-gone', (e, d) => {
        blog('渲染进程退出 ' + JSON.stringify(d));
        if (recoveringUnresponsive && win && !win.isDestroyed()) {
            // 崩溃型恢复走不到 responsive 事件（进程都没了），必须在这里复位守卫，
            // 否则标志卡死在 true，下一次真卡死会被开头那句 return 静默吞掉
            recoveringUnresponsive = false;
            try { win.webContents.reload(); } catch (e2) { /* 忽略 */ }
        }
    });

    // 应用内的 URL 一律在窗口里跑；外部链接丢给系统浏览器
    win.webContents.setWindowOpenHandler(({ url }) => {
        /* v6.9.5：独立播放器窗口 —— 真 BrowserWindow，可拖到应用外/其他屏幕，置顶。
           必须放在 BASE 通用放行之前，否则会拿到默认窗口参数。 */
        if (url.startsWith(BASE + '/player-window.html')) {
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {
                    width: 760,
                    height: 470,
                    minWidth: 360,
                    minHeight: 220,
                    frame: false,
                    resizable: true,
                    alwaysOnTop: true,
                    autoHideMenuBar: true,
                    backgroundColor: '#08080a',
                    webPreferences: {
                        contextIsolation: true,
                        nodeIntegration: false,
                        spellcheck: false,
                    },
                },
            };
        }
        if (url.startsWith(BASE)) return { action: 'allow' };
        if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
        if (url.startsWith(BASE)) return;
        e.preventDefault();
        // 含 PotPlayer 这类自定义协议（lmlplayer://），交给系统处理
        shell.openExternal(url).catch(() => {});
    });

    win.on('minimize', () => {
        try {
            if (win && !win.isDestroyed()) {
                win.webContents.session.clearCache().catch(() => {});
            }
        } catch (e) {}
    });
    win.on('show', refreshTrayMenu);
    win.on('hide', () => { refreshTrayMenu(); releaseDisplayAwake('窗口隐藏'); });
    /* 视频/音频真正开始播放才阻止息屏；暂停、结束、切走页面都释放 */
    win.webContents.on('media-started-playing', () => holdDisplayAwake('媒体播放'));
    win.webContents.on('media-paused', () => releaseDisplayAwake('媒体暂停'));
    win.on('close', (e) => {
        // 托盘模式：点窗口 X 隐藏到托盘，不真正退出；真正退出走「托盘→退出」或 app.quit()
        if (!quitting && tray) {
            e.preventDefault();
            if (win && !win.isDestroyed()) win.hide();
            maybeShowTrayHint();
            return;
        }
        // 无托盘或明确退出：保存状态后正常关闭
        if (_saveWinTimer) { clearTimeout(_saveWinTimer); _saveWinTimer = null; }
        saveWinState();
    });
    win.on('closed', () => { releaseDisplayAwake('窗口关闭'); win = null; refreshTrayMenu(); });
    // 首页是应用自己的入口枢纽（影片 / 动漫 / 漫画 / 小说四合一）
    win.loadURL(BASE + '/');

    /* round90：软件渲染降级要「用户可见 + 前端可感知」。
     * 背景：GPU 崩溃自动降级后下次启动走软渲染，界面悄悄变卡（全屏毛玻璃
     * 每帧全屏软光栅），用户只会觉得「应用坏了」却没有任何提示。
     * 这里给每个页面注入 data-software-render 标记：
     *   · perf-round89.css 据此一键全灭 backdrop-filter（软渲染下 blur = 灾难）
     *   · 顺便用前端 notify 弹一条一次性提示，告诉用户发生了什么、怎么恢复 */
    if (process.env.CV_SOFTWARE_RENDER === '1' || fs.existsSync(GPU_FLAG)) {
        win.webContents.on('dom-ready', () => {
            try {
                win.webContents.executeJavaScript(
                    '(function(){try{document.documentElement.dataset.softwareRender="1";' +
                    'if(!sessionStorage.__cvSwRenderTip){sessionStorage.__cvSwRenderTip="1";' +
                    'if(window.showNotification)window.showNotification("运行提示","当前为软件渲染模式（此前 GPU 进程异常崩溃，已自动降级保护），界面动效已精简；若反复出现请检查显卡驱动。",8000,"info");}}catch(e){}})();'
                );
            } catch (e) { /* 忽略：页面可能还没准备好 */ }
        });
    }
}

function buildMenu(getAuth) {
    const open = (p) => shell.openPath(p).catch(() => {});
    return Menu.buildFromTemplate([
        {
            label: '文件',
            submenu: [
                {
                    label: '显示 / 隐藏主窗口',
                    ...(activeShortcut ? { accelerator: activeShortcut, registerAccelerator: false } : {}),
                    click: () => toggleMainWindow(),
                },
                { type: 'separator' },
                { label: '打开数据文件夹', click: () => open(DATA_ROOT) },
                { label: '打开配置 config.json', click: () => open(CONFIG_FILE) },
                { label: '查看后端日志', click: () => open(SERVER_LOG) },
                ...(autoLaunchSupported() ? [{
                    label: '开机自动启动（最小化到托盘）',
                    type: 'checkbox',
                    checked: isAutoLaunchEnabled(),
                    click: (item) => { setAutoLaunch(item.checked); },
                }] : []),
                { type: 'separator' },
                {
                    label: '重启后端服务',
                    click: () => { restartBackend(); },
                },
                { type: 'separator' },
                {
                    label: '退出',
                    accelerator: 'CommandOrControl+Q',
                    click: () => { quitting = true; app.quit(); },
                },
            ],
        },
        {
            label: '视图',
            submenu: [
                { role: 'reload', label: '刷新界面' },
                { role: 'forceReload', label: '强制刷新' },
                { type: 'separator' },
                { role: 'resetZoom', label: '实际大小' },
                { role: 'zoomIn', label: '放大' },
                { role: 'zoomOut', label: '缩小' },
                { type: 'separator' },
                { role: 'togglefullscreen', label: '全屏' },
                { role: 'toggleDevTools', label: '开发者工具' },
            ],
        },
        {
            label: '帮助',
            submenu: [
                {
                    label: '访问密码状态',
                    click: () => {
                        const a = getAuth() || {};
                        /* 与 utils/auth.js#isAuthEnabled() 保持一致的判定：
                         * 有 enabled 布尔就以它为准，老配置没有该字段则退化成「有密码即启用」 */
                        const on = typeof a.enabled === 'boolean' ? (a.enabled && !!a.password) : !!a.password;
                        dialog.showMessageBox(win, {
                            type: 'info',
                            title: '访问密码',
                            message: on ? '已开启：进入影库需要输入密码' : '未开启：进入影库不需要密码',
                            detail: on
                                ? `当前密码：${a.password}\n\n可到「设置 → 🔒 安全与通知」修改或关闭。\n密码存在：\n${CONFIG_FILE}`
                                : '想加密码的话，到「设置 → 🔒 安全与通知」打开开关即可。\n配置存在：\n' + CONFIG_FILE,
                        });
                    },
                },
                {
                    label: '关于',
                    click: () => dialog.showMessageBox(win, {
                        type: 'info',
                        title: '关于 Cinema Vault',
                        message: 'Cinema Vault · 本地媒体库',
                        detail: `版本 ${app.getVersion()}\n数据目录：${DATA_ROOT}\n运行目录：${RUNTIME}`,
                    }),
                },
            ],
        },
    ]);
}

/* ---------------------------------------------------------------- 启动 */
if (!app.requestSingleInstanceLock()) {
    blog('!!! 单实例锁被其它实例占用 → 本实例退出');
    app.quit();
} else {
    app.setAppUserModelId('cn.cinemavault.desktop');
    app.on('second-instance', () => {
        showMainWindow();
    });
    // macOS：点 Dock 图标恢复主窗口
    app.on('activate', () => {
        if (mainWinCreated) showMainWindow();
    });

    app.whenReady().then(async () => {
        const t0 = Date.now();
        try {
            blog('whenReady 触发');
            let syncRes = null;
            try {
                syncRes = ensureRuntime();
            } catch (e) {
                /* 兜底到这一层说明连 runtime 都不完整（比如首次启动时磁盘不可写）。
                   这时没有「用旧 runtime 继续」这条路，只能如实报错。 */
                blog('!!! ensureRuntime 失败: ' + (e && (e.stack || e.message || e)));
                dialog.showErrorBox('启动失败',
                    '无法准备运行目录：' + String(e.message || e) +
                    '\n\n数据目录：' + DATA_ROOT +
                    '\n请确认该目录可写、磁盘空间充足。');
                app.quit();
                return;
            }
            blog('ensureRuntime 完成 ' + JSON.stringify(syncRes));
            /* v6.9.16：缓存迁移改成**启动后再跑**，绝不阻塞开机。
               老用户的缓存可能有好几个 GB（实测 3.8 GB），同步搬会让升级后
               第一次启动白屏几分钟。这里延后 4 秒、用异步 IO 搬，
               期间后端已经按 CV_CACHE_ROOT 往新位置写，互不冲突。 */
            setTimeout(() => {
                Promise.resolve()
                    .then(() => migrateRuntimeCacheAsync())
                    .catch((e) => blog('缓存迁移失败（不影响使用）: ' + (e && e.message)));
            }, 4000);
            /* 同步不完整（有文件被别的实例占着）不阻断启动 ——
               runtime 里已有可用代码先用着，下次启动会自动补齐。
               只在「运行目录压根不可用」时才刚在上面的 catch 里退出了。 */
            if (syncRes && syncRes.failed) {
                blog('代码同步未完成，以现有运行目录继续启动');
            }
            const picked = await findFreePort(Number(process.env.CV_PORT) || 3517);
            if (!picked || !picked.port) {
                blog('!!! 找不到空闲端口');
                dialog.showErrorBox('启动失败', '找不到可用端口（3517-3557 都被占用）。');
                app.quit();
                return;
            }
            BASE = `http://127.0.0.1:${picked.port}`;
            const { cfg, firstRun } = ensureConfig(picked.port);
            blog(`端口=${picked.port} firstRun=${firstRun} adopt=${picked.adopt}`);
            log(`运行目录 ${RUNTIME}`);
            log(`服务地址 ${BASE}`);

            /* round39：启动动画窗口最先建 —— 双击 exe 立刻开播，
             * 后端预热（ensureRuntime 已完成，waitServer 的几秒）被动画盖住 */
            createSplashWindow();

            if (picked.adopt) {
                blog('收编已有后端 → 跳过派生（startServer 不执行）');
            } else {
                startServer();
                blog('startServer 返回，进入 waitServer');
            }
            /* v6.9.26：登录桥 —— 必须在后端起来之后就能用（挂在这里，与端口无关） */
            startLoginBridge();
            try {
                await waitServer();
                blog('waitServer 正常返回');
            } catch (e) {
                blog('waitServer 失败: ' + (e && (e.stack || e.message || e)));
                blog('后端日志尾部: ' + readTail(SERVER_LOG, 2000));
                const r = dialog.showMessageBoxSync({
                    type: 'error',
                    title: '后端启动失败',
                    message: String(e.message || e),
                    detail: `日志：${SERVER_LOG}\n\n常见原因：端口被占用、杀毒软件拦截、运行目录不可写。`,
                    buttons: ['打开日志', '退出'],
                    defaultId: 0,
                });
                if (r === 0) shell.openPath(SERVER_LOG).catch(() => {});
                killServer();
                app.quit();
                return;
            }
            blog(`后端就绪，用时 ${Date.now() - t0}ms`);
            log(`后端就绪，用时 ${Date.now() - t0}ms`);
            serverRestarts = 0;   /* round143：起来了就清零，避免历史崩溃次数吃掉自愈额度 */

            createWindow();
            createTray();
            if (START_HIDDEN && !tray) {
                /* 托盘创建失败时不能把窗口永远藏着，否则用户找不到入口 */
                blog('--hidden 启动但托盘不可用 → 改为正常显示窗口');
                if (win && !win.isDestroyed()) win.show();
            }
            registerGlobalShortcuts();
            // 注册后再建菜单：菜单里显示的快捷键与真正生效的保持一致
            Menu.setApplicationMenu(buildMenu(() => (readJson(CONFIG_FILE) || {}).auth || {}));
            blog('窗口已创建');

            /* M3：启动期后端已就绪、窗口已建 → 现在可以安全检查待切换 patch 了。
             * 之后每 15s 轮询一次（后端经 /api/update/incremental 写 pending 信号）。 */
            startSwitchPolling();

            /* 代码同步不完整 → 弹个**非阻塞**提示（不卡启动动画，也不阻断使用）。
               round80：以前这种情况是直接崩掉，用户只看到一串 EBUSY 堆栈。 */
            if (!START_HIDDEN && syncRes && (syncRes.locked && syncRes.locked.length || syncRes.failed)) {
                setTimeout(() => {
                    dialog.showMessageBox(win, {
                        type: 'warning',
                        title: '代码更新未完全生效',
                        message: syncRes.failed
                            ? '本次未能同步最新代码，已用上一次的可运行版本启动。'
                            : `有 ${syncRes.locked.length} 个文件正被占用，本次未更新。`,
                        detail:
                            '原因：另一个 Cinema Vault 实例（或残留的后台进程）还在运行，' +
                            'Windows 锁住了其中的原生模块文件。\n\n' +
                            '影响：不影响已保存的数据与已显示的界面，只是本次改动没生效。\n\n' +
                            '处理：完全退出所有 Cinema Vault（含任务栏托盘与后台残留）后重新启动，' +
                            '会自动补齐。\n\n' +
                            `被占用文件示例：\n${(syncRes.locked || []).slice(0, 4).join('\n') || syncRes.error || ''}`,
                        buttons: ['知道了'],
                    });
                }, 1200);
            }

            if (firstRun && !START_HIDDEN) {
                dialog.showMessageBox(win, {
                    type: 'info',
                    title: '欢迎使用 Cinema Vault',
                    message: '首次启动已完成初始化',
                    detail:
                        '默认不设密码，直接就能用。建议先做两件事：\n\n' +
                        '1. 「设置 → 📂 扫描路径」添加你的影片 / 动漫 / 漫画 / 小说文件夹，' +
                        '然后点右上角「开始扫描」。\n\n' +
                        '2. 如果你会用手机通过局域网访问，' +
                        '建议到「设置 → 🔒 安全与通知」打开访问密码。\n\n' +
                        `数据目录：${DATA_ROOT}`,
                    buttons: ['开始使用'],
                });
            }
        } catch (e) {
            // 兜底：任何没被上面分支接住的异常都落盘，不然就成了「双击没反应」
            blog('!!! whenReady 里未处理的异常: ' + (e && (e.stack || e.message || e)));
            dialog.showErrorBox('启动失败', String((e && (e.stack || e.message)) || e));
            app.quit();
        }
    });

    /* round55：启动动画期间主窗口尚未创建（createWindow 在 waitServer 之后），
     * 此时按任意键/点击跳过动画会关掉**唯一**的窗口 → 触发 window-all-closed
     * → 旧逻辑直接 quit，表现为「点任意键整个软件退出」。
     * 守卫：主窗口未创建阶段不退出，等 whenReady 流程继续建窗；
     * 90 秒看门狗兜底（后端起不来时 waitServer 自会报错弹窗，这里防僵尸进程）。 */
    app.on('window-all-closed', () => {
        if (!mainWinCreated) {
            blog('启动阶段窗口全关（动画被跳过、主窗口未创建）→ 不退出，等主窗口创建');
            if (!splashWatchdog) {
                splashWatchdog = setTimeout(() => {
                    if (!mainWinCreated) {
                        blog('看门狗：主窗口 90 秒未创建 → 退出');
                        app.quit();
                    }
                }, 90000);
                if (splashWatchdog.unref) splashWatchdog.unref();
            }
            return;
        }
        // 托盘驻留：窗口关完不退出，除非用户明确退出
        if (tray && !quitting) {
            blog('事件 window-all-closed → 托盘驻留，不退出');
            return;
        }
        blog('事件 window-all-closed → quit');
        app.quit();
    });
    app.on('before-quit', () => {
        quitting = true;
        unregisterGlobalShortcuts();
        destroyTray();
        if (switchTimer) { clearInterval(switchTimer); switchTimer = null; }   // M3：停止增量切换轮询
        blog('事件 before-quit');
        killServer();
    });
    app.on('will-quit', () => { blog('事件 will-quit'); killServer(); });
    app.on('quit', (e, code) => blog('事件 quit code=' + code));
    let gpuCrashes = 0;
    let degrading = false;
    app.on('child-process-gone', (e, d) => {
        blog('事件 child-process-gone ' + JSON.stringify(d));
        if (!d || d.reason !== 'crashed' || degrading) return;
        gpuCrashes += 1;

        /* 第一次崩就立刻降级 —— 不能等「崩够 3 次再说」：实测主进程会在约 150ms
         * 内被连环崩溃拖死，根本没有第二次机会。 */
        if (!SANDBOX_OFF) {
            degrading = true;
            try {
                fs.writeFileSync(SANDBOX_FLAG,
                    `Chromium 沙箱在本机不可用（${d.type} 进程崩溃 exitCode=${d.exitCode}，${new Date().toISOString()}）。\n` +
                    '已自动改用 --no-sandbox 启动。删除本文件可恢复沙箱。\n');
                blog('检测到子进程崩溃 → 写入 no-sandbox 标记并自动重启');
                killServer();
                app.releaseSingleInstanceLock();   // 先放锁，否则新实例会以为自己重复启动而退出
                app.relaunch({
                    args: process.argv.slice(1).filter((a) => a !== '--no-sandbox').concat(['--no-sandbox']),
                });
                app.exit(0);
            } catch (e2) {
                blog('自动重启失败（再双击一次即可）: ' + e2.message);
            }
            return;
        }

        // 已经带 --no-sandbox 还在崩 → 再退一级，关掉硬件加速
        if (gpuCrashes >= 3 && !fs.existsSync(GPU_FLAG)) {
            try {
                fs.writeFileSync(GPU_FLAG,
                    `GPU 进程连续崩溃 ${gpuCrashes} 次（${new Date().toISOString()}）。\n` +
                    '已自动切换为软件渲染。删除本文件即可恢复硬件加速。\n');
                blog('GPU 连续崩溃 → 写入 software-render 标记，下次启动走软件渲染');
            } catch (e2) { /* 忽略 */ }
        }
    });
    app.on('render-process-gone', (e, wc, d) => blog('事件 render-process-gone ' + JSON.stringify(d)));
    process.on('exit', (code) => { blog('process exit code=' + code); killServer(); });
    process.on('SIGINT', () => blog('信号 SIGINT'));
    process.on('SIGTERM', () => blog('信号 SIGTERM'));
}

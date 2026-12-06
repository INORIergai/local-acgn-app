/**
 * utils/accounts.js —— 统一账号 / 登录态中心（v6.9.26）
 * ==================================================================
 * 为什么要有这个文件
 * ------------------------------------------------------------------
 * 应用里需要登录态的源，过去是各写一套：
 *   · B 站        → 设置页粘 SESSDATA（能用，但要用户自己开 F12 翻 Cookie）
 *   · ESJ / 文库  → utils/media-sources/verify.js 开 Playwright 窗口（**发行版里是坏的**：
 *                   payload 只带了 playwright 的 JS 包，没带 Chromium 本体，
 *                   安装版点「验证」直接 Executable doesn't exist）
 *   · Kmoe / 夸克 → 手填整段 Cookie
 *
 * 现在统一成一条链路：
 *   前端点「登录」 → POST /api/accounts/:id/login
 *     → 本模块生成 req-<id>.json（放 CV_LOGIN_BRIDGE_DIR）
 *     → 主进程轮询到 → 开 Electron 窗口（自带 Chromium，不需要额外下载）
 *     → 用户正常登录 → 主进程抓 cookie 写 res-<id>.json
 *     → 本模块读回、落盘（host-*.json 或 config.json）、当场 probe 验证
 *
 * 为什么要靠主进程的文件桥而不是自己开浏览器：
 *   server.js 是 spawn 出来的子进程（stdio 里没有 ipc 通道），本进程里没有
 *   Electron 的 BrowserWindow。文件桥与项目既有的 pending-switch.json 是同一套模式。
 *
 * 开发树直跑（没有主进程）时：桥目录里没有新鲜心跳 → 6 秒内直接返回
 * 「当前是开发模式，请手动填写」，不会让用户干等 3 分钟。
 * ================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const engine = require('./media-sources/engine');
const config = require('./config');

/** 主进程注入的桥目录（打包/EXE 场景才有） */
const BRIDGE_DIR = String(process.env.CV_LOGIN_BRIDGE_DIR || '').trim();
/** 桥心跳新鲜度：主进程每 ~6.4s 写一次，20s 没更新就算桥不在 */
const ALIVE_MAX_AGE_MS = 20000;
/** 等用户完成登录的上限（与旧 /reading/login 的 180s 一致，别超过 Node 的 requestTimeout） */
const BRIDGE_TIMEOUT_MS = 180000;
/** probe 结果缓存（避免设置页每次刷新都打一遍外网） */
const PROBE_TTL_MS = 5 * 60 * 1000;

/* ------------------------------------------------------------------
   源注册表
   ------------------------------------------------------------------
   store:
     'host'   → cookie 存到 engine 的 host-<域名>.json（播放/阅读代理会自动带上）
     'config' → cookie 拼成请求头字符串存进 config.json 的 configPath（老爬虫读的是这个）
   cookieKeys:
     抓到这些名字中的任意一个就算「登录成功」（空数组 = 有目标域 cookie 就算）
   probe:
     登录后真正去看「这个账号在站内是否有效」的方式，见下面的 probeXxx()
   ------------------------------------------------------------------ */
const SOURCES = [
    {
        id: 'bilibili',
        name: '哔哩哔哩',
        group: 'anime',
        host: 'bilibili.com',
        loginUrl: 'https://www.bilibili.com/',
        cookieKeys: ['SESSDATA'],
        store: 'host',
        manual: true,          // 仍保用手填 SESSDATA 作为兜底
        note: '登录后番剧 1080P+、用户上传 1080P/4K；会员番需要大会员账号',
        probe: 'bilibili',
    },
    {
        id: 'esjzone',
        name: 'ESJ Zone',
        group: 'reading',
        host: 'www.esjzone.cc',
        loginUrl: 'https://www.esjzone.cc/my/login',
        cookieKeys: [],
        store: 'host',
        manual: false,
        note: '成人向轻小说站；登录后才能搜索与阅读全文',
        probe: 'esjzone',
    },
    {
        id: 'wenku8',
        name: '轻小说文库',
        group: 'reading',
        host: 'www.wenku8.cc',
        loginUrl: 'https://www.wenku8.cc/',
        cookieKeys: [],
        store: 'host',
        manual: false,
        /* 注意：文库**没有账号登录**，卡的是 Cloudflare 人机验证（cf_clearance）。
           所以这里的「登录」实际是「过验证」——窗口里等它自己转完即可。 */
        note: '需要过 Cloudflare 人机验证（不是账号登录）；窗口里等它自己转完',
        probe: 'wenku8',
    },
    {
        id: 'kmoe',
        name: 'Kmoe 漫画',
        group: 'reading',
        host: 'kzo.moe',
        /* 登录页是 /login.php（表单登录：邮箱 + 密码），不是主页。
           之前指到主页，用户点进去还得自己找入口。 */
        loginUrl: 'https://kzo.moe/login.php',
        cookieKeys: [],
        store: 'config',
        configPath: ['sources', 'kmoe', 'cookie'],
        manual: true,
        note: '漫画源；用邮箱+密码登录（站群共用一套账号）',
        probe: 'kmoe',
    },
    {
        id: 'quark',
        name: '夸克网盘',
        group: 'cloud',
        host: 'pan.quark.cn',
        loginUrl: 'https://pan.quark.cn/',
        cookieKeys: [],
        store: 'config',
        configPath: ['sources', 'quark', 'cookie'],
        manual: true,
        note: '登录后可直接浏览 / 播放自己网盘里的影片',
        probe: 'quark',
    },
];

const BY_ID = {};
for (const s of SOURCES) BY_ID[s.id] = s;

/* ------------------------------------------------------------------
   桥文件路径
   ------------------------------------------------------------------ */
/** 桥文件绝对路径：只接受单段安全文件名 + resolve/startsWith 边界校验 */
function bridgePath(name) {
    const base = String(name || '');
    if (!/^[A-Za-z0-9_.-]{1,120}$/.test(base)) return '';
    if (base === '.' || base === '..') return '';
    if (base.indexOf('..') >= 0) return '';
    const root = path.resolve(BRIDGE_DIR);
    const target = path.resolve(root, base);
    if (target === root) return '';
    if (!target.startsWith(root + path.sep)) return '';
    if (path.dirname(target) !== root) return '';   // 只允许一层
    return target;
}

/** 登录桥是否在线：主进程在跑且心跳新鲜 */
function bridgeAlive() {
    if (!BRIDGE_DIR) return false;
    const hb = bridgePath('alive.json');
    if (!hb) return false;
    try {
        const ts = Number(fs.readFileSync(hb, 'utf8')) || 0;
        return ts > 0 && Date.now() - ts < ALIVE_MAX_AGE_MS;
    } catch (e) {
        return false;
    }
}

/* ------------------------------------------------------------------
   Cookie 存取
   ------------------------------------------------------------------ */
/** 把主进程抓到的 Chromium cookie 规整成 engine 认的格式（expires 是秒） */
function normalizeCookies(raw) {
    if (!Array.isArray(raw)) return [];
    const now = Date.now() / 1000;
    const out = [];
    const seen = {};
    for (const c of raw) {
        if (!c || !c.name || !c.value) continue;
        const name = String(c.name);
        if (seen[name]) continue;
        seen[name] = true;
        const exp = Number(c.expirationDate || c.expires || 0);
        out.push({
            name,
            value: String(c.value),
            domain: String(c.domain || ''),
            path: String(c.path || '/'),
            secure: !!c.secure,
            httpOnly: !!c.httpOnly,
            // 0 表示会话 Cookie（进程内有效）；engine 的 hostCookieHeader 认这个约定
            expires: exp > now ? exp : 0,
        });
    }
    return out;
}

/** cookie 数组 → 请求头字符串（老爬虫读 config 里的整串） */
function cookiesToHeader(cookies) {
    return (cookies || [])
        .filter((c) => c && c.name && c.value)
        .map((c) => c.name + '=' + c.value)
        .join('; ');
}

/** 某个源的 cookie 是否已在本地 */
function readStored(src) {
    if (src.store === 'host') {
        return engine.hostCookieInfo(src.host);
    }
    // config：整串 cookie
    const raw = getConfigValue(src.configPath);
    if (!raw) return { has: false, count: 0, expiresAt: 0 };
    const count = String(raw).split(';').filter((x) => x.indexOf('=') > 0).length;
    return { has: count > 0, count, expiresAt: 0 };
}

function getConfigValue(p) {
    let cur = config;
    for (const k of p) {
        if (!cur || typeof cur !== 'object') return '';
        cur = cur[k];
    }
    return cur == null ? '' : String(cur);
}

/** 写 config.json（重新读盘再改，避免覆盖别的进程刚存的设置） */
function setConfigValue(p, value) {
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(config.configPath, 'utf8')); }
    catch (e) { cfg = JSON.parse(JSON.stringify(config)); }
    let cur = cfg;
    for (let i = 0; i < p.length - 1; i++) {
        const k = p[i];
        if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
        cur = cur[k];
    }
    cur[p[p.length - 1]] = value;
    fs.writeFileSync(config.configPath, JSON.stringify(cfg, null, 4), 'utf8');
    // 同步内存里的对象，让已加载的爬虫模块立刻看到新值
    let mem = config;
    for (let i = 0; i < p.length - 1; i++) {
        const k = p[i];
        if (!mem[k] || typeof mem[k] !== 'object') mem[k] = {};
        mem = mem[k];
    }
    mem[p[p.length - 1]] = value;
}

function validateCookieInput(raw) {
    const s = String(raw || '').trim();
    if (!s || s.length > 8000) return '';
    // 只允许 cookie 字符集，拒绝换行/控制字符（防请求头注入）
    if (!/^[A-Za-z0-9_\-.,;= ":%+/@!#$&'*()[\]{}|~^<>?`\\\u4e00-\u9fa5]*$/.test(s)) return '';
    return s;
}

/** 手动填 Cookie（B 站 SESSDATA / Kmoe / 夸克）—— 保留高级用户通道 */
function saveManualCookie(src, raw) {
    const s = validateCookieInput(raw);
    if (!s) throw new Error('Cookie 内容不合法（含特殊字符或为空）');
    if (src.store === 'host') {
        // 手填通常是整段 "k=v; k2=v2"
        const cookies = [];
        for (const part of s.split(';')) {
            const i = part.indexOf('=');
            if (i <= 0) continue;
            const name = part.slice(0, i).trim();
            const value = part.slice(i + 1).trim();
            if (!name || !value) continue;
            cookies.push({ name, value, domain: '.' + src.host, path: '/' });
        }
        if (!cookies.length) throw new Error('没解析出 k=v 形式的 Cookie');
        engine.saveHostCookies(src.host, cookies);
        return cookies;
    }
    setConfigValue(src.configPath, s);
    return s;
}

function clearStored(src) {
    if (src.store === 'host') {
        engine.clearHostCookies(src.host);
        return;
    }
    setConfigValue(src.configPath, '');
}

/* ------------------------------------------------------------------
   probe —— 登录后真的去站里看一眼
   ------------------------------------------------------------------ */
const probeCache = {};   // id -> { at, ok, user, detail, error }

async function fetchText(url, opts) {
    const o = Object.assign({ signal: AbortSignal.timeout(15000), redirect: 'follow' }, opts || {});
    const r = await fetch(url, o);
    const text = await r.text();
    return { status: r.status, url: r.url || url, text };
}

/** B 站：调 nav 拿 uname / 大会员状态（未登录 isLogin=false） */
async function probeBilibili() {
    const bili = require('./bilibili');
    const cookie = await bili.baseCookie();
    const r = await fetch('https://api.bilibili.com/x/web-interface/nav', {
        headers: {
            'User-Agent': bili.UA,
            'Referer': bili.REFERER,
            'Accept': 'application/json',
            'Cookie': cookie,
        },
        signal: AbortSignal.timeout(12000),
    });
    const j = await r.json();
    const d = (j && j.data) || {};
    if (!d.isLogin) {
        return { ok: false, user: '', detail: '', error: 'B 站判定未登录（SESSDATA 可能已过期）' };
    }
    const vip = Number(d.vipStatus) === 1 ? '大会员' : (Number(d.vipStatus) === 2 ? '年度大会员' : '普通用户');
    return { ok: true, user: String(d.uname || ''), detail: vip + ' · Lv' + (Number(d.level_info && d.level_info.current_level) || 0), error: '' };
}

/**
 * ESJ：访问 /my/，未登录会被重定向到 /my/login
 * ★ 国内实测 www.esjzone.cc 的 DNS 被污染（2001::5057:c72e / 199.59.149.204 是假地址），
 *   直连必然 ERR_CONNECTION_TIMED_OUT —— 用户只看到「黑的窗口」。
 *   这里直连失败自动走本机浏览器兜底；仍失败时给出「域名可能被污染，需要代理」的明确提示。
 */
async function probeEsjzone(opts) {
    const useBrowser = !!(opts && opts.viaBrowser);
    const ck = engine.hostCookieHeader('www.esjzone.cc');
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

    // ① 直连
    try {
        const r = await fetchText('https://www.esjzone.cc/my/', {
            headers: { 'User-Agent': ua, 'Cookie': ck, 'Accept': 'text/html' },
        });
        if (r && r.text && r.text.length > 500) {
            if (/\/my\/login/i.test(r.url)) {
                return { ok: false, user: '', detail: '', error: '未登录（被跳转到登录页）', via: 'direct' };
            }
            return { ok: true, user: '', detail: '已登录', error: '', via: 'direct' };
        }
    } catch (e) { /* 需要兜底 */ }

    // ② 本机浏览器兜底（只在用户明确要求时）
    if (useBrowser) {
        const b = await fetchViaUserBrowser('https://www.esjzone.cc/my/');
        if (b.ok) {
            const logged = !/\/my\/login/i.test(b.url || '') && !/\/my\/login/i.test(b.html || '');
            if (logged) return { ok: true, user: '', detail: '已登录', error: '', via: b.via };
            return { ok: false, user: '', detail: '', error: '未登录（浏览器里也停在登录页）', via: b.via };
        }
    }

    return {
        ok: false, user: '', detail: '',
        error: '连不上 www.esjzone.cc —— 该域名在国内常见 DNS 污染（返回假 IP），需要走代理才能打开',
        via: 'none',
    };
}

/**
 * 文库：不是账号登录，是 Cloudflare 人机验证（cf_clearance）。
 * 判据用「搜索结果能不能打开」——文档里明确记着：带 Cookie 才有结果，
 * 否则返回 Just a moment... 质询页。
 */
async function probeWenku8() {
    const ck = engine.hostCookieHeader('www.wenku8.cc');
    const r = await fetchText('https://www.wenku8.cc/modules/article/search.php?searchtype=articlename&searchkey=%E7%9A%84', {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Cookie': ck, 'Accept': 'text/html' },
    });
    if (/Just a moment|cf-browser-verification|challenge-platform|Attention Required/i.test(r.text)) {
        return { ok: false, user: '', detail: '', error: 'Cloudflare 验证还没过（在弹出的窗口里等它转完）' };
    }
    if (r.status >= 400) {
        return { ok: false, user: '', detail: '', error: '文库返回 HTTP ' + r.status };
    }
    return { ok: true, user: '', detail: '已通过人机验证', error: '' };
}

/**
 * 探测兜底：当请求直接超时/被拦（国内常见：DNS 污染、IP 封锁），
 * 用 utils/crawler/user-browser.js 复用用户本机浏览器（ego-lite / Chrome / Edge）的
 * 登录态与真实指纹再试一次。它优先 connectOverCDP 连已开的 9222 实例。
 *
 * ★ 只在「用户主动点验证」时调用（check(.., {viaBrowser:true})）：
 *   它可能 spawn 一个有头浏览器并在无 9222 实例时等用户过 CF 验证，
 *   放进自动巡检会让「检查登录状态」挂住几十秒甚至更久。
 *
 * @returns {Promise<{ok:boolean, html:string, via:string}>}
 *   ok=false 表示浏览器通道也不可用（用户没装浏览器 / 没开调试端口 / 也超时）
 */
async function fetchViaUserBrowser(url, opts) {
    let ub;
    try {
        ub = require('./crawler/user-browser');
    } catch (e) {
        return { ok: false, html: '', via: '', error: '浏览器模块不可用：' + e.message };
    }
    try {
        const ctx = await ub.getContext();
        if (!ctx) return { ok: false, html: '', via: '', error: '没有可用的真实浏览器（ego-lite / Chrome / Edge）' };
        const page = await ctx.newPage();
        try {
            // networkidle 太严（长连接页面永远不 idle），用 domcontentloaded + 小幅等待
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: (opts && opts.timeout) || 30000 });
            await page.waitForTimeout(1200);
            const html = await page.content();
            const title = await page.title();
            const href = page.url();
            return { ok: true, html: html, title: title, url: href, via: 'user-browser' };
        } finally {
            try { await page.close(); } catch (e) { /* 忽略 */ }
        }
    } catch (e) {
        return { ok: false, html: '', via: '', error: e.message };
    }
}

/**
 * Kmoe：登录后主页会出现「/u/<自己的ID>」个人主页链接 + 「主頁」入口。
 * ★ 判据必须和 utils/crawler/kmoe.js 的 checkLogin() 一致 ——
 *   之前这里写了「主页有 退出/logout」，实测三个词一个都不出现（连登录后也没有），
 *   导致「登录成功也永远显示未登录」。
 * ★ 直连失败（超时/被拦）时自动走用户浏览器兜底。
 */
async function probeKmoe(opts) {
    const useBrowser = !!(opts && opts.viaBrowser);
    const cfgRaw = getConfigValue(['sources', 'kmoe', 'cookie']);
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

    function judge(html) {
        const logged = html.includes('/u/') && html.includes('主頁');
        if (logged) return { ok: true, user: '', detail: '已登录', error: '' };
        return {
            ok: false, user: '', detail: '',
            error: (cfgRaw ? 'Cookie 已保存但站点仍按游客渲染' : '还没有登录') + '（主页没有 /u/ 个人链接）',
        };
    }

    // ① 先直连（快，且不启动浏览器）
    try {
        const r = await fetchText('https://kzo.moe/', {
            headers: {
                'User-Agent': ua,
                'Accept': 'text/html,application/xhtml+xml',
                'Cookie': cfgRaw,
                'Referer': 'https://kzo.moe/',
            },
        });
        if (r.text && r.text.length > 2000) {
            const v = judge(r.text);
            v.via = 'direct';
            return v;
        }
    } catch (e) { /* 需要兜底 */ }

    // ② 只有用户明确要求时才拉本机浏览器（可能 spawn 窗口 / 等 CF 验证）
    if (!useBrowser) {
        return { ok: false, user: '', detail: '', error: '连不上 kzo.moe（可点「用本机浏览器验证」重试）', via: 'none' };
    }
    const b = await fetchViaUserBrowser('https://kzo.moe/');
    if (b.ok) {
        const v = judge(b.html);
        v.via = b.via;
        if (!v.ok) v.error += ' · 已通过本机浏览器复核';
        return v;
    }
    return { ok: false, user: '', detail: '', error: '连不上 kzo.moe（直连失败，本机浏览器也不可用）', via: 'none' };
}

/** 夸克：调用户信息接口；未登录 code 非 0 */
async function probeQuark() {
    const cfgRaw = getConfigValue(['sources', 'quark', 'cookie']);
    const r = await fetch('https://drive-pc.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc&uc_param_str=', {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
            'Cookie': cfgRaw,
            'Accept': 'application/json',
        },
        signal: AbortSignal.timeout(12000),
    });
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    const code = j ? Number(j.code) : -1;
    if (code === 0) return { ok: true, user: '', detail: '已登录', error: '' };
    return { ok: false, user: '', detail: '', error: '夸克接口未通过（code=' + code + '），Cookie 可能已失效' };
}

const PROBES = {
    bilibili: probeBilibili,
    esjzone: probeEsjzone,
    wenku8: probeWenku8,
    kmoe: probeKmoe,
    quark: probeQuark,
};

/**
 * 查询一个源的登录态。
 * @param {string} id
 * @param {object} [opts] { force:true 跳过缓存 }
 */
async function check(id, opts) {
    const src = BY_ID[id];
    if (!src) throw new Error('未知账号：' + id);
    const force = !!(opts && opts.force);
    const cached = probeCache[id];
    if (!force && cached && Date.now() - cached.at < PROBE_TTL_MS) return cached;

    const stored = readStored(src);
    let result = {
        at: Date.now(),
        ok: false,
        user: '',
        detail: '',
        error: '',
        count: stored.count,
        expiresAt: stored.expiresAt,
    };
    if (!stored.has) {
        result.error = '还没有登录';
        probeCache[id] = result;
        return result;
    }
    try {
        const fn = PROBES[src.probe];
        /* 把 viaBrowser 透传给 probe：只有用户在界面上点「用本机浏览器验证」时才 true，
           避免自动巡检拉起浏览器窗口。 */
        const probeOpts = { viaBrowser: !!(opts && opts.viaBrowser) };
        const r = fn ? await fn(probeOpts) : { ok: true, user: '', detail: '已保存', error: '' };
        result = Object.assign(result, r, { at: Date.now() });
    } catch (e) {
        result.error = '验证失败：' + e.message;
    }
    probeCache[id] = result;
    return result;
}

/* ------------------------------------------------------------------
   登录流程（文件桥）
   ------------------------------------------------------------------ */
let loginBusy = false;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 读并删除一个桥文件（拿到就删，避免重复处理） */
function takeBridgeResult(id) {
    const p = bridgePath('res-' + id + '.json');
    if (!p) return null;
    try {
        const raw = fs.readFileSync(p, 'utf8');
        fs.unlinkSync(p);
        return JSON.parse(raw);
    } catch (e) {
        return null;
    }
}

/**
 * 打开登录窗，等主进程把 cookie 抓回来。
 * @returns {Promise<{ok:boolean, cookies:Array, error:string}>}
 */
async function startLogin(id) {
    const src = BY_ID[id];
    if (!src) throw new Error('未知账号：' + id);
    if (!bridgeAlive()) {
        const err = new Error(BRIDGE_DIR
            ? '登录桥未就绪：请重启 CinemaVault 后再试（开发树直跑 server.js 时没有主进程，请手动填写 Cookie）'
            : '当前是开发模式，没有桌面窗口可用；请手动填写 Cookie');
        err.code = 'NO_BRIDGE';
        throw err;
    }
    if (loginBusy) {
        const err = new Error('另一个登录窗口还开着，请先完成或关闭它');
        err.code = 'BUSY';
        throw err;
    }
    loginBusy = true;
    const id2 = crypto.randomUUID();
    const reqName = 'req-' + id2 + '.json';
    const reqFile = bridgePath(reqName);
    if (!reqFile) { loginBusy = false; throw new Error('请求 id 非法'); }
    const reqBody = {
        id: id2,
        host: src.host,
        label: src.name,
        loginUrl: src.loginUrl,
        cookieKeys: src.cookieKeys,
    };
    try {
        fs.mkdirSync(BRIDGE_DIR, { recursive: true });
        fs.writeFileSync(reqFile, JSON.stringify(reqBody), 'utf8');
    } catch (e) {
        loginBusy = false;
        throw new Error('写登录请求失败：' + e.message);
    }

    try {
        const deadline = Date.now() + BRIDGE_TIMEOUT_MS;
        while (Date.now() < deadline) {
            const r = takeBridgeResult(id2);
            if (r) {
                if (!r.ok) {
                    return { ok: false, cookies: [], error: r.error || '登录未完成' };
                }
                const cookies = normalizeCookies(r.cookies);
                if (!cookies.length) {
                    return { ok: false, cookies: [], error: '没抓到有效 Cookie' };
                }
                // 落盘
                if (src.store === 'host') {
                    engine.saveHostCookies(src.host, cookies);
                } else {
                    setConfigValue(src.configPath, cookiesToHeader(cookies));
                }
                // 当场验证：存了但没通过就回滚，避免「看着已登录其实没用」
                probeCache[id] = null;
                let st = null;
                try { st = await check(id, { force: true }); } catch (e) { st = null; }
                if (st && st.ok) {
                    return { ok: true, cookies, user: st.user, detail: st.detail, error: '' };
                }
                const why = (st && st.error) || '站点判定未登录';
                // 只回滚「刚写进去的」——不要清掉用户之前可能有效的登录态
                // （这里确实是要覆盖的，所以清掉；用户体验上「登录失败=没登录」比「留着旧的假状态」好）
                clearStored(src);
                probeCache[id] = { at: Date.now(), ok: false, user: '', detail: '', error: why, count: 0, expiresAt: 0 };
                return { ok: false, cookies: [], error: why };
            }
            await sleep(600);
        }
        return { ok: false, cookies: [], error: '等待超时（没有在窗口里完成登录）' };
    } finally {
        loginBusy = false;
    }
}

/* ------------------------------------------------------------------
   列表
   ------------------------------------------------------------------ */
/**
 * 全部源 + 当前状态。
 * @param {object} [opts] { probe:true 真的去站里验证（默认只读本地 cookie 状态） }
 */
async function list(opts) {
    const doProbe = !!(opts && opts.probe);
    const alive = bridgeAlive();
    const out = [];
    for (const src of SOURCES) {
        const stored = readStored(src);
        let status = {
            loggedIn: false,
            count: stored.count,
            expiresAt: stored.expiresAt,
            user: '',
            detail: '',
            error: stored.has ? '' : '还没有登录',
            checkedAt: 0,
        };
        if (doProbe && stored.has) {
            try {
                const r = await check(src.id);
                status = {
                    loggedIn: !!r.ok,
                    count: r.count,
                    expiresAt: r.expiresAt,
                    user: r.user || '',
                    detail: r.detail || '',
                    error: r.error || '',
                    checkedAt: r.at,
                };
            } catch (e) {
                status.error = e.message;
            }
        } else if (stored.has) {
            // 没 probe 时：本地有 cookie 就先标成「已保存（未验证）」。
            // detail 留空——前端会把 note（这个源是干什么的）作为副标题，比复述状态有用。
            status.loggedIn = true;
            status.checkedAt = 0;
        }
        out.push({
            id: src.id,
            name: src.name,
            group: src.group,
            host: src.host,
            loginUrl: src.loginUrl,
            store: src.store,
            manual: !!src.manual,
            note: src.note,
            status,
        });
    }
    return { bridgeAlive: alive, items: out };
}

module.exports = {
    SOURCES,
    bridgeAlive,
    list,
    check,
    startLogin,
    saveManualCookie,
    clearStored,
    readStored,
    getSource: (id) => BY_ID[id] || null,
    _probeCache: probeCache,
    // 以下带下划线的仅供验收脚本检查边界，业务代码不要直接用
    _bridgePath: bridgePath,
    _normalizeCookies: normalizeCookies,
    _cookiesToHeader: cookiesToHeader,
};

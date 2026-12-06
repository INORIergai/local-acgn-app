const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const JSZip = require('jszip');
const cheerio = require('cheerio');
const { HttpsProxyAgent } = require('https-proxy-agent');
const KmoeCrawler = require('../utils/crawler/kmoe');
const QuarkCrawler = require('../utils/crawler/quark');
const config = require('../utils/config');
const { getStarredCloudItems, starCloudItem, unstarCloudItem, touchCloudItem, getRecentCloudItems, isCloudItemStarred } = require('../utils/db');
const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));

const { configPath } = require('../utils/config');

// 用应用统一的配置路径（Docker 下是 CONFIG_FILE=config.docker.json）——
// 之前这里写死 config.json，导致夸克登录"成功"了 cookie 却没生效
const CONFIG_PATH = configPath;

// 读取 config.json（实时读取，避免 require 缓存导致拿到过期目录/登录态）
function readConfig() {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

// 写入 config.json（4 空格缩进）
function writeConfig(cfg) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 4), 'utf8');
}

// 夸克下载文件使用的通用请求头
// 关键：夸克 CDN（dl-pc-zb.pds.quark.cn / video-play-h-zb.drive.quark.cn）强制校验 Cookie，
// 少了 Cookie 直接 403（下载）或 412（播放列表）
const QUARK_DOWNLOAD_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.71 Safari/537.36 Core/1.94.225.400 QQBrowser/12.2.5544.400',
    'Referer': 'https://pan.quark.cn/',
    'Accept': '*/*'
};

// 实时拼出带 Cookie 的下载请求头（Cookie 会随扫码登录变化）
function quarkDownloadHeaders() {
    return { ...QUARK_DOWNLOAD_HEADERS, Cookie: getQuarkCrawler().cookie };
}

// 夸克相关请求的代理策略：默认直连（国内站），config.sources.quark.useProxy=true 才走代理
function quarkFetchOptions(extra = {}) {
    const opts = { redirect: 'follow', ...extra };
    if (config.sources?.quark?.useProxy && config.network?.proxyServer) {
        opts.agent = new HttpsProxyAgent(config.network.proxyServer);
    }
    return opts;
}

// node-fetch v3 的 body 是 Node 流，Readable.fromWeb() 只接受 web 流（原生 fetch）——两者都兼容
function pipeBody(resp, res) {
    if (!resp.body) return res.end();
    if (typeof resp.body.pipe === 'function') return resp.body.pipe(res);
    return Readable.fromWeb(resp.body).pipe(res);
}

/* ============================================================================
   ★ round26 续 #7：夸克「显示已登录、直链却被拒」的可诊断化
   ----------------------------------------------------------------------------
   真因（2026-09-25 在容器内实测定位，非猜测）：
     夸克直链是阿里 OSS 签名地址，URL 上带 callback 参数。CDN 收到请求后会
     回呼 drive-auth.quark.cn/outer/oss/checkplay，并把本次请求的
     cookie / referer / ip 转发过去校验。会话过期时回呼直接拒绝，返回：

       <Code>RequestDeniedByCallback</Code>
       <Message>Callback deny this request reason: require login [auth expired]</Message>

     对照实验（同一根直链、只改一个头）：
       带 Cookie  → require login [auth **expired**]
       不带 Cookie → require login [auth **not found**]

     致命之处：/file/sort、/file/info、/file/download 这些 API 用同一个过期 cookie
     仍然返回 200 —— 于是 checkLogin() 报「已登录」，用户点开 PDF 只看到
     「夸克 CDN 返回 HTTP 403」，完全想不到要去重新扫码登录。
     这里把 XML 判词翻译成人话，并记住该状态供前端提示。
   ============================================================================ */
let quarkAuthExpiredAt = 0;   // 最近一次确认「会话过期」的时间戳；0 = 未发现
let quarkAuthLastDetail = ''; // 原始判词，便于排查

// 读 CDN 的错误正文并翻译；读不出可辨识的判词则返回 null（交回原逻辑）
async function describeQuarkCdnDeny(resp) {
    try {
        const text = (await resp.text()).slice(0, 2000);
        const raw = text.replace(/\s+/g, ' ').trim().slice(0, 300);
        if (/RequestDeniedByCallback/i.test(text)) {
            quarkAuthExpiredAt = Date.now();
            quarkAuthLastDetail = raw;
            if (/auth\s*expired/i.test(text)) {
                return { msg: '夸克登录已过期，请在「夸克网盘」里重新扫码登录后再打开', raw };
            }
            if (/auth\s*not\s*found/i.test(text)) {
                return { msg: '夸克尚未登录（或 Cookie 缺失），请先扫码登录夸克网盘', raw };
            }
            return { msg: '夸克直链被拒绝（RequestDeniedByCallback），通常是登录状态失效，请重新扫码登录', raw };
        }
        if (resp.status === 403) {
            quarkAuthExpiredAt = Date.now();
            quarkAuthLastDetail = raw;
            return { msg: '夸克直链返回 403（多半是登录状态失效），请重新扫码登录后再试', raw };
        }
    } catch (_) { }
    return null;
}

// 直链/播放列表代理入口（浏览器的 <video>/<img> 发不出自定义头，只能由服务端代发）
const QUARK_STREAM_BASE = '/api/cloud/quark/stream';
const b64url = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

// 允许的漫画/小说扩展名
const MEDIA_EXTS = ['.epub', '.pdf'];
// 超大文件上限（epub 一般 <100MB，超过视为异常）
const MAX_EPUB_SIZE = 300 * 1024 * 1024;

// Kmoe 爬虫单例
let kmoeCrawler = null;

/**
 * 获取或创建 Kmoe 爬虫实例
 */
function getKmoeCrawler() {
  if (!kmoeCrawler) {
    const kmoeConfig = config.sources?.kmoe || {};
    kmoeCrawler = new KmoeCrawler({
      baseUrl: kmoeConfig.baseUrl || 'https://kox.moe',
      username: kmoeConfig.username || '',
      password: kmoeConfig.password || '',
      cookie: kmoeConfig.cookie || ''
    });
  }
  return kmoeCrawler;
}

// 夸克网盘爬虫单例
let quarkCrawler = null;

/**
 * 获取或创建夸克网盘爬虫实例
 */
function getQuarkCrawler() {
  if (!quarkCrawler) {
    const quarkConfig = config.sources?.quark || {};
    quarkCrawler = new QuarkCrawler({
      baseUrl: quarkConfig.baseUrl || 'https://drive-pc.quark.cn/1/clouddrive',
      webUrl: 'https://pan.quark.cn',
      cookie: quarkConfig.cookie || ''
    });
  }
  return quarkCrawler;
}

// 登录
router.post('/kmoe/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const crawler = getKmoeCrawler();
        const success = await crawler.login(username, password);

        if (!success) {
            return res.json({ code: -1, msg: '登录失败（账号或密码不对，或站点要求人机验证）' });
        }

        /* ★ v6.9.30 修：登录成功后必须把 cookie 落盘。
           原来只留在爬虫实例的内存里 —— 进程一重启就丢，
           表现就是「设置里登录过，进漫画库又说未登录」。 */
        const jar = crawler.request && crawler.request.cookies;
        if (jar && typeof jar === 'object') {
            const cookieStr = Object.entries(jar)
                .filter(([, v]) => v != null && v !== '')
                .map(([k, v]) => k + '=' + v)
                .join('; ');
            if (cookieStr) {
                try {
                    const fs = require('fs');
                    const configMod = require('../utils/config');
                    let cfg;
                    try { cfg = JSON.parse(fs.readFileSync(configMod.configPath, 'utf8')); } catch (e) { cfg = {}; }
                    cfg.sources = cfg.sources || {};
                    cfg.sources.kmoe = cfg.sources.kmoe || {};
                    cfg.sources.kmoe.cookie = cookieStr;
                    fs.writeFileSync(configMod.configPath, JSON.stringify(cfg, null, 4), 'utf8');
                    // 同步内存对象，让 utils/accounts.js 的 probe 立刻看到
                    configMod.sources = cfg.sources;
                    res.json({
                        code: 0,
                        msg: '登录成功，登录态已保存（' + cookieStr.split(';').length + ' 条 Cookie）',
                        data: { cookieCount: cookieStr.split(';').length },
                    });
                    return;
                } catch (e2) {
                    return res.json({
                        code: 0,
                        msg: '登录成功，但 Cookie 落盘失败（重启后需要重新登录）：' + e2.message,
                        data: { saved: false },
                    });
                }
            }
        }
        res.json({ code: 0, msg: '登录成功（但站点没返回 Cookie，重启后可能需要重新登录）', data: { saved: false } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 搜索漫画
router.get('/kmoe/search', async (req, res) => {
    try {
        const { keyword, page } = req.query;
        if (!keyword) return res.json({ code: -1, msg: '关键词不能为空' });
        
        const crawler = getKmoeCrawler();
        const results = await crawler.search(keyword, parseInt(page) || 1);
        
        res.json({ code: 0, data: results });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取漫画详情
router.get('/kmoe/detail', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url) return res.json({ code: -1, msg: 'URL不能为空' });
        
        const crawler = getKmoeCrawler();
        const detail = await crawler.getDetail(url);
        
        if (detail) {
            res.json({ code: 0, data: detail });
        } else {
            res.json({ code: -1, msg: '获取详情失败' });
        }
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取章节图片
router.get('/kmoe/chapter', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url) return res.json({ code: -1, msg: 'URL不能为空' });
        
        const crawler = getKmoeCrawler();
        const images = await crawler.getChapterImages(url);
        
        res.json({ code: 0, data: images });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取热门漫画
router.get('/kmoe/hot', async (req, res) => {
    try {
        const { page } = req.query;
        const crawler = getKmoeCrawler();
        const results = await crawler.getHot(parseInt(page) || 1);

        res.json({ code: 0, data: results });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// round101：KOOB.ONE 图片服务端代理 —— Electron <img> 会走系统代理，而 kmimg.moex.ink
// 按出口 IP 绑会话（走 clash 代理直接拒连，实测 000），服务端直连正常（实测 200）。
// 前端 <img> 一律改走本端点；host 白名单防滥用。
const KMOE_IMG_HOSTS = /(\.|^)(moex\.ink|kzo\.moe|kxx\.moe|kzz\.moe|koz\.moe|koobone\.com|kmoe\.com)$/i;
router.get('/kmoe/cover', async (req, res) => {
    try {
        const u = String(req.query.u || '');
        let host;
        try { host = new URL(u).hostname; } catch (e) { host = ''; }
        if (!KMOE_IMG_HOSTS.test(host)) return res.status(400).json({ code: -1, msg: '非 KOOB.ONE 图片域' });
        const resp = await fetch(u, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CinemaVault/1.0', Referer: 'https://kzo.moe/' },
        });
        if (!resp.ok) return res.status(resp.status).json({ code: -1, msg: '图片拉取失败 HTTP ' + resp.status });
        const ct = resp.headers.get('content-type') || 'image/jpeg';
        const buf = Buffer.from(await resp.arrayBuffer());
        res.setHeader('Content-Type', ct.startsWith('image/') ? ct : 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
    } catch (e) {
        res.status(502).json({ code: -1, msg: e.message });
    }
});

// 获取最新更新
router.get('/kmoe/latest', async (req, res) => {
    try {
        const { page } = req.query;
        const crawler = getKmoeCrawler();
        const results = await crawler.getLatest(parseInt(page) || 1);
        
        res.json({ code: 0, data: results });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取分类列表
router.get('/kmoe/categories', async (req, res) => {
    try {
        const crawler = getKmoeCrawler();
        const categories = await crawler.getCategories();
        
        res.json({ code: 0, data: categories });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 下载漫画
// round102：原实现调 crawler.downloadComic()，而那个方法**根本不存在**（一直是
// 「crawler.downloadComic is not a function」）。koob.one 站内的下载按钮带
// captcha_show()，程序化拿不到；但 KOOB.ONE 书库里每卷有签名直链（实测可下）⇒
// 改成「从书库拿签名直链」，拿不到就明说怎么导入，不再抛 JS 错误。
router.get('/kmoe/download', async (req, res) => {
    try {
        const { url, vid } = req.query;
        if (!url) return res.json({ code: -1, msg: 'URL不能为空' });

        const crawler = getKmoeCrawler();
        const lookup = await kooboneLookup(crawler, String(url), String(vid || ''));
        if (lookup.error === 'not-in-library') {
            return res.json({
                code: 2, needImport: true,
                msg: '《' + (lookup.title || '这本书') + '》还没有进你的 KOOB.ONE 书库（现有 ' + lookup.library + ' 卷）。请在 koob.one 书页点「推送 Kindle / KOOBONE」导入后即可下载/在线阅读。',
            });
        }
        if (!lookup.volume) return res.json({ code: -1, msg: '找不到可下载的卷' });
        res.json({
            code: 0,
            data: {
                url: lookup.volume.file_url,
                name: lookup.volume.vol_name,
                volumes: lookup.volumes.map(v => ({ name: v.vol_name, url: v.file_url })),
            },
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ==================================================================
// round102：KOOB.ONE 在线阅读（用户报「koob.one 无法在线阅读，点击报功能开发中」）
//
// 事实（全部实测，别凭想象改）：
//   · koob.one（kzo.moe 站群）本身**没有**分页在线阅读，只有「下載 epub / 推送到
//     Kindle·KOOBONE」两个出口，且下载按钮带 captcha_show() —— 程序化下载拿不到。
//   · 真正能在线阅读的是官方站 **koobone.com**（书页上那个「KOOBONE 在線漫畫閱讀器」
//     链接 = /authlogin_do.php?j=1&s=112）。kzo 登录态可一次性换票过去（零密码）。
//   · koobone 书库里每卷带 `file_url` = dlN.koobone.com 的**签名 EPUB 直链**，
//     支持 Range（206），不需要 cookie ⇒ 可以在应用内自己的 EPUB 阅读器里渲染。
//   · 书库卷的 `vol_seriesid = "KMOE:<kzo 书页 URL key>"` ⇒ 能反查某本漫画的卷。
// 所以这里做的是：按 kzo 书页找到该书在 KOOB.ONE 书库里的卷 → 直接用签名直链
// 交给应用内阅读器；没导入书库的则明确告诉用户怎么导入（绝不假装能读）。
// ==================================================================

// 解析「这本书在 KOOB.ONE 书库里的卷」，供 /volumes 与 /read/epub 共用
async function kooboneLookup(crawler, comicUrl, vid) {
    const ids = await crawler.getBookIds(comicUrl);
    const found = await crawler.kooboneFindVolumes(ids.key, ids.title, ids.id);
    const out = { title: ids.title, cover: ids.cover, key: ids.key, library: found.library, volumes: found.volumes };
    if (!found.volumes.length) { out.error = 'not-in-library'; return out; }
    const pick = vid
        ? found.volumes.find(v => String(v.file_md5) === String(vid) || String(v.seq) === String(vid))
        : found.volumes[0];
    if (!pick) { out.error = 'volume-not-found'; return out; }
    out.volume = pick;
    return out;
}

// 会话 / 书库概览（前端用来决定是「能读」还是「要先去导书」）
router.get('/kmoe/koobone/status', async (req, res) => {
    try {
        const crawler = getKmoeCrawler();
        const session = await crawler.kooboneSession();
        if (!session) {
            return res.json({ code: -1, needAuth: true, msg: crawler.kooboneError || 'KOOB.ONE 在线阅读会话不可用' });
        }
        const vols = await crawler.kooboneVolumes({ maxPages: 1 });
        res.json({ code: 0, data: { uin: session.uin || '', sample: vols.length, ok: true } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 这本书在 KOOB.ONE 书库里的卷列表
router.get('/kmoe/koobone/volumes', async (req, res) => {
    try {
        const url = String(req.query.url || '');
        if (!url) return res.json({ code: -1, msg: '缺少 url（kzo 书页地址）' });
        const crawler = getKmoeCrawler();
        const lookup = await kooboneLookup(crawler, url, '');
        if (!lookup.library && !lookup.volumes.length) {
            return res.json({
                code: -1, needAuth: true,
                msg: crawler.kooboneError || 'KOOB.ONE 阅读会话不可用，请在「设置 → 授权Cookie → KOOB.ONE」填入有效的 Kmoe Cookie',
            });
        }
        res.json({
            code: 0,
            data: {
                title: lookup.title,
                cover: lookup.cover,
                library: lookup.library,
                volumes: lookup.volumes.map(v => ({
                    fmd: v.file_md5,
                    seq: v.seq,
                    name: v.vol_name,
                    series: v.vol_series,
                    snumber: v.vol_snumber,
                    pages: v.count_page,
                    lastRead: v.last_readpage,
                    size: v.file_size,
                    cover: v.cover_url || v.cover_small || '',
                })),
            },
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 读取一卷（下载签名的 EPUB 直链 → 解包解析 → 与网盘 EPUB 同构的 JSON）
const KOOBONE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
async function kooboneFetchVolumeRange(vol) {
    const url = vol.file_url;
    const size = Number(vol.file_size) || 0;
    const fetchRange = async (start, end) => {
        let lastErr = null;
        for (let i = 0; i < 3; i++) {
            try {
                const r = await fetch(url, { headers: { Range: 'bytes=' + start + '-' + end, 'User-Agent': KOOBONE_UA } });
                if (!r.ok && r.status !== 206) throw new Error('HTTP ' + r.status);
                return Buffer.from(await r.arrayBuffer());
            } catch (e) {
                lastErr = e;   // 实测 dlN.koobone.com 偶发 connect timeout，重试即可
                if (i < 2) await new Promise(r2 => setTimeout(r2, 800 * (i + 1)));
            }
        }
        throw lastErr;
    };
    return { url, size, fetchRange };
}

// 解析结果缓存：漫画单卷 70MB+，一次下载+解包实测 ~37s；重开同一卷不该再来一次
const kooboneEpubCache = new Map();   // url|vid -> data
const KOOBONE_EPUB_MAX = 4;

router.get('/kmoe/koobone/read/epub', async (req, res) => {
    try {
        const url = String(req.query.url || '');
        const vid = String(req.query.vid || '');
        if (!url) return res.json({ code: -1, msg: '缺少 url' });
        // 解析结果缓存：漫画单卷 70MB+，一次下载+解包实测 ~37s；重开同一卷不该再来一次
        const cacheKey = url + '|' + vid;
        const hit = kooboneEpubCache.get(cacheKey);
        if (hit) return res.json({ code: 0, data: hit });

        const crawler = getKmoeCrawler();
        const lookup = await kooboneLookup(crawler, url, vid);
        if (lookup.error === 'not-in-library') {
            return res.json({
                code: 2, needImport: true,
                msg: '《' + (lookup.title || '这本书') + '》还没有进你的 KOOB.ONE 书库（书库里现有 ' + lookup.library + ' 卷）。KOOB.ONE 只能读已导入的卷——在 koob.one 书页点「推送 Kindle / KOOBONE」导入后即可在线阅读。',
            });
        }
        if (!lookup.volume) return res.json({ code: -1, msg: '书库里找不到指定卷' });

        const { fetchRange, size } = await kooboneFetchVolumeRange(lookup.volume);
        if (!size) return res.json({ code: -1, msg: 'KOOB.ONE 未返回卷体积' });
        // EPUB 整包（漫画卷可达 70MB+）—— Range 拉全量后交给同一个 parseEpub
        const buf = await fetchRange(0, size - 1);
        const epub = await parseEpub(buf);
        const data = { ...epub, title: epub.title || lookup.volume.vol_name };
        if (kooboneEpubCache.size >= KOOBONE_EPUB_MAX) {
            kooboneEpubCache.delete(kooboneEpubCache.keys().next().value);
        }
        kooboneEpubCache.set(cacheKey, data);
        res.json({ code: 0, data });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// EPUB 内部资源（漫画页图片）—— 与 /oauth/epub-res 同构，只是文件源换成 KOOB.ONE 签名直链
const { extractZipEntryByPath: extractZipEntryByPathKb } = require('../utils/zip-cover');
const kooboneResCache = new Map();
const KOOBONE_RES_MAX = 48;

function sniffKbResType(buf, p) {
    const byExt = (String(p).match(/\.([a-z0-9]{2,5})$/i) || [])[1];
    const map = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', css: 'text/css', xhtml: 'text/html; charset=utf-8', opf: 'text/xml' };
    if (byExt && map[byExt]) return map[byExt];
    return 'application/octet-stream';
}

router.get('/kmoe/koobone/epub-res', async (req, res) => {
    try {
        const url = String(req.query.url || '');
        const vid = String(req.query.vid || '');
        const resPath = String(req.query.path || '');
        if (!url || !resPath || resPath.includes('..')) return res.status(400).json({ code: -1, msg: '参数缺失或非法' });

        const key = vid + ':' + resPath;
        const hit = kooboneResCache.get(key);
        if (hit) {
            res.setHeader('Content-Type', sniffKbResType(hit, resPath));
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.send(hit);
        }
        const crawler = getKmoeCrawler();
        const lookup = await kooboneLookup(crawler, url, vid);
        if (!lookup.volume) return res.status(404).json({ code: -1, msg: '书库里找不到该卷' });
        const { fetchRange, size } = await kooboneFetchVolumeRange(lookup.volume);
        const buf = await extractZipEntryByPathKb({ size, fetchRange, path: resPath });
        if (!buf || !buf.length) return res.status(404).json({ code: -1, msg: 'EPUB 内未找到资源' });
        if (kooboneResCache.size >= KOOBONE_RES_MAX) {
            kooboneResCache.delete(kooboneResCache.keys().next().value);
        }
        kooboneResCache.set(key, buf);
        res.setHeader('Content-Type', sniffKbResType(buf, resPath));
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
    } catch (e) {
        res.status(502).json({ code: -1, msg: e.message });
    }
});

// 卷下载：302 到 KOOB.ONE 的签名直链（不落盘转发，浏览器自己下）
router.get('/kmoe/koobone/dl', async (req, res) => {
    try {
        const url = String(req.query.url || '');
        const vid = String(req.query.vid || '');
        if (!url) return res.status(400).json({ code: -1, msg: '缺少 url' });
        const crawler = getKmoeCrawler();
        const lookup = await kooboneLookup(crawler, url, vid);
        if (!lookup.volume) return res.status(404).json({ code: -1, msg: '书库里找不到该卷' });
        res.redirect(302, lookup.volume.file_url);
    } catch (e) {
        res.status(502).json({ code: -1, msg: e.message });
    }
});

// 把签名 EPUB 下载到应用漫画目录（comicFolders），落库后可在漫画库应用内阅读。
// 不保存签名直链到数据库；只存「系列标识 + 卷号」去重用的本地文件。
router.get('/kmoe/koobone/save', async (req, res) => {
    try {
        const url = String(req.query.url || '');
        const vid = String(req.query.vid || '');
        if (!url) return res.json({ code: -1, msg: '缺少 url' });
        const kmoeSave = require('../utils/kmoe-download');
        const crawler = getKmoeCrawler();
        const lookup = await kooboneLookup(crawler, url, vid);
        if (!lookup.volume) {
            return res.json({ code: lookup.error === 'not-in-library' ? 2 : -1,
                needImport: lookup.error === 'not-in-library',
                msg: '书库里找不到该卷（请先在 KOOB.ONE 导入）' });
        }
        const v = lookup.volume;
        const result = await kmoeSave.saveEpubToComicFolder({
            fetchImpl: fetch,
            fileUrl: v.file_url,
            title: lookup.title,
            seq: v.seq || v.vol_seriesid,
            seriesId: v.vol_seriesid || lookup.key,
            comicFolder: (config.comicFolders || [])[0],
        });
        res.json({ code: 0, data: { ...result, title: lookup.title, volume: v.vol_name } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 打开官方在线阅读器（换票 URL 转成本应用同源反代路径 → iframe 内自动已登录）
router.get('/kmoe/koobone/reader-url', async (req, res) => {
    try {
        const crawler = getKmoeCrawler();
        const kmoeCookie = Object.entries(crawler.request?.cookies || {}).map(([k, v]) => `${k}=${v}`).join('; ');
        if (!kmoeCookie) return res.json({ code: -1, needAuth: true, msg: '未配置 Kmoe Cookie' });
        let r = null;
        for (let i = 0; i < 3 && !r; i++) {
            try {
                r = await fetch('https://kzo.moe/authlogin_do.php?j=1&s=112', {
                    headers: { Cookie: kmoeCookie, 'User-Agent': KOOBONE_UA, Referer: 'https://kzo.moe/' },
                    redirect: 'manual',
                });
            } catch (e) {
                if (i === 2) return res.json({ code: -1, msg: '换取阅读凭证失败：' + e.message });
                await new Promise(x => setTimeout(x, 800 * (i + 1)));
            }
        }
        const loc = r.headers.get('location') || '';
        if (!/koobone\.com\/moeauth\.php/i.test(loc)) {
            return res.json({ code: -1, needAuth: true, msg: 'Kmoe 登录状态已失效，请在「设置 → 授权Cookie → KOOB.ONE」更新 Cookie' });
        }
        // 站点内的换票链接是绝对地址（koobone.com/...）——必须换成本应用同源反代路径，
        // 否则 iframe 跨站，koobone 下发的会话 cookie 会被第三方 cookie 策略拦掉。
        const u = new URL(loc);
        res.json({ code: 0, data: { url: '/koobone' + u.pathname + u.search } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 网盘星标：漫画/小说主页要直接显示这些，不用每次进文件夹找
router.get('/quark/starred', (req, res) => {
    try {
        res.json({ code: 0, data: getStarredCloudItems(req.query.kind || '') });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

router.post('/quark/star', (req, res) => {
    try {
        const { fid, name, is_dir, pdir_fid, size, kind, starred } = req.body || {};
        if (!fid) return res.json({ code: -1, msg: 'fid不能为空' });
        if (starred) starCloudItem({ fid, name, is_dir, pdir_fid, size, kind });
        else unstarCloudItem(fid);
        res.json({ code: 0, data: { starred: !!starred } });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

// 打开历史：打开过的文件夹/文件记一笔，主页可以一键回到上次看的地方
router.post('/quark/touch', (req, res) => {
    try {
        const b = req.body || {};
        if (!b.fid) return res.json({ code: -1, msg: 'fid不能为空' });
        touchCloudItem(b);
        res.json({ code: 0 });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

router.get('/quark/recent', (req, res) => {
    try {
        res.json({ code: 0, data: getRecentCloudItems(req.query.kind || '', Number(req.query.limit) || 24) });
    } catch (e) { res.json({ code: -1, msg: e.message }); }
});

// ==================== 夸克网盘 ====================

// 设置夸克网盘 cookie
router.post('/quark/set-cookie', (req, res) => {
    try {
        const { cookie } = req.body;
        if (!cookie) return res.json({ code: -1, msg: 'cookie不能为空' });
        
        const crawler = getQuarkCrawler();
        crawler.setCookie(cookie);
        // ★ 换了新 cookie，之前记下的「会话过期」标记必须清掉，否则界面一直显示过期
        quarkAuthExpiredAt = 0;
        quarkAuthLastDetail = '';

        // 落盘：只写内存的话，容器一重启 cookie 就没了（配合宿主机抓 cookie 的脚本用）
        try {
            const cfg = readConfig();
            if (!cfg.sources) cfg.sources = {};
            if (!cfg.sources.quark) cfg.sources.quark = {};
            cfg.sources.quark.cookie = cookie;
            writeConfig(cfg);
        } catch (e) {
            console.log('[夸克] cookie 写回配置失败:', e.message);
        }

        res.json({ code: 0, msg: 'cookie设置成功（已保存）' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 检查夸克网盘登录状态
// ★ round26 续 #7：这里必须区分「API 认得出 cookie」和「CDN 还认这个会话」。
//   夸克 API（/file/sort 等）对过期 cookie 依然返回 200，所以只靠 loggedIn
//   会稳定误报「已登录」，而真正的下载/在线阅读全部 403。
//   sessionValid = 最近一次实际取直链时是否被 CDN 以「登录过期」拒绝过。
router.get('/quark/check-login', async (req, res) => {
    try {
        const crawler = getQuarkCrawler();
        const loggedIn = await crawler.checkLogin();
        const authExpired = !!quarkAuthExpiredAt;

        res.json({
            code: 0,
            data: {
                loggedIn,
                sessionValid: loggedIn && !authExpired,
                authExpiredAt: quarkAuthExpiredAt || null,
                reason: authExpired
                    ? '夸克登录已过期：文件列表还能读，但下载/在线阅读会被拒绝，请重新扫码登录'
                    : '',
                detail: authExpired ? quarkAuthLastDetail : ''
            }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

/* ★ round26 续 #7：夸克「登录态」的主动验证
   ----------------------------------------------------------------------------
   为什么需要它：`loggedIn` 只证明「API 认这个 cookie」，而会话过期时 API 依然返回 200，
   所以 `loggedIn=true` 并**不能**说明「下载/在线阅读能用」。
   重新扫码登录后，如果不真去取一次流，用户会看到「登录成功」然后再次撞 403。
   这里取网盘里**最小的一个文件**真取 1 字节，用结果回答「到底能不能读」。
   查询：GET /api/cloud/quark/health
   ============================================================================ */
router.get('/quark/health', async (req, res) => {
    try {
        const crawler = getQuarkCrawler();
        const loggedIn = await crawler.checkLogin();
        if (!loggedIn) {
            return res.json({ code: 0, data: { loggedIn: false, sessionValid: false, msg: '夸克未登录或 Cookie 已失效' } });
        }

        /* 候选文件：根目录前 3 页里最小的若干个。
           ★ 必须多试几个，且**只在拿到确诊证据时**才判 false —— 实测两种「不是会话问题」的干扰：
             · 图片类直链会被 Tengine 防盗链挡下（412，带不带 Cookie 完全一样，与登录态无关）；
             · 超过约 50MB 的文件拿不到直链（code 23018 `download file size limit`）。
           把这两种当成「会话过期」就是假阴性，会把用户引到错误的方向去重新登录。 */
        const cands = [];
        for (let page = 1; page <= 3 && cands.length < 30; page++) {
            let lr;
            try { lr = await crawler.getFileList('0', page, 100); } catch (_) { break; }
            for (const f of ((lr && lr.list) || [])) {
                if (f.file_type === 0 || f.dir === true) continue;
                if ((f.size || 0) <= 0) continue;
                cands.push(f);
            }
        }
        cands.sort((a, b) => (a.size || 0) - (b.size || 0));

        const tried = [];
        for (const f of cands.slice(0, 5)) {
            const mb = +((f.size || 0) / 1048576).toFixed(2);
            const url = await crawler.getDownloadUrl(f.fid);
            if (!url) {
                tried.push({ name: f.file_name, sizeMB: mb, stage: '直链', why: crawler.lastDownloadError || '拿不到直链' });
                continue;
            }
            const headers = quarkDownloadHeaders();
            headers.Range = 'bytes=0-0';
            const resp = await fetch(url, quarkFetchOptions({ headers }));
            if (resp.ok || resp.status === 206) {
                quarkAuthExpiredAt = 0;             // 取流成功 ⇒ 清掉「过期」标记
                quarkAuthLastDetail = '';
                return res.json({
                    code: 0, data: {
                        loggedIn: true, sessionValid: true,
                        msg: '取流验证通过，下载 / 在线阅读可用',
                        tested: { name: f.file_name, sizeMB: mb, HTTP: resp.status }
                    }
                });
            }
            const deny = await describeQuarkCdnDeny(resp);   // 403 + RequestDeniedByCallback 才是确诊
            if (deny) {
                return res.json({
                    code: 0, data: {
                        loggedIn: true, sessionValid: false,
                        msg: deny.msg, detail: deny.raw,
                        tested: { name: f.file_name, sizeMB: mb, HTTP: resp.status }
                    }
                });
            }
            tried.push({ name: f.file_name, sizeMB: mb, stage: '取流', HTTP: resp.status });
        }

        // 没拿到确诊证据 ⇒ 如实说「无法判定」，不猜
        return res.json({
            code: 0, data: {
                loggedIn: true, sessionValid: null,
                msg: cands.length
                    ? '自动探测无法判定（候选文件都被防盗链或大小限制挡住了），请手动打开一个 PDF / EPUB 确认'
                    : '网盘根目录没有可测文件，无法自动验证（请手动打开一个文件试试）',
                tried
            }
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取夸克网盘存储空间信息
router.get('/quark/storage', async (req, res) => {
    try {
        const crawler = getQuarkCrawler();
        const storageInfo = await crawler.getStorageInfo();
        
        if (storageInfo) {
            res.json({ code: 0, data: storageInfo });
        } else {
            res.json({ code: -1, msg: '获取存储空间信息失败' });
        }
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取夸克网盘文件列表
router.get('/quark/files', async (req, res) => {
    try {
        const { fid, page, pageSize } = req.query;
        const crawler = getQuarkCrawler();
        const files = await crawler.getFileList(fid || 0, parseInt(page) || 1, parseInt(pageSize) || 100);
        
        res.json({ code: 0, data: files });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 搜索夸克网盘文件
router.get('/quark/search', async (req, res) => {
    try {
        const { keyword, page } = req.query;
        if (!keyword) return res.json({ code: -1, msg: '关键词不能为空' });
        
        const crawler = getQuarkCrawler();
        const results = await crawler.search(keyword, parseInt(page) || 1);
        
        res.json({ code: 0, data: results });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取夸克网盘文件详情
router.get('/quark/detail', async (req, res) => {
    try {
        const { fid } = req.query;
        if (!fid) return res.json({ code: -1, msg: '文件ID不能为空' });
        
        const crawler = getQuarkCrawler();
        const detail = await crawler.getFileDetail(fid);
        
        if (detail) {
            res.json({ code: 0, data: detail });
        } else {
            res.json({ code: -1, msg: '获取详情失败' });
        }
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取夸克网盘下载链接
router.get('/quark/download', async (req, res) => {
    try {
        const { fid } = req.query;
        if (!fid) return res.json({ code: -1, msg: '文件ID不能为空' });
        
        const crawler = getQuarkCrawler();
        const downloadUrl = await crawler.getDownloadUrl(fid);
        
        if (downloadUrl) {
            res.json({ code: 0, data: { url: downloadUrl } });
        } else {
            res.json({ code: -1, msg: '获取下载链接失败' });
        }
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 夸克直链 / HLS 播放列表代理
// 浏览器直接请求 CDN 会 403/412（Cookie 校验），所以统一由服务端代取；
// m3u8 里的分片地址也改写回本接口，让 hls.js 能一路带着 Cookie 取流。
router.get('/quark/stream', async (req, res) => {
    try {
        const { fid, u, video } = req.query;
        let target = null;

        if (u) {
            target = unb64url(u);
            // 只允许夸克自家 CDN，别把这里变成任意 URL 代理
            if (!/^https:\/\/[\w.-]+\.quark\.cn\//.test(target)) {
                return res.status(400).json({ code: -1, msg: '不支持的地址' });
            }
        } else {
            if (!fid) return res.status(400).json({ code: -1, msg: '缺少 fid' });
            const crawler = getQuarkCrawler();
            const stream = await crawler.getStreamUrl(fid, { isVideo: video === '1' });
            if (!stream) {
                const why = crawler.lastDownloadError || '';
                return res.status(502).json({
                    code: -1,
                    msg: /size limit/i.test(why)
                        ? '夸克非会员不支持直链读取该文件（超过约 50MB）'
                        : ('夸克直链获取失败: ' + (why || '未知错误'))
                });
            }
            target = stream.url;
        }

        const headers = quarkDownloadHeaders();
        if (req.headers.range) headers.Range = req.headers.range;

        const resp = await fetch(target, quarkFetchOptions({ headers }));
        if (!resp.ok) {
            // 先翻译 CDN 判词：登录过期的 403 要给出可执行的动作，而不是一句 HTTP 403
            const deny = await describeQuarkCdnDeny(resp);
            if (deny) {
                return res.status(401).json({
                    code: -1, code2: 'QUARK_AUTH_EXPIRED',
                    msg: deny.msg, detail: deny.raw
                });
            }
            return res.status(resp.status).json({ code: -1, msg: `夸克 CDN 返回 HTTP ${resp.status}` });
        }

        const contentType = resp.headers.get('content-type') || '';
        if (/mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(target)) {
            const text = await resp.text();
            const prox = (abs) => `${QUARK_STREAM_BASE}?fid=${fid || ''}&u=${b64url(abs)}`;
            const rewritten = text.split('\n').map((line) => {
                const t = line.trim();
                if (!t) return line;
                if (t.startsWith('#')) return line.replace(/https?:\/\/[^\s",]+/g, prox);
                return prox(new URL(t, target).href);
            }).join('\n');
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            return res.send(rewritten);
        }

        res.status(resp.status);
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
            const v = resp.headers.get(h);
            if (v) res.setHeader(h, v);
        }
        pipeBody(resp, res);
    } catch (e) {
        if (!res.headersSent) res.status(502).json({ code: -1, msg: e.message });
        else res.end();
    }
});

// 获取夸克网盘视频播放地址（统一走代理：CDN 要 Cookie，浏览器给不了）
router.get('/quark/video', async (req, res) => {
    try {
        const { fid } = req.query;
        if (!fid) return res.json({ code: -1, msg: '文件ID不能为空' });

        const crawler = getQuarkCrawler();
        const stream = await crawler.getStreamUrl(fid, { isVideo: true });

        if (!stream) {
            const why = crawler.lastDownloadError || '';
            return res.json({
                code: -1,
                msg: /size limit/i.test(why)
                    ? '夸克非会员无法直链该文件，且转码播放地址获取失败'
                    : ('获取播放地址失败: ' + (why || '未知错误'))
            });
        }

        res.json({ code: 0, data: { url: `${QUARK_STREAM_BASE}?fid=${fid}&u=${b64url(stream.url)}`, kind: stream.kind } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取夸克网盘分类文件
router.get('/quark/category', async (req, res) => {
    try {
        const { category, page } = req.query;
        if (!category) return res.json({ code: -1, msg: '分类不能为空' });
        
        const crawler = getQuarkCrawler();
        const files = await crawler.getFilesByCategory(category, parseInt(page) || 1);
        
        res.json({ code: 0, data: files });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ==================== 夸克网盘漫画/小说在线阅读 ====================

// 设置夸克漫画/小说/影视目录（写入 config.json 的 sources.quark.comicDir / novelDir / movieDir）
// round91：新增 movie 类型 —— 影视页的网盘视图与 123/百度走同一套绑定模型
router.post('/quark/set-media-dir', (req, res) => {
    try {
        const { type, fid, name } = req.body;
        if (!['comic', 'novel', 'movie'].includes(type)) return res.json({ code: -1, msg: 'type 必须为 comic / novel / movie' });
        if (!fid) return res.json({ code: -1, msg: '目录ID不能为空' });

        const cfg = readConfig();
        if (!cfg.sources) cfg.sources = {};
        if (!cfg.sources.quark) cfg.sources.quark = {};
        const key = { comic: 'comicDir', novel: 'novelDir', movie: 'movieDir' }[type];
        cfg.sources.quark[key] = { fid: String(fid), name: name || '' };
        writeConfig(cfg);

        res.json({ code: 0, msg: '目录已保存', data: cfg.sources.quark[key] });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 获取夸克绑定目录下的媒体文件列表（round91：按 type 过滤扩展名；缺省仍为 epub/pdf 兼容旧调用）
const MEDIA_EXTS_BY_TYPE = {
    movie: ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.ts', '.rmvb', '.mpg', '.mpeg'],
    comic: ['.epub', '.pdf', '.cbz', '.cbr', '.zip'],
    novel: ['.epub', '.pdf', '.txt'],
};
router.get('/quark/media-files', async (req, res) => {
    try {
        const { type, page, pageSize } = req.query;
        if (!['comic', 'novel', 'movie'].includes(type)) return res.json({ code: -1, msg: 'type 必须为 comic / novel / movie' });

        const cfg = readConfig();
        const key = { comic: 'comicDir', novel: 'novelDir', movie: 'movieDir' }[type];
        const dir = cfg.sources?.quark?.[key];
        if (!dir || !dir.fid) {
            const label = { comic: '漫画', novel: '小说', movie: '影视' }[type];
            return res.json({ code: -1, msg: `尚未设置${label}目录，请先选择夸克目录` });
        }

        const crawler = getQuarkCrawler();
        const loggedIn = await crawler.checkLogin();
        if (!loggedIn) return res.json({ code: -1, msg: '夸克网盘未登录或Cookie已失效' });

        const p = parseInt(page) || 1;
        const ps = parseInt(pageSize) || 200;
        const result = await crawler.getFileList(dir.fid, p, ps);

        const exts = MEDIA_EXTS_BY_TYPE[type] || MEDIA_EXTS;
        const list = (result.list || []).filter(f => {
            if (f.dir) return false;
            const ext = path.extname(f.file_name || '').toLowerCase();
            return exts.includes(ext);
        }).map(f => ({
            fid: f.fid,
            name: f.file_name,
            size: f.size || 0,
            ext: path.extname(f.file_name || '').toLowerCase().replace(/^\./, '')
        }));

        res.json({ code: 0, data: { dir, list, total: list.length, page: p, pageSize: ps } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 夸克 epub 在线阅读（后端代理：下载 → 解包 → 解析章节）
router.get('/quark/read/epub', async (req, res) => {
    try {
        const { fid } = req.query;
        if (!fid) return res.json({ code: -1, msg: '文件ID不能为空' });

        const crawler = getQuarkCrawler();
        const loggedIn = await crawler.checkLogin();
        if (!loggedIn) return res.json({ code: -1, msg: '夸克网盘未登录或Cookie已失效' });

        const downloadUrl = await crawler.getDownloadUrl(fid);
        if (!downloadUrl) return res.json({ code: -1, msg: '获取下载链接失败，临时链接可能已过期' });

        const buffer = await downloadBuffer(downloadUrl);
        const epub = await parseEpub(buffer);
        res.json({ code: 0, data: epub });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 夸克 pdf 在线阅读（后端流式代理转发）
router.get('/quark/read/pdf', async (req, res) => {
    try {
        const { fid } = req.query;
        if (!fid) return res.json({ code: -1, msg: '文件ID不能为空' });

        const crawler = getQuarkCrawler();
        const downloadUrl = await crawler.getDownloadUrl(fid);
        if (!downloadUrl) return res.json({ code: -1, msg: '获取下载链接失败，临时链接可能已过期' });

        const headers = quarkDownloadHeaders();
        if (req.headers.range) headers.Range = req.headers.range;

        const resp = await fetch(downloadUrl, quarkFetchOptions({ headers }));
        if (!resp.ok) {
            const deny = await describeQuarkCdnDeny(resp);
            return res.status(deny ? 401 : resp.status).json({
                code: -1,
                code2: deny ? 'QUARK_AUTH_EXPIRED' : undefined,
                msg: deny ? deny.msg : `下载失败 HTTP ${resp.status}`
            });
        }

        res.status(resp.status === 206 ? 206 : 200);
        res.setHeader('Content-Type', resp.headers.get('content-type') || 'application/pdf');
        const contentLength = resp.headers.get('content-length');
        if (contentLength) res.setHeader('Content-Length', contentLength);
        const contentRange = resp.headers.get('content-range');
        if (contentRange) res.setHeader('Content-Range', contentRange);
        res.setHeader('Accept-Ranges', 'bytes');

        pipeBody(resp, res);
    } catch (e) {
        if (!res.headersSent) return res.json({ code: -1, msg: e.message });
        res.end();
    }
});

// 夸克网盘 CDP 登录（拉起浏览器，等用户手动登录后抓取 cookie 写回 config.json）
router.post('/quark/login', async (req, res) => {
    try {
        // 容器里没有浏览器，驱动不了登录；直接告诉用户去双击脚本，别让人干等 180 秒
        if (fs.existsSync('/.dockerenv')) {
            return res.json({ code: -1, msg: '容器里无法拉起浏览器。请在项目目录双击「夸克登录.bat」，它会打开扫码窗口并把 cookie 自动写入。' });
        }
        const userBrowser = require('../utils/crawler/user-browser');

        const verify = async (cookieStr) => {
            const testCrawler = new QuarkCrawler({ cookie: cookieStr });
            return await testCrawler.checkLogin();
        };

        const result = await userBrowser.openAndCaptureCookies('https://pan.quark.cn', {
            timeoutMs: 180000,
            domain: 'quark.cn',
            triggerCookieNames: ['ctoken', 'isg', 'isQuark', 'tfstk', '__pus'],
            verify
        });

        if (!result.success) return res.json({ code: -1, msg: result.message });

        const cfg = readConfig();
        if (!cfg.sources) cfg.sources = {};
        if (!cfg.sources.quark) cfg.sources.quark = {};
        cfg.sources.quark.cookie = result.cookie;
        writeConfig(cfg);

        getQuarkCrawler().setCookie(result.cookie);
        res.json({ code: 0, msg: '登录成功', data: { loggedIn: true } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// 夸克网盘登录状态（复用 QuarkCrawler.checkLogin）
router.get('/quark/login-status', async (req, res) => {
    try {
        const crawler = getQuarkCrawler();
        const loggedIn = await crawler.checkLogin();
        res.json({ code: 0, data: { loggedIn } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

// ==================== r60：一键运行「夸克登录.bat」（设置页 Cookie 组入口） ====================
// 脚本必须在宿主机跑（要开真浏览器扫码），这里只负责拉起 cmd 窗口执行它；
// 扫码完成由脚本自己把新 Cookie 推回本实例（/api/cloud/quark/set-cookie）并做取流校验。
// 安全口径（Mimosa 复核过）：可执行文件固定为字面量 cmd.exe；bat 路径必须通过
// 白名单式校验（存在 + .bat 后缀 + 不含任何 shell 元字符）才会被执行。
const QUARK_BAT_META = /[&|<>^%!"'\r\n\t]/;   // Windows 正常路径不会出现这些字符

function resolveQuarkLoginBat() {
    let configured = '';
    try {
        const cfg = readConfig();
        configured = (cfg.sources && cfg.sources.quark && cfg.sources.quark.loginBatPath) || '';
    } catch (e) { /* 配置读不到就只走自动探测 */ }
    const candidates = [];
    if (configured) candidates.push(configured);
    candidates.push(path.join(__dirname, '..', '夸克登录.bat'));   // 开发树/发布树根
    candidates.push(path.join(process.cwd(), '夸克登录.bat'));     // 进程工作目录兜底
    for (const p of candidates) {
        try {
            if (!p || QUARK_BAT_META.test(p)) continue;
            if (!/\.bat$/i.test(p.trim())) continue;
            if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
            return { bat: p, configured };
        } catch (e) { /* 试下一个候选 */ }
    }
    return { bat: '', configured };
}

router.get('/quark/login-bat-info', (req, res) => {
    const { bat, configured } = resolveQuarkLoginBat();
    res.json({ code: 0, data: { path: bat, configured, exists: !!bat } });
});

router.post('/quark/set-login-bat', (req, res) => {
    try {
        const p = String((req.body || {}).path || '').trim();
        if (p) {
            if (QUARK_BAT_META.test(p)) return res.json({ code: -1, msg: '路径包含非法字符（& | < > ^ % " 等）' });
            if (!/\.bat$/i.test(p)) return res.json({ code: -1, msg: '请选择 .bat 文件：' + p });
            if (!fs.existsSync(p)) return res.json({ code: -1, msg: '该路径不存在：' + p });
        }
        const cfg = readConfig();
        cfg.sources = cfg.sources || {};
        cfg.sources.quark = cfg.sources.quark || {};
        if (p) cfg.sources.quark.loginBatPath = p;
        else delete cfg.sources.quark.loginBatPath;   // 清空 = 回到自动探测
        writeConfig(cfg);
        res.json({ code: 0, msg: '脚本位置已保存', data: { path: p } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

router.post('/quark/run-login-bat', (req, res) => {
    try {
        const { spawn } = require('child_process');
        const { bat } = resolveQuarkLoginBat();
        if (!bat) {
            return res.json({ code: -1, msg: '未找到「夸克登录.bat」。在下方「脚本位置」填入 bat 的完整路径后重试（项目根目录默认自带）。' });
        }
        // 可执行文件是字面量 cmd.exe（不取自环境/请求）；bat 路径已过白名单式校验。
        // /s /c + 引号包路径：路径含空格（如 "C:\Program Files\..."）时 cmd 的标准解法。
        const child = spawn('cmd.exe', ['/s', '/c', '"' + bat + '"'], {
            cwd: path.dirname(bat),
            detached: true,
            stdio: 'ignore',
            windowsVerbatimArguments: true
        });
        child.unref();
        console.log('[夸克登录] 已拉起脚本窗口:', bat);
        res.json({ code: 0, msg: '已启动夸克登录脚本（弹出命令行与扫码窗口）', data: { path: bat } });
    } catch (e) {
        res.json({ code: -1, msg: '启动失败：' + e.message });
    }
});

// ==================== epub 解析工具 ====================

// 从 XML 标签中提取属性值
function getAttr(tag, name) {
    const re = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i');
    const m = tag.match(re);
    return m ? m[1] : '';
}

// 安全 decodeURIComponent
function decodeURIComponentSafe(s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
}

// 解码 XML 实体
function decodeEntities(s) {
    return String(s || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(Number(d)))
        .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
}

// 读取 opf 中的 dc 元数据（title/creator 等）
function readMeta(xml, localName) {
    const re = new RegExp(`<(?:dc:)?${localName}\\b[^>]*>([\\s\\S]*?)</(?:dc:)?${localName}\\s*>`, 'i');
    const m = xml.match(re);
    if (!m) return '';
    return decodeEntities(m[1].trim());
}

// 下载夸克临时链接内容到内存（限制大小）
async function downloadBuffer(downloadUrl) {
    const resp = await fetch(downloadUrl, quarkFetchOptions({ headers: quarkDownloadHeaders() }));
    if (!resp.ok) {
        // ★ 同样先翻译判词：会话过期时要报「请重新登录」，别只报 HTTP 403
        const deny = await describeQuarkCdnDeny(resp);
        throw new Error(deny ? deny.msg : `下载失败 HTTP ${resp.status}`);
    }

    const contentLength = parseInt(resp.headers.get('content-length') || '0', 10);
    if (contentLength > MAX_EPUB_SIZE) throw new Error('文件过大，暂不支持在线阅读');

    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_EPUB_SIZE) throw new Error('文件过大，暂不支持在线阅读');
    return Buffer.from(buf);
}

// 解析章节内容（返回 html 与纯文本）
async function extractChapter(zip, opfDir, href) {
    let cleanHref = href.split('#')[0];
    cleanHref = decodeURIComponentSafe(cleanHref);

    const candidates = [];
    if (opfDir) candidates.push(path.posix.normalize(path.posix.join(opfDir, cleanHref)));
    candidates.push(cleanHref.replace(/^\/+/, ''));

    let file = null;
    for (const p of candidates) {
        file = zip.file(p);
        if (file) break;
    }
    if (!file) return { text: '', html: '' };

    const raw = await file.async('string');
    const ext = path.posix.extname(cleanHref).toLowerCase();

    if (['.xhtml', '.html', '.htm', '.xml'].includes(ext)) {
        const $ = cheerio.load(raw);
        const body = $('body');
        const html = body.length ? body.html() : raw;
        const text = (body.length ? body.text() : $.root().text()).trim();
        return { html: html || '', text: text || '' };
    }
    return { html: '', text: raw || '' };
}

// 解析 epub：container.xml → content.opf → metadata + manifest + spine
async function parseEpub(buffer) {
    const zip = await JSZip.loadAsync(buffer);

    const containerFile = zip.file('META-INF/container.xml');
    if (!containerFile) throw new Error('无效的 epub：缺少 META-INF/container.xml');

    const containerXml = await containerFile.async('string');
    const rootfileMatch = containerXml.match(/<rootfile[^>]*full-path\s*=\s*["']([^"']+)["']/i);
    if (!rootfileMatch) throw new Error('无效的 epub：container.xml 中找不到 rootfile');

    const opfPath = decodeURIComponentSafe(rootfileMatch[1]).replace(/^\/+/, '');
    const opfFile = zip.file(opfPath);
    if (!opfFile) throw new Error('无效的 epub：找不到 content.opf');

    const opf = await opfFile.async('string');
    const opfDir = path.posix.dirname(opfPath);

    const title = readMeta(opf, 'title');
    const author = readMeta(opf, 'creator');

    // manifest
    const manifestMap = {};
    let m;
    const itemRe = /<item\b[^>]*>/g;
    while ((m = itemRe.exec(opf)) !== null) {
        const id = getAttr(m[0], 'id');
        if (!id) continue;
        manifestMap[id] = {
            id,
            href: getAttr(m[0], 'href'),
            mediaType: getAttr(m[0], 'media-type')
        };
    }

    // spine 章节顺序
    const spineRefs = [];
    const refRe = /<itemref\b[^>]*>/g;
    while ((m = refRe.exec(opf)) !== null) {
        const idref = getAttr(m[0], 'idref');
        if (idref) spineRefs.push(idref);
    }

    let order = spineRefs;
    if (order.length === 0) {
        order = Object.values(manifestMap)
            .filter(it => /\.(xhtml|html|htm|xml)$/i.test(it.href || ''))
            .map(it => it.id);
    }

    const chapters = [];
    let idx = 0;
    for (const idref of order) {
        const item = manifestMap[idref];
        if (!item || !item.href) continue;
        const content = await extractChapter(zip, opfDir, item.href);
        chapters.push({
            id: String(idx),
            href: item.href,
            title: item.title || '',
            text: content.text,
            html: content.html
        });
        idx++;
    }

    if (chapters.length === 0) throw new Error('epub 中未解析到任何章节');

    return { title, author, chapters };
}

module.exports = router;
// round91：cloud-oauth.js 复用 epub 解析（123云盘/百度网盘的 epub 在线阅读）
module.exports.parseEpub = parseEpub;
module.exports.getQuarkCrawler = getQuarkCrawler;

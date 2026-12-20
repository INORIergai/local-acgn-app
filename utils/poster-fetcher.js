const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const config = require('./config');

const { searchJavDBByAvid } = require('./crawler/javdb');
const { searchJavBusByAvid } = require('./crawler/javbus');
const { searchJav321ByAvid } = require('./crawler/jav321');
const { searchDmmByAvid } = require('./crawler/dmm');
const { searchD2PassByAvid } = require('./crawler/d2pass');
const { searchHeyzoByAvid } = require('./crawler/heyzo');
const { searchFc2ByAvid } = require('./crawler/fc2');
const { searchAvsoxByAvid } = require('./crawler/avsox');
const { searchNetflavByAvid } = require('./crawler/netflav');
const { searchOnejavByAvid } = require('./crawler/onejav');
const { searchJavclByAvid } = require('./crawler/javcl');
const { searchJableByAvid } = require('./crawler/jable');
const { searchJavmenuByAvid } = require('./crawler/javmenu');
const { searchDongmanByName, searchDongmanAll } = require('./crawler/dongman');
// ========== 动漫库主力封面源：AniList（JSON 接口，不需要浏览器，isAdult 可拿里番） ==========
const { searchAniListByName, searchAniListAll } = require('./crawler/anilist');
// ========== FANZA 官方 API（里番动画的官方封面源，需在 config 填 api_id/affiliate_id） ==========
const { searchFanzaByName, searchFanzaAll, available: fanzaAvailable } = require('./crawler/fanza');
// ========== 新增hanime爬虫引入，请确认你存在 ./crawler/hanime-pw 模块 ==========
const { searchHanimeByName } = require('./crawler/hanime-pw');
// ========== 漫画/小说爬虫（按库硬分流） ==========
const KmoeCrawler = require('./crawler/kmoe');
const ZLibraryCrawler = require('./crawler/zlibrary');
// ========== 影视库/动漫库（round34 新四库） ==========
const { searchFilmByName } = require('./film-scraper');
const { searchCartoonByName, cleanCartoonName } = require('./bangumi-scraper');

const TMDB_BASE = 'https://api.themoviedb.org/3';
const POSTER_BASE = 'https://image.tmdb.org/t/p/w500';
const TMDB_TIMEOUT = 4000;

// 海报缓存目录（v6.9.34：统一走 cache-paths，不再写死 __dirname/../cache）
const { cacheSub } = require('./cache-paths');
const POSTER_CACHE_DIR = cacheSub('posters');

// 确保缓存目录存在。
// ★ 这里在 require 阶段执行，必须容忍失败：缓存根不可写、或者
//   runtime/cache 的 junction 悬空时，Node 对悬空链接 mkdir 会直接
//   ENOENT —— 一旦抛出去，require 它的 routes/movie.js 会把整个后端起
//   拖垮（用户只看到「服务启动失败」）。最坏只是封面不缓存，绝不能阻断启动。
try {
  if (!fs.existsSync(POSTER_CACHE_DIR)) {
    fs.mkdirSync(POSTER_CACHE_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[poster-fetcher] 海报缓存目录不可用，跳过建目录:', e && e.message);
}

/**
 * 根据海报URL生成缓存文件名（去重用）
 * 相同URL的海报只下载一次
 */
function getPosterCacheName(posterUrl) {
  if (!posterUrl) return null;
  const hash = crypto.createHash('md5').update(posterUrl).digest('hex');
  // 尝试从URL获取扩展名
  let ext = '.jpg';
  const urlLower = posterUrl.toLowerCase();
  if (urlLower.includes('.png')) ext = '.png';
  else if (urlLower.includes('.webp')) ext = '.webp';
  else if (urlLower.includes('.jpeg')) ext = '.jpeg';
  return hash + ext;
}

/**
 * 检查海报是否已缓存
 */
function isPosterCached(posterUrl) {
  const cacheName = getPosterCacheName(posterUrl);
  if (!cacheName) return false;
  const cachePath = path.join(POSTER_CACHE_DIR, cacheName);
  return fs.existsSync(cachePath);
}

/**
 * 基础文件名清洗 —— JAV/普通电影
 */
function cleanMovieName(filename) {
  let name = filename.replace(/\.[^.]+$/, '');
  name = name.replace(/\[.*?\]/g, '');
  name = name.replace(/【.*?】/g, '');
  name = name.replace(/\(.*?\)/g, '');
  name = name.replace(/\d{4}/g, '');
  name = name.replace(/(1080p|2160p|720p|x264|x265|hevc|hdr|bluray|webrip)/gi, '');
  name = name.replace(/[-_.]/g, ' ');
  name = name.trim().replace(/\s+/g, ' ');
  return name;
}

/**
 * hanime动漫专用文件名清洗
 * 移除字幕组标记、分辨率、FPS、末尾序号、特殊符号、全角标点、特殊圆圈〇
 */
function cleanHanimeName(filename) {
  let name = filename.replace(/\.[^.]+$/, '');
  // 移除方括号、【】、()内容
  name = name.replace(/\[[^\]]*\]/g, '');
  name = name.replace(/【[^】]*】/g, '');
  name = name.replace(/\(\d+\)$/g, '');
  // 画质帧率标记
  name = name.replace(/4K|1080P|720P|120FPS|60FPS|HEVC|x264|x265|神画質/gi, '');
  // 重点：清除干扰搜索的特殊符号：全角！？、特殊圆圈〇、各种符号
  name = name.replace(/[！？〇★☆◆■●]/g, ' ');
  // 剔除纯数字片段（100連発 → 保留連発，数字删掉）
  name = name.replace(/\d+/g, ' ');
  name = name.trim().replace(/\s+/g, ' ');
  return name;
}

/**
 * 动漫库「搜索关键词」构造（比 cleanHanimeName 更稳）
 *
 * cleanHanimeName 会把方括号里的内容**整段删掉**，遇到
 *   `[HSsub][Bloods～淫落の血族2～][02][704x396][H264_AAC].mkv`
 * 这种「标题本身就在方括号里」的文件名，会直接清洗成空串，于是永远搜不到。
 * 这里做三级兜底：
 *   1. 先用 cleanHanimeName；
 *   2. 结果太短 → 取所有方括号里「汉字/假名最多」的那一段当关键词；
 *   3. 还不行 → 只删掉「像字幕组/编码/分辨率」的方括号，其余保留。
 */
function animeSearchKey(fileName, filePath) {
  const raw = String(fileName || '').replace(/\.[^.]+$/, '');

  // 归一化后若「有效字符」不足 2 个，直接判定为无法搜索
  // （如 `9.mp4`、`02.mp4`，拿个位数去搜 AniList 会随机命中一堆不相干的条目，
  //   实测 `9.mp4` 被配上了《21時の女》——绝不能容忍的错配）
  const valid = (s) => s.replace(/[^\u3040-\u30ff\u4e00-\u9fffA-Za-z]/g, '').length >= 2;

  const k = cleanHanimeName(fileName);
  if (valid(k)) return k;

  // 2) 方括号里最长的一段（含 ≥2 个汉字/假名才算）
  const segs = [...raw.matchAll(/[\[【]([^\]】]+)[\]】]/g)]
    .map(m => m[1].trim())
    .filter(t => (t.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) || []).length >= 2);
  if (segs.length) {
    const s = segs.sort((a, b) => b.length - a.length)[0].replace(/\s+/g, ' ').trim();
    if (valid(s)) return s;
  }

  // 3) 只删「字幕组 / 编码 / 分辨率」这类方括号
  const s = raw.replace(/[\[【]([^\]】]*)[\]】]/g, (m, inner) => {
    const t = String(inner).trim();
    const isGroup = /sub|字幕|汉化|漢化|翻譯|翻译|组|組|raw|压制|壓制|发布|發布|mkv|mp4/i.test(t);
    const isCodec = /^\d{3,4}[xX]\d{3,4}$/.test(t) || /^(x264|x265|h264|h265|hevc|avc|aac|10bit|8bit)$/i.test(t);
    return (isGroup || isCodec) ? ' ' : ' ' + t + ' ';
  })
    .replace(/\([^)]*\)/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/[！？〇★☆◆■●〜～~]/g, ' ')
    .replace(/\b(\d{3,4}[xX]\d{3,4}|x264|x265|h264|h265|hevc|avc|aac|4K|1080P|720P|120FPS|60FPS|PSP)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (valid(s)) return s;

  // 4) 文件名本身没信息（`7.mp4` / `1.mp4` / `8320124-720p.mp4`）
  //    → 用**父文件夹名**当作品名。本库很常见：/media/anime/エロ店長/7.mp4
  if (filePath) {
    const parts = String(filePath).replace(/\\/g, '/').split('/').filter(Boolean);
    const folder = (parts.length >= 2 ? parts[parts.length - 2] : '') || '';
    const c = folder.replace(/[_.]/g, ' ').replace(/\s+/g, ' ').trim();
    if (valid(c) && !/排雷|垃圾|废弃|廢棄|测试|測試|temp|新建|未分类|未分類|其他|合集/i.test(c)) return c;
  }

  return '';
}
/**
 * 根据文件路径判断资源类型（通过扫描文件夹配置）
 * 优先级：animeFolders > comicFolders > novelFolders > scanFolders(jav)
 * @param {string} filePath 文件完整路径
 * @returns {string} 'jav' | 'anime' | 'comic' | 'novel'
 */
function detectTypeByPath(filePath) {
  if (!filePath) return 'jav';
  
  const normalizedPath = filePath.replace(/\\/g, '/').toLowerCase();
  
  // 动漫文件夹
  const animeFolders = (config.animeFolders || []).map(f => f.replace(/\\/g, '/').toLowerCase());
  for (const folder of animeFolders) {
    if (normalizedPath.startsWith(folder)) {
      return 'anime';
    }
  }
  
  // 漫画文件夹
  const comicFolders = (config.comicFolders || []).map(f => f.replace(/\\/g, '/').toLowerCase());
  for (const folder of comicFolders) {
    if (normalizedPath.startsWith(folder)) {
      return 'comic';
    }
  }
  
  // 小说文件夹
  const novelFolders = (config.novelFolders || []).map(f => f.replace(/\\/g, '/').toLowerCase());
  for (const folder of novelFolders) {
    if (normalizedPath.startsWith(folder)) {
      return 'novel';
    }
  }
  
  // 影片文件夹（默认）
  return 'jav';
}

/**
 * 判断文件是否为hanime动漫
 * 规则：没有高置信JAV番号，文件名包含日文假名/日文汉字 或者 中文标题（无番号）
 * 排除：漫画文件（包含[Kmoe]、全一冊、epub/cbz等漫画标记）
 */
function isHanimeAnime(filename) {
  const avidRet = extractAvId(filename);
  // 存在高置信度JAV番号 → 不是hanime动漫
  if (avidRet && avidRet.confidence === 'high') return false;

  // 排除漫画文件特有的标记
  const comicMarkers = /\[kmoe\]|全一冊|全一册|漫画|comic|\.epub$|\.cbz$|\.cbr$|\.zip$/i;
  if (comicMarkers.test(filename)) return false;

  // ===== 重点！！全部使用普通ASCII减号 `-`，不要复制带特殊符号的旧代码 =====
  // 日文假名(平假名 \u3040-\u309F  + 片假名 \u30A0-\u30FF )
  const kanaRegex = /[\u3040-\u309F\u30A0-\u30FF]/;
  // CJK中日汉字
  const kanjiRegex = /[\u4E00-\u9FFF]/;

  const hasKana = kanaRegex.test(filename);
  const hasCnJpChar = kanjiRegex.test(filename);

  // 清洗文件名，去掉后缀、括号、数字符号，得到纯文本
  const pureText = filename.replace(/\.[^.]+$/, '').replace(/\[|\]|【|】|\(|\)|\_|\-|\d+/g, '').trim();
  const longText = pureText.length >= 4;

  return hasKana || (hasCnJpChar && longText);
}

/**
 * 提取番号（支持带横杠/无分隔符连写格式，兼容中文后缀）
 * 优化：增加常见前缀验证，减少误匹配
 */
function extractAvId(filename) {
  let name = filename.replace(/\.[^.]+$/, '');
  // 过滤垃圾字段
  const filterRegs = [
    /(144|240|360|480|720|1080|2160)[Pp]/g,
    /[248][Kk]/g,
    /\w+2048\.com/g,
    /Carib(beancom)?/g,
    /[^a-z\d](f?hd|lt|uncensored|leak|cracked)[^a-z\d]/gi,
    /(x264|x265|hevc|h264|h265|aac|ac3|dts)/gi,
    /(bluray|webrip|web‑dl|hdrip|dvdrip)/gi,
    /(repack|proper|internal|limited)/gi
  ];
  filterRegs.forEach(reg => name = name.replace(reg, ''));

  // 常见番号前缀白名单（用于验证）
  const validPrefixes = [
    'ABP', 'ADN', 'AGEMIX', 'AUKG', 'AVOP', 'AWT',
    'BBI', 'BF', 'BGN', 'BIJN', 'BLK', 'BMD', 'BOKD',
    'CESD', 'CHERD', 'CLO', 'CMI', 'CRWD',
    'DANDY', 'DASD', 'DDK', 'DEEP', 'DIGI', 'DLDSS', 'DMM', 'DOCP', 'DPMI', 'DPSH', 'DSS',
    'DVAJ',
    'EBOD', 'ECB', 'EDGD', 'EKDV', 'EMRD', 'ENCODE', 'EYAN',
    'FCDC', 'FSDSS', 'FSD', 'FTKD',
    'GAS', 'GDTM', 'GENM', 'GNAX', 'GNE', 'GS', 'GVH',
    'HAG', 'HANB', 'HAR', 'HAVD', 'HEYZO', 'HMN', 'HODV', 'HUNT',
    'IENF', 'IESP', 'IKU', 'IMB', 'IPX', 'IPZ', 'IQQQ', 'ISRD',
    'JAV', 'JFB', 'JUL',
    'KAGP', 'KAI', 'KBI', 'KDMI', 'KIR', 'KMHRS', 'KTRA',
    'LULU', 'LXVS',
    'MADM', 'MANE', 'MCSR', 'MEYD', 'MFC', 'MFOD', 'MIAE', 'MIDE', 'MIDV', 'MIGD', 'MIAA', 'MIAB', 'MISM', 'MIST', 'MIUM', 'MIZD', 'MKMP', 'MMKZ', 'MNYG', 'MOGI', 'MOND', 'Mosaic', 'MRHP', 'MRE', 'MRSS', 'MST', 'MTALL', 'MUKC', 'MURE', 'MVSD', 'MXGS',
    'NACR', 'NAGL', 'NASH', 'NBB', 'NEXUS', 'NGOD', 'NHDTB', 'NHMS', 'NIMA', 'NKKD', 'NOA', 'NPS', 'NTRD', 'NUD',
    'OAE', 'OBA', 'OBOK', 'OIGS', 'ONEZ', 'OREB', 'OREC', 'OREX', 'ORWK',
    'Paco', 'PAIO', 'PARM', 'PBD', 'PCHN', 'PD', 'PEP', 'PGD', 'PHE', 'PHK', 'PIYO', 'PKPD', 'PLA', 'PMV', 'PNME', 'PONDO', 'PPPE', 'PPPD', 'PRBY', 'PRED', 'PRIN', 'PZE',
    'RAW', 'REAL', 'REBD', 'REXD', 'RKI', 'RM', 'RUSHE',
    'S2M', 'SACE', 'SAIT', 'SAMA', 'SAVR', 'SBW', 'SDAB', 'SDDE', 'SDMF', 'SDMM', 'SDMUA', 'SDN', 'SGA', 'SHK', 'SHMO', 'SIVR', 'SKJK', 'SKMJ', 'SLN', 'SM', 'SMAC', 'SMA', 'SMD', 'SMDV', 'SMM', 'SMP', 'SNN', 'SNTM', 'SOAN', 'SONE', 'SPRO', 'SQTE', 'SRMC', 'SSNI', 'SSIS', 'STAR', 'STARS', 'STCV', 'STKO', 'SUJI', 'SUPR', 'SW', 'SYBI', 'SYKH', 'SYKJ', 'SYK',
    'T28', 'TAM', 'TBD', 'TDMN', 'TDP', 'TEK', 'TEN', 'TIC', 'TKB', 'TMRD', 'TNN', 'TOEN', 'TOMN', 'TPP', 'TRUM', 'TSN', 'TSU', 'TTTV', 'TYOD',
    'T',
    'UMD', 'USBA', 'USSE',
    'VAGU', 'VEMA', 'VENUS', 'VDD', 'VFC', 'VIT', 'VRTM',
    'WANZ', 'WKD', 'WPE',
    'YST',
    'ZEX'
  ].map(p => p.toUpperCase());

  // 【2026-09-25 取证补齐】以下前缀此前缺席白名单 ⇒ extractAvId 返 confidence='low'
  // ⇒ searchMovie 在联网之前就直接 return null（见下方「低置信度番号不进行网络刮削」）。
  // 实测用户库 72 条「标题只剩番号」的影片里 69 条死于此：MIMK 13 / URE 8 / OFJE 5 /
  // WAAA 4 / JUR 4 / ABF 3 / SNIS 2 / MIDA 2 / OFES 2 / RHTS 2；TPRO、TYSF 各 1
  // （这两条置信度本就为高，属源站未收录，加前缀无副作用）。
  // 误配风险由「结果番号须与搜索番号完全一致」把关，白名单只需保证前缀形似番号。
  validPrefixes.push(
    'ABF', 'JUR', 'MIDA', 'MIMK', 'OFES', 'OFJE', 'RHTS',
    'SNIS', 'TPRO', 'TYSF', 'URE', 'WAAA'
  );

  // 【2026-09-25 round27 二次补齐】「一键重刮 41 条全失败」里 18 条死于此：
  // APAK / DASS / CAWD / DVMM / CJOD / ROYD / FNS / PPT / PPX / VGD / GVG / HOMA /
  // FOCS / MUDR —— 全部是真实厂牌，只因白名单没写就判 confidence='low'。
  validPrefixes.push(
    'APAK', 'CAWD', 'CJOD', 'DASS', 'DVMM', 'FNS', 'FOCS', 'GVG',
    'HOMA', 'MUDR', 'PPX', 'PPT', 'ROYD', 'VGD'
  );

  // 优化正则：1‑8位字母 + 可选1‑2位数字段（兼容 T28-650）+ 可选空格/横杠 + 3‑6位数字（兼容 T-38030、DVAJ 725）
  // 例如：SSIS-123 / T-38030 / T28-650 / DVAJ 725
  const match = name.match(/([A-Za-z]{1,8})\s*(\d{1,2})?\s*-?\s*(\d{3,6})/);
  if (match) {
    const prefixPart = match[1].toUpperCase();
    const num1 = match[2] || '';
    const num2 = match[3];
    // 前缀 = 字母段 + 短数字段（T28-650 → 前缀 T28；T-38030 → 前缀 T；DVAJ 725 → 前缀 DVAJ）
    const realPrefix = prefixPart + num1;

    // 验证前缀是否在白名单中（单字母前缀如 T 仅限白名单内，避免误匹配）
    const isValidPrefix = realPrefix.length === 1
      ? validPrefixes.includes(realPrefix)
      : validPrefixes.some(p => p === realPrefix || p.startsWith(realPrefix) || realPrefix.startsWith(p));

    // 统一使用普通 ASCII 连字符（与数据库存量数据及前端搜索输入保持一致）
    return {
      avid: `${realPrefix}-${num2}`,
      prefix: realPrefix,
      num: num2,
      confidence: isValidPrefix ? 'high' : 'low'
    };
  }
  return null;
}

/**
 * 文件名是否**以**标准番号开头（`APAK-284(1).mp4` / `DASS-683 何かのタイトル.mp4`）。
 * 这类串里番号的位置唯一、几乎没有误判空间。
 */
const LEADING_AVID_RE = /^[\[\(【\s]*([A-Za-z]{2,8})\s*-?\s*(\d{2,6})(?![0-9])/;
function hasLeadingAvid(filename) {
  const name = String(filename || '').replace(/\.[^.]+$/, '');
  return LEADING_AVID_RE.test(name);
}

/**
 * TMDB搜索
 */
async function searchFromTMDB(name) {
  try {
    const url = new URL(`${TMDB_BASE}/search/movie`);
    url.searchParams.set('api_key', config.tmdbApiKey);
    url.searchParams.set('query', name);
    url.searchParams.set('language', 'zh‑CN');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TMDB_TIMEOUT);
    const res = await fetch(url.toString(), { signal: ctrl.signal });
    clearTimeout(timer);

    const data = await res.json();
    return data.results?.[0] || null;
  } catch (e) {
    console.log('[TMDB搜索异常]', e.message);
    return null;
  }
}

/**
 * 内容库（漫画/小说）搜索词候选。
 * 章节型文件（001：预告-日月同错.pdf / 1.epub）文件名本身搜不中，
 * 真正的系列名/书名在库根下的祖先目录里（G:\kmoe_manga\<系列>\<子目录>\xx.pdf）。
 * 候选顺序：文件名清洗 → 文件名剥章节号 → 祖先目录名（浅→深，各带剥卷号变体）。
 */
function contentKeywordCandidates(fileName, filePath, type) {
    const cands = [];
    const push = (k) => {
        k = String(k || '').replace(/\s+/g, ' ').trim();
        if (k && k.length >= 2 && !cands.includes(k)) cands.push(k);
    };
    const cleanText = (s) => String(s || '')
        .replace(/\.[^.]+$/, '')
        .replace(/\[.*?\]/g, ' ')
        .replace(/\(.*?\)/g, ' ')
        .replace(/【.*?】/g, ' ')
        .replace(/(epub|mobi|pdf|txt|zip|rar|cbz|cbr|azw3|全一冊|全一册|第\s*[\d一二三四五六七八九十百]+\s*[話话回卷章节]|汉化组|自购|单话版|漢化|汉化|简中|繁中|連載|连载)/gi, ' ')
        .replace(/[！？♥〜～\uFF01\uFF1F：:、·]/g, ' ')
        .replace(/[-_.]/g, ' ');
    const fromFile = cleanText(fileName);
    push(fromFile);
    // 「001 预告 日月同错」→ 剥掉行首章节号
    push(fromFile.replace(/^\s*\d+(?:\.\d+)?\s*/, ''));
    // 祖先目录：相对库根，浅层优先（kmoe_manga\日月同错\单话版\xx.pdf → 先试 日月同错）
    try {
        const roots = (type === 'comic' ? config.comicFolders : config.novelFolders) || [];
        for (const root of roots) {
            const rel = path.relative(root, path.dirname(String(filePath || '')));
            if (!rel || rel.startsWith('..')) continue;
            const segs = rel.split(/[\\/]+/).filter(Boolean);
            for (const seg of segs) {
                const c = cleanText(seg);
                push(c);
                // 「这个恋爱喜剧有获得幸福的义务 1」→ 剥掉尾部卷号
                push(c.replace(/\s+\d+(?:\.\d+)?\s*$/, ''));
            }
        }
    } catch (e) { /* 路径异常忽略 */ }
    return cands;
}

/**
 * kmoe 漫画搜索封装（按库硬分流使用）
 * 返回与 searchMovie 一致的结构
 */
async function searchFromKmoe(fileName, filePath) {
    if (!config.sources?.kmoe?.enabled) {
        console.log('[kmoe] 数据源未开启，跳过漫画刮削');
        return null;
    }
    const cands = contentKeywordCandidates(fileName, filePath, 'comic');
    if (!cands.length) return null;
    const crawler = new KmoeCrawler(config.sources?.kmoe || {});

    for (const keyword of cands.slice(0, 4)) {
        console.log(`[kmoe搜索] 文件名: ${fileName}`);
        console.log(`[kmoe搜索] 关键词: ${keyword}`);

        try {
            const list = await crawler.search(keyword);
            if (!Array.isArray(list) || list.length === 0) {
                console.log('[kmoe] 未检索到结果，换下一个关键词');
                continue;
            }

            const first = list[0];
            const detail = await crawler.getDetail(first.url);
            const title = detail?.title || first.title;
            const cover = detail?.cover || first.cover || '';

            return {
                title: title || keyword,
                originalTitle: title || '',
                overview: detail?.intro || '',
                releaseDate: '',
                cover,
                genres: detail?.category ? [detail.category] : [],
                author: detail?.author || first.author || '',
                source: 'kmoe'
            };
        } catch (e) {
            console.log(`[kmoe搜索] 异常: ${e.message}`);
        }
    }
    return null;
}

/**
 * zlibrary 小说搜索封装（按库硬分流使用）
 */
async function searchFromZlibrary(fileName, filePath, extraKeywords) {
    if (!config.sources?.zlibrary?.enabled) {
        console.log('[zlibrary] 数据源未开启，跳过小说刮削');
        return null;
    }
    try {
        const crawler = new ZLibraryCrawler(config.sources?.zlibrary || {});
        // 文件名搜不中时逐个换候选（书名常在祖先目录里：zlibrary_novel\<书名>\epub\1.epub）
        const cands = [];
        /* ★ 库里的书名比文件名更权威（2026-12-20）：
           文件名常是「01.epub」这种章名，或带 (z-library.sk, 1lib.sk) 的源站后缀，
           拿它去搜会命中**另一本书**——实测批量补全里有 38 条因此被判「标题与本片不符」。
           所以把数据库里的书名/清洗名排在候选最前面。 */
        for (const k of (extraKeywords || [])) {
            const v = String(k || '').replace(/\s+/g, ' ').trim();
            if (v && v.length >= 2 && !cands.includes(v)) cands.push(v);
        }
        for (const c of contentKeywordCandidates(fileName, filePath, 'novel')) {
            if (!cands.includes(c)) cands.push(c);
        }
        let detail = null;
        for (const kw of (cands.length ? cands : ['']).slice(0, 5)) {
            detail = await crawler.searchByFileName(kw || fileName);
            if (detail) break;
            console.log('[zlibrary] 未检索到结果，换下一个关键词');
        }
        if (!detail) {
            return null;
        }
        return {
            title: detail.title || '',
            originalTitle: '',
            overview: detail.description || '',
            releaseDate: '',
            cover: detail.cover || '',
            genres: [],
            author: detail.author || '',
            source: 'zlibrary'
        };
    } catch (e) {
        console.log(`[zlibrary搜索] 异常: ${e.message}`);
        return null;
    }
}

/**
 * 统一搜索入口：按库类型硬分流
 * @param {string} cleanName 清洗后的名称
 * @param {string} fileName 原始文件名
 * @param {string} [type] 库类型：jav / anime / comic / novel。不传时保留旧逻辑（按文件名猜测）
 * @param {string} [filePath] 原始路径（动漫库用于「文件名无信息时取父文件夹名当标题」）
 */
async function searchMovie(cleanName, fileName, type, filePath) {
  // ========== 按库硬分流 ==========
  if (type === 'anime') {
    const animeKey = animeSearchKey(fileName, filePath);
    console.log(`[动漫搜索]清洗后关键词:${animeKey || '(空，放弃)'}`);
    if (!animeKey) return null;

    const { simScore, norm } = require('./crawler/title-match');
    const qn = norm(animeKey);
    /**
     * 相关性闸门：各源的「自己挑的那个结果」并不可信
     * （实测 hanime 搜「高潮股長」会返回 `[neNeG] HJM`，完全无关）。
     * 宁可不出封面（前端会提示手动上传 / 用视频截帧），也绝不写一张错图。
     */
    const gate = (r, srcName) => {
      if (!r || !r.cover) return null;
      const s = simScore(r.title || '', qn);
      if (s < 0.5) {
        console.log(`[相关性] 拒绝 ${srcName} 的「${r.title}」（相关度 ${s.toFixed(2)}，与文件名不符）`);
        return null;
      }
      return r;
    };

    // ===== 第一源：AniList（JSON 接口，无需浏览器，不受 CF 影响，isAdult 能拿里番）=====
    // 旧顺序是 hanime→91动漫，两个源一个被 Cloudflare 403 拦死、一个抓错了页面，
    // 结果就是「动漫库一个封面都刮不到」。AniList 实测命中率最高，放最前面。
    if (config.sources?.anilist?.enabled !== false) {
      const alResult = gate(await searchAniListByName(animeKey), 'AniList');
      if (alResult) {
        console.log('[AniList]命中（官方竖版海报）:', alResult.title);
        const norm = normalizeResult(alResult, 'anilist', null);
        /* round142：AniList 的 coverImage 是官方竖版海报（实测 460×651 / ratio≈0.71），
           与库里已有的 42 条竖版样式一致。显式标记，让上层知道「这张是对的素材类型」。 */
        norm.posterAspect = 'portrait';
        norm._extra = Object.assign({}, norm._extra, { posterAspect: 'portrait' });
        return norm;
      }
      console.log('[AniList]未检索到结果，继续下一源');
    }

    // ===== 第二源：FANZA 官方 API（里番动画的官方封面源）=====
    // 实测：DMM 的 GraphQL（dmm.js）只索引真人 AV 目录，里番厂商名全部 0 条；
    // 网页又对非日本 IP 区域封锁。唯一官方能拿里番封面的入口就是这个アフィリエイト API。
    // 没配 api_id/affiliate_id 时 available() 返回 false，静默跳过。
    if (fanzaAvailable()) {
      const fzResult = gate(await searchFanzaByName(animeKey, { floor: 'anime' }), 'FANZA');
      if (fzResult) {
        console.log('[FANZA]命中:', fzResult.title);
        return normalizeResult(fzResult, 'fanza', null);
      }
      console.log('[FANZA]未检索到结果，换 91动漫');
    }

    // ===== 第三源：91动漫（里番，走 /api/search?q= JSON 接口）=====
    if (config.sources?.dongman?.enabled) {
      const dmResult = gate(await searchDongmanByName(animeKey), '91动漫');
      if (dmResult) {
        console.log('[91动漫]命中:', dmResult.title);
        return normalizeResult(dmResult, 'hanime', null);
      }
      console.log('[91动漫]未检索到结果，换 hanime');
    }

    // ===== 第四源：hanime1.me（最后兜底）=====
    /* round142：派单重排。用户要的是**竖版官方海报**（460×651，AniList 那种），
     * 而 hanime 只能给 640×360 的**横版视频截图** —— 两者是不同素材，混用会让
     * 同一个库里一半竖版一半横版，观感很差。所以：
     *   · AniList / FANZA / 91动漫 都失败后才轮到 hanime；
     *   · 命中的结果显式标记 posterAspect='landscape'、source='hanime'，
     *     由上层决定「宁缺勿错」（默认就不写库，见 ingest-ensure 的竖版校验）。
     * 另外 hanime 依赖真实浏览器过 Cloudflare，见下方提示文案。 */
    if (config.sources?.hanime?.enabled) {
      const hanimeResult = gate(await searchHanimeByName(animeKey), 'hanime');
      if (hanimeResult) {
        console.log('[hanime]命中（横版截图，非官方竖版海报）:', hanimeResult.title);
        const norm = normalizeResult(hanimeResult, 'hanime', null);
        // 标记素材形态，供上层「只收竖版」策略判断
        norm.posterAspect = 'landscape';
        norm._extra = Object.assign({}, norm._extra, {
          posterAspect: 'landscape',
          note: 'hanime 只提供 640×360 视频截图；竖版海报请优先用 AniList'
        });
        return norm;
      }
      console.log('[hanime]未检索到结果');
      console.log('[hanime]⚠️ 该源需要真实浏览器（ego-lite 或有头 Chrome）才能过 Cloudflare；'
        + '无头模式会被拦，且不会自动降级出图');
    }
    return null;
  }

  if (type === 'comic') {
    const comicResult = await searchFromKmoe(fileName, filePath);
    if (comicResult) {
      return normalizeResult(comicResult, 'kmoe', null);
    }
    return null;
  }

  // ========== 影视库（round34）：TMDB 主源 + 豆瓣备用 ==========
  if (type === 'film') {
    const filmResult = await searchFilmByName(cleanName, fileName);
    // film-scraper 直接返回归一化结构，不再过 normalizeResult
    return filmResult;
  }

  // ========== 动漫库（round34，普通向）：AniList(isAdult:false) 主源 + Bangumi 备源 ==========
  if (type === 'cartoon') {
    // 关键词：cleanCartoonName 会智能去掉字幕组组名（组名会污染 AniList/Bangumi 全文检索），
    // 空了再退到现有 animeSearchKey（取父文件夹名）逻辑。
    const cartoonKey = cleanCartoonName(fileName) || animeSearchKey(fileName, filePath) || cleanName;
    console.log(`[动漫搜索]清洗后关键词:${cartoonKey || '(空，放弃)'}`);
    if (!cartoonKey) return null;

    const { simScore, norm } = require('./crawler/title-match');
    const qn = norm(cartoonKey);
    const gate = (r, srcName) => {
      if (!r || !r.cover) return null;
      const s = simScore(r.title || '', qn);
      if (s < 0.5) {
        console.log(`[相关性] 拒绝 ${srcName} 的「${r.title}」（相关度 ${s.toFixed(2)}，与文件名不符）`);
        return null;
      }
      return r;
    };

    // 第一源：AniList 普通向（isAdult:false —— 与里番库的关键区别）
    if (config.sources?.anilist?.enabled !== false) {
      const alResult = gate(await searchAniListByName(cartoonKey, { isAdult: false }), 'AniList普通向');
      if (alResult) {
        console.log('[AniList普通向]命中:', alResult.title);
        return normalizeResult(alResult, 'anilist', null);
      }
      console.log('[AniList普通向]未检索到结果，换 Bangumi');
    }

    // 第二源：Bangumi（bgm.tv 官方 API，中文条目名，免 key）
    if (config.sources?.bangumi?.enabled !== false) {
      const bgmResult = await searchCartoonByName(cartoonKey, fileName);
      if (bgmResult) {
        return bgmResult;   // 已是归一化结构
      }
    }
    return null;
  }

  if (type === 'novel') {
    // 书名优先：cleanName 是库里清洗过的书名，比文件名字符串更接近 zlibrary 的条目名
    const novelResult = await searchFromZlibrary(fileName, filePath, [cleanName]);
    if (novelResult) {
      return normalizeResult(novelResult, 'zlibrary', null);
    }
    return null;
  }

  // ========== 兼容旧调用（type 未传）：保留 hanime 文件名猜测 ==========
  if (!type && isHanimeAnime(fileName)) {
    if (!config.sources?.hanime?.enabled) {
      console.log('[hanime] 数据源未开启，跳过刮削');
      return null;
    }
    const hanimeSearchKey = cleanHanimeName(fileName);
    console.log(`[hanime搜索]原始文件名:${fileName}`);
    console.log(`[hanime搜索]清洗后关键词:${hanimeSearchKey}`);
    const hanimeResult = await searchHanimeByName(hanimeSearchKey);
    if (hanimeResult) {
      return normalizeResult(hanimeResult, 'hanime', null);
    } else {
      console.log('[hanime爬虫]未检索到结果');
      return null;
    }
  }

  const priority = config.scraper?.sourcePriority || ['jav321', 'javbus', 'javdb', 'tmdb'];
  const avidResult = extractAvId(fileName);
  const avid = avidResult?.avid || null;
  const avidConfidence = avidResult?.confidence || 'low';

  /* ★ 2026-09-25 round27：低置信度闸门放宽（原来一律 return null）
   *
   * 原逻辑：不在硬编码白名单里 ⇒ confidence='low' ⇒ **联网之前**直接放弃。
   * 实测代价：用户库 APAK/DASS/CAWD/DVMM/CJOD/ROYD/FNS/PPT/PPX/VGD/GVG/HOMA/FOCS/MUDR
   * 等真实厂牌全缺席，18 条片子永远「重新刮削失败」，用户体感是「点了 100 次一次都没成功」。
   * 白名单打补丁治标不治本（本文件已经补过两轮）。
   *
   * 误配风险本来也不靠这道闸门兜：下方有「结果番号必须与搜索番号完全一致」的硬校验，
   * 且各家 search 都是**按番号精确检索**。所以最坏结果只是「没搜到 = 维持现状」。
   * 折中：只放行「文件名以标准番号开头」的情况（位置唯一、误判空间小）；
   * 番号夹在中间/末尾的（`xxx_12345_HD.mp4` 这类）维持跳过。
   */
  if (avid && avidConfidence === 'low' && !hasLeadingAvid(fileName)) {
    console.log(`[刮削] 番号 ${avid} 置信度低且不在开头，跳过网络刮削`);
    return null;
  }
  if (avid && avidConfidence === 'low') {
    console.log(`[刮削] 番号 ${avid} 置信度低但位于文件名开头，放行尝试（结果仍按番号精确校验）`);
  }

  for (const source of priority) {
    try {
      // 检查源是否启用
      const srcConfig = config.sources?.[source];
      if (srcConfig && srcConfig.enabled === false) continue;

      let result = null;

      switch (source) {
        case 'jav321':
          if (avid) result = await searchJav321ByAvid(avid);
          break;
        case 'javbus':
          if (avid) result = await searchJavBusByAvid(avid);
          break;
        case 'javdb':
          if (avid) result = await searchJavDBByAvid(avid);
          break;
        case 'dmm':
          if (avid) result = await searchDmmByAvid(avid);
          break;
        case 'd2pass':
          if (avid) result = await searchD2PassByAvid(avid);
          break;
        case 'heyzo':
          if (avid) result = await searchHeyzoByAvid(avid);
          break;
        case 'fc2':
          if (avid) result = await searchFc2ByAvid(avid);
          break;
        case 'avsox':
          if (avid) result = await searchAvsoxByAvid(avid);
          break;
        case 'netflav':
          if (avid) result = await searchNetflavByAvid(avid);
          break;
        case 'onejav':
          if (avid) result = await searchOnejavByAvid(avid);
          break;
        case 'javcl':
          if (avid) result = await searchJavclByAvid(avid);
          break;
        case 'jable':
          if (avid) result = await searchJableByAvid(avid);
          break;
        case 'javmenu':
          if (avid) result = await searchJavmenuByAvid(avid);
          break;
        case 'tmdb':
          result = await searchFromTMDB(cleanName);
          break;
        default:
          continue;
      }

      if (result) {
        // 验证搜索结果的番号是否匹配
        if (avid && result.num) {
          const resultAvid = result.num.toUpperCase().replace(/[^A-Z0-9]/gi, '');
          const searchAvid = avid.toUpperCase().replace(/[^A-Z0-9]/gi, '');
          if (resultAvid !== searchAvid) {
            console.log(`[刮削] ${source} 结果番号不匹配: 搜索 ${avid} vs 结果 ${result.num}，跳过`);
            continue;
          }
        }

        // 【2026-09-22】字段补全：第一个命中的源往往字段不全
        // （实测 jav321 有封面但常常缺导演/发行商/系列）。
        // 在拿到封面之后，再问一圈其它源，只把「空着的」字段补上，
        // 封面/标题一律保留首个命中源的，避免横生枝节。
        if (avid) {
          await enrichMissingFields(result, avid, source);
        }

        // 统一格式转换
        return normalizeResult(result, source, avid);
      }

      // 请求间隔
      await new Promise(r => setTimeout(r, config.network?.requestInterval || 1000));

    } catch (e) {
      console.log(`[刮削] ${source} 失败:`, e.message);
      continue;
    }
  }

  return null;
}

/**
 * 统一各数据源返回格式
 */
function normalizeResult(result, source, avid) {
  // hanime 格式分支
  if (source === 'hanime') {
    return {
      title: result.title || '',
      original_title: result.originalTitle || result.title || '',
      overview: result.overview || '',
      release_date: result.releaseDate || '',
      poster_path: result.cover || '',
      origin_country: ['JP'],
      genres: result.genres?.map(g => ({ name: g })) || [],
      _extra: {
        avid: null,
        source: 'hanime',
        actress: result.actress || [],
        genres: result.genres || [],
        duration: result.duration || 0,
        director: result.director || '',
        producer: '',
        publisher: '',
        serial: '',
        score: result.score || 0,
        sampleImages: result.sampleImages || [],
        detailUrl: result.detailUrl || ''
      }
    }
  }

  // TMDB 格式
  if (source === 'tmdb') {
    return {
      title: result.title || '',
      original_title: result.original_title || '',
      overview: result.overview || '',
      release_date: result.release_date || '',
      poster_path: result.poster_path || '',
      origin_country: result.origin_country || [],
      genres: result.genre_ids?.map(id => ({ name: String(id) })) || [],
      _extra: {
        avid,
        source: 'tmdb',
        actress: [],
        genres: [],
        duration: 0,
        director: '',
        producer: '',
        publisher: '',
        serial: '',
        score: 0
      }
    };
  }

  // JAV 站点统一格式
  return {
    title: result.title || '',
    original_title: result.originalTitle || result.title || '',
    overview: result.overview || '',
    release_date: result.releaseDate || '',
    poster_path: result.cover || '',
    origin_country: ['JP'],
    genres: result.genres?.map(g => ({ name: g })) || [],
    _extra: {
      avid,
      source: result.source || source,
      actress: result.actress || [],
      // 演员头像（javbus 影片页自带，零额外请求）
      actressAvatars: result.actressAvatars || [],
      genres: result.genres || [],
      duration: result.duration || 0,
      director: result.director || '',
      producer: result.producer || result.author || '',
      publisher: result.publisher || '',
      serial: result.serial || '',
      score: result.score || 0,
      sampleImages: result.sampleImages || [],
      detailUrl: result.detailUrl || ''
    }
  };
}

/**
 * 字段补全：首个命中源经常字段不全，再问几个源把空字段补齐
 * ------------------------------------------------------------------
 * 原则：
 *  - 只补空，不覆盖已有值（首个源的主字段优先）
 *  - 绝不动 cover / title（封面和标题必须来自同一个源，否则图文错配）
 *  - 只对「有番号的 JAV」生效，且最多再问 3 个源，控制耗时
 *  - 任一源失败都不影响主流程
 * @param {Object} result 首个源的结果（会被就地补全）
 * @param {string} avid
 * @param {string} fromSource 已经用过的源，跳过不再问
 */
/* round143：把 dmm 提到 javdb 之前。
 * javdb 的搜索页一律跳「登入 | JavDB」（实测 + 日志里每次都是「未找到番号」），
 * 排在前面只会白等一轮重试；而 dmm 是唯一能稳定给出简介的源。 */
const ENRICH_SOURCES = ['javbus', 'jav321', 'dmm', 'javdb'];
/* round143：把 overview 加进补全字段。
 * 起因（实测）：javbus 详情页**根本没有简介区块**（只有識別碼/日期/長度/導演/製作商/
 * 發行商/系列/類別/演員），javdb 搜索页则一律跳「登入 | JavDB」，两家都给不出简介；
 * 而 dmm.js 的 description 一直是对的（HUNTC-603 实测 324 字、SSIS-001 199 字）。
 * 此前 ENRICH_FIELDS 没有 overview ⇒ 补全循环"没有缺失项"直接早退，DMM 永远轮不到，
 * 库里 1930 条 jav 只有 151 条有简介，且 100% 来自 local-nfo，网络来源 0 条。 */
const ENRICH_FIELDS = ['director', 'producer', 'publisher', 'serial', 'releaseDate', 'overview'];

async function enrichMissingFields(result, avid, fromSource) {
  try {
    // 哪些字段是空的？
    const need = ENRICH_FIELDS.filter(f => !result[f]);
    // 类型/标签也算空缺项（genres 为空数组同样需要补）
    const needGenres = !result.genres || result.genres.length === 0;
    // 【round47】女优缺失也算空缺项 —— 此前早退判断漏了它：
    // 首源给了导演/片商等但没给女优时，整个补全循环被跳过，女优永远空着。
    const needActress = !result.actress || result.actress.length === 0;
    // 【2026-09-25 round27】标题同样算「缺」：首个命中源给的标题常常只是番号。
    // 原设计是「绝不动 title」（防跨源图文错配），但这里所有候选源用的都是
    // **同一个番号**（进入本函数前已校验番号完全一致），所以采纳其它源的标题是安全的。
    // 实测 17 条「重刮成功但标题仍是番号」全部卡在这里。
    const titleMissing = () => !result.title || titleIsCodeOnly(result.title);
    if (need.length === 0 && !needGenres && !needActress && !titleMissing()) return;

    const candidates = ENRICH_SOURCES.filter(s => s !== fromSource && config.sources?.[s]?.enabled !== false);
    let asked = 0;

    for (const src of candidates) {
      if (asked >= 3) break;
      // 问之前再看一眼还缺不缺，缺的都补上就可以收工
      const stillNeed = ENRICH_FIELDS.filter(f => !result[f]);
      const stillNeedGenres = !(result.genres && result.genres.length);
      const stillNeedActress = !(result.actress && result.actress.length);
      if (stillNeed.length === 0 && !stillNeedGenres && !stillNeedActress && !titleMissing()) break;
      asked++;

      try {
        let extra = null;
        if (src === 'javbus') extra = await searchJavBusByAvid(avid);
        else if (src === 'javdb') extra = await searchJavDBByAvid(avid);
        else if (src === 'jav321') extra = await searchJav321ByAvid(avid);
        else if (src === 'dmm') extra = await searchDmmByAvid(avid);
        if (!extra) continue;

        // 番号一致才敢用（javdb/javbus 返回对象里没有统一 num，此处以能搜到同番号为准）
        let filled = [];
        for (const f of stillNeed) {
          if (extra[f]) { result[f] = extra[f]; filled.push(f); }
        }
        // 标题：仅当当前是空/纯番号时采纳其它源的真实标题；已有真标题则绝不动
        if (titleMissing() && extra.title && !titleIsCodeOnly(extra.title)) {
          result.title = extra.title;
          filled.push('title');
        }
        if ((!result.genres || !result.genres.length) && extra.genres?.length) {
          result.genres = extra.genres;
          filled.push('genres');
        }
        // 演员：主源没给全时也补（只加不覆盖）
        if ((!result.actress || !result.actress.length) && extra.actress?.length) {
          result.actress = extra.actress;
          filled.push('actress');
        }
        // 演员头像：谁有就用谁的（javbus 才有）
        if ((!result.actressAvatars || !result.actressAvatars.length) && extra.actressAvatars?.length) {
          result.actressAvatars = extra.actressAvatars;
          filled.push('actressAvatars');
        }
        // 样本图
        if ((!result.sampleImages || !result.sampleImages.length) && extra.sampleImages?.length) {
          result.sampleImages = extra.sampleImages;
        }
        if (filled.length) {
          console.log(`[字段补全] ${avid} ← ${src}: ${filled.join(', ')}`);
        }
      } catch (e) {
        // 补全失败无所谓
      }
      await new Promise(r => setTimeout(r, config.network?.requestInterval || 800));
    }
  } catch (e) {
    // 补全过程整体异常也不影响主流程
  }
}

/**
 * 下载海报到本地缓存（支持去重：相同URL只下载一次）
 * 返回缓存的文件名
 */
async function downloadPoster(posterUrl, savePath) {
  if (!posterUrl) throw new Error('海报地址为空');

  // 先检查是否已经缓存了（去重）
  const cacheName = getPosterCacheName(posterUrl);
  if (cacheName) {
    const cachePath = path.join(POSTER_CACHE_DIR, cacheName);
    if (fs.existsSync(cachePath)) {
      // 已经缓存了，直接复制到目标路径
      try {
        fs.copyFileSync(cachePath, savePath);
        return cacheName;
      } catch (e) {
        // 复制失败，继续下载
      }
    }
  }

  const { downloadImage } = require('./crawler/base');
  const fullUrl = posterUrl.startsWith('http') ? posterUrl : POSTER_BASE + posterUrl;

  // 根据域名选择 referer
  // ⚠️ javbus 对 Referer 极其挑剔：必须是带**结尾斜杠**的站点根（`https://www.javbus.com/`），
  //    少了那个斜杠一律 403（实测：`.../com` → 403，`.../com/` → 200）。
  let referer = '';
  const withSlash = (u) => (u || '').replace(/\/+$/, '') + '/';
  if (posterUrl.includes('javbus')) referer = withSlash(config.sources?.javbus?.baseUrl || 'https://www.javbus.com');
  if (posterUrl.includes('javdb')) referer = config.sources?.javdb?.baseUrl || 'shturl.cc/vIPYOk0';
  if (posterUrl.includes('jav321')) referer = config.sources?.jav321?.baseUrl || 'https://www.jav321.com';
  if (posterUrl.includes('dmm.co.jp')) referer = 'https://www.dmm.co.jp/';
  if (posterUrl.includes('1pondo')) referer = 'https://www.1pondo.tv/';
  if (posterUrl.includes('caribbeancom')) referer = 'shturl.cc/XblISxDiU1CoUAzZIjX';
  if (posterUrl.includes('10musume')) referer = 'shturl.cc/r1IbqDc5A9gLQ7Z';
  if (posterUrl.includes('heyzo')) referer = 'https://www.heyzo.com/';
  if (posterUrl.includes('javten')) referer = config.sources?.fc2?.mirror || 'shturl.cc/ZZjh4V78';
  if (posterUrl.includes('avsox')) referer = config.sources?.avsox?.mirror || 'https://avsox.click';
  if (posterUrl.includes('hanime')) referer = config.sources?.hanime?.baseUrl || 'shturl.cc/ERyRKemx';
  /* round141：hanime 的封面实际托管在 vdownload.hembed.com（签名 URL），
     域名里根本没有 "hanime" 字样 —— 上一行的规则命中不了，referer 会落空。
     实测该图片 CDN 不校验 referer，但带上站点根更稳（部分镜像会查）。 */
  if (posterUrl.includes('hembed.com')) referer = withSlash(config.sources?.hanime?.baseUrl || 'https://hanime1.me');
  if (posterUrl.includes('anilist')) referer = 'https://anilist.co/';
  if (posterUrl.includes('tuafjz.cn') || posterUrl.includes('iffuglfyc')) referer = withSlash(config.sources?.dongman?.baseUrl || 'https://91dongman.net');
  if (posterUrl.includes('moex.ink') || posterUrl.includes('kmimg')) referer = config.sources?.kmoe?.baseUrl || 'https://kzo.moe';

  // 兜底：如果上面的规则没命中，但图片来源是 javbus 的图片路径（/pics/...），也补上带斜杠的 referer
  if (!referer && /\/pics\//.test(posterUrl)) referer = withSlash(config.sources?.javbus?.baseUrl || 'https://www.javbus.com');

  let result;
  try {
    result = await downloadImage(fullUrl, savePath, referer);
  } catch (e) {
    // 代理/防盗链失败时的兜底：改用直连 + 浏览器UA + 以图片站自身域为 Referer 再试一次
    console.log(`[海报下载] 代理路径失败(${e.message})，尝试直连兜底: ${fullUrl.slice(0, 60)}`);
    const origin = (() => { try { return new URL(fullUrl).origin; } catch (x) { return ''; } })();
    const r = await fetch(fullUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Referer': referer || (origin ? origin + '/' : '')
      },
      signal: AbortSignal.timeout(20000)
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const arr = await r.arrayBuffer();
    // ★ 同样要过「是不是真图片」这一关：91动漫 图床返回的是 AES-CBC 密文，
    //   不校验就落盘 -> 前端白框（历史事故）。这里能解密就解密，不能就丢掉。
    const { ensureRealImage } = require('./crawler/image-guard');
    const realBuf = ensureRealImage(Buffer.from(arr));
    if (!realBuf) throw new Error(`兜底路径返回的不是图片（${arr.byteLength}B，加密或防盗链页）`);
    const dir = path.dirname(savePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(savePath, realBuf);
    result = savePath;   // ★ 原代码漏了这句，走兜底成功时函数返回 undefined
  }

  // 下载成功后，保存一份到缓存（去重用）
  if (cacheName && fs.existsSync(savePath)) {
    try {
      const cachePath = path.join(POSTER_CACHE_DIR, cacheName);
      if (!fs.existsSync(cachePath)) {
        fs.copyFileSync(savePath, cachePath);
      }
    } catch (e) {
      // 缓存失败不影响主流程
    }
  }

  return result;
}

/**
 * 搜索番号的所有可用海报（用于手动更换海报）
 * 改动：按库类型硬分流（type：jav/anime/comic/novel）；不传时保留文件名猜测兼容旧调用
 */
async function searchAllPosters(avid, cleanName, fileName, type, filePath) {
  // 增加兜底，undefined/空值转为空字符串
  fileName = fileName ?? "";
  const results = [];
  // 预览统一走本站代理：图床普遍防盗链/被墙，浏览器直连必破图（javbus/javdb 实测）
  const proxyDisplay = (u) => '/api/movie/poster/proxy?url=' + encodeURIComponent(u);

  // ===== 动漫库 → AniList / 91动漫 / hanime =====
  if (type === 'anime' || (!type && isHanimeAnime(fileName))) {
    const animeKey = animeSearchKey(fileName, filePath);
    console.log(`[动漫海报搜索]清洗后关键词:${animeKey || '(空，放弃)'}`);
    if (!animeKey) return results;
    const { simScore, norm, buildQueries } = require('./crawler/title-match');
    const qn = norm(animeKey);
    // 站点的图床/缩略图带签名或防盗链，浏览器直连会 403/过期 → 预览统一走本站代理
    const proxyDisplay = (u) => '/api/movie/poster/proxy?url=' + encodeURIComponent(u);

    /* ── 多关键词兜底（2026-12-20）──────────────────────────────
       动漫库长尾标题常带装饰符：「…編 [720P x264 Hi10P AAC]」「[AsukaiArts] …」，
       而源站目录里存的是去掉这些的干净条目名 ⇒ 只用原关键词搜必然零结果
       （实测 hanime 可用但 0 命中，AniList/91动漫 目录里根本没有这类条目）。
       这里按「由严到宽」再生成几组关键词（去装饰 / 去卷号 / 取首段 / 截前 12 字），
       逐个去搜，首个搜到就停，避免把请求量放大太多。 */
    const queries = [animeKey, ...buildQueries(animeKey)]
      .filter((q, i, a) => q && q.length >= 2 && a.indexOf(q) === i)
      .slice(0, 5);

    // --- 1) AniList：一次给多条候选，用户自己挑（CDN 公开可直连，无需代理）---
    if (config.sources?.anilist?.enabled !== false) {
      try {
        const list = await searchAniListAll(animeKey);
        const ranked = list
          .map(c => ({ c, s: simScore(c.title, qn) }))
          .filter(x => x.s >= 0.3)
          .sort((a, b) => b.s - a.s);
        for (const { c } of ranked.slice(0, 8)) {
          results.push({
            source: 'anilist',
            url: c.cover,
            title: c.title + (c.year ? ` (${c.year})` : ''),
            num: ''
          });
        }
      } catch (e) {
        console.log('[AniList海报搜索异常]', e.message);
      }
    }

    // --- 2) FANZA 官方 API：里番动画的官方封面（需 config 填 api_id/affiliate_id）---
    if (fanzaAvailable()) {
      try {
        const list = await searchFanzaAll(animeKey, { floor: 'anime' });
        const ranked = list
          .map(c => ({ c, s: simScore(c.title, qn) }))
          .filter(x => x.s >= 0.45)
          .sort((a, b) => b.s - a.s);
        for (const { c } of ranked.slice(0, 5)) {
          results.push({
            source: 'fanza',
            url: c.cover,
            display: proxyDisplay(c.cover),
            title: c.title,
            num: ''
          });
        }
      } catch (e) {
        console.log('[FANZA海报搜索异常]', e.message);
      }
    }

    // --- 3) 91动漫：走 /api/search?q= JSON 接口，按相似度筛掉不相关的 ---
    // 阈值 0.45：实测 0.3 会放进「夏日小插曲MordredFans」这种噪声
    // （字符 Dice 被拉丁字母 s/e/r 与 sisters 撞上，虚高到 0.42）
    if (config.sources?.dongman?.enabled) {
      const picked91 = [];
      for (const q of queries) {
        try {
          const list = await searchDongmanAll(q);
          const qq = norm(q);
          const ranked = list
            .map(c => ({ c, s: simScore(c.title, qq) }))
            .filter(x => x.s >= 0.45)
            .filter(x => simScore(x.c.title, qn) >= 0.25)  // 备用词放宽后仍要跟原题对得上
            .sort((a, b) => b.s - a.s);
          if (ranked.length) { picked91.push(...ranked.slice(0, 5)); break; }
        } catch (e) {
          console.log('[91动漫海报搜索异常]', e.message);
        }
      }
      for (const { c } of picked91) {
        results.push({
          source: '91dongman',
          url: c.cover,                    // 原始签名直链（change-poster 下载用）
          display: proxyDisplay(c.cover),  // 预览用本站代理，避免签名过期/防盗链
          title: c.title,
          num: ''
        });
      }
    }

    // --- 4) hanime1.me（Cloudflare 拦截严重，放最后）---
    if (config.sources?.hanime?.enabled) {
      let hanRes = null;
      for (const q of queries) {
        try {
          const r = await searchHanimeByName(q);
          if (r && r.cover
              && simScore(r.title || '', norm(q)) >= 0.45
              && simScore(r.title || '', qn) >= 0.25) {   // 备用词放宽后仍要跟原题对得上
            hanRes = r;
            break;
          }
        } catch (err) {
          console.log('[hanime-pw海报搜索异常]', err.message);
        }
      }
      if (hanRes && hanRes.cover) {
        results.push({
          source: 'hanime-pw',
          url: hanRes.cover,
          display: proxyDisplay(hanRes.cover),
          title: hanRes.title || animeKey,
          num: ''
        });
      }
    }

    return results;
  }

  // ===== 漫画库 → kmoe =====
  if (type === 'comic') {
    if (config.sources?.kmoe?.enabled) {
      const comicResult = await searchFromKmoe(fileName, filePath);
      if (comicResult && comicResult.cover) {
        results.push({
          source: 'kmoe',
          url: comicResult.cover,
          title: comicResult.title || cleanName,
          num: ''
        });
      }
    }
    return results;
  }

  // ===== 小说库 → zlibrary =====
  if (type === 'novel') {
    if (config.sources?.zlibrary?.enabled) {
      const novelResult = await searchFromZlibrary(fileName, filePath, [cleanName]);
      if (novelResult && novelResult.cover) {
        results.push({
          source: 'zlibrary',
          url: novelResult.cover,
          title: novelResult.title || cleanName,
          num: ''
        });
      }
    }
    return results;
  }

  const priority = config.scraper?.sourcePriority || ['jav321', 'javbus', 'javdb', 'tmdb'];

  // 1.优先番号搜索
  if (avid) {
    for (const source of priority) {
      try {
        const srcConfig = config.sources?.[source];
        if (srcConfig && srcConfig.enabled === false) continue;
        // 「选封面」弹窗要等所有源都返回才渲染，浏览器源（jable）一次要十几秒，
        // 放进来会让弹窗每次都很慢；它只在主刮削流程里当兜底。
        if (source === 'jable') continue;

        let result = null;
        switch (source) {
          case 'jav321':
            result = await searchJav321ByAvid(avid);
            break;
          case 'javbus':
            result = await searchJavBusByAvid(avid);
            break;
          case 'javdb':
            result = await searchJavDBByAvid(avid);
            break;
          case 'dmm':
            result = await searchDmmByAvid(avid);
            break;
          case 'netflav':
            result = await searchNetflavByAvid(avid);
            break;
          case 'onejav':
            result = await searchOnejavByAvid(avid);
            break;
          case 'javcl':
            result = await searchJavclByAvid(avid);
            break;
          case 'jable':
            result = await searchJableByAvid(avid);
            break;
          case 'javmenu':
            result = await searchJavmenuByAvid(avid);
            break;
          default:
            continue;
        }

        if (result && result.cover) {
          results.push({
            source,
            url: result.cover,
            display: proxyDisplay(result.cover),
            title: result.title || avid,
            num: result.num || avid
          });
        }
      } catch (e) {
        console.log(`[海报搜索] ${source} 失败:`, e.message);
      }
    }
  }

  // 2.兜底：没有番号，使用cleanName调用TMDB搜索
  if (results.length === 0 && cleanName && cleanName.trim() !== '') {
    console.log('[海报搜索]无番号，使用文本搜索：', cleanName);
    const tmdbRes = await searchFromTMDB(cleanName);
    if (tmdbRes && tmdbRes.poster_path) {
      results.push({
        source: 'tmdb',
        url: POSTER_BASE + tmdbRes.poster_path,
        display: proxyDisplay(POSTER_BASE + tmdbRes.poster_path),
        title: tmdbRes.title || cleanName,
        num: ''
      })
    }
  }

  return results;
}

/**
 * 判断一个标题是否「只有番号」——形如 `[OFJE-334]` / `OFJE 334` / `OFJE-334`。
 * 扫描侧用它区分「真数据」与「失败兜底产物」：刮削失败时导出的 NFO，标题就是文件名
 * 清洗结果（即番号本身）；若把这种记录当成「本地数据完整」，它会被永久锁在本地命中
 * 分支，连「一键重刮失败项」都绕不过（内部走的是同一条判断）。
 * 与 cleanMovieName 的分工：这里只判定、不改造字符串。
 */
const CODE_ONLY_TITLE_RE = /^[\[\]【】()（）\s]*[A-Za-z]{1,8}[\s\-_]?\d{2,6}[\]】)）\s]*$/;
function titleIsCodeOnly(title) {
  const t = String(title == null ? '' : title).trim();
  return !!t && CODE_ONLY_TITLE_RE.test(t);
}

/**
 * 【round48】残缺标题判定：不成对的闭合括号/引号（如「正統派】」）。
 * 场景：下载站把分类面包屑建成目录树（POW-095 …\ハメ撮り\…\正統派】.mp4），
 * 文件名只剩「正統派】」这类残片——不是纯番号，被 titleIsCodeOnly 放行为「真标题」，
 * 之后 NFO 兜底导出它、重刮又永远输给 NFO，标题就此锁死。
 * 规则：闭合符数量 > 开启符数量 ⇒ 残缺。纯番号不算残缺（titleIsCodeOnly 另行处理）。
 */
function titleLooksBroken(title) {
  const t = String(title == null ? '' : title).trim();
  if (!t) return false;
  if (CODE_ONLY_TITLE_RE.test(t)) return false;
  // 括号对用 \u 码点写死，杜绝字形相近字符手误（【3010/】3011、〔3014/〕3015、
  // ［FF3B/］FF3D、「300C/」300D、『300E/』300F、（FF08/）FF09、《300A/》300B、〈3008/〉3009、(0028/)0029）
  const opens = (t.match(/[\u3010\u3014\uFF3B\u300C\u300E\uFF08\u300A\u3008(]/g) || []).length;
  const closes = (t.match(/[\u3011\u3015\uFF3D\u300D\u300F\uFF09\u300B\u3009)]/g) || []).length;
  return closes > opens;
}

// ==================================================================
// 【round50】按源刮削预览（dry-run，不写库、不落盘封面）
// ------------------------------------------------------------------
// 为什么单拎一个函数：编辑弹窗要让用户「指定某个源 → 刮出来看 → 自己确认再保存」。
// searchMovie 是入库流水线内部函数（会写库、会下载封面），拿来做预览不合适。
// 这里只做一件事：从指定源拉一份完整元数据回来原样返回。
// 各家 crawler 都是**按番号精确检索**，所以没有番号时一律搜不到 —— 这是刻意的，
// 宁可返回「未收录」也不给错数据（宁缺勿错，与封面同一原则）。
// ==================================================================
const SCRAPE_SOURCES = {
  javbus: () => require('./crawler/javbus').searchJavBusByAvid,
  javdb: () => require('./crawler/javdb').searchJavDBByAvid,
  jav321: () => require('./crawler/jav321').searchJav321ByAvid,
  dmm: () => require('./crawler/dmm').searchDmmByAvid,
  d2pass: () => require('./crawler/d2pass').searchD2PassByAvid,
  heyzo: () => require('./crawler/heyzo').searchHeyzoByAvid,
  fc2: () => require('./crawler/fc2').searchFc2ByAvid,
  avsox: () => require('./crawler/avsox').searchAvsoxByAvid,
  netflav: () => require('./crawler/netflav').searchNetflavByAvid,
  onejav: () => require('./crawler/onejav').searchOnejavByAvid,
  javcl: () => require('./crawler/javcl').searchJavclByAvid,
  jable: () => require('./crawler/jable').searchJableByAvid,
  javmenu: () => require('./crawler/javmenu').searchJavmenuByAvid
};
const SCRAPE_SOURCE_LABELS = {
  javbus: 'JavBus', javdb: 'JavDB', jav321: 'Jav321', dmm: 'DMM',
  d2pass: 'D2Pass', heyzo: 'Heyzo', fc2: 'FC2', avsox: 'AVSOX',
  netflav: 'Netflav', onejav: 'OneJAV', javcl: 'JavCL', jable: 'Jable',
  javmenu: 'JavMenu'
};
/** auto 时的试探顺序：命中率/字段完整度高的排前面 */
const SCRAPE_DEFAULT_ORDER = [
  'javbus', 'javdb', 'jav321', 'dmm', 'd2pass', 'avsox',
  'netflav', 'onejav', 'jable', 'javmenu', 'javcl', 'heyzo', 'fc2'
];

/**
 * @param {{avid:string, source?:string}} p source='auto' 时按默认顺序逐个试
 * @returns {Promise<{source:string|null,label:string|null,avid:string,
 *                    fields:Object|null,tried:Array}|null>}
 */
async function scrapeMetadataPreview({ avid, source = 'auto' }) {
  const id = String(avid || '').trim();
  if (!id) return null;

  const isEnabled = (key) => !(config.sources && config.sources[key] && config.sources[key].enabled === false);
  const wanted = String(source || 'auto');
  const order = wanted === 'auto'
    ? SCRAPE_DEFAULT_ORDER.filter(isEnabled)
    : [wanted];
  const tried = [];

  for (const key of order) {
    const label = SCRAPE_SOURCE_LABELS[key] || key;
    if (!SCRAPE_SOURCES[key]) {
      tried.push({ key, label, ok: false, error: '未知源' });
      continue;
    }
    if (!isEnabled(key)) {
      tried.push({ key, label, ok: false, error: '源已禁用' });
      continue;
    }
    try {
      const fn = SCRAPE_SOURCES[key]();
      const r = await fn(id);
      if (!r) {
        tried.push({ key, label, ok: false, error: '未收录' });
        continue;
      }
      // 番号一致性：刮削流水线同款校验，防止拿到同名不同片的数据
      if (r.num) {
        const a = String(r.num).toUpperCase().replace(/[^A-Z0-9-]/g, '');
        const b = id.toUpperCase().replace(/[^A-Z0-9-]/g, '');
        if (a !== b) {
          tried.push({ key, label, ok: false, error: `番号不符（结果 ${r.num}）` });
          continue;
        }
      }
      return {
        source: key,
        label,
        avid: id,
        fields: {
          title: r.title || '',
          num: r.num || id,
          releaseDate: r.releaseDate || '',
          producer: r.producer || '',
          publisher: r.publisher || '',
          serial: r.serial || '',
          director: r.director || '',
          actress: Array.isArray(r.actress) ? r.actress : [],
          genres: Array.isArray(r.genres) ? r.genres : [],
          overview: r.overview || '',
          cover: r.cover || '',
          detailUrl: r.detailUrl || ''
        },
        tried
      };
    } catch (e) {
      tried.push({ key, label, ok: false, error: String(e.message || e).slice(0, 80) });
    }
  }
  return { source: null, label: null, avid: id, fields: null, tried };
}

module.exports = {
  cleanMovieName,
  cleanHanimeName,
  animeSearchKey,
  isHanimeAnime,
  detectTypeByPath,
  extractAvId,
  hasLeadingAvid,   // round27：低置信度闸门的放行判据，导出便于测试
  titleIsCodeOnly,
  titleLooksBroken,   // round48：残缺标题（不成对闭合符）判定
  searchMovie,
  downloadPoster,
  searchAllPosters,
  getPosterCacheName,
  isPosterCached,
  scrapeMetadataPreview,   // round50：按源元数据预览（dry-run，供编辑弹窗确认后回填）
  POSTER_BASE
};
/**
 * utils/subtitle-match.js —— 字幕三段降级匹配（P2）
 * ------------------------------------------------------------------
 * 从 routes/player.js 抽出来的纯函数层：判断一个字幕文件是否属于某个视频。
 * 抽出来的原因：routes/player.js 加载时会拉起整个 router（含路径白名单等副作用），
 * 单测没法直接 require；纯函数单独成文件后可以直接测（与 hls.js 同一理由）。
 *
 * 三段依次尝试，命中即止（越靠前越精确）：
 *   ① 精确：stem === base，或 base + 语言后缀白名单
 *   ② 归一化：两边都洗掉空白/标点/分辨率/编码尾巴后比较，并允许字幕侧多出集号
 *   ③ 包含：字幕名以视频名开头（视频名 ≥4 字，避免短名误配）
 */
'use strict';

const path = require('path');

const SUB_EXT = new Set(['.srt', '.ass', '.ssa', '.vtt']);

/** 语言/字幕组后缀白名单（大小写不敏感） */
const LANG_SUFFIX = new Set([
    '.chs', '.cht', '.zh', '.zh-cn', '.zh-tw', '.zh-hans', '.zh-hant',
    '.sc', '.tc', '.cn', '.jp', '.ja', '.en', '.eng', '.ko',
    '.simplified', '.traditional', '.简', '.繁', '.简体', '.繁体', '.中', '.中文', '.英文'
]);

/** 归一化：去空白/标点、去分辨率与编码尾巴、统一小写 */
function normSubName(s) {
    return String(s || '')
        .toLowerCase()
        .replace(/[\s._\-()（）\[\]【】]+/g, '')
        .replace(/(1080p|720p|2160p|4k|x264|x265|hevc|h264|aac|bdrip|webrip|webdl|bluray|hdtv|内封|外挂)/g, '')
        .trim();
}

/** 集号标记（S01E02 / 第03话 / EP04 / e05），归一化后要一并剥掉 */
const EP_MARK_RE = /(s\d{1,2}e\d{1,3}|第\d{1,3}[话話集]|ep\d{1,3}|e\d{1,3})/g;

/**
 * 判断字幕文件属于哪个视频。
 * @returns {number} 0 = 不匹配；1 = 精确；2 = 归一化；3 = 包含（数字越小越可信）
 */
function subMatchLevel(base, fileName) {
    const ext = path.extname(String(fileName || '')).toLowerCase();
    if (!SUB_EXT.has(ext)) return 0;
    const stem = path.basename(String(fileName || ''), path.extname(String(fileName || ''))).toLowerCase();
    const b = String(base || '').toLowerCase();
    if (!stem || !b) return 0;

    // ① 精确：完全同名，或同名 + 语言后缀
    if (stem === b) return 1;
    if (stem.startsWith(b) && LANG_SUFFIX.has(stem.slice(b.length))) return 1;

    // ② 归一化：两边都洗一遍，再允许字幕侧多出集号/语言尾巴
    const nb = normSubName(b);
    const ns = normSubName(stem);
    if (nb && ns) {
        if (ns === nb) return 2;
        const nsNoEp = ns.replace(EP_MARK_RE, '');
        if (nsNoEp && nsNoEp === nb) return 2;
        // 字幕侧 = 视频名 + 集号/语言尾巴（顺序不固定）。
        // 两个守卫：base 归一化后至少 3 字（否则「AB」会误配「ABCD」），
        // 且多出来的部分不超过 16 字（否则「咒术回战」会配到「咒术回战 完全无关的长标题」）。
        if (nb.length >= 3 && ns.startsWith(nb) && ns.length - nb.length <= 16) return 2;
    }

    // ③ 包含：字幕名以视频名开头（视频名太短容易误配，所以要求 ≥4）
    if (b.length >= 4 && stem.startsWith(b)) return 3;
    if (nb.length >= 4 && ns.startsWith(nb)) return 3;
    return 0;
}

/** 兼容旧调用点：只问「是不是」 */
function isSubFor(base, fileName) {
    return subMatchLevel(base, fileName) > 0;
}

module.exports = { SUB_EXT, LANG_SUFFIX, normSubName, subMatchLevel, isSubFor };

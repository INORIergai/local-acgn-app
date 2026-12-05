/**
 * utils/bt-search-core.js —— BT 搜索的唯一实现（重复入口清理）
 * ------------------------------------------------------------------
 * 原来有两套并存：
 *   · routes/bt-search.js `/api/bt/search`  —— 串行、单源失败重试一次、按日期去重
 *   · routes/media-source.js `/api/media-source/bt` —— 4 并发、每源 40 条上限
 * 两个「搜 BT」按钮给出的结果集可能不同，用户会困惑。
 *
 * 现在统一到这里，两个路由都委托它。合并时两边的优点都保留：
 *   · 4 并发（原来只有 /media-source/bt 有）
 *   · 单源失败重试一次（原来只有 /bt/search 有，冷启动时 EXE 在跑全库扫描易超时）
 *   · 每源最多 40 条（原来只有 /media-source/bt 有）
 *   · 扁平模式按磁力/标题去重（原来只有 /bt/search 有）
 *
 * 本应用只做「搜索 + 展示磁力 + 复制」，不下载种子内容、不托管资源。
 */
'use strict';

const engine = require('./media-sources/engine');

const POOL = 4;
const PER_SOURCE_LIMIT = 40;
const RETRY_DELAY_MS = 800;

/**
 * 搜 BT 源。
 * @param {string} keyword
 * @param {{grouped?:boolean, only?:string, timeout?:number}} [opt]
 *   grouped=true 返回按源分组；false 返回扁平去重列表
 * @returns {Promise<Array>} grouped 时每项 {sourceId,sourceName,ok,error,items}；
 *   扁平时每项 {title,magnet,size,date,sourceName}
 */
async function searchBt(keyword, opt = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) return [];
    const only = String(opt.only || '').trim();
    const timeout = Math.min(30000, Math.max(5000, Number(opt.timeout) || 15000));
    const grouped = !!opt.grouped;

    let sources = engine.loadSources().filter((s) => s.kind === 'bt');
    if (only) sources = sources.filter((s) => s.id === only || s.name === only);
    if (!sources.length) return [];

    const flat = [];
    const groups = [];
    let cursor = 0;

    const worker = async () => {
        while (cursor < sources.length) {
            const s = sources[cursor++];
            let r = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    r = await engine.searchOn(s, kw, { timeout });
                    if (r && (r.items || []).length) break;
                } catch (e) { /* 单源失败不影响其它源 */ }
                if (attempt === 0) await new Promise((res) => setTimeout(res, RETRY_DELAY_MS));
            }
            const items = ((r && r.items) || []).slice(0, PER_SOURCE_LIMIT);
            groups.push({
                sourceId: s.id,
                sourceName: s.name,
                ok: !(r && r.error),
                error: (r && r.error) || '',
                items
            });
            for (const it of items) {
                flat.push({
                    title: it.name,
                    magnet: it.magnet || it.url || '',
                    size: it.size || '',
                    date: it.date || '',
                    sourceName: s.name
                });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(POOL, sources.length) }, worker));

    if (grouped) return groups;
    // 按磁力/标题去重（同一资源被多个源收录只留一条）
    const seen = new Set();
    return flat.filter((x) => {
        const k = x.magnet || x.title;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

module.exports = { searchBt, POOL, PER_SOURCE_LIMIT };

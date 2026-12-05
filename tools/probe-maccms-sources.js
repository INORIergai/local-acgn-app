/* S1.1 MacCMS 源准入探测（一次性工具）
 * 用法：
 *   node tools/probe-maccms-sources.js           # 探测内置候选清单
 *   node tools/probe-maccms-sources.js --json    # 只输出 JSON
 *
 * ★ 复用项目自己的 utils/media-sources/engine.js 的 grab() 与 maccms.js，
 *   也就是线上真实出站路径（代理 → 直连 → DoH 兜底），避免裸 fetch
 *   因缺代理/DNS 兜底而把活源误判成死源。
 *
 * 准入门槛（四重全过才算可用）：
 *   1) ac=detail&wd=<探词> 拿到 2xx/3xx 响应
 *   2) JSON 可解析且 code === 1 或 200
 *   3) list 非空（能连但无数据 = 死源，拒绝）
 *   4) 至少一条 vod_play_url 能解析出 m3u8 播放地址（真正能播）
 *
 * 候选清单为内置常量，不接受外部文件路径（避免路径穿越面）。
 * 结果写入 <项目根>/.runtime/maccms-probe.json，供人工核对后生成 subs/api/maccms/*.json。
 */
'use strict';

const fs = require('fs');
const engine = require('../utils/media-sources/engine');
const mc = require('../utils/media-sources/maccms');

/* 固定输出位置：由本脚本所在目录推导，不接受外部输入 */
const OUT_DIR = __dirname + '/../.runtime';
const OUT_FILE = OUT_DIR + '/maccms-probe.json';

/* 候选清单：公开 TVBox 配置里 type=1 的 MacCMS 采集站 + 项目现有 5 个内置源。
 * 是否入库完全以本脚本实测结果为准。 */
const CANDIDATES = [
    { id: 'ffzy', name: '非凡资源', api: 'https://api.ffzyapi.com/api.php/provide/vod', detail: 'https://www.ffzyapi.com/', media: 'drama' },
    { id: 'heimuer', name: '黑木耳资源', api: 'https://json.heimuer.tv/api.php/provide/vod', detail: 'https://www.heimuer.tv/', media: 'drama' },
    { id: 'dyttzy', name: '电影天堂资源', api: 'https://caiji.dyttzyapi.com/api.php/provide/vod', detail: 'https://www.dyttzy.com/', media: 'drama' },
    { id: 'lzi', name: '量子资源', api: 'https://cj.lziapi.com/api.php/provide/vod', detail: 'https://www.lziapi.com/', media: 'drama' },
    { id: 'haiwaikan', name: '海外看资源', api: 'https://json.haiwaikan.com/api.php/provide/vod', detail: 'https://www.haiwaikan.com/', media: 'drama' },
    { id: 'hhzy', name: '豪华资源', api: 'https://hhzyapi.com/api.php/provide/vod', detail: 'https://www.hhzyapi.com/', media: 'drama' },
    { id: 'guangsu', name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod', detail: 'https://www.guangsuapi.com/', media: 'drama' },
    { id: 'subo', name: '速播资源', api: 'https://subo.zuimeiyys.com/api.php/provide/vod', detail: 'https://www.zuimeiyys.com/', media: 'drama' },
    { id: 'sdzy', name: '闪电资源', api: 'https://sdzyapi.com/api.php/provide/vod', detail: 'https://www.sdzyapi.com/', media: 'drama' },
    { id: 'kuaikan', name: '快看资源', api: 'https://kuaikan-api.com/api.php/provide/vod', detail: 'https://www.kuaikan-api.com/', media: 'drama' },
    { id: 'bdzy', name: '百度资源', api: 'https://api.apibdzy.com/api.php/provide/vod', detail: 'https://www.apibdzy.com/', media: 'drama' },
    { id: 'wolong', name: '卧龙资源', api: 'https://wolongzyw.com/api.php/provide/vod', detail: 'https://wolongzyw.com/', media: 'drama' },
    { id: 'jisu', name: '极速资源', api: 'https://jszyapi.com/api.php/provide/vod', detail: 'https://www.jszyapi.com/', media: 'drama' },
    { id: 'akk8090', name: '8090资源', api: 'https://8090.akk2.com/api.php/provide/vod', detail: 'https://8090.akk2.com/', media: 'drama' },
    { id: 'tiankong', name: '天空资源', api: 'https://api.tiankongapi.com/api.php/provide/vod', detail: 'https://www.tiankongapi.com/', media: 'drama' },
    { id: 'sdapi', name: '闪电影视', api: 'https://sd-api.com/api.php/provide/vod', detail: 'https://www.sd-api.com/', media: 'drama' },
    { id: 'xiaomi', name: '小米资源', api: 'https://api.xiaomiapi.com/api.php/provide/vod', detail: 'https://www.xiaomiapi.com/', media: 'drama' },
    { id: 'yzzy', name: '优质资源', api: 'https://yzzy-api.com/api.php/provide/vod', detail: 'https://www.yzzy-api.com/', media: 'drama' },
    { id: 'xinlang', name: '新浪资源', api: 'https://api.xinlangapi.com/api.php/provide/vod', detail: 'https://www.xinlangapi.com/', media: 'drama' },
    { id: 'wujin', name: '无尽资源', api: 'https://api.wujinapi.com/api.php/provide/vod', detail: 'https://www.wujinapi.com/', media: 'drama' }
];

const PROBE_WORD = '斗罗大陆';

/* 播放串解析：$$$ 分线路，# 分集，$ 分「集名$地址」；地址只按第一个 $ 切 */
function parsePlayUrl(raw) {
    const out = [];
    const from = String(raw || '').split('$$$');
    for (const line of from) {
        const eps = line.split('#');
        for (const ep of eps) {
            const i = ep.indexOf('$');
            if (i < 0) continue;
            const url = ep.slice(i + 1).trim();
            if (url) out.push(url);
        }
    }
    return out;
}

async function probeOne(c) {
    const res = {
        id: c.id, name: c.name, api: c.api, detail: c.detail || '', media: c.media || 'drama',
        ok: false, reason: '', code: null, listLen: 0, m3u8: 0, ms: 0, sample: null
    };
    const t0 = Date.now();
    const target = mc.buildSearchUrl(c.api, PROBE_WORD, 1, {
        ac: 'detail', param: 'wd', pageParam: 'pg', extend: ''
    });
    const r = await engine.grab(target, {
        timeout: 20000,
        headers: mc.defaultHeaders(c.detail || ''),
        referer: c.detail || target
    });
    res.ms = Date.now() - t0;

    if (!r || !r.ok) {
        res.reason = 'HTTP ' + (r ? r.status : 0) + (r && r.error ? ' ' + r.error : '');
        return res;
    }

    let json = null;
    try { json = JSON.parse(r.text); } catch (e) { /* 非 JSON */ }
    if (!json) {
        res.reason = '响应非 JSON: ' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 60);
        return res;
    }

    res.code = json.code;
    if (!(json.code === 1 || json.code === 200)) { res.reason = 'code=' + json.code; return res; }

    const list = Array.isArray(json.list) ? json.list : [];
    res.listLen = list.length;
    if (!list.length) { res.reason = 'list 为空（能连但无数据）'; return res; }

    for (const item of list) {
        const urls = parsePlayUrl(item && item.vod_play_url);
        for (const u of urls) {
            if (/\.m3u8(\?|$)/i.test(u)) res.m3u8++;
        }
    }
    const first = list[0] || {};
    res.sample = {
        vod_name: first.vod_name || '',
        type_name: first.type_name || '',
        vod_play_from: String(first.vod_play_from || '').split('$$$').slice(0, 4)
    };

    if (res.m3u8 === 0) { res.reason = '无 m3u8 播放地址'; return res; }
    res.ok = true;
    res.reason = '通过';
    return res;
}

async function main() {
    const jsonOnly = process.argv.includes('--json');
    const results = [];

    // 并发 4，避免对候选站造成压力
    const queue = CANDIDATES.slice();
    async function worker() {
        while (queue.length) {
            const c = queue.shift();
            const r = await probeOne(c);
            results.push(r);
            if (!jsonOnly) {
                console.log((r.ok ? 'PASS ' : 'FAIL ') + r.id.padEnd(12) + ' ' +
                    String(r.listLen).padStart(4) + '条 ' +
                    String(r.m3u8).padStart(4) + ' m3u8 ' +
                    String(r.ms).padStart(6) + 'ms  ' + r.reason);
            }
        }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);

    results.sort((a, b) => (a.ok === b.ok ? a.id.localeCompare(b.id) : (a.ok ? -1 : 1)));
    const passed = results.filter((r) => r.ok);

    try {
        fs.mkdirSync(OUT_DIR, { recursive: true });
        fs.writeFileSync(OUT_FILE, JSON.stringify({
            probedAt: new Date().toISOString(),
            probeWord: PROBE_WORD,
            total: results.length,
            passed: passed.length,
            results
        }, null, 2), 'utf8');
    } catch (e) {
        if (!jsonOnly) console.log('写结果失败：' + e.message);
    }

    if (jsonOnly) {
        console.log(JSON.stringify({ passed: passed.map((r) => r.id), results }, null, 2));
    } else {
        console.log('\n==== 准入 ' + passed.length + '/' + results.length + ' 通过 ====');
        console.log('通过：' + (passed.map((r) => r.id).join(', ') || '（无）'));
        console.log('结果已写入 ' + OUT_FILE);
    }
    process.exit(0);
}

main();

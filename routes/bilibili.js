// ================================================================
// routes/bilibili.js —— B 站登录态管理（搜索/播放走 media-source 的 bilibili factory）
// ------------------------------------------------------------------
//   GET  /api/bilibili/status   登录态 + 大会员状态（调 nav 验证 SESSDATA 是否有效）
//   POST /api/bilibili/login    保存 SESSDATA（用户从浏览器复制）
//   POST /api/bilibili/logout   清除登录态
//
// 为什么要单独一个路由：B 站的画质与会员番完全取决于登录态
//   （未登录 360P/720P；登录 1080P+；会员番需大会员），
//   而现有「开浏览器自动抓 cookie」的流程对 B 站不适用（扫码/短信验证码），
//   所以给一个手填 SESSDATA 的入口。
// ================================================================
const express = require('express');
const router = express.Router();
const engine = require('../utils/media-sources/engine');
const bili = require('../utils/bilibili');

const HOST = 'bilibili.com';

/** 解析用户粘进来的一整段 Cookie 或单个 SESSDATA 值 */
function parseCookieInput(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    // 整段 Cookie：SESSDATA=xxx; bili_jct=yyy; ...
    if (/SESSDATA\s*=/i.test(s)) {
        const out = [];
        for (const part of s.split(';')) {
            const i = part.indexOf('=');
            if (i <= 0) continue;
            const name = part.slice(0, i).trim();
            const value = part.slice(i + 1).trim();
            if (!name || !value) continue;
            // 只保留 B 站播放真正需要的几个（bili_jct 用于接口，DedeUserID 用于识别）
            if (!/^(SESSDATA|bili_jct|DedeUserID|DedeUserID__ckMd5|sid)$/i.test(name)) continue;
            out.push({ name, value, domain: '.bilibili.com', path: '/' });
        }
        return out.length ? out : null;
    }
    // 只给了 SESSDATA 的值
    if (s.length < 8 || /[\s;=]/.test(s)) return null;
    return [
        { name: 'SESSDATA', value: s, domain: '.bilibili.com', path: '/' }
    ];
}

/** 调 nav 验证登录态（顺带拿大会员状态） */
async function probeLogin() {
    const cookie = bili.baseCookie();
    try {
        const j = await fetch('https://api.bilibili.com/x/web-interface/nav', {
            headers: {
                'User-Agent': bili.UA,
                'Referer': bili.REFERER,
                'Accept': 'application/json',
                'Cookie': await cookie
            },
            signal: AbortSignal.timeout(12000)
        }).then((r) => r.json());
        const d = (j && j.data) || {};
        return {
            apiCode: Number(j && j.code) || 0,
            isLogin: !!d.isLogin,
            uname: String(d.uname || ''),
            mid: Number(d.mid) || 0,
            vipStatus: Number(d.vipStatus) || 0,
            vipLabel: Number(d.vipStatus) === 1 ? '大会员' : (Number(d.vipStatus) === 2 ? '年度大会员' : '普通用户'),
            level: Number(d.level_info && d.level_info.current_level) || 0
        };
    } catch (e) {
        return { apiCode: -1, isLogin: false, uname: '', mid: 0, vipStatus: 0, vipLabel: '', level: 0, error: e.message };
    }
}

router.get('/status', async (req, res) => {
    try {
        const has = bili.hasLogin();
        const info = await probeLogin();
        const info2 = engine.hostCookieInfo(HOST);
        res.json({
            code: 0,
            data: Object.assign({}, info, {
                hasCookie: has,
                cookieCount: (info2 && info2.count) || 0,
                // 当前默认画质（设置页下拉据此初始化）
                quality: (function () {
                    try {
                        const q = Number(require('../utils/config').bilibili && require('../utils/config').bilibili.quality);
                        return (Number.isFinite(q) && q >= 6 && q <= 127) ? q : 80;
                    } catch (e) { return 80; }
                })(),
                // 画质预期（给用户解释「为什么只有 480P」）
                qualityHint: info.isLogin
                    ? (info.vipStatus > 0 ? '登录中（大会员）：1080P+ / 4K 与会员番可用' : '登录中：1080P 可用；会员番需大会员')
                    : '未登录：最高 720P（UGC）/ 360P（番剧）；填 SESSDATA 可解锁 1080P+'
            })
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

router.post('/login', async (req, res) => {
    try {
        const cookies = parseCookieInput(req.body && (req.body.cookie || req.body.sessdata));
        if (!cookies) {
            return res.json({ code: -1, msg: '没识别到有效的 SESSDATA。可以粘整段 Cookie，或只填 SESSDATA 的值。' });
        }
        engine.saveHostCookies(HOST, cookies);
        // 存完立刻验一次，让用户知道到底成没成
        const info = await probeLogin();
        if (!info.isLogin) {
            // 存了但没通过 → 清掉，避免「看着已保存其实无效」误导用户
            engine.clearHostCookies(HOST);
            return res.json({
                code: 1,
                msg: 'Cookie 已写入但 B 站判定未登录（可能已过期或被风控）。请重新复制 SESSDATA。',
                data: info
            });
        }
        res.json({
            code: 0,
            msg: '已保存并验证通过：' + info.uname + '（' + info.vipLabel + '）',
            data: info
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

router.post('/logout', (req, res) => {
    try {
        engine.clearHostCookies(HOST);
        res.json({ code: 0, msg: '已清除 B 站登录态（画质回到未登录水平）' });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

/**
 * 影视分类浏览（v6.9.32）
 * ------------------------------------------------------------------
 *   GET /api/bilibili/catalog?type=movie|tv|doc|variety|anime|guochuang
 *       &area=&style=&year=&order=&page=
 *
 * 对应 B 站官方索引页（电影/电视剧/纪录片/综艺/番剧/国创），
 * 支持地区/类型/年份/排序筛选 —— 这是「影视库」语义的核心。
 */
const CATALOG_TYPES = Object.freeze({
    movie: 2,      // 电影
    tv: 5,         // 电视剧
    doc: 3,        // 纪录片
    variety: 7,    // 综艺
    anime: 1,      // 番剧
    guochuang: 4,  // 国创
});

router.get('/catalog', async (req, res) => {
    try {
        const typeKey = String(req.query.type || 'movie');
        const st = CATALOG_TYPES[typeKey];
        if (!st) {
            return res.json({ code: -1, msg: '未知类型：' + typeKey + '（可选 ' + Object.keys(CATALOG_TYPES).join('/') + '）' });
        }
        const opts = {
            seasonType: st,
            page: Math.max(1, Number(req.query.page) || 1),
            pageSize: Math.min(50, Math.max(1, Number(req.query.pageSize) || 24)),
        };
        // 只放行短字符串，避免把任意内容拼进查询参数
        const area = String(req.query.area || '');
        if (/^[0-9,]{1,24}$/.test(area)) opts.area = area;
        const style = String(req.query.style || '');
        if (/^[0-9,]{1,24}$/.test(style)) opts.styleId = style;
        const order = Number(req.query.order);
        if (Number.isFinite(order) && order >= 0 && order <= 6) opts.order = order;
        // 付费筛选：1=免费 / 2,6=付费 / 4,6=大会员
        const status = String(req.query.status || '');
        if (/^[0-9,]{1,12}$/.test(status)) opts.seasonStatus = status;

        /* ★ 年份参数因分类而异：番剧/国创用 year=[2024,2025)，
           电影/电视剧/纪录片用 release_date=[...,...)。两者不能混用。 */
        const year = String(req.query.year || '');
        if (/^\d{4}$/.test(year)) {
            const y = Number(year);
            if (st === 1 || st === 4) {
                opts.year = '[' + y + ',' + (y + 1) + ')';
            } else {
                opts.releaseDate = '[' + y + '-01-01 00:00:00,' + (y + 1) + '-01-01 00:00:00)';
            }
        }

        const [d, cond] = await Promise.all([
            bili.getIndex(opts),
            bili.getIndexConditions(st).catch(() => ({ filters: [] })),
        ]);
        res.json({
            code: 0,
            data: {
                seasonType: st,
                type: typeKey,
                total: d.total,
                hasMore: d.hasMore,
                items: d.items,
                filters: cond.filters || [],
            },
        });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});
/**
 * 设置默认播放画质（v6.9.29）
 * ------------------------------------------------------------------
 * 之前 qn 写死 80（1080P），用户没法选：
 *   · 未登录时 1080P 会被降级，不如直接要 720P 少一次协商
 *   · 大会员想默认 1080P+/4K 也没入口
 * 这里单独一个接口写 config.bilibili.quality，utils/bilibili-source.js
 * 每次 resolve 现读，改完即时生效（不用重启）。
 */
router.post('/quality', (req, res) => {
    try {
        const q = Number(req.body && req.body.qn);
        // B 站 qn 合法区间：6(240P) ~ 127(8K)
        if (!Number.isFinite(q) || q < 6 || q > 127) {
            return res.json({ code: -1, msg: '画质参数不合法' });
        }
        const fs = require('fs');
        const configMod = require('../utils/config');
        let cfg;
        try { cfg = JSON.parse(fs.readFileSync(configMod.configPath, 'utf8')); } catch (e) { cfg = {}; }
        if (!cfg.bilibili || typeof cfg.bilibili !== 'object') cfg.bilibili = {};
        cfg.bilibili.quality = q;
        fs.writeFileSync(configMod.configPath, JSON.stringify(cfg, null, 4), 'utf8');
        // 同步内存对象，让 bilibili-source 的 defaultQn() 立刻看到
        configMod.bilibili = cfg.bilibili;
        res.json({ code: 0, msg: '已设置为 qn=' + q, data: { quality: q } });
    } catch (e) {
        res.json({ code: -1, msg: e.message });
    }
});

module.exports = router;

/* ============================================================================
 * progress-view.js —— 全局「进度可视化」组件（window.PV）
 * ----------------------------------------------------------------------------
 * 为什么单独抽一个组件：
 *   漫画库/小说库（read-workspace.js）、影视库（app.js）、AV 展台（av-board.js）、
 *   在线阅读墙（media-source.js）各写了一套进度条，彼此不通：
 *     · RW 的 .rw-prog 是海报底边 3px 细线，hover 还会被隐藏、列表模式直接 display:none；
 *     · 影视的 .card-progress 是 9px 齿孔条，但只有条没有数字；
 *     · 在线阅读墙干脆什么都不画。
 *   结果就是「读完一本漫画，货架上看不出读到哪、还剩多少」。
 *
 * 全库统一口径（别的地方一律走这里，不要再各写各的）：
 *   · 状态只有四种：unread 未读 / reading 在读 / done 已读 / shelved 搁浅；
 *   · 角标只在「有状态」时出现，绝不凭空造进度；
 *   · 进度条只在「百分比已知且 > 0」或「已读完」时出现；
 *   · total 未知（例如还没翻页的 PDF 漫画）⇒ 只有状态角标、没有进度条，也不写百分比
 *     —— 宁可少说，不可说假。
 * ========================================================================== */
(function () {
    'use strict';

    if (window.PV && window.PV.__v1) return;

    var PV = { __v1: true };
    window.PV = PV;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function clampPct(v) {
        v = Math.round(Number(v) || 0);
        return v < 0 ? 0 : (v > 100 ? 100 : v);
    }

    /**
     * 归一化进度数据。
     * @param {object|null} raw  /api/media/progress-map 的一行 {p,s,u,c,t}
     * @param {object} [opt]     {unit:'页'|'章', watched:boolean}
     * @returns {{state:string,pct:number,cursor:number,total:number,known:boolean,unit:string,posText:string}}
     */
    PV.normalize = function (raw, opt) {
        opt = opt || {};
        var r = raw || {};
        var state = String(r.s || '');
        if (state !== 'reading' && state !== 'done' && state !== 'shelved') state = '';
        var total = Math.max(0, Number(r.t) || 0);
        var cursor = Math.max(0, Number(r.c) || 0);
        var pct = clampPct(r.p);
        if (!state && opt.watched) state = 'done';
        if (state === 'done') pct = 100;
        if (total > 0 && cursor > total - 1) cursor = total - 1;
        return {
            state: state || 'unread',
            pct: pct,
            cursor: cursor,
            total: total,
            known: total > 0,
            unit: opt.unit || '',
            posText: total > 0 ? (cursor + 1) + '/' + total : ''
        };
    };

    /**
     * 在线源阅读：章内滚动比例 + 章序号 → 整本进度。
     * total 未知时**不产出百分比**（章内比例会被误读成整本比例），宁可少说不可说假。
     */
    PV.fromFraction = function (chapterIndex, fraction, totalChapters) {
        var idx = Math.max(0, Number(chapterIndex) || 0);
        var fr = Math.max(0, Math.min(1, Number(fraction) || 0));
        var total = Math.max(0, Number(totalChapters) || 0);
        var pct = total > 0 ? Math.min(100, Math.round((idx + fr) / total * 100)) : 0;
        return {
            state: pct > 0 ? 'reading' : 'unread',
            pct: pct,
            cursor: idx,
            total: total,
            known: total > 0,
            unit: '章',
            posText: total > 0 ? (idx + 1) + '/' + total : ''
        };
    };

    /** 只知道百分比（影视播放进度）时的快捷构造 */
    PV.fromPct = function (pct, watched) {
        var p = clampPct(pct);
        return {
            state: watched ? 'done' : (p > 0 ? 'reading' : 'unread'),
            pct: p,
            cursor: 0,
            total: 0,
            known: p > 0,
            unit: '',
            posText: ''
        };
    };

    /**
     * 状态角标（贴在海报右上角）。
     * @param {object} info PV.normalize 的返回值
     * @param {object} [opt] {below:boolean 需要给别的角标让位时压到下一行}
     */
    PV.badge = function (info, opt) {
        opt = opt || {};
        if (!info || info.state === 'unread') return '';
        var cls = 'pv-badge';
        var txt = '';
        var title = '';
        if (opt.text) {
            /* 自定义文案（如剧集墙的「已看 45%」）：保留状态配色，只换字 */
            txt = String(opt.text);
            title = String(opt.title || txt);
            if (info.state === 'done') cls += ' is-done';
            else if (info.state === 'shelved') cls += ' is-shelved';
        } else if (info.state === 'done') {
            cls += ' is-done';
            txt = '✓ 已读';
            title = '已读完';
        } else if (info.state === 'shelved') {
            cls += ' is-shelved';
            txt = '⏸ 搁浅';
            title = '已搁置';
        } else {
            if (info.pct > 0) {
                txt = '在读 ' + info.pct + '%';
                title = '已读 ' + info.pct + '%' + (info.posText ? '（第 ' + (info.cursor + 1) + '/' + info.total + '）' : '');
            } else if (info.known) {
                /* 打开过但没翻页：给一个**弱化**角标（安静但不消失），
                   否则整排同款胶囊会把真正的进度淹掉。 */
                txt = '刚打开';
                title = '已打开，还没翻页';
                cls += ' is-quiet';
            } else {
                return '';   // 总量未知：不编百分比
            }
        }
        if (opt.below) cls += ' is-below';
        return '<span class="' + cls + '" title="' + esc(title) + '">' + esc(txt) + '</span>';
    };

    /**
     * 海报底边进度条。
     * @param {object} info
     * @param {object} [opt] {className:string}
     */
    PV.bar = function (info, opt) {
        opt = opt || {};
        if (!info) return '';
        var pct = info.state === 'done' ? 100 : (info.pct > 0 ? info.pct : 0);
        if (pct <= 0) return '';
        var cls = 'pv-bar' + (info.state === 'done' ? ' is-done' : '');
        if (opt.className) cls += ' ' + opt.className;
        return '<div class="' + cls + '" style="--p:' + pct + '%" role="progressbar"'
            + ' aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"'
            + ' aria-label="进度 ' + pct + '%"><i></i></div>';
    };

    /** 一站式：角标 + 进度条 */
    PV.view = function (raw, opt) {
        opt = opt || {};
        var info = PV.normalize(raw, opt);
        return { info: info, badge: PV.badge(info, opt), bar: PV.bar(info, opt) };
    };
})();

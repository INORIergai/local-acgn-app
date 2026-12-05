/* ============================================================
   CinemaVault · air-countdown.js —— 追番日历「本地时区倒计时」
   ------------------------------------------------------------
   D4.2：把后端给的 airingAt（UTC 毫秒）换算成用户本地时区的开播时刻，
   显示「距开播 X 小时 Y 分 / 已开播 N 小时前」，按星期分组并高亮今天。

   为什么单独成文件：这是纯展示层计算，不碰 DOM 之外的任何状态，
   可以被追番页 / 追剧页 / 移动端复用，也方便单测。

   用法：
     window.AirCountdown.decorate(container)   // 扫描容器内 [data-airing-at] 元素并填充
     window.AirCountdown.format(ms)            // 返回倒计时文案
     window.AirCountdown.stop()                // 页面切走时清掉定时器
   ============================================================ */
(function (global) {
    'use strict';

    const MIN = 60 * 1000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;
    let timer = 0;

    function pad(n) { return String(n).padStart(2, '0'); }

    /** 本地时区下的「MM-DD 周X HH:mm」 */
    function localTime(ms) {
        const d = new Date(Number(ms));
        if (!Number.isFinite(d.getTime())) return '';
        const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
        return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + wk + ' ' +
            pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    /**
     * 倒计时文案。
     *   未开播：「X 天后」/「X 小时 Y 分后」/「Y 分钟后」/「即将开播」
     *   已开播：「N 小时前」/「N 天前」/「刚刚」
     */
    function format(ms, now) {
        const t = Number(ms);
        if (!Number.isFinite(t) || t <= 0) return '';
        const cur = Number(now) || Date.now();
        const diff = t - cur;
        if (diff > 0) {
            if (diff >= DAY) return Math.floor(diff / DAY) + ' 天后';
            if (diff >= HOUR) {
                const h = Math.floor(diff / HOUR);
                const m = Math.floor((diff % HOUR) / MIN);
                return h + ' 小时' + (m ? ' ' + m + ' 分' : '') + '后';
            }
            if (diff >= MIN) return Math.floor(diff / MIN) + ' 分钟后';
            return '即将开播';
        }
        const ago = -diff;
        if (ago < MIN) return '刚刚';
        if (ago < HOUR) return Math.floor(ago / MIN) + ' 分钟前';
        if (ago < DAY) return Math.floor(ago / HOUR) + ' 小时前';
        return Math.floor(ago / DAY) + ' 天前';
    }

    /** 是否是今天（本地时区） */
    function isToday(ms, now) {
        const a = new Date(Number(ms));
        const b = new Date(Number(now) || Date.now());
        return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    }

    /**
     * 扫描容器，写入倒计时 + 本地时刻，并给「今天」的条目加 .is-today 高亮。
     * 两遍扫描，因为「今天」和「有没有时间」是两件独立的事：
     *   第 1 遍 [data-airing-at]  → 填倒计时文案（源站给不出时间的条目根本没有这个节点）
     *   第 2 遍 [data-air-today]  → 按调用方给的放送日判定今日高亮
     *
     * 为什么今日判定要由调用方给：airingAt 可能为空（cycanime 37/93 条 remarks 为空），
     * 也可能是 25:35 这类跨到次日的深夜档 —— 靠时间戳反推「今天」都会错。
     * 调用方没给 data-air-today 时，才回退到用 airingAt 的本地日期判断。
     */
    function decorate(root) {
        const scope = root || document;
        const now = Date.now();

        const nodes = scope.querySelectorAll('[data-airing-at]');
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            const ms = Number(el.getAttribute('data-airing-at'));
            if (!Number.isFinite(ms) || ms <= 0) {
                el.textContent = '';
                el.setAttribute('data-air-empty', '1');
                continue;
            }
            el.removeAttribute('data-air-empty');
            const cd = format(ms, now);
            const lt = localTime(ms);
            el.textContent = cd ? (lt ? lt + ' · ' + cd : cd) : lt;
            el.setAttribute('title', lt);
        }

        const cards = scope.querySelectorAll('[data-air-today]');
        for (let i = 0; i < cards.length; i++) {
            const card = cards[i];
            const explicit = card.getAttribute('data-air-today');
            let flag;
            if (explicit === '1' || explicit === '0') {
                flag = explicit === '1';
            } else {
                const chip = card.querySelector('[data-airing-at]');
                const ms = chip ? Number(chip.getAttribute('data-airing-at')) : 0;
                flag = ms > 0 && isToday(ms, now);
            }
            card.classList.toggle('is-today', flag);
        }

        return nodes.length;
    }

    /** 每 30 秒刷新一次（分钟级变化，30s 足够且不浪费） */
    function start(root) {
        stop();
        const n = decorate(root);
        timer = setInterval(() => { decorate(root); }, 30 * 1000);
        return n;
    }

    function stop() {
        if (timer) { clearInterval(timer); timer = 0; }
    }

    global.AirCountdown = { format, localTime, isToday, decorate, start, stop };
})(window);

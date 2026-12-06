/**
 * public/js/bili-view.js —— B 站影视分类浏览（v6.9.32）
 * ==================================================================
 * 为什么单独一个视图
 * ------------------------------------------------------------------
 * 追剧页（series-view.js，2600+ 行）是围绕「series 表 + 追剧源」建的状态机，
 * 而这里的需求是「像 B 站官方索引页那样按 地区/类型/年份/评分 筛」——
 * 数据源是 PGC 索引接口（pgc/season/index/result），与追剧的搜索流不同。
 *
 * 交互
 * ------------------------------------------------------------------
 *   类型 tab（电影/电视剧/纪录片/综艺/番剧/国创）
 *   → 筛选胶囊（地区/风格/年份，来自 pgc/season/index/condition）
 *   → 网格
 *   → 点卡片：写进 series 表（provider=bilibili）→ 跳追剧/追番详情
 *
 * 这样选集/播放/进度/继续观看全部复用追剧那套，不必重写播放链路。
 * ================================================================== */
(function () {
    'use strict';

    const ROOT_ID = 'biliView';
    const PAGE_SIZE = 24;

    const TYPES = [
        { key: 'movie', name: '电影', icon: '🎬', seriesType: 'drama' },
        { key: 'tv', name: '电视剧', icon: '📺', seriesType: 'drama' },
        { key: 'doc', name: '纪录片', icon: '🎥', seriesType: 'drama' },
        { key: 'variety', name: '综艺', icon: '🎤', seriesType: 'drama' },
        { key: 'anime', name: '番剧', icon: '🌸', seriesType: 'cartoon' },
        { key: 'guochuang', name: '国创', icon: '🐉', seriesType: 'cartoon' },
    ];

    const S = {
        type: 'movie',
        page: 1,
        items: [],
        filters: [],
        sel: {},          // field -> keyword
        total: 0,
        hasMore: false,
        loading: false,
        built: false,
    };

    function esc(s) {
        if (typeof escapeHtml === 'function') return escapeHtml(String(s == null ? '' : s));
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
    }

    function api(p, init) {
        if (typeof request === 'function') return request(p, init || {});
        return fetch(p, init || {}).then((r) => r.json());
    }

    function root() {
        return document.getElementById(ROOT_ID);
    }

    function typeDef(key) {
        return TYPES.find((t) => t.key === key) || TYPES[0];
    }

    /* ============================================================ 外壳 */
    function shell() {
        let el = root();
        if (!el) {
            el = document.createElement('div');
            el.id = ROOT_ID;
            const host = document.querySelector('.content') || document.body;
            host.appendChild(el);
        }
        if (!el.dataset.built) {
            el.className = 'bl-view';
            el.innerHTML = ''
                + '<div class="bl-head">'
                + '  <div class="bl-tabs" id="blTabs"></div>'
                + '  <div class="bl-head-right"><span id="blTotal" class="bl-total"></span></div>'
                + '</div>'
                + '<div class="bl-filters" id="blFilters"></div>'
                + '<div class="bl-body" id="blBody"></div>';
            el.dataset.built = '1';
            bind(el);
        }
        return el;
    }

    function bind(el) {
        el.querySelector('#blTabs').addEventListener('click', (e) => {
            const b = e.target.closest('[data-bl-type]');
            if (!b) return;
            const t = b.getAttribute('data-bl-type');
            if (t === S.type) return;
            S.type = t;
            S.page = 1;
            S.items = [];
            S.sel = {};
            render();
            load(true);
        });

        el.querySelector('#blFilters').addEventListener('click', (e) => {
            const b = e.target.closest('[data-bl-field]');
            if (!b) return;
            const field = b.getAttribute('data-bl-field');
            const kw = b.getAttribute('data-bl-kw');
            // 「全部」或同值再点一次 = 清空该维
            if (kw === '-1' || S.sel[field] === kw) delete S.sel[field];
            else S.sel[field] = kw;
            S.page = 1;
            S.items = [];
            render();
            load(true);
        });

        el.querySelector('#blBody').addEventListener('click', (e) => {
            if (e.target.closest('#blMoreBtn')) { load(false); return; }
            const card = e.target.closest('[data-bl-season]');
            if (card) openItem(card.getAttribute('data-bl-season'));
        });
    }

    /* ============================================================ 渲染 */
    function renderTabs() {
        const box = shell().querySelector('#blTabs');
        if (!box) return;
        box.innerHTML = TYPES.map((t) => '<button type="button" class="bl-tab' + (t.key === S.type ? ' is-on' : '')
            + '" data-bl-type="' + t.key + '"><span>' + t.icon + '</span>' + esc(t.name) + '</button>').join('');
    }

    /**
     * 筛选区：每个 field 一行胶囊。
     * ★ 年份字段（release_date/year）的 keyword 是「区间字符串」，不能直接回传；
     *   用它的 name（"2024"）当值，后端再按分类拼成正确区间。
     */
    function renderFilters() {
        const box = shell().querySelector('#blFilters');
        if (!box) return;
        if (!S.filters.length) { box.innerHTML = ''; return; }
        box.innerHTML = S.filters.map((f) => {
            const isYear = /release_date|year/.test(f.field);
            const cells = f.values.map((v) => {
                const kw = isYear ? (/^\d{4}$/.test(v.name) ? v.name : '-1') : v.keyword;
                if (!kw) return '';
                const on = kw === '-1' ? !S.sel[f.field] : (S.sel[f.field] === kw);
                return '<button type="button" class="bl-chip' + (on ? ' is-on' : '') + '"'
                    + ' data-bl-field="' + esc(f.field) + '" data-bl-kw="' + esc(kw) + '">'
                    + esc(v.name) + '</button>';
            }).join('');
            if (!cells) return '';
            return '<div class="bl-filter-row"><span class="bl-filter-name">' + esc(f.name || f.field) + '</span>'
                + '<div class="bl-chips">' + cells + '</div></div>';
        }).join('');
    }

    function cardHtml(it) {
        const badge = it.badge ? '<span class="bl-badge">' + esc(it.badge) + '</span>' : '';
        const score = Number(it.score) || 0;
        return ''
            + '<div class="bl-card" data-bl-season="' + esc(it.seasonId) + '">'
            + '  <div class="bl-cover">' + (it.cover
                ? '<img src="' + esc(it.cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display=\'none\'">'
                : '') + badge + '</div>'
            + '  <div class="bl-info">'
            + '    <div class="bl-title" title="' + esc(it.title) + '">' + esc(it.title) + '</div>'
            + '    <div class="bl-meta">'
            + (score ? '<span class="bl-score">★' + score + '</span>' : '')
            + (it.indexShow ? '<span>' + esc(it.indexShow) + '</span>' : '')
            + '    </div>'
            + '  </div>'
            + '</div>';
    }

    function renderBody() {
        const body = shell().querySelector('#blBody');
        if (!body) return;
        if (S.loading && !S.items.length) { body.innerHTML = '<div class="bl-empty">加载中…</div>'; return; }
        if (!S.items.length) { body.innerHTML = '<div class="bl-empty">没有找到内容，换个筛选试试</div>'; return; }
        const more = S.hasMore
            ? '<div class="bl-more"><button type="button" class="btn btn-sm btn-secondary" id="blMoreBtn"'
              + (S.loading ? ' disabled' : '') + '>' + (S.loading ? '加载中…' : '加载更多') + '</button></div>'
            : '';
        body.innerHTML = '<div class="bl-grid">' + S.items.map(cardHtml).join('') + '</div>' + more;
    }

    function render() {
        renderTabs();
        renderFilters();
        renderBody();
        const t = shell().querySelector('#blTotal');
        if (t) t.textContent = S.total ? ('共 ' + S.total + ' 部') : '';
    }

    /* ============================================================ 数据 */
    async function load(reset) {
        if (S.loading) return;
        S.loading = true;
        if (reset) { S.page = 1; S.items = []; S.total = 0; }
        renderBody();
        try {
            const q = ['type=' + encodeURIComponent(S.type), 'page=' + S.page, 'pageSize=' + PAGE_SIZE];
            for (const [field, kw] of Object.entries(S.sel)) {
                if (!kw || kw === '-1') continue;
                if (field === 'area') q.push('area=' + encodeURIComponent(kw));
                else if (field === 'style_id') q.push('style=' + encodeURIComponent(kw));
                else if (field === 'season_status') q.push('status=' + encodeURIComponent(kw));
                else if (/release_date|year/.test(field)) q.push('year=' + encodeURIComponent(kw));
            }
            const r = await api('/api/bilibili/catalog?' + q.join('&'), { timeout: 25000 });
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '接口返回异常');
            const d = r.data || {};
            S.items = reset ? (d.items || []) : S.items.concat(d.items || []);
            S.filters = d.filters || S.filters;
            S.total = Number(d.total) || 0;
            S.hasMore = !!d.hasMore;
        } catch (e) {
            if (reset) S.items = [];
            if (typeof showNotification === 'function') showNotification('B站影视加载失败', e.message);
        } finally {
            S.loading = false;
            render();
        }
    }

    /**
     * 点卡片：写进 series 表，然后跳追剧/追番详情（选集/播放/进度全部复用）。
     */
    async function openItem(seasonId) {
        const it = S.items.find((x) => String(x.seasonId) === String(seasonId));
        if (!it) return;
        const def = typeDef(S.type);
        if (typeof showNotification === 'function') showNotification('正在打开', it.title);
        try {
            const r = await api('/api/series/upsert', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: it.title,
                    provider: 'bilibili',
                    providerId: 'season:' + it.seasonId,
                    type: def.seriesType,
                    overview: it.subTitle || '',
                    posterPath: it.cover || '',
                    airDate: String(it.indexShow || '').replace(/[^\d年月日\-]/g, '').slice(0, 20),
                    status: it.isFinish ? 'finished' : 'ongoing',
                    episodeCount: 0,
                }),
                timeout: 20000,
            });
            if (!r || r.code !== 0 || !r.data || !r.data.id) {
                throw new Error((r && r.msg) || '写入追剧库失败');
            }
            const sid = Number(r.data.id);
            // 切到追剧/追番页，等它渲染完再打开详情
            if (typeof switchView === 'function') switchView(def.seriesType === 'cartoon' ? 'series' : 'drama');
            setTimeout(() => {
                if (window.SeriesView && typeof window.SeriesView.openDetail === 'function') {
                    window.SeriesView.openDetail(sid, { presetTitle: it.title, presetCover: it.cover });
                }
            }, 900);
        } catch (e) {
            if (typeof showNotification === 'function') showNotification('打开失败', e.message);
        }
    }

    /* ============================================================ 生命周期 */
    function show() {
        const el = shell();
        el.style.display = 'block';
        if (!S.built) S.built = true;
        render();
        if (!S.items.length && !S.loading) load(true);
    }

    function hide() {
        const el = root();
        if (el) el.style.display = 'none';
    }

    window.BiliView = { show, hide, reload: () => load(true), _state: S };
})();

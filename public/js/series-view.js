// ================================================================
// series-view.js —— 追番（v4，Kazumi 式「先选源 → 再全集顺序看」）
//
//   首页：Hero 大 Banner → 本周放送（周一~周日）→ 热门排行 → 我的追番海报墙
//   详情：点番先并发搜全部在线源 → 用户选一个源 → 直接拉这个源的全集
//         → 点集数播放，播完自动下一集（进度写回 episode_progress）
//
//   纪律：
//   · 颜色只取语义令牌（--text/--text-muted/--bg-elevated/--border/--primary）
//   · 事件委托（data-act），不用内联 onclick
//   · 所有渲染入口都要能容忍「接口失败/为空」，绝不把页面卡在加载态
// ================================================================
(function () {
    'use strict';

    /* v6.9.9：同一套视图同时服务「追番」与「追剧」。
       两者的看板/详情/选源/选集/进度逻辑完全一致，只有三处不同：
         1) 数据过滤 type（cartoon / drama）
         2) 多源搜索的 media（anime / drama，决定搜动漫源还是 MacCMS 剧集源）
         3) 文案（追番 / 追剧）
       因此不做两份代码，用 VIEW 参数区分。 */
    let ROOT_ID = 'seriesView';
    let VIEW_TYPE = 'cartoon';

    const COPY = {
        cartoon: {
            title: '追番',
            followLabel: '追番中',
            addFollow: '+ 加入追番',
            addFollowShort: '+ 追番',
            followed: '✓ 已追番',
            mine: '我的追番',
            searchPlaceholder: '搜索番剧：我的追番 / 在线番剧库（按 / 聚焦）',
            emptyHint: '还没有追番。点上面的「本周放送」或搜索一部开始。',
        },
        comicdrama: {
            title: '追漫剧',
            followLabel: '追漫中',
            addFollow: '+ 加入追漫',
            addFollowShort: '+ 追漫',
            followed: '✓ 已追漫',
            mine: '我的追漫',
            searchPlaceholder: '搜索漫剧：我的追漫 / 在线漫剧源（按 / 聚焦）',
            emptyHint: '还没有追漫剧。从下面的动画剧集里挑一部，或搜索后加入。',
        },
        drama: {
            title: '追剧',
            followLabel: '追剧中',
            addFollow: '+ 加入追剧',
            addFollowShort: '+ 追剧',
            followed: '✓ 已追剧',
            mine: '我的追剧',
            searchPlaceholder: '搜索剧集：我的追剧 / 在线剧集源（按 / 聚焦）',
            emptyHint: '还没有追剧。搜索一部剧，或从「正在热播」里挑一部开始。',
        },
    };
    const T = () => COPY[VIEW_TYPE] || COPY.cartoon;

    const LS_LAST_SRC = 'cv.svLastSource';

    const STATUS_LABELS_BASE = { planned: '计划看', onhold: '搁置', completed: '已完成', dropped: '抛弃' };
    /* 追番显示「追番中」，追剧显示「追剧中」——同一个 watching 状态 */
    function statusLabels() {
        return Object.assign({ watching: T().followLabel }, STATUS_LABELS_BASE);
    }
    const STATUS_ORDER = ['watching', 'planned', 'onhold', 'completed', 'dropped'];

    const S = {
        built: false,
        bound: false,
        tab: '',
        board: [],
        calDays: [],
        calItems: [],
        calDay: '',
        calScore: {},
        rank: [],
        heroItems: [],
        heroIndex: 0,
        heroTimer: 0,
        ratings: {},
        ratingTried: {},
        ratingRetried: {},
        detail: null,
        detailSeq: 0,
        sources: [],
        srcSeq: 0,
        epSeq: 0,
        playSeq: 0,
        srcPicked: '',
        season: null,
        dlData: null,
        dlTimer: 0,
        /* v6.9.2：追番页搜索（输入即搜）与历史观看 */
        searchTimer: 0,
        searchSeq: 0,
        searchKw: '',
        history: [],
        /* 2026-12：在线库存筛选与分页 */
        cat: { area: '全部', year: '全部', type: '全部', page: 1, items: [], hasMore: false, loading: false, total: 0, error: '' },
        catSeq: 0,
        catTimer: 0,
        catFilters: null,
        catIndexStarted: false,
        catIndexTimer: 0,
    };

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    const api = async (url, opts) => {
        const o = Object.assign({ credentials: 'same-origin' }, opts || {});
        /* 有 body 的请求必须显式带 JSON Content-Type，否则 express.json() 不解析，req.body = {} */
        if (o.body && typeof o.body === 'string') {
            o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
        }
        const ms = Number(o.timeout) || 20000;
        delete o.timeout;
        const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timer = null;
        if (ac) {
            o.signal = ac.signal;
            timer = setTimeout(() => ac.abort(), ms);
        }
        try {
            const r = await fetch(url, o);
            return r.json();
        } catch (e) {
            if (e && e.name === 'AbortError') throw new Error('请求超时（' + Math.round(ms / 1000) + 's）');
            throw e;
        } finally {
            if (timer) clearTimeout(timer);
        }
    };

    const notify = (title, body) => {
        if (typeof window.showNotification === 'function') window.showNotification(title, body || '');
    };

    function root() { return document.getElementById(ROOT_ID); }
    function ensureHost(id) {
        let host = document.getElementById(id);
        if (!host) { host = document.createElement('div'); host.id = id; document.body.appendChild(host); }
        return host;
    }
    const q = (sel) => document.querySelector(sel);

    // ================================================================
    // 评分（Bangumi）
    // ================================================================
    function ratingOf(seriesId) {
        const id = Number(seriesId);
        const r = S.ratings[id];
        if (r && r.score) return r;
        const sc = S.calScore[id];
        return sc ? { score: Number(sc), votes: 0, rank: 0, fallback: true } : null;
    }

    function applyRatings() {
        document.querySelectorAll('[data-rating-sid]').forEach((el) => {
            const r = ratingOf(el.getAttribute('data-rating-sid'));
            if (r && r.score) {
                el.textContent = '★ ' + Number(r.score).toFixed(1);
                el.style.display = '';
                el.title = r.fallback ? '放送表评分' : ('Bangumi 评分' + (r.votes ? ' · ' + r.votes + ' 人评分' : ''));
            } else {
                el.style.display = 'none';
            }
        });
    }

    /* ================= D5.1 我的评价（整部番） =================
       存 series.myRating / myComment，与 Bangumi 的「他人评分」是两个独立维度：
       顶部 ★ 是别人给的，这里是我自己给的。 */
    let myRating = 0;

    function paintStars() {
        const box = document.getElementById('svdStars');
        if (!box) return;
        box.textContent = '';
        for (let i = 1; i <= 10; i++) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'svd-star' + (i <= myRating ? ' on' : '');
            b.setAttribute('role', 'radio');
            b.setAttribute('aria-checked', i === myRating ? 'true' : 'false');
            b.setAttribute('aria-label', i + ' 分');
            b.dataset.score = String(i);
            b.textContent = '★';
            b.addEventListener('click', () => { myRating = i; paintStars(); });
            box.appendChild(b);
        }
        const stat = document.getElementById('svdRatingStat');
        if (stat) stat.textContent = myRating ? ('我给了 ' + myRating + ' / 10') : '还没打分';
    }

    async function bindRatingBlock(series) {
        const sid = Number(series && series.id);
        if (!sid) return;
        myRating = 0;
        const ta = document.getElementById('svdComment');
        const stat = document.getElementById('svdCommentStat');
        const upd = () => { if (stat && ta) stat.textContent = ta.value.length + ' / 200'; };
        if (ta) {
            ta.value = '';
            ta.addEventListener('input', upd);
        }
        paintStars();
        upd();

        try {
            const r = await api('/api/series/my-ratings?seriesId=' + sid, { timeout: 20000 });
            const my = r && r.code === 0 && r.data && r.data.my;
            if (!my) return;
            // 详情面板可能已被关掉/换番了 —— 写回前确认 DOM 还是同一部
            if (!document.getElementById('svdStars')) return;
            myRating = Number(my.rating) || 0;
            if (ta) ta.value = my.shortComment || '';
            paintStars();
            upd();
        } catch (e) { /* 读不到就保持空态，不阻塞详情页 */ }
    }

    async function saveMyRating(seriesId) {
        const ta = document.getElementById('svdComment');
        const stat = document.getElementById('svdRatingStat');
        const sid = Number(seriesId);
        if (!sid) {
            if (stat) stat.textContent = '保存失败：未识别到番剧';
            return;
        }
        try {
            // body 必须是 string：api() 只在 string 时补 Content-Type: application/json，
            // 传对象会让 express.json() 不解析 → req.body = {}（曾实测报「缺少 seriesId」）。
            const r = await api('/api/series/my-rating', {
                method: 'POST',
                body: JSON.stringify({ seriesId: sid, rating: myRating, shortComment: ta ? ta.value : '' }),
                timeout: 20000
            });
            if (r && r.code === 0) {
                if (stat) stat.textContent = '已保存 · ' + (myRating ? (myRating + ' / 10') : '未评分');
            } else if (stat) {
                stat.textContent = '保存失败：' + ((r && r.msg) || '未知错误');
            }
        } catch (e) {
            if (stat) stat.textContent = '保存失败：网络错误';
        }
    }

    /* ================= D5.2 相关作品（AniList 权威关系链） =================
       库里 94 部追番几乎都没有 anilist id，后端会按中文标题搜 AniList 换 id 再取 relations；
       搜不到（冷门译名）返回空数组 —— 前端显示「暂无」而不是报错。 */
    async function loadRelations(series) {
        const sid = Number(series && series.id);
        const list = document.getElementById('svdRelList');
        const stat = document.getElementById('svdRelStat');
        if (!sid || !list || !stat) return;
        list.textContent = '';
        stat.textContent = '正在查询 AniList…';
        try {
            const r = await api('/api/series/relations?seriesId=' + sid, { timeout: 45000 });
            if (!document.getElementById('svdRelList')) return;   // 面板已关
            if (!r || r.code !== 0 || !r.data) {
                stat.textContent = '查询失败：' + ((r && r.msg) || '未知错误');
                return;
            }
            const rels = r.data.relations || [];
            if (!rels.length) {
                stat.textContent = r.data.reason || '暂无相关作品';
                return;
            }
            stat.textContent = 'AniList · ' + rels.length + ' 部相关';
            // 只展示作品关系；CHARACTER 之类已在后端过滤掉
            rels.slice(0, 40).forEach((it) => {
                const row = document.createElement('div');
                row.className = 'svd-rel-item';
                const tag = document.createElement('span');
                tag.className = 'svd-rel-tag svd-rel-' + String(it.relationType || 'other').toLowerCase();
                tag.textContent = it.label || it.relationType || '';
                const title = document.createElement('span');
                title.className = 'svd-rel-title';
                title.textContent = it.title || '(未命名)';
                const meta = document.createElement('span');
                meta.className = 'svd-rel-meta';
                meta.textContent = [it.year || '', it.format || '', it.episodes ? (it.episodes + ' 集') : '']
                    .filter(Boolean).join(' · ');
                row.appendChild(tag);
                row.appendChild(title);
                row.appendChild(meta);
                list.appendChild(row);
            });
        } catch (e) {
            if (stat) stat.textContent = '查询失败：网络错误';
        }
    }

    async function ensureRatings(ids) {
        const need = [...new Set((ids || []).map(Number).filter(Boolean))]
            .filter((id) => S.ratings[id] === undefined && !S.ratingTried[id]);
        if (!need.length) return;
        need.forEach((id) => { S.ratingTried[id] = true; });
        try {
            const r = await api('/api/series/ratings?ids=' + need.slice(0, 60).join(','), { timeout: 35000 });
            if (!r || r.code !== 0 || !r.data) return;
            Object.assign(S.ratings, r.data.ratings || {});
            applyRatings();
            /* 后端预算到点会返回 pending（没来得及查完的）；只补拉一次，避免网络坏时死循环 */
            const pending = (r.data.pending || []).filter((id) => !S.ratingRetried[id]);
            pending.forEach((id) => { S.ratingRetried[id] = true; delete S.ratingTried[id]; });
            if (pending.length) setTimeout(() => ensureRatings(pending), 5000);
        } catch (e) {
            need.forEach((id) => { delete S.ratingTried[id]; });
        }
    }

    // ================================================================
    // 首页数据
    // ================================================================
    async function loadBoard() {
        const box = q('#svBoard');
        if (box && !S.board.length) box.innerHTML = '<div class="sv-empty">加载中…</div>';
        try {
            /* v6.9.9：按 type 过滤，追番页只看 cartoon，追剧页只看 drama */
            const r = await api('/api/series/follows?type=' + encodeURIComponent(VIEW_TYPE));
            S.board = (r && r.code === 0 && Array.isArray(r.data)) ? r.data : [];
        } catch (e) {
            S.board = [];
        }
        renderBoard();
        renderHeadSub();
        ensureRatings(S.board.map((b) => b.id));
    }

    async function loadCalendar(force) {
        const cal = q('#svCalendar');
        if (cal && !S.calDays.length) cal.innerHTML = '<div class="sv-empty-line">加载中…</div>';
        /* v6.9.9：追剧用 TMDB 新剧表，追番用 ACG 日历。两者结构不同，
           这里统一成 {items:[{title,cover,airDate,score,overview,provider,providerId}], days}。 */
        if (VIEW_TYPE === 'drama' || VIEW_TYPE === 'comicdrama') return loadDramaCalendar(force);
        try {
            const r = await api('/api/series/from-calendar' + (force ? '?force=1' : ''), { timeout: 40000 });
            const d = (r && r.code === 0 && r.data) || {};
            S.calItems = Array.isArray(d.items) ? d.items : [];
            S.calDays = Array.isArray(d.days) && d.days.length
                ? d.days
                : groupItemsByDate(S.calItems);
        } catch (e) {
            S.calItems = [];
            S.calDays = [];
        }
        S.calScore = {};
        S.calItems.forEach((it) => {
            if (it.seriesId && it.score) S.calScore[Number(it.seriesId)] = Number(it.score);
        });
        if (!S.calDay || !S.calDays.some((d) => d.date === S.calDay)) {
            S.calDay = S.calDays.length ? S.calDays[0].date : '';
        }
        renderDays();
        renderCalendar();
        S.heroItems = [];
        renderHero();
        renderHeadSub();
        const day = S.calDays.find((d) => d.date === S.calDay);
        ensureRatings(((day && day.items) || []).map((it) => it.seriesId));
    }

    /**
     * 追剧的新剧表（TMDB）。
     * 与追番的 ACG 日历在数据结构上不同，这里转成同一份 {items, days}：
     *   items 里每个条目带 airDate，days 按 airDate 分组（前端按日期标签切换）。
     * 失败时清空并显示一行说明，绝不把页面卡在加载态。
     */
    async function loadDramaCalendar(force) {
        try {
            const kind = VIEW_TYPE === 'comicdrama' ? 'animation' : '';
            const qs = (force ? 'force=1' : '') + (kind ? (force ? '&' : '?') + 'kind=' + kind : '');
            const r = await api('/api/series/drama/calendar' + (qs ? '?' + qs.replace(/^\?/, '') : ''), { timeout: 40000 });
            const d = (r && r.code === 0 && r.data) || {};
            const recent = Array.isArray(d.recent) ? d.recent : [];
            const onAir = Array.isArray(d.onAir) ? d.onAir : [];
            /* 最近首播优先，在播的补在后面（去重：同 providerId 只留一条） */
            const seen = new Set();
            const merged = [];
            recent.concat(onAir).forEach((it) => {
                const key = String(it.providerId || it.title || '');
                if (!key || seen.has(key)) return;
                seen.add(key);
                merged.push(it);
            });
            S.calItems = merged.map((it) => ({
                title: it.title,
                cover: it.cover,
                airDate: it.airDate || '',
                score: it.score || 0,
                overview: it.overview || '',
                provider: it.provider || 'tmdb',
                providerId: it.providerId || '',
                seriesId: 0,          // 还没进库；点「加入追剧」时才建
            }));
            S.calDays = groupItemsByDate(S.calItems);
        } catch (e) {
            S.calItems = [];
            S.calDays = [];
        }
        S.calScore = {};
        S.calItems.forEach((it) => {
            if (it.seriesId && it.score) S.calScore[Number(it.seriesId)] = Number(it.score);
        });
        if (!S.calDay || !S.calDays.some((d) => d.date === S.calDay)) {
            S.calDay = S.calDays.length ? S.calDays[0].date : '';
        }
        renderDays();
        renderCalendar();
        S.heroItems = [];
        renderHero();
        renderHeadSub();
    }

    function groupItemsByDate(items) {        const map = new Map();
        (items || []).forEach((it) => {
            const key = it.date || '';
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(it);
        });
        return [...map.entries()].map(([date, list]) => ({ date, label: date, items: list }));
    }

    async function loadRank(force) {
        const box = q('#svRank');
        if (box && !S.rank.length) box.innerHTML = '<div class="sv-empty-line">加载中…</div>';
        /* v6.9.9：追剧用 TMDB 趋势榜，追番用 ACG 榜 */
        if (VIEW_TYPE === 'drama' || VIEW_TYPE === 'comicdrama') {
            try {
                const kind = VIEW_TYPE === 'comicdrama' ? 'animation' : '';
                const rk = (force ? 'force=1' : '') + (kind ? (force ? '&' : '') + 'kind=' + kind : '');
                const r = await api('/api/series/drama/rank' + (rk ? '?' + rk : ''), { timeout: 30000 });
                const items = (r && r.code === 0 && r.data && r.data.items) ? r.data.items : [];
                S.rank = items.slice(0, 10).map((it, i) => ({
                    rank: i + 1,
                    title: it.title,
                    cover: it.cover,
                    score: it.score,
                    providerId: it.providerId,
                    provider: it.provider || 'tmdb',
                    airDate: it.airDate,
                    year: it.year,
                    overview: it.overview || '',
                }));
            } catch (e) {
                S.rank = [];
            }
            renderRank();
            return;
        }
        try {
            let r = await api('/api/acg/rank?source=fankuhub' + (force ? '&force=1' : ''), { timeout: 30000 });
            let list = (r && r.code === 0 && r.data && r.data.items) ? r.data.items : [];
            if (!list.length) {
                r = await api('/api/acg/rank?source=acghub' + (force ? '&force=1' : ''), { timeout: 30000 });
                list = (r && r.code === 0 && r.data && r.data.items) ? r.data.items : [];
            }
            S.rank = list.slice(0, 10);
        } catch (e) {
            S.rank = [];
        }
        renderRank();
    }

    function renderHeadSub() {
        const el = q('#svHeadSub');
        if (!el) return;
        const calCount = new Set(S.calItems.map((x) => x.title).filter(Boolean)).size;
        el.textContent = (calCount ? calCount + ' 部本周在播' : '') + (S.board.length ? (calCount ? ' · ' : '') + '已追 ' + S.board.length + ' 部' : '');
    }

    // ================================================================
    // 首页渲染
    // ================================================================
    function renderHero() {
        const el = q('#svHero');
        if (!el) return;
        if (S.heroTimer) { clearInterval(S.heroTimer); S.heroTimer = 0; }
        /* 2026-12：追剧/追漫剧不做 Hero。此前这里会给 TMDB 条目建一张
           「模糊背景大图」Banner，用户反馈列表上方一直挂着一层糊掉的图。
           这两个页面直接走筛选条 + 库存网格，信息密度更高。 */
        if (VIEW_TYPE !== 'cartoon') {
            S.heroItems = [];
            el.style.display = 'none';
            el.innerHTML = '';
            return;
        }
        if (!S.heroItems.length) {
            const seen = new Set();
            const pool = S.calItems.filter((it) => it.cover && it.seriesId).filter((it) => {
                const k = String(it.title || '').trim();
                if (!k || seen.has(k)) return false;
                seen.add(k);
                return true;
            });
            S.heroItems = pool.slice(0, 8);
            S.heroIndex = 0;
        }
        if (!S.heroItems.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
        el.style.display = '';
        const it = S.heroItems[S.heroIndex % S.heroItems.length];
        const r = ratingOf(it.seriesId);
        const following = it.followStatus === 'watching';
        const wd = weekdayLabel(it.date);
        const epLabel = it.episode != null ? '第 ' + it.episode + ' 集' : (it.totalEps ? '全 ' + it.totalEps + ' 集' : '放送中');
        const dots = S.heroItems.map((_, i) => '<button class="svh-hero-dot' + (i === S.heroIndex % S.heroItems.length ? ' active' : '')
            + '" data-act="hero-dot" data-idx="' + i + '" aria-label="第' + (i + 1) + '个"></button>').join('');
        el.innerHTML = '<div class="svh-hero-bg"><img src="' + esc(svCover(it.cover)) + '" alt="" loading="lazy"></div>'
            + '<div class="svh-hero-shade"></div>'
            + '<div class="svh-hero-inner">'
            + '<div class="svh-hero-poster"><img src="' + esc(svCover(it.cover)) + '" alt="" loading="lazy"></div>'
            + '<div class="svh-hero-copy">'
            + '<div class="svh-hero-eyebrow">' + esc(wd) + ' · 本周新番</div>'
            + '<h1 class="svh-hero-title">' + esc(it.title) + '</h1>'
            + '<div class="svh-hero-meta">'
            + '<span class="svh-rating big" data-rating-sid="' + esc(it.seriesId) + '" style="display:none"></span>'
            + (r ? '' : '')
            + '<span>' + esc(epLabel) + '</span>'
            + '<span class="svh-chip">' + (following ? T().followLabel : '放送中') + '</span>'
            + '</div>'
            + '<div class="svh-hero-actions">'
            + '<button class="svh-btn primary" data-act="detail" data-sid="' + esc(it.seriesId) + '">查看详情 · 选源播放</button>'
            + '<button class="svh-btn' + (following ? ' ghost' : '') + '" data-act="follow" data-sid="' + esc(it.seriesId) + '" data-title="' + esc(it.title) + '" data-status="watching">'
            + (following ? T().followed : T().addFollow) + '</button>'
            + '</div></div></div>'
            + '<div class="svh-hero-dots">' + dots + '</div>';
        applyRatings();
        if (S.heroItems.length > 1 && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
            S.heroTimer = setInterval(() => {
                S.heroIndex = (S.heroIndex + 1) % S.heroItems.length;
                renderHero();
            }, 8000);
        }
    }

    function weekdayLabel(date) {
        const parts = String(date || '').split('-').map(Number);
        if (parts.length === 3 && parts[0]) {
            const d = new Date(parts[0], parts[1] - 1, parts[2]);
            return '周' + '日一二三四五六'[d.getDay()];
        }
        return '本周';
    }

    function renderDays() {
        const box = q('#svDays');
        if (!box) return;
        if (!S.calDays.length) { box.innerHTML = ''; return; }
        box.innerHTML = S.calDays.map((d, i) => {
            const active = d.date === S.calDay;
            const parts = String(d.date || '').split('-');
            const short = parts.length === 3 ? (Number(parts[1]) + '/' + Number(parts[2])) : '';
            return '<button class="svh-day' + (active ? ' active' : '') + '" data-act="day" data-date="' + esc(d.date) + '">'
                + '<b>' + (i === 0 ? '今天' : weekdayLabel(d.date)) + '</b>'
                + (short ? '<small>' + short + '</small>' : '')
                + '</button>';
        }).join('');
    }

    function renderCalendar() {
        const box = q('#svCalendar');
        if (!box) return;
        const day = S.calDays.find((d) => d.date === S.calDay) || S.calDays[0];
        const items = (day && day.items) || [];
        if (!items.length) {
            box.innerHTML = '<div class="sv-empty-line">' + (S.calDays.length ? '这一天没有放送安排' : '放送表暂无数据，点右上「刷新放送表」重试') + '</div>';
            return;
        }
        box.innerHTML = items.slice(0, 40).map((it) => {
            const sid = Number(it.seriesId) || 0;
            const pid = String(it.providerId || '');
            const following = it.followStatus === 'watching';
            const ep = it.episode != null ? '第 ' + it.episode + ' 集' : (it.totalEps ? '全 ' + it.totalEps + ' 集' : '');
            /* 2026-12：TMDB 周表条目没有 seriesId（还没入库），以前整张卡是 disabled，
               点了完全没反应。现在把 TMDB id 带进 data-*，点击时先 upsert 再开详情。 */
            const importAttrs = pid && !sid
                ? ' data-act="import-open" data-provider="' + esc(it.provider || 'tmdb') + '"'
                    + ' data-pid="' + esc(pid) + '" data-title="' + esc(it.title) + '"'
                    + ' data-cover="' + esc(it.cover || '') + '" data-year="' + esc(it.year || '') + '"'
                    + ' data-air="' + esc(it.airDate || '') + '" data-ov="' + esc(String(it.overview || '').slice(0, 220)) + '"'
                : '';
            const attrs = sid ? ' data-act="detail" data-sid="' + sid + '" role="button" tabindex="0"' : (importAttrs ? importAttrs + ' role="button" tabindex="0"' : '');
            return '<article class="svh-card' + ((sid || importAttrs) ? '' : ' disabled') + '"' + attrs + '>'
                + '<div class="svh-poster">'
                + (it.cover
                    ? '<img src="' + esc(svCover(it.cover)) + '" alt="" loading="lazy" data-t="' + esc(it.title || '') + '"'
                        + ' onerror="this.style.display=\'none\';var p=document.createElement(\'div\');p.className=\'svh-poster-ph\';p.textContent=(this.dataset.t||\'\').slice(0,6);this.parentNode.insertBefore(p,this.parentNode.firstChild)">'
                    : '<div class="svh-poster-ph">' + esc((it.title || '').slice(0, 6)) + '</div>')
                + '<span class="svh-rating" data-rating-sid="' + esc(sid) + '" style="display:none"></span>'
                + (ep ? '<span class="svh-ep-badge">' + esc(ep) + '</span>' : '')
                + (sid
                    ? '<button class="svh-follow' + (following ? ' on' : '') + '" data-act="follow" data-sid="' + sid + '" data-title="' + esc(it.title) + '" data-status="watching">' + (following ? '✓' : T().addFollowShort) + '</button>'
                    : (importAttrs ? '<button class="svh-follow" data-act="import-follow" data-provider="' + esc(it.provider || 'tmdb') + '" data-pid="' + esc(pid) + '" data-title="' + esc(it.title) + '" data-cover="' + esc(it.cover || '') + '" data-year="' + esc(it.year || '') + '" data-air="' + esc(it.airDate || '') + '" data-ov="' + esc(String(it.overview || '').slice(0, 220)) + '">' + T().addFollowShort + '</button>' : ''))
                + '</div>'
                + '<div class="svh-card-title" title="' + esc(it.title) + '">' + esc(it.title) + '</div>'
                + '</article>';
        }).join('');
        applyRatings();
    }

    function renderRank() {
        const box = q('#svRank');
        if (!box) return;
        if (!S.rank.length) {
            box.innerHTML = '<div class="sv-empty-line">排行榜暂时取不到（源不可达），不影响' + T().title + '</div>';
            return;
        }
        box.innerHTML = S.rank.map((it, i) => {
            const cover = String(it.cover || '');
            /* v6.9.9：统一走同源图片代理。
               TMDB 的 image.tmdb.org 在国内常被阻断，而 api.tmdb.org 可达 ——
               服务端代理带 DoH 兜底，能救回一部分；救不回来由 onerror 显示占位。 */
            const proxied = cover ? '/api/acg/cover?u=' + encodeURIComponent(cover) : '';
            const sc = it.score != null ? Number(it.score).toFixed(1) : '';
            const pid = String(it.providerId || '');
            /* 追剧的 TMDB 榜条目没有 seriesId：点击先 upsert 再开详情 */
            const attrs = (VIEW_TYPE !== 'cartoon' && pid)
                ? ' data-act="import-open" data-provider="' + esc(it.provider || 'tmdb') + '" data-pid="' + esc(pid) + '"'
                    + ' data-title="' + esc(it.title) + '" data-cover="' + esc(cover) + '" data-year="' + esc(it.year || '') + '"'
                    + ' data-air="' + esc(it.airDate || '') + '" data-ov="' + esc(String(it.overview || '').slice(0, 220)) + '"'
                : ' data-act="rank-open" data-title="' + esc(it.title) + '"';
            return '<button class="svh-rank-row"' + attrs + '>'
                + '<span class="svh-rank-no' + (i < 3 ? ' top' : '') + '">' + (it.rank || i + 1) + '</span>'
                + '<span class="svh-rank-cover">' + (proxied ? '<img src="' + esc(proxied) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">' : '') + '</span>'
                + '<span class="svh-rank-main"><b title="' + esc(it.title) + '">' + esc(it.title) + '</b>'
                + '<small>' + esc((it.tags || []).slice(0, 2).join(' · ') || it.source || '') + '</small></span>'
                + (sc ? '<span class="svh-rank-score">' + esc(sc) + '</span>' : '')
                + '</button>';
        }).join('');
    }

    function renderBoard() {
        const box = q('#svBoard');
        if (!box) return;
        const list = (S.board || []).filter((b) => !S.tab || b.followStatus === S.tab);
        const count = q('#svMineCount');
        if (count) count.textContent = S.board.length ? '共 ' + S.board.length + ' 部' : '';
        if (!list.length) {
            const tips = {
                watching: '还没有在追的番。从上面的本周放送点「查看详情」选个源就能看。',
                planned: '计划看列表是空的。',
                onhold: '搁置列表是空的。',
                completed: '还没有已完成的番。',
                dropped: '抛弃列表是空的。',
            };
            box.innerHTML = '<div class="sv-empty">' + (tips[S.tab] || '暂无数据，去本周放送挑一部吧') + '</div>';
            return;
        }
        box.innerHTML = list.map((b) => {
            const total = Number(b.episodeTotal || 0);
            const watched = Number(b.watchedCount || 0);
            const pct = total ? Math.round(watched / total * 100) : 0;
            const next = b.nextEpisode;
            const nextId = b.nextEpisodeId;
            const label = next != null ? '▶ 继续看第 ' + next + ' 集' : (total ? '✓ 已看完' : '▶ 打开选源');
            /* ★ 2026-12 统一进度组件：追番墙原来有自己的 .svh-pct/.svh-prog 一套，
               和影视/漫画/小说的进度样式对不上。现在统一走 window.PV。 */
            const svhInfo = window.PV ? window.PV.fromPct(pct, false) : null;
            const svhBadge = (svhInfo && pct > 0)
                ? window.PV.badge(svhInfo, { text: pct >= 100 ? '✓ 已看完' : '已看 ' + pct + '%' })
                : (pct > 0 ? '<span class="svh-pct">' + pct + '%</span>' : '');
            const svhBar = window.PV
                ? window.PV.bar(svhInfo)
                : (pct > 0 ? '<span class="svh-prog"><i style="width:' + pct + '%"></i></span>' : '');
            /* 「继续看第 N 集」原来 data-act="detail" 只开详情页，文案与行为不符。
               有 nextEpisodeId 时走 resume-history 真续播（保留集数与进度）；
               没有（未入库/已看完）才退回开详情页。 */
            const act = (next != null && nextId != null)
                ? ' data-act="resume-history" data-sid="' + b.id + '" data-eid="' + esc(nextId) + '"'
                : ' data-act="detail" data-sid="' + b.id + '"';
            return '<article class="svh-card svh-mine-card' + (b.followStatus !== 'watching' ? ' off' : '') + '" data-act="detail" data-sid="' + b.id + '" role="button" tabindex="0">'
                + '<div class="svh-poster">'
                + (b.posterPath ? '<img src="' + esc(svCover(b.posterPath)) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">' : '<div class="svh-poster-ph">' + esc((b.title || '').slice(0, 6)) + '</div>')
                + '<span class="svh-rating" data-rating-sid="' + esc(b.id) + '" style="display:none"></span>'
                + svhBadge
                + svhBar
                + (b.followStatus && b.followStatus !== 'watching' ? '<span class="svh-state">' + esc(statusLabels()[b.followStatus] || b.followStatus) + '</span>' : '')
                + '</div>'
                + '<div class="svh-card-title" title="' + esc(b.title) + '">' + esc(b.title) + '</div>'
                + '<div class="svh-card-sub">已看 ' + watched + ' / ' + total + ' 集</div>'
                + '<button class="svh-continue"' + act + '>' + label + '</button>'
                + '</article>';
        }).join('');
        applyRatings();
    }

    /**
     * 把卡片上的元数据（TMDB / 库存源）落成 series 行。
     * 追剧周表/榜单以前只有元数据、没有 seriesId，卡片被渲染成 disabled；
     * 现在点一下先入库，再走既有的详情 → 选源 → 播放链路。
     */
    async function importCatalogItem(btn) {
        const title = String(btn.getAttribute('data-title') || '').trim();
        if (!title) throw new Error('缺少标题');
        const provider = String(btn.getAttribute('data-provider') || 'tmdb');
        const pid = String(btn.getAttribute('data-pid') || '').trim();
        const r = await api('/api/series/upsert', {
            method: 'POST',
            body: JSON.stringify({
                title,
                provider,
                providerId: pid || (title + '|' + VIEW_TYPE),
                type: VIEW_TYPE,
                posterPath: String(btn.getAttribute('data-cover') || ''),
                airDate: String(btn.getAttribute('data-air') || btn.getAttribute('data-year') || ''),
                overview: String(btn.getAttribute('data-ov') || ''),
                status: 'ongoing',
            }),
        });
        if (!r || r.code !== 0 || !r.data) throw new Error((r && r.msg) || '创建条目失败');
        return r.data;
    }

    async function importAndOpen(btn) {
        const old = btn.disabled;
        btn.disabled = true;
        try {
            const row = await importCatalogItem(btn);
            if (row) openDetail(row.id);
        } catch (e) {
            notify('打开失败', e.message || '网络异常');
        } finally {
            btn.disabled = old;
        }
    }

    // ================================================================
    // 2026-12：在线库存（地区 / 年份 / 类型 + 分页 + 本地索引）
    // ================================================================
    function catReset(view) {
        S.cat = { view: view || VIEW_TYPE, area: '全部', year: '全部', type: '全部', page: 1, items: [], hasMore: false, loading: false, total: 0, error: '' };
        S.catFilters = null;
        S.catSeq++;
    }

    async function loadCatalogFilters() {
        if (S.catFilters && S.catFilters.view === VIEW_TYPE) return S.catFilters;
        let data = null;
        try {
            const r = await api('/api/series/catalog/filters?view=' + encodeURIComponent(VIEW_TYPE), { timeout: 15000 });
            if (r && r.code === 0 && r.data) data = r.data;
        } catch (e) { /* 降级为「全部」一个选项 */ }
        if (!data || data.view !== VIEW_TYPE) {
            data = { view: VIEW_TYPE, areas: ['全部'], years: ['全部'], types: ['全部'] };
        }
        S.catFilters = data;
        return data;
    }

    function fillSelect(sel, values, current) {
        if (!sel) return;
        const list = Array.isArray(values) && values.length ? values : ['全部'];
        const cur = list.includes(current) ? current : '全部';
        sel.innerHTML = list.map((v) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>').join('');
    }

    async function initCatalog() {
        const f = await loadCatalogFilters();
        if (f.view !== VIEW_TYPE) return;         // 筛选还没回来就切走了
        if (!f.areas.includes(S.cat.area)) S.cat.area = '全部';
        if (!f.years.includes(S.cat.year)) S.cat.year = '全部';
        if (!f.types.includes(S.cat.type)) S.cat.type = '全部';
        fillSelect(q('#svFilterArea'), f.areas, S.cat.area);
        fillSelect(q('#svFilterYear'), f.years, S.cat.year);
        fillSelect(q('#svFilterType'), f.types, S.cat.type);
        /* 追番走 TMDB 实时 discover，没有「本地全量索引」这一步 */
        const syncBtn = q('#svCatalogSync');
        if (syncBtn) syncBtn.hidden = VIEW_TYPE === 'cartoon';
        const idxEl = q('#svCatalogIdx');
        if (idxEl) { idxEl.hidden = VIEW_TYPE === 'cartoon'; if (VIEW_TYPE === 'cartoon') idxEl.textContent = ''; }
        loadCatalog(true);
        refreshCatalogIndexStatus();
        ensureCatalogIndex();
    }

    function catalogCard(it) {
        const cover = svCover(it.cover);
        const isSrc = !!it.sourceId && it.sourceId !== 'tmdb';
        const pid = String(it.providerId || it.itemId || '');
        const attrs = ' data-act="catalog-open"'
            + ' data-provider="' + esc(it.provider || (isSrc ? it.sourceId : 'tmdb')) + '"'
            + ' data-pid="' + esc(pid) + '"'
            + ' data-title="' + esc(it.name) + '"'
            + ' data-cover="' + esc(it.cover || '') + '"'
            + ' data-year="' + esc(it.year || '') + '"'
            + ' data-air="' + esc(it.airDate || it.updatedAt || '') + '"'
            + ' data-ov="' + esc(String(it.overview || '').slice(0, 220)) + '"'
            + (isSrc
                ? ' data-source-id="' + esc(it.sourceId) + '" data-source-name="' + esc(it.sourceName || '') + '"'
                    + ' data-detail-url="' + esc(it.detailUrl || '') + '" data-entry-name="' + esc(it.name) + '"'
                    + ' data-factory="' + esc(it.factory || 'maccms') + '"'
                : '');
        const meta = [it.typeName, it.year, it.area].filter(Boolean).join(' · ');
        const badge = String(it.remarks || '').trim();
        return '<article class="svh-card svh-cat-card"' + attrs + ' role="button" tabindex="0">'
            + '<div class="svh-poster">'
            + (cover
                ? '<img src="' + esc(cover) + '" alt="" loading="lazy" data-t="' + esc(it.name) + '"'
                    + ' onerror="this.style.display=\'none\';var p=document.createElement(\'div\');p.className=\'svh-poster-ph\';p.textContent=(this.dataset.t||\'\').slice(0,6);this.parentNode.insertBefore(p,this.parentNode.firstChild)">'
                : '<div class="svh-poster-ph">' + esc(String(it.name || '').slice(0, 6)) + '</div>')
            + (badge ? '<span class="svh-ep-badge">' + esc(badge) + '</span>' : '')
            + (isSrc ? '<span class="svh-src-tag">' + esc(it.sourceName || '源') + '</span>' : '')
            + '</div>'
            + '<div class="svh-card-title" title="' + esc(it.name) + '">' + esc(it.name) + '</div>'
            + '<div class="svh-card-sub">' + esc(meta || '在线库存') + '</div>'
            + '</article>';
    }

    function renderCatalog() {
        const box = q('#svCatalog');
        if (!box) return;
        if (!S.cat.items.length) {
            if (S.cat.error) {
                box.innerHTML = '<div class="sv-empty">库存加载失败：' + esc(S.cat.error)
                    + '<br><button class="svh-more" id="svCatalogRetry" type="button">重试</button></div>';
            } else {
                box.innerHTML = '<div class="sv-empty-line">没有匹配的库存条目，换个筛选条件试试</div>';
            }
            return;
        }
        box.innerHTML = S.cat.items.map(catalogCard).join('');
    }

    function updateCatalogStat(data) {
        const stat = q('#svCatalogStat');
        if (!stat) return;
        const d = data || {};
        const okSrc = (d.sources || []).filter((s) => s.ok).length;
        const parts = ['当前 ' + S.cat.items.length + ' 条'];
        if (S.cat.total) parts.push('源站约 ' + S.cat.total + ' 部');
        if (d.sources && d.sources.length) parts.push('可用源 ' + okSrc + '/' + d.sources.length);
        if (d.fallback) parts.unshift('源站暂不可达，先显示本地索引');
        stat.textContent = parts.join(' · ');
    }

    function queueCatalogLoad() {
        clearTimeout(S.catTimer);
        S.catTimer = setTimeout(() => {
            S.catTimer = 0;
            loadCatalog(true);
        }, 350);
    }

    async function loadCatalog(reset) {
        const box = q('#svCatalog');
        if (!box) return;
        const seq = ++S.catSeq;
        const page = reset ? 1 : S.cat.page + 1;
        S.cat.loading = true;
        if (reset) {
            S.cat.items = [];
            S.cat.hasMore = false;
            box.innerHTML = '<div class="sv-empty-line">正在从源站读取库存…</div>';
        }
        const more = q('#svCatalogMore');
        if (more) { more.disabled = true; more.textContent = '加载中…'; }
        const stat = q('#svCatalogStat');
        if (reset && stat) stat.textContent = '正在读取…';
        try {
            const u = '/api/series/catalog?view=' + encodeURIComponent(VIEW_TYPE)
                + '&area=' + encodeURIComponent(S.cat.area)
                + '&year=' + encodeURIComponent(S.cat.year)
                + '&type=' + encodeURIComponent(S.cat.type)
                + '&page=' + page;
            const r = await api(u, { timeout: 60000 });
            if (seq !== S.catSeq) return;
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '库存加载失败');
            const d = r.data || {};
            const items = Array.isArray(d.items) ? d.items : [];
            S.cat.items = reset ? items : S.cat.items.concat(items);
            S.cat.page = page;
            S.cat.hasMore = !!d.hasMore && items.length > 0;
            S.cat.total = Number(d.total) || 0;
            S.cat.error = d.error || '';
            renderCatalog();
            updateCatalogStat(d);
        } catch (e) {
            if (seq !== S.catSeq) return;
            S.cat.error = e.message || '库存加载失败';
            if (reset) renderCatalog();
            else notify('加载更多失败', S.cat.error);
        } finally {
            if (seq === S.catSeq) {
                S.cat.loading = false;
                const m = q('#svCatalogMore');
                if (m) { m.disabled = false; m.textContent = '加载更多'; m.hidden = !S.cat.hasMore; }
            }
        }
    }

    function catalogIndexTick() {
        if (S.catIndexTimer) { clearInterval(S.catIndexTimer); S.catIndexTimer = 0; }
        const view = VIEW_TYPE;
        S.catIndexTimer = setInterval(async () => {
            /* 切到别的入口后，旧视图的轮询必须自己停 —— 否则追番页会显示
               「电影天堂 · 短剧」这种追剧索引的进度。 */
            if (view !== VIEW_TYPE) { clearInterval(S.catIndexTimer); S.catIndexTimer = 0; return; }
            const r0 = root();
            if (!r0 || r0.style.display === 'none') return;
            try {
                const r = await api('/api/series/catalog/status?view=' + encodeURIComponent(view), { timeout: 12000 });
                if (!r || r.code !== 0 || !r.data) return;
                const s = r.data;
                const stat = q('#svCatalogIdx');
                if (stat) {
                    stat.textContent = s.indexed
                        ? ('已收录 ' + Number(s.indexed || 0).toLocaleString('zh-CN') + ' 部'
                            + (s.running ? ' · 同步中 ' + (s.current || '…') : ''))
                        : '';
                    if (s.error) stat.textContent += ' · ' + s.error;
                }
                if (!s.running) { clearInterval(S.catIndexTimer); S.catIndexTimer = 0; }
            } catch (e) { /* 状态查询失败不打扰用户 */ }
        }, 5000);
    }

    /** 只读一次索引进度：显示「已收录 N 部」，不自动启动抓取。
     *  后台全量抓取会和前台搜索/图片共用同一个代理出口，曾把追番库存的
     *  TMDB 请求拖到 6 秒以上；改成用户点「同步库存」才跑。 */
    async function refreshCatalogIndexStatus() {
        if (VIEW_TYPE === 'cartoon') return;
        try {
            const r = await api('/api/series/catalog/status?view=' + encodeURIComponent(VIEW_TYPE), { timeout: 12000 });
            if (!r || r.code !== 0 || !r.data) return;
            const s = r.data;
            const stat = q('#svCatalogIdx');
            if (stat) {
                stat.textContent = s.indexed
                    ? ('已收录 ' + Number(s.indexed || 0).toLocaleString('zh-CN') + ' 部' + (s.running ? ' · 同步中' : ' · 可继续同步'))
                    : '';
            }
            if (s.running) catalogIndexTick();
        } catch (e) { /* 忽略 */ }
    }

    /** 页面空闲 15 秒后再补「全量库存索引」：用户先看到的永远是实时筛选结果，
     *  后台抓取只补离线搜索的底子。手动点「同步库存」可立即开始。 */
    function ensureCatalogIndex() {
        if (VIEW_TYPE === 'cartoon') return;
        if (S.catIndexStarted === VIEW_TYPE) return;
        S.catIndexStarted = VIEW_TYPE;
        const view = VIEW_TYPE;
        setTimeout(() => {
            if (view !== VIEW_TYPE) return;
            api('/api/series/catalog/index', {
                method: 'POST',
                body: JSON.stringify({ view }),
                timeout: 20000,
            }).then((r) => {
                if (r && r.code === 0 && r.data && r.data.running) catalogIndexTick();
            }).catch(() => {});
        }, 15000);
    }

    async function openCatalogCard(btn) {
        const old = btn.disabled;
        btn.disabled = true;
        try {
            const row = await importCatalogItem(btn);
            const srcId = btn.getAttribute('data-source-id') || '';
            const detailUrl = btn.getAttribute('data-detail-url') || '';
            const preset = (srcId && detailUrl) ? {
                sourceId: srcId,
                sourceName: btn.getAttribute('data-source-name') || srcId,
                detailUrl,
                entryName: btn.getAttribute('data-entry-name') || btn.getAttribute('data-title') || '',
                factory: btn.getAttribute('data-factory') || 'maccms',
                score: 1,
            } : null;
            openDetail(row.id, preset);
        } catch (e) {
            notify('打开失败', e.message || '网络异常');
        } finally {
            btn.disabled = old;
        }
    }

    // ================================================================
    // 详情（源优先）
    // ================================================================
    async function openDetail(seriesId, preset) {
        const sid = Number(seriesId);
        if (!sid) return;
        const host = ensureHost('svDetailHost');
        const seq = ++S.detailSeq;
        S.detail = null;
        S.season = null;
        window.__svSeason = null;
        S.sources = [];
        S.srcPicked = '';
        host.innerHTML = '<div class="svd-mask"><div class="svd-panel svd-loading"><span class="svd-spin"></span>正在打开…</div></div>';
        document.body.classList.add('sv-detail-open');
        let d;
        try {
            const r = await api('/api/series/' + sid + '/detail', { timeout: 25000 });
            if (seq !== S.detailSeq) return;
            if (!r || r.code !== 0 || !r.data) throw new Error((r && r.msg) || '番剧不存在');
            d = r.data;
        } catch (e) {
            if (seq !== S.detailSeq) return;
            host.innerHTML = '<div class="svd-mask" data-act="close-detail"><div class="svd-panel svd-loading">打开失败：' + esc(e.message)
                + '<button class="svd-btn" data-act="close-detail">关闭</button></div></div>';
            return;
        }
        S.detail = d;
        renderDetail();
        ensureRatings([sid]);
        /* 从「在线库存」点进来的条目已经知道具体源和详情页：
           直接取这一源的剧集，不再花 20~40 秒并发搜全部源。
           用户点「重新搜源」时仍可回到多源列表。 */
        if (preset && preset.sourceId && preset.detailUrl) {
            S.sources = [preset];
            renderSources({ scanned: 1, states: {} }, { preset: true });
            setTimeout(() => {
                if (!S.season && S.detail === d) pickSource(preset, { auto: true });
            }, 60);
        } else {
            searchSources(false);
        }
    }

    function renderDetail() {
        const d = S.detail;
        const host = document.getElementById('svDetailHost');
        if (!d || !host) return;
        const s = d.series || {};
        const following = d.followStatus || '';
        const localCount = (d.episodes || []).filter((e) => e.movieId).length;
        // P2 多季：后端 getSeriesDetail 已返回 seasons；单季番不给多余控件
        const seasons = Array.isArray(d.seasons) ? d.seasons : [];
        const curSeason = Number(d.currentSeason) || (seasons[0] ? Number(seasons[0].seasonNo) : 1) || 1;
        const year = String(s.airDate || '').slice(0, 4);
        const meta = [
            '<span class="svd-score" data-rating-sid="' + esc(s.id) + '" style="display:none"></span>',
            year ? '<span>' + esc(year) + '</span>' : '',
            s.episodeCount ? '<span>全 ' + esc(s.episodeCount) + ' 集</span>' : '',
            '<span>' + (s.status === 'finished' ? '已完结' : '放送中') + '</span>',
        ].filter(Boolean).join('<i class="svd-dot"></i>');
        host.innerHTML = '<div class="svd-mask" data-act="close-detail">'
            + '<div class="svd-panel" role="dialog" aria-modal="true" aria-label="番剧详情" data-sid="' + esc(s.id) + '">'
            + '<button class="svd-close" data-act="close-detail" aria-label="关闭">✕</button>'
            + '<div class="svd-hero">'
            + '<div class="svd-poster">'
            + (s.posterPath ? '<img src="' + esc(svCover(s.posterPath)) + '" alt="" onerror="this.style.display=\'none\'">' : '<div class="svd-poster-ph">' + esc((s.title || '').slice(0, 6)) + '</div>')
            + '</div>'
            + '<div class="svd-info">'
            + '<div class="svd-eyebrow">' + esc(s.originalTitle || '动画') + '</div>'
            + '<h2 class="svd-title">' + esc(s.title) + '</h2>'
            + '<div class="svd-meta">' + meta + '</div>'
            + '<p class="svd-overview" data-act="toggle-overview">' + esc(s.overview || '暂无简介。') + '</p>'
            + '<div class="svd-actions">'
            + '<button class="svd-btn primary" data-act="continue-watch">▶ 继续观看</button>'
            + '<select class="svd-follow" aria-label="追番状态">'
            + '<option value=""' + (!following ? ' selected' : '') + '>未追番</option>'
            + STATUS_ORDER.map((st) => '<option value="' + st + '"' + (following === st ? ' selected' : '') + '>' + statusLabels()[st] + '</option>').join('')
            + '</select>'
            + '<button class="svd-btn" data-act="search-bt" data-title="' + esc(s.title) + '">🔍 搜 BT</button>'
            + '<button class="svd-btn" data-act="wiki" data-title="' + esc(s.title) + '">📖 资料</button>'
            + '<button class="svd-btn" data-act="rescan">↻ 重新搜源</button>'
            + '</div></div></div>'
            + '<div class="svd-body">'
            /* P2 多季显式 UI：只有真的有多季才渲染选择器（单季番不给用户多余控件） */
            + (seasons.length > 1
                ? '<div class="svd-block" id="svdSeasonBlock">'
                  + '<div class="svd-block-head"><h4>季</h4><span class="svd-stat" id="svdSeasonStat">共 ' + seasons.length + ' 季</span></div>'
                  + '<div class="svd-season-tabs" id="svdSeasonTabs" role="tablist">'
                  + seasons.map((se) =>
                      '<button class="svd-season-tab' + (Number(se.seasonNo) === Number(curSeason) ? ' active' : '') + '"'
                      + ' role="tab" data-act="switch-season" data-season="' + esc(se.seasonNo) + '"'
                      + ' aria-selected="' + (Number(se.seasonNo) === Number(curSeason) ? 'true' : 'false') + '">'
                      + esc(se.title || ('第 ' + se.seasonNo + ' 季'))
                      + (se.episodeCount ? '<span class="svd-season-n">' + se.episodeCount + '</span>' : '')
                      + '</button>').join('')
                  + '</div></div>'
                : '')
            + '<div class="svd-block" id="svdSrcBlock">'
            + '<div class="svd-block-head"><h4>播放源</h4><span class="svd-stat" id="svdSrcStat">正在并发搜索所有在线源…</span></div>'
            + '<div class="svd-src-list" id="svdSrcList">' + '<div class="svd-src-skel"></div>'.repeat(3) + '</div>'
            + '<div class="svd-src-foot" id="svdSrcFoot"></div>'
            + '</div>'
            + '<div class="svd-block" id="svdEpsBlock" style="display:none">'
            /* 文案区分：这个按钮只切面板显示（回到源列表），并不换源；
               真正的「换源」在播放器抽屉的下拉与番剧解析页。原名「← 换源」会误导。 */
            + '<div class="svd-block-head"><button class="svd-back" data-act="back-src">← 返回源列表</button>'
            + '<span class="svd-src-name" id="svdEpsSource"></span><span class="svd-stat" id="svdEpsStat"></span></div>'
            + '<div class="svd-ep-hero" id="svdEpHero"></div>'
            + '<div class="svd-ep-grid" id="svdEpGrid"></div>'
            + '<div class="svd-note">点击集数播放 · 播完自动下一集 · 进度自动记录</div>'
            + '</div>'
            /* D5.1 我的评价（整部番的评分 + 短评，落 media_progress 之外的 episode_progress）
               D5.2 相关作品（AniList 权威关系链：续作/前传/番外/改编） */
            + '<div class="svd-block" id="svdRatingBlock">'
            + '<div class="svd-block-head"><h4>我的评价</h4><span class="svd-stat" id="svdRatingStat"></span></div>'
            + '<div class="svd-rating-row">'
            + '<div class="svd-stars" id="svdStars" role="radiogroup" aria-label="我的评分"></div>'
            + '<button class="svd-btn" data-act="clear-rating" id="svdRatingClear">清除</button>'
            + '</div>'
            + '<textarea class="svd-comment" id="svdComment" maxlength="200" rows="2" placeholder="写一句短评（最多 200 字）…"></textarea>'
            + '<div class="svd-rating-foot"><span class="svd-stat" id="svdCommentStat">0 / 200</span>'
            + '<button class="svd-btn primary" data-act="save-rating" id="svdRatingSave">保存评价</button></div>'
            + '</div>'
            + '<div class="svd-block" id="svdRelBlock">'
            + '<div class="svd-block-head"><h4>相关作品</h4><span class="svd-stat" id="svdRelStat">正在查询 AniList…</span></div>'
            + '<div class="svd-rel-list" id="svdRelList"></div>'
            + '</div>'
            + '</div></div></div>';
        applyRatings();
        const sel = host.querySelector('.svd-follow');
        if (sel) sel.addEventListener('change', onFollowSelect);
        bindRatingBlock(s);
        loadRelations(s);
    }

    /* ================= P2 多季切换 =================
       切季 = 重新拉 /detail?season=N 换掉 d.episodes，再重绘。
       保留在线源上下文（S.sources / S.srcPicked），否则切季后要重新搜源。 */
    async function switchSeason(seasonNo) {
        const d = S.detail;
        const sid = Number(d && d.series && d.series.id);
        if (!sid || !seasonNo) return;
        if (Number(d.currentSeason) === seasonNo) return;      // 已是当前季
        try {
            const r = await api('/api/series/' + sid + '/detail?season=' + seasonNo, { timeout: 25000 });
            if (!r || r.code !== 0 || !r.data) return;
            // 详情面板可能已被关掉/换番
            if (!document.getElementById('svDetailHost')) return;
            if (!S.detail || Number(S.detail.series && S.detail.series.id) !== sid) return;
            S.detail = r.data;
            renderDetail();
        } catch (e) { /* 切季失败保持原季，不打断用户 */ }
    }

    function closeDetail() {
        S.detailSeq++;
        const host = document.getElementById('svDetailHost');
        if (host) host.innerHTML = '';
        document.body.classList.remove('sv-detail-open');
    }

    // ---------------- 播放源搜索 ----------------
    async function searchSources(force) {
        const d = S.detail;
        if (!d) return;
        const seq = ++S.srcSeq;
        const list = q('#svdSrcList');
        const stat = q('#svdSrcStat');
        const foot = q('#svdSrcFoot');
        const srcBlock = q('#svdSrcBlock');
        const epsBlock = q('#svdEpsBlock');
        if (srcBlock) srcBlock.style.display = '';
        if (epsBlock) epsBlock.style.display = 'none';
        if (list) list.innerHTML = '<div class="svd-src-skel"></div>'.repeat(3);
        if (foot) foot.innerHTML = '';
        if (stat) stat.textContent = '正在并发搜索所有在线源…';
        const startedAt = Date.now();
        const tick = setInterval(() => {
            if (stat) stat.textContent = '正在并发搜索所有在线源… ' + Math.round((Date.now() - startedAt) / 1000) + 's';
        }, 1000);
        try {
            const r = await api('/api/series/sources', {
                method: 'POST',
                body: JSON.stringify({ seriesId: d.series.id, keyword: d.series.title, force: force === true, media: (VIEW_TYPE === 'drama' || VIEW_TYPE === 'comicdrama') ? 'drama' : 'anime' }),
                timeout: 75000,
            });
            if (seq !== S.srcSeq) return;
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '搜索失败');
            S.sources = (r.data && r.data.sources) || [];
            renderSources(r.data || {});
        } catch (e) {
            if (seq !== S.srcSeq) return;
            if (list) list.innerHTML = '<div class="svd-empty">搜源失败：' + esc(e.message || '网络异常') + '</div>';
            if (stat) stat.textContent = '搜索失败';
            if (foot) foot.innerHTML = '<button class="svd-btn" data-act="rescan">↻ 重新搜索</button>'
                + '<button class="svd-btn" data-act="search-bt" data-title="' + esc(d.series.title) + '">🔍 搜 BT 兜底</button>';
        } finally {
            clearInterval(tick);
        }
    }

    function renderSources(data, opts) {
        const o = opts || {};
        const d = S.detail;
        const list = q('#svdSrcList');
        const stat = q('#svdSrcStat');
        const foot = q('#svdSrcFoot');
        if (!list || !d) return;
        const st = data.states || {};
        if (stat) {
            stat.textContent = '扫描 ' + (data.scanned || 0) + ' 个源 · 命中 ' + S.sources.length + ' 个'
                + ' · 无结果 ' + (st.noResult || 0) + ' · 不可用 ' + (st.error || 0)
                + (st.captcha ? ' · 需验证 ' + st.captcha : '')
                + (st.cooling ? ' · 冷却 ' + st.cooling : '');
        }
        const localCount = (d.episodes || []).filter((e) => e.movieId).length;
        const last = lastSource(d.series.id);
        const rows = [];
        if (localCount) {
            rows.push('<button class="svd-src local" data-act="pick-local">'
                + '<span class="svd-src-icon">📁</span>'
                + '<span class="svd-src-main"><b>本地文件</b><small>已下载 ' + localCount + ' 集 · 直接播放</small></span>'
                + '<span class="svd-src-go">▶</span></button>');
        }
        S.sources.forEach((src, i) => {
            const isLast = last && last.sourceId === src.sourceId;
            const fac = src.factory === 'json-api' ? '直连' : (src.factory === 'kazumi' ? '嗅探' : '网页');
            rows.push('<button class="svd-src' + (S.srcPicked === src.sourceId ? ' active' : '') + '" data-act="pick-src" data-idx="' + i + '" data-source-id="' + esc(src.sourceId) + '">'
                + '<span class="svd-src-main"><b>' + esc(src.sourceName) + (isLast ? '<em class="svd-tag">上次</em>' : '') + '</b>'
                + '<small title="' + esc(src.entryName) + '">' + esc(src.entryName) + '</small></span>'
                + '<span class="svd-src-side"><i class="svd-fac">' + fac + '</i>'
                + '<i class="svd-score">' + Math.round((src.score || 0) * 100) + '%</i></span>'
                + '<span class="svd-src-go">▶</span></button>');
        });
        if (!S.sources.length) {
            rows.push('<div class="svd-empty">没有找到标题匹配的在线源。<br>'
                + '<span class="svd-stat">扫描 ' + (data.scanned || 0) + ' 个源 · 无结果 ' + (st.noResult || 0)
                + ' · 不可用 ' + (st.error || 0) + (st.captcha ? ' · 需验证 ' + st.captcha : '') + '</span><br>'
                + '可以「搜 BT 兜底」，或稍后点「重新搜源」。</div>');
        }
        list.innerHTML = rows.join('');
        applyRatings();
        if (foot) {
            const verify = (data.needsVerify || []);
            foot.innerHTML = (verify.length
                ? '<div class="svd-verify"><span>这些源需要人机验证，通过后命中率更高：</span>'
                  + verify.map((v) => '<button data-act="verify-source" data-src="' + esc(v.sourceId) + '">' + esc(v.sourceName) + ' 去验证</button>').join('')
                  + '</div>'
                : '')
                + (S.sources.length ? '<button class="svd-btn" data-act="search-bt" data-title="' + esc(d.series.title) + '">🔍 搜 BT 兜底</button>' : '');
        }
        /* 上次用过的源自动选中：Kazumi 也是这样，老用户点开就能接着看。
           preset 模式（从库存卡片进来）已经在 openDetail 里指定了源，
           这里再自动选「上次」会把用户刚点的源顶掉。 */
        if (!o.preset && !S.season && last) {
            const idx = S.sources.findIndex((x) => x.sourceId === last.sourceId);
            if (idx >= 0) setTimeout(() => { if (!S.season && S.detail === d) pickSource(S.sources[idx], { auto: true }); }, 300);
        }
    }

    function markActiveSource(sourceId) {
        document.querySelectorAll('#svdSrcList .svd-src').forEach((el) => {
            el.classList.toggle('active', el.getAttribute('data-source-id') === sourceId);
        });
    }

    function lastSource(seriesId) {
        try {
            const all = JSON.parse(localStorage.getItem(LS_LAST_SRC) || '{}');
            return all[String(seriesId)] || null;
        } catch (e) { return null; }
    }

    function saveLastSource(seriesId, src) {
        try {
            const all = JSON.parse(localStorage.getItem(LS_LAST_SRC) || '{}');
            all[String(seriesId)] = { sourceId: src.sourceId, detailUrl: src.detailUrl, entryName: src.entryName || '' };
            localStorage.setItem(LS_LAST_SRC, JSON.stringify(all));
        } catch (e) { /* 忽略 */ }
    }

    async function pickSource(src, opts = {}) {
        const d = S.detail;
        if (!d || !src) return false;
        S.srcPicked = src.sourceId;
        markActiveSource(src.sourceId);
        const block = q('#svdEpsBlock');
        const srcName = q('#svdEpsSource');
        const epsStat = q('#svdEpsStat');
        const grid = q('#svdEpGrid');
        const hero = q('#svdEpHero');
        if (block) block.style.display = '';
        if (srcName) srcName.textContent = src.sourceName + (src.entryName ? ' · ' + src.entryName : '');
        if (epsStat) epsStat.textContent = '正在加载全集…';
        if (grid) grid.innerHTML = '<i class="svd-ep-skel"></i>'.repeat(12);
        if (hero) hero.innerHTML = '';
        const seq = ++S.epSeq;
        try {
            const r = await api('/api/series/source-episodes', {
                method: 'POST',
                body: JSON.stringify({
                    seriesId: d.series.id, seasonNo: 1,
                    sourceId: src.sourceId, detailUrl: src.detailUrl, entryName: src.entryName,
                }),
                timeout: 75000,
            });
            if (seq !== S.epSeq) return false;
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '这个源没有可播放剧集');
            const data = r.data || {};
            S.season = {
                mode: 'online',
                seriesId: d.series.id,
                title: d.series.title,
                sourceId: src.sourceId,
                sourceName: data.sourceName || src.sourceName,
                entryName: data.entryName || src.entryName || '',
                detailUrl: src.detailUrl,
                episodes: data.episodes || [],
                progress: data.progress || {},
                nextEpisode: data.nextEpisode || 0,
                current: -1,
            };
            window.__svSeason = S.season;
            saveLastSource(d.series.id, src);
            renderEpisodes();
            /* 选完源就收起源列表，只留「← 换源」入口 —— 和 Kazumi 一样把注意力交给集数 */
            const srcBlock = q('#svdSrcBlock');
            const epsBlock = q('#svdEpsBlock');
            if (srcBlock) srcBlock.style.display = 'none';
            if (epsBlock) epsBlock.style.display = '';
            if (!opts.silent) notify('已加载 ' + S.season.episodes.length + ' 集', S.season.sourceName + ' · 点集数直接播放');
            return true;
        } catch (e) {
            if (seq !== S.epSeq) return false;
            if (epsStat) epsStat.textContent = '加载失败';
            if (grid) grid.innerHTML = '<div class="svd-empty">' + esc(e.message || '加载失败') + '<br>可以点上面的「← 换源」换一个源，或用「搜 BT 兜底」。</div>';
            if (!opts.silent) notify('这个源不可用', e.message || '换一个源试试');
            return false;
        }
    }

    function pickLocal() {
        const d = S.detail;
        if (!d) return;
        const eps = (d.episodes || []).filter((e) => e.movieId);
        if (!eps.length) { notify('没有本地文件', '这一季还没有挂接本地影片'); return; }
        S.srcPicked = 'local';
        markActiveSource('local');
        const block = q('#svdEpsBlock');
        const srcName = q('#svdEpsSource');
        const epsStat = q('#svdEpsStat');
        if (block) block.style.display = '';
        if (srcName) srcName.textContent = '本地文件';
        if (epsStat) epsStat.textContent = '共 ' + eps.length + ' 集';
        S.season = {
            mode: 'local',
            seriesId: d.series.id,
            title: d.series.title,
            sourceId: 'local',
            sourceName: '本地文件',
            entryName: '',
            episodes: eps.map((e) => ({ episodeNo: e.episodeNo, title: e.title || ('第' + e.episodeNo + '集'), movieId: e.movieId })),
            progress: {},
            nextEpisode: 0,
            current: -1,
        };
        eps.forEach((e) => {
            S.season.progress[e.episodeNo] = {
                id: e.id, watched: e.watched === 1,
                position: Number(e.position) || 0,
                duration: Number(e.progressDuration || e.duration) || 0,
            };
        });
        for (const ep of S.season.episodes) {
            const p = S.season.progress[ep.episodeNo];
            if (!p || !p.watched) { S.season.nextEpisode = ep.episodeNo; break; }
        }
        window.__svSeason = null;   // 本地连播交给 app.js 的播放列表
        renderEpisodes();
    }

    function renderEpisodes() {
        const season = S.season;
        const grid = q('#svdEpGrid');
        const hero = q('#svdEpHero');
        const epsStat = q('#svdEpsStat');
        if (!season || !grid) return;
        const eps = season.episodes || [];
        const watched = eps.filter((e) => {
            const p = season.progress[e.episodeNo];
            return p && p.watched;
        }).length;
        if (epsStat) epsStat.textContent = '共 ' + eps.length + ' 集 · 已看 ' + watched + ' 集';
        const nextIdx = eps.findIndex((e) => e.episodeNo === season.nextEpisode);
        const startIdx = nextIdx >= 0 ? nextIdx : 0;
        if (hero) {
            const canDownload = season.mode === 'online';
            hero.innerHTML = '<button class="svd-btn primary big" data-act="play-next">▶ 从第 ' + esc(eps[startIdx] ? eps[startIdx].episodeNo : 1) + ' 集开始</button>'
                + '<button class="svd-btn" data-act="play-ep" data-idx="0">从头播放</button>'
                + (canDownload
                    ? '<button class="svd-btn" data-act="dl-season">⬇ 下载本季（' + eps.length + ' 集）</button>'
                      + '<label class="svd-dl-up" title="ffmpeg 放大到 2560 宽 + 轻锐化；这是确定性画质增强，不是 AI 超分">'
                      + '<input type="checkbox" id="svdUpscale"> 2.4K 增强</label>'
                    : '');
        }
        grid.innerHTML = eps.map((ep, i) => {
            const p = season.progress[ep.episodeNo] || {};
            const cls = p.watched ? ' watched' : (ep.episodeNo === season.nextEpisode ? ' next' : (p.position > 3 ? ' partial' : ''));
            return '<button class="svd-ep' + cls + '" data-act="play-ep" data-idx="' + i + '" title="' + esc(ep.title || ('第' + ep.episodeNo + '集')) + '">'
                + esc(ep.episodeNo) + '</button>';
        }).join('');
    }

    // ---------------- 后台分集下载 ----------------
    const DL_STATE = { queued: '排队中', running: '下载中', done: '已完成', error: '失败', canceled: '已取消' };

    function fmtClock(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const ss = String(s % 60).padStart(2, '0');
        return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + ss;
    }
    function fmtBytes(n) {
        const b = Number(n) || 0;
        if (b < 1024) return b + ' B';
        if (b < 1024 * 1024) return (b / 1024).toFixed(0) + ' KB';
        if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
        return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    }

    async function downloadSeason() {
        const season = S.season;
        if (!season || season.mode !== 'online') { notify('先选一个在线源', '在线源加载出全集后才能下载'); return; }
        const eps = (season.episodes || []).filter((e) => e && e.url)
            .map((e) => ({ episodeNo: e.episodeNo, url: e.url }));
        if (!eps.length) { notify('没有可下载的集', '这个源没有解析出剧集'); return; }
        const up = q('#svdUpscale');
        const upscale = !!(up && up.checked);
        try {
            const r = await api('/api/series/episodes/download', {
                method: 'POST', timeout: 60000,
                body: JSON.stringify({
                    title: season.title, sourceId: season.sourceId, episodes: eps, upscale,
                }),
            });
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '投递失败');
            notify('已加入下载队列', r.data.queued + ' 集' + (upscale ? ' · 2.4K 增强' : ' · 原画直封装'));
            refreshDownloadsBadge();
            openDownloads();
        } catch (e) { notify('下载投递失败', e.message); }
    }

    async function downloadEpisode(idx) {
        const season = S.season;
        if (!season || season.mode !== 'online') return;
        const ep = (season.episodes || [])[idx];
        if (!ep || !ep.url) { notify('这一集没有可下载地址', ''); return; }
        const up = q('#svdUpscale');
        const upscale = !!(up && up.checked);
        try {
            const r = await api('/api/series/episodes/download', {
                method: 'POST', timeout: 45000,
                body: JSON.stringify({
                    title: season.title, sourceId: season.sourceId,
                    episodes: [{ episodeNo: ep.episodeNo, url: ep.url }], upscale,
                }),
            });
            if (!r || r.code !== 0) throw new Error((r && r.msg) || '投递失败');
            notify('已加入下载队列', '第 ' + ep.episodeNo + ' 集' + (upscale ? ' · 2.4K 增强' : ''));
            refreshDownloadsBadge();
        } catch (e) { notify('下载投递失败', e.message); }
    }

    async function refreshDownloadsBadge() {
        try {
            const r = await api('/api/series/downloads', { timeout: 15000 });
            if (!r || r.code !== 0) return;
            S.dlData = r.data;
            const active = (r.data.jobs || []).filter((j) => j.state === 'running' || j.state === 'queued').length;
            const badge = document.getElementById('svDlBadge');
            if (badge) {
                badge.textContent = active ? String(active) : '';
                badge.style.display = active ? '' : 'none';
            }
            if (q('#svdlList')) renderDownloadJobs();
        } catch (e) { /* 后台任务接口失败不影响页面 */ }
    }

    function openDownloads() {
        const host = ensureHost('svDlHost');
        host.innerHTML = '<div class="svdl-mask" data-act="dl-close"><aside class="svdl-panel" role="dialog" aria-modal="true">'
            + '<header class="svdl-head"><h3>⬇ 下载任务</h3>'
            + '<div class="svdl-actions"><button class="svdl-btn" data-act="dl-refresh">刷新</button>'
            + '<button class="svdl-btn" data-act="dl-clear">清理已完成</button>'
            + '<button class="svdl-x" data-act="dl-close" aria-label="关闭">✕</button></div></header>'
            + '<div class="svdl-list" id="svdlList"><div class="svd-empty">加载中…</div></div>'
            + '<footer class="svdl-foot" id="svdlFoot"></footer>'
            + '</aside></div>';
        if (S.dlTimer) clearInterval(S.dlTimer);
        S.dlTimer = setInterval(refreshDownloadsBadge, 2000);
        refreshDownloadsBadge();
    }

    function closeDownloads() {
        if (S.dlTimer) { clearInterval(S.dlTimer); S.dlTimer = 0; }
        const host = document.getElementById('svDlHost');
        if (host) host.innerHTML = '';
    }

    function renderDownloadJobs() {
        const list = document.getElementById('svdlList');
        const foot = document.getElementById('svdlFoot');
        if (!list) return;
        const d = S.dlData || { jobs: [] };
        const jobs = d.jobs || [];
        const active = jobs.filter((j) => j.state === 'running' || j.state === 'queued').length;
        if (foot) {
            foot.innerHTML = '<span>保存位置：<code>' + esc(d.root || '') + '</code></span>'
                + '<span>' + (active ? '进行中 ' + active + ' 个' : '当前没有进行中的任务') + '</span>';
        }
        if (!jobs.length) {
            list.innerHTML = '<div class="svd-empty">还没有下载任务。<br>在选源后的集数面板里点「⬇ 下载本季」即可后台下载。</div>';
            return;
        }
        list.innerHTML = jobs.map((j) => {
            const state = DL_STATE[j.state] || j.state;
            const prog = j.state === 'running' || j.state === 'done'
                ? '已下 ' + fmtClock(j.positionSec) + (j.sizeBytes ? ' · ' + fmtBytes(j.sizeBytes) : '')
                : '';
            return '<div class="svdl-row">'
                + '<div class="svdl-main"><div class="svdl-title">第 ' + esc(j.episodeNo) + ' 集'
                + '<i class="svdl-state ' + esc(j.state) + '">' + esc(state) + '</i>'
                + (j.upscale ? '<i class="svdl-2k">2.4K</i>' : '') + '</div>'
                + '<small>' + esc(j.title) + '</small>'
                + (prog ? '<small>' + esc(prog) + '</small>' : '')
                + (j.error ? '<small class="svdl-err">' + esc(j.error) + '</small>' : '')
                + '</div>'
                + '<div class="svdl-row-actions">'
                + (j.state === 'running' || j.state === 'queued'
                    ? '<button class="svdl-btn" data-act="dl-cancel" data-id="' + esc(j.id) + '">取消</button>'
                    : '<button class="svdl-btn" data-act="dl-reveal" data-id="' + esc(j.id) + '">位置</button>')
                + '</div></div>';
        }).join('');
    }

    // ---------------- 播放 ----------------
    function playNextEpisode() {
        const season = S.season;
        if (!season) return;
        const eps = season.episodes || [];
        let idx = season.current >= 0 ? season.current + 1 : -1;
        if (idx < 0 || idx >= eps.length) {
            idx = eps.findIndex((e) => !(season.progress[e.episodeNo] || {}).watched);
            if (idx < 0) idx = 0;
        }
        playEpisodeByIndex(idx, {});
    }

    async function playEpisodeByIndex(idx, opts = {}) {
        const season = S.season;
        if (!season || !season.episodes) return;
        const ep = season.episodes[idx];
        if (!ep) return;
        if (season.mode === 'local') return playLocalEpisode(idx);

        const token = ++S.playSeq;
        const epsStat = q('#svdEpsStat');
        if (epsStat) epsStat.textContent = '正在解析第 ' + ep.episodeNo + ' 集…';
        const p = (season.progress || {})[ep.episodeNo] || {};
        const startAt = (!p.watched && Number(p.position) > 5) ? Number(p.position) : 0;
        try {
            const url = '/api/media-source/resolve?source=' + encodeURIComponent(season.sourceId)
                + '&url=' + encodeURIComponent(ep.url);
            const d = await api(url, { timeout: 42000 });
            if (token !== S.playSeq) return;
            if (!d || d.code !== 0) throw new Error((d && d.msg) || '该源解析失败');
            season.current = idx;
            season.lastPlayedAt = Date.now();
            window.__svSeason = season;
            window.__svPlayingEpisode = p.id || 0;
            window.__svPlayingTitle = season.title;
            /* v6.9.31：B 站大会员内容在未登录/非会员时只给 3~6 分钟试看。
               必须明确告知，否则用户看到 6 分钟突然停住会以为播放器坏了。 */
            if (d.data && d.data.preview) {
                const secs = Number(d.data.previewSeconds) || 0;
                const full = Number(d.data.fullSeconds) || 0;
                const mm = secs ? Math.round(secs / 60) : 0;
                notify('本集为大会员试看',
                    (mm ? ('只能播放前 ' + mm + ' 分钟') : '只能播放试看片段')
                    + (full ? ('（完整约 ' + Math.round(full / 60) + ' 分钟）') : '')
                    + ' · 登录大会员账号后可看完整');
            }
            closeDetail();
            if (typeof window.showVideoPlayer === 'function') {
                window.showVideoPlayer(d.data.streamUrl, season.title + ' · 第' + ep.episodeNo + '集',
                    d.data.kind, startAt, p.id || 0,
                    { keepSeason: true, preview: !!(d.data && d.data.preview) });
            } else {
                notify('播放器不可用', '请刷新页面后重试');
            }
        } catch (e) {
            if (token !== S.playSeq) return;
            if (opts.tried && opts.tried.length >= 4) {
                notify('多个源都解析失败', '先停一下，稍后再试或换个关键词');
                return;
            }
            notify('解析失败', ((e && /超时/.test(e.message)) ? '这个源 42 秒没返回播放地址，' : '') + '正在自动换源…');
            playFromNextSource(ep.episodeNo, (opts.tried || [season.sourceId]));
        }
    }

    /**
     * 从历史/继续观看直接播放时，S.sources 是空的（没有走过详情页的搜源）。
     * 以前解析失败 → playFromNextSource 找不到候选 → 直接 openDetail，
     * 用户看到的就是「点了上次观看又跳回选源界面」。
     * 这里静默补一次多源搜索，并把「上次用过的源」排到最前面。
     */
    let __srcResumeTask = null;
    function ensureSourcesForPlay(seriesId, title) {
        if ((S.sources || []).length) return Promise.resolve(S.sources);
        if (__srcResumeTask) return __srcResumeTask;
        const sid = Number(seriesId) || 0;
        const kw = String(title || '').trim();
        if (!sid || !kw) return Promise.resolve([]);
        __srcResumeTask = (async () => {
            try {
                const r = await api('/api/series/sources', {
                    method: 'POST',
                    body: JSON.stringify({
                        seriesId: sid,
                        keyword: kw,
                        media: (VIEW_TYPE === 'drama' || VIEW_TYPE === 'comicdrama') ? 'drama' : 'anime',
                    }),
                    timeout: 75000,
                });
                if (r && r.code === 0) {
                    const list = (r.data && r.data.sources) || [];
                    const last = lastSource(sid);
                    if (last) {
                        const idx = list.findIndex((s) => s.sourceId === last.sourceId);
                        if (idx > 0) list.unshift(list.splice(idx, 1)[0]);
                    }
                    S.sources = list;
                }
            } catch (e) { /* 搜源失败保持空，下面会走 openDetail */ }
            finally { __srcResumeTask = null; }
            return S.sources || [];
        })();
        return __srcResumeTask;
    }

    async function playFromNextSource(epNo, tried) {
        let cand = (S.sources || []).find((s) => !tried.includes(s.sourceId));
        if (!cand) {
            /* v6.9.18：历史观看直播失败时，先静默补搜一次源再决定要不要弹回详情 */
            const sid = (S.season && S.season.seriesId)
                || (S.detail && S.detail.series && S.detail.series.id) || 0;
            const title = (S.season && S.season.title)
                || (S.detail && S.detail.series && S.detail.series.title) || '';
            if (sid && title) {
                await ensureSourcesForPlay(sid, title);
                cand = (S.sources || []).find((s) => !tried.includes(s.sourceId));
            }
        }
        if (!cand) {
            /* v6.9.2：源全挂了不能只弹一条 toast —— 播放器不会出现，用户只会觉得「点了没反应」。
               直接把详情页打开（里面会重新并发搜源 + 给 BT 兜底入口）。 */
            const sid = (S.season && S.season.seriesId)
                || (S.detail && S.detail.series && S.detail.series.id) || 0;
            notify('这个源失效了', sid ? '已打开详情，换一个源或搜 BT 兜底' : '可以换关键词后重新搜源，或用 BT 兜底');
            if (sid) openDetail(sid);
            return;
        }
        if (!S.detail) {
            notify('已离开详情页', '重新打开这部番再试');
            return;
        }
        const ok = await pickSource(cand, { silent: true });
        if (!ok) return playFromNextSource(epNo, tried.concat([cand.sourceId]));
        const idx = (S.season.episodes || []).findIndex((e) => e.episodeNo === epNo);
        if (idx < 0) return playFromNextSource(epNo, tried.concat([cand.sourceId]));
        playEpisodeByIndex(idx, { tried: tried.concat([cand.sourceId]) });
    }

    function playLocalEpisode(idx) {
        const season = S.season;
        if (!season) return;
        const eps = season.episodes || [];
        const ep = eps[idx];
        if (!ep || !ep.movieId) return;
        season.current = idx;
        window.__svSeason = null;
        /* v6.9.2：本地集也要有 episodeId —— 播放器据此回写 episode_progress，
           否则追番看板/历史观看永远漏掉本地播放。 */
        const p = (season.progress || {})[ep.episodeNo] || {};
        window.__svPlayingEpisode = p.id || 0;
        window.currentPlaylist = eps.map((e) => ({
            id: e.movieId,
            title: season.title + ' · 第' + e.episodeNo + '集',
            episodeId: ((season.progress || {})[e.episodeNo] || {}).id || 0,
        }));
        window.currentPlaylistIndex = idx;
        closeDetail();
        if (typeof window.playMovieInline === 'function') {
            window.playMovieInline(ep.movieId, { keepPlaylist: true, episodeId: p.id || 0 });
        } else {
            notify('播放器不可用', '请刷新页面后重试');
        }
    }

    /* 播放器 ended 回调（app.js 调用）：标记看完 + 自动下一集 */
    function onPlayerEnded() {
        const season = window.__svSeason;
        if (!season || !season.episodes) return;
        const idx = Number(season.current);
        const ep = season.episodes[idx];
        if (ep) {
            const p = (season.progress || {})[ep.episodeNo] || {};
            if (p.id) {
                fetch('/api/series/episode/progress', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ episodeId: p.id, position: 1, duration: 1, watched: 1 }),
                }).catch(() => {});
                if (season.progress[ep.episodeNo]) season.progress[ep.episodeNo].watched = true;
            }
        }
        const next = idx + 1;
        if (next < (season.episodes || []).length) {
            notify('自动连播', '即将播放第 ' + season.episodes[next].episodeNo + ' 集');
            setTimeout(() => playEpisodeByIndex(next, {}), 1400);
        } else {
            notify('已看完', '这个源下的剧集已经全部播放完毕');
        }
    }

    // ---------------- 追番状态 ----------------
    async function setFollow(seriesId, status, title) {
        const sid = Number(seriesId);
        if (!sid) return;
        try {
            if (!status) {
                await api('/api/series/unfollow', { method: 'POST', body: JSON.stringify({ seriesId: sid }) });
            } else {
                await api('/api/series/follow', { method: 'POST', body: JSON.stringify({ seriesId: sid, status }) });
            }
            if (S.detail && Number(S.detail.series.id) === sid) S.detail.followStatus = status || null;
            notify(status ? '已加入' + (statusLabels()[status] || T().title) : '已移出' + T().title,
                status ? (title || '') : '');
            loadBoard();
            loadCalendar(false);
            if (S.detail) {
                const sel = document.querySelector('#svDetailHost .svd-follow');
                if (sel) sel.value = status || '';
            }
        } catch (e) {
            notify('操作失败', e.message || '网络异常');
        }
    }

    function onFollowSelect(e) {
        const sel = e.target && e.target.closest && e.target.closest('.svd-follow');
        if (!sel) return;
        const sid = S.detail && S.detail.series ? S.detail.series.id : 0;
        if (!sid) return;
        setFollow(sid, sel.value, S.detail.series.title);
    }

    // ---------------- 继续观看 ----------------
    async function startWatching() {
        const d = S.detail;
        if (!d) return;
        if (S.season && S.season.mode === 'online') { playNextEpisode(); return; }
        if (S.season && S.season.mode === 'local') { playNextEpisode(); return; }
        const localCount = (d.episodes || []).filter((e) => e.movieId).length;
        if (localCount) {
            pickLocal();
            const idx = Math.max(0, (S.season.episodes || []).findIndex((e) => !(S.season.progress[e.episodeNo] || {}).watched));
            playEpisodeByIndex(idx, {});
            return;
        }
        if (S.sources && S.sources.length) {
            const ok = await pickSource(S.sources[0], { silent: true });
            if (ok) { playNextEpisode(); return; }
        }
        notify('还在搜源', '等播放源列表出来，点一个源就能开始看');
    }

    // ================================================================
    // BT 兜底 / 本地挂接（沿用旧实现）
    // ================================================================
    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); return true; }
        catch (e) {
            const ta = document.createElement('textarea'); ta.value = text;
            ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta);
            ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
            document.body.removeChild(ta); return ok;
        }
    }

    async function openBtSearch(title) {
        const kw = String(title || '').trim();
        if (!kw) return;
        const host = ensureHost('svBtHost');
        host.innerHTML = '<div class="sv-modal-mask" data-act="close-bt"><div class="sv-modal sv-bt-modal" role="dialog" aria-modal="true">'
            + '<div class="sv-modal-head"><h3>🔍 BT 搜索：' + esc(kw) + '</h3>'
            + '<button class="sv-modal-close" data-act="close-bt">✕</button></div>'
            + '<div class="sv-bt-body" id="svBtBody"><div class="sv-empty">搜索中…</div></div>'
            + '<div class="sv-bt-tip">只展示磁力链接，应用不下载任何内容。复制后粘到夸克/下载器离线，完成后自动入库并挂到本集。</div>'
            + '</div></div>';
        host.querySelectorAll('[data-act="close-bt"]').forEach((el) => el.addEventListener('click', (e) => {
            if (e.target === el || el.classList.contains('sv-modal-close')) host.innerHTML = '';
        }));
        try {
            const r = await api('/api/bt/search?kw=' + encodeURIComponent(kw));
            const items = (r && r.code === 0 && Array.isArray(r.data)) ? r.data : [];
            const body = document.getElementById('svBtBody');
            if (!body) return;
            if (!items.length) { body.innerHTML = '<div class="sv-empty">未找到种子（BT 源可能不可达，可稍后重试）</div>'; return; }
            body.innerHTML = items.slice(0, 40).map((it) =>
                '<div class="sv-bt-item"><div class="sv-bt-title" title="' + esc(it.title) + '">' + esc(it.title) + '</div>'
                + '<div class="sv-bt-meta">' + esc(it.size || '') + ' · ' + esc(it.date || '').slice(0, 16) + ' · ' + esc(it.sourceName || '') + '</div>'
                + '<button class="sv-bt-copy" data-act="copy-magnet" data-magnet="' + esc(it.magnet) + '">复制磁力</button></div>'
            ).join('');
        } catch (e) {
            const body = document.getElementById('svBtBody');
            if (body) body.innerHTML = '<div class="sv-empty">搜索失败：' + esc(e.message) + '</div>';
        }
    }

    // ================================================================
    // 事件
    // ================================================================
    async function onClick(e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (!btn) return;
        const act = btn.getAttribute('data-act');
        const sid = Number(btn.getAttribute('data-sid'));

        if (act === 'close-detail') {
            if (e.target === btn || btn.classList.contains('svd-close') || btn.classList.contains('sv-modal-close')) {
                closeDetail();
                const bt = document.getElementById('svBtHost'); if (bt) bt.innerHTML = '';
            }
            return;
        }
        if (act === 'detail') { openDetail(sid); return; }
        if (act === 'catalog-open') { openCatalogCard(btn); return; }
        if (act === 'import-open') { importAndOpen(btn); return; }
        if (act === 'import-follow') {
            if (btn.disabled) return;
            btn.disabled = true;
            importCatalogItem(btn).then((row) => {
                if (row) return setFollow(row.id, 'watching', row.title);
                return null;
            }).catch((err) => notify('操作失败', err.message || '网络异常'))
                .finally(() => { btn.disabled = false; });
            return;
        }
        /* v6.9.2：搜索面板与历史观看 */
        if (act === 'search-open') { closeSearch(); if (sid) openDetail(sid); return; }
        if (act === 'search-source') {
            const kw = btn.getAttribute('data-kw') || '';
            closeSearch();
            openOnlineSourceSearch(kw);
            return;
        }
        if (act === 'resume-history') {
            resumeFromHistory(sid, Number(btn.getAttribute('data-eid')) || 0);
            return;
        }
        if (act === 'hero-dot') {
            S.heroIndex = Number(btn.getAttribute('data-idx')) || 0;
            renderHero();
            return;
        }
        if (act === 'day') {
            S.calDay = btn.getAttribute('data-date') || '';
            renderDays();
            renderCalendar();
            const day = S.calDays.find((d) => d.date === S.calDay);
            ensureRatings(((day && day.items) || []).map((it) => it.seriesId));
            return;
        }
        if (act === 'follow') {
            const status = btn.getAttribute('data-status') || 'watching';
            if (btn.disabled) return;
            btn.disabled = true;
            setFollow(sid, status, btn.getAttribute('data-title') || '').finally(() => { btn.disabled = false; });
            return;
        }
        if (act === 'rank-open') {
            const title = btn.getAttribute('data-title') || '';
            if (!title) return;
            btn.disabled = true;
            try {
                /* 先本地库，再 Bangumi 在线番剧库（命中会顺手落库），最后才退回源直搜。
                   以前直接跳「在线源搜索」页面，用户点排行榜等于离开追番页。 */
                const lr = await api('/api/series/search?kw=' + encodeURIComponent(title) + '&limit=3', { timeout: 8000 });
                const local = (lr && lr.code === 0 && Array.isArray(lr.data) && lr.data[0]) || null;
                if (local) { openDetail(local.id); return; }
                const r2 = await api('/api/series/search-online?kw=' + encodeURIComponent(title) + '&limit=3', { timeout: 16000 });
                const online = (r2 && r2.data && r2.data[0]) || null;
                if (online && online.seriesId) { openDetail(online.seriesId); return; }
                if (typeof window.openWatchWithSearch === 'function') window.openWatchWithSearch('watch-anime', title);
                else notify('未找到条目', '可以搜索后手动加入' + T().title);
            } catch (e) {
                notify('打开失败', e.message || '网络异常');
            } finally {
                btn.disabled = false;
            }
            return;
        }
        if (act === 'rescan') { searchSources(true); return; }
        if (act === 'check-updates') { checkUpdates(btn); return; }
        if (act === 'pick-src') {
            const idx = Number(btn.getAttribute('data-idx'));
            const src = S.sources[idx];
            if (src) pickSource(src, {});
            return;
        }
        if (act === 'pick-local') { pickLocal(); return; }
        if (act === 'back-src') {
            const srcBlock = q('#svdSrcBlock');
            if (srcBlock) srcBlock.style.display = '';
            const epsBlock = q('#svdEpsBlock');
            if (epsBlock) epsBlock.style.display = 'none';
            return;
        }
        if (act === 'toggle-overview') {
            btn.classList.toggle('open');
            return;
        }
        if (act === 'continue-watch') { startWatching(); return; }
        if (act === 'save-rating') { saveMyRating(S.detail && S.detail.series && S.detail.series.id); return; }
        if (act === 'switch-season') { switchSeason(Number(btn.getAttribute('data-season')) || 1); return; }
        if (act === 'clear-rating') {
            myRating = 0;
            const ta = document.getElementById('svdComment');
            if (ta) ta.value = '';
            paintStars();
            const st = document.getElementById('svdCommentStat');
            if (st) st.textContent = '0 / 200';
            saveMyRating(S.detail && S.detail.series && S.detail.series.id);
            return;
        }
        if (act === 'play-next') { playNextEpisode(); return; }
        if (act === 'dl-season') { downloadSeason(); return; }
        if (act === 'dl-episode') { downloadEpisode(Number(btn.getAttribute('data-idx')) || 0); return; }
        if (act === 'downloads') { openDownloads(); return; }
        if (act === 'dl-close') {
            if (e.target === btn || btn.classList.contains('svdl-x')) closeDownloads();
            return;
        }
        if (act === 'dl-refresh') { refreshDownloadsBadge(); return; }
        if (act === 'dl-clear') {
            api('/api/series/downloads/clear', { method: 'POST', body: '{}' })
                .then(() => refreshDownloadsBadge())
                .catch((err) => notify('清理失败', err.message));
            return;
        }
        if (act === 'dl-cancel') {
            const id = btn.getAttribute('data-id') || '';
            api('/api/series/downloads/cancel', { method: 'POST', body: JSON.stringify({ id }) })
                .then((r) => { if (r && r.code === 0) refreshDownloadsBadge(); else notify('取消失败', (r && r.msg) || ''); })
                .catch((err) => notify('取消失败', err.message));
            return;
        }
        if (act === 'dl-reveal') {
            const id = btn.getAttribute('data-id') || '';
            api('/api/series/downloads/reveal', { method: 'POST', body: JSON.stringify({ id }) })
                .then((r) => { if (!r || r.code !== 0) notify('打开失败', (r && r.msg) || ''); })
                .catch((err) => notify('打开失败', err.message));
            return;
        }
        if (act === 'play-ep') {
            const idx = Number(btn.getAttribute('data-idx'));
            if (S.season && S.season.mode === 'local') playLocalEpisode(idx);
            else playEpisodeByIndex(idx, {});
            return;
        }
        if (act === 'search-bt') { openBtSearch(btn.getAttribute('data-title') || ''); return; }
        if (act === 'wiki') {
            const title = btn.getAttribute('data-title') || (S.detail && S.detail.series ? S.detail.series.title : '');
            if (!title) return;
            closeDetail();
            if (window.WikiView && window.WikiView.open) {
                if (typeof window.switchView === 'function') window.switchView('wiki');
                window.WikiView.open(title);
            } else {
                notify('资料页未加载', '请刷新页面后重试');
            }
            return;
        }
        if (act === 'copy-magnet') {
            copyText(btn.getAttribute('data-magnet') || '').then((ok) => {
                notify(ok ? '磁力已复制' : '复制失败', ok ? '粘贴到夸克/下载器离线下载' : '请手动复制');
            });
            return;
        }
        if (act === 'verify-source') {
            const src = btn.getAttribute('data-src') || '';
            const old = btn.textContent;
            btn.disabled = true;
            btn.textContent = '等待验证…';
            notify('请在刚打开的浏览器窗口里完成验证', '通过后会自动保存 Cookie，最多等 2 分钟');
            try {
                const r = await api('/api/media-source/verify', { method: 'POST', body: JSON.stringify({ sourceId: src }), timeout: 130000 });
                notify(r && r.code === 0 ? '验证通过' : '验证未通过', r && r.code === 0 ? '正在用新 Cookie 重新搜索…' : ((r && r.msg) || '窗口关了或超时'));
                if (r && r.code === 0) searchSources(true);
            } catch (err) {
                notify('验证失败', err.message);
            } finally {
                btn.disabled = false;
                btn.textContent = old;
            }
            return;
        }
    }

    function onKeydown(e) {
        // v6.9.2：按 / 聚焦搜索框（输入框内不抢键）
        if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const t = e.target;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
            const inp = q('#svSearchInput');
            if (inp) { e.preventDefault(); inp.focus(); inp.select(); }
            return;
        }
        if (e.key !== 'Escape') return;

        // 搜索面板开着时，Esc 先收面板
        const panel = q('#svSearchPanel');
        if (panel && !panel.hidden) {
            e.stopPropagation();
            closeSearch(false);
            return;
        }

        closeDetail();
        const bt = document.getElementById('svBtHost'); if (bt) bt.innerHTML = '';
    }

    // ================================================================
    // v6.9.2：搜索（本地追番库 + Bangumi 在线番剧库 + 在线源兜底）
    // ================================================================
    function svCover(url) {
        const u = String(url || '');
        if (!u) return '';
        if (u.charAt(0) === '/') return u;              // 已是本地代理/相对路径
        if (!/^https?:\/\//i.test(u)) return u;         // data:/blob: 原样
        return '/api/acg/cover?u=' + encodeURIComponent(u);
    }

    function closeSearch(clearInput) {
        clearTimeout(S.searchTimer);
        S.searchSeq++;
        S.searchKw = '';
        const panel = q('#svSearchPanel');
        if (panel) { panel.hidden = true; panel.innerHTML = ''; }
        const clear = q('#svSearchClear');
        if (clear) clear.hidden = true;
        if (clearInput) {
            const inp = q('#svSearchInput');
            if (inp) inp.value = '';
        }
    }

    async function runSearch(raw) {
        const panel = q('#svSearchPanel');
        if (!panel) return;
        const kw = String(raw || '').trim();
        S.searchKw = kw;
        const clear = q('#svSearchClear');
        if (clear) clear.hidden = !kw;
        if (!kw) { closeSearch(false); return; }
        if (kw.length < 2) {
            panel.hidden = false;
            panel.innerHTML = '<div class="sv-search-tip">再输入一个字就开始搜索</div>';
            return;
        }

        const seq = ++S.searchSeq;
        panel.hidden = false;
        panel.innerHTML = '<div class="sv-search-tip">正在搜索「' + esc(kw) + '」…</div>';

        // 本地库先出（快），在线番剧库随后补 —— 两段都失败也保留「在线源直搜」兜底
        let local = [];
        try {
            const r = await api('/api/series/search?kw=' + encodeURIComponent(kw) + '&limit=8', { timeout: 8000 });
            local = (r && Array.isArray(r.data)) ? r.data : [];
        } catch (e) { local = []; }
        if (seq !== S.searchSeq) return;
        renderSearchPanel({ kw, local, online: [], onlineState: 'loading' });

        try {
            const r2 = await api('/api/series/search-online?kw=' + encodeURIComponent(kw) + '&limit=10', { timeout: 16000 });
            if (seq !== S.searchSeq) return;
            if (!r2 || r2.code !== 0) throw new Error((r2 && r2.msg) || '番剧库不可用');
            // 后端会告诉我们这份结果来自哪个源（cycanime 优先，bangumi 兜底）
            renderSearchPanel({ kw, local, online: r2.data || [], onlineState: 'ok', source: r2.source || '' });
        } catch (e) {
            if (seq !== S.searchSeq) return;
            renderSearchPanel({ kw, local, online: [], onlineState: 'fail', msg: e.message });
        }
    }

    function renderSearchPanel(st) {
        const panel = q('#svSearchPanel');
        if (!panel) return;
        const kw = st.kw || '';

        const localRows = (st.local || []).map((s) => {
            const cover = svCover(s.posterPath);
            const sub = s.followStatus
                ? '已追 · ' + (statusLabels()[s.followStatus] || s.followStatus)
                : '本地已有 · 打开';
            return '<button class="svsr-row" data-act="search-open" data-sid="' + esc(s.id) + '">'
                + '<span class="svsr-poster">' + (cover
                    ? '<img src="' + esc(cover) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">'
                    : '<i>' + esc(String(s.title || '?').slice(0, 1)) + '</i>') + '</span>'
                + '<span class="svsr-main"><b>' + esc(s.title) + '</b><small>' + esc(sub) + '</small></span>'
                + '<span class="svsr-go">打开</span></button>';
        }).join('');

        const onlineRows = (st.online || []).map((s) => {
            const cover = svCover(s.cover);
            const meta = [
                String(s.airDate || '').slice(0, 4),
                s.score ? Number(s.score).toFixed(1) + ' 分' : '',
                s.episodeCount ? '全 ' + s.episodeCount + ' 集' : ''
            ].filter(Boolean).join(' · ');
            return '<button class="svsr-row" data-act="search-open" data-sid="' + esc(s.seriesId) + '">'
                + '<span class="svsr-poster">' + (cover
                    ? '<img src="' + esc(cover) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">'
                    : '<i>' + esc(String(s.title || '?').slice(0, 1)) + '</i>') + '</span>'
                + '<span class="svsr-main"><b>' + esc(s.title) + '</b><small>' + esc(meta || s.originalTitle || '') + '</small></span>'
                + '<span class="svsr-go">' + (s.followStatus ? '已追' : '打开') + '</span></button>';
        }).join('');

        let onlineBlock;
        if (st.onlineState === 'loading') onlineBlock = '<div class="sv-search-tip">正在搜在线番剧库…</div>';
        else if (st.onlineState === 'fail') onlineBlock = '<div class="sv-search-tip">番剧库搜索不可用：' + esc(st.msg || '网络异常') + '</div>';
        else if (!onlineRows) onlineBlock = '<div class="sv-search-tip">番剧库里没有匹配条目</div>';
        else onlineBlock = onlineRows;

        panel.innerHTML = (localRows
                ? '<div class="svsr-sec"><div class="svsr-head">我的番剧</div>' + localRows + '</div>'
                : '')
            /* 源名动态显示：次元城优先，Bangumi 兜底 —— 不要写死 Bangumi，
               否则用户看到的是「Bangumi」但数据其实来自次元城（2026-12-06 修） */
            + '<div class="svsr-sec"><div class="svsr-head">在线番剧库 <span>' + esc(st.source === 'cycanime' ? '次元城' : 'Bangumi') + '</span></div>' + onlineBlock + '</div>'
            + '<div class="svsr-foot"><button class="svsr-source" data-act="search-source" data-kw="' + esc(kw) + '">'
            + '🔍 用在线源直接搜「' + esc(kw) + '」</button></div>';
    }

    function openOnlineSourceSearch(kw) {
        const word = String(kw || '').trim();
        if (!word) return;
        if (window.MediaSource && typeof window.MediaSource.openWithQuery === 'function') {
            if (typeof window.switchView === 'function') window.switchView('ms');
            window.MediaSource.openWithQuery(word);
        } else {
            notify('在线源模块未加载', '请刷新页面后重试');
        }
    }

    function onDocClickForSearch(e) {
        const box = document.getElementById('svSearch');
        if (!box) return;
        if (!box.contains(e.target)) closeSearch(false);
    }

    // ================================================================
    // v6.9.2：历史观看（每部番最近一集；在线/本地进度合并）
    // ================================================================
    function timeAgo(ts) {
        const t = Number(ts) || 0;
        if (!t) return '';
        const d = Date.now() - t;
        if (d < 60e3) return '刚刚';
        if (d < 3600e3) return Math.max(1, Math.round(d / 60e3)) + ' 分钟前';
        if (d < 86400e3) return Math.round(d / 3600e3) + ' 小时前';
        if (d < 7 * 86400e3) return Math.round(d / 86400e3) + ' 天前';
        const dt = new Date(t);
        return (dt.getMonth() + 1) + '-' + dt.getDate();
    }

    async function loadHistory() {
        try {
            /* 按当前入口过滤：追剧页不该出现追番的历史，反之亦然 */
            const r = await api('/api/series/history?limit=12&type=' + encodeURIComponent(VIEW_TYPE), { timeout: 12000 });
            S.history = (r && r.code === 0 && Array.isArray(r.data)) ? r.data : [];
        } catch (e) {
            S.history = [];
        }
        renderHistory();
    }

    function renderHistory() {
        const box = q('#svHistory');
        if (!box) return;
        const list = S.history || [];
        box.hidden = false;
        /* 空态也占一块位置：用户要的是「这个页面上有一块历史观看」，
           没有记录时给一句说明，比整块消失更容易被发现。 */
        if (!list.length) {
            box.innerHTML = '<div class="svh-panel-head"><h3>继续观看</h3>'
                + '<span class="svh-panel-sub">看过的剧集会出现在这里</span></div>'
                + '<div class="sv-empty-line">还没有观看记录 · 随便点开一集，下次就从这里接着看</div>';
            return;
        }
        const cards = list.map((h) => {
            const cover = svCover(h.posterPath);
            const pct = Math.max(0, Math.min(100, Number(h.percent) || 0));
            const epLabel = h.episodeNo != null ? '第 ' + h.episodeNo + ' 集' : '继续观看';
            const state = h.watched ? '已看完' : (pct ? pct + '%' : '继续');
            return '<button class="svh-cw-card" data-act="resume-history" data-sid="' + esc(h.seriesId) + '" data-eid="' + esc(h.episodeId) + '">'
                + '<span class="svh-cw-poster">' + (cover
                    ? '<img src="' + esc(cover) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">'
                    : '<i>' + esc(String(h.title || '?').slice(0, 1)) + '</i>')
                + '<span class="svh-cw-play" aria-hidden="true">▶</span>'
                + '<span class="svh-cw-bar"><i style="width:' + pct + '%"></i></span>'
                + '</span>'
                + '<span class="svh-cw-meta"><b>' + esc(h.title) + '</b><em>'
                + esc(epLabel + ' · ' + state + (timeAgo(h.updatedAt) ? ' · ' + timeAgo(h.updatedAt) : ''))
                + '</em></span></button>';
        }).join('');
        box.innerHTML = '<div class="svh-panel-head"><h3>继续观看</h3>'
            + '<span class="svh-panel-sub">上次看到哪，从这里接着放</span></div>'
            + '<div class="svh-cw-row">' + cards + '</div>';
    }

    function onPlayerClosed() {
        const r = root();
        if (r && r.style.display !== 'none') loadHistory();
    }

    /** 从历史卡继续：直接恢复那一集（本地优先），失败再回落到详情页重新选源 */
    async function resumeFromHistory(seriesId, episodeId) {
        const sid = Number(seriesId);
        if (!sid) return;
        try {
            const r = await api('/api/series/' + sid + '/detail', { timeout: 25000 });
            if (!r || r.code !== 0 || !r.data) throw new Error((r && r.msg) || '番剧不存在');
            const d = r.data;
            const eps = d.episodes || [];
            const idx = eps.findIndex((e) => Number(e.id) === Number(episodeId));
            if (idx < 0) throw new Error('这一集已不在库里');
            const ep = eps[idx];
            S.detail = d;
            /* 继续观看不走详情页的搜源，必须清掉上一部留下的源列表，
               否则解析失败时会误用别的番的源。 */
            S.sources = [];
            S.srcPicked = '';

            if (ep.movieId) {
                S.season = {
                    mode: 'local',
                    seriesId: sid,
                    title: d.series.title,
                    sourceId: 'local',
                    sourceName: '本地文件',
                    entryName: '',
                    episodes: eps.map((e) => ({
                        episodeNo: e.episodeNo,
                        title: e.title || ('第' + e.episodeNo + '集'),
                        movieId: e.movieId
                    })),
                    progress: {},
                    nextEpisode: 0,
                    current: -1
                };
                eps.forEach((e) => {
                    S.season.progress[e.episodeNo] = {
                        id: e.id,
                        watched: e.watched === 1,
                        position: Number(e.position) || 0,
                        duration: Number(e.progressDuration || e.duration) || 0
                    };
                });
                window.__svSeason = null;
                closeDetail();
                playLocalEpisode(idx);
                return;
            }

            if (!ep.sourceId || !ep.sourceUrl) throw new Error('这一集没有可用的在线源');
            const season = {
                mode: 'online',
                seriesId: sid,
                title: d.series.title,
                sourceId: ep.sourceId,
                sourceName: ep.sourceName || '',
                entryName: '',
                detailUrl: '',
                episodes: eps.map((e) => ({
                    episodeNo: e.episodeNo,
                    title: e.title || ('第' + e.episodeNo + '集'),
                    url: e.sourceUrl || '',
                    id: e.id
                })),
                progress: {},
                nextEpisode: 0,
                current: -1
            };
            eps.forEach((e) => {
                season.progress[e.episodeNo] = {
                    id: e.id,
                    watched: e.watched === 1,
                    position: Number(e.position) || 0,
                    duration: Number(e.progressDuration || e.duration) || 0
                };
            });
            S.season = season;
            window.__svSeason = season;
            closeDetail();
            playEpisodeByIndex(idx, {});
        } catch (e) {
            notify('无法继续播放', e.message || '已打开详情，请重新选源');
            openDetail(sid);
        }
    }

    // ================================================================
    // 外壳 / 生命周期
    // ================================================================
    function buildShell(r) {
        if (r.dataset.built === '1') return;
        r.innerHTML = '<div class="sv-wrap sv-home">'
            + '<div class="sv-head">'
            + '<div class="sv-head-title"><h2>' + T().title + '</h2><span class="sv-head-sub" id="svHeadSub"></span></div>'
            + '<div class="sv-head-actions">'
            /* 文案区分：顶栏「检查新增」查的是本地媒体目录新文件（/api/scanner/watch-now），
               这里是查在线番剧有没有新集（/api/series/check-updates）—— 两个完全不同的功能，
               原来都叫「检查更新/新增」用户会误点。 */
            + '<button class="sv-refresh" data-act="check-updates" title="检查在线番剧是否有新集播出">检查新集</button>'
            + '<button class="sv-refresh" data-act="downloads">⬇ 下载任务<span class="sv-dl-badge" id="svDlBadge" style="display:none"></span></button>'
            + '<button class="sv-refresh" id="svSourcesBtn">🧩 插件商店</button>'
            + '<button class="sv-refresh" id="svRefreshBtn">刷新放送表</button>'
            + '</div></div>'
            + '<div class="sv-search" id="svSearch">'
            + '<span class="sv-search-ic" aria-hidden="true">🔍</span>'
            + '<input id="svSearchInput" type="search" autocomplete="off" spellcheck="false" placeholder="' + esc(T().searchPlaceholder) + '" aria-label="搜索番剧">'
            + '<button class="sv-search-clear" id="svSearchClear" type="button" aria-label="清空" hidden>×</button>'
            + '<div class="sv-search-panel" id="svSearchPanel" hidden></div>'
            + '</div>'
            + '<section class="svh-hero" id="svHero" style="display:none"></section>'
            + '<section class="sv-history" id="svHistory" hidden></section>'
            /* 2026-12：在线库存（地区/年份/类型筛选 + 全量条目）
               追剧/追漫剧来自 MacCMS 源站分类，追番来自 TMDB 动画库。
               放在 Hero/继续观看之后、本周放送之前：既保证筛选条在第一屏
               能看见（追剧/追漫剧没有 Hero），也不把追番的 Hero 埋到库存
               网格下面几百张卡片之后。 */
            + '<section class="svh-panel svh-catalog-panel" id="svCatalogPanel">'
            + '<div class="svh-catalog-head">'
            + '<div><h3>在线库存</h3><span class="svh-catalog-stat" id="svCatalogStat">正在读取筛选…</span></div>'
            + '<div class="svh-catalog-actions">'
            + '<span class="svh-catalog-idx" id="svCatalogIdx"></span>'
            + '<button class="svh-sync" id="svCatalogSync" type="button" title="把链接站点的库存分页写入本地索引，供离线搜索">同步库存</button>'
            + '</div></div>'
            + '<div class="svh-filters" id="svFilters">'
            + '<label class="svh-filter"><span>地区</span><select id="svFilterArea"></select></label>'
            + '<label class="svh-filter"><span>年份</span><select id="svFilterYear"></select></label>'
            + '<label class="svh-filter"><span>类型</span><select id="svFilterType"></select></label>'
            + '<button class="svh-filter-reset" id="svFilterReset" type="button">重置</button>'
            + '</div>'
            + '<div class="svh-week-grid svh-catalog-grid" id="svCatalog"><div class="sv-empty-line">加载中…</div></div>'
            + '<div class="svh-catalog-foot"><button class="svh-more" id="svCatalogMore" type="button" hidden>加载更多</button></div>'
            + '</section>'
            + '<div class="svh-grid">'
            + '<section class="svh-panel svh-week">'
            + '<header class="svh-panel-head"><h3>本周放送</h3><div class="svh-days" id="svDays"></div></header>'
            + '<div class="svh-week-grid" id="svCalendar"><div class="sv-empty-line">加载中…</div></div>'
            + '</section>'
            + '<section class="svh-panel svh-rank">'
            + '<header class="svh-panel-head"><h3>热门排行</h3><span class="svh-panel-sub">实时热度 · 点击去搜源</span></header>'
            + '<div class="svh-rank-list" id="svRank"><div class="sv-empty-line">加载中…</div></div>'
            + '</section>'
            + '</div>'
            + '<section class="svh-panel svh-mine">'
            + '<header class="svh-panel-head"><h3><span id="svMineTitle">' + T().mine + '</span> <small id="svMineCount"></small></h3>'
            + '<div class="sv-tabs" id="svTabs">'
            + '<button data-tab="" class="active">全部</button>'
            + '<button data-tab="watching" id="svTabWatching">' + T().followLabel + '</button>'
            + '<button data-tab="planned">计划看</button>'
            + '<button data-tab="onhold">搁置</button>'
            + '<button data-tab="completed">已完成</button>'
            + '<button data-tab="dropped">抛弃</button>'
            + '</div></header>'
            + '<div class="svh-wall" id="svBoard"><div class="sv-empty">加载中…</div></div>'
            + '</section>'
            + '</div>';
        r.dataset.built = '1';
        const refresh = r.querySelector('#svRefreshBtn');
        if (refresh) refresh.addEventListener('click', () => loadCalendar(true));
        const sources = r.querySelector('#svSourcesBtn');
        if (sources) sources.addEventListener('click', () => {
            if (window.SourcePicker) window.SourcePicker.open();
            else notify('暂不可用', '源管理模块未加载');
        });
        const tabs = r.querySelector('#svTabs');
        if (tabs) tabs.addEventListener('click', (e) => {
            const b = e.target.closest('[data-tab]');
            if (!b) return;
            S.tab = b.getAttribute('data-tab') || '';
            tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
            renderBoard();
        });

        /* v6.9.2：搜索栏 —— 输入即搜（本地 + 在线番剧库），回车立即搜，Esc 收起 */
        const searchInput = r.querySelector('#svSearchInput');
        if (searchInput) {
            searchInput.addEventListener('input', () => {
                clearTimeout(S.searchTimer);
                const v = searchInput.value;
                S.searchTimer = setTimeout(() => runSearch(v), 280);
            });
            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    clearTimeout(S.searchTimer);
                    runSearch(searchInput.value);
                } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    closeSearch(!searchInput.value);
                }
            });
        }
        const searchClear = r.querySelector('#svSearchClear');
        if (searchClear) searchClear.addEventListener('click', () => {
            const inp = q('#svSearchInput');
            if (inp) { inp.value = ''; inp.focus(); }
            closeSearch(true);
        });

        /* 2026-12：库存筛选条 */
        [['area', '#svFilterArea'], ['year', '#svFilterYear'], ['type', '#svFilterType']].forEach(([key, sel]) => {
            const el = r.querySelector(sel);
            if (!el) return;
            el.addEventListener('change', () => {
                S.cat[key] = el.value || '全部';
                queueCatalogLoad();
            });
        });
        const filterReset = r.querySelector('#svFilterReset');
        if (filterReset) filterReset.addEventListener('click', () => {
            S.cat.area = '全部'; S.cat.year = '全部'; S.cat.type = '全部';
            fillSelect(r.querySelector('#svFilterArea'), (S.catFilters && S.catFilters.areas) || ['全部'], '全部');
            fillSelect(r.querySelector('#svFilterYear'), (S.catFilters && S.catFilters.years) || ['全部'], '全部');
            fillSelect(r.querySelector('#svFilterType'), (S.catFilters && S.catFilters.types) || ['全部'], '全部');
            queueCatalogLoad();
        });
        const catMore = r.querySelector('#svCatalogMore');
        if (catMore) catMore.addEventListener('click', () => { if (!S.cat.loading) loadCatalog(false); });
        const catBox = r.querySelector('#svCatalog');
        if (catBox) catBox.addEventListener('click', (e) => {
            if (e.target && e.target.id === 'svCatalogRetry') loadCatalog(true);
        });
        const catSync = r.querySelector('#svCatalogSync');
        if (catSync) catSync.addEventListener('click', () => {
            catSync.disabled = true;
            api('/api/series/catalog/index', {
                method: 'POST', body: JSON.stringify({ view: VIEW_TYPE }), timeout: 20000,
            }).then((resp) => {
                if (resp && resp.code === 0) {
                    catalogIndexTick();
                    notify('库存同步已开始', '后台分页收录，不影响当前浏览');
                } else {
                    notify('库存同步失败', (resp && resp.msg) || '稍后再试');
                }
            }).catch((err) => notify('库存同步失败', err.message))
                .finally(() => { catSync.disabled = false; });
        });
    }

    /** 同一份 shell 在三种入口间复用：切换类型时把文案同步过来。
     *  以前每类一个容器时文案随 buildShell 固定，现在必须显式刷新。 */
    function applyCopy() {
        const r = root();
        if (!r) return;
        const title = r.querySelector('.sv-head-title h2');
        if (title) title.textContent = T().title;
        const mine = r.querySelector('#svMineTitle');
        if (mine) mine.textContent = T().mine;
        const tab = r.querySelector('#svTabWatching');
        if (tab) tab.textContent = T().followLabel;
        const input = r.querySelector('#svSearchInput');
        if (input) {
            input.placeholder = T().searchPlaceholder;
            input.setAttribute('aria-label', '搜索' + T().title);
        }
    }

    function show(opts) {
        /* v6.9.9：opts = { type:'cartoon'|'drama'|'comicdrama' }
         * ★ 2026-12：三个入口共用**同一个物理容器** seriesView。
         *   以前按 rootId 往 seriesView/dramaView/comicdramaView 各建一份 shell，
         *   三份 DOM 的 id 全重复（#svCalendar/#svBoard/#svHero…），而所有渲染
         *   都走 document.querySelector('#svCalendar')，永远命中 DOM 里第一个
         *   （也就是隐藏的 seriesView）。结果：先看追番再切追剧，追剧页永远停在
         *   「加载中…」；点周表海报也没反应。改成单容器后 id 唯一，渲染目标明确。 */
        if (opts && opts.type) VIEW_TYPE = (opts.type === 'drama' || opts.type === 'comicdrama') ? opts.type : 'cartoon';
        ROOT_ID = 'seriesView';
        ['dramaView', 'comicdramaView'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
        const r = root();
        if (!r) return;
        r.style.display = 'block';
        buildShell(r);
        applyCopy();
        document.body.classList.add('sv-mode');
        if (!S.bound) {
            document.addEventListener('click', onClick);
            document.addEventListener('keydown', onKeydown);
            document.addEventListener('change', onFollowSelect);
            document.addEventListener('click', onDocClickForSearch);
            document.addEventListener('cv:player-closed', onPlayerClosed);
            S.bound = true;
        }
        loadBoard();
        loadCalendar(false);
        loadRank(false);
        loadHistory();
        refreshDownloadsBadge();
        /* 2026-12：切换到另一个入口（追番/追剧/追漫剧）时，筛选与库存分页从头开始 */
        if (!S.cat || S.cat.view !== VIEW_TYPE) {
            if (S.catIndexTimer) { clearInterval(S.catIndexTimer); S.catIndexTimer = 0; }
            catReset(VIEW_TYPE);
        }
        initCatalog();
        if (window.SeriesGraph && window.SeriesGraph.injectButton) window.SeriesGraph.injectButton();
        if (window.JellyfinPanel && window.JellyfinPanel.injectButton) window.JellyfinPanel.injectButton();
        autoRefreshSources();
    }

    function hide() {
        /* 两个容器都收（追番/追剧共用实例，只按 ROOT_ID 收会留下另一块） */
        ['seriesView', 'dramaView', 'comicdramaView'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
        document.body.classList.remove('sv-mode');
        if (S.heroTimer) { clearInterval(S.heroTimer); S.heroTimer = 0; }
        if (S.catIndexTimer) { clearInterval(S.catIndexTimer); S.catIndexTimer = 0; }
        S.catIndexStarted = '';
        closeDetail();
        closeDownloads();
        if (S.bound) {
            document.removeEventListener('click', onClick);
            document.removeEventListener('keydown', onKeydown);
            document.removeEventListener('change', onFollowSelect);
            document.removeEventListener('click', onDocClickForSearch);
            document.removeEventListener('cv:player-closed', onPlayerClosed);
            S.bound = false;
        }
        closeSearch(false);
        clearTimeout(S.searchTimer);
    }

    // 源规则新鲜度：超过 7 天后台拉一次（不阻塞 UI）
    let __sourceRefreshDone = false;
    async function autoRefreshSources() {
        if (__sourceRefreshDone) return;
        __sourceRefreshDone = true;
        try {
            const f = await api('/api/media-source/freshness');
            if (!f || f.code !== 0 || !f.data || !f.data.stale) return;
            const r = await api('/api/media-source/refresh', { method: 'POST', body: '{}' });
            if (r && r.code === 0) notify('在线源规则已更新', '拉取了 ' + r.data.updated + ' 份最新规则，搜源更准');
        } catch (e) { /* 网络不通下次再试 */ }
    }

    async function checkUpdates(btn) {
        btn.disabled = true;
        const old = btn.textContent;
        btn.textContent = '检查中…';
        try {
            const r = await api('/api/series/check-updates', { method: 'POST', body: '{}', timeout: 60000 });
            if (r && r.code === 0) {
                const n = (r.data && r.data.notified) || 0;
                notify('更新检查完成', n ? '发现 ' + n + ' 部追番有新集，已发通知' : '暂无新集');
            }
        } catch (e) {
            notify('检查失败', e.message);
        } finally {
            btn.disabled = false;
            btn.textContent = old;
        }
    }

    // check-updates 按钮走事件委托里的 data-act 分支（见 onClick）

    // ================================================================
    // v6.9.2 P1：播放器 v2 的选集 / 换源接口
    // ================================================================
    function getSeason() { return window.__svSeason || null; }
    function getSources() { return S.sources || []; }

    function playIndex(idx) {
        const s = window.__svSeason;
        if (!s) return;
        const i = Number(idx);
        if (!(i >= 0 && i < (s.episodes || []).length)) return;
        const ep = s.episodes[i];
        // 播放器里选集没有详情面板可显示加载态，给一条轻提示
        notify('正在解析第 ' + ep.episodeNo + ' 集…', s.sourceName || '');
        playEpisodeByIndex(i, {});
    }

    /** 在播放器里换源：保持当前集号，换完直接播这一集 */
    async function changeSource(sourceId, episodeNo) {
        const src = (S.sources || []).find((x) => x.sourceId === sourceId);
        if (!src) { notify('源不可用', '请先重新搜源'); return false; }
        const ok = await pickSource(src, { silent: true });
        if (!ok) { notify('换源失败', '这个源没有可用剧集'); return false; }
        const idx = (S.season.episodes || []).findIndex((e) => Number(e.episodeNo) === Number(episodeNo));
        if (idx < 0) {
            notify('已换源', '这个源里没有第 ' + episodeNo + ' 集');
            return true;
        }
        playEpisodeByIndex(idx, {});
        return true;
    }

    /**
     * S1.4：hls 起播后 fatal 时的自动换源（追番/追剧链路）。
     * 由 app.js 的 hls 错误处理在「有限重试耗尽后」调用。
     *
     * 以前这条路径没人接：playFromNextSource 只在 resolve 抛错时递归换源，
     * 源「能解析出地址但流播不出来」时用户只会一直转圈。
     * 这里保持当前集号与播放进度，换到下一个还没试过的源。
     */
    async function onPlaybackFatal(reason) {
        const s = window.__svSeason;
        if (!s || !s.episodes || !s.episodes.length) return false;
        /* 用户可关：localStorage cv.ms.autoFailover = '0' */
        try {
            if (String(localStorage.getItem('cv.ms.autoFailover')) === '0') return false;
        } catch (e) { /* 读不到就按默认开 */ }

        const v = document.getElementById('videoPlayer');
        const resumeAt = v && Number.isFinite(v.currentTime) && v.currentTime > 1 ? v.currentTime : 0;
        const epNo = Number(s.episodeNo) || 0;
        const reasonText = reason === 'network' ? '连接失败' : (reason === 'media' ? '解码失败' : '播放失败');

        /* 已经试过的源：从当前源开始排除，避免又换回刚失败的那个 */
        const curSourceId = String(s.sourceId || '');
        const tried = curSourceId ? [curSourceId] : [];

        notify('自动换源', `当前线路${reasonText}，正在换下一个源（保留进度）`, 'warn');

        let cand = (S.sources || []).find((x) => !tried.includes(x.sourceId));
        if (!cand) {
            /* 没有别的源了：静默补搜一次再试 */
            const sid = (S.season && S.season.seriesId) || (S.detail && S.detail.series && S.detail.series.id) || 0;
            const title = (S.season && S.season.title) || (S.detail && S.detail.series && S.detail.series.title) || '';
            if (sid && title) await ensureSourcesForPlay(sid, title);
            cand = (S.sources || []).find((x) => !tried.includes(x.sourceId));
            if (!cand) {
                notify('没有可用的备用源', '可以在详情页手动换源，或用 BT 兜底', 'error');
                return false;
            }
        }

        const ok = await pickSource(cand, { silent: true });
        if (!ok) return playFromNextSource(epNo, tried.concat([cand.sourceId]));
        const idx = (S.season.episodes || []).findIndex((e) => Number(e.episodeNo) === Number(epNo));
        if (idx < 0) return playFromNextSource(epNo, tried.concat([cand.sourceId]));
        playEpisodeByIndex(idx, { tried: tried.concat([cand.sourceId]), startAt: resumeAt });
        return true;
    }

    window.SeriesView = Object.assign(window.SeriesView || {}, {
        show,
        hide,
        openDetail,
        loadBoard,
        loadCalendar,
        refresh: () => { loadBoard(); loadCalendar(false); loadRank(false); },
        onPlayerEnded,
        getSeason,
        getSources,
        playIndex,
        changeSource,
        /* S1.4：供 app.js hls fatal 处理调用 */
        onPlaybackFatal,
    });
})();

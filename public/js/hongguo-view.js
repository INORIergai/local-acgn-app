/**
 * public/js/hongguo-view.js —— 红果短剧视图（v6.9.27）
 * ==================================================================
 * 为什么单独一个视图而不是塞进追剧页
 * ------------------------------------------------------------------
 * 追剧页（series-view.js，2654 行）是围绕「series 表 + media-source 解析」
 * 建的状态机；红果的内容模型（785 集、CENC 解密、独立弹幕）与它差异太大，
 * 硬塞会把这个已经很复杂的模块再搅一遍。所以做成自包含视图：
 *   switchView('hongguo') → HongguoView.show()
 *
 * 交互
 * ------------------------------------------------------------------
 *   搜索/发现 → 卡片网格 → 详情（海报+简介+分集）→ 点分集播放
 *   播放器是独立 <video> 层（原生控件 + 倍速 + 上一集/下一集），
 *   不依赖 app.js 的播放器状态机。
 *
 * 播放链路
 * ------------------------------------------------------------------
 *   POST /api/hongguo/episode/:id/prepare  → 拿 name，后台 ffmpeg 解密
 *   GET  /api/hongguo/prepare-status?name= → 轮询进度
 *   GET  /api/hongguo/stream?name=         → video.src（支持 Range）
 *   HEVC 能不能播由一次 canPlayType 探测决定：不能就请求 h264 转码版。
 * ================================================================== */
(function () {
    'use strict';

    const ROOT_ID = 'hongguoView';
    const QUALITY = '720p';
    const PROGRESS_KEY = 'cv.hongguo.progress';

    /** HEVC 支持探测（只算一次） */
    let hevcOk = null;
    function canHevc() {
        if (hevcOk !== null) return hevcOk;
        try {
            const v = document.createElement('video');
            const r = v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"');
            hevcOk = r === 'probably' || r === 'maybe';
        } catch (e) { hevcOk = false; }
        return hevcOk;
    }

    const S = {
        mounted: false,
        loading: false,
        mode: 'search',      // search | detail
        keyword: '',
        items: [],
        hot: [],
        cur: null,           // 当前详情
        episodes: [],
        playing: null,       // { seriesId, ep, index, timer }
        prepTimer: 0,
    };

    function esc(s) {
        if (typeof escapeHtml === 'function') return escapeHtml(String(s == null ? '' : s));
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
    }

    function api(path, opt) {
        const init = Object.assign({ method: 'GET' }, opt || {});
        if (init.body && typeof init.body !== 'string') {
            init.body = JSON.stringify(init.body);
            init.headers = Object.assign({ 'Content-Type': 'application/json' }, init.headers || {});
        }
        return fetch(path, init).then((r) => r.json()).then((j) => {
            if (j && j.code === 0) return j.data;
            const err = new Error((j && j.msg) || '接口失败');
            err.code = (j && j.data && j.data.code) || 'API';
            throw err;
        });
    }

    function root() {
        return document.getElementById(ROOT_ID);
    }

    function fmtDur(s) {
        const n = Number(s) || 0;
        const m = Math.floor(n / 60);
        const ss = Math.round(n % 60);
        return m + ':' + (ss < 10 ? '0' : '') + ss;
    }

    function progressMap() {
        try { return JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}') || {}; }
        catch (e) { return {}; }
    }
    function saveProgress(seriesId, epIndex, seconds) {
        try {
            const m = progressMap();
            m[String(seriesId)] = { epIndex: epIndex, seconds: Number(seconds) || 0, at: Date.now() };
            localStorage.setItem(PROGRESS_KEY, JSON.stringify(m));
        } catch (e) { /* 忽略 */ }
    }
    function getProgress(seriesId) {
        return progressMap()[String(seriesId)] || null;
    }

    /* ============================================================ 外壳 */
    function shell() {
        let el = root();
        if (!el) {
            // 页面骨架里没有这个容器时自己造一个（挂在 featureView 同级）
            el = document.createElement('div');
            el.id = ROOT_ID;
            const host = document.querySelector('.content') || document.body;
            host.appendChild(el);
        }
        if (!el.dataset.built) {
            el.className = 'hg-view';
            el.innerHTML = ''
                + '<div class="hg-head">'
                + '  <div class="hg-search">'
                + '    <input id="hgSearchInput" type="search" placeholder="搜短剧 / 演员，回车搜索" autocomplete="off">'
                + '    <button id="hgSearchBtn" type="button" class="btn btn-sm">搜索</button>'
                + '  </div>'
                + '  <div class="hg-head-right">'
                + '    <span id="hgCacheTip" class="hg-cache-tip"></span>'
                + '  </div>'
                + '</div>'
                + '<div class="hg-body" id="hgBody"></div>'
                + '<div class="hg-player" id="hgPlayer" hidden>'
                + '  <div class="hg-player-bar">'
                + '    <span id="hgPlayerTitle" class="hg-player-title"></span>'
                + '    <span class="hg-player-actions">'
                + '      <button id="hgPrevBtn" type="button" class="btn btn-sm btn-secondary">上一集</button>'
                + '      <button id="hgNextBtn" type="button" class="btn btn-sm btn-secondary">下一集</button>'
                + '      <select id="hgSpeedSel" class="hg-speed">'
                + '        <option value="0.75">0.75x</option><option value="1" selected>1x</option>'
                + '        <option value="1.25">1.25x</option><option value="1.5">1.5x</option><option value="2">2x</option>'
                + '      </select>'
                + '      <button id="hgCloseBtn" type="button" class="btn btn-sm btn-secondary">关闭</button>'
                + '    </span>'
                + '  </div>'
                + '  <video id="hgVideo" controls playsinline preload="metadata"></video>'
                + '  <div id="hgPlayerTip" class="hg-player-tip"></div>'
                + '</div>';
            el.dataset.built = '1';
            bind(el);
        }
        return el;
    }

    function bind(el) {
        const input = el.querySelector('#hgSearchInput');
        const btn = el.querySelector('#hgSearchBtn');
        const doSearch = () => {
            const q = String((input && input.value) || '').trim();
            if (!q) return;
            S.keyword = q;
            search(q);
        };
        if (btn) btn.addEventListener('click', doSearch);
        if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

        el.querySelector('#hgBody').addEventListener('click', (e) => {
            const card = e.target.closest('[data-hg-series]');
            if (card) { openSeries(card.getAttribute('data-hg-series')); return; }
            const ep = e.target.closest('[data-hg-ep]');
            if (ep) { playByIndex(Number(ep.getAttribute('data-hg-ep'))); return; }
            const back = e.target.closest('[data-hg-back]');
            if (back) { S.mode = 'search'; render(); return; }
        });

        el.querySelector('#hgCloseBtn').addEventListener('click', closePlayer);
        el.querySelector('#hgPrevBtn').addEventListener('click', () => stepEpisode(-1));
        el.querySelector('#hgNextBtn').addEventListener('click', () => stepEpisode(1));
        el.querySelector('#hgSpeedSel').addEventListener('change', (e) => {
            const v = el.querySelector('#hgVideo');
            if (v) v.playbackRate = Number(e.target.value) || 1;
        });

        const video = el.querySelector('#hgVideo');
        video.addEventListener('timeupdate', () => {
            if (!S.playing || !S.playing.ep) return;
            if (Math.floor(video.currentTime) % 5 !== 0) return;   // 5 秒存一次，避免写太勤
            saveProgress(S.playing.seriesId, S.playing.index, video.currentTime);
        });
        video.addEventListener('ended', () => stepEpisode(1));
        video.addEventListener('error', () => {
            const tip = el.querySelector('#hgPlayerTip');
            if (tip) tip.textContent = '播放失败：文件可能未生成完或格式不支持，点「下一集」或重试。';
        });
    }

    /* ============================================================ 列表 */
    /** 红果封面是 HEIC，Chromium 不解 → 走后端转码端点 */
    function coverUrl(raw) {
        if (!raw) return '';
        return '/api/hongguo/cover?u=' + encodeURIComponent(String(raw));
    }

    function cardHtml(it) {
        const cover = coverUrl(it.cover);
        const score = Number(it.score) || 0;
        return ''
            + '<div class="hg-card" data-hg-series="' + esc(it.id) + '">'
            + '  <div class="hg-card-cover">' + (cover
                ? '<img src="' + esc(cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display=\'none\'">'
                : '<span class="hg-card-ph">无封面</span>') + '</div>'
            + '  <div class="hg-card-body">'
            + '    <div class="hg-card-title" title="' + esc(it.title) + '">' + esc(it.title) + '</div>'
            + '    <div class="hg-card-meta">'
            + (score ? '<span class="hg-score">' + (score > 100 ? Math.round(score) : score) + '</span>' : '')
            + (it.episodeCount ? '<span>' + it.episodeCount + ' 集</span>' : '')
            + '    </div>'
            + '  </div>'
            + '</div>';
    }

    function renderList() {
        const body = shell().querySelector('#hgBody');
        if (!body) return;
        if (S.loading) { body.innerHTML = '<div class="hg-empty">搜索中…</div>'; return; }
        if (!S.items.length) {
            body.innerHTML = ''
                + '<div class="hg-empty">'
                + (S.keyword ? '没有搜到「' + esc(S.keyword) + '」' : '输入关键词搜索红果短剧')
                + '</div>'
                + (S.hot.length ? '<div class="hg-hot"><div class="hg-hot-title">🔥 热搜</div><div class="hg-hot-list">'
                    + S.hot.slice(0, 12).map((h) => '<button type="button" class="hg-hot-item" data-hg-series="'
                        + esc(h.series_id || h.id || '') + '">' + esc(h.title || '') + '</button>').join('')
                    + '</div></div>' : '');
            return;
        }
        body.innerHTML = '<div class="hg-grid">' + S.items.map(cardHtml).join('') + '</div>';
    }

    function renderDetail() {
        const body = shell().querySelector('#hgBody');
        if (!body) return;
        const c = S.cur || {};
        const cover = coverUrl(c.cover);
        const eps = S.episodes || [];
        const prog = getProgress(c.id);
        body.innerHTML = ''
            + '<div class="hg-detail">'
            + '  <button type="button" class="btn btn-sm btn-secondary" data-hg-back>← 返回</button>'
            + '  <div class="hg-detail-main">'
            + '    <div class="hg-detail-poster">' + (cover
                ? '<img src="' + esc(cover) + '" alt="" referrerpolicy="no-referrer" onerror="this.style.display=\'none\'">'
                : '<span class="hg-card-ph">无封面</span>') + '</div>'
            + '    <div class="hg-detail-info">'
            + '      <div class="hg-detail-title">' + esc(c.title || '') + '</div>'
            + '      <div class="hg-detail-meta">'
            + (c.score ? '<span class="hg-score">' + esc(c.score) + '</span>' : '')
            + '<span>' + eps.length + ' 集</span>'
            + (c.showType ? '<span>' + esc(c.showType) + '</span>' : '')
            + '      </div>'
            + (c.description ? '<div class="hg-detail-desc">' + esc(c.description).slice(0, 260) + '</div>' : '')
            + (prog ? '<div class="hg-detail-resume">上次看到第 ' + (prog.epIndex + 1) + ' 集 · ' + fmtDur(prog.seconds) + '</div>' : '')
            + '      <div class="hg-detail-actions">'
            + '<button type="button" class="btn btn-sm" id="hgPlayFirst">' + (prog ? '继续播放' : '开始播放') + '</button>'
            + '      </div>'
            + '    </div>'
            + '  </div>'
            + '  <div class="hg-eps">'
            + eps.map((ep, i) => '<button type="button" class="hg-ep' + (prog && prog.epIndex === i ? ' is-cur' : '')
                + '" data-hg-ep="' + i + '">' + (ep.title || ('第' + (i + 1) + '集')) + '</button>').join('')
            + '  </div>'
            + '</div>';

        const first = body.querySelector('#hgPlayFirst');
        if (first) {
            first.addEventListener('click', () => {
                const p = getProgress(c.id);
                playByIndex(p ? p.epIndex : 0);
            });
        }
    }

    function render() {
        const el = shell();
        if (S.mode === 'detail') renderDetail(); else renderList();
        const tip = el.querySelector('#hgCacheTip');
        if (tip && S.cur && S.cur.title) tip.textContent = '';
    }

    /* ============================================================ 数据 */
    async function search(q) {
        S.loading = true;
        S.mode = 'search';
        render();
        try {
            const d = await api('/api/hongguo/search?q=' + encodeURIComponent(q));
            S.items = d.items || [];
        } catch (e) {
            S.items = [];
            if (typeof showNotification === 'function') showNotification('搜索失败', e.message);
        } finally {
            S.loading = false;
            render();
        }
        // 列表先出来，封面在后台补（搜索接口本身不返回封面）
        fillCoversAsync();
    }

    /** 异步补封面：拿到 id→cover 映射后只重渲染列表 */
    async function fillCoversAsync() {
        const ids = S.items.filter((c) => !c.cover && c.id).map((c) => c.id).slice(0, 24);
        if (!ids.length) return;
        try {
            const map = await api('/api/hongguo/covers?ids=' + ids.join(','));
            let changed = false;
            for (const c of S.items) {
                if (!c.cover && map[String(c.id)]) { c.cover = map[String(c.id)]; changed = true; }
            }
            // 用户可能已经点进详情了，别把详情页刷掉
            if (changed && S.mode === 'search') renderList();
        } catch (e) { /* 封面补不上不影响使用 */ }
    }

    async function openSeries(id) {
        if (!id) return;
        S.mode = 'detail';
        S.cur = { id: id, title: '加载中…' };
        S.episodes = [];
        render();
        try {
            const [detail, eps] = await Promise.all([
                api('/api/hongguo/series/' + encodeURIComponent(id)),
                api('/api/hongguo/series/' + encodeURIComponent(id) + '/episodes'),
            ]);
            S.cur = Object.assign({}, detail, { id: id });
            S.episodes = (eps && eps.items) || [];
        } catch (e) {
            if (typeof showNotification === 'function') showNotification('打开失败', e.message);
        }
        render();
    }

    /* ============================================================ 播放 */
    function playerEl() { return shell().querySelector('#hgPlayer'); }
    function videoEl() { return shell().querySelector('#hgVideo'); }

    function setPlayerTip(msg) {
        const t = shell().querySelector('#hgPlayerTip');
        if (t) t.textContent = msg || '';
    }

    function closePlayer() {
        const p = playerEl();
        const v = videoEl();
        if (v) { try { v.pause(); } catch (e) { /* 忽略 */ } v.removeAttribute('src'); v.load(); }
        if (p) p.hidden = true;
        if (S.prepTimer) { clearInterval(S.prepTimer); S.prepTimer = 0; }
        S.playing = null;
    }

    async function playByIndex(idx) {
        if (!S.cur || !S.episodes.length) return;
        const i = Math.max(0, Math.min(idx, S.episodes.length - 1));
        const ep = S.episodes[i];
        if (!ep || !ep.id) return;

        closePlayer();
        S.playing = { seriesId: S.cur.id, ep: ep, index: i, timer: 0 };

        const p = playerEl();
        if (p) p.hidden = false;
        const title = shell().querySelector('#hgPlayerTitle');
        if (title) title.textContent = (S.cur.title || '') + ' · ' + (ep.title || ('第' + (i + 1) + '集'));
        setPlayerTip('正在准备…（解密到本地，通常几秒）');

        const mode = canHevc() ? 'copy' : 'h264';
        try {
            const r = await api('/api/hongguo/episode/' + encodeURIComponent(ep.id) + '/prepare', {
                method: 'POST',
                body: { quality: QUALITY, mode: mode },
            });
            const name = r && r.name;
            if (!name) throw new Error('没有拿到缓存文件名');
            await waitPrepared(name);
            const v = videoEl();
            if (v) {
                v.src = '/api/hongguo/stream?name=' + encodeURIComponent(name);
                v.playbackRate = Number((shell().querySelector('#hgSpeedSel') || {}).value) || 1;
                try { await v.play(); } catch (e) { /* 自动播放被拦，让用户点 */ }
            }
            setPlayerTip(canHevc() ? '' : '（已转码为 H.264）');
            saveProgress(S.cur.id, i, 0);
        } catch (e) {
            setPlayerTip('准备失败：' + e.message);
        }
    }

    /** 轮询 prepare-status 直到 done/failed */
    function waitPrepared(name) {
        return new Promise((resolve, reject) => {
            let tries = 0;
            const tick = async () => {
                tries += 1;
                try {
                    const st = await api('/api/hongguo/prepare-status?name=' + encodeURIComponent(name));
                    if (st.state === 'done') return resolve(true);
                    if (st.state === 'failed') return reject(new Error(st.error || '解密失败'));
                    setPlayerTip('正在解密…' + (st.percent ? st.percent + '%' : ''));
                } catch (e) { /* 网络抖动，继续等 */ }
                if (tries > 600) return reject(new Error('解密超时'));
                S.prepTimer = setTimeout(tick, 500);
            };
            tick();
        });
    }

    function stepEpisode(delta) {
        if (!S.playing) return;
        const next = S.playing.index + delta;
        if (next < 0 || next >= S.episodes.length) {
            setPlayerTip(delta > 0 ? '已经是最后一集' : '已经是第一集');
            return;
        }
        playByIndex(next);
    }

    /* ============================================================ 生命周期 */
    async function show() {
        const el = shell();
        el.style.display = 'block';
        S.mounted = true;
        if (!S.items.length && !S.keyword) {
            // 首次进入：拉热搜当引导 + 顺手试一格发现
            try {
                const hot = await api('/api/hongguo/hot');
                S.hot = (hot && (hot.guesses || hot.items)) || [];
            } catch (e) { S.hot = []; }
            render();
        } else {
            render();
        }
        try {
            const st = await api('/api/hongguo/status');
            const tip = el.querySelector('#hgCacheTip');
            if (tip && st && st.cache) {
                tip.textContent = '已缓存 ' + st.cache.files + ' 集 · ' + (st.cache.bytes / 1048576).toFixed(0) + 'MB';
            }
        } catch (e) { /* 忽略 */ }
    }

    function hide() {
        const el = root();
        if (el) el.style.display = 'none';
        closePlayer();
    }

    window.HongguoView = { show, hide, search, openSeries, _state: S };
})();

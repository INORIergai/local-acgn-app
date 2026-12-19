/* ============================================================================
   ux-v7.js —— ORIKA v7 用户操作逻辑优化增量脚本
   包含：
   1. 侧栏分组可折叠（记忆折叠状态，默认收起低频分组）
   2. 主内容区顶部上下文工具条（与 #sortSelect 双向同步 + 网格密度切换 + 一键清空筛选）
   3. 首页顶部「继续观看与阅读」可视化进度条 + 顶栏「继续浏览」悬停预告
   4. 库务抽屉 12 套 ORIKA 主题芯片全名显示
   5. 顶栏 Ctrl+K 胶囊点击直达命令面板
   ============================================================================ */
(function () {
    'use strict';

    const LS_SB_KEY = 'orika_sb_collapsed_v7';
    const LS_DENSITY_KEY = 'orika_grid_density_v7';
    const DEFAULT_COLLAPSED = new Set(['次元资料', '在线', '工具与维护', '数据统计']);
    const GRID_VIEWS = new Set([
        'movies', 'jav', 'anime', 'film', 'cartoon',
        'favorites', 'recent', 'unwatched', 'unwatched-all',
        'movies-adult', 'recent-adult', 'unwatched-adult', 'hot', 'hot-adult'
    ]);

    function ready(fn) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
        else fn();
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
        }[c]));
    }

    /* ---------- 1. 顶栏 Ctrl+K 胶囊可点击 ---------- */
    function initCmdTrigger() {
        const kbd = document.querySelector('.search-box .search-shortcut');
        if (!kbd || kbd.__ux7Bound) return;
        kbd.__ux7Bound = true;
        kbd.setAttribute('role', 'button');
        kbd.setAttribute('tabindex', '0');
        kbd.setAttribute('title', '打开全站超级命令面板 (Ctrl+K)');
        const open = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (typeof window.openCommandPalette === 'function') {
                window.openCommandPalette();
            } else {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
            }
        };
        kbd.addEventListener('click', open);
        kbd.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
    }

    /* ---------- 2. 侧栏分组可折叠（记忆状态） ---------- */
    function initCollapsibleSidebar() {
        const sidebar = document.getElementById('mainSidebar');
        if (!sidebar) return;

        let saved = null;
        try {
            const raw = localStorage.getItem(LS_SB_KEY);
            if (raw) saved = JSON.parse(raw);
        } catch (e) { }

        const state = (saved && typeof saved === 'object') ? saved : {};
        const hasSaved = saved !== null;

        sidebar.querySelectorAll('.sidebar-section').forEach((sec) => {
            const h3 = sec.querySelector(':scope > h3');
            if (!h3) return;
            const title = h3.textContent.trim();
            if (!title || title === '排序方式') return;

            h3.classList.add('ux7-collapsible');
            const shouldCollapse = hasSaved ? !!state[title] : DEFAULT_COLLAPSED.has(title);
            sec.classList.toggle('ux7-collapsed', shouldCollapse);

            h3.addEventListener('click', () => {
                const nowCollapsed = sec.classList.toggle('ux7-collapsed');
                state[title] = nowCollapsed;
                try { localStorage.setItem(LS_SB_KEY, JSON.stringify(state)); } catch (e) { }
            });
        });
    }

    /* ---------- 3. 内容区顶部上下文工具条（排序 + 密度 + 清空筛选） ---------- */
    let viewBarEl = null;
    let barSortEl = null;
    let clearPillEl = null;

    function applyDensity(mode) {
        const grid = document.getElementById('movieGrid');
        if (!grid) return;
        grid.classList.remove('ux7-compact', 'ux7-list');
        if (mode === 'compact') grid.classList.add('ux7-compact');
        if (mode === 'list') grid.classList.add('ux7-list');
        if (viewBarEl) {
            viewBarEl.querySelectorAll('.ux7-density-btn').forEach(b => {
                b.classList.toggle('active', b.dataset.density === mode);
            });
        }
        try { localStorage.setItem(LS_DENSITY_KEY, mode); } catch (e) { }
    }

    function updateClearPill() {
        if (!clearPillEl) return;
        const input = document.getElementById('searchInput');
        const q = input ? input.value.trim() : '';
        if (q) {
            clearPillEl.hidden = false;
            clearPillEl.textContent = `筛选：“${q.slice(0, 12)}${q.length > 12 ? '…' : ''}” ✕`;
        } else {
            clearPillEl.hidden = true;
        }
    }

    function syncViewBarVisibility(view) {
        if (!viewBarEl) return;
        const v = view || document.body.dataset.view || 'movies';
        const show = GRID_VIEWS.has(v);
        viewBarEl.hidden = !show;
        updateClearPill();
    }

    function initViewBar() {
        const grid = document.getElementById('movieGrid');
        const origSort = document.getElementById('sortSelect');
        if (!grid || !origSort || document.getElementById('ux7ViewBar')) return;

        const bar = document.createElement('div');
        bar.id = 'ux7ViewBar';
        bar.className = 'ux7-view-bar';
        bar.innerHTML = `
            <div class="ux7-vb-left">
                <span class="ux7-vb-label">排序</span>
                <select class="ux7-sort-select" id="ux7SortSelect" aria-label="当前视图排序方式"></select>
                <button type="button" class="ux7-clear-pill" id="ux7ClearPill" hidden></button>
            </div>
            <div class="ux7-vb-right">
                <div class="ux7-density-group" role="group" aria-label="视图密度">
                    <button type="button" class="ux7-density-btn active" data-density="normal">标准</button>
                    <button type="button" class="ux7-density-btn" data-density="compact">紧凑</button>
                    <button type="button" class="ux7-density-btn" data-density="list">列表</button>
                </div>
            </div>
        `;
        grid.parentNode.insertBefore(bar, grid);
        viewBarEl = bar;
        barSortEl = bar.querySelector('#ux7SortSelect');
        clearPillEl = bar.querySelector('#ux7ClearPill');

        // 克隆原 #sortSelect 的所有选项并双向同步
        barSortEl.innerHTML = origSort.innerHTML;
        barSortEl.value = origSort.value;
        barSortEl.addEventListener('change', () => {
            origSort.value = barSortEl.value;
            origSort.dispatchEvent(new Event('change', { bubbles: true }));
        });
        origSort.addEventListener('change', () => {
            barSortEl.value = origSort.value;
        });

        // 密度切换
        bar.querySelectorAll('.ux7-density-btn').forEach(btn => {
            btn.addEventListener('click', () => applyDensity(btn.dataset.density));
        });
        let savedDensity = 'normal';
        try { savedDensity = localStorage.getItem(LS_DENSITY_KEY) || 'normal'; } catch (e) { }
        applyDensity(savedDensity);

        // 搜索筛选清空胶囊
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
            searchInput.addEventListener('input', updateClearPill);
            clearPillEl.addEventListener('click', () => {
                searchInput.value = '';
                searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                updateClearPill();
            });
        }

        syncViewBarVisibility(document.body.dataset.view);
    }

    /* ---------- 4. 首页顶部「继续观看与阅读」可视化进度条 ---------- */
    let resumeLoadedAt = 0;

    async function loadResumeStrip(force) {
        const homeView = document.getElementById('homeView');
        if (!homeView) return;
        if (!force && Date.now() - resumeLoadedAt < 15000) return;

        let section = document.getElementById('ux7ResumeSection');
        if (!section) {
            section = document.createElement('section');
            section.id = 'ux7ResumeSection';
            section.className = 'ux7-resume-section';
            section.hidden = true;
            section.innerHTML = `
                <div class="ux7-resume-head">
                    <div class="ux7-resume-title">▶ 继续观看与阅读 <span class="ux7-resume-sub">跨媒体进度一键续播</span></div>
                </div>
                <div class="ux7-resume-grid" id="ux7ResumeGrid"></div>
            `;
            const anchor = document.getElementById('homeCuratedStage') || homeView.querySelector('.home-chat');
            if (anchor) homeView.insertBefore(section, anchor);
            else homeView.prepend(section);
        }

        const hideAdult = typeof window.isAdultNavHidden === 'function' && window.isAdultNavHidden();
        const items = [];

        try {
            const [moviesRes, bookRes] = await Promise.all([
                window.api && typeof window.api.getMovies === 'function'
                    ? window.api.getMovies('lastplay', 'all', 'all', 1, 4, hideAdult ? 'exclude' : 'include').catch(() => [])
                    : Promise.resolve([]),
                fetch('/api/media/resume?type=all').then(r => r.json()).then(j => (j && j.code === 0 ? j.data : null)).catch(() => null)
            ]);

            if (bookRes && bookRes.id) {
                const pct = Math.max(4, Math.min(100, Number(bookRes.percent || bookRes.progress || 35)));
                items.push({
                    kind: bookRes.type === 'novel' ? 'novel' : 'comic',
                    tag: bookRes.type === 'novel' ? '小说续读' : '漫画续读',
                    id: bookRes.id,
                    title: bookRes.title || bookRes.name || '未命名书籍',
                    meta: bookRes.chapterTitle || bookRes.progressText || `已读 ${Math.round(pct)}%`,
                    percent: pct,
                    thumb: bookRes.cover || '',
                    ts: Number(bookRes.updatedAt || Date.now())
                });
            }

            if (Array.isArray(moviesRes)) {
                moviesRes.forEach(m => {
                    if (!m || !m.id || !(Number(m.lastPlayTime) > 0)) return;
                    if (hideAdult && ['jav', 'anime'].includes(String(m.type || 'jav'))) return;
                    const dur = Number(m.duration || 0);
                    const pos = Number(m.playProgress || m.currentTime || 0);
                    const pct = dur > 0 && pos > 0 ? Math.max(5, Math.min(100, (pos / dur) * 100)) : 50;
                    const poster = typeof window.getPosterUrl === 'function' ? window.getPosterUrl(m) : '';
                    items.push({
                        kind: 'movie',
                        tag: m.type === 'cartoon' ? '动漫' : (m.type === 'film' ? '影视' : '影片'),
                        id: m.id,
                        title: m.title || m.fileName || '未命名影片',
                        meta: m.avid ? `${m.avid} · 点击续播` : '点击继续播放',
                        percent: pct,
                        thumb: poster,
                        ts: Number(m.lastPlayTime || 0)
                    });
                });
            }
        } catch (e) { }

        resumeLoadedAt = Date.now();
        items.sort((a, b) => b.ts - a.ts);
        const top = items.slice(0, 4);

        // 同步更新顶栏「继续浏览」悬停提示
        const contBtn = document.getElementById('shellContinueBtn');
        if (contBtn && top[0]) {
            contBtn.setAttribute('title', `继续浏览：${top[0].title}（${top[0].tag}）`);
        }

        if (!top.length) {
            section.hidden = true;
            return;
        }

        const grid = section.querySelector('#ux7ResumeGrid');
        grid.innerHTML = top.map((it, idx) => `
            <button type="button" class="ux7-resume-card" data-idx="${idx}">
                ${it.thumb ? `<img class="ux7-resume-thumb" src="${esc(it.thumb)}" alt="" loading="lazy">` : ''}
                <div class="ux7-resume-info">
                    <span class="ux7-resume-tag">${esc(it.tag)}</span>
                    <div class="ux7-resume-name">${esc(it.title)}</div>
                    <div class="ux7-resume-meta">${esc(it.meta)}</div>
                    <div class="ux7-resume-prog"><i style="width:${Math.round(it.percent)}%"></i></div>
                </div>
            </button>
        `).join('');

        grid.querySelectorAll('.ux7-resume-card').forEach(btn => {
            btn.addEventListener('click', () => {
                const it = top[Number(btn.dataset.idx)];
                if (!it) return;
                if (it.kind === 'novel' && typeof window.openNovelReader === 'function') window.openNovelReader(it.id);
                else if (it.kind === 'comic' && typeof window.openComicReader === 'function') window.openComicReader(it.id);
                else if (typeof window.showMovieDetail === 'function') window.showMovieDetail(it.id);
            });
        });

        section.hidden = false;
    }

    /* ---------- 5. 库务抽屉 12 套主题芯片显示可读短名 ---------- */
    function enhanceThemeChips() {
        const box = document.getElementById('v4SkinSwitch');
        if (!box) return;
        box.querySelectorAll('.v4-skin-btn').forEach(btn => {
            const label = btn.getAttribute('data-label');
            const textSpan = btn.querySelector('span:last-child');
            if (label && textSpan) {
                textSpan.textContent = label.replace(/\s*·\s*/g, ' ');
            }
        });
    }

    /* ---------- 挂载 switchView 监听 ---------- */
    function hookSwitchView() {
        if (typeof window.switchView !== 'function' || window.switchView.__ux7Wrapped) return;
        const orig = window.switchView;
        const wrapped = function (view) {
            const res = orig.apply(this, arguments);
            syncViewBarVisibility(view);
            if (view === 'home') loadResumeStrip(false);
            return res;
        };
        wrapped.__ux7Wrapped = true;
        window.switchView = wrapped;
    }

    ready(function () {
        initCmdTrigger();
        initCollapsibleSidebar();
        initViewBar();
        enhanceThemeChips();
        hookSwitchView();
        if ((document.body.dataset.view || '') === 'home' || document.getElementById('homeView')?.classList.contains('active')) {
            loadResumeStrip(true);
        }
    });
})();

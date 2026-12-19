/* ============================================================
   command-palette.js — Ctrl+K 全局命令面板
   FTS5 全文搜索影片 + 视图跳转 + 快捷动作
   依赖 app.js 的全局：switchView / showMovieDetail / getPosterUrl / escapeHtml
   ============================================================ */
(function () {
    'use strict';

    let cpItems = [];       // 当前候选
    let cpIndex = 0;        // 键盘高亮位置
    let cpTimer = null;
    let cpSeq = 0;

    const overlay = () => document.getElementById('cpOverlay');
    const input = () => document.getElementById('cpInput');
    const results = () => document.getElementById('cpResults');

    const QUICK_ACTIONS = [
        { glyph: '🏠', title: '首页', sub: '视图 · 续看与 AI 策展', run: () => switchView('home') },
        { glyph: '🎬', title: '全部影片', sub: '视图 · 本地媒体库', run: () => switchView('movies') },
        { glyph: '🎬', title: '影视库', sub: '视图 · 电影与剧集', run: () => switchView('film') },
        { glyph: '🐾', title: '动漫库', sub: '视图 · 动画馆藏', run: () => switchView('cartoon') },
        { glyph: '📺', title: '追番', sub: '视图 · 新番进度看板', run: () => switchView('series') },
        { glyph: '🎬', title: '追剧', sub: '视图 · 剧集追更', run: () => switchView('drama') },
        { glyph: '📽', title: 'B站影视', sub: '视图 · 分类索引', run: () => switchView('bili-ft') },
        { glyph: '🎭', title: '追漫剧', sub: '视图 · 动画漫剧', run: () => switchView('comicdrama') },
        { glyph: '🟥', title: '红果短剧', sub: '视图 · 免费短剧', run: () => switchView('hongguo') },
        { glyph: '📚', title: '漫画库', sub: '视图 · 书架工作台', run: () => switchView('comic') },
        { glyph: '📖', title: '小说库', sub: '视图 · 阅读与听书', run: () => switchView('novel') },
        { glyph: '⭐', title: '我的收藏', sub: '视图 · 收藏媒体', run: () => switchView('favorites') },
        { glyph: '🗂️', title: '收藏夹', sub: '视图 · 自定义清单', run: () => switchView('favhub') },
        { glyph: '🧭', title: '聚合在线搜索', sub: '在线 · 跨源搜片', run: () => switchView('watch-hub') },
        { glyph: '📈', title: 'ACG 榜单', sub: '在线 · 热度排行', run: () => switchView('acg-rank') },
        { glyph: '🔎', title: '番剧解析', sub: '在线 · 站点解析播放', run: () => switchView('ms') },
        { glyph: '📖', title: '萌娘百科', sub: '次元资料 · 原生阅读', run: () => switchView('wiki') },
        { glyph: '🎮', title: 'GameKee', sub: '次元资料 · 游戏攻略', run: () => switchView('gamekee') },
        { glyph: '💗', title: 'Galgame 资料库', sub: '次元资料 · 作品检索', run: () => switchView('galgame') },
        { glyph: '🎲', title: '随机来一部', sub: '推荐 · 盲盒探索', run: () => switchView('random') },
        { glyph: '✨', title: '猜你喜欢', sub: '推荐 · 个性化卡片', run: () => switchView('guess') },
        { glyph: '📥', title: '全库未观看', sub: '筛选 · 待看清单', run: () => switchView('unwatched-all') },
        { glyph: '🔔', title: '新作监视', sub: '维护 · 更新追踪', run: () => switchView('new-releases') },
        { glyph: '📈', title: '年度观影报告', sub: '统计 · 观影回顾', run: () => switchView('annual') },
        { glyph: '⚠️', title: '刮削失败清单', sub: '维护 · 元数据修复', run: () => switchView('scrape-failures') },
        { glyph: '🖼️', title: '海报健康巡检', sub: '维护 · 破图排查', run: () => switchView('poster-health') },
        { glyph: '🎨', title: '打开库务与外观抽屉', sub: '快捷 · 12 套主题与扫描', run: () => document.getElementById('shellLibraryBtn')?.click() },
        { glyph: '🌗', title: '切换明暗模式', sub: '快捷 · 界面外观', run: () => document.getElementById('themeToggle')?.click() },
        { glyph: '🔒', title: '切换隐私内容显示/隐藏', sub: '快捷 · 隐私保护', run: () => typeof toggleAdultNav === 'function' && toggleAdultNav() },
        /* 隐私视图：隐藏态自动过滤，且统一走 Gate.guard 密码门禁 */
        { glyph: '🎥', title: 'AV库', sub: '隐私库', adult: true, run: () => guarded('jav') },
        { glyph: '🎌', title: '里番库', sub: '隐私库', adult: true, run: () => guarded('anime') },
        { glyph: '👩', title: '演员库', sub: '隐私档案', adult: true, run: () => guarded('actresses') },
        { glyph: '🏷️', title: '标签库', sub: '隐私档案', adult: true, run: () => guarded('tags') },
        { glyph: '🔞', title: '隐私观看记录', sub: '隐私档案', adult: true, run: () => guarded('privacy-history') },
        /* 设置页受 Gate 保护（主密码 + 分入口密码） */
        { glyph: '⚙️', title: '全部设置', sub: '系统 · 路径与账号配置', run: () => guarded('settings') }
    ];

    /** 过 Gate 再切视图；Gate 不存在时直接切（与 app-shell.js goView 同构） */
    function guarded(view) {
        if (window.Gate && typeof window.Gate.guard === 'function') {
            window.Gate.guard(view).then(function (allowed) { if (allowed) switchView(view); });
        } else {
            switchView(view);
        }
    }

    function visibleActions() {
        const hideAdult = typeof window.isAdultNavHidden === 'function' && window.isAdultNavHidden();
        return hideAdult ? QUICK_ACTIONS.filter(a => !a.adult) : QUICK_ACTIONS;
    }

    function openPalette() {
        overlay().classList.add('show');
        input().value = '';
        renderQuick('');
        setTimeout(() => input().focus(), 30);
    }

    function closePalette() {
        overlay().classList.remove('show');
    }

    window.openCommandPalette = openPalette;

    function renderQuick(q) {
        const ql = q.toLowerCase();
        const pool = visibleActions();
        const list = q
            ? pool.filter(a => (a.title + ' ' + (a.sub || '')).toLowerCase().includes(ql))
            : pool.slice(0, 10);
        cpItems = [
            ...list.map(a => ({ kind: 'action', ...a })),
            ...searchLocal(q)
        ];
        cpIndex = 0;
        paint(q);
    }

    // 用已加载的列表做本地兜底匹配（FTS 请求返回前的即时反馈）
    function searchLocal(q) {
        if (!q || !window.currentMovies) return [];
        const ql = q.toLowerCase();
        return window.currentMovies
            .filter(m => {
                const t = (m.title || '') + (m.avid || '') + (m.fileName || '');
                return t.toLowerCase().includes(ql);
            })
            .slice(0, 6)
            .map(m => ({
                kind: 'movie',
                id: m.id,
                title: m.title || m.fileName,
                sub: [m.avid, m.duration ? formatDuration(m.duration) : ''].filter(Boolean).join(' · '),
                type: m.type || 'jav',
                poster: getPosterUrl(m)
            }));
    }

    async function search(q) {
        if (!q) { renderQuick(''); return; }
        const my = ++cpSeq;
        let ftsResults = [];
        try {
            const res = await fetch(`/api/movie/fts-search?q=${encodeURIComponent(q)}`);
            const data = await res.json();
            if (data.code === 0) {
                ftsResults = (data.data || []).map(m => ({
                    kind: 'movie',
                    id: m.id,
                    title: m.title || m.fileName,
                    sub: [m.avid, m.duration ? formatDuration(m.duration) : ''].filter(Boolean).join(' · '),
                    type: m.type || 'jav',
                    poster: getPosterUrl(m)
                }));
            }
        } catch (e) { }
        if (my !== cpSeq) return;
        /* r153 · C1：字面/FTS 都 0 命中时，让 AI 语义召回接管同一块面板 */
        if (!ftsResults.length && q.length >= 2) {
            try {
                const r = await fetch('/api/ai/semantic-search', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        q,
                        privacy: (typeof isAdultNavHidden === 'function' && isAdultNavHidden()) ? 'exclude' : ''
                    })
                });
                const d = await r.json();
                if (my !== cpSeq) return;
                if (d.code === 0) {
                    ftsResults = (d.data || []).map(m => ({
                        kind: 'movie',
                        id: m.id,
                        title: m.title || m.fileName,
                        sub: (m.aiWhy ? '✨ ' + m.aiWhy : [m.avid, formatDuration(m.duration || 0)].filter(Boolean).join(' · ')),
                        type: m.type || 'jav',
                        poster: getPosterUrl(m)
                    }));
                }
            } catch (e) { /* AI 不可用就保持“没有匹配” */ }
        }
        if (my !== cpSeq) return;
        const actions = visibleActions().filter(a => a.title.toLowerCase().includes(q.toLowerCase()));
        cpItems = [
            ...ftsResults.map(r => ({ kind: 'movie', ...r })),
            ...actions.map(a => ({ kind: 'action', ...a }))
        ];
        cpIndex = 0;
        paint(q);
    }

    function paint(q) {
        const box = results();
        if (!cpItems.length) {
            box.innerHTML = `<div class="cp-empty">没有匹配「${escapeHtml(q)}」的结果</div>`;
            return;
        }
        let html = '';
        let lastKind = '';
        cpItems.forEach((item, i) => {
            if (item.kind !== lastKind) {
                html += `<div class="cp-group-label">${item.kind === 'movie' ? '影片' : '快捷'}</div>`;
                lastKind = item.kind;
            }
            html += `
                <div class="cp-item ${i === cpIndex ? 'hl' : ''}" data-index="${i}">
                    ${item.kind === 'movie'
                    ? (item.poster
                        ? `<img class="cp-item-poster" src="${item.poster}" alt="">`
                        : `<span class="cp-item-glyph">🎞️</span>`)
                    : `<span class="cp-item-glyph">${item.glyph}</span>`}
                    <div class="cp-item-main">
                        <div class="cp-item-title">${escapeHtml(item.title)}</div>
                        ${item.sub ? `<div class="cp-item-sub">${escapeHtml(item.sub)}</div>` : ''}
                    </div>
                    <span class="cp-item-type">${item.kind === 'movie' ? item.type : ''}</span>
                </div>
            `;
        });
        box.innerHTML = html;
        box.querySelectorAll('.cp-item').forEach(el => {
            el.addEventListener('click', () => activate(parseInt(el.dataset.index)));
            el.addEventListener('mousemove', () => {
                cpIndex = parseInt(el.dataset.index);
                box.querySelectorAll('.cp-item').forEach(x => x.classList.remove('hl'));
                el.classList.add('hl');
            });
        });
        // 高亮项滚入视野
        const hl = box.querySelector('.cp-item.hl');
        if (hl) hl.scrollIntoView({ block: 'nearest' });
    }

    function activate(i) {
        const item = cpItems[i];
        if (!item) return;
        closePalette();
        if (item.kind === 'movie') {
            showMovieDetail(item.id);
        } else {
            item.run();
        }
    }

    function onKeyDown(e) {
        const isOpen = overlay().classList.contains('show');
        // Ctrl+K / Cmd+K 全局开关
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            isOpen ? closePalette() : openPalette();
            return;
        }
        if (!isOpen) return;

        if (e.key === 'Escape') {
            e.preventDefault();
            closePalette();
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            cpIndex = Math.min(cpIndex + 1, cpItems.length - 1);
            paint(input().value.trim());
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            cpIndex = Math.max(cpIndex - 1, 0);
            paint(input().value.trim());
        } else if (e.key === 'Enter') {
            e.preventDefault();
            activate(cpIndex);
        }
    }

    function bind() {
        const ov = overlay();
        if (!ov) return;
        // 点击遮罩关闭
        ov.addEventListener('click', (e) => {
            if (e.target === ov) closePalette();
        });
        input().addEventListener('input', () => {
            const q = input().value.trim();
            clearTimeout(cpTimer);
            // 先给本地即时反馈，再等 FTS
            if (!q) { renderQuick(''); return; }
            renderQuick(q);
            cpTimer = setTimeout(() => search(q), 160);
        });
        document.addEventListener('keydown', onKeyDown);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();
